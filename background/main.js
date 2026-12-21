// Background entry: wires capture → pipeline and exposes a message API to popup/dashboard/content.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { startCapture } from './capture.js';
import { getSettings, saveSettings, isEnabled, setEnabled } from './settings.js';
import { originOf } from '../lib/util.js';
import { handlePageInfo } from './inline.js';
import * as analyzer from './analyzer.js';
import * as discover from './discover.js';
import * as sketchy from './sketchy.js';
import * as storage from './storage.js';
import * as history from './history.js';
import * as tech from './tech.js';
import * as websocket from './websocket.js';
import * as graphql from './graphql.js';
import { redactString } from '../lib/redact.js';
import { maskValue } from '../lib/storage.js';
import { syncContentScripts, injectNow } from './injector.js';
import { testProvider, PROVIDERS } from './llm/index.js';

export const handlers = {
  async getStatus({ origin }) {
    const enabled = await isEnabled(origin);
    const site = origin ? await kb.get('sites', origin) : null;
    const endpointCount = origin ? await kb.countByIndex('endpoints', 'origin', origin) : 0;
    const findingCount = origin ? await kb.countByIndex('findings', 'origin', origin) : 0;
    const hist = origin ? await history.latestChange(origin) : null;
    return { origin, enabled, live: pipeline.live.get(origin) || null, site, endpointCount, findingCount, history: hist };
  },
  async toggleCapture({ origin, on }) {
    await setEnabled(origin, on);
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
  exportSite: async ({ origin }) => kb.exportSite(origin, { ...(await storage.exportOptions()), mask: maskValue, redact: redactString }),
  storageSnapshot: (ctx) => storage.ingestSnapshot(ctx),
  getStorage: (ctx) => storage.getStorage(ctx),
  refreshStorage: (ctx) => storage.refreshStorage(ctx),
  async importSite({ data }) {
    const origin = await kb.importSite(data);
    if (origin) pipeline.forget(origin);
    return { origin };
  },
  async wipeSite({ origin }) {
    await kb.wipeSite(origin);
    pipeline.forget(origin);
    return { ok: true };
  },
  getSettings: () => getSettings(),
  saveSettings: ({ patch }) => saveSettings(patch),
  pageInfo: (ctx) => handlePageInfo(ctx),
  scanJS: (ctx) => discover.scanJS(ctx),
  probe: (ctx) => discover.probe(ctx),
  findHidden: (ctx) => discover.findHidden(ctx),
  watchEvents: (ctx) => sketchy.handleWatch(ctx),
  detectSketchy: (ctx) => sketchy.detect(ctx),
  getSketchy: (ctx) => sketchy.getSketchy(ctx),
  aiStatus: async () => ({ enabled: await analyzer.aiEnabled() }),
  estimate: (ctx) => analyzer.estimate(ctx),
  analyze: (ctx) => analyzer.analyze(ctx),
  chat: (ctx) => analyzer.chat(ctx),
  async clearLLMCache() { const db = await kb.openDB(); await new Promise((res, rej) => { const r = db.transaction('llmcache', 'readwrite').objectStore('llmcache').clear(); r.onsuccess = res; r.onerror = () => rej(r.error); }); return { ok: true }; },
  techSpec: (ctx) => tech.getSpec(ctx),
  pageTech: (ctx) => tech.handlePageTech(ctx),
  detectTech: (ctx) => tech.detectNow(ctx),
  techDbStatus: () => tech.status(),
  updateTechDb: () => tech.updateDb(),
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
  async openDashboard({ origin }) {
    const url = browser.runtime.getURL('dashboard/dashboard.html') + (origin ? `#${encodeURIComponent(origin)}` : '');
    await browser.tabs.create({ url });
    return { ok: true };
  },
};

/** Later modules register extra handlers here. */
export function register(extra) { Object.assign(handlers, extra); }

browser.runtime.onMessage.addListener((msg, sender) => {
  const fn = handlers[msg?.type];
  if (!fn) return undefined;
  const ctx = { ...msg, sender, senderOrigin: sender?.tab?.url ? originOf(sender.tab.url) : null };
  return Promise.resolve()
    .then(() => fn(ctx))
    .catch((e) => { console.error('[sitelore]', msg.type, e); return { error: String(e?.message || e) }; });
});

// live update broadcasts (throttled per origin)
const lastPing = new Map();
pipeline.onUpdate((origin) => {
  history.noteActivity(origin);
  const now = Date.now();
  if (now - (lastPing.get(origin) || 0) < 1000) return;
  lastPing.set(origin, now);
  browser.runtime.sendMessage({ type: 'kbUpdated', origin }).catch(() => {});
  updateBadge();
});

async function updateBadge() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const origin = tab?.url ? originOf(tab.url) : null;
  const l = origin && pipeline.live.get(origin);
  const on = origin && (await isEnabled(origin));
  browser.browserAction.setBadgeBackgroundColor({ color: on ? '#7c3aed' : '#6b7280' });
  browser.browserAction.setBadgeText({ text: on ? String(l?.endpoints ?? '') || '●' : '' });
}
browser.tabs.onActivated.addListener(updateBadge);
browser.tabs.onUpdated.addListener((id, info) => { if (info.url || info.status === 'complete') updateBadge(); });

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
console.log('[sitelore] background ready');
