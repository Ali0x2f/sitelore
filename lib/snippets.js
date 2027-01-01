// A recorded request as code: curl, JavaScript, Python and PowerShell. Pure: no browser APIs.
// Recorded data is hostile. Whatever an address or a body contains, the code must stay one request:
// every value is quoted for its language, and characters a terminal acts on or that cannot be seen
// (Ctrl+C, escape sequences, direction marks) are written as escapes.
import { SENSITIVE_KEY } from './schema.js';
import { parseTemplate, shapeToSchema, sampleFromSchema } from './openapi.js';
import { isAuthScheme, redactBody, redactSchema, redactUrl } from './redact.js';
import { safeUrl, shellQuote, tryParseJSON } from './util.js';

export const LANGUAGES = { curl: 'curl', fetch: 'JavaScript fetch', python: 'Python requests', powershell: 'PowerShell' };

const HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g;
const HEADER_NAME = /^[\w!#$%&'*+.^`|~-]{1,100}$/;
const SECRET_HEADER = /auth|token|key|secret|session|csrf|xsrf|jwt|credential|signature|password/i;
const FORM = /^[^=&\s{[<]+=[^\n]*$/;
const FORM_TYPE = 'application/x-www-form-urlencoded';
const STORED = 4096; // characters of a request body that are kept

const has = (s, re) => s.search(re) >= 0; // for expressions with the g flag, which test() would advance
const hex = (n, width) => n.toString(16).padStart(width, '0');

// ---------------------------------------------------------------- masking
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*/g;
/** Would this number come out different after JSON.parse and JSON.stringify? (ids with 19 digits) */
const isLong = (n) => !Number.isFinite(Number(n)) || (String(Number(n)) !== n && n.replace(/[eE].*$/, '').replace(/^-?0*\.?0*|\D/g, '').length > 15);
const hasLongNumber = (text) => (text.match(JSON_TOKEN) || []).some((t) => t[0] !== '"' && isLong(t));

/** "--…", the line between the parts of a multipart form. */
const boundaryOf = (text) => (/name="/.test(text) && /^(--[^\r\n]+)\r?\n/.exec(text)?.[1]) || '';

/** Mask JSON inside the values of a form or query. Returns '' when there is nothing to change. */
function maskNested(params) {
  const before = [...params];
  const after = before.map(([k, v]) => [k, /^\s*[[{]/.test(v) ? maskBody(v) : v]);
  return after.some(([, v], i) => v !== before[i][1]) ? new URLSearchParams(after).toString() : '';
}

/** Mask a request or response body: secrets by name and by look, also in multipart forms and in JSON
 *  inside a form. Long numbers survive. */
export function maskBody(text) {
  if (typeof text !== 'string' || !text) return '';
  const boundary = boundaryOf(text);
  if (boundary) {
    return redactBody(text.split(boundary).map((part) => part.replace(/^([\s\S]*?name="([^"]*)"[\s\S]*?(\r?\n)\r?\n)[\s\S]*$/, (all, head, key, line) => (SENSITIVE_KEY.test(key) ? `${head}<redacted>${line}` : all))).join(boundary));
  }
  const json = tryParseJSON(text);
  if (json && typeof json === 'object') {
    if (!hasLongNumber(text)) return redactBody(text);
    const marked = text.replace(JSON_TOKEN, (t) => (t[0] !== '"' && isLong(t) ? `"\\u0000${t}"` : t));
    return redactBody(marked).replace(/"\\u0000(-?\d[\d.eE+-]*)"/g, '$1');
  }
  if (FORM.test(text)) {
    const masked = maskNested(new URLSearchParams(text));
    if (masked) return redactBody(masked);
  }
  return redactBody(text);
}

/** Mask an address. JSON inside a parameter (GraphQL over GET) is masked like a body. */
export function maskUrl(url) {
  const u = safeUrl(redactUrl(url));
  if (!u) return '';
  u.hash = ''; // never sent
  u.search = maskNested(u.searchParams) || u.search;
  return u.href.replace(/%3Csecret%3E|<secret>/gi, 'REDACTED');
}

// ---------------------------------------------------------------- the request
/** Half a character (a body cut in the middle of an emoji) cannot be sent by any of the tools. */
const whole = (s) => s.replace(/[\ud800-\udfff]/gu, '\ufffd');

function addressOf(endpoint, sample) {
  const recorded = [sample?.url, ...[...(endpoint.examples || [])].reverse()].map((u) => safeUrl(u)).find(Boolean);
  if (recorded) return { url: recorded.href };
  const t = parseTemplate(String(endpoint.template || '/'), endpoint.origin);
  const path = t.path.replace(/\{([^}]*)\}/g, (_, name) => `YOUR_${name.replace(/\W+/g, '_').toUpperCase() || 'VALUE'}`);
  const query = t.query.map((q) => `${encodeURIComponent(q)}=`).join('&');
  return { url: `${t.server}${path}${query ? `?${query}` : ''}`, made: true };
}

function bodyOf(endpoint, sample) {
  const recorded = typeof sample?.requestBody === 'string' ? sample.requestBody : '';
  if (/[\0\ufffd]/.test(recorded)) return { text: '', note: 'The body is not plain text, so it is left out.' };
  const cut = recorded.length > STORED && recorded.endsWith('…');
  if (recorded && !(cut && endpoint.reqSchema)) return { text: recorded, note: cut ? 'The body was too long to keep in full. The end is missing.' : '' };
  if (!endpoint.reqSchema) return { text: '' };
  const example = sampleFromSchema(shapeToSchema(redactSchema(endpoint.reqSchema)));
  const form = (endpoint.reqTypes || []).includes(FORM_TYPE) && !endpoint.reqTypes.includes('application/json');
  const text = form ? new URLSearchParams(Object.entries(example || {}).map(([k, v]) => [k, v == null ? '' : String(v)])).toString() : JSON.stringify(example);
  return { text, note: cut ? 'The body was too long to keep in full. This one is an example, made from its fields.' : 'The body is an example, made from the fields that were seen.' };
}

function typeOfBody(text, endpoint) {
  const boundary = boundaryOf(text).slice(2);
  if (boundary) return `multipart/form-data; boundary=${/^[\w'()+,./:=?-]+$/.test(boundary) ? boundary : JSON.stringify(boundary)}`;
  const seen = endpoint.reqTypes || [];
  if (tryParseJSON(text) !== undefined || (/^\s*[[{]/.test(text) && seen.includes('application/json'))) return 'application/json';
  if (FORM.test(text)) return FORM_TYPE;
  return 'text/plain;charset=UTF-8';
}

/** Headers that prove who you are, with placeholders. Only names are ever recorded, never values. */
function authOf(endpoint) {
  const headers = new Map();
  const others = [];
  let cookie = false;
  let scheme = null;
  const placeholder = (name) => headers.set(name.toLowerCase(), [name, `YOUR_${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`]);
  for (const a of (endpoint.auth || []).map(String)) {
    if (a === 'cookie') cookie = true;
    else if (/^x-/i.test(a) && HEADER_NAME.test(a)) placeholder(a);
    else if (!scheme || !isAuthScheme(scheme)) scheme = a.toLowerCase();
  }
  // an unknown scheme may be the start of the secret itself (a header with nothing but a token)
  if (scheme) headers.set('authorization', ['Authorization', scheme === 'bearer' ? 'Bearer YOUR_TOKEN' : scheme === 'basic' ? 'Basic YOUR_CREDENTIALS' : isAuthScheme(scheme) ? `${scheme} YOUR_TOKEN` : 'YOUR_AUTHORIZATION']);
  for (const name of (endpoint.reqHeaderNames || []).map(String)) {
    if (!HEADER_NAME.test(name) || headers.has(name.toLowerCase())) continue;
    if (SECRET_HEADER.test(name)) placeholder(name); else others.push(name);
  }
  return { cookie, headers: [...headers.values()], others };
}

/**
 * The newest recorded request of an endpoint, safe to share, or null when it is not a web request.
 * @returns {{ method, url, headers: [name, value][], cookie: boolean, body: string, type: string, notes: string[] } | null}
 */
export function requestOf(endpoint, samples = []) {
  const anyMethod = endpoint?.method === 'ANY';
  const method = anyMethod ? 'GET' : String(endpoint?.method || '').toUpperCase();
  if (!/^[A-Z][A-Z-]{0,19}$/.test(method) || method === 'INLINE' || /^wss?:/i.test(endpoint.template)) return null;
  const newest = [...(samples || [])].filter(Boolean).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const sample = (method !== 'GET' && newest.find((s) => s.requestBody)) || newest[0];
  const address = addressOf(endpoint, sample);
  const url = maskUrl(address.url);
  if (!/^https?:/i.test(url)) return null;
  const notes = [];
  if (anyMethod) notes.push('The method is not known. GET is assumed.');
  if (address.made) notes.push('This address was found, but not seen in use. It may need other values.');
  const found = bodyOf(endpoint, sample);
  if (found.note) notes.push(found.note);
  const body = whole(maskBody(found.text));
  const auth = authOf(endpoint);
  if (/REDACTED|<(redacted|secret|hidden)>|%3C(redacted|secret|hidden)%3E/i.test(url + body)) notes.push('Secrets and personal values are masked. Put in your own.');
  if (auth.others.length) notes.push(`The site also sends ${auth.others.join(', ')}. Only the names are recorded.`);
  return { method, url, headers: auth.headers, cookie: auth.cookie, body, type: body ? typeOfBody(body, endpoint) : '', notes };
}

// ---------------------------------------------------------------- quoting
/** For bash and zsh. $'…' only when there is something to escape: plain quotes read better. */
export function bashString(s) {
  if (!has(s, HIDDEN_CHARS)) return shellQuote(s);
  const bytes = (c) => [...new TextEncoder().encode(c)].map((b) => `\\x${hex(b, 2)}`).join('');
  const escape = { '\n': '\\n', '\r': '\\r', '\t': '\\t', '\\': '\\\\', "'": "\\'", '!': '\\x21' };
  return `$'${s.replace(/[\\'!]/g, (c) => escape[c]).replace(HIDDEN_CHARS, (c) => escape[c] || bytes(c))}'`;
}

/** For JavaScript and Python: both read a JSON string the same way. */
export const quoted = (s) => JSON.stringify(s).replace(HIDDEN_CHARS, (c) => `\\u${hex(c.charCodeAt(0), 4)}`);

/** PowerShell takes typographic quotes for quotes, too. */
export function powershellString(s) {
  if (!has(s, HIDDEN_CHARS)) return `'${s.replace(/['\u2018-\u201b]/g, '$&$&')}'`;
  return `"${s.replace(/[`$"\u201c-\u201e]/g, '`$&').replace(HIDDEN_CHARS, (c) => ({ '\n': '`n', '\r': '`r', '\t': '`t' }[c] || `$([char]0x${hex(c.charCodeAt(0), 4)})`))}"`;
}

/** JSON as a value written in the language itself, or undefined when that would change it. */
function parsedBody(req) {
  if (req.type !== 'application/json' || hasLongNumber(req.body) || req.body.includes('__proto__')) return undefined;
  try { return JSON.parse(req.body); } catch { return undefined; }
}

function pythonValue(v, pad) {
  if (v === null) return 'None';
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'string') return quoted(v);
  if (typeof v !== 'object') return String(v);
  const inner = `${pad}    `;
  const list = Array.isArray(v) ? v.map((x) => inner + pythonValue(x, inner)) : Object.entries(v).map(([k, x]) => `${inner}${quoted(k)}: ${pythonValue(x, inner)}`);
  const [open, close] = Array.isArray(v) ? '[]' : '{}';
  return list.length ? `${open}\n${list.join(',\n')},\n${pad}${close}` : open + close;
}

const javascriptValue = (v, pad) => JSON.stringify(v, null, 2).replace(/\n/g, `\n${pad}`).replace(HIDDEN_CHARS, (c) => (c === '\n' ? c : `\\u${hex(c.charCodeAt(0), 4)}`));

// ---------------------------------------------------------------- the languages
const WRITE = {
  curl({ method, url, headers, cookie, body, type }) {
    const all = [...headers, ...(cookie ? [['Cookie', 'YOUR_COOKIES']] : []), ...(type ? [['Content-Type', type]] : [])];
    const options = [method === 'HEAD' ? '--head' : method === 'GET' && !body ? '' : `-X ${method}`,
      /[[\]{}]/.test(url) ? '--globoff' : '', // brackets in an address are a pattern to curl
      bashString(url)].filter(Boolean).join(' ');
    return [`curl ${options}`, ...all.map(([k, v]) => `-H ${bashString(`${k}: ${v}`)}`), ...(body ? [`--data-raw ${bashString(body)}`] : [])].join(' \\\n  ');
  },

  fetch(req) {
    const { method, url, headers, cookie, body, type } = req;
    const all = [...headers, ...(type ? [['Content-Type', type]] : [])];
    const value = parsedBody(req);
    const options = [
      method === 'GET' ? '' : `  method: ${quoted(method)},`,
      all.length ? `  headers: {\n${all.map(([k, v]) => `    ${quoted(k)}: ${quoted(v)},`).join('\n')}\n  },` : '',
      cookie ? '  credentials: "include",' : '',
      body ? `  body: ${value === undefined ? quoted(body) : `JSON.stringify(${javascriptValue(value, '  ')})`},` : ''].filter(Boolean);
    return `const response = await fetch(${quoted(url)}${options.length ? `, {\n${options.join('\n')}\n}` : ''});\nconsole.log(response.status, await response.text());`;
  },

  python(req) {
    const { method, url, headers, cookie, body, type } = req;
    const value = parsedBody(req);
    const all = [...headers, ...(cookie ? [['Cookie', 'YOUR_COOKIES']] : []), ...(type && value === undefined ? [['Content-Type', type]] : [])];
    const named = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method);
    const args = [...(named ? [] : [quoted(method)]), quoted(url),
      ...(all.length ? [`headers={\n${all.map(([k, v]) => `        ${quoted(k)}: ${quoted(v)},`).join('\n')}\n    }`] : []),
      // text would be sent as latin-1 by some versions, so it is encoded here
      ...(!body ? [] : value === undefined ? [`data=${quoted(body)}.encode("utf-8")`] : [`json=${pythonValue(value, '    ')}`])];
    return `import requests\n\nresponse = requests.${named ? method.toLowerCase() : 'request'}(\n${args.map((a) => `    ${a},`).join('\n')}\n)\nprint(response.status_code, response.text)`;
  },

  powershell({ method, url, headers, cookie, body, type }) {
    const q = powershellString;
    const standard = ['Get', 'Head', 'Post', 'Put', 'Delete', 'Options', 'Patch', 'Trace'].find((m) => m.toUpperCase() === method);
    const lines = [];
    // a Cookie header is dropped by Windows PowerShell: cookies belong to a session there
    if (cookie) lines.push('$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession', `$session.Cookies.SetCookies(${q(new URL(url).origin)}, 'YOUR_COOKIE_NAME=YOUR_COOKIE_VALUE')`);
    if (headers.length) lines.push(`$headers = @{\n${headers.map(([k, v]) => `  ${q(k)} = ${q(v)}`).join('\n')}\n}`);
    if (body) lines.push(`$body = ${q(body)}`);
    lines.push(['Invoke-RestMethod', `-Uri ${q(url)}`, standard ? `-Method ${standard}` : `-CustomMethod ${q(method)}`, cookie ? '-WebSession $session' : '', headers.length ? '-Headers $headers' : '',
      body ? `-ContentType ${q(type)}` : '',
      // Windows PowerShell sends text as latin-1
      body ? `-Body ${/[^\x20-\x7e]/.test(body) ? '([System.Text.Encoding]::UTF8.GetBytes($body))' : '$body'}` : ''].filter(Boolean).join(' '));
    return lines.join('\n');
  },
};

/** The code, and what to know about it. `language` is a key of LANGUAGES. */
export function snippet(language, req) {
  const kind = Object.hasOwn(WRITE, language) ? language : 'curl';
  const browser = kind === 'fetch';
  const notes = [...req.notes];
  // fetch and Windows PowerShell refuse to send a body with GET, and nothing sends one with HEAD
  const without = req.body && (req.method === 'HEAD' || (req.method === 'GET' && (browser || kind === 'powershell')));
  if (without) notes.unshift(`The site sent a body with this ${req.method} request. ${LANGUAGES[kind]} cannot do that, so it is left out.`);
  if (req.headers.length || (req.cookie && !browser)) notes.push('Replace what starts with YOUR_. Login data is never put into copied code.');
  if (req.cookie && browser) notes.push('Run it on a page of the site: your browser adds the cookies itself.');
  return { code: WRITE[kind](without ? { ...req, body: '', type: '' } : req), notes };
}
