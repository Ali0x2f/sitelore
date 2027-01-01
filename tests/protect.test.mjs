import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { judge, sameOwner, blockingOn, blockingAnywhere, switchBlocking, newPage, findPage, tally, pageReport, readsCookie, storedText, clearedText } from '../lib/protect.js';
import { classify } from '../lib/classify.js';

const at = (url, extra = {}, top = 'www.shop.example') => judge({ url, type: 'script', ...extra }, top);
const third = (...flags) => ({ urlClassification: { firstParty: [], thirdParty: flags } });

// ---------------------------------------------------------------- lib
test('known trackers are recognised and may be stopped', () => {
  for (const url of ['https://www.google-analytics.com/g/collect?v=2', 'https://www.googletagmanager.com/gtag/js', 'https://static.hotjar.com/c/h.js', 'https://api.segment.io/v1/t',
    'https://connect.facebook.net/en_US/fbevents.js', 'https://connect.facebook.net/signals/config/1', 'https://www.facebook.com/tr?id=1', 'https://px.ads.linkedin.com/collect', 'https://bat.bing.com/bat.js',
    'https://www.google.com/pagead/1p-user-list/1', 'https://analytics.tiktok.com/i18n/pixel/events.js', 'https://pagead2.googlesyndication.com/x.js', 'https://matomo.agency.example.org/matomo.js', 'wss://ws.hotjar.com/api']) {
    const v = at(url);
    assert.ok(v.tracker && v.block, url);
  }
  assert.deepEqual(at('https://www.google-analytics.com/g/collect'), { name: 'Google Analytics', purpose: 'measures visits', tracker: true, block: true });
});

test('trackers that pages lean on are counted, not stopped', () => {
  for (const url of ['https://app.launchdarkly.com/sdk/x', 'https://cdn.optimizely.com/js/1.js', 'https://widget.intercom.io/widget/x', 'https://o1.ingest.sentry.io/api/1/envelope/', 'https://js.hubspot.com/forms.js',
    'https://connect.facebook.net/en_US/sdk.js', 'https://www.tiktok.com/embed.js', 'https://bam.nr-data.net/1', 'https://api.lab.amplitude.com/v1/vardata', 'https://www.linkedin.com/embed/feed']) {
    const v = at(url);
    assert.ok(v.tracker && !v.block, url);
  }
});

test('services pages need are neither trackers nor stopped, even on a tracking list', () => {
  const listed = third('tracking', 'tracking_ad', 'fingerprinting', 'any_basic_tracking');
  for (const url of ['https://js.stripe.com/v3', 'https://www.paypal.com/sdk/js', 'https://hcaptcha.com/1/api.js', 'https://challenges.cloudflare.com/turnstile', 'https://cdn.jsdelivr.net/npm/x', 'https://player.vimeo.com/video/1', 'https://cdn.cookielaw.org/x.js', 'https://www.gstatic.com/recaptcha/x.js']) {
    assert.deepEqual([at(url, listed).block, at(url, listed).tracker], [false, false], url);
  }
  for (const type of ['font', 'stylesheet', 'main_frame']) assert.equal(at('https://static.hotjar.com/x', { type }).block, false, type);
});

test('Firefox lists: advertising is stopped, content and fraud protection are not', () => {
  const v = (...f) => { const { tracker, block } = at('https://unknown-ads.example.net/x.js', third(...f)); return [tracker, block]; };
  assert.deepEqual(v(), [false, false]);
  assert.deepEqual(v('tracking', 'tracking_ad', 'any_basic_tracking'), [true, true]);
  assert.deepEqual(v('tracking_analytics'), [true, true]);
  assert.deepEqual(v('tracking', 'tracking_content', 'any_strict_tracking'), [false, false]);
  assert.deepEqual(v('tracking', 'tracking_social'), [true, false]);
  assert.deepEqual(v('fingerprinting'), [true, false]);
  assert.deepEqual(v('tracking_ad', 'antifraud'), [true, false]);
  assert.deepEqual([at('https://x.example.net/', { urlClassification: {} }).tracker, at('https://x.example.net/', { urlClassification: null }).tracker], [false, false]);
});

