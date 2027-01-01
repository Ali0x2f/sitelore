// Strip secrets before anything leaves the machine (LLM prompts) or gets exported.
import { SENSITIVE_KEY } from './schema.js';
import { safeUrl, tryParseJSON } from './util.js';

const SECRET_QS = /(token|key|sig|signature|auth|password|pass|secret|session|code|ticket|jwt|access|credential)/i;
// ordinary words that happen to contain one of those
const HARMLESS = /key_?words?|keyboard|monkey|(sort|order|group)[_-]?key|author(?!i[sz])(s|_?names?)?|(zip|post|postal|country|lang|language|currency|region|state|city|color|colour|bar|qr|status|error)[_-]?code|encode[dr]?|decode[dr]?|unicode|passages?|passengers?|compass|accessor(y|ies)|accessib\w*|design\w*|sign(al|age)\w*|insight\w*/gi;
const PERSONAL_QS = /^(e-?mail(_?address)?|phone(_?number)?|mobile|tel)$/i;
/** Does a parameter with this name hold a secret, an e-mail address or a phone number? */
const isPrivateParam = (name) => SECRET_QS.test(name.replace(HARMLESS, '')) || PERSONAL_QS.test(name);
const SECRET_VALUE = [
  /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/g, // JWT
  /\b(sk|pk|rk)_(live|test)_[\w]{10,}/g, // Stripe
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS key id
  /\bAIza[\w-]{35}\b/g, // Google API key
  /\bgh[pousr]_[\w]{30,}\b/g, // GitHub
  /\bxox[abprs]-[\w-]{10,}/g, // Slack
  /\b[A-Fa-f0-9]{40,}\b/g, // long hex secrets
];

// ?token=… inside any text, also in an address that is itself a parameter (%3Ftoken%3D…)
// an e-mail address anywhere in a text, but not library@next.min.js
const EMAIL = /[\w.+-]{1,64}(?:@|%40)(?=[a-z])(?:[a-z\d-]{1,63}\.){1,6}(?!(?:m?js|css|json|map|html?|png|jpe?g|svg|gif|webp|woff2?|tgz|zip)(?![a-z]))[a-z]{2,24}(?![\w-]|\.[a-z])/gi;
const QUERY = /([?&;#]|%3F|%26)([\w.\-[\]]{1,80}?)(=|%3D)([^&#\s"'<>|·]+)/gi;
const LOGIN = /(\b[a-z][a-z\d+.-]{1,20}:\/\/)[^\s/?#@"'<>]+@/gi; // https://user:password@host

/** Mask the secret parameters of every web address in a text. */
export function redactQuery(s) {
  if (typeof s !== 'string' || !/[=@]|%3D/i.test(s)) return s;
  return s.replace(LOGIN, '$1').replace(QUERY, (all, start, key, eq, value) => {
    if (!isPrivateParam(key)) return `${start}${key}${eq}${redactQuery(value)}`; // the value may be an address too
    const rest = start.startsWith('%') ? /%26.*$/i.exec(value)?.[0] || '' : '';
    return `${start}${key}${eq}REDACTED${rest && redactQuery(rest)}`;
  });
}

// how a request proves who you are: names of schemes and headers, never what follows them
const SCHEMES = new Set(['bearer', 'basic', 'digest', 'negotiate', 'ntlm', 'hawk', 'token', 'jwt', 'apikey', 'api-key', 'key', 'oauth', 'hmac', 'dpop', 'aws4-hmac-sha256']);
export const isAuthScheme = (name) => SCHEMES.has(name);
/** One entry of a record's `auth`, safe to keep: some sites send an Authorization header that is nothing but the
 *  token, and its first word is then the secret itself. */
export function authName(name) {
  const a = String(name || '').toLowerCase();
  return a === 'cookie' || SCHEMES.has(a) || /^x-(api-key|auth|access-token|csrf|xsrf)[\w-]{0,40}$/.test(a) ? a : 'authorization';
}
export const authNames = (list) => [...new Set((Array.isArray(list) ? list : []).map(authName))];

export function redactString(s) {
  if (typeof s !== 'string') return s;
  let out = redactQuery(s);
  for (const re of SECRET_VALUE) out = out.replace(re, '<secret>');
  return /@|%40/.test(out) ? out.replace(EMAIL, '<email>') : out;
}

export function redactUrl(url) {
  const u = safeUrl(url);
  if (!u) return redactString(url);
  for (const [k] of [...u.searchParams]) if (isPrivateParam(k)) u.searchParams.set(k, 'REDACTED');
  u.username = ''; u.password = '';
  return redactString(u.toString());
}

/** Deep-redact a JSON value: sensitive keys masked, token-looking strings masked. */
export function redactJSON(v, depth = 0) {
  if (depth > 12) return '…';
  if (Array.isArray(v)) return v.map((x) => redactJSON(x, depth + 1));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, val] of Object.entries(v)) {
      o[k] = SENSITIVE_KEY.test(k) && (typeof val === 'string' || typeof val === 'number') ? '<redacted>' : redactJSON(val, depth + 1);
    }
    return o;
  }
  return typeof v === 'string' ? redactString(v) : v;
}

