// Technology detection: open-source webappanalyzer fingerprints (GPL-3.0, downloaded at runtime,
// never bundled) matched against what SiteLore already sees: document headers, cookies, script
// URLs, XHR hosts, page URLs, plus a read-only page probe (meta tags, JS globals, DOM selectors,
// HTML) sent by the content script on captured sites.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { librariesSeen } from './sketchy.js';
import { getSettings, isEnabled } from './settings.js';
import { compile, detect, probeSpec, SOURCE, techCategory } from '../lib/techdb.js';
import { LIBRARIES } from '../lib/vulns.js';
import { safeUrl, truncate } from '../lib/util.js';
import { redactString } from '../lib/redact.js';

const STALE_MS = 7 * 24 * 3600 * 1000;
let db = null;        // compiled
let spec = null;      // probe spec for content scripts
let meta = null;      // { fetchedAt, count, base }
let loading = null;
let downloading = null;
let retryAt = 0;      // after a failed download, wait before trying again
const signals = new Map();   // origin -> accumulated network signals
const timers = new Map();

async function loadDb() {
  if (db) return db;
  if (loading) return loading;
  loading = (async () => {
    const rec = await kb.get('meta', 'techdb');
    if (rec?.technologies) {
      db = compile(rec);
      spec = probeSpec(db);
      meta = { fetchedAt: rec.fetchedAt, count: db.count, base: rec.base };
      if (Date.now() - rec.fetchedAt > STALE_MS) updateDb().catch(() => {});
    } else if (Date.now() > retryAt) {
      updateDb().catch((e) => console.warn('[sitelore] tech db download failed', e));
    }
    return db;
  })().finally(() => { loading = null; });
  return loading;
}

/** Download the rules from the open-source repository (27 JSON files + categories). */
export async function updateDb() {
  if (downloading) return downloading;
  downloading = (async () => {
    const s = await getSettings();
    const base = (s.techDbUrl || SOURCE.base).replace(/\/+$/, '');
    const get = async (path) => {
      const r = await fetch(`${base}/${path}`, { cache: 'no-cache', credentials: 'omit' });
      if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
      return r.json();
    };
    const categories = await get('categories.json');
    const technologies = {};
    const files = [...SOURCE.files];
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (files.length) Object.assign(technologies, await get(files.shift()));
    }));
    const rec = { key: 'techdb', fetchedAt: Date.now(), base, technologies, categories };
    await kb.put('meta', rec);
    db = compile(rec);
    spec = probeSpec(db);
    meta = { fetchedAt: rec.fetchedAt, count: db.count, base };
    return { count: db.count, message: `${db.count} technology fingerprints loaded from ${SOURCE.name}` };
  })().catch((e) => { retryAt = Date.now() + 10 * 60 * 1000; throw e; }).finally(() => { downloading = null; });
  return downloading;
}

export async function status() {
  const s = await getSettings();
  if (s.techDetect) await loadDb();
  return { enabled: !!s.techDetect, source: SOURCE, ...(meta || {}), downloading: !!downloading };
}

/** Logo file of each technology in the loaded rules, and where the rules came from (null = no rules yet). */
export async function logoSource() {
  if (!(await getSettings()).techDetect || !(await loadDb())) return null;
  return { base: meta.base || SOURCE.base, fileOf: (name) => db.byName.get(name)?.icon };
}

function sig(origin) {
  if (!signals.has(origin)) signals.set(origin, { headers: {}, scriptSrc: new Set(), xhr: new Set(), url: new Set() });
  return signals.get(origin);
}

/** pipeline request hook: collect network-side signals as traffic flows. */
export function onRequest(site, rec, { thirdParty, host }) {
  const s = sig(site.origin);
  if (rec.type === 'main_frame' && rec.docHeaders && !thirdParty) {
    for (const [k, v] of Object.entries(rec.docHeaders)) {
      const list = s.headers[k] || (s.headers[k] = []);
      if (!list.includes(v) && list.length < 4) list.push(v);
    }
    if (s.url.size < 50) s.url.add(rec.url);
    schedule(site.origin, 4000);
  } else if (rec.type === 'script' && s.scriptSrc.size < 400) s.scriptSrc.add(rec.url);
  else if (rec.type === 'xmlhttprequest' && host && s.xhr.size < 200) s.xhr.add(host);
}

function schedule(origin, ms, page) {
  clearTimeout(timers.get(origin));
  timers.set(origin, setTimeout(() => run(origin, page).catch((e) => console.error('[sitelore] tech', e)), ms));
}