test('a site is not another company to itself', () => {
  assert.equal(judge({ url: 'https://cdn.shop.example/a.js' }, 'www.shop.example'), null);
  assert.equal(judge({ url: 'https://www.googletagmanager.com/gtm.js' }, 'www.google.co.uk'), null);
  assert.equal(judge({ url: 'https://connect.facebook.net/en_US/fbevents.js' }, 'www.facebook.com'), null);
  assert.equal(judge({ url: 'https://github.githubassets.com/x.js' }, 'github.com'), null);
  assert.ok(sameOwner('youtube.com', 'google.com') && sameOwner('instagram.com', 'facebook.net'));
  assert.ok(!sameOwner('smart.com', 'smartlook.com') && !sameOwner('cloud.com', 'cloudflareinsights.com') && sameOwner('cloudflare.com', 'cloudflareinsights.com') && sameOwner('github.com', 'githubassets.com') && sameOwner('amazon.com', 'amazon-adsystem.com'));
  for (const h of ['browser-intake-datadoghq.com', 'rum.browser-intake-us3-datadoghq.com', 'browser-intake-datadoghq.eu']) assert.equal(judge({ url: `https://${h}/api`, type: 'xmlhttprequest' }, 'www.shop.example').block, false, h);
  assert.ok(!sameOwner('live.tv', 'clarity.ms') && !sameOwner('hot.com', 'hotjar.com') && !sameOwner('go.com', 'google.com'));
});

test('odd input is no other company and does not throw', () => {
  for (const url of [undefined, '', 'data:text/plain,x', 'blob:https://a.b/1', 'moz-extension://x/y', 'https://']) assert.equal(judge({ url }, 'a.example'), null);
  assert.equal(judge({ url: 'https://hotjar.com/' }, ''), null);
  assert.equal(at('https://constructor/x').name, 'constructor');
  assert.equal(at('https://__proto__.example.org/').tracker, false);
  assert.equal(at('http://10.0.0.1/').name, '10.0.0.1');
});

test('the Facebook pixel is a tracker in the records too', () => {
  assert.equal(classify({ url: 'https://www.facebook.com/tr?id=1', type: 'image', topHost: 'a.example' }).category, 'tracker');
  assert.equal(classify({ url: 'https://www.facebook.com/trends', type: 'image', topHost: 'a.example' }).category, 'image');
});

test('switching one site on and off, with and without "every site"', () => {
  const S = 'https://a.example';
  const other = 'https://b.example';
  const apply = (s, on) => ({ ...s, ...switchBlocking(s, S, on) });
  let s = { blockAll: false, blockSites: [other], blockExcept: [] };
  s = apply(s, true);
  assert.deepEqual([s.blockSites, blockingOn(s, S), blockingOn(s, other)], [[other, S], true, true]);
  s = apply(apply(s, true), false);
  assert.deepEqual([s.blockSites, s.blockExcept, blockingOn(s, S)], [[other], [], false]);
  s = apply({ ...s, blockAll: true, blockSites: [S] }, false);
  assert.deepEqual([s.blockSites, s.blockExcept, blockingOn(s, S), blockingOn(s, other)], [[], [S], false, true]);
  assert.equal(blockingOn({ ...s, blockAll: false }, S), false); // switched off stays off
  s = apply(s, true);
  assert.deepEqual([s.blockSites, s.blockExcept, blockingOn(s, S)], [[], [], true]);
  assert.deepEqual([blockingOn(null, S), blockingOn({}, S), blockingOn({ blockAll: true }, null), blockingAnywhere({}), blockingAnywhere(null)], [false, false, false, false, false]);
  assert.deepEqual(switchBlocking({}, S, true), { blockSites: [S], blockExcept: [] }); // settings of an older version
});

