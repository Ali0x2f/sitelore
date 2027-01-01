// What a site stored in the browser: count it, delete it. Cookies through the cookies API, in every container
// and partition; localStorage and sessionStorage through the open tabs, the only way to reach them.
import { classifyEntry } from '../lib/storage.js';
import { readsCookie, storedText, clearedText } from '../lib/protect.js';
import { originOf, safeUrl, siteOf } from '../lib/util.js';

const CONTAINERS = 40;     // tried by number: Firefox lists only the containers that have an open tab
const LOGIN = new Set(['session-id', 'auth-token']);

async function getAllCookies(query) {
  try { return await browser.cookies.getAll(query); } catch {
    try { return await browser.cookies.getAll({ ...query, firstPartyDomain: null }); } catch { return []; } // first-party isolation, or no such container
  }
}

/** Runs in the page. Counts first, so the answer says what was there. */
const probe = (clear) => `(async () => {
  const n = { local: 0, session: 0, kept: 0 };
  try { n.local = localStorage.length; ${clear ? 'localStorage.clear();' : ''} } catch { /* storage is off */ }
  try { n.session = sessionStorage.length; ${clear ? 'sessionStorage.clear();' : ''} } catch { /* storage is off */ }
  const soon = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r([]), 500))]);
  try { n.kept += (await soon(indexedDB.databases())).length; } catch { /* not available */ }
  try { n.kept += (await soon(caches.keys())).length; } catch { /* not available */ }
  return n;
})()`;

/** Cookie stores to look at. A private window and the normal ones never reach into each other. */
async function storesFor(tab) {
  if (tab?.incognito) return [tab.cookieStoreId || 'firefox-private'];
  const listed = await Promise.resolve().then(() => browser.cookies.getAllCookieStores()).catch(() => []);
  const numbered = Array.from({ length: CONTAINERS }, (_, i) => `firefox-container-${i + 1}`);
  return [...new Set(['firefox-default', ...listed.map((s) => s.id), ...numbered])].filter((id) => id !== 'firefox-private');
}

/** The cookies the site can read, and those other companies keep in this site's own partition. */
async function cookiesOf(origin, stores) {
  const u = safeUrl(origin);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const tops = new Set([`${u.protocol}//${siteOf(u.hostname)}`, origin]); // an address without a name is its own site, port included
  const perStore = await Promise.all(stores.map(async (storeId) => {
    const own = (await getAllCookies({ domain: siteOf(host), storeId })).filter((c) => !c.partitionKey && readsCookie(host, c));
    const partitioned = [];
    for (const topLevelSite of tops) partitioned.push(...(await getAllCookies({ partitionKey: { topLevelSite }, storeId })).filter((c) => c.partitionKey));
    return [...own, ...partitioned].map((c) => ({ ...c, storeId }));
  }));
  const byKey = new Map(perStore.flat().map((c) => [JSON.stringify([c.storeId, c.partitionKey, c.firstPartyDomain, c.domain, c.path, c.name]), c]));
  return [...byKey.values()];
}

async function removeCookie(c) {
  const domain = c.domain.replace(/^\./, '');
  const url = `${c.secure ? 'https' : 'http'}://${domain.includes(':') ? `[${domain}]` : domain}${c.path || '/'}`;
  await browser.cookies.remove({ url, name: c.name, storeId: c.storeId, ...(c.partitionKey && { partitionKey: c.partitionKey }), ...(c.firstPartyDomain && { firstPartyDomain: c.firstPartyDomain }) });
}

const isLogin = (c) => !c.partitionKey && LOGIN.has(classifyEntry(c.name, c.value).kind);

/** Counts (and clears) localStorage and sessionStorage in the site's open tabs. */
async function webStorage(origin, tab, clear) {
  const all = await browser.tabs.query({});
  const open = all.filter((t) => originOf(t.url) === origin && !!t.incognito === !!tab?.incognito && !t.discarded);
  const local = new Map(); // tabs in the same container share localStorage
  const out = { items: 0, kept: 0, open: false };
  for (const t of open) {
    let r;
    try {
      [r] = await Promise.race([browser.tabs.executeScript(t.id, { code: probe(clear), runAt: 'document_start' }), new Promise((_, no) => setTimeout(() => no(new Error('no answer')), 3000))]);
    } catch { continue; } // Firefox protects a few pages, and an error page has no storage
    if (!r) continue;
    out.open = true;
    out.items += r.session || 0;
    local.set(t.cookieStoreId, Math.max(local.get(t.cookieStoreId) || 0, r.local || 0));
    out.kept = Math.max(out.kept, r.kept || 0);
  }
  for (const n of local.values()) out.items += n;
  return out;
}

function siteOrThrow(origin) {
  const site = originOf(origin);
  if (!site) throw new Error('Only websites store data that can be deleted here.');
  return site;
}

export async function siteDataCount(origin, tab) {
  const site = siteOrThrow(origin);
  const [cookies, web] = await Promise.all([storesFor(tab).then((s) => cookiesOf(site, s)), webStorage(site, tab, false)]);
  const n = { cookies: cookies.length, items: web.items, login: cookies.some(isLogin), kept: web.kept, open: web.open };
  return { ...n, text: storedText(n) };
}

export async function clearSiteData(origin, tab) {
  const site = siteOrThrow(origin);
  const stores = await storesFor(tab);
  const before = await cookiesOf(site, stores);
  const web = await webStorage(site, tab, true);
  // Firefox removes one cookie per call and may pick a parent domain's of the same name, so look again
  let left = before;
  for (let i = 0; i < 3 && left.length; i++) {
    await Promise.all(left.map((c) => removeCookie(c).catch((e) => console.warn('[sitelore] cookie', e))));
    left = await cookiesOf(site, stores);
  }
  const n = { cookies: Math.max(0, before.length - left.length), items: web.items, left: left.length, kept: web.kept, open: web.open };
  const login = before.some(isLogin) && !left.some(isLogin);
  return { ...n, login, message: clearedText({ ...n, login }) };
}