async function run(origin, page = null) {
  const s = await getSettings();
  if (!s.techDetect || !(await loadDb()) || !(await pipeline.hasSite(origin))) return { found: 0 };
  const site = await pipeline.getSite(origin);
  const n = sig(origin);
  const cookies = {};
  for (const e of await kb.byIndex('storage', 'origin', origin)) if (e.area === 'cookie' && e.present !== false) cookies[e.key.toLowerCase()] = String(e.value ?? '');
  for (const c of site.cookies || []) if (!(c.toLowerCase() in cookies)) cookies[c.toLowerCase()] = '';
  const found = detect(db, {
    url: [...n.url, ...(page?.url ? [page.url] : [])],
    headers: n.headers, cookies, meta: page?.meta || {},
    scriptSrc: [...new Set([...n.scriptSrc, ...(page?.scriptSrc || [])])], xhr: [...n.xhr],
    js: page?.js || {}, dom: page?.dom || {}, html: page?.html || '', scripts: page?.scripts || '', text: page?.text || '',
  });
  const now = Date.now();
  for (const r of found) {
    // fold a built-in entry with the same name in another case ("nginx" vs "Nginx") into this one
    for (const k of Object.keys(site.tech)) {
      if (k !== r.name && k.toLowerCase() === r.name.toLowerCase()) { site.tech[r.name] = { ...site.tech[k], ...(site.tech[r.name] || {}) }; delete site.tech[k]; }
    }
    const old = site.tech[r.name] || {};
    site.tech[r.name] = {
      ...old, kind: r.cats[0] || old.kind || 'other', cats: r.cats, ...(r.version && (r.reported || !old.reported) ? { version: r.version, reported: r.reported } : { version: old.version || '', reported: !!old.reported }),
      confidence: Math.max(r.confidence, old.confidence || 0), website: r.website, description: truncate(r.description || '', 240), oss: r.oss,
      evidence: redactString(truncate(r.evidence.join(' · '), 240)), source: SOURCE.name, first: old.first || now, last: now,
    };
  }
  site.techSource = { name: SOURCE.name, license: SOURCE.license, repo: SOURCE.repo, fetchedAt: meta?.fetchedAt, count: meta?.count };
  pipeline.markSiteDirty(origin);
  await librariesSeen(origin);
  return { found: found.length };
}

/** Content script asks what to read on the page (null = detection off or rules not loaded yet). */
export async function getSpec({ sender }) {
  const origin = safeUrl(sender?.tab?.url)?.origin;
  const s = await getSettings();
  if (!origin || !s.techDetect || !(await isEnabled(origin))) return null;
  await loadDb();
  if (!db && downloading) await downloading.catch(() => {}); // first run: wait, or this page is never probed
  return spec;
}

/** Page probe results from the content script. */
export async function handlePageTech({ probe, sender }) {
  const origin = safeUrl(sender?.tab?.url)?.origin;
  if (!origin || !(await isEnabled(origin)) || !probe) return { ignored: true };
  const page = {
    url: String(probe.url || '').slice(0, 2000),
    meta: probe.meta || {}, js: probe.js || {}, dom: probe.dom || {},
    html: String(probe.html || '').slice(0, 400000), scripts: String(probe.scripts || '').slice(0, 200000),
    text: String(probe.text || '').slice(0, 60000), scriptSrc: (probe.scriptSrc || []).slice(0, 300),
  };
  await pipeline.getSite(origin);
  await run(origin, page);
  return { ok: true };
}

/** Drop collected signals of a site (after wipe/import). */
export function forget(origin) {
  clearTimeout(timers.get(origin));
  timers.delete(origin);
  signals.delete(origin);
}

export async function detectNow({ origin }) {
  if (!(await getSettings()).techDetect) return { found: 0, message: 'Technology detection is off. Turn it on in Settings.' };
  const r = await run(origin);
  await pipeline.flush();
  return { ...r, message: db ? `${r.found} technologies matched (${SOURCE.name} rules)` : 'Fingerprint rules not downloaded yet. Check your connection or update them in settings.' };
}

// ------------------------------------------------------------------ Quick glance (popup)
// "What is this site built with?" for ANY page, captured or not. Uses the last top-level response
// headers of the tab (kept in memory only), the tab's cookies, and one read-only page probe run when
// the popup opens. Nothing is stored unless the site is being captured.
const tabDocs = new Map();     // tabId -> { url, headers }
const glanceCache = new Map(); // tabId -> { url, ts, result }

export function startTabWatch() {
  browser.webRequest.onHeadersReceived.addListener((d) => {
    if (d.tabId == null || d.tabId < 0 || (d.type && d.type !== 'main_frame')) return;
    const headers = {};
    for (const hd of d.responseHeaders || []) {
      const k = hd.name.toLowerCase();
      if (k === 'set-cookie') continue;
      const list = headers[k] || (headers[k] = []);
      if (list.length < 4) list.push(String(hd.value || '').slice(0, 300));
    }
    tabDocs.set(d.tabId, { url: d.url, headers });
    glanceCache.delete(d.tabId);
  }, { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] }, ['responseHeaders']);
  browser.tabs.onRemoved.addListener((id) => { tabDocs.delete(id); glanceCache.delete(id); });
}

