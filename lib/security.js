// Security report: reads response headers the way browsers do, checks a recorded site and writes the
// missing settings for common servers. Pure functions, no browser APIs.
import { safeUrl, originOf, siteOf, isThirdParty, truncate, shellQuote } from './util.js';
import { redactString, redactUrl } from './redact.js';
import { LIBRARIES } from './vulns.js';
import { parseCsp, parseMetaCsp, reviewCsp, anyHost } from './csp.js';

// ---------------------------------------------------------------- what is kept while recording
const VERSION_HEADERS = ['server', 'x-powered-by', 'x-aspnet-version', 'x-aspnetmvc-version'];
const KEPT = new Set(['content-security-policy', 'content-security-policy-report-only', 'strict-transport-security', 'x-frame-options', 'x-content-type-options',
  'referrer-policy', 'permissions-policy', 'feature-policy', ...VERSION_HEADERS]);
const MAX_VALUE = 16 * 1024; // policies of large sites are long, and half a policy would be judged wrongly
const MAX_REPEATS = 6;

/** The security headers of a page: { name: [value, …] }. A header sent twice means something else than one sent once. */
export function keepHeaders(list) {
  const out = {};
  for (const x of Array.isArray(list) ? list : []) {
    const name = String(x?.name || '').toLowerCase();
    if (KEPT.has(name) && (out[name] ||= []).length < MAX_REPEATS) out[name].push(String(x.value ?? '').slice(0, MAX_VALUE));
  }
  return out;
}