/** Shrink a JSON value for prompts: arrays to N items, strings to M chars, depth capped. */
export function shrinkJSON(v, { arr = 2, str = 60, depth = 5 } = {}, d = 0) {
  if (d > depth) return '…';
  if (Array.isArray(v)) {
    const out = v.slice(0, arr).map((x) => shrinkJSON(x, { arr, str, depth }, d + 1));
    if (v.length > arr) out.push(`…+${v.length - arr}`);
    return out;
  }
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, val] of Object.entries(v).slice(0, 30)) o[k] = shrinkJSON(val, { arr, str, depth }, d + 1);
    return o;
  }
  if (typeof v === 'string' && v.length > str) return v.slice(0, str) + '…';
  return v;
}

// ---- numbers JavaScript cannot hold (ids with 19 digits) have to survive a change to the JSON around them
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*/g;
/** Would this number come out different after JSON.parse and JSON.stringify? */
const isLong = (n) => !Number.isFinite(Number(n)) || (String(Number(n)) !== n && n.replace(/[eE].*$/, '').replace(/^-?0*\.?0*|\D/g, '').length > 15);
export const hasLongNumber = (text) => (text.match(JSON_TOKEN) || []).some((t) => t[0] !== '"' && isLong(t));
/** Change JSON text through `change(value)`, or undefined when it is not an object or a list. */
function rewriteJSON(text, change) {
  const json = tryParseJSON(text);
  if (!json || typeof json !== 'object') return undefined;
  if (!hasLongNumber(text)) return JSON.stringify(change(json));
  const marked = text.replace(JSON_TOKEN, (t) => (t[0] !== '"' && isLong(t) ? `"\\u0000${t}"` : t));
  return JSON.stringify(change(JSON.parse(marked))).replace(/"\\u0000(-?\d[\d.eE+-]*)"/g, '$1');
}

// ---- request bodies: fields named like a password, PIN or card number are blanked before storing
const TYPED_SECRET = /(pass(word|wd|phrase|code)?$|^pwd$|_pwd$|^pin$|otp$|cvv|cvc|card_?-?num(ber)?|^cc-?_?num(ber)?|secret$|security_?-?code)/i;
const HIDDEN = '<hidden>';

function scrubJSON(v, depth = 0) {
  if (depth > 12 || !v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => scrubJSON(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, TYPED_SECRET.test(k) && x !== null && typeof x !== 'object' ? HIDDEN : scrubJSON(x, depth + 1)]));
}

function hasTyped(v, depth = 0) {
  if (depth > 12 || !v || typeof v !== 'object') return false;
  return Object.entries(v).some(([k, x]) => (!Array.isArray(v) && TYPED_SECRET.test(k) && x !== null && typeof x !== 'object') || hasTyped(x, depth + 1));
}

