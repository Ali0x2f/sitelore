// Technology detection: open-source webappanalyzer fingerprints (GPL-3.0, downloaded at runtime,
// never bundled) matched against what SiteLore already sees: document headers, cookies, script
// URLs, XHR hosts, page URLs, plus a read-only page probe (meta tags, JS globals, DOM selectors,
// HTML) sent by the content script on captured sites.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { getSettings, isEnabled } from './settings.js';
import { compile, detect, probeSpec, SOURCE } from '../lib/techdb.js';
import { safeUrl, truncate } from '../lib/util.js';

const STALE_MS = 7 * 24 * 3600 * 1000;
let db = null;        // compiled
let spec = null;      // probe spec for content scripts
let meta = null;      // { fetchedAt, count, base }
let loading = null;
let downloading = null;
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
    } else {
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
  })().finally(() => { downloading = null; });
  return downloading;
}

export async function status() {
  const s = await getSettings();
  if (s.techDetect) await loadDb();
  return { enabled: !!s.techDetect, source: SOURCE, ...(meta || {}), downloading: !!downloading };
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
  if (!s.techDetect || !(await loadDb())) return { found: 0 };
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
      ...old, kind: r.cats[0] || old.kind || 'other', cats: r.cats, version: r.version || old.version || '',
      confidence: Math.max(r.confidence, old.confidence || 0), website: r.website, description: truncate(r.description || '', 240), oss: r.oss,
      evidence: truncate(r.evidence.join(' · '), 240), source: SOURCE.name, first: old.first || now, last: now,
    };
  }
  site.techSource = { name: SOURCE.name, license: SOURCE.license, repo: SOURCE.repo, fetchedAt: meta?.fetchedAt, count: meta?.count };
  pipeline.markSiteDirty(origin);
  return { found: found.length };
}

/** Content script asks what to read on the page (null = detection off or rules not loaded yet). */
export async function getSpec({ sender }) {
  const origin = safeUrl(sender?.tab?.url)?.origin;
  const s = await getSettings();
  if (!origin || !s.techDetect || !(await isEnabled(origin))) return null;
  await loadDb();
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
  await run(origin, page);
  return { ok: true };
}

export async function detectNow({ origin }) {
  const r = await run(origin);
  await pipeline.flush();
  return { ...r, message: db ? `${r.found} technologies matched (${SOURCE.name} rules)` : 'Fingerprint rules not downloaded yet. Check your connection or update them in settings.' };
}
