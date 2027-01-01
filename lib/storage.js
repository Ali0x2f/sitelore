// Cookies / localStorage / sessionStorage: classification, JWT decoding, findings, AI digest. Pure.
import { hash, truncate, tryParseJSON } from './util.js';
import { infer, sketch } from './schema.js';

const RULES = [
  // [kind, key regex, value test?]
  ['consent', /(optanon|cookieconsent|cookie_consent|euconsent|cmp|didomi|usprivacy|gdpr|consent|onetrust|trustarc|cookielaw)/i],
  ['tracking-id', /^(_ga|_gid|_gat|_gcl|_fbp|_fbc|fr$|_uet|_ttp|_tt_|_pin_|_scid|_rdt|ajs_|amplitude|mp_|mixpanel|_hj|_clck|_clsk|_cl_|__utm|_mkto|hubspot|__hs|_hp2|_vwo|optimizely|_dc_gtm|_parsely|sp_|_sp_|_lr_|intercom|_cio|dtCookie|rxVisitor|AMCV_|s_cc|s_sq|s_vi|__qca|_derived_epik|IDE$|test_cookie|MUID|_ttp|uid$|visitor_?id|device_?id|anonymous_?id|client_?id$)/i],
  ['csrf', /(csrf|xsrf|^_token$|authenticity_token|anti.?forgery|__RequestVerificationToken)/i],
  ['session-id', /(sess(ion)?(id)?$|^sid$|phpsessid|jsessionid|asp\.net_sessionid|connect\.sid|_session$|session_?id|laravel_session|^s$)/i],
  ['auth-token', /(access.?token|refresh.?token|id.?token|auth.?token|^token$|bearer|^jwt|_jwt|auth$|^auth|credential|apikey|api_key|oauth|okta|msal|firebase:authUser|cognito|supabase\.auth|sb-.*-auth-token|amplify-signin)/i],
  ['feature-flags', /(^ld:|launchdarkly|feature|flag|experiment|variant|ab_?test|split\.io|statsig|growthbook|unleash|flagsmith)/i],
  ['app-state', /(^persist:|redux|vuex|pinia|zustand|apollo|recoil|store$|state$|cache|swr|react-query|tanstack|^__(?!cf|host-|secure-))/i],
  ['preference', /(theme|dark.?mode|lang|locale|currency|timezone|tz$|prefs?$|preference|settings|font.?size|color.?scheme|sidebar|layout)/i],
  ['cart', /(cart|basket|wishlist|checkout|bag$)/i],
  ['history', /(recent|history|last.?(seen|viewed|search)|search.?history|visited)/i],
];

const JWT = /^(Bearer\s+)?(eyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]*)$/;

function b64urlDecode(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  try {
    const bin = typeof atob === 'function' ? atob(s) : Buffer.from(s, 'base64').toString('binary');
    return decodeURIComponent([...bin].map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
  } catch { return null; }
}

/** Decode a JWT locally (no verification). Returns {header, payload, exp, expired} or null. */
export function decodeJWT(value) {
  const m = String(value || '').trim().match(JWT);
  if (!m) return null;
  const [h, p] = m[2].split('.');
  const header = tryParseJSON(b64urlDecode(h) || '');
  const payload = tryParseJSON(b64urlDecode(p) || '');
  if (!header || !payload) return null;
  const exp = typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  return { header, payload, exp, expired: exp ? exp < Date.now() : null };
}

/** Find a JWT anywhere inside a (possibly JSON) value. */
export function findJWT(value) {
  const direct = decodeJWT(value);
  if (direct) return direct;
  const m = String(value || '').match(/eyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]*/);
  return m ? decodeJWT(m[0]) : null;
}

const EMAIL = /[A-Za-z0-9._%+-]{2,}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

/**
 * Classify one storage entry.
 * @returns {{kind, jwt, json, schema, sensitive, pii}}
 */
export function classifyEntry(key, value) {
  const v = String(value ?? '');
  let decoded = v;
  try { decoded = decodeURIComponent(v); } catch { /* keep */ }
  const jwt = findJWT(decoded);
  const json = tryParseJSON(decoded);
  let kind = 'other';
  for (const [k, re] of RULES) if (re.test(key)) { kind = k; break; }
  if (jwt && kind !== 'auth-token') kind = kind === 'other' || kind === 'app-state' ? 'auth-token' : kind;
  if (kind === 'other' && json && typeof json === 'object') kind = 'app-state';
  if (kind === 'other' && /^[0-9a-f-]{32,36}$/i.test(v)) kind = 'identifier';
  const pii = EMAIL.test(decoded) ? 'email' : null;
  const sensitive = ['auth-token', 'session-id', 'csrf'].includes(kind) || !!jwt;
  return {
    kind, sensitive, pii,
    jwt: jwt ? { header: jwt.header, claims: jwt.payload, exp: jwt.exp, expired: jwt.expired } : null,
    schema: json && typeof json === 'object' ? sketch(infer(json), { maxDepth: 4, maxKeys: 30 }) : null,
  };
}

export function maskValue(v) {
  const s = String(v ?? '');
  if (s.length <= 6) return '•'.repeat(s.length);
  return s.slice(0, 3) + '•'.repeat(Math.min(12, s.length - 6)) + s.slice(-3);
}

export function entryId(origin, area, scope, key) {
  return 's' + hash(`${origin}|${area}|${scope}|${key}`);
}

const DAY = 86400000;

