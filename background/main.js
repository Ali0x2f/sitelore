// Background entry: wires capture → pipeline and exposes a message API to popup/dashboard/content.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { startCapture, syncCapture } from './capture.js';
import { getSettings, saveSettings, isEnabled, setEnabled } from './settings.js';
import { originOf, safeUrl } from '../lib/util.js';
import { handlePageInfo } from './inline.js';
import * as analyzer from './analyzer.js';
import * as discover from './discover.js';
import * as sketchy from './sketchy.js';
import * as storage from './storage.js';
import * as history from './history.js';
import * as tech from './tech.js';
import { getLogos } from './logos.js';
import * as vulns from './vulns.js';
import * as alerts from './alerts.js';
import * as websocket from './websocket.js';
import * as graphql from './graphql.js';
import { summarize } from '../lib/summary.js';
import { maskValue } from '../lib/storage.js';
import { syncContentScripts, injectNow } from './injector.js';
import './welcome.js';
import * as protect from './protect.js';
import * as overview from './overview.js';
import { testProvider, PROVIDERS } from './llm/index.js';

// Work on a site needs a record of it; asking for an uncaptured one must not create an empty entry.
const NOTHING_YET = 'Nothing is captured for this site yet. Turn capture on and reload the page first.';
const needsSite = (fn) => async (ctx) => {
  if (!(await pipeline.hasSite(ctx.origin))) throw new Error(NOTHING_YET);
  return fn(ctx);
};

/** Drop everything held in memory for a site, timers and unwritten rows included. */
function forgetSite(origin) {
  for (const m of [pipeline, storage, sketchy, tech, history, websocket]) m.forget(origin);
}

/** Every local check in one go: scripts, hidden content, technologies, behaviour. No AI, no probing. */
const checking = new Map();
function fullCheck(ctx) {
  const { origin } = ctx;
  if (!checking.has(origin)) checking.set(origin, runFullCheck(origin).finally(() => checking.delete(origin)));
  return checking.get(origin);
}
async function runFullCheck(origin) {
  const steps = [['scripts', discover.scanJS], ['technologies', tech.detectNow], ['hidden content', discover.findHidden], ['behaviour', sketchy.detect]];
  const failed = [];
  for (const [name, fn] of steps) {
    try { await fn({ origin }); } catch (e) { console.error('[sitelore] full check', name, e); failed.push(name); }
  }
  const site = await pipeline.getSite(origin);
  site.lastCheck = Date.now();
  pipeline.markSiteDirty(origin);
  await pipeline.flush();
  const findings = await kb.countByIndex('findings', 'origin', origin);
  // no number: the popup and the Summary count what matters, and a second count beside theirs only raises questions
  const message = `Check done${failed.length ? `. Could not check: ${failed.join(', ')}` : ''}`;
  browser.runtime.sendMessage({ type: 'progress', origin, done: 1, total: 1, label: message }).catch(() => {});
  return { findings, failed, message };
}

