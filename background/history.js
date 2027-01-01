// Site history: after a site goes quiet, take a snapshot, diff it against the previous one and
// log what changed. Snapshots are cheap (templates, key paths, names) and only the latest one
// per site is kept; the change log keeps up to HISTORY_CAP revisions per site.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { buildSnapshot, diffSnapshots, baselineChange, revisionOf } from '../lib/history.js';

const IDLE_MS = 45 * 1000;          // wait for the site to go quiet
const MIN_GAP_MS = 10 * 60 * 1000;  // at most one automatic checkpoint per site every 10 min
const MAX_DEFER_MS = 10 * 60 * 1000; // a site that never goes quiet is still checked this often
const HISTORY_CAP = 1000;
const timers = new Map();
const armedAt = new Map();
const lastRun = new Map();
const running = new Set();

/** How long to wait before the next automatic checkpoint. */
export function nextWait({ now, armedAt, lastRun }) {
  return Math.max(0, lastRun + MIN_GAP_MS - now, Math.min(IDLE_MS, armedAt + MAX_DEFER_MS - now));
}

/** Forget a site's timers (after a wipe). */
export function forget(origin) {
  clearTimeout(timers.get(origin));
  for (const m of [timers, armedAt, lastRun]) m.delete(origin);
}

/** Called whenever a site's KB changes; (re)arms that site's checkpoint timer. */
export function noteActivity(origin) {
  if (!origin || running.has(origin)) return;
  clearTimeout(timers.get(origin));
  const now = Date.now();
  if (!armedAt.has(origin)) armedAt.set(origin, now);
  const wait = nextWait({ now, armedAt: armedAt.get(origin), lastRun: lastRun.get(origin) || 0 });
  timers.set(origin, setTimeout(() => checkpoint({ origin }).catch((e) => console.error('[sitelore] history', e)), wait));
}

export async function checkpoint({ origin, manual = false }) {
  if (running.has(origin)) return { message: 'A checkpoint is already running' };
  if (!(await pipeline.hasSite(origin))) return { changes: 0, message: 'Nothing is captured for this site yet' };
  running.add(origin);
  clearTimeout(timers.get(origin));
  armedAt.delete(origin);
  lastRun.set(origin, Date.now());
  try {
    await pipeline.flush();
    const [site, endpoints, storage, findings, prev] = await Promise.all([
      pipeline.getSite(origin), pipeline.allEndpoints(origin),
      kb.byIndex('storage', 'origin', origin), kb.byIndex('findings', 'origin', origin), kb.get('snapshots', origin),
    ]);
    const since = prev?.ts || 0;
    const scriptsNow = (await kb.recentRequests(origin, 4000))
      .filter((r) => r.ts > since && !r.thirdParty && (r.category === 'script' || r.category === 'style'))
      .map((r) => r.url);
    const next = buildSnapshot({ site, endpoints, storage, findings, scriptsNow, prev });
    const changes = prev ? diffSnapshots(prev, next) : baselineChange(next);
    const { scriptsNow: _, ...stored } = next;
    await kb.put('snapshots', stored);
    if (!changes.length) return { changes: 0, message: manual ? 'No changes since the last checkpoint' : '' };
    const rev = revisionOf(origin, prev, next, changes);
    await kb.put('history', rev);
    await kb.pruneRequests(origin, HISTORY_CAP, 'history');
    browser.runtime.sendMessage({ type: 'historyUpdated', origin }).catch(() => {});
    return { changes: changes.length, message: rev.baseline ? 'Baseline recorded' : `${rev.counts.change} ${rev.counts.change === 1 ? 'change' : 'changes'}, ${rev.counts.discovery} ${rev.counts.discovery === 1 ? 'discovery' : 'discoveries'}` };
  } finally {
    running.delete(origin);
  }
}

export async function getHistory({ origin }) {
  const revs = await kb.byIndex('history', 'origin', origin);
  return revs.sort((a, b) => b.ts - a.ts);
}

/** Latest revision with real changes (not the baseline), for the popup and overview. */
export async function latestChange(origin) {
  const revs = await getHistory({ origin });
  const real = revs.find((r) => !r.baseline);
  return { revisions: revs.length, since: revs.length ? revs[revs.length - 1].ts : null, last: real ? { ts: real.ts, counts: real.counts, severity: real.severity, title: real.changes[0]?.title } : null };
}