const FORM = /^[^=&\s{[<]+=[^\n]*$/;

/** Blank "key": "value" pairs in JSON text that cannot be parsed (usually because it was cut). */
function maskPairs(text, re, mask) {
  return text.replace(/("((?:[^"\\]|\\.){1,80})"\s*:\s*)("(?:[^"\\]|\\.)*"?|-?\d[\d.eE+-]*)/g, (all, head, key) => (re.test(key) ? `${head}"${mask}"` : all));
}

function maskForm(text, re, mask) {
  const p = new URLSearchParams(text);
  for (const k of [...new Set(p.keys())]) if (re.test(k)) p.set(k, mask);
  return p.toString();
}

/** Remove typed passwords, PINs and card numbers from a request body. */
export function scrubTyped(body) {
  if (typeof body !== 'string' || !body) return body;
  const json = tryParseJSON(body);
  if (json && typeof json === 'object') return hasTyped(json) ? rewriteJSON(body, (v) => scrubJSON(v)) : body; // as it was sent
  if (/name="/.test(body)) { // multipart/form-data
    return body.replace(/(name="([^"]+)"[^\r\n]*(?:\r?\n[^\r\n]+)*\r?\n\r?\n)([^\r\n]*)/g, (all, head, key) => (TYPED_SECRET.test(key) ? head + HIDDEN : all));
  }
  if (FORM.test(body)) return [...new URLSearchParams(body).keys()].some((k) => TYPED_SECRET.test(k)) ? maskForm(body, TYPED_SECRET, HIDDEN) : body;
  return maskPairs(body, TYPED_SECRET, HIDDEN);
}

/** Mask a stored request/response body for sharing: sensitive keys and token-like strings. */
export function redactBody(text) {
  if (typeof text !== 'string' || !text) return text;
  const json = rewriteJSON(text, (v) => redactJSON(v));
  if (json !== undefined) return json;
  if (FORM.test(text)) return redactString(maskForm(text, SENSITIVE_KEY, '<redacted>'));
  return redactString(maskPairs(text, SENSITIVE_KEY, '<redacted>'));
}

/** Token-like strings masked anywhere inside a record; the structure stays. */
export function redactDeep(v, mask = redactString, depth = 0) {
  if (typeof v === 'string') return mask(v);
  if (!v || typeof v !== 'object' || depth > 20) return v;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, mask, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x, mask, depth + 1)]));
}

/** Schema nodes keep one example value per field: drop it for sensitive fields. */
export function redactSchema(node, sensitive = false) {
  if (!node || typeof node !== 'object') return node;
  const out = { ...node };
  if (out.ex !== undefined) { if (sensitive || ['email', 'phone', 'jwt', 'ip'].includes(out.f)) delete out.ex; else out.ex = redactString(out.ex); }
  if (out.props) out.props = Object.fromEntries(Object.entries(out.props).map(([k, c]) => [k, redactSchema(c, sensitive || SENSITIVE_KEY.test(k))]));
  if (out.items) out.items = redactSchema(out.items, sensitive);
  return out;
}

/** Make an exported knowledge base safe to share. Cookie/storage values are handled by the caller. */
export function redactExport(exp) {
  const endpoints = (exp.endpoints || []).map((e) => ({
    ...e, auth: authNames(e.auth), schema: redactSchema(e.schema), reqSchema: redactSchema(e.reqSchema),
    ...(e.ws?.messages ? { ws: { ...e.ws, messages: Object.fromEntries(Object.entries(e.ws.messages).map(([k, m]) => [k, { ...m, schema: redactSchema(m.schema), example: redactBody(m.example) }])) } } : {}),
  }));
  return {
    ...exp, endpoints: redactDeep(endpoints),
    site: redactDeep(exp.site), requests: redactDeep((exp.requests || []).map((r) => (r?.auth ? { ...r, auth: authNames(r.auth) } : r))), history: redactDeep(exp.history || []),
    graphql: redactDeep(exp.graphql, redactQuery), // hashes of persisted queries look like secrets but are not
    samples: (exp.samples || []).map((s) => ({ ...s, body: redactBody(s.body), requestBody: redactBody(s.requestBody) })),
    wsframes: (exp.wsframes || []).map((f) => ({ ...f, data: redactBody(f.data) })),
    pages: redactDeep(exp.pages || []), findings: redactDeep(exp.findings || []),
  };
}
