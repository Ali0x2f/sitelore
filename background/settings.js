// Settings live in browser.storage.local (never exported with the KB).
export const DEFAULTS = {
  captureAll: false,          // capture on every site, not only enabled ones
  enabledSites: [],           // origins with capture switched on
  bodyCapBytes: 2 * 1024 * 1024,
  storeThirdPartyBodies: false,
  redactForLLM: true,
  exportStorageValues: false, // exports mask cookie/storage values unless this is on
  wsCapture: false,           // WebSocket message capture (hooks WebSocket.prototype in captured pages); opt-in
  deepWatch: false,           // runtime API watcher (fingerprinting/clipboard/pop-up hooks); opt-in, can trip anti-bot checks
  techDetect: true,           // technology fingerprints from the open-source webappanalyzer rules (downloaded, not bundled)
  techDbUrl: 'https://raw.githubusercontent.com/enthec/webappanalyzer/main/src',
  techLogosAll: false,        // also fetch less common logos when found (tells GitHub which technology it was)
  vulnCheck: 'all',           // look for known vulnerabilities when a page loads: 'all' sites, 'captured' ones, 'off'
  vulnBadge: 'low',           // mark the toolbar icon from this severity: low, medium, high, critical, 'never'
  vulnNotify: 'high',         // show a notification from this severity
  vulnRepeat: 'once',         // notify 'once' per site until Firefox restarts, or 'always' (every page load)
  vulnRecheck: 5,             // seconds until a loaded page is checked once more for late libraries (0 = never)
  vulnMuted: [],              // origins without alerts
  blockAll: false,            // stop known trackers on every site
  blockSites: [],             // origins where known trackers are stopped although blockAll is off
  blockExcept: [],            // origins where nothing is stopped although blockAll is on
  activeProbing: false,       // allow the "Probe" button (same-origin GET only)
  probeDelayMs: 800,
  llm: {
    bulkProvider: 'none',     // 'none' = no AI at all (default). Sitelore is fully useful without it.
                              // Otherwise the cheap/local tier for per-endpoint passes.
    synthProvider: '',        // optional strong tier: site synthesis + chat ('' = same as bulk)
    maxTokensPerRun: 60000,
    batchTokens: 3500,
    providers: {
      ollama:    { baseUrl: 'http://localhost:11434', model: 'llama3.1:8b', apiKey: '' },
      deepseek:  { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '' },
      gemini:    { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', apiKey: '' },
      openai:    { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: '' },
      anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-6', apiKey: '' },
    },
  },
};

let cache;

function deepMerge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over || {})) out[k] = deepMerge(base[k], over[k]);
  return out;
}

export async function getSettings() {
  if (cache) return cache;
  const { settings } = await browser.storage.local.get('settings');
  cache = deepMerge(DEFAULTS, settings || {});
  return cache;
}

export async function saveSettings(patch) {
  const cur = await getSettings();
  cache = deepMerge(cur, patch);
  await browser.storage.local.set({ settings: cache });
  return cache;
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) cache = deepMerge(DEFAULTS, changes.settings.newValue || {});
});

export async function isEnabled(origin) {
  const s = await getSettings();
  return !!origin && (s.captureAll || s.enabledSites.includes(origin));
}

export async function setEnabled(origin, on) {
  const s = await getSettings();
  const set = new Set(s.enabledSites);
  on ? set.add(origin) : set.delete(origin);
  return saveSettings({ enabledSites: [...set] });
}