test('the tally separates told, blocked and stopped by others, in any order', () => {
  const page = newPage('https://a.example/x#top');
  assert.equal(page.url, 'https://a.example/x');
  const ga = { name: 'GA', purpose: 'measures visits', tracker: true };
  const cdn = { name: 'constructor', purpose: '', tracker: false };
  tally(page, ga, 'blocked'); tally(page, ga, 'sent');       // the two listeners may run in either order
  tally(page, ga, 'sent');
  tally(page, cdn, 'sent');
  tally(page, { name: 'Ads', purpose: '', tracker: true }, 'sent');
  tally(page, { name: 'Ads', purpose: '', tracker: true }, 'stopped');
  tally(page, { name: 'Unseen', purpose: '', tracker: true }, 'stopped');
  const r = pageReport(page);
  assert.deepEqual(r.companies.map((c) => [c.name, c.tracker, c.requests, c.blocked]), [['GA', true, 1, 1], ['constructor', false, 1, 0]]);
  assert.deepEqual([r.trackers, r.blocked, r.stopped], [1, 1, 1]);
  assert.deepEqual(pageReport(null), { companies: [], trackers: 0, blocked: 0, stopped: 0 });
  for (let i = 0; i < 400; i++) tally(page, { name: `c${i}`, purpose: '', tracker: false }, 'sent');
  assert.equal(page.companies.size, 150);
  for (let i = 0; i < 400; i++) tally(page, { name: `t${i}`, purpose: '', tracker: true }, 'sent');
  assert.equal(page.companies.size, 300, 'trackers still fit, but not without end');
});

test('pages are found by address, then by site', () => {
  const pages = [newPage('https://a.example/1'), newPage('https://a.example/2'), newPage('https://b.example/')];
  assert.equal(findPage(pages, 'https://a.example/1#x'), pages[0]);
  assert.equal(findPage(pages, 'https://a.example/later'), pages[1]);
  assert.equal(findPage(pages, 'https://c.example/'), null);
  assert.equal(findPage(undefined, undefined), null);
});

test('which cookies a site can read', () => {
  const c = (domain, hostOnly) => readsCookie('www.shop.example', { domain, hostOnly });
  assert.ok(c('www.shop.example', true) && c('.shop.example', false) && c('.www.shop.example', false));
  assert.ok(!c('shop.example', true) && !c('api.shop.example', true) && !c('.hop.example', false) && !c('', false) && !c(undefined, false));
});

test('texts have the right numbers', () => {
  assert.equal(storedText({ cookies: 1, items: 0 }), '1 cookie');
  assert.equal(storedText({ cookies: 14, items: 1 }), '14 cookies and 1 saved item');
  assert.equal(storedText({}), '');
  assert.equal(clearedText({ cookies: 14, items: 6, login: true }), 'Deleted 14 cookies and 6 saved items. If you were signed in here, you are signed out now.');
  assert.doesNotMatch(clearedText({ cookies: 2 }), /signed|database/);
  assert.match(clearedText({ cookies: 2, left: 1, kept: 1 }), /1 cookie could not be deleted\. The site also keeps 1 database or cache that SiteLore does not delete/);
  assert.match(clearedText({ open: false }), /^There was nothing.*open in a tab/);
});

