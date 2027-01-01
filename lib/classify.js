// Request classification + tech-stack fingerprinting. Pure functions.
import { safeUrl, isThirdParty } from './util.js';

const TEXT_BODY_CT = /(json|javascript\+json|graphql|xml|rss|atom|text\/plain|x-www-form-urlencoded|ndjson|event-stream|csv|yaml)/i;
const STATIC_TYPES = new Set(['image', 'imageset', 'font', 'media', 'stylesheet', 'object']);
const AUTH_PATH = /\/(auth|oauth2?|login|logout|signin|signup|sign-in|register|token|session|sso|saml|openid|\.well-known\/openid|refresh|me)(\/|$|\?)/i;
const FEED_PATH = /(\/feed\/?$|\/rss|\/atom|\.rss$|\.atom$|feed\.xml|\/sitemap[^/]*\.xml|feed\.json)/i;
const TRACKER_HOSTS = /(?:^|[.-])(google-analytics|googletagmanager|doubleclick|facebook\.net|connect\.facebook|hotjar|segment\.(io|com)|mixpanel|amplitude|clarity\.ms|sentry\.io|newrelic|nr-data|datadoghq|fullstory|intercom|hubspot|matomo|plausible|tiktok|snapchat|px\.ads\.linkedin|bat\.bing|criteo|taboola|outbrain|adnxs|scorecardresearch|quantserve|optimizely|launchdarkly|branch\.io|appsflyer|adjust\.com)/i;

/** Errors that mean the other server was never told about the request. */
export const NEVER_SENT = /^NS_ERROR_(ABORT|\w*(TRACKING|FINGERPRINTING|CRYPTOMINING)_URI|BLOCKED_BY_POLICY|UNKNOWN_HOST|UNKNOWN_PROXY_HOST|CONNECTION_REFUSED|OFFLINE)$/;

/** Is this address one of the known trackers? The one place that decides it, for the records and for protection. */
export function isKnownTracker(host, path = '/') {
  return TRACKER_HOSTS.test(host) || (/(^|\.)linkedin\.com$/.test(host) && path.startsWith('/px')) || (/(^|\.)facebook\.com$/.test(host) && /^\/tr\b/.test(path));
}

/** Should we tee the response body? Decided from webRequest type + content-type. */
export function wantsBody(type, contentType) {
  if (STATIC_TYPES.has(type)) return false;
  // never sit in the middle of streams (SSE, NDJSON/gRPC-web streams, multipart/x-mixed-replace)
  if (/event-stream|ndjson|jsonl|grpc|x-mixed-replace|octet-stream/i.test(contentType || '')) return false;
  if (type === 'script' || type === 'main_frame' || type === 'sub_frame') return false;
  return TEXT_BODY_CT.test(contentType || '');
}

/**
 * @param {{url:string,type:string,method:string,contentType?:string,topHost?:string,
 *          urlClassification?:{firstParty?:string[],thirdParty?:string[]}, graphqlOp?:string}} r
 */
