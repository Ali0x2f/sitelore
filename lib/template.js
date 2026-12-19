// URL normalisation: /users/123/posts?page=2 -> /users/{id}/posts?page
import { safeUrl } from './util.js';

const RULES = [
  [/^\d+$/, '{id}'],
  [/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, '{uuid}'],
  [/^[0-9a-f]{24}$/i, '{oid}'], // mongo ObjectId
  [/^[0-9a-f]{16,}$/i, '{hash}'],
  [/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/, '{date}'],
  [/^eyJ[\w-]+\.[\w-]+\.[\w-]*$/, '{jwt}'],
  [/^[A-Za-z0-9_-]{22,}$/, (s) => (/\d/.test(s) && /[A-Za-z]/.test(s) ? '{token}' : null)],
  [/^[a-z0-9]+(?:-[a-z0-9]+){3,}$/i, (s) => (s.length > 24 ? '{slug}' : null)],
  [/^[a-z]+[-_]?\d{3,}$/i, '{ref}'], // e.g. order12345, sku-99812
];

export function templateSegment(seg) {
  let s;
  try { s = decodeURIComponent(seg); } catch { s = seg; }
  for (const [re, rep] of RULES) {
    if (re.test(s)) {
      const r = typeof rep === 'function' ? rep(s) : rep;
      if (r) return r;
    }
  }
  return seg;
}

/** Path + sorted query keys, values dropped. Host kept only if different from the site origin. */
export function templateUrl(url, siteOrigin) {
  const u = safeUrl(url);
  if (!u) return url;
  const segs = u.pathname.split('/').map((s) => (s ? templateSegment(s) : s));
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