/** Findings from the current storage snapshot. */
export function storageFindings(origin, entries) {
  const out = [];
  const f = (type, key, o) => out.push({ id: 'f' + hash(`${origin}|storage|${type}|${key}`), origin, source: 'storage', type: `storage:${type}`, ts: Date.now(), ...o });
  const https = origin.startsWith('https:');
  const live = entries.filter((e) => e.present !== false);
  for (const e of live) {
    const label = `${e.area === 'cookie' ? 'Cookie' : e.area === 'local' ? 'localStorage' : 'sessionStorage'} "${truncate(e.key, 60)}"`;
    if (e.area !== 'cookie' && e.sensitive && (e.kind !== 'csrf' || e.jwt)) { // scripts are meant to read CSRF tokens
      f('token-in-webstorage', e.id, { severity: e.area === 'local' ? 'medium' : 'low', title: `Auth token in ${label}`, detail: `Any script on the page (including an XSS payload or a compromised third party) can read ${e.area}Storage. ${e.jwt ? `JWT${e.jwt.exp ? `, expires ${new Date(e.jwt.exp).toISOString().slice(0, 10)}` : ', no expiry'}.` : ''}`, evidence: `${e.scope} · ${e.key}` });
    }
    if (e.area === 'cookie') {
      if ((e.kind === 'session-id' || e.kind === 'auth-token') && !e.httpOnly) f('cookie-no-httponly', e.id, { severity: 'medium', title: `${label} looks like a session/auth cookie but is not HttpOnly`, detail: 'JavaScript can read it, so XSS could steal the session.', evidence: `${e.domain}${e.path || ''}` });
      if (https && (e.kind === 'session-id' || e.kind === 'auth-token') && !e.secure) f('cookie-no-secure', e.id, { severity: 'medium', title: `${label} is missing the Secure flag`, detail: 'It can be sent over plain HTTP.', evidence: e.domain });
      if (e.sameSite === 'no_restriction' && (e.kind === 'session-id' || e.kind === 'auth-token')) f('cookie-samesite-none', e.id, { severity: 'low', title: `${label} uses SameSite=None`, detail: 'It is sent on cross-site requests, so CSRF protection relies on other defences.', evidence: e.domain });
      if (e.kind === 'tracking-id' && e.expires && e.expires - Date.now() > 365 * DAY) f('long-tracking-cookie', e.id, { severity: e.thirdParty ? 'medium' : 'low', title: `Long-lived tracking cookie ${truncate(e.key, 40)} (${Math.round((e.expires - Date.now()) / DAY)} days)`, detail: `${e.thirdParty ? 'Third-party' : 'First-party'} identifier on ${e.domain}.`, evidence: e.domain });
    }
    if (e.jwt?.expired === false && e.jwt.exp && e.jwt.exp - Date.now() > 30 * DAY) f('long-jwt', e.id, { severity: 'low', title: `Long-lived JWT in ${label}`, detail: `Valid until ${new Date(e.jwt.exp).toISOString().slice(0, 10)}. A stolen token stays useful for a long time.`, evidence: Object.keys(e.jwt.claims || {}).join(', ') });
    if (e.jwt && !e.jwt.exp) f('jwt-no-exp', e.id, { severity: 'low', title: `JWT without expiry in ${label}`, detail: 'Tokens without exp never expire on their own.', evidence: Object.keys(e.jwt.claims || {}).join(', ') });
    if (e.jwt?.header?.alg && /^none$/i.test(e.jwt.header.alg)) f('jwt-alg-none', e.id, { severity: 'high', title: `JWT with alg "none" in ${label}`, detail: 'Unsigned token: the server may accept forged ones.', evidence: JSON.stringify(e.jwt.header) });
    if (e.pii) f('pii-in-storage', e.id, { severity: 'low', title: `Personal data (${e.pii}) stored in ${label}`, detail: 'Readable by every script running on the site.', evidence: `${e.scope} · ${e.key}` });
  }
  const trackers = live.filter((e) => e.kind === 'tracking-id');
  if (trackers.length) f('tracking-ids', 'all', { severity: 'info', title: `${trackers.length} tracking ${trackers.length === 1 ? 'identifier' : 'identifiers'} stored`, detail: [...new Set(trackers.map((e) => e.key))].slice(0, 25).join(', '), evidence: '' });
  const flags = live.filter((e) => e.kind === 'feature-flags');
  if (flags.length) f('feature-flags', 'all', { severity: 'info', title: `${flags.length} feature-flag / experiment entries`, detail: 'Flags often name unreleased features and hidden UI paths.', evidence: flags.slice(0, 10).map((e) => e.key).join(', ') });
  return out;
}

/** Keys and kinds only (never values) for LLM prompts. */
export function storageDigest(entries, max = 40) {
  const live = entries.filter((e) => e.present !== false);
  if (!live.length) return '';
  const fmt = (e) => {
    const flags = e.area === 'cookie' ? [e.httpOnly && 'httpOnly', e.secure && 'secure', e.thirdParty && '3rd', e.session && 'session'].filter(Boolean).join(',') : '';
    return `${truncate(e.key, 40)}(${e.kind}${e.jwt ? ',jwt' : ''}${flags ? ',' + flags : ''})`;
  };
  const by = (area) => live.filter((e) => e.area === area).slice(0, max).map(fmt).join(' ');
  return [
    live.some((e) => e.area === 'cookie') && 'COOKIES ' + by('cookie'),
    live.some((e) => e.area === 'local') && 'LOCALSTORAGE ' + by('local'),
    live.some((e) => e.area === 'session') && 'SESSIONSTORAGE ' + by('session'),
  ].filter(Boolean).join('\n');
}
