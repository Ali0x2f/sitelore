// Known-vulnerability lookups. The whole Retire.js database is downloaded and matched here, so no
// server learns which technologies or versions a site uses.
import * as kb from './kb.js';
import { getSettings } from './settings.js';
import { VULN_SOURCE, compactVulns, findVulns } from '../lib/vulns.js';

const STALE_MS = 24 * 3600 * 1000;
const RETRY_MS = 10 * 60 * 1000;
let loaded = null;      // promise of { key, fetchedAt, libs } or null
let downloading = null;
let retryAt = 0;

function download() {
  downloading ||= (async () => {
    const r = await fetch(VULN_SOURCE.url, { cache: 'no-cache', credentials: 'omit' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const libs = compactVulns(await r.json());
    if (!Object.values(libs).some((l) => l.length)) throw new Error('unexpected format');
    const rec = { key: 'vulndb', fetchedAt: Date.now(), libs };
    await kb.put('meta', rec);
    loaded = Promise.resolve(rec);
  })().catch((e) => { retryAt = Date.now() + RETRY_MS; console.warn('[sitelore] vulnerability list', e); })
    .finally(() => { downloading = null; });
  return downloading;
}

/** { "name version": { severity, fixed, list } } for the given [{ name, version }] that have known vulnerabilities. */
export async function lookup({ items = [] }) {
  const versioned = items.filter((t) => t?.version);
  if (!versioned.length || !(await getSettings()).techDetect) return {};
  loaded ||= kb.get('meta', 'vulndb');
  let rec = await loaded;
  if ((!rec || Date.now() - rec.fetchedAt > STALE_MS) && Date.now() > retryAt) {
    const job = download();
    if (!rec) { await job; rec = await loaded; } // an older list is used while the new one arrives
  }
  if (!rec) return {};
  return Object.fromEntries(versioned.map((t) => [`${t.name} ${t.version}`, findVulns(rec.libs, t.name, t.version)]).filter(([, v]) => v));
}