// ---------------------------------------------------------------- background, on a fake browser
const { setTimeout: later } = globalThis;
globalThis.setTimeout = (fn, ms, ...a) => { const t = later(fn, ms, ...a); return ms > 2000 ? t.unref() : t; };
const ev = () => { const fns = []; return { fns, addListener: (f, filter, extra) => { fns.push(f); f.extra = extra; }, removeListener: (f) => { const i = fns.indexOf(f); if (i >= 0) fns.splice(i, 1); }, fire: (...a) => fns.map((f) => f(...a)) }; };
const store = {};
const changed = ev();
let openTabs = [];
let jar = [];
let tabStorage = {};
const wr = { onBeforeRequest: ev(), onSendHeaders: ev(), onHeadersReceived: ev(), onBeforeRedirect: ev(), onCompleted: ev(), onErrorOccurred: ev() };
let settingsGate = null;
globalThis.browser = {
  storage: { local: {
    get: async (k) => { await settingsGate; return k in store ? { [k]: structuredClone(store[k]) } : {}; },
    set: async (o) => { for (const [k, v] of Object.entries(o)) { store[k] = structuredClone(v); changed.fire({ [k]: { newValue: v } }, 'local'); } },
  }, onChanged: changed },
  runtime: { onMessage: ev(), sendMessage: async () => {}, getURL: (p) => `moz-extension://x/${p}` },
  tabs: { query: async () => openTabs, get: async (id) => { const t = openTabs.find((x) => x.id === id); if (!t) throw new Error('no tab'); return t; }, onRemoved: ev(), onUpdated: ev(),
    executeScript: async (id, { code }) => { const s = tabStorage[id]; if (!s) throw new Error('protected page'); const r = { local: s.local.n, session: s.session, kept: s.kept || 0 }; if (/localStorage\.clear/.test(code)) { s.local.n = 0; s.session = 0; } return [r]; } },
  cookies: {
    onChanged: ev(),
    getAllCookieStores: async () => [{ id: 'firefox-default' }, { id: 'firefox-private' }],
    getAll: async (q) => {
      if (!/^firefox-(default|private|container-3)$/.test(q.storeId)) throw new Error('no such container');
      return structuredClone(jar.filter((c) => c.storeId === q.storeId && (q.partitionKey ? c.partitionKey?.topLevelSite === q.partitionKey.topLevelSite : !c.partitionKey) && (!q.domain || `.${c.domain.replace(/^\./, '')}`.endsWith(`.${q.domain}`))));
    },
    // like Firefox: removes the first cookie the address could read
    remove: async ({ url, name, storeId, partitionKey }) => {
      const u = new URL(url);
      const i = jar.findIndex((c) => c.name === name && c.storeId === storeId && JSON.stringify(c.partitionKey) === JSON.stringify(partitionKey) && readsCookie(u.hostname, c) && u.pathname.startsWith(c.path) && (!c.secure || u.protocol === 'https:'));
      if (i >= 0) jar.splice(i, 1);
    },
  },
  webRequest: wr,
};
let openGate;
settingsGate = new Promise((r) => { openGate = r; });
store.settings = { blockAll: true, enabledSites: ['https://shop.example'] };
const protect = await import('../background/protect.js');
const capture = await import('../background/capture.js');
const records = [];
globalThis.setInterval = () => 0;
const { getProtection, setBlocking, siteDataCount, clearSiteData } = protect.handlers;
const SHOP = 'https://shop.example';
let id = 0;
/** One request the way Firefox reports it; resolves to true when it was cancelled. */
async function go(url, { type = 'script', page = `${SHOP}/`, tabId = 1, error, requestId = `r${++id}`, ...extra } = {}) {
  const now = performance.timeOrigin + performance.now();
  const d = { requestId, tabId, url, type, method: 'GET', timeStamp: now, frameId: 0, documentUrl: type === 'main_frame' ? undefined : page, ...extra };
  const cancelled = (await Promise.all(wr.onBeforeRequest.fire(d))).some((r) => r?.cancel);
  if (cancelled || error) wr.onErrorOccurred.fire({ ...d, error: cancelled ? 'NS_ERROR_ABORT' : error });
  else { wr.onHeadersReceived.fire({ ...d, statusCode: 200, responseHeaders: [] }); wr.onCompleted.fire({ ...d, statusCode: 200 }); }
  return cancelled;
}
const GA = 'https://www.google-analytics.com/g/collect';
const set = async (patch) => { const { saveSettings } = await import('../background/settings.js'); await saveSettings(patch); await new Promise((r) => later(r, 5)); };
const names = (r) => r.companies.map((c) => c.name);

