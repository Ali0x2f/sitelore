// Protection: who tracks the page in a tab, blocking them, and clearing what a site stored.
// Which companies a page contacted is kept in memory only, for the pages that are open: written down it would
// be a list of the sites you visit. That is also why it may work in private windows.
import { getSettings, saveSettings } from './settings.js';
import { siteDataCount, clearSiteData } from './sitedata.js';
import { judge, blockingOn, blockingAnywhere, switchBlocking, newPage, findPage, tally, pageReport } from '../lib/protect.js';
import { originOf, safeUrl, topUrlOf } from '../lib/util.js';

const ALL = { urls: ['<all_urls>'] };
const MAX_TABS = 500;          // tabs are dropped when they close; this is for events that arrive after that
const PAGES_PER_TAB = 4;       // Back shows an earlier page without loading it, and a download leaves the old page in place
const MAX_BLOCKED_IDS = 1000;
const MAX_SCRIPTS = 300;       // per page
// the request never reached the other company: cancelled by an add-on, stopped by Firefox, or no such host (DNS filters)
const NEVER_SENT = /^NS_ERROR_(ABORT|\w*(TRACKING|FINGERPRINTING|CRYPTOMINING)_URI|BLOCKED_BY_POLICY|UNKNOWN_HOST|UNKNOWN_PROXY_HOST|CONNECTION_REFUSED|OFFLINE)$/;

const tabs = new Map();        // tabId -> pages, newest last
const blockedIds = new Set();  // requests SiteLore cancelled, so that their error is not taken for the site's
let rules = null;              // the settings, once they are read; the blocking listener needs them at once
let ready = Promise.resolve();

function remember(tabId, page) {
  const pages = (tabs.get(tabId) || []).filter((p) => !page.id || p.id !== page.id); // a redirect continues the same load
  pages.push(page);
  tabs.delete(tabId);
  tabs.set(tabId, pages.slice(-PAGES_PER_TAB));
  if (tabs.size > MAX_TABS) tabs.delete(tabs.keys().next().value);
  return page;
}

/** The page a request belongs to; one that was open before SiteLore started gets its entry here. */
function pageOf(d) {
  const pages = tabs.get(d.tabId) || [];
  const top = topUrlOf(d, pages.at(-1)?.url);
  if (!top) return null;
  return findPage(pages, top) || remember(d.tabId, newPage(top, { partial: true, on: rules ? blockingOn(rules, originOf(top)) : null }));
}

/** Every request is counted as sent. Those that are cancelled are taken back when that happens. */
function count(d) {
  if (d.tabId < 0) return; // the browser's and SiteLore's own traffic
  if (d.type === 'main_frame') {
    remember(d.tabId, newPage(d.url, { id: d.requestId, on: rules ? blockingOn(rules, originOf(d.url)) : null }));
    return;
  }
  const page = pageOf(d);
  const verdict = page && judge(d, page.host);
  if (verdict) tally(page, verdict, 'sent');
}

function decide(d) {
  if (d.tabId < 0 || d.type === 'main_frame') return {};
  const page = pageOf(d);
  if (!page || !blockingOn(rules, page.origin)) return {};
  const verdict = judge(d, page.host);
  if (!verdict?.block) return {};
  blockedIds.add(d.requestId);
  if (blockedIds.size > MAX_BLOCKED_IDS) blockedIds.delete(blockedIds.keys().next().value);
  // Firefox asks twice for a blocked script: when it looks ahead, and when it gets to it. That is one request to a reader.
  const again = d.type === 'script' && page.scripts.has(d.url);
  if (d.type === 'script' && page.scripts.size < MAX_SCRIPTS) page.scripts.add(d.url);
  tally(page, verdict, again ? 'repeated' : 'blocked');
  return { cancel: true };
}
// only the first requests of a browser start have to wait for the settings
const block = (d) => (rules ? decide(d) : ready.then(() => decide(d)));

/** Firefox's own protection or another blocker was faster: that company was not told either. */
function failed(d) {
  if (d.tabId < 0 || blockedIds.has(d.requestId) || !NEVER_SENT.test(d.error || '')) return;
  const page = pageOf(d);
  const verdict = page && judge(d, page.host);
  if (verdict) tally(page, verdict, 'stopped');
}

/** Did SiteLore cancel this request? */
export const wasBlocked = (requestId) => blockedIds.has(requestId);
/** Would a request to this address be stopped on this site? For reports by the page itself, which has no request id. */
export const blocks = (origin, url) => blockingOn(rules, origin) && !!judge({ url }, safeUrl(origin)?.hostname)?.block;

// Firefox waits for a blocking listener on every request, so it is only there while blocking applies somewhere.
let blocking = false;
function listen(on) {
  if (on === blocking) return;
  blocking = on;
  if (on) browser.webRequest.onBeforeRequest.addListener(block, ALL, ['blocking']);
  else browser.webRequest.onBeforeRequest.removeListener(block);
}

async function sync() {
  try { rules = await getSettings(); } catch (e) { console.error('[sitelore] protect', e); rules ||= {}; } // never hold requests back for good
  for (const pages of tabs.values()) for (const p of pages) p.on ??= blockingOn(rules, p.origin);
  listen(blockingAnywhere(rules));
}

export function start() {
  browser.webRequest.onBeforeRequest.addListener(count, ALL);
  browser.webRequest.onErrorOccurred.addListener(failed, ALL);
  // registered before the settings are read: Firefox holds back the first requests of a browser start only
  // for listeners that are added right away
  listen(true);
  ready = sync();
  browser.tabs.onRemoved.addListener((tabId) => tabs.delete(tabId));
  browser.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.settings) sync(); });
}

// ---------------------------------------------------------------- messages
const getTab = (tabId) => (tabId == null ? null : browser.tabs.get(tabId).catch(() => null));

/** Message handlers, merged into the background's. */
export const handlers = {
  /** `seen` is false when nothing is known yet, `partial` when SiteLore started after the page did, `reload`
   *  when the page was loaded with blocking the other way round. */
  async getProtection({ tabId, origin }) {
    const tab = await getTab(tabId);
    const url = originOf(tab?.url) ? tab.url : origin;
    const page = findPage(tabs.get(tabId), url);
    const settings = await getSettings();
    const on = blockingOn(settings, originOf(url));
    return { ...pageReport(page), on, scope: !on ? 'off' : settings.blockAll ? 'all' : 'site', everywhere: !!settings.blockAll, seen: !!page, partial: !!page?.partial, reload: !!page && page.on !== on };
  },
  async setBlocking({ origin, on, tabId }) {
    const site = originOf(origin);
    if (!site) throw new Error('Trackers can only be blocked on websites.');
    if ((await getTab(tabId))?.incognito) throw new Error('This cannot be changed in a private window, because SiteLore would have to save the address of the site.');
    await saveSettings(switchBlocking(await getSettings(), site, !!on));
    await sync(); // the page is reloaded next, which must not depend on the storage event
    return { on: blockingOn(rules, site) };
  },
  siteDataCount: async ({ origin, tabId }) => siteDataCount(origin, await getTab(tabId)),
  clearSiteData: async ({ origin, tabId }) => clearSiteData(origin, await getTab(tabId)),
};
