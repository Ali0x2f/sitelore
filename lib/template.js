// URL normalisation: /users/123/posts?page=2 -> /users/{id}/posts?page
import { safeUrl } from './util.js';

/** Made of words, like getUserProfileSettingsV2? Random ids break up into one or two letters. */
export function isWordy(s) {
  const letters = s.replace(/[^A-Za-z]/g, '').length;
  const words = s.match(/[A-Z]?[a-z]{2,}|[A-Z]{2,}(?![a-z])/g) || [];
  return words.filter((w) => w.length >= 3 && /[aeiouy]/i.test(w)).join('').length >= letters * 0.75;
}
// what follows one of these is the name of a call, not an entry
const CALLS = /^(api|rpc|rest|ajax|functions?|actions?|methods?|v\d+(\.\d+)?)$/i;
const NUMBERED = /^(error|http|status|page|top|step|version|year|v)[-_]?\d+$/i;

const RULES = [
  [/^-?\d+$/, '{id}'],
  [/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/, '{coordinates}'],
  [/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, '{uuid}'],
  [/^[0-9a-f]{24}$/i, '{oid}'], // mongo ObjectId
  [/^[0-9a-f]{16,}$/i, '{hash}'],
  [/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/, '{date}'],
  [/^eyJ[\w-]+\.[\w-]+\.[\w-]*$/, '{jwt}'],
  [/^(?=.*\d)(?=.*[a-f])[0-9a-f]{7,15}$/, '{hash}'], // short commit ids
  [/^[a-z0-9]+(?:-[a-z0-9]+){3,}$/i, (s, before) => (s.length > 24 && !CALLS.test(before) ? '{slug}' : null)],
  [/^[A-Za-z0-9_-]{20,}$/, (s) => (/\d/.test(s) && /[A-Za-z]/.test(s) && !isWordy(s) ? '{token}' : null)],
  [/^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])[A-Za-z0-9_-]{10,19}$/, (s) => (isWordy(s) ? null : '{token}')],
  // order12345, sku-99812; but web2024, top100 and error-404 are names
  [/^[a-z]+([-_]\d{3,}|\d{4,})$/i, (s) => (NUMBERED.test(s) || /\D(19|20)\d\d$/.test(s) ? null : '{ref}')],
];

/** `before`: the part of the path in front of this one. */
export function templateSegment(seg, before = '') {
  let s;
  try { s = decodeURIComponent(seg); } catch { s = seg; }
  for (const [re, rep] of RULES) {
    if (re.test(s)) {
      const r = typeof rep === 'function' ? rep(s, before) : rep;
      if (r) return r;
    }
  }
  const file = /^(\d+)\.(json|xml)$/.exec(s); // /items/123.json
  return file ? `{id}.${file[2]}` : seg;
}

/** Path + sorted query keys, values dropped. Host kept only if different from the site origin. */
export function templateUrl(url, siteOrigin) {
  const u = safeUrl(url);
  if (!u) return url;
  const segs = u.pathname.split('/').map((s, i, all) => (s ? templateSegment(s, all[i - 1]) : s));
  let path = segs.join('/') || '/';
  // file-like assets: collapse hashed bundle names main.3f9a1c.js -> main.{h}.js
  path = path.replace(/([.-])[0-9a-f]{6,}(?=\.(js|css|map|woff2?|png|jpe?g|svg|webp)$)/i, '$1{h}');
  const keys = [...new Set([...u.searchParams.keys()])].sort();
  const q = keys.length ? '?' + keys.join('&') : '';
  const host = siteOrigin && u.origin === siteOrigin ? '' : u.origin;
  return host + path + q;
}

/** GraphQL op name from a request body (JSON or batched), or from ?operationName= */
export function graphqlOperation(url, requestBody) {
  const u = safeUrl(url);
  const fromQuery = u && (u.searchParams.get('operationName') || null);
  if (fromQuery) return fromQuery;
  if (!requestBody) return null;
  let body = requestBody;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { return null; }
  }
  const first = Array.isArray(body) ? body[0] : body;
  if (!first || typeof first !== 'object') return null;
  if (first.operationName) return first.operationName;
  const m = typeof first.query === 'string' && first.query.match(/(query|mutation|subscription)\s+(\w+)/);
  return m ? m[2] : first.query ? 'anonymous' : null;
}