export const handlers = {
  async getStatus({ origin }) {
    const enabled = await isEnabled(origin);
    const site = origin ? await kb.get('sites', origin) : null;
    const endpointCount = origin ? await kb.countByIndex('endpoints', 'origin', origin) : 0;
    const findingCount = origin ? await kb.countByIndex('findings', 'origin', origin) : 0;
    const hist = origin ? await history.latestChange(origin) : null;
    return { origin, enabled, captureAll: (await getSettings()).captureAll, live: pipeline.live.get(origin) || null, site, endpointCount, findingCount, history: hist, saveError: pipeline.lastSaveError() };
  },
  /** The Summary's verdict and top findings, for the popup. */
  async getVerdict({ origin }) {
    if (!(await pipeline.hasSite(origin))) return null;
    const [site, endpoints, findings] = [await pipeline.getSite(origin), await pipeline.allEndpoints(origin), await kb.byIndex('findings', 'origin', origin)];
    const { verdict, notable, needsCheck, lastCheck } = summarize({ site, endpoints, findings });
    return { verdict, needsCheck, lastCheck, total: notable.length, top: notable.slice(0, 4).map(({ type, title, severity }) => ({ type, title, severity })) };
  },
  async toggleCapture({ origin, on }) {
    await setEnabled(origin, on);
    await syncCapture();
    if (on) { await pipeline.getSite(origin); await syncContentScripts(); injectNow(origin); storage.captureCookies({ origin }).catch(() => {}); }
    await pipeline.flush();
    return { enabled: on };
  },
  async listSites() {
    const sites = await kb.all('sites');
    return sites.sort((a, b) => b.lastSeen - a.lastSeen).map((s) => ({
      origin: s.origin, lastSeen: s.lastSeen, requestCount: s.requestCount,
      tech: Object.keys(s.tech || {}), analyzed: !!s.summary,
    }));
  },
  getSite: ({ origin }) => kb.get('sites', origin),
  getEndpoints: async ({ origin }) => { await pipeline.flush(); return kb.byIndex('endpoints', 'origin', origin); },
  getRequests: ({ origin, limit }) => kb.recentRequests(origin, limit || 1000),
  getSamples: ({ endpointId }) => kb.byIndex('samples', 'endpointId', endpointId),
  getFindings: ({ origin }) => kb.byIndex('findings', 'origin', origin),
  getPages: ({ origin }) => kb.byIndex('pages', 'origin', origin),
  exportSite: async ({ origin }) => { await pipeline.flush(); return kb.exportSite(origin, { ...(await storage.exportOptions()), mask: maskValue }); },
  storageSnapshot: (ctx) => storage.ingestSnapshot(ctx),
  getStorage: (ctx) => storage.getStorage(ctx),
  refreshStorage: (ctx) => storage.refreshStorage(ctx),
  async importSite({ data }) {
    const target = data?.site?.origin;
    await pipeline.flush(); // an import that fails leaves the site as it is, newest rows included
    if (target) forgetSite(target);
    const origin = await kb.importSite(data);
    forgetSite(origin);
    return { origin };
  },
  async wipeSite({ origin }) {
    // capture stops too, otherwise an open tab would start filling the site again at once
    const { enabledSites, captureAll, vulnMuted, blockSites, blockExcept } = await getSettings();
    if (enabledSites.includes(origin)) await setEnabled(origin, false);
    forgetSite(origin);
    await pipeline.flush();
    await kb.wipeSite(origin);
    forgetSite(origin);
    browser.runtime.sendMessage({ type: 'siteWiped', origin }).catch(() => {}); // another dashboard may be showing it
    const muted = vulnMuted.includes(origin) ? ' Its vulnerability alerts stay muted, see Settings.' : '';
    // forgetting this quietly would let the trackers back in
    const choice = [...blockSites, ...blockExcept].includes(origin) ? ' Your choice about its trackers is kept, see Settings.' : '';
    return { ok: true, message: `Deleted everything recorded for ${origin}.${muted}${choice}${captureAll ? ' "Capture on every site" is on, so visiting it records it again.' : ''}` };
  },
  getSettings: () => getSettings(),
  saveSettings: ({ patch }) => saveSettings(patch),
  pageInfo: (ctx) => handlePageInfo(ctx),
  scanJS: needsSite(discover.scanJS),
  fullCheck: needsSite(fullCheck),
  probe: needsSite(discover.probe),
  findHidden: needsSite(discover.findHidden),
  watchEvents: (ctx) => sketchy.handleWatch(ctx),
  detectSketchy: needsSite(sketchy.detect),
  getSketchy: (ctx) => sketchy.getSketchy(ctx),
  aiStatus: async () => ({ enabled: await analyzer.aiEnabled() }),
  estimate: needsSite(analyzer.estimate),
  analyze: needsSite(analyzer.analyze),
  chat: needsSite(analyzer.chat),
  async clearLLMCache() { const db = await kb.openDB(); await new Promise((res, rej) => { const r = db.transaction('llmcache', 'readwrite').objectStore('llmcache').clear(); r.onsuccess = res; r.onerror = () => rej(r.error); }); return { ok: true }; },
  techSpec: (ctx) => tech.getSpec(ctx),
  pageTech: (ctx) => tech.handlePageTech(ctx),
  detectTech: needsSite(tech.detectNow),
  techDbStatus: () => tech.status(),
  updateTechDb: () => tech.updateDb(),
  muteVulns: (ctx) => alerts.mute(ctx),
  techVulns: (ctx) => vulns.lookup(ctx),
  techLogos: (ctx) => getLogos(ctx),
  techGlance: ({ tabId }) => tech.glance({ tabId }),
  wsFrames: (ctx) => websocket.handleFrames(ctx),
  getWsFrames: (ctx) => websocket.getFrames(ctx),
  getGraphql: (ctx) => graphql.getGraphql(ctx),
  gqlIntrospect: (ctx) => graphql.introspect(ctx),
  gqlRun: (ctx) => graphql.runQuery(ctx),
  gqlForget: (ctx) => graphql.forgetSchema(ctx),
  getHistory: (ctx) => history.getHistory(ctx),
  historySummary: ({ origin }) => history.latestChange(origin),
  checkpoint: ({ origin }) => history.checkpoint({ origin, manual: true }),
  getChat: ({ origin }) => kb.get('chats', origin),
  clearChat: ({ origin }) => kb.del('chats', origin),
  async testProvider({ name, cfg }) { return testProvider(name, cfg); },
  listProviders: () => Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, { label: v.label, needsKey: v.needsKey }])),
  async openDashboard({ origin, tab }) {
    const base = browser.runtime.getURL('dashboard/dashboard.html');
    const url = base + (origin ? `#${encodeURIComponent(origin)}${tab ? `/${tab}` : ''}` : '');
    // reuse the dashboard that is already open instead of piling up tabs
    const open = (await browser.tabs.query({})).find((t) => t.url?.startsWith(base));
    if (open && browser.tabs.update) {
      await browser.tabs.update(open.id, { url, active: true });
      await browser.windows?.update(open.windowId, { focused: true }).catch(() => {});
    } else await browser.tabs.create({ url });
    return { ok: true };
  },
};