/** Called for every finished response: remember the headers of the last page, and answers that other sites may read with a login. */
export function noteSecurity(site, rec, thirdParty) {
  if (thirdParty || rec.isHop) return;
  if (rec.type === 'main_frame') {
    // a 304 does not repeat every header, and downloads are not pages
    if (rec.secHeaders && rec.status >= 200 && rec.status < 300 && /html|^$/i.test(rec.contentType || '')) site.headerCheck = { url: redactUrl(rec.url), ts: Date.now(), headers: rec.secHeaders };
    if (rec.status) { if (rec.status >= 400) site.pageError = { status: rec.status, ts: Date.now() }; else delete site.pageError; }
    return;
  }
  const allow = rec.resHeaders?.['access-control-allow-origin'];
  const url = redactUrl(String(rec.url || '').split(/[?#]/)[0]);
  const others = (site.cors || []).filter((c) => c.url !== url); // the latest answer of an address counts
  const risky = allow && rec.resHeaders['access-control-allow-credentials'] === 'true'; // browsers compare the exact word
  if (risky) site.cors = [...others, { url, allow: String(allow).slice(0, 200) }].slice(-20);
  else if (site.cors && others.length < site.cors.length) site.cors = others;
}

// ---------------------------------------------------------------- reading single headers
/** Strict-Transport-Security (RFC 6797): only the first header counts, and any mistake switches it off. */
export function parseHsts(values) {
  if (!values?.length) return null;
  const first = String(values[0]).split(',')[0];
  const out = { maxAge: null, includeSubDomains: false, preload: false, valid: true, repeated: values.length > 1 || String(values[0]).includes(',') };
  const seen = new Set();
  for (const part of first.split(';')) {
    const m = /^\s*([^\s=]*)\s*(?:=\s*(.*?))?\s*$/.exec(part);
    const name = m?.[1].toLowerCase();
    if (!m) { out.valid = false; continue; }
    if (!name) { if (m[2] !== undefined) out.valid = false; continue; }
    if (seen.has(name)) out.valid = false;
    seen.add(name);
    if (name === 'max-age') {
      const n = /^(?:"(\d+)"|(\d+))$/.exec(m[2] ?? '');
      if (n) out.maxAge = Number(n[1] ?? n[2]); else out.valid = false;
    } else if (name === 'includesubdomains') out.includeSubDomains = true;
    else if (name === 'preload') out.preload = true;
  }
  if (out.maxAge === null) out.valid = false;
  return out;
}

/** X-Frame-Options as the HTML standard reads it: 'blocked' | 'same' | 'open' | 'invalid' | null (not sent). */
export function parseFrameOptions(values) {
  const set = new Set((values || []).flatMap((v) => String(v).toLowerCase().split(',')).map((v) => v.trim()));
  if (!set.size) return null;
  if (set.size > 1) return ['deny', 'sameorigin', 'allowall'].some((v) => set.has(v)) ? 'blocked' : 'invalid';
  const [v] = set;
  return new Map([['deny', 'blocked'], ['sameorigin', 'same'], ['allowall', 'open']]).get(v) || 'invalid';
}

/** X-Content-Type-Options: only the first value counts. */
export const isNosniff = (values) => (values?.length ? values.join(',').split(',')[0].trim().toLowerCase() === 'nosniff' : false);

const REFERRER = ['no-referrer', 'no-referrer-when-downgrade', 'same-origin', 'origin', 'strict-origin', 'origin-when-cross-origin', 'strict-origin-when-cross-origin', 'unsafe-url'];
/** Referrer-Policy: the last value a browser knows counts. '' when there is none. */
export function parseReferrer(values) {
  return (values || []).flatMap((v) => String(v).toLowerCase().split(',')).map((v) => v.trim()).filter((v) => REFERRER.includes(v)).pop() || '';
}

/** Permissions-Policy is a structured header (RFC 8941): one mistake and browsers drop all of it. Returns { feature: [allowed…] } or null. */
export function parsePermissions(values) {
  const text = (values || []).join(', ').trim();
  if (!text) return null;
  const out = Object.create(null);
  let at = 0;
  // each part is matched exactly where the last one ended, so broken input fails at once
  const take = (re) => { re.lastIndex = at; const m = re.exec(text); if (m) at = re.lastIndex; return m && m[0]; };
  const KEY = /[a-z*][a-z\d_.*-]*/y;
  const ITEM = /"(?:[^"\\]|\\["\\])*"|[A-Za-z*][\w.*:/!#$%&'+^`|~-]*|\?[01]|-?\d+(?:\.\d+)?/y;
  const params = () => { while (take(/; */y)) if (!take(KEY) || (take(/=/y) && !take(ITEM))) return false; return true; };
  while (at < text.length) {
    const key = take(KEY);
    if (!key) return null;
    let allowed = [];
    if (take(/=/y)) {
      if (take(/\( */y)) {
        while (!take(/\)/y)) {
          const item = take(ITEM);
          if (!item || !params() || !(take(/ +/y) || text[at] === ')')) return null;
          allowed.push(item);
        }
      } else {
        allowed = [take(ITEM)];
        if (!allowed[0]) return null;
      }
    }
    if (!params()) return null;
    out[key] = allowed;
    if (at < text.length && (!take(/[ \t]*,[ \t]*/y) || at === text.length)) return null; // also a comma with nothing after it
  }
  return out;
}

// ---------------------------------------------------------------- the checks
export const RESULT_LABEL = { fail: 'Fails', better: 'Could be better', unseen: 'Not seen yet', pass: 'Passes', na: 'Does not apply' };
const RESULT_RANK = { fail: 0, better: 1, unseen: 2, pass: 3, na: 4 };
const SEV_RANK = { high: 0, medium: 1, low: 2 };
const YEAR = 31536000;
const HALF_YEAR = 15552000;
const DAY = 86400;
const UNSEEN = 'Not seen yet. Reload the site while recording.';

const n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const rows = (x) => (Array.isArray(x) ? x : []).filter((r) => r && typeof r === 'object');
const strings = (x) => (Array.isArray(x) ? x : []).filter((s) => typeof s === 'string');
const code = (text) => ({ code: redactString(String(text)).replace(/[\r\n]+/g, ' ').slice(0, 4000) });
const some = (list, make, max = 8) => [...list.slice(0, max).map(make), ...(list.length > max ? [`and ${list.length - max} more`] : [])];
const age = (s) => (s < DAY ? n(Math.round(s / 3600), 'hour') : n(Math.round(s / DAY), 'day'));
const isLocal = (host) => /^(localhost|.*\.localhost|127\.[\d.]+|\[::1\])$/.test(host);

const ACTIVE = new Set(['script', 'stylesheet', 'sub_frame', 'xmlhttprequest', 'websocket', 'object', 'font']);

/** Unencrypted requests of encrypted pages, counted from the last load of each page, so a fix shows after a reload. */
function mixedContent(origin, requests) {
  const start = (r) => (r.ts || 0) - (r.duration || 0);
  const loaded = new Map();
  for (const r of requests) if (r.type === 'main_frame' && !(r.status >= 300 && r.status < 400 && r.status !== 304)) loaded.set(r.url, Math.max(loaded.get(r.url) || 0, start(r)));
  const out = new Map();
  for (const r of requests) {
    const u = safeUrl(r.url);
    if (!u || !/^(http|ws):$/.test(u.protocol) || isLocal(u.hostname) || r.type === 'main_frame' || safeUrl(r.pageUrl)?.origin !== origin) continue;
    if (start(r) < (loaded.get(r.pageUrl) || 0)) continue;
    // Firefox changed the address to https itself: nothing was sent in the clear
    const to = r.redirects?.length && safeUrl(r.redirects[r.redirects.length - 1].to);
    if (to && /^(https|wss):$/.test(to.protocol) && to.host === u.host && to.pathname === u.pathname && (!r.status || r.status === 307)) continue;
    const key = u.origin + u.pathname;
    if (!out.has(key)) out.set(key, { url: key, active: ACTIVE.has(r.type) });
  }
  return [...out.values()].sort((a, b) => b.active - a.active);
}

/**
 * All checks of a site.
 * @param data  { origin, site, storage (entries), findings, requests, pages }, any of them may be missing
 * @returns {{ checks: Check[], passed: number, counted: number, unseen: number, title: string, visitor: string }}
 *   Check = { id, name, result, severity, means, seen: (string|{code})[], fix: (string|{code})[], set?: {name, value, replace}[], hide?: string[] }
 */
export function securityReport({ origin, site, storage, findings, requests, pages }) {
  site = site || {};
  const host = safeUrl(origin)?.hostname || '';
  const https = /^https:/.test(origin || '');
  const check = site.headerCheck && typeof site.headerCheck === 'object' ? site.headerCheck : null;
  const H = (name) => { const v = check?.headers; return v && Object.hasOwn(v, name) ? strings(v[name]) : []; };
  const sent = (name, label) => H(name).map((v) => code(`${label}: ${v}`));
  // what the page itself says: some sites set their policy in a <meta> tag
  const probed = rows(pages).filter((p) => p.security && typeof p.security === 'object' && originOf(p.url) === origin) // not what frames of other sites said
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const probe = (probed.find((p) => p.url === check?.url) || probed[0])?.security;
  const policies = [...parseCsp(H('content-security-policy')), ...parseMetaCsp(strings(probe?.csp))];
  const headerPolicies = parseCsp(H('content-security-policy'));
  const checks = [];
  const add = (id, name, result, severity, means, seen, fix, more = {}) => checks.push({ id, name, result, severity: result === 'fail' || result === 'better' ? severity : null, means, seen: seen.filter(Boolean), fix: fix.filter(Boolean), ...more });
  /** A check that reads the headers of a page: not judged until a page was loaded with this version. */
  const fromHeaders = (id, name, means, judge) => {
    if (!check) { add(id, name, 'unseen', null, means, [UNSEEN], []); return; }
    const r = judge();
    add(id, name, r.result, r.severity || 'low', means, r.seen, r.fix || [], { set: r.set, hide: r.hide });
  };

  // ---- encryption
  const mixed = mixedContent(origin, rows(requests));
  const redirectTest = https && !isLocal(host) ? ['SiteLore cannot see whether the http:// address leads to https://. This shows it:', code(`curl -sI ${shellQuote(`http://${host}/`)}`)] : [];
  const MEANS_HTTPS = 'Encryption keeps others on the same network from reading or changing what is sent. One unencrypted part of a page is enough to weaken it.';
  if (!https) {
    add('https', 'Encrypted connection', isLocal(host) ? 'na' : 'fail', 'high', MEANS_HTTPS, [`The site was opened at ${origin}, without encryption.`],
      isLocal(host) ? [] : ['Get a certificate (Let’s Encrypt is free) and send every http:// address to https://. For example in nginx:', code('return 301 https://$host$request_uri;')]);
  } else {
    add('https', 'Encrypted connection', mixed.length ? 'fail' : 'pass', mixed.some((m) => m.active) ? 'high' : 'medium', MEANS_HTTPS,
      mixed.length ? [`${n(mixed.length, 'file was', 'files were')} requested without encryption:`, ...some(mixed, (m) => code(m.url))] : ['Every request seen from these pages was encrypted.', ...redirectTest],
      mixed.length ? ['Change these addresses to https://. Until then, this header lets browsers do it for you. A file that does not exist at the https address will then be missing:', code('Content-Security-Policy: upgrade-insecure-requests')] : []);
  }

  // ---- HSTS
  fromHeaders('hsts', 'Always use encryption', 'Strict-Transport-Security tells browsers to never open the site without encryption again, even when a link says http://.', () => {
    if (!https || /^[\d.]+$/.test(host) || host.startsWith('[') || isLocal(host)) return { result: 'na', seen: [https ? 'Browsers ignore this header on local and numeric addresses.' : 'Browsers ignore this header on unencrypted connections. Encryption comes first.'] };
    const p = parseHsts(H('strict-transport-security'));
    const set = (value) => [{ name: 'Strict-Transport-Security', value, replace: !!p }];
    const value = (secs = YEAR) => `max-age=${Math.max(YEAR, secs)}; includeSubDomains${p?.preload ? '; preload' : ''}`;
    const care = 'includeSubDomains also covers every subdomain. Leave it out if one of them only works without encryption. Browsers remember the setting for as long as max-age says, so try a short time first, for example 300 seconds.';
    const seen = sent('strict-transport-security', 'Strict-Transport-Security');
    if (p?.repeated) seen.push('It was sent more than once. Only the first counts.');
    if (!p) return { result: 'fail', severity: 'medium', seen: ['The header was not sent.'], fix: ['Send this header with every response:', code(`Strict-Transport-Security: ${value()}`), care], set: set(value()) };
    if (!p.valid) return { result: 'fail', severity: 'medium', seen: [...seen, 'Browsers cannot read this value, so they ignore the header.'], fix: ['Replace it with:', code(`Strict-Transport-Security: ${value()}`), care], set: set(value()) };
    if (p.maxAge === 0) return { result: 'fail', severity: 'medium', seen: [...seen, 'max-age=0 switches the protection off.'], fix: ['Unless that is on purpose, send:', code(`Strict-Transport-Security: ${value()}`), care], set: set(value()) };
    const short = p.maxAge < HALF_YEAR;
    if (!short && p.includeSubDomains) return { result: 'pass', seen: [...seen, `Browsers remember it for ${age(p.maxAge)}, subdomains included.`, p.preload && p.maxAge < YEAR ? 'For the preload list, max-age has to be at least 31536000.' : null] };
    return { result: 'better', severity: short ? 'medium' : 'low', seen: [...seen, short ? `Browsers forget it after ${age(p.maxAge)}.` : null, p.includeSubDomains ? null : 'Subdomains are not covered.'],
      fix: ['Send:', code(`Strict-Transport-Security: ${value(p.maxAge)}`), care], set: set(value(p.maxAge)) };
  });

  // ---- content security policy
  fromHeaders('csp', 'Rules for scripts and files', 'A Content Security Policy lists where scripts, images and other files may come from. If someone manages to slip code into a page, the browser refuses to run it.', () => {
    const trial = parseCsp(H('content-security-policy-report-only'));
    const meta = parseMetaCsp(strings(probe?.csp));
    const seen = [...sent('content-security-policy', 'Content-Security-Policy'), ...strings(probe?.csp).slice(0, 3).map((v) => code(`<meta http-equiv="Content-Security-Policy" content="${v}">`)), ...sent('content-security-policy-report-only', 'Content-Security-Policy-Report-Only')];
    const below = 'A policy to start from, built from what was seen, is further down.';
    if (!policies.length) {
      if (seen.length && !trial.length) return { result: 'fail', severity: 'medium', seen: [...seen, 'The policy is empty, so it does nothing.'], fix: [below] };
      return trial.length ? { result: 'better', severity: 'medium', seen: [...seen, 'The policy is on trial (Report-Only): browsers report what breaks it and block nothing.'], fix: ['When the browser console shows no more reports, send the same value as Content-Security-Policy.', ...reviewCsp(trial).map((w) => `${w.text} ${w.fix}`)] }
        : { result: 'fail', severity: 'medium', seen: ['No policy was sent.'], fix: [below] };
    }
    const cut = H('content-security-policy').some((v) => v.length >= MAX_VALUE);
    const weak = reviewCsp(policies).filter((w) => !cut || !['scripts', 'objects', 'base'].includes(w.key));
    const notes = [policies.length > 1 ? `${policies.length} policies are sent. All of them apply, so something is only allowed if each one allows it.` : null, meta.length && !headerPolicies.length ? 'The policy is in the page itself. A header is safer, because it applies before the page is read.' : null,
      cut ? 'The policy is longer than SiteLore keeps. Only the beginning was judged.' : null];
    if (!weak.length) return { result: 'pass', seen: [...seen, ...notes, 'No common weakness found.'] };
    const serious = weak.some((w) => w.severity === 'medium');
    return { result: 'better', severity: serious ? 'medium' : 'low', seen: [...seen, ...notes, ...weak.map((w) => w.text)], fix: [...weak.map((w) => w.fix), serious && below] };
  });

  // ---- framing
  fromHeaders('framing', 'Being shown inside other pages', 'Without a limit, another site can show this one in an invisible frame and trick people into clicking on it (clickjacking).', () => {
    const xfo = parseFrameOptions(H('x-frame-options'));
    const ancestors = headerPolicies.map((p) => p.directives.get('frame-ancestors')).filter(Boolean);
    const seen = [...ancestors.map((a) => code(`Content-Security-Policy: frame-ancestors ${a.join(' ')}`)), ...sent('x-frame-options', 'X-Frame-Options')];
    const set = [{ name: 'X-Frame-Options', value: 'SAMEORIGIN', replace: !!xfo }];
    const fix = ["Send this header, and add frame-ancestors 'self' to your Content-Security-Policy when you have one. If partners embed your pages, list their addresses in frame-ancestors instead:", code('X-Frame-Options: SAMEORIGIN')];
    if (ancestors.length) {
      if (xfo) seen.push('Browsers follow frame-ancestors and ignore X-Frame-Options.');
      if (ancestors.some((a) => !anyHost(a))) return { result: 'pass', seen };
      return { result: 'fail', severity: 'medium', seen: [...seen, 'It allows every site.'], fix: ['In your Content-Security-Policy, change it to:', code("frame-ancestors 'self'")] };
    }
    if (xfo === 'same' || xfo === 'blocked') return { result: 'pass', seen: [...seen, H('x-frame-options').join(',').includes(',') && xfo === 'blocked' ? 'The values contradict each other. Browsers then block every frame, your own pages included.' : null] };
    if (xfo) return { result: 'fail', severity: 'medium', seen: [...seen, xfo === 'open' ? 'ALLOWALL allows every site.' : 'Browsers do not know this value and ignore it. ALLOW-FROM is no longer supported.'], fix, set };
    return { result: 'fail', severity: 'medium', seen: ['Neither frame-ancestors nor X-Frame-Options was sent.', strings(probe?.csp).some((v) => /frame-ancestors/i.test(v)) ? 'The page has frame-ancestors in a <meta> tag, where browsers ignore it.' : null], fix, set };
  });

  // ---- small headers
  fromHeaders('nosniff', 'File types are taken literally', 'X-Content-Type-Options stops browsers from guessing, so an uploaded text or image is never run as a script.', () => {
    const raw = sent('x-content-type-options', 'X-Content-Type-Options');
    if (isNosniff(H('x-content-type-options'))) return { result: 'pass', seen: raw };
    return { result: 'fail', severity: 'low', seen: raw.length ? [...raw, 'The only value browsers know is nosniff.'] : ['The header was not sent.'], fix: ['Send this header with every response:', code('X-Content-Type-Options: nosniff')],
      set: [{ name: 'X-Content-Type-Options', value: 'nosniff', replace: !!raw.length }] };
  });

  fromHeaders('referrer', 'What other sites learn from links', 'When someone follows a link or loads a file, their browser can tell the other site which page they came from. Referrer-Policy decides how much.', () => {
    const inPage = parseReferrer(strings([probe?.referrer]));
    const policy = inPage || parseReferrer(H('referrer-policy'));
    const seen = [...sent('referrer-policy', 'Referrer-Policy'), inPage ? code(`<meta name="referrer" content="${inPage}">`) : null];
    const fix = ['Send:', code('Referrer-Policy: strict-origin-when-cross-origin')];
    const set = [{ name: 'Referrer-Policy', value: 'strict-origin-when-cross-origin', replace: H('referrer-policy').length > 0 }];
    const metaNote = inPage ? 'The <meta> tag wins over the header, so change it there.' : null;
    if (!policy) return { result: 'better', severity: 'low', seen: [...(H('referrer-policy').length ? [...seen, 'Browsers do not know this value.'] : ['The header was not sent.']), 'Current browsers then only send the site’s address, which is fine. Older ones send the full address.'], fix, set };
    if (policy === 'unsafe-url') return { result: 'fail', severity: 'medium', seen: [...seen, 'Other sites get the full address of the page, even over unencrypted connections.'], fix: [...fix, metaNote], set };
    if (policy === 'no-referrer-when-downgrade') return { result: 'better', severity: 'low', seen: [...seen, 'Other sites get the full address of the page, search words included.'], fix: [...fix, metaNote], set };
    return { result: 'pass', seen };
  });

  fromHeaders('permissions', 'Camera, microphone and location', 'Permissions-Policy switches off browser features a site does not need, also for the frames in it. It is an extra layer: browsers still ask people first, and Firefox does not read this header yet.', () => {
    const p = parsePermissions(H('permissions-policy'));
    const seen = [...sent('permissions-policy', 'Permissions-Policy'), ...sent('feature-policy', 'Feature-Policy')];
    const value = 'camera=(), microphone=(), geolocation=()';
    const fix = ['Switch off what the site does not use, for example:', code(`Permissions-Policy: ${value}`), 'Write camera=(self) for a feature your own pages use.'];
    const set = [{ name: 'Permissions-Policy', value, replace: H('permissions-policy').length > 0 }];
    if (!seen.length) return { result: 'better', severity: 'low', seen: ['The header was not sent.'], fix, set };
    if (!p) return { result: 'better', severity: 'low', seen: [...seen, H('permissions-policy').length ? 'Browsers cannot read this value and ignore all of it. The form is camera=(), not camera \'none\'.' : 'Feature-Policy is the old name. Current browsers want Permissions-Policy.'], fix, set };
    const wide = ['camera', 'microphone', 'geolocation'].filter((f) => p[f]?.includes('*'));
    if (wide.length) return { result: 'better', severity: 'low', seen: [...seen, `Allowed for every frame: ${wide.join(', ')}.`], fix, set };
    return { result: 'pass', seen };
  });

  // ---- cookies and storage
  const live = rows(storage).filter((e) => e.present !== false);
  const logins = live.filter((e) => e.area === 'cookie' && !e.thirdParty && ['session-id', 'auth-token'].includes(e.kind));
  const MEANS_COOKIES = 'A login cookie works like a key. It should be invisible to scripts (HttpOnly), only travel encrypted (Secure) and not be sent along by other sites (SameSite).';
  const name = (e) => truncate(String(e.key ?? ''), 60);
  // cookies are read when recording starts, which can be before the site has set any; `web` says that a page was read since
  const unread = !live.length && (!site.storageStats || site.storageStats.web === false);
  if (unread || (!logins.length && site.storageStats?.web === false)) add('cookies', 'Login cookies', 'unseen', null, MEANS_COOKIES, [UNSEEN], []);
  else if (!logins.length) add('cookies', 'Login cookies', 'na', null, MEANS_COOKIES, ['No cookie looks like a login. If the site has accounts, log in while recording and look again.'], []);
  else {
    const open = logins.filter((e) => !e.httpOnly);
    const plain = logins.filter((e) => https && !e.secure);
    const cross = logins.filter((e) => !['lax', 'strict'].includes(e.sameSite));
    const bad = open.length || plain.length;
    const prefix = logins.find((e) => !/^__(host|secure)-/i.test(String(e.key)) && e.secure && e.hostOnly && (e.path || '/') === '/');
    const sample = /^[\w.-]{1,60}$/.test(logins[0].key) ? logins[0].key : 'session';
    const worst = (open[0] || plain[0] || cross[0])?.key;
    const example = typeof worst === 'string' && /^[\w.-]{1,60}$/.test(worst) ? worst : sample;
    add('cookies', 'Login cookies', bad ? 'fail' : cross.length ? 'better' : 'pass', bad ? 'medium' : 'low', MEANS_COOKIES,
      [`${n(logins.length, 'cookie looks', 'cookies look')} like a login, judged by the name.`,
        ...some(open, (e) => `Scripts can read ${name(e)} (no HttpOnly).`), ...some(plain, (e) => `${name(e)} may travel unencrypted (no Secure).`),
        ...some(cross, (e) => `Other sites can send ${name(e)} along (SameSite is None or not set).`),
        ...(bad || cross.length ? [] : some(logins, (e) => `${name(e)}: HttpOnly${https ? ', Secure' : ''}, SameSite=${e.sameSite === 'strict' ? 'Strict' : 'Lax'}.`))],
      bad || cross.length ? ['Set the cookie like this:', code(`Set-Cookie: ${example}=…; Path=/; ${https ? 'Secure; ' : ''}HttpOnly; SameSite=Lax`), cross.length ? 'SameSite=None is only needed when the login has to work inside other sites.' : null, prefix ? 'A name that starts with __Host- also keeps subdomains from replacing the cookie.' : null]
        : [prefix ? `Use a name that starts with __Host-, such as __Host-${sample}. It keeps subdomains from replacing the cookie.` : null]);
  }

  const mine = (e) => { const h = safeUrl(e.scope)?.hostname; return !h || !isThirdParty(h, host); };
  const tokens = live.filter((e) => (e.area === 'local' || e.area === 'session') && mine(e) && e.kind !== 'csrf' && (e.jwt || ['session-id', 'auth-token'].includes(e.kind)) && !e.jwt?.expired);
  const lasting = tokens.some((e) => e.area === 'local');
  const MEANS_TOKENS = 'Every script on a page can read local storage, scripts from other companies too. A login kept there can be copied.';
  if (unread || (!tokens.length && site.storageStats?.web === false)) add('tokens', 'Logins in local storage', 'unseen', null, MEANS_TOKENS, [UNSEEN], []);
  else {
    add('tokens', 'Logins in local storage', !tokens.length ? 'pass' : lasting ? 'fail' : 'better', lasting ? 'medium' : 'low', MEANS_TOKENS,
      tokens.length ? [`${n(tokens.length, 'entry looks', 'entries look')} like a login, judged by name and format:`, ...some(tokens, (e) => code(`${e.area === 'local' ? 'localStorage' : 'sessionStorage'}: ${name(e)}`))] : ['Nothing that looks like a login was seen there.'],
      tokens.length ? ['Keep the login in a cookie that scripts cannot read, and let the server look it up:', code('Set-Cookie: __Host-session=…; Path=/; Secure; HttpOnly; SameSite=Lax'), 'If the token has to stay, keep it in memory and make it expire within minutes.'] : []);
  }

  // ---- code
  const vulns = rows(findings).filter((f) => f.type === 'sketchy:vulnerable-library' && f.vuln && typeof f.vuln === 'object');
  const versioned = Object.entries(site.tech || {}).filter(([t, x]) => Object.hasOwn(LIBRARIES, t) && x?.version);
  const MEANS_LIBS = 'Published weaknesses in a library are known to everyone. Whether they can be used here depends on how the site uses it.';
  if (vulns.length) {
    const serious = vulns.some((f) => ['critical', 'high'].includes(f.vuln.severity));
    add('libraries', 'Libraries with known problems', serious ? 'fail' : 'better', serious ? 'medium' : 'low', MEANS_LIBS,
      some(vulns, (f) => `${f.vuln.name} ${f.vuln.version}: ${n(Number(f.vuln.count) || 1, 'known vulnerability', 'known vulnerabilities')}, the worst rated ${f.vuln.severity}.`),
      some(vulns, (f) => (f.vuln.fixed ? `Update ${f.vuln.name} to ${f.vuln.fixed} or later.` : `Replace ${f.vuln.name} or move to a newer major version: this release line has no fix.`)));
  } else if (!versioned.length || !site.sketchyScore) add('libraries', 'Libraries with known problems', 'unseen', null, MEANS_LIBS, [versioned.length ? 'Not checked yet. Use the Check button at the top.' : 'No library was recognised with its version yet. Reload the site while recording, then use the Check button at the top.'], []);
  else add('libraries', 'Libraries with known problems', 'pass', null, MEANS_LIBS, [`Nothing is known about ${versioned.map(([t, x]) => `${t} ${x.version}`).slice(0, 8).join(', ')}. The list covers JavaScript libraries, not servers.`], []);

  const scripts = (key) => [...new Set(probed.flatMap((p) => strings(p.security[key])))].map((url) => ({ url: safeUrl(url)?.href, u: safeUrl(url) })).filter(({ u }) => u && isThirdParty(u.hostname, host));
  const others = scripts('noIntegrity');
  // a numbered release never changes, and a file named after its content cannot
  const fixed = others.filter(({ u }) => /\d+\.\d+\.\d+|[.\-_/~](?=[a-z\d]*\d)(?=[a-z\d]*[a-z])[a-z\d]{8,64}[.\-_/~]/i.test(u.pathname));
  const checked = scripts('integrity').length;
  const MEANS_SRI = 'An integrity value is a fingerprint of a file. If the other server is broken into and the file changes, the browser refuses it.';
  if (!probed.length) add('integrity', 'Scripts from other companies', 'unseen', null, MEANS_SRI, [UNSEEN], []);
  else if (fixed.length) {
    add('integrity', 'Scripts from other companies', 'better', 'low', MEANS_SRI, [`${n(fixed.length, 'fixed release is', 'fixed releases are')} loaded without a fingerprint:`, ...some(fixed, ({ url }) => code(url))],
      ['Host the file yourself, or add its fingerprint:', code(`curl -s ${shellQuote(fixed[0].url)} | openssl dgst -sha384 -binary | openssl base64 -A`), code(`<script src="${fixed[0].url}" integrity="sha384-…" crossorigin="anonymous"></script>`)]);
  } else add('integrity', 'Scripts from other companies', checked ? 'pass' : 'na', null, MEANS_SRI, [others.length ? `${n(others.length, 'script has', 'scripts have')} no fingerprint, but ${others.length === 1 ? 'it changes' : 'they change'} without notice, so a fingerprint would break ${others.length === 1 ? 'it' : 'them'}. Only keep the ones you need.` : checked ? 'Every script from another company has a fingerprint.' : 'The pages load no scripts from other companies with a script tag.'], []);

  const maps = rows(findings).filter((f) => f.type === 'source-map');
  const MEANS_MAPS = 'Source maps turn compressed code back into the original, with comments and file names. That is useful while building, and tells strangers more than they need.';
  if (!maps.length && !site.lastCheck) add('sourcemaps', 'Original source code', 'unseen', null, MEANS_MAPS, ['Not checked yet. Use the Check button at the top.'], []);
  else {
    add('sourcemaps', 'Original source code', maps.length ? 'better' : 'pass', 'low', MEANS_MAPS,
      maps.length ? [`The site’s scripts name ${n(maps.length, 'source map')}. SiteLore did not try to open ${maps.length === 1 ? 'it' : 'them'}.`, ...some(maps, (f) => code(redactUrl(String(f.evidence || f.title || ''))))] : ['No source map is named in the scripts that were checked.'],
      maps.length ? ['If the code is not meant to be public, do not upload the .map files. Most build tools can still make them for error reports without naming them in the script (webpack: hidden-source-map, Vite: build.sourcemap = \'hidden\').'] : []);
  }

  // ---- answers and headers that say too much
  const cors = rows(site.cors).filter((c) => typeof c.allow === 'string');
  const foreign = cors.filter((c) => c.allow !== '*' && c.allow !== 'null' && isThirdParty(safeUrl(c.allow)?.hostname, host));
  const nul = cors.filter((c) => c.allow === 'null');
  const star = cors.filter((c) => c.allow === '*');
  const MEANS_CORS = 'A site can let other sites read its answers with the visitor’s login. If it says yes to everyone, any page can read private data.';
  const corsLine = (c) => code(`${c.url}  Access-Control-Allow-Origin: ${c.allow}`);
  const test = cors[0] && ['Ask as a stranger. If the answer repeats https://stranger.example, every site is let in:', code(`curl -sI -H 'Origin: https://stranger.example' ${shellQuote(String(cors[0].url))} | grep -i access-control`)];
  const list = 'Compare the Origin of the request with a fixed list and repeat it only when it is on the list. Also send Vary: Origin.';
  if (!check && !cors.length) add('cors', 'Who may read signed-in answers', 'unseen', null, MEANS_CORS, [UNSEEN], []);
  else if (nul.length) add('cors', 'Who may read signed-in answers', 'fail', 'high', MEANS_CORS, ['These allow the origin "null" with a login. Any page can call itself null by using a sandboxed frame.', ...some(nul, corsLine)], [list, ...test]);
  else if (foreign.length) add('cors', 'Who may read signed-in answers', 'better', 'medium', MEANS_CORS, ['Other sites may read these answers with the visitor’s login. That is fine if you know them and every one is on a list.', ...some(foreign, corsLine)], [list, ...test]);
  else if (star.length) add('cors', 'Who may read signed-in answers', 'better', 'low', MEANS_CORS, ['These allow every site and logins at the same time. Browsers refuse that combination, so it does nothing, but it shows a setting that was not thought through.', ...some(star, corsLine)], ['Remove Access-Control-Allow-Credentials from public answers. For private ones: ' + list]);
  else add('cors', 'Who may read signed-in answers', 'pass', null, MEANS_CORS, cors.length ? ['Only the site’s own addresses were let in while you browsed. SiteLore cannot see what happens when another site asks.', ...some(cors, corsLine), ...test] : ['No answer offered itself to other sites together with a login.'], []);

  fromHeaders('versions', 'Version numbers in headers', 'Naming the exact version of the server software makes it easier to pick a matching attack. Hiding it fixes nothing by itself: updates matter more.', () => {
    const all = VERSION_HEADERS.filter((k) => H(k).length);
    const LABEL = { server: 'Server', 'x-powered-by': 'X-Powered-By', 'x-aspnet-version': 'X-AspNet-Version', 'x-aspnetmvc-version': 'X-AspNetMvc-Version' };
    const seen = all.flatMap((k) => sent(k, LABEL[k]));
    const telling = all.filter((k) => H(k).some((v) => /\d+\.\d|\/\d/.test(v)));
    if (!telling.length) return { result: 'pass', seen: seen.length ? [...seen, 'No version number in there.'] : ['The server does not name its software.'] };
    return { result: 'better', severity: 'low', seen, fix: ['Switch the version off in the server’s settings.', telling.includes('x-powered-by') && /php/i.test(H('x-powered-by').join()) ? code('expose_php = Off   ; in php.ini') : null], hide: telling.map((k) => LABEL[k]) };
  });

  checks.sort((a, b) => RESULT_RANK[a.result] - RESULT_RANK[b.result] || (SEV_RANK[a.severity] ?? 3) - (SEV_RANK[b.severity] ?? 3));
  const count = (r) => checks.filter((c) => c.result === r).length;
  const passed = count('pass');
  const counted = passed + count('better') + count('fail');
  return { checks, passed, counted, unseen: count('unseen'), page: check ? { url: String(check.url || origin), ts: check.ts } : null,
    title: !check && !rows(requests).length ? 'Nothing to check yet' : `${passed} of ${counted} ${counted === 1 ? 'check passes' : 'checks pass'}`, visitor: forVisitor(checks, https) };
}

/** One or two sentences for someone who only visits the site. */
function forVisitor(checks, https) {
  const by = Object.fromEntries(checks.map((c) => [c.id, c]));
  const failed = (id) => by[id].result === 'fail';
  const first = !https ? (by.https.result === 'na' ? 'This is an address on your own computer.' : 'Your connection is not encrypted. Do not type anything private here.')
    : failed('https') ? 'Your connection is encrypted, but some parts of the page are not.' : 'Your connection is encrypted.';
  const second = failed('cors') ? 'Other sites may be able to read what this one shows you when you are logged in.'
    : failed('cookies') || failed('tokens') ? 'Scripts on the page may be able to read your login, so log out when you are done.'
      : failed('libraries') ? 'The site uses older building blocks with known weaknesses.'
        : failed('framing') ? 'The site does not protect itself against being shown inside another page.'
          : checks.some((c) => c.result === 'unseen') ? '' : 'Nothing else here needs your attention. The rest is for the people who run the site.';
  return [first, second].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------- settings to copy
export const SERVERS = { nginx: 'nginx', apache: 'Apache', caddy: 'Caddy', headers: 'Cloudflare Pages or Netlify (_headers)', express: 'Express (helmet)', next: 'Next.js' };

/** The headers to add or change, and the ones to hide, from the checks that did not pass. */
export function wantedSettings(checks, policy = '') {
  const open = checks.filter((c) => c.result === 'fail' || c.result === 'better');
  const headers = open.flatMap((c) => c.set || []);
  const csp = open.find((c) => c.id === 'csp' && c.severity !== 'low'); // a good policy with a small gap needs a word added, not a new policy
  if (csp && policy) headers.push({ name: 'Content-Security-Policy-Report-Only', value: policy, replace: csp.seen.some((s) => /^Content-Security-Policy-Report-Only:/.test(s.code || '')) });
  return { headers, hide: open.flatMap((c) => c.hide || []) };
}

/** A header value that means the same in every configuration format: no quotes, escapes, variables or line breaks. */
const plain = (v) => String(v).replace(/[^\x20-\x7e]|["\\$`{}%#<>]/g, '');
const q = (v) => `"${plain(v)}"`;

/** Which server to offer first, from what the site says about itself. */
export function guessServer(site) {
  const h = site?.headerCheck?.headers || {};
  const says = ['x-powered-by', 'server'].flatMap((k) => (Object.hasOwn(h, k) ? strings(h[k]) : [])).join(' ').toLowerCase();
  return [['next.js', 'next'], ['express', 'express'], ['netlify', 'headers'], ['caddy', 'caddy'], ['apache', 'apache']].find(([word]) => says.includes(word))?.[1] || 'nginx';
}

/** Ready configuration for one server. '' when there is nothing to set. */
export function serverSettings(server, { headers = [], hide = [] }) {
  if (!headers.length && !hide.length) return '';
  const again = headers.filter((x) => x.replace);
  const notes = [headers.some((x) => /includeSubDomains/.test(x.value) && x.name === 'Strict-Transport-Security') && 'includeSubDomains: leave it out if a subdomain only works without encryption.',
    headers.some((x) => x.name === 'Content-Security-Policy-Report-Only') && 'Report-Only: browsers only report. Enforce the policy when nothing is reported any more.'].filter(Boolean);
  const hidesServer = hide.includes('Server');
  const rest = hide.filter((x) => x !== 'Server');
  const js = (v) => `'${plain(v).replace(/'/g, "\\'")}'`;
  const elsewhere = hidesServer ? ['// The Server header comes from the server in front of this app: change it there.'] : [];

  if (server === 'nginx') {
    return ['# In the server { } block for https. A location { } with its own add_header lines needs these lines too.',
      ...notes.map((x) => `# ${x}`), hidesServer && 'server_tokens off;',
      (again.length || rest.length) && '# Hides what the app behind nginx sends. For PHP, write fastcgi_hide_header.',
      ...[...again.map((x) => x.name), ...rest].map((x) => `proxy_hide_header ${x};`),
      again.length && '# If nginx itself already sends one of these, remove the old add_header line.',
      ...headers.map((x) => `add_header ${x.name} ${q(x.value)} always;`)].filter(Boolean).join('\n');
  }
  if (server === 'apache') {
    return ['# In the VirtualHost for https or in .htaccess. Needs mod_headers: a2enmod headers', ...notes.map((x) => `# ${x}`),
      // an app's own headers are in another table than "always", so both would be sent
      ...[...again.map((x) => x.name), ...rest].map((x) => `Header onsuccess unset ${x}`), ...rest.map((x) => `Header always unset ${x}`),
      ...headers.map((x) => `Header always set ${x.name} ${q(x.value)}`),
      ...(hidesServer ? ['', '# In the main configuration, not in .htaccess', 'ServerTokens Prod', 'ServerSignature Off'] : [])].filter((x) => x != null && x !== false).join('\n');
  }
  if (server === 'caddy') {
    return ['# In the site block', ...notes.map((x) => `# ${x}`), 'header {', ...headers.map((x) => `\t${x.name} ${q(x.value)}`), ...hide.map((x) => `\t-${x}`),
      again.length && '\t# replace what the app sends', again.length && '\tdefer', '}'].filter(Boolean).join('\n');
  }
  if (server === 'headers') {
    const long = headers.some((x) => plain(x.value).length + x.name.length > 1990);
    return ['# File: _headers, in the folder you publish. It covers static files, not functions.', ...notes.map((x) => `# ${x}`), long && '# Cloudflare Pages allows 2000 characters per line, and the policy is longer.',
      hide.length && `# Cannot be changed here: ${hide.join(', ')}`, headers.length && '/*', ...headers.map((x) => `  ${x.name}: ${plain(x.value)}`)].filter(Boolean).join('\n');
  }
  if (server === 'next') {
    return ['// next.config.js: add these to your configuration', ...elsewhere, ...notes.map((x) => `// ${x}`), 'module.exports = {', rest.includes('X-Powered-By') && '  poweredByHeader: false,',
      ...(headers.length ? ['  async headers() {', '    return [{', "      source: '/:path*',", '      headers: [', ...headers.map((x) => `        { key: ${js(x.name)}, value: ${q(x.value)} },`), '      ],', '    }];', '  },'] : []), '};'].filter(Boolean).join('\n');
  }
  if (server === 'express') {
    const line = (x) => {
      if (x.name === 'Strict-Transport-Security') return `app.use(helmet.strictTransportSecurity({ maxAge: ${Number(/max-age=(\d+)/.exec(x.value)?.[1] || YEAR)}, includeSubDomains: ${/includeSubDomains/.test(x.value)}${/preload/.test(x.value) ? ', preload: true' : ''} }));`;
      if (x.name === 'X-Frame-Options') return `app.use(helmet.xFrameOptions({ action: ${js(x.value.toLowerCase())} }));`;
      if (x.name === 'X-Content-Type-Options') return 'app.use(helmet.xContentTypeOptions());';
      if (x.name === 'Referrer-Policy') return `app.use(helmet.referrerPolicy({ policy: ${js(x.value)} }));`;
      if (x.name === 'Content-Security-Policy-Report-Only') {
        return ['app.use(helmet.contentSecurityPolicy({', '  useDefaults: false,', '  reportOnly: true, // remove this line to enforce the policy', '  directives: {',
          ...plain(x.value).split('; ').map((d) => { const [k, ...s] = d.split(' '); return `    '${k}': [${s.map((v) => `"${v}"`).join(', ')}],`; }), '  },', '}));'].join('\n');
      }
      return `app.use((req, res, next) => { res.setHeader(${js(x.name)}, ${q(x.value)}); next(); }); // not part of helmet`;
    };
    const uses = headers.some((x) => x.name !== 'Permissions-Policy');
    return ['// Before your routes.', ...elsewhere, ...notes.map((x) => `// ${x}`), uses && "const helmet = require('helmet'); // version 7 or newer", rest.includes('X-Powered-By') && "app.disable('x-powered-by');", ...headers.map(line)].filter(Boolean).join('\n');
  }
  return '';
}

// ---------------------------------------------------------------- the report as text
const mdText = (s) => String(s).replace(/[\r\n]+/g, ' ').replace(/([\\`*_[\]<>|])/g, '\\$1');
const mdCode = (s) => { const t = String(s).replace(/[\r\n]+/g, ' '); const fence = '`'.repeat(Math.max(0, ...(t.match(/`+/g) || []).map((x) => x.length)) + 1); return fence.length > 1 ? `${fence} ${t} ${fence}` : `\`${t}\``; };
/** A list. Code that follows "text:" belongs to that text. */
function mdList(items) {
  let nested = false;
  return items.map((x) => {
    if (typeof x === 'string') { nested = x.endsWith(':'); return `- ${mdText(x)}`; }
    return `${nested ? '  ' : ''}- ${mdCode(x.code)}`;
  });
}

/** @param extra { settings: { label, text }, policy: string } */
export function securityMarkdown(report, { origin, date = new Date().toISOString().slice(0, 10), severityLabel = {}, settings, policy } = {}) {
  const out = [`# Security of ${mdText(String(origin || '').replace(/^https?:\/\//, ''))}`, '', `**${report.title}.** ${mdText(report.visitor)}`, '', `Seen while browsing, ${date}. Checked by SiteLore from recorded traffic, without sending requests.`, '',
    '| Check | Result | Weight |', '| --- | --- | --- |', ...report.checks.map((c) => `| ${mdText(c.name)} | ${RESULT_LABEL[c.result]} | ${c.severity ? severityLabel[c.severity] || c.severity : ''} |`)];
  for (const c of report.checks.filter((x) => x.result === 'fail' || x.result === 'better')) {
    out.push('', `## ${mdText(c.name)}: ${RESULT_LABEL[c.result].toLowerCase()}`, '', mdText(c.means), '', 'What was seen:', '', ...mdList(c.seen));
    if (c.fix.length) out.push('', 'How to fix it:', '', ...mdList(c.fix));
  }
  if (settings?.text) out.push('', `## Settings for ${settings.label}`, '', '```', settings.text, '```');
  if (policy) out.push('', '## Content security policy to try', '', 'Built from what was seen while browsing. Test it as Content-Security-Policy-Report-Only before you enforce it.', '', '```', `Content-Security-Policy-Report-Only: ${plain(policy)}`, '```');
  return `${redactString(out.join('\n'))}\n`;
}

/** Host names of trackers grouped for reading: [{ site, hosts }]. */
export function groupBySite(hosts) {
  const by = new Map();
  for (const x of hosts) by.set(siteOf(x.host), [...(by.get(siteOf(x.host)) || []), x]);
  return [...by].map(([site, list]) => ({ site, list }));
}