test('browser start: the first requests wait for the settings instead of slipping through', async () => {
  protect.start();
  capture.startCapture({ onRecord: (r) => records.push(r) });
  openTabs = [{ id: 1, url: `${SHOP}/` }];
  const page = go(`${SHOP}/`, { type: 'main_frame' });
  const first = go(GA);
  openGate();
  assert.equal(await page, false);
  assert.equal(await first, true);
  const r = await getProtection({ tabId: 1, origin: SHOP });
  assert.deepEqual([r.on, r.scope, r.blocked, r.trackers, r.reload, r.seen], [true, 'all', 1, 0, false, true]);
});

test('a blocked request leaves no trace in the record, a real failure does', async () => {
  records.length = 0;
  assert.equal(await go(GA), true);
  assert.equal(records.length, 0);
  await go(`${SHOP}/api/x`, { type: 'xmlhttprequest', error: 'NS_ERROR_NET_RESET' });
  await go('https://cdn.pictures.example/a.png', { type: 'image' });
  assert.deepEqual(records.map((r) => [r.url, r.error]), [[`${SHOP}/api/x`, 'NS_ERROR_NET_RESET'], ['https://cdn.pictures.example/a.png', undefined]]);
  assert.equal(protect.blocks(SHOP, 'https://static.hotjar.com/'), true);
  assert.equal(protect.blocks(SHOP, 'https://cdn.pictures.example/'), false);
});

test('a script Firefox asks for twice counts once, repeated beacons count each time', async () => {
  await go(`${SHOP}/`, { type: 'main_frame' });
  for (let i = 0; i < 2; i++) { assert.equal(await go('https://static.hotjar.com/a.js'), true); assert.equal(await go(GA, { type: 'ping' }), true); }
  const r = await getProtection({ tabId: 1 });
  assert.deepEqual(r.companies.map((c) => [c.name, c.requests, c.blocked]), [['Google Analytics', 0, 2], ['Hotjar', 0, 1]]);
});

test('a redirect into a tracker keeps the first hop and drops the second', async () => {
  records.length = 0;
  const d = { requestId: 'hop', tabId: 1, type: 'image', method: 'GET', frameId: 0, documentUrl: `${SHOP}/`, timeStamp: performance.timeOrigin + performance.now() };
  wr.onBeforeRequest.fire({ ...d, url: `${SHOP}/out` });
  wr.onBeforeRedirect.fire({ ...d, url: `${SHOP}/out`, redirectUrl: GA, statusCode: 302 });
  assert.equal(await go(GA, { requestId: 'hop', type: 'image' }), true);
  assert.deepEqual(records.map((r) => [r.url, r.status, r.error]), [[`${SHOP}/out`, 302, undefined]]);
});

test('never blocked: the page itself, its own files, what pages need, the browser\'s traffic', async () => {
  assert.equal(await go('https://www.google-analytics.com/', { type: 'main_frame', tabId: 9 }), false);
  assert.equal(await go('https://www.google-analytics.com/a.js', { tabId: 9, page: 'https://www.google-analytics.com/' }), false);
  for (const url of [`${SHOP}/hotjar.js`, 'https://js.stripe.com/v3', 'https://app.launchdarkly.com/x']) assert.equal(await go(url), false, url);
  assert.equal(await go(GA, { tabId: -1 }), false);
});

test('frames belong to the page in the address bar', async () => {
  assert.equal(await go(GA, { frameId: 5, documentUrl: 'https://ads.example.net/f', frameAncestors: [{ url: `${SHOP}/` }] }), true);
});

