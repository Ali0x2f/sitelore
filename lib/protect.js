// Protection: which other companies a page contacts, which of them track, and which requests can be
// stopped without breaking the page. Pure; the listeners are in background/protect.js.
import { isKnownTracker } from './classify.js';
import { COMPANIES, TRACKING_PURPOSE } from './companies.js';
import { siteOf, safeUrl, originOf } from './util.js';

const MAX_COMPANIES = 150; // per page; ad auctions rarely reach 100

// ---------------------------------------------------------------- one owner, several domains
const OWNERS = [
  /^(google(\.[a-z]{2,3}){1,2}|youtube(-nocookie)?\.com|ytimg\.com|gstatic\.com|googleapis\.com|googleusercontent\.com|google-analytics\.com|googletagmanager\.com|googlesyndication\.com|googleadservices\.com|doubleclick\.net)$/,
  /^(facebook\.(com|net)|fbcdn\.net|instagram\.com|cdninstagram\.com|messenger\.com|whatsapp\.(com|net)|threads\.(com|net))$/,
  /^(microsoft\.com|microsoftonline\.com|bing\.com|bing\.net|clarity\.ms|msn\.com|live\.com|office\.com|office365\.com|office\.net|azure\.com|azureedge\.net|aspnetcdn\.com|nuget\.org|visualstudio\.com|s-microsoft\.com|outlook\.com)$/,
  /^(atlassian\.(com|net)|atl-paas\.net|bitbucket\.org|trello\.com|statuspage\.io)$/,
  /^(algolia\.(com|net)|algolianet\.com|algolia\.io)$/,
  /^(linkedin\.com|licdn\.com)$/,
];

/** Do both registrable domains belong to the same company? A site is not "another company" to itself. */
export function sameOwner(a, b) {
  if (a === b) return true;
  const [x, y] = [a.split('.')[0], b.split('.')[0]];
  if (x === y && x.length > 2) return true;                         // facebook.com, facebook.net
  // github.com, githubassets.com; but smartlook.com does not belong to smart.com, so known names need a closer look
  if (x.length >= 5 && y.startsWith(x)) {
    const known = Object.hasOwn(COMPANIES, b) ? COMPANIES[b][0].toLowerCase() : isKnownTracker(b) ? '' : null;
    if (known === null || y[x.length] === '-' || known.split(/\W/)[0] === x) return true;
  }
  return OWNERS.some((re) => re.test(a) && re.test(b));
}

