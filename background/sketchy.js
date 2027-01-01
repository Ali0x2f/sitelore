// Collects sketchy-behaviour signals (network + runtime + DOM + code), turns them into scored findings.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { isEnabled } from './settings.js';
import { blocks } from './protect.js';
import { lookup } from './vulns.js';
import { vulnFindings } from '../lib/vulns.js';
import { networkSignals, buildFindings, scoreFindings } from '../lib/sketchy.js';
import { safeUrl, isThirdParty, truncate } from '../lib/util.js';

const MAX_KEYS = 400;
const timers = new Map();

function bucket(site) {
  site.sketchy = site.sketchy || { net: {}, rt: {}, dom: {}, code: {} };
  for (const k of ['net', 'rt', 'dom', 'code']) site.sketchy[k] = site.sketchy[k] || {};
  return site.sketchy;
}

function schedule(origin) {
  clearTimeout(timers.get(origin));
  timers.set(origin, setTimeout(() => detect({ origin }).catch((e) => console.error('[sitelore] sketchy', e)), 4000));
}

/** Pipeline hook: runs on every finished request with the RAW record (before redaction). */
function onRequest(site, rec, cls) {
  const sigs = networkSignals(rec, { topUrl: rec.origin, thirdParty: cls.thirdParty, host: cls.host });
  if (!sigs.length) return;
  const b = bucket(site);
  let changed = false;
  for (const s of sigs) {
    const cur = b.net[s.key];
    if (cur) { cur.count++; continue; }
    if (Object.keys(b.net).length >= MAX_KEYS) break;
    b.net[s.key] = { ...s, count: 1, first: Date.now() };
    changed = true;
  }
  pipeline.markSiteDirty(site.origin);
  if (changed) schedule(site.origin);
}
pipeline.requestHooks.push(onRequest);

/** Messages from content/watch.js (cumulative counters per frame). */
export async function handleWatch({ events = [], dom = [], frameUrl, sender }) {
  const top = safeUrl(sender?.tab?.url);
  const origin = top?.origin;
  if (!origin || !(await isEnabled(origin))) return { ignored: true };
  const site = await pipeline.getSite(origin);
  const b = bucket(site);
  for (const e of events.slice(0, 300)) {
    const script = String(e.script || frameUrl || '').slice(0, 300);
    const host = safeUrl(script)?.hostname || top.hostname;
    const key = `${e.api}|${script}`;
    const cur = b.rt[key];
    if (!cur && Object.keys(b.rt).length >= MAX_KEYS) continue;
    b.rt[key] = {
      api: String(e.api), script, thirdParty: isThirdParty(host, top.hostname),
      count: Math.max(cur?.count || 0, Number(e.count) || 1),
      detail: truncate(String(e.detail || cur?.detail || ''), 200),
      inactive: !!(e.inactive || cur?.inactive), frame: frameUrl !== sender?.tab?.url ? truncate(frameUrl, 200) : undefined,
    };
  }
  for (const d of dom.slice(0, 50)) {
    if (d.kind === 'hidden-iframe' && blocks(origin, `https://${d.key}/`)) continue; // its content never loaded
    const key = `${d.kind}|${d.key}`;
    if (!b.dom[key]) b.dom[key] = { kind: d.kind, key: truncate(String(d.key), 200), detail: truncate(String(d.detail || ''), 200), page: truncate(String(d.page || ''), 300) };
  }
  pipeline.markSiteDirty(origin);
  schedule(origin);
  return { ok: true };
}

/** Called by the JS scanner with obfuscation reports. */
export async function recordCode(origin, file, report) {
  const site = await pipeline.getSite(origin);
  const b = bucket(site);
  if (report.obfuscated) b.code[file] = { reasons: report.reasons, antiDebug: report.antiDebug };
  else delete b.code[file];
  pipeline.markSiteDirty(origin);
}

/** Cancel a pending check (after wipe/import). */
export function forget(origin) { clearTimeout(timers.get(origin)); timers.delete(origin); }

async function libraries(origin, site) {
  const items = Object.entries(site.tech || {}).map(([name, t]) => ({ name, version: t.version }));
  return vulnFindings(origin, site.tech, await lookup({ items }));
}

/** After technologies were detected: check again only if the vulnerable libraries changed. */
export async function librariesSeen(origin) {
  const key = (list) => list.map((f) => f.title).sort().join('|');
  const now = await libraries(origin, await pipeline.getSite(origin));
  const before = (await kb.byIndex('findings', 'origin', origin)).filter((f) => f.type === 'sketchy:vulnerable-library');
  if (key(now) !== key(before)) schedule(origin);
}

export async function detect({ origin }) {
  if (!(await pipeline.hasSite(origin))) return { score: 0, level: 'clean', breakdown: {}, count: 0, message: 'Nothing is captured for this site yet' };
  const site = await pipeline.getSite(origin);
  const findings = [...buildFindings(origin, bucket(site), site), ...await libraries(origin, site)];
  const old = await kb.byIndex('findings', 'origin', origin);
  for (const f of old.filter((x) => x.source === 'sketchy')) await kb.del('findings', f.id);
  await kb.putMany('findings', findings);
  site.sketchyScore = { ...scoreFindings(findings), count: findings.length, ts: Date.now() };
  pipeline.markSiteDirty(origin);
  await pipeline.flush();
  const { score, level } = site.sketchyScore;
  return { ...site.sketchyScore, message: `Sketchy-behaviour check: ${score}/100 (${level}) · ${findings.length} ${findings.length === 1 ? 'signal' : 'signals'}` };
}

export async function getSketchy({ origin }) {
  const site = await kb.get('sites', origin) || {};
  const findings = (await kb.byIndex('findings', 'origin', origin)).filter((f) => f.source === 'sketchy');
  return { score: site.sketchyScore || null, findings, signals: { net: Object.keys(site.sketchy?.net || {}).length, rt: Object.keys(site.sketchy?.rt || {}).length } };
}