export function classify(r) {
  const u = safeUrl(r.url);
  const host = u ? u.hostname : '';
  const path = u ? u.pathname + u.search : '';
  const ct = (r.contentType || '').toLowerCase();
  const thirdParty = r.topHost ? isThirdParty(host, r.topHost) : false;
  const tracking = [
    ...(r.urlClassification?.firstParty || []),
    ...(r.urlClassification?.thirdParty || []),
  ].some((c) => /tracking|fingerprinting|cryptomining/.test(c));

  let category;
  const t = r.type;
  if (t === 'main_frame' || t === 'sub_frame') category = 'document';
  else if (t === 'websocket' || /^wss?:/.test(r.url)) category = 'websocket';
  else if (t === 'beacon' || t === 'ping' || t === 'csp_report') category = 'beacon';
  else if (tracking || ((thirdParty || !r.topHost) && isKnownTracker(host, path))) category = 'tracker';
  else if (t === 'script') category = 'script';
  else if (t === 'stylesheet') category = 'style';
  else if (t === 'image' || t === 'imageset') category = 'image';
  else if (t === 'font') category = 'font';
  else if (t === 'media') category = 'media';
  else if (r.graphqlOp || /graphql|gql/i.test(path)) category = 'graphql';
  else if (/(rss|atom)\+xml/.test(ct) || FEED_PATH.test(path)) category = 'feed';
  else if (AUTH_PATH.test(path)) category = 'auth';
  else if (/json|xml|graphql|ndjson|event-stream|text\/plain|csv/.test(ct) || /\/api\/|\/v\d+\/|\/rest\/|\/rpc|\/ajax\//i.test(path) || t === 'xmlhttprequest') category = 'api';
  else category = 'other';

  return { category, thirdParty, host };
}

/** Categories worth sending to an LLM individually (static ones are only summarised). */
export const INTERESTING = new Set(['api', 'graphql', 'auth', 'feed', 'websocket', 'document', 'other']);

// ---- tech fingerprinting -------------------------------------------------------------
// Each rule: [name, kind, test(ctx)] where ctx = {headers:{}, url, path, cookies:[], generator, scripts:[]}
const RULES = [
  ['Cloudflare', 'cdn', (c) => c.headers['cf-ray'] || /cloudflare/i.test(c.headers.server)],
  ['Fastly', 'cdn', (c) => /fastly/i.test(c.headers['x-served-by'] || '') || c.headers['x-fastly-request-id']],
  ['Akamai', 'cdn', (c) => /akamai/i.test(c.headers.server || '') || c.headers['x-akamai-transformed']],
  ['Amazon CloudFront', 'cdn', (c) => c.headers['x-amz-cf-id']],
  ['Vercel', 'hosting', (c) => c.headers['x-vercel-id'] || /vercel/i.test(c.headers.server)],
  ['Netlify', 'hosting', (c) => c.headers['x-nf-request-id'] || /netlify/i.test(c.headers.server)],
  ['nginx', 'server', (c) => /nginx/i.test(c.headers.server)],
  ['Apache HTTP Server', 'server', (c) => /apache/i.test(c.headers.server)],
  ['IIS', 'server', (c) => /iis/i.test(c.headers.server)],
  ['Express', 'backend', (c) => /express/i.test(c.headers['x-powered-by'])],
  ['PHP', 'backend', (c) => /php/i.test(c.headers['x-powered-by']) || c.cookies.includes('PHPSESSID')],
  ['Microsoft ASP.NET', 'backend', (c) => /asp\.net/i.test(c.headers['x-powered-by'] || '') || c.headers['x-aspnet-version'] || c.cookies.some((k) => /^ASP\.NET/i.test(k))],
  ['Django', 'backend', (c) => c.cookies.includes('csrftoken') && c.cookies.includes('sessionid')],
  ['Laravel', 'backend', (c) => c.cookies.some((k) => /laravel_session|XSRF-TOKEN/.test(k))],
  ['Ruby on Rails', 'backend', (c) => c.cookies.some((k) => /_session$/.test(k)) && c.headers['x-runtime']],
  ['Java', 'backend', (c) => c.cookies.includes('JSESSIONID')],
  ['Next.js', 'frontend', (c) => /\/_next\//.test(c.path) || c.headers['x-nextjs-cache'] || /next\.js/i.test(c.headers['x-powered-by'] || '')],
  ['Nuxt.js', 'frontend', (c) => /\/_nuxt\//.test(c.path)],
  ['Gatsby', 'frontend', (c) => /\/page-data\/.*\.json/.test(c.path)],
  ['Angular', 'frontend', (c) => c.scripts.some((s) => /angular|zone\.js|polyfills\.[0-9a-f]+\.js/.test(s))],
  ['React', 'frontend', (c) => c.scripts.some((s) => /react(-dom)?(\.production)?(\.min)?\.js/.test(s))],
  ['Vue.js', 'frontend', (c) => c.scripts.some((s) => /vue(\.runtime)?(\.global)?(\.min)?\.js/.test(s))],
  ['WordPress', 'cms', (c) => /\/wp-(content|json|includes)\//.test(c.path) || /wordpress/i.test(c.generator)],
  ['Drupal', 'cms', (c) => /drupal/i.test(c.generator || c.headers['x-generator'] || '')],
  ['Shopify', 'ecommerce', (c) => c.headers['x-shopid'] || /cdn\.shopify\.com/.test(c.url)],
  ['Magento', 'ecommerce', (c) => /\/static\/version\d+\//.test(c.path) || c.cookies.includes('mage-cache-sessid')],
  ['GraphQL', 'api', (c) => /graphql/i.test(c.path)],
  ['Firebase', 'baas', (c) => /firebaseio\.com|firestore\.googleapis|identitytoolkit/.test(c.url)],
  ['Supabase', 'baas', (c) => /supabase\.co/.test(c.url)],
  ['Algolia', 'search', (c) => /algolia(net)?\.(com|net)|algolianet/.test(c.url)],
  ['Stripe', 'payments', (c) => /js\.stripe\.com|api\.stripe\.com/.test(c.url)],
  ['Google Analytics', 'analytics', (c) => /google-analytics\.com|googletagmanager\.com/.test(c.url)],
  ['Sentry', 'monitoring', (c) => /sentry\.io|sentry-cdn/.test(c.url)],
  ['Hotjar', 'analytics', (c) => /hotjar\.com/.test(c.url)],
  ['Segment', 'analytics', (c) => /segment\.(io|com)/.test(c.url)],
  ['reCAPTCHA', 'security', (c) => /recaptcha/.test(c.url)],
  ['hCaptcha', 'security', (c) => /hcaptcha\.com/.test(c.url)],
];

/** What these were called before 0.6.1. Now they have the names of the downloaded rules, or they would be listed twice. */
export const OLD_TECH_NAMES = { CloudFront: 'Amazon CloudFront', Apache: 'Apache HTTP Server', 'ASP.NET': 'Microsoft ASP.NET', Rails: 'Ruby on Rails', Nuxt: 'Nuxt.js', Vue: 'Vue.js' };

export function fingerprint(ctx) {
  const c = {
    headers: ctx.headers || {},
    url: ctx.url || '',
    path: ctx.path || (safeUrl(ctx.url)?.pathname ?? ''),
    cookies: ctx.cookies || [],
    generator: ctx.generator || '',
    scripts: ctx.scripts || [],
  };
  const found = [];
  for (const [name, kind, test] of RULES) {
    try { if (test(c)) found.push({ name, kind }); } catch { /* ignore */ }
  }
  return found;
}
