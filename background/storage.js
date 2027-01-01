// Cookies (all of them, HttpOnly and partitioned included, via the cookies API),
// localStorage, sessionStorage and IndexedDB names, kept per site. Values never leave the machine.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { isEnabled, getSettings } from './settings.js';
import { classifyEntry, entryId, storageFindings } from '../lib/storage.js';
import { safeUrl, siteOf, isThirdParty, originOf } from '../lib/util.js';

const MAX_THIRD_PARTY_SITES = 40;
const timers = new Map();

async function getAllCookies(query) {
  try { return await browser.cookies.getAll(query); }
  catch {
    try { return await browser.cookies.getAll({ ...query, firstPartyDomain: null }); } // first-party isolation on
    catch { return []; }
  }
}

function buildEntry(origin, area, scope, key, raw, old, extra = {}) {
  const value = String(raw ?? '');
  const c = classifyEntry(key, value);
  const id = entryId(origin, area, scope + (extra.partition ? `|${extra.partition}` : ''), key);
  return {
    id, origin, area, scope, key, value, size: key.length + value.length,
    kind: c.kind, sensitive: c.sensitive, pii: c.pii, jwt: c.jwt, schema: c.schema,
    firstSeen: old?.firstSeen || Date.now(), lastSeen: Date.now(),
    changes: (old?.changes || 0) + (old && old.value !== value ? 1 : 0),
    present: true, ...extra,
  };
}

// Cookie and web-storage snapshots of one site run one after the other: each reads the stored
// entries, changes its own part and recounts, so overlapping runs would undo each other.
const queues = new Map();
function inTurn(origin, fn) {
  const p = (queues.get(origin) || Promise.resolve()).then(fn, fn);
  const settled = p.catch(() => {}).then(() => { if (queues.get(origin) === settled) queues.delete(origin); });
  queues.set(origin, settled);
  return p;
}

/** Cancel a pending cookie snapshot (after wipe/import). */
export function forget(origin) { clearTimeout(timers.get(origin)); timers.delete(origin); }

async function finalize(origin, entries, web = false) {
  const site = await pipeline.getSite(origin);
  const live = entries.filter((e) => e.present !== false);
  const count = (area) => live.filter((e) => e.area === area).length;
  const before = site.storageStats;
  site.storageStats = {
    web: web || (before ? before.web !== false : false), // local and session storage of a page were read; earlier versions did not say
    cookies: count('cookie'), local: count('local'), session: count('session'),
    tokens: live.filter((e) => e.sensitive).length, tracking: live.filter((e) => e.kind === 'tracking-id').length,
    bytes: live.reduce((n, e) => n + e.size, 0), ts: Date.now(),
  };
  const findings = storageFindings(origin, entries);
  const old = await kb.byIndex('findings', 'origin', origin);
  for (const f of old.filter((x) => x.source === 'storage')) await kb.del('findings', f.id);
  await kb.putMany('findings', findings);
  pipeline.markSiteDirty(origin);
  await pipeline.flush();
}

/** From content.js: a full snapshot of local/session storage for one frame scope. */
export function ingestSnapshot(ctx) {
  const origin = originOf(ctx.sender?.tab?.url);
  return inTurn(origin, () => saveSnapshot({ ...ctx, origin }));
}

async function saveSnapshot({ origin, scope, local = {}, session = {}, idb = [] }) {
  if (!origin || !(await isEnabled(origin))) return { ignored: true };
  scope = originOf(scope) || origin;
  const existing = await kb.byIndex('storage', 'origin', origin);
  const byId = new Map(existing.map((e) => [e.id, e]));
  const out = [];
  for (const [area, data] of [['local', local], ['session', session]]) {
    const seen = new Set();
    for (const [key, v] of Object.entries(data).slice(0, 500)) {
      const id = entryId(origin, area, scope, key);
      const e = buildEntry(origin, area, scope, key, v.value, byId.get(id), { truncated: !!v.truncated });
      seen.add(e.id);
      out.push(e);
      byId.set(e.id, e);
    }
    // keys that disappeared from this scope (logout, cleared cart…)
    for (const e of existing) if (e.area === area && e.scope === scope && !seen.has(e.id) && e.present !== false) { const g = { ...e, present: false }; out.push(g); byId.set(g.id, g); }
  }
  await kb.putMany('storage', out);
  const site = await pipeline.getSite(origin);
  site.idb = { ...(site.idb || {}), [scope]: idb.slice(0, 50) };
  await finalize(origin, [...byId.values()], true);
  return { entries: out.length };
}

