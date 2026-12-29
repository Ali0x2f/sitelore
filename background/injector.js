// Content scripts are registered dynamically, ONLY for sites with capture on, so SiteLore never
// touches pages you aren't recording. The runtime API watcher (content/watch.js) is opt-in on top.
import { getSettings } from './settings.js';
import { safeUrl, originOf } from '../lib/util.js';

let regs = [];

function patterns(settings) {
  if (settings.captureAll) return ['http://*/*', 'https://*/*'];
  // match patterns can't carry ports: http://localhost:3000 → http://localhost/*
  return [...new Set(settings.enabledSites.map((o) => { const u = safeUrl(o); return u ? `${u.protocol}//${u.hostname}/*` : null; }).filter(Boolean))];
}

// Registrations run one at a time: toggling capture and the settings listener both trigger a sync,
// and two overlapping syncs could otherwise each register a copy.
let chain = Promise.resolve();
export function syncContentScripts() {
  chain = chain.then(doSync, doSync);
  return chain;
}

async function doSync() {
  const s = await getSettings();
  const old = regs;
  regs = [];
  for (const r of old) await r.unregister().catch(() => {});
  const matches = patterns(s);
  if (!matches.length) return;
  regs.push(await browser.contentScripts.register({ matches, js: [{ file: '/content/techprobe.js' }, { file: '/content/content.js' }], runAt: 'document_idle' }));
  if (s.wsCapture) {
    regs.push(await browser.contentScripts.register({ matches, js: [{ file: '/content/wscapture.js' }], runAt: 'document_start', allFrames: true }));
  }
  if (s.deepWatch) {
    regs.push(await browser.contentScripts.register({ matches, js: [{ file: '/content/watch.js' }], runAt: 'document_start', allFrames: true }));
  }
}

/** Start the page harvester right away in already-open tabs of a newly enabled site. */
export async function injectNow(origin) {
  const tabs = await browser.tabs.query({});
  for (const t of tabs) {
    if (t.incognito || originOf(t.url) !== origin) continue;
    browser.tabs.executeScript(t.id, { file: '/content/techprobe.js', runAt: 'document_idle' })
      .then(() => browser.tabs.executeScript(t.id, { file: '/content/content.js', runAt: 'document_idle' })).catch(() => {});
  }
}

let pending = null;
browser.storage.onChanged.addListener((c, area) => {
  if (area !== 'local' || !c.settings) return;
  const a = c.settings.oldValue || {};
  const b = c.settings.newValue || {};
  if (JSON.stringify([a.enabledSites, a.captureAll, a.deepWatch, a.wsCapture]) === JSON.stringify([b.enabledSites, b.captureAll, b.deepWatch, b.wsCapture])) return;
  clearTimeout(pending);
  pending = setTimeout(() => syncContentScripts().catch((e) => console.error('[sitelore] inject', e)), 100);
});