Object.assign(handlers, protect.handlers, overview.handlers);

// Web pages only ever reach us through our content scripts, and those send nothing but these.
const FROM_PAGES = new Set(['pageInfo', 'storageSnapshot', 'watchEvents', 'techSpec', 'pageTech', 'wsFrames']);
browser.runtime.onMessage.addListener((msg, sender) => {
  const fn = Object.hasOwn(handlers, msg?.type) ? handlers[msg.type] : null;
  if (!fn) return undefined;
  if (/^https?:$/.test(safeUrl(sender?.url)?.protocol || '') && !FROM_PAGES.has(msg.type)) return undefined;
  if (sender?.tab?.incognito && FROM_PAGES.has(msg.type)) return Promise.resolve(null); // private windows are never recorded
  const ctx = { ...msg, sender, senderOrigin: sender?.tab?.url ? originOf(sender.tab.url) : null };
  return Promise.resolve()
    .then(() => fn(ctx))
    .catch((e) => { console.error('[sitelore]', msg.type, e); return { error: String(e?.message || e) }; });
});

// live update broadcasts (throttled per origin)
const lastPing = new Map();
const nextPing = new Map();
function ping(origin) {
  lastPing.set(origin, Date.now());
  browser.runtime.sendMessage({ type: 'kbUpdated', origin }).catch(() => {});
  updateBadge().catch(() => {});
}
pipeline.onUpdate((origin) => {
  history.noteActivity(origin);
  const wait = (lastPing.get(origin) || 0) + 1000 - Date.now();
  if (wait <= 0) ping(origin);
  // the last update of a burst is announced too, or views would stay one step behind
  else if (!nextPing.has(origin)) nextPing.set(origin, setTimeout(() => { nextPing.delete(origin); ping(origin); }, wait));
});

async function updateBadge() {
  browser.browserAction.setBadgeBackgroundColor({ color: '#5c5c5c' });
  for (const tab of await browser.tabs.query({ active: true })) { // one in each window
    const origin = tab.url ? originOf(tab.url) : null;
    const l = origin && pipeline.live.get(origin);
    const on = origin && !tab.incognito && (await isEnabled(origin));
    browser.browserAction.setBadgeText({ windowId: tab.windowId, text: on ? String(l?.endpoints ?? '') || '●' : '' }).catch(() => {}); // the window may be closed by now
  }
}
browser.tabs.onActivated.addListener(updateBadge);
browser.tabs.onUpdated.addListener((id, info) => { if (info.url || info.status === 'complete') updateBadge(); });

alerts.start();
protect.start();

// Ollama rejects requests carrying a moz-extension:// Origin unless OLLAMA_ORIGINS is set.
// Strip Origin from our own (tabId -1) calls to localhost so it works out of the box.
browser.webRequest.onBeforeSendHeaders.addListener((d) => {
  if (d.tabId !== -1 || !String(d.originUrl || '').startsWith(browser.runtime.getURL(''))) return {};
  return { requestHeaders: d.requestHeaders.filter((h) => h.name.toLowerCase() !== 'origin') };
}, { urls: ['http://localhost/*', 'http://127.0.0.1/*'] }, ['blocking', 'requestHeaders']);

syncContentScripts().catch((e) => console.error('[sitelore] inject', e));
pipeline.requestHooks.push(tech.onRequest);
tech.status().catch(() => {});
tech.startTabWatch();

startCapture({ onRecord: (rec) => pipeline.ingest(rec).catch((e) => console.error('[sitelore] ingest', e)) });
kb.cleanOldRequests().catch((e) => console.error('[sitelore] clean-up', e));
console.log('[sitelore] background ready');