/** Snapshot every cookie relevant to the site: first party, partitioned, and contacted third parties. */
export function captureCookies({ origin }) { return inTurn(origin, () => saveCookies(origin)); }

async function saveCookies(origin) {
  if (!origin || !(await isEnabled(origin))) return { ignored: true };
  const top = safeUrl(origin);
  const topSite = siteOf(top.hostname);
  const site = await pipeline.getSite(origin);
  const sites = new Set([topSite]);
  for (const host of Object.keys(site.hosts || {})) { if (sites.size > MAX_THIRD_PARTY_SITES) break; sites.add(siteOf(host)); }
  const cookies = [];
  for (const s of sites) cookies.push(...(await getAllCookies({ domain: s })).map((c) => ({ c, partition: '' })));
  // Total Cookie Protection: third-party cookies partitioned under this top-level site
  try {
    const part = await browser.cookies.getAll({ partitionKey: { topLevelSite: `${top.protocol}//${topSite}` } });
    for (const c of part) if (c.partitionKey) cookies.push({ c, partition: 'partitioned' });
  } catch { /* older Firefox */ }
  const existing = await kb.byIndex('storage', 'origin', origin);
  const byId = new Map(existing.map((e) => [e.id, e]));
  const seen = new Set();
  const out = [];
  for (const { c, partition } of cookies) {
    const domain = c.domain.replace(/^\./, '');
    const scope = domain + (c.path && c.path !== '/' ? c.path : '');
    const id = entryId(origin, 'cookie', scope + (partition ? `|${partition}` : ''), c.name);
    if (seen.has(id)) continue;
    const e = buildEntry(origin, 'cookie', scope, c.name, c.value, byId.get(id), {
      domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite, hostOnly: c.hostOnly,
      session: c.session, expires: c.expirationDate ? Math.round(c.expirationDate * 1000) : null,
      partition, thirdParty: isThirdParty(domain, top.hostname), storeId: c.storeId,
    });
    seen.add(e.id);
    out.push(e);
    byId.set(e.id, e);
  }
  for (const e of existing) if (e.area === 'cookie' && !seen.has(e.id) && e.present !== false) { const g = { ...e, present: false }; out.push(g); byId.set(g.id, g); }
  await kb.putMany('storage', out);
  await finalize(origin, [...byId.values()]);
  return { cookies: seen.size, message: `Captured ${seen.size} cookies` };
}

function schedule(origin, ms = 2500) {
  clearTimeout(timers.get(origin));
  timers.set(origin, setTimeout(() => captureCookies({ origin }).catch((e) => console.error('[sitelore] cookies', e)), ms));
}

// Re-snapshot when cookies change for a site that is open and being captured.
// Cookie events are very chatty, so changed domains are batched and handled every 2 s.
const changedSites = new Set();
let changeTimer = null;
browser.cookies.onChanged.addListener(({ cookie }) => {
  if (cookie.storeId === 'firefox-private') return;
  changedSites.add(siteOf(cookie.domain.replace(/^\./, '')));
  if (changeTimer) return;
  changeTimer = setTimeout(async () => {
    changeTimer = null;
    const batch = new Set(changedSites);
    changedSites.clear();
    const tabs = await browser.tabs.query({});
    const origins = new Set(tabs.filter((t) => !t.incognito).map((t) => originOf(t.url)).filter(Boolean));
    for (const o of origins) {
      if (!(await isEnabled(o))) continue;
      const s = await pipeline.getSite(o);
      const related = new Set([siteOf(safeUrl(o).hostname), ...Object.keys(s.hosts || {}).map(siteOf)]);
      if ([...batch].some((cs) => related.has(cs))) schedule(o);
    }
  }, 2000);
});

export async function getStorage({ origin }) {
  const [entries, site] = await Promise.all([kb.byIndex('storage', 'origin', origin), kb.get('sites', origin)]);
  return { entries, idb: site?.idb || {}, stats: site?.storageStats || null };
}

/** Manual refresh: cookies now + ask open tabs of the site to resend their web storage. */
export async function refreshStorage({ origin }) {
  const r = await captureCookies({ origin });
  if (r.ignored) return { ...r, message: 'Capture is off for this site. Turn it on to read cookies and storage again.' };
  const tabs = await browser.tabs.query({});
  for (const t of tabs) if (!t.incognito && originOf(t.url) === origin) browser.tabs.sendMessage(t.id, { type: 'rescan' }).catch(() => {});
  return { ...r, message: `Captured ${r.cookies ?? 0} cookies · web storage refresh requested from open tabs` };
}

export async function exportOptions() {
  const s = await getSettings();
  return { includeStorageValues: !!s.exportStorageValues };
}
