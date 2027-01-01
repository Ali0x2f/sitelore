// Strip secrets before anything leaves the machine (LLM prompts) or gets exported.
import { SENSITIVE_KEY } from './schema.js';
import { isWordy } from './template.js';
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
// /reset/Zk29… and /invite/Zk29…: whoever has the address can use it
const SECRET_PATH = /(\/(?:invit(?:e|ation)s?|(?:password[-_]?)?reset(?:[-_]?password)?|verif(?:y|ication)(?:[-_]?email)?|confirm(?:ation)?s?|activat(?:e|ion)|magic(?:[-_]?links?)?|unsubscribe|tokens?|auth|login|sso|sessions?|recover(?:y)?)\/)([\w~-]{16,})(?=[/?#&\s"'<>|·)]|$)/gi;
const LOGIN = /(\b[a-z][a-z\d+.-]{1,20}:\/\/)[^\s/?#@"'<>]+@/gi; // https://user:password@host

/** Mask the secret parameters of every web address in a text. */
export function redactQuery(s) {
  if (typeof s !== 'string' || !/[=@/]|%3D/i.test(s)) return s;
  return s.replace(LOGIN, '$1').replace(QUERY, (all, start, key, eq, value) => {
    if (!isPrivateParam(key)) return `${start}${key}${eq}${redactQuery(redactNested(value))}`; // the value may be an address too
    const rest = start.startsWith('%') ? /%26.*$/i.exec(value)?.[0] || '' : '';
    return `${start}${key}${eq}REDACTED${rest && redactQuery(rest)}`;
  }).replace(SECRET_PATH, (all, start, value) => (/\d/.test(value) && /[a-z]/i.test(value) && !isWordy(value) ? `${start}REDACTED` : all));
}
/** JSON, XML or a GraphQL query inside a parameter: what it names as secret is masked there too. */
function redactNested(value) {
  if (!/%22|%3C/i.test(value)) return value;
  let text;
  try { text = decodeURIComponent(value.replace(/\+/g, '%20')); } catch { return value; }
  const out = maskInside(text, SENSITIVE_KEY, MASKED);
  return out === text ? value : encodeURIComponent(out);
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
  return typeof v === 'string' ? redactString(maskInside(v, SENSITIVE_KEY, MASKED, depth)) : v;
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
const TYPED_SECRET = /(pass(_?(word|wd|phrase|code))?|passwort|contrase(n|ñ)a|(^|_)pwd|(^|_)pin|otp|cvv2?|cvc2?|card[_-]*num(ber)?|(^|_)cc[_-]*num(ber)?|secret|security[_-]*code)([_-]*(confirm(ation|ed)?|repeat(ed)?|again|verif(y|ication)|check|first|second|new|old|current|\d{1,2}))*$/i;
// user[password], user.password and passwordConfirm are all spelled with _ before they are compared
const TYPED = { test: (name) => TYPED_SECRET.test(String(name).slice(0, 200).replace(/[[\].]+/g, '_').replace(/_+$/, '').replace(/([a-z\d])([A-Z])/g, '$1_$2')) };
const LEAF = { test: () => true };
const HIDDEN = '<hidden>';
const MASKED = '<redacted>';
const FORM = /^[^=&\s{[<]+=[^\n]*$/;

const MAY_NAME = /^\s*[[{<]|:\s*\\*"/; // a text that can hold named values itself
/** Blank what `re` names in a text that is no JSON, or only a part of it: "key": "value", <key>value</key>, and the
 *  key: "value" of a GraphQL query, also where its quotes are escaped. */
function maskText(text, re, mask) {
  let out = text.replace(/("((?:[^"\\]|\\.){1,80})"\s*:\s*)("(?:[^"\\]|\\.)*"?|-?\d[\d.eE+-]*)/g, (all, head, key) => (re.test(key) ? `${head}"${mask}"` : all));
  out = out.replace(/\b([A-Za-z_]\w{0,60})(\s*:\s*)("""|\\*")((?:(?!\3)(?:\\.|[^\\]))*)(\3|$)/g, (all, key, sep, quote, value, end) => (value && re.test(key) ? `${key}${sep}${quote}${mask}${end}` : all));
  if (!out.includes('<')) return out;
  return out.replace(/<((?:[\w-]{1,60}:)?([\w.-]{1,80}))(\s[^<>]*)?>((?:<!\[CDATA\[[\s\S]*?\]\]>|[^<])+)<\/\1>/g, (all, tag, key, attributes, value) => (re.test(key) && value.trim() ? `<${tag}${attributes || ''}>${mask.replace(/[<>]/g, '')}</${tag}>` : all))
    .replace(/<[\w:.-]+\s[^<>]*>/g, (tag) => tag.replace(/([\s:])([\w.-]{1,80})(\s*=\s*)"([^"]+)"/g, (all, space, key, eq) => (re.test(key) ? `${space}${key}${eq}"${mask.replace(/[<>]/g, '')}"` : all)));
}

/** The same for a parsed value. Strings are looked into: JSON, XML and queries travel inside JSON. */
function maskValue(v, re, mask, found, depth = 0) {
  if (typeof v === 'string') {
    const out = maskInside(v, re, mask, depth + 1);
    if (out !== v) found.n++;
    return out;
  }
  if (depth > 12 || !v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => maskValue(x, re, mask, found, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => {
    const named = re.test(k);
    if (named && re === TYPED && x && typeof x === 'object') return [k, maskValue(x, LEAF, mask, found, depth + 1)]; // plainPassword: { first, second }
    if (x === null || typeof x === 'object' || !named) return [k, maskValue(x, re, mask, found, depth + 1)];
    found.n++;
    return [k, mask];
  }));
}

/** Any text. Comes back untouched, character for character, when there is nothing to mask. */
function maskInside(text, re, mask, depth = 0) {
  if (depth > 12 || !MAY_NAME.test(text)) return text;
  const json = /^\s*[[{]/.test(text) ? tryParseJSON(text) : null;
  if (!json || typeof json !== 'object') return maskText(text, re, mask);
  const found = { n: 0 };
  maskValue(json, re, mask, found, depth);
  return found.n ? rewriteJSON(text, (v) => maskValue(v, re, mask, found, depth)) : text;
}

function maskForm(text, re, mask) {
  const before = [...new URLSearchParams(text)];
  const after = before.map(([k, v]) => [k, re.test(k) ? mask : maskInside(v, re, mask)]);
  return after.some(([, v], i) => v !== before[i][1]) ? new URLSearchParams(after).toString() : text;
}

const maskParts = (text, re, mask) => text.replace(/(name="([^"]+)"[^\r\n]*(?:\r?\n[^\r\n]+)*\r?\n\r?\n)([^\r\n]*)/g, (all, head, key) => (re.test(key) ? head + mask : all));

function maskBody(text, re, mask) {
  if (/name="/.test(text) && /^--/.test(text)) return maskText(maskParts(text, re, mask), re, mask); // multipart/form-data
  return FORM.test(text) ? maskForm(text, re, mask) : maskInside(text, re, mask);
}

/** Remove typed passwords, PINs and card numbers from a request body. */
export const scrubTyped = (body) => (typeof body === 'string' && body ? maskBody(body, TYPED, HIDDEN) : body);

/** Mask a stored request/response body for sharing: sensitive keys and token-like strings. */
export function redactBody(text) {
  if (typeof text !== 'string' || !text) return text;
  const json = rewriteJSON(text, (v) => redactJSON(v));
  return json !== undefined ? json : redactString(maskBody(text, SENSITIVE_KEY, MASKED));
}

/** What the technology rules matched on: never the value of a cookie, which can be a login. */
export const cleanEvidence = (text) => (typeof text === 'string' ? text.replace(/(^| · )(cookie [^:·]+|header (?:set-)?cookie): .*?(?= · |$)/gs, '$1$2') : text);

/** A page's form fields and meta tags: the names say which values are secrets (CSRF tokens, for one). */
export function redactPage(page) {
  const named = (name, value) => (value && SENSITIVE_KEY.test(String(name).replace(HARMLESS, '')) ? MASKED : value);
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    ...page,
    ...(page.meta && typeof page.meta === 'object' ? { meta: Object.fromEntries(Object.entries(page.meta).map(([k, v]) => [k, named(k, v)])) } : {}),
    ...(page.forms ? { forms: list(page.forms).map((f) => ({ ...f, fields: list(f?.fields).map((x) => ({ ...x, value: named(x?.name, x?.value) })) })) } : {}),
  };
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

const cleanSite = (site) => (site?.tech && typeof site.tech === 'object' ? { ...site, tech: Object.fromEntries(Object.entries(site.tech).map(([k, t]) => [k, t?.evidence ? { ...t, evidence: cleanEvidence(t.evidence) } : t])) } : site);

/** Make an exported knowledge base safe to share. Cookie/storage values are handled by the caller. */
export function redactExport(exp) {
  const endpoints = (exp.endpoints || []).map((e) => ({
    ...e, auth: authNames(e.auth), schema: redactSchema(e.schema), reqSchema: redactSchema(e.reqSchema),
    ...(e.ws?.messages ? { ws: { ...e.ws, messages: Object.fromEntries(Object.entries(e.ws.messages).map(([k, m]) => [k, { ...m, schema: redactSchema(m.schema), example: redactBody(m.example) }])) } } : {}),
  }));
  return {
    ...exp, endpoints: redactDeep(endpoints),
    site: redactDeep(cleanSite(exp.site)), requests: redactDeep((exp.requests || []).map((r) => (r?.auth ? { ...r, auth: authNames(r.auth) } : r))), history: redactDeep(exp.history || []),
    graphql: redactDeep(exp.graphql, redactQuery), // hashes of persisted queries look like secrets but are not
    samples: (exp.samples || []).map((s) => ({ ...s, body: redactBody(s.body), requestBody: redactBody(s.requestBody) })),
    wsframes: (exp.wsframes || []).map((f) => ({ ...f, data: redactBody(f.data) })),
    pages: redactDeep((exp.pages || []).map(redactPage)), findings: redactDeep(exp.findings || []),
  };
}