test('switching off for one site: exception while blocking is on everywhere, and the listener always stays', async () => {
  await go(`${SHOP}/`, { type: 'main_frame' });
  await setBlocking({ origin: SHOP, on: false, tabId: 1 });
  assert.deepEqual(store.settings.blockExcept, [SHOP]);
  assert.equal(await go(GA), false);
  const r = await getProtection({ tabId: 1, origin: SHOP });
  assert.deepEqual([r.on, r.scope, r.everywhere, r.trackers, r.blocked, r.reload], [false, 'off', true, 1, 0, true]);
  assert.ok(wr.onBeforeRequest.fns.some((f) => f.extra?.includes('blocking')));
  await set({ blockAll: false });
  // Firefox forgets a listener that is removed, and would then let requests through at the next browser start
  assert.ok(wr.onBeforeRequest.fns.some((f) => f.extra?.includes('blocking')));
  assert.equal(await go(GA), false);
  await setBlocking({ origin: SHOP, on: true, tabId: 1 });
  assert.deepEqual([store.settings.blockSites, store.settings.blockExcept], [[SHOP], []]);
  assert.ok(wr.onBeforeRequest.fns.some((f) => f.extra?.includes('blocking')));
  assert.equal(await go(GA), true);
  assert.equal((await getProtection({ tabId: 1, origin: SHOP })).scope, 'site');
  await assert.rejects(setBlocking({ origin: 'about:config', on: true }), /only be blocked on websites/);
});

test('a new load starts at zero; a download and Back show the right page', async () => {
  await go(`${SHOP}/one`, { type: 'main_frame' });
  await go('https://static.hotjar.com/a.js', { page: `${SHOP}/one` });
  await go('https://files.example.org/big.zip', { type: 'main_frame' });
  openTabs[0].url = `${SHOP}/one`;
  assert.deepEqual(names(await getProtection({ tabId: 1 })), ['Hotjar']);
  await go(`${SHOP}/two`, { type: 'main_frame' });
  openTabs[0].url = `${SHOP}/two`;
  assert.deepEqual(names(await getProtection({ tabId: 1 })), []);
  openTabs[0].url = `${SHOP}/one`; // Back, straight from memory
  assert.deepEqual(names(await getProtection({ tabId: 1 })), ['Hotjar']);
});

test('what Firefox or another blocker stopped was not told either', async () => {
  await set({ blockSites: [] });
  await go(`${SHOP}/three`, { type: 'main_frame' });
  openTabs[0].url = `${SHOP}/three`;
  for (const error of ['NS_ERROR_TRACKING_URI', 'NS_ERROR_ABORT', 'NS_ERROR_UNKNOWN_HOST']) await go(GA, { page: `${SHOP}/three`, error });
  await go('https://static.hotjar.com/a.js', { page: `${SHOP}/three`, error: 'NS_BINDING_ABORTED' }); // the page gave up later
  const r = await getProtection({ tabId: 1 });
  assert.deepEqual([names(r), r.trackers, r.blocked, r.stopped], [['Hotjar'], 1, 0, 3]);
});

test('closing a tab forgets it, and nothing about pages is ever stored', async () => {
  browser.tabs.onRemoved.fire(1);
  assert.equal((await getProtection({ tabId: 1 })).seen, false);
  assert.equal((await getProtection({ tabId: 404, origin: SHOP })).seen, false);
  assert.deepEqual(Object.keys(store), ['settings']);
});

test('private windows: counted and blocked in memory, the switch is refused', async () => {
  await set({ blockAll: true, blockExcept: [] });
  openTabs = [{ id: 5, url: 'https://secret.example/', incognito: true, cookieStoreId: 'firefox-private' }];
  await go('https://secret.example/', { type: 'main_frame', tabId: 5, incognito: true });
  assert.equal(await go(GA, { tabId: 5, page: 'https://secret.example/', incognito: true }), true);
  assert.equal((await getProtection({ tabId: 5 })).blocked, 1);
  await assert.rejects(setBlocking({ origin: 'https://secret.example', on: false, tabId: 5 }), /private window/);
  assert.doesNotMatch(JSON.stringify(store), /secret/);
});