async function tabCookies(tab) {
  const q = { url: tab.url, ...(tab.cookieStoreId ? { storeId: tab.cookieStoreId } : {}) }; // containers and private windows keep their own
  let list;
  try { list = await browser.cookies.getAll(q); } catch { try { list = await browser.cookies.getAll({ ...q, firstPartyDomain: null }); } catch { list = []; } }
  return Object.fromEntries(list.map((c) => [c.name.toLowerCase(), String(c.value ?? '').slice(0, 300)]));
}

const shape = (r) => ({ name: r.name, version: r.version || '', cats: r.cats || [], confidence: r.confidence, website: r.website, description: truncate(r.description || '', 200), evidence: truncate((Array.isArray(r.evidence) ? r.evidence.join(' · ') : r.evidence) || '', 200) });

let quick = null; // { db, spec } limited to the libraries with a vulnerability list, rebuilt when the rules change

/** Libraries on a page that can have known vulnerabilities, with their versions. Reads no text or HTML. */
export async function quickCheck(tabId) {
  if (!(await loadDb()) && downloading) await downloading.catch(() => {}); // first run: wait for the rules
  if (!db) return [];
  if (quick?.from !== db) {
    const techs = db.techs.filter((t) => Object.hasOwn(LIBRARIES, t.name));
    const small = { ...db, techs, byName: new Map(techs.map((t) => [t.name, t])) };
    quick = { from: db, db: small, spec: probeSpec(small) };
  }
  let page;
  try {
    await browser.tabs.executeScript(tabId, { file: '/content/techprobe.js', runAt: 'document_end' });
    [page] = await browser.tabs.executeScript(tabId, { code: `globalThis.__siteloreTechProbe(${JSON.stringify(quick.spec)}, { light: true })`, runAt: 'document_end' });
  } catch { return []; } // privileged pages refuse scripts
  if (!page) return [];
  return detect(quick.db, { js: page.js, dom: page.dom, scriptSrc: page.scriptSrc }).filter((t) => t.version).map(({ name, version }) => ({ name, version }));
}

export async function glance({ tabId }) {
  const s = await getSettings();
  if (!s.techDetect) return { off: true, items: [] };
  await loadDb();
  if (!db) return { pending: !!downloading, items: [], message: downloading ? 'Downloading the open-source fingerprint rules (first run)…' : 'Fingerprint rules are not downloaded yet. Check your connection or update them in Settings.' };
  const tab = await browser.tabs.get(tabId);
  const u = safeUrl(tab.url);
  if (!u || !/^https?:$/.test(u.protocol)) return { items: [] };
  const cached = glanceCache.get(tabId);
  if (cached && cached.url === tab.url && Date.now() - cached.ts < 60000 && tab.status === 'complete') return cached.result;

  const doc = tabDocs.get(tabId);
  const headers = doc && safeUrl(doc.url)?.origin === u.origin ? doc.headers : {};
  let page = null;
  let probeBlocked = false;
  try {
    await browser.tabs.executeScript(tabId, { file: '/content/techprobe.js', runAt: 'document_end' });
    [page] = await browser.tabs.executeScript(tabId, { code: `globalThis.__siteloreTechProbe(${JSON.stringify(spec)}, { yieldEvery: false })`, runAt: 'document_end' });
  } catch { probeBlocked = true; } // privileged pages (addons.mozilla.org, reader view…) refuse scripts
  const found = detect(db, {
    url: [tab.url], headers, cookies: await tabCookies(tab), meta: page?.meta || {},
    scriptSrc: page?.scriptSrc || [], xhr: [], js: page?.js || {}, dom: page?.dom || {},
    html: page?.html || '', scripts: page?.scripts || '', text: page?.text || '',
  });
  let items = found.map(shape);
  if (!tab.incognito && await isEnabled(u.origin)) {
    // captured: keep the result and show the fuller picture (network signals over time)
    if (page) await run(u.origin, page);
    const site = await pipeline.getSite(u.origin);
    const byName = new Map(items.map((t) => [t.name.toLowerCase(), t]));
    for (const [name, t] of Object.entries(site.tech || {})) {
      if (byName.has(name.toLowerCase())) continue;
      items.push(shape({ name, version: t.version, cats: [techCategory(t)], confidence: t.confidence ?? 100, website: t.website, description: t.description, evidence: t.evidence }));
    }
  }
  items = items.sort((a, b) => (b.confidence - a.confidence) || a.name.localeCompare(b.name));
  const result = { items, probeBlocked, headersSeen: !!doc, source: { name: SOURCE.name, license: SOURCE.license, repo: SOURCE.repo } };
  if (tab.status === 'complete') glanceCache.set(tabId, { url: tab.url, ts: Date.now(), result });
  return result;
}
