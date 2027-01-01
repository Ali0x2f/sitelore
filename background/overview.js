// All recorded sites together, for the dashboard's start page.
import * as kb from './kb.js';
import { getSettings } from './settings.js';
import { followers, rowOf, indexSite, matchSite, parseQuery } from '../lib/overview.js';

/** Run read requests in one transaction: far quicker than one each. `ask` gets a function from store name to store. */
async function read(stores, ask) {
  const db = await kb.openDB();
  const tx = db.transaction(stores);
  return Promise.all(ask((name) => tx.objectStore(name)).map((req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); })));
}
const usable = (sites) => sites.filter((s) => typeof s?.origin === 'string' && s.origin);

// ---------------------------------------------------------------- the table
/** Names of the libraries with known problems. Only sites whose check found some are read, once per check. */
const libraries = new Map(); // origin -> { ts, names }
async function vulnerable(site) {
  const score = site.sketchyScore;
  if (!score) return null;
  if (!score.breakdown?.libraries) return [];
  const known = libraries.get(site.origin);
  if (known && known.ts === score.ts) return known.names;
  const names = (await kb.byIndex('findings', 'origin', site.origin)).filter((f) => f.type === 'sketchy:vulnerable-library').map((f) => (f.vuln ? `${f.vuln.name} ${f.vuln.version || ''}`.trim() : f.title || 'A library'));
  libraries.set(site.origin, { ts: score.ts, names });
  return names;
}

const STORES = ['requests', 'endpoints', 'samples', 'pages', 'findings', 'storage', 'history', 'wsframes'];
const SAMPLE = 5; // rows weighed per store; the rest is assumed to be alike
const sizes = new Map(); // origin -> { key, bytes }
const weigh = (rows) => rows.reduce((n, r) => n + JSON.stringify(r).length, 0);
/** About how much a site takes on this device: rows counted by index times the weight of a few of them. */
async function sizeOf(site) {
  const key = `${site.lastSeen}|${site.requestCount}|${site.lastCheck}|${site.sketchyScore?.ts}`;
  const known = sizes.get(site.origin);
  if (known?.key === key) return known.bytes;
  const got = await read(STORES, (store) => STORES.flatMap((s) => [store(s).index('origin').count(site.origin), store(s).index('origin').getAll(site.origin, SAMPLE)]));
  let bytes = weigh([site]);
  for (let i = 0; i < got.length; i += 2) if (got[i + 1].length) bytes += (got[i] * weigh(got[i + 1])) / got[i + 1].length;
  sizes.set(site.origin, { key, bytes: Math.round(bytes) });
  return Math.round(bytes);
}

async function getOverview() {
  const [all, settings] = await Promise.all([kb.all('sites'), getSettings()]);
  const sites = usable(all);
  const enabled = new Set(settings.enabledSites);
  const known = new Set(sites.map((s) => s.origin));
  for (const cache of [libraries, sizes]) for (const origin of cache.keys()) if (!known.has(origin)) cache.delete(origin); // deleted sites leave nothing behind
  const rows = await Promise.all(sites.map(async (site) => rowOf(site, {
    recording: settings.captureAll || enabled.has(site.origin), vulnerable: await vulnerable(site), bytes: await sizeOf(site),
  })));
  return { rows, followers: followers(sites), captureAll: !!settings.captureAll, blockAll: !!settings.blockAll };
}

// ---------------------------------------------------------------- search
// Reading every address of every site takes a moment, so the searchable text of a site is kept
// while someone is typing, and dropped soon after.
const KEEP_MS = 2 * 60 * 1000;
const ANSWER_MS = 300; // answer at least this often, with what was found so far
const indexed = new Map(); // origin -> { key, index: Promise }
const newest = new Map();  // tab -> number of its latest search
let forgetTimer = null;
let searches = 0;

function indexOf(site, key) {
  const known = indexed.get(site.origin);
  if (known?.key === key) return known.index;
  const index = read(['endpoints', 'findings'], (store) => ['endpoints', 'findings'].map((s) => store(s).index('origin').getAll(site.origin)))
    .then(([endpoints, findings]) => indexSite(site, endpoints, findings));
  indexed.set(site.origin, { key, index });
  index.catch(() => indexed.delete(site.origin));
  return index;
}

/**
 * Find a domain, part of an address, technology, company, finding or field name in every recorded site.
 * Sites are read one after the other, the last visited first. After a moment the answer is what was
 * found so far (`searched` below `of`): asking again goes on from there. A newer search from the same
 * tab stops an older one ({ cancelled }).
 * @param limit  matches shown per site and kind; `counts` has how many there are
 */
async function searchAll({ q, limit = 5, sender, budget = ANSWER_MS }) {
  const query = parseQuery(q);
  if (!query) return { q, sites: [], total: 0, searched: 0, of: 0 };
  const tab = sender?.tab?.id ?? 'page';
  const id = ++searches;
  newest.set(tab, id);
  clearTimeout(forgetTimer);
  const until = Date.now() + budget;
  const max = Math.min(50, Math.max(1, Number(limit) || 5));
  try {
    const sites = usable(await kb.all('sites')).sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
    const known = new Set(sites.map((s) => s.origin));
    for (const origin of indexed.keys()) if (!known.has(origin)) indexed.delete(origin);
    const counts = await read(['endpoints', 'findings'], (store) => sites.flatMap((s) => [store('endpoints').index('origin').count(s.origin), store('findings').index('origin').count(s.origin)]));
    const found = [];
    let searched = 0;
    let loaded = 0; // at least one per call, or asking again would never get to the end
    for (const [i, site] of sites.entries()) {
      if (newest.get(tab) !== id) return { q, cancelled: true };
      const key = [site.lastSeen, site.requestCount, site.lastCheck, site.sketchyScore?.ts, counts[2 * i], counts[2 * i + 1]].join('|');
      const fresh = indexed.get(site.origin)?.key !== key;
      if (fresh && loaded && Date.now() > until) break;
      if (fresh) loaded++;
      const match = matchSite(await indexOf(site, key), query, max);
      if (match) found.push(match);
      searched++;
    }
    if (newest.get(tab) !== id) return { q, cancelled: true };
    newest.delete(tab);
    found.sort((a, b) => b.named - a.named || b.total - a.total);
    return { q, sites: found, total: found.reduce((n, s) => n + s.total, 0), searched, of: sites.length };
  } finally {
    clearTimeout(forgetTimer);
    forgetTimer = setTimeout(() => indexed.clear(), KEEP_MS);
  }
}

/** Message handlers, merged into the background's. */
export const handlers = { getOverview, searchAll };