// ---------------------------------------------------------------- what may be stopped
// Known trackers that pages lean on: feature switches, page variants, chat, forms, app links, error reports.
// Without them some sites stay blank or throw errors, so they are counted and left alone.
const NEEDED_TRACKERS = /^(launchdarkly|optimizely|intercom|sentry|newrelic|nr-data|(browser-intake-([a-z\d]+-)?)?(datadoghq|ddog-gov)|branch\.io)/;
// Never stopped, whatever a tracking list says: payments, captchas, sign-in, consent, video, shared files.
const NEEDED = /^(stripe|paypal|paypalobjects|adyen|braintreegateway|braintree-api|klarna|klarnacdn|klarnaservices|squareup|squarecdn|mollie|checkout|amazonpay|shopify|shopifycdn|recaptcha|hcaptcha|arkoselabs|funcaptcha|geetest|datadome|captcha-delivery|px-cloud|perimeterx|auth0|okta|oktacdn|gigya|onelogin|clerk|cookielaw|onetrust|cookiebot|trustarc|usercentrics|didomi|privacy-mgmt|privacy-center|consensu|gstatic|googleapis|ytimg|googlevideo|vimeocdn|wistia|jwplayer|jwpcdn|jwplatform|brightcove|dailymotion|twitch|spotify|soundcloud|typekit|fontawesome|cloudflare|jsdelivr|unpkg|jquery|bootstrapcdn|akamaihd|akamaized|fastly|cloudfront|amazonaws|azureedge|zendesk|zdassets)\./;
// Domains that also serve sign-in, videos, maps or forms: only these parts measure visits.
const ONLY_THESE = [
  [/^facebook\.net$/, /\/(signals\/|\w+\/fbevents)/],
  [/^facebook\.com$/, /\.com\/tr\b/],
  [/^linkedin\.com$/, /^px\.ads\.|\.com\/px/],
  [/^bing\.com$/, /^bat\./],
  [/^google\.com$/, /^adservice\.|\.com\/(pagead|ads)\//],
  [/^tiktok/, /^(analytics|business-api)\.tiktok\.com\//],
  [/^snapchat\.com$/, /^tr\d*\./],
  [/^hubspot/, /^track\.hubspot\.com\//],
  [/^amplitude\.com$/, /^(?!([\w-]+\.)*lab\.)/],      // lab. = feature switches
  [/^appsflyer\.com$/, /^(?!onelink)/],                // onelink = links to the app store
];
// A page without its styles or fonts looks broken, and neither says much about a visit.
const NEEDED_TYPES = new Set(['main_frame', 'stylesheet', 'font']);

/** Firefox's own lists, reduced to: does it track, and is it safe to stop? */
function firefoxSays(classification) {
  const flags = new Set([...(classification?.firstParty || []), ...(classification?.thirdParty || [])]);
  if (!flags.size) return { tracks: false, stop: false };
  const clear = ['tracking_ad', 'tracking_analytics', 'emailtracking', 'cryptomining'].some((f) => flags.has(f));
  // "content" is Firefox's name for trackers that pages also need; it blocks those in strict mode only
  const content = [...flags].some((f) => f.endsWith('_content'));
  const tracks = clear || flags.has('tracking_social') || flags.has('fingerprinting') || (flags.has('tracking') && !content);
  return { tracks, stop: clear && !content && !flags.has('antifraud') && !flags.has('consentmanager') };
}

/**
 * What one request means for the visitor.
 * @param {{url:string, type?:string, urlClassification?:object}} request
 * @param {string} topHost  host of the page in the address bar
 * @returns {{name:string, purpose:string, tracker:boolean, block:boolean}|null}  null: not another company
 */
export function judge({ url, type, urlClassification }, topHost) {
  const u = safeUrl(url);
  if (!u || !/^(https?|wss?):$/.test(u.protocol) || !u.hostname || !topHost) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const domain = siteOf(host);
  if (sameOwner(siteOf(topHost), domain)) return null;
  const path = u.pathname + u.search;
  const [name, purpose] = Object.hasOwn(COMPANIES, domain) ? COMPANIES[domain] : [domain, ''];
  const byPurpose = TRACKING_PURPOSE.test(purpose);
  const firefox = firefoxSays(urlClassification);
  const part = ONLY_THESE.find(([d]) => d.test(domain));
  // a payment or captcha service on a fingerprinting list is there for its own job
  const needed = NEEDED.test(domain) || (!!purpose && !byPurpose && !isKnownTracker(host, path));
  let block;
  if (needed || NEEDED_TYPES.has(type) || NEEDED_TRACKERS.test(domain)) block = false;
  else if (part) block = part[1].test(host + path);
  else block = byPurpose || isKnownTracker(domain) || /^(matomo|plausible)\./.test(host) || firefox.stop;
  return { name, purpose, tracker: !needed && (block || byPurpose || firefox.tracks || isKnownTracker(host, path)), block };
}

/** Does blocking apply to this site? */
export function blockingOn(settings, origin) {
  if (!settings || !origin) return false;
  if (settings.blockAll) return !(settings.blockExcept || []).includes(origin);
  return (settings.blockSites || []).includes(origin);
}

/** Does it apply anywhere at all? */
export const blockingAnywhere = (settings) => !!settings?.blockAll || (settings?.blockSites || []).length > 0;

/** The settings to save when the visitor switches blocking on or off for one site. */
export function switchBlocking(settings, origin, on) {
  const without = (list) => (list || []).filter((o) => o !== origin);
  // the other list is cleaned too, so that changing "every site" later does not bring back an old answer
  const blockSites = without(settings.blockSites);
  const blockExcept = without(settings.blockExcept);
  if (on && !settings.blockAll) blockSites.push(origin);
  if (!on && settings.blockAll) blockExcept.push(origin);
  return { blockSites, blockExcept };
}

// ---------------------------------------------------------------- one page's tally
export function newPage(url, extra = {}) {
  const u = safeUrl(url);
  return { url: bare(url), origin: originOf(url), host: u?.hostname || '', companies: new Map(), stoppedFiles: new Set(), stopped: 0, ...extra };
}
const bare = (url) => String(url || '').split('#')[0];

/** The page of a tab that has this address: the newest one, or the newest of the same site (single-page apps
 *  change their address without loading). */
export function findPage(pages = [], url) {
  const at = bare(url);
  const origin = originOf(url);
  return pages.findLast((p) => p.url === at) || pages.findLast((p) => origin && p.origin === origin) || null;
}

/**
 * Add a request to the tally, or take one back. `outcome`:
 * 'sent', then possibly 'blocked' (by SiteLore), 'repeated' (blocked, and counted before) or 'stopped' (by Firefox,
 * another add-on or the network): those reached nobody.
 */
export function tally(page, verdict, outcome) {
  let c = page.companies.get(verdict.name);
  if (!c) {
    // a tracker is never the one left out
    if (page.companies.size >= (verdict.tracker ? 2 * MAX_COMPANIES : MAX_COMPANIES) || outcome === 'stopped') return;
    c = { name: verdict.name, purpose: verdict.purpose, tracker: false, requests: 0, tracking: 0, blocked: 0 };
    page.companies.set(verdict.name, c);
  }
  const n = outcome === 'sent' ? 1 : -1;
  c.requests += n;
  if (verdict.tracker) { c.tracker = true; c.tracking += n; }
  if (outcome === 'blocked') c.blocked++;
  if (outcome === 'stopped' && verdict.tracker) page.stopped++;
}

/** What the popup shows for a page. `trackers` counts companies that were really told about the visit. */
export function pageReport(page) {
  const companies = [...(page?.companies.values() || [])]
    .filter((c) => c.requests > 0 || c.blocked > 0)
    .map((c) => ({ ...c, requests: Math.max(0, c.requests), tracking: Math.max(0, c.tracking) }))
    .sort((a, b) => b.tracker - a.tracker || (b.requests + b.blocked) - (a.requests + a.blocked) || a.name.localeCompare(b.name));
  return {
    companies,
    trackers: companies.filter((c) => c.tracking > 0).length,
    blocked: companies.reduce((n, c) => n + c.blocked, 0),
    stopped: page?.stopped || 0,
  };
}

// ---------------------------------------------------------------- what a site stored
/** Can pages of `host` read this cookie? Its own, and those set for a parent domain. */
export function readsCookie(host, cookie) {
  const domain = String(cookie.domain || '').replace(/^\./, '').toLowerCase();
  return domain === host || (!cookie.hostOnly && !!domain && host.endsWith(`.${domain}`));
}

const plural = (n, one, many = `${one}s`) => `${Number(n).toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** "14 cookies and 6 saved items", or '' for nothing. */
export function storedText({ cookies = 0, items = 0 }) {
  return [cookies && plural(cookies, 'cookie'), items && plural(items, 'saved item')].filter(Boolean).join(' and ');
}

/** What was deleted, what it means, and what is still there. */
export function clearedText({ cookies = 0, items = 0, login = false, left = 0, kept = 0, open = true }) {
  const done = storedText({ cookies, items });
  return [
    done ? `Deleted ${done}.` : 'There was nothing SiteLore could delete.',
    login && 'If you were signed in here, you are signed out now.',
    left && `${plural(left, 'cookie')} could not be deleted.`,
    !open && 'Saved items can only be deleted while the site is open in a tab.',
    kept && `The site also keeps ${plural(kept, 'database or cache', 'databases or caches')} that SiteLore does not delete. For those, click the padlock in the address bar, then “Clear cookies and site data”.`,
  ].filter(Boolean).join(' ');
}