const cookie = (name, domain, extra = {}) => ({ name, value: 'v', domain, path: '/', secure: true, hostOnly: !domain.startsWith('.'), storeId: 'firefox-default', ...extra });
const fillJar = () => {
  jar = [cookie('sid', 'www.shop.example'), cookie('sid', '.shop.example'), cookie('theme', 'www.shop.example', { path: '/account', secure: false }),
    cookie('cart', '.shop.example', { storeId: 'firefox-container-3' }), cookie('chat', 'chat.example.net', { partitionKey: { topLevelSite: SHOP } }),
    cookie('api', 'api.shop.example'), cookie('x', 'other.example'), cookie('chat', 'chat.example.net', { partitionKey: { topLevelSite: 'https://other.example' } }), cookie('hidden', 'www.shop.example', { storeId: 'firefox-private' })];
  const local = { n: 4 };
  openTabs = [{ id: 1, url: 'https://www.shop.example/a', cookieStoreId: 'firefox-default' }, { id: 2, url: 'https://www.shop.example/b', cookieStoreId: 'firefox-default' }, { id: 3, url: 'https://other.example/' }, { id: 4, url: 'https://www.shop.example/p', incognito: true, cookieStoreId: 'firefox-private' }];
  tabStorage = { 1: { local, session: 1, kept: 2 }, 2: { local, session: 1 }, 3: { local: { n: 9 }, session: 9 }, 4: { local: { n: 7 }, session: 0 } };
};

test('deleting a site: every container, its partition, parent domain; nobody else\'s', async () => {
  fillJar();
  const origin = 'https://www.shop.example';
  const n = await siteDataCount({ origin, tabId: 1 });
  assert.deepEqual([n.cookies, n.items, n.login, n.text], [5, 6, true, '5 cookies and 6 saved items']);
  const r = await clearSiteData({ origin, tabId: 1 });
  assert.match(r.message, /^Deleted 5 cookies and 6 saved items\. If you were signed in here, you are signed out now\. The site also keeps 2 databases or caches/);
  assert.deepEqual(jar.map((c) => `${c.name}@${c.domain}@${c.storeId}`), ['api@api.shop.example@firefox-default', 'x@other.example@firefox-default', 'chat@chat.example.net@firefox-default', 'hidden@www.shop.example@firefox-private']);
  assert.deepEqual([tabStorage[1].local.n, tabStorage[3].local.n, tabStorage[4].local.n], [0, 9, 7]);
  assert.equal((await clearSiteData({ origin, tabId: 1 })).message.split('.')[0], 'There was nothing SiteLore could delete');
});

test('from a private window only the private data goes', async () => {
  fillJar();
  const r = await clearSiteData({ origin: 'https://www.shop.example', tabId: 4 });
  assert.deepEqual([r.cookies, r.items, r.login], [1, 7, false]);
  assert.equal(jar.length, 8);
  assert.equal(tabStorage[1].local.n, 4);
});

test('no open tab and protected pages are said, not hidden; other addresses are refused', async () => {
  fillJar();
  tabStorage = {};
  assert.match((await clearSiteData({ origin: 'https://www.shop.example', tabId: 1 })).message, /only be deleted while the site is open/);
  await assert.rejects(clearSiteData({ origin: 'about:blank' }), /Only websites/);
  await assert.rejects(siteDataCount({}), /Only websites/);
});

test('a blocked image that Firefox asks for twice is one request, and a tracker after 150 companies is still named', async () => {
  const shop = 'https://twice.example';
  await setBlocking({ origin: shop, on: true });
  await go(`${shop}/`, { type: 'main_frame', tabId: 21 });
  for (const n of [1, 2, 1, 2]) assert.equal(await go(`https://www.clarity.ms/i${n}.gif`, { type: 'image', page: `${shop}/`, tabId: 21 }), true);
  assert.equal((await getProtection({ tabId: 21, origin: shop })).blocked, 2);
  await setBlocking({ origin: shop, on: false });
  await go(`${shop}/`, { type: 'main_frame', tabId: 21 });
  for (let i = 0; i < 160; i++) await go(`https://img.host${i}.example/a.png`, { type: 'image', page: `${shop}/`, tabId: 21 });
  await go('https://static.hotjar.com/h.js', { page: `${shop}/`, tabId: 21 });
  assert.equal((await getProtection({ tabId: 21, origin: shop })).trackers, 1);
});
