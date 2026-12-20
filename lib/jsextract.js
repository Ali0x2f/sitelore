// Static extraction of endpoints, secrets and source maps from JavaScript source. Pure.

const ASSET_EXT = /\.(png|jpe?g|gif|svg|webp|avif|ico|css|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg|map|less|scss)(\?|$)/i;
const NOT_PATH = /^\/(\/|\*|\^|\$|\.|\s)|[\s<>"'\\^$|]|^\/[a-z]{1,3}\/$|\/\/\/|^\/[gimsuy]+$/i;
const MIME = /^(application|text|image|audio|video|font|multipart)\/[\w.+-]+$/;
// Matched against whole path segments (or dot/dash parts of them), never the hostname, so
// "/box/supernav-downloads/" or "console.example.org" are not flagged.
export const INTERESTING_PATH = /(?:^|[/._-])(admin\w*|debug|internal|private|staging|swagger|openapi|api-docs|graphiql|graphql|actuator|metrics|backups?|uploads?|tokens?|secrets?|passwords?|reset|impersonat\w*|sudo|console|config|env|git|phpinfo|server-status|test|dev|beta|logs?|trace|feature-?flags?|flags|management|dashboard)(?=$|[/._?#=&-])/i;

/** Path (and query) of a URL or path string, without scheme and host. */
export function pathOf(v) { return String(v).replace(/^[a-z][\w+.-]*:\/\/[^/?#]*/i, '') || '/'; }
export const isInterestingPath = (v) => INTERESTING_PATH.test(pathOf(v));

// JS strings that are files, not endpoints (bundled chunks, images, fonts, 3D models, media)
export const STATIC_FILE = /\.(m?js|cjs|css|map|png|jpe?g|gif|svg|webp|avif|ico|bmp|woff2?|ttf|otf|eot|glb|gltf|mp4|webm|mp3|wav|ogg|pdf|txt|md)$/i;
export const PREPROD_HOST = /(^|[.-])(stag(e|ing)|test|dev|qa|uat|preprod|pre-prod|sandbox|int|internal)([.-]|$)/i;
/** Minified-code junk: encoded braces, commas, only placeholders, or single-letter segments like /a/b/c. */
export function junkPath(p) {
  if (/%7[bd]|[,;]|\/\/|\{begin/i.test(p)) return true;
  const segs = p.split('/').filter(Boolean);
  if (!segs.length) return true; // bare "/"
  if (segs.every((s) => /^(\{\w+\}|\d+)$/.test(s))) return true; // only ids/placeholders
  if (/^\d{1,2}:\d{2}/.test(segs[0])) return true; // "0:00" time strings
  return segs.length >= 2 && segs.every((s) => s.length === 1);
}
/** Third-party URLs kept from JS only when they look like APIs (api host, /api, /graphql, /v1/…). */
export function thirdPartyApi(u) {
  return /(^|[.-])api[.-]|graphql/i.test(u.hostname) || /^\/(api|graphql|rest)(\/|$)|\/v\d{1,2}\//i.test(u.pathname);
}
/** robots.txt and JS paths: API-looking ones are 'api', the rest are page routes ('document'). */
export function guessCategory(path) {
  return /(^|\/)(api|graphql|gql|rest|ajax|rpc|v\d{1,2})(\/|$|\?)|\.(json|php|aspx?|xml)(\?|$)|wp-json|_next\/data/i.test(path) ? 'api' : 'document';
}

const SECRET_PATTERNS = [
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/g, 'high'],
  ['Google API key', /\bAIza[\w-]{35}\b/g, 'medium'],
  ['Stripe secret key', /\bsk_live_[\w]{20,}\b/g, 'high'],
  ['Stripe publishable key', /\bpk_live_[\w]{20,}\b/g, 'info'],
  ['GitHub token', /\bgh[pousr]_[\w]{30,}\b/g, 'high'],
  ['Slack token', /\bxox[abprs]-[\w-]{10,}/g, 'high'],
  ['Slack webhook', /https:\/\/hooks\.slack\.com\/services\/[\w/]+/g, 'high'],
  ['Private key', /-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g, 'high'],
  ['Sentry DSN', /https:\/\/[0-9a-f]{32}@[\w.-]+\.ingest\.sentry\.io\/\d+/g, 'info'],
  ['Firebase config', /["']?apiKey["']?\s*:\s*["']AIza[\w-]{35}["'][^}]{0,200}projectId/g, 'info'],
  ['Mapbox token', /\bpk\.eyJ[\w-]{20,}\.[\w-]{10,}/g, 'info'],
  ['JWT', /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}\b/g, 'medium'],
  ['Generic secret assignment', /\b(api[_-]?key|apikey|secret|client[_-]?secret|access[_-]?token|auth[_-]?token|password)\b["']?\s*[:=]\s*["']([A-Za-z0-9_\-+/=.]{12,})["']/gi, 'medium'],
];

export function mask(v) {
  v = String(v);
  return v.length <= 10 ? v.slice(0, 2) + '…' : v.slice(0, 6) + '…' + v.slice(-4);
}

function context(src, idx, len, pad = 50) {
  return src.slice(Math.max(0, idx - pad), Math.min(src.length, idx + len + pad)).replace(/\s+/g, ' ');
}

/** Turn a raw string literal into a path template, or null if it isn't one. */
export function normalizeCandidate(raw) {
  let s = raw.trim();
  if (!s || s.length < 2 || s.length > 300) return null;
  s = s.replace(/\$\{[^}]*\}/g, '{var}').replace(/"\s*\+\s*\w+(\.\w+)*\s*\+\s*"/g, '{var}');
  if (/^(https?:)?\/\//i.test(s)) {
    if (ASSET_EXT.test(s)) return null;
    return s.startsWith('//') ? 'https:' + s : s;
  }
  if (!s.startsWith('/')) {
    // relative API-ish paths like "api/v1/users"
    if (/^(api|v\d+|rest|graphql|rpc|ajax|services?|internal|admin)\//i.test(s)) s = '/' + s;
    else return null;
  }
  if (NOT_PATH.test(s) || MIME.test(s.slice(1)) || ASSET_EXT.test(s)) return null;
  if (!/^\/[\w\-.~%{}@:+]/.test(s)) return null;
  if (/^\/[\d/]+$/.test(s) && s.length < 6) return null; // "/1", "/12/"
  if ((s.match(/\//g) || []).length === 1 && s.length < 4) return null;
  return s;
}

/**
 * @returns {{endpoints:{value:string,interesting:boolean,context:string}[],
 *            secrets:{type,severity,value,context}[], sourceMap:string|null, hosts:string[]}}
 */
export function extractFromJS(src, { maxEndpoints = 800 } = {}) {
  const endpoints = new Map();
  const add = (raw, idx) => {
    const v = normalizeCandidate(raw);
    if (!v || endpoints.has(v) || endpoints.size >= maxEndpoints) return;
    endpoints.set(v, { value: v, interesting: isInterestingPath(v), context: context(src, idx, raw.length, 40) });
  };
  // string literals: '…', "…", `…`
  const strRe = /(["'`])((?:(?!\1)[^\\\n]|\\.){2,300}?)\1/g;
  let m;
  while ((m = strRe.exec(src))) {
    const s = m[2];
    if (s.includes('/') && !/\s{2,}/.test(s)) add(s, m.index);
  }
  // fetch("…") / axios.get("…") / url: "…" / open("GET","…")
  const callRe = /\b(?:fetch|get|post|put|patch|delete|request|open|ajax|url|endpoint|baseURL|path)\s*[:(]\s*(?:["'][A-Z]+["']\s*,\s*)?(["'`])([^"'`\n]{2,300})\1/g;
  while ((m = callRe.exec(src))) add(m[2], m.index);

  const secrets = [];
  for (const [type, re, severity] of SECRET_PATTERNS) {
    re.lastIndex = 0;
    let s;
    while ((s = re.exec(src)) && secrets.length < 50) {
      const value = s[2] || s[0];
      if (type === 'Generic secret assignment' && /^(true|false|null|undefined|function|password|\*+|x+|placeholder|example)$/i.test(value)) continue;
      // never store the raw secret: both value and context are masked
      secrets.push({ type, severity, value: mask(value), context: context(src, s.index, s[0].length, 30).split(value).join(mask(value)) });
    }
  }
  const sm = src.match(/\/\/[#@]\s*sourceMappingURL=([^\s'"]+)/);
  const hosts = [...new Set([...endpoints.keys()].filter((e) => /^https?:/.test(e)).map((e) => { try { return new URL(e.replace(/\{var\}/g, 'x')).host; } catch { return null; } }).filter(Boolean))];
  return { endpoints: [...endpoints.values()], secrets, sourceMap: sm && !sm[1].startsWith('data:') ? sm[1] : null, hosts };
}

/** Normalised comparison key: placeholders unified, query and trailing slash dropped. */
export function matchKey(template) {
  return String(template).split(/[?#]/)[0].replace(/\{[^}]*\}/g, '{}').replace(/\/+$/, '').toLowerCase() || '/';
}

/** robots.txt → disallowed/allowed paths + sitemaps. */
export function parseRobots(text) {
  const out = { disallow: [], allow: [], sitemaps: [] };
  for (const line of String(text).split('\n')) {
    const m = line.match(/^\s*(disallow|allow|sitemap)\s*:\s*(\S+)/i);
    if (!m) continue;
    const k = m[1].toLowerCase();
    if (k === 'sitemap') out.sitemaps.push(m[2]);
    else if (m[2] !== '/') out[k].push(m[2]);
  }
  out.disallow = [...new Set(out.disallow)].slice(0, 300);
  out.allow = [...new Set(out.allow)].slice(0, 300);
  return out;
}

/** sitemap.xml → <loc> URLs (handles sitemap indexes too). */
export function parseSitemap(text) {
  const locs = [...String(text).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
  return { isIndex: /<sitemapindex/i.test(text), locs: locs.slice(0, 5000) };
}
