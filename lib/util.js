// Pure helpers shared by background, dashboard and tests. No browser APIs here.

const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.jp', 'co.kr',
  'com.br', 'com.cn', 'com.mx', 'com.tr', 'co.in', 'co.nz', 'co.za', 'com.sg', 'com.hk',
  'github.io', 'herokuapp.com', 'vercel.app', 'netlify.app', 'pages.dev', 'web.app',
  'firebaseapp.com', 'cloudfront.net', 'azurewebsites.net', 'appspot.com',
]);

const GENERIC_SLD = new Set(['co', 'com', 'net', 'org', 'gov', 'gob', 'gouv', 'go', 'edu', 'ac', 'or', 'ne', 'nom', 'mil']);

export function safeUrl(u) {
  try { return new URL(u); } catch { return null; }
}

export function originOf(u) {
  const p = safeUrl(u);
  return p && /^https?:$/.test(p.protocol) ? p.origin : null;
}

/** Approximate eTLD+1 ("registrable domain"), good enough for 1st/3rd-party split. */
export function siteOf(host) {
  if (!host) return '';
  host = host.toLowerCase().replace(/\.$/, '');
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host; // IP
  const parts = host.split('.');
  if (parts.length <= 2) return host;
  const last2 = parts.slice(-2).join('.');
  if (MULTI_PART_TLDS.has(last2)) return parts.slice(-3).join('.');
  // country domains with a generic second level: shop.co.il, news.com.ar, uni.ac.at
  if (parts[parts.length - 1].length === 2 && GENERIC_SLD.has(parts[parts.length - 2])) return parts.slice(-3).join('.');
  return last2;
}

export function isThirdParty(host, topHost) {
  return siteOf(host) !== siteOf(topHost);
}

/** The page a webRequest event belongs to. The browser's own answer comes first: the last URL opened in a tab
 *  (`tabUrl`) may have been a download, which leaves the old page in place. */
export function topUrlOf(d, tabUrl) {
  if (d.type === 'main_frame') return d.url;
  const frames = d.frameAncestors || [];
  const own = d.frameId === 0 ? d.documentUrl : frames[frames.length - 1]?.url;
  return [own, tabUrl, d.documentUrl, d.originUrl].find((u) => originOf(u));
}

/**
 * Bytes a finished request took on the network, or undefined when that cannot be told here.
 * Firefox's own number (`responseSize`) is no help: Firefox keeps the first value it reads for a request, and
 * reads it for any listener that is there from the start, when nothing has arrived yet. So it stays 0.
 * What is left open here, mostly compressed answers without a length, is filled in from the page's own
 * measurements (`sizes` in the page record).
 */
export function transferSize(rec) {
  if (rec.fromCache || rec.method === 'HEAD' || rec.status === 204 || rec.status === 304) return 0;
  if (rec.contentLength >= 0) return rec.contentLength;
  if (rec.bodySize != null && !rec.truncated && !rec.bodyError && rec.transfer?.encoding === 'none') return rec.bodySize;
  if (rec.responseSize > 0) return rec.responseSize; // older versions of Firefox: with the headers, about 200 bytes more
  return undefined;
}

/** FNV-1a 32-bit hash as hex; stable, fast, fine for cache keys. */
export function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Rough token estimate (~4 chars/token), used for budgets before calling an LLM. */
export function estimateTokens(text) {
  return Math.ceil((text || '').length / 4);
}

export function truncate(s, n) {
  if (typeof s !== 'string') return s;
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function tryParseJSON(text) {
  if (typeof text !== 'string') return undefined;
  // strip common XSSI guards first: )]}', while(1); for(;;);
  const t = text.trim().replace(/^\)\]\}',?\s*/, '').replace(/^(while\s*\(1\)\s*;|for\s*\(;;\)\s*;)\s*/, '');
  if (!t || (!'[{"'.includes(t[0]) && !/^(true|false|null|-?\d)/.test(t))) return undefined;
  try { return JSON.parse(t); } catch { return undefined; }
}

/** Parse NDJSON / JSON lines; returns array or undefined. */
export function tryParseNDJSON(text) {
  if (typeof text !== 'string' || !text.includes('\n')) return undefined;
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 200);
  const out = [];
  for (const l of lines) {
    try { out.push(JSON.parse(l)); } catch { return undefined; }
  }
  return out.length ? out : undefined;
}

export function formatBytes(n) {
  if (n == null || isNaN(n)) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

/** Quote a string for a POSIX shell: nothing inside is expanded ($id, `cmd`, "x"). */
export function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}
