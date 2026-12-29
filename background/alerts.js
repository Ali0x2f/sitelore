// Tells you right away when a page runs software with known vulnerabilities: a mark on the toolbar icon
// and a notification. Each page is checked once it has loaded, and once more a few seconds later for libraries
// that arrive late (tag managers, lazy loading). Results live in memory only, because a
// stored list of alerts would be a list of the sites you visit.
import { getSettings, saveSettings, isEnabled } from './settings.js';
import { quickCheck } from './tech.js';
import { lookup } from './vulns.js';
import { severityRank } from '../lib/vulns.js';

const COLOR = { critical: '#c0392b', high: '#c0392b', medium: '#b9770e', low: '#8a7433' };
const tabs = new Map();     // tabId -> { origin, items: [{ name, version, severity, fixed, count }] }
const checks = new Map();   // tabId -> number of the latest check, so a slow one can't mark the next page
const timers = new Map();   // tabId -> timer of the second check
const notified = new Map(); // origin -> Set of "name version" already announced

const originOf = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; } };
const reaches = (severity, min) => min !== 'never' && severityRank(severity) >= severityRank(min);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const label = (t) => `${t.name} ${t.version}`;

/** Mark or unmark the toolbar icon of one tab. */
async function paint(tabId) {
  const s = await getSettings();
  const t = tabs.get(tabId);
  const shown = t && s.techDetect && s.vulnCheck !== 'off' && !s.vulnMuted.includes(t.origin) ? t.items.filter((i) => reaches(i.severity, s.vulnBadge)) : [];
  const b = browser.browserAction;
  try {
    // null hands the icon back to the normal, not tab-specific, badge and title
    await b.setBadgeText?.({ tabId, text: shown.length ? '!' : null });
    await b.setBadgeBackgroundColor?.({ tabId, color: shown.length ? COLOR[shown[0].severity] : null });
    await b.setTitle?.({ tabId, title: shown.length ? `SiteLore: known vulnerabilities in ${shown.map(label).join(', ')}` : null });
  } catch { /* the tab was closed */ }
}

/** @param known  what the first check of this page already reported */
async function notify(tab, { origin, items }, known) {
  const s = await getSettings();
  if (tab.incognito || !browser.notifications) return; // private pages stay out of the system's notification list
  const seen = notified.get(origin) || new Set();
  const news = items.filter((i) => !known.includes(label(i)) && reaches(i.severity, s.vulnNotify) && (s.vulnRepeat === 'always' || !seen.has(label(i))));
  if (!news.length) return;
  notified.set(origin, new Set([...seen, ...news.map(label)]));
  const lines = news.slice(0, 3).map((i) => `${label(i)}: ${plural(i.count, 'known vulnerability', 'known vulnerabilities')}, worst ${i.severity}`);
  if (news.length > 3) lines.push(`and ${news.length - 3} more`);
  const id = `sitelore-vuln-${tab.id}`;
  await browser.notifications.create(id, {
    type: 'basic', iconUrl: browser.runtime.getURL('icons/icon.svg'),
    title: `Vulnerable software on ${origin.replace(/^https?:\/\//, '')}`,
    message: `${lines.join('\n')}\nClick to go to the tab, then open SiteLore for details.`,
  });
}

function clear(tabId) {
  clearTimeout(timers.get(tabId));
  timers.delete(tabId);
  checks.set(tabId, (checks.get(tabId) || 0) + 1);
  if (tabs.delete(tabId)) paint(tabId);
}

/** @param again  true for the second look at the same page */
export async function check(tabId, { again = false } = {}) {
  const n = (checks.get(tabId) || 0) + 1;
  checks.set(tabId, n);
  const s = await getSettings();
  if (!s.techDetect || s.vulnCheck === 'off' || (s.vulnBadge === 'never' && s.vulnNotify === 'never')) return;
  const tab = await browser.tabs.get(tabId).catch(() => null);
  const origin = tab && originOf(tab.url);
  if (!origin || s.vulnMuted.includes(origin) || (s.vulnCheck === 'captured' && !(await isEnabled(origin)))) return;
  const found = await quickCheck(tabId);
  const vulns = found.length ? await lookup({ items: found }) : {};
  if (checks.get(tabId) !== n) return; // the tab moved on meanwhile
  const before = (again && tabs.get(tabId)?.items) || [];
  const items = found.filter((t) => vulns[label(t)]).map((t) => { const v = vulns[label(t)]; return { name: t.name, version: t.version, severity: v.severity, fixed: v.fixed, count: v.list.length }; })
    // a library the first check saw stays reported, unless its version turned out to be another one
    .concat(before.filter((i) => !found.some((t) => t.name === i.name)))
    .sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
  if (!items.length) { if (tabs.delete(tabId)) await paint(tabId); return; }
  tabs.set(tabId, { origin, items });
  await paint(tabId);
  await notify(tab, { origin, items }, before.map(label));
}

/** Stop or resume alerts for one site. */
export async function mute({ origin, on, tabId }) {
  if (!originOf(origin)) return { muted: false };
  const { vulnMuted } = await getSettings();
  await saveSettings({ vulnMuted: on ? [...new Set([...vulnMuted, origin])] : vulnMuted.filter((o) => o !== origin) });
  if (!on && tabId != null) await check(tabId);
  return { muted: !!on };
}

/** A page finished loading: check it now, and once more later. */
async function loaded(tabId) {
  const n = checks.get(tabId);
  const { vulnRecheck } = await getSettings();
  clearTimeout(timers.get(tabId));
  if (vulnRecheck > 0 && checks.get(tabId) === n) timers.set(tabId, setTimeout(() => { timers.delete(tabId); check(tabId, { again: true }).catch(failed); }, vulnRecheck * 1000));
  await check(tabId);
}
const failed = (e) => console.warn('[sitelore] vulnerability check', e);

export function start() {
  browser.tabs.onUpdated.addListener((id, info) => {
    if (info.status === 'loading') clear(id);
    else if (info.status === 'complete') loaded(id).catch(failed);
  });
  browser.tabs.onRemoved.addListener((id) => { clearTimeout(timers.get(id)); for (const m of [timers, tabs, checks]) m.delete(id); });
  browser.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.settings) for (const id of tabs.keys()) paint(id); });
  browser.notifications?.onClicked.addListener(async (id) => {
    const tabId = Number(/^sitelore-vuln-(\d+)$/.exec(id)?.[1] ?? NaN);
    if (Number.isNaN(tabId)) return;
    browser.notifications.clear(id);
    try {
      const tab = await browser.tabs.update(tabId, { active: true });
      await browser.windows?.update(tab.windowId, { focused: true });
    } catch { /* the tab is gone */ }
  });
}
