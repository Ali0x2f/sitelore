// Site history: after a site goes quiet, take a snapshot, diff it against the previous one and
// log what changed. Snapshots are cheap (templates, key paths, names) and only the latest one
// per site is kept; the change log keeps up to HISTORY_CAP revisions per site.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { buildSnapshot, diffSnapshots, baselineChange, revisionOf } from '../lib/history.js';

const IDLE_MS = 45 * 1000;          // wait for the site to go quiet
const MIN_GAP_MS = 10 * 60 * 1000;  // at most one automatic checkpoint per site every 10 min
const HISTORY_CAP = 1000;
const timers = new Map();
const lastRun = new Map();
const running = new Set();

/** Called whenever a site's KB changes; (re)arms that site's checkpoint timer. */
export function noteActivity(origin) {
  if (!origin || running.has(origin)) return;
  clearTimeout(timers.get(origin));
  const wait = Math.max(IDLE_MS, (lastRun.get(origin) || 0) + MIN_GAP_MS - Date.now());
  timers.set(origin, setTimeout(() => checkpoint({ origin }).catch((e) => console.error('[sitelore] history', e)), wait));
}

export async function checkpoint({ origin, manual = false }) {
  if (running.has(origin)) return { message: 'A checkpoint is already running' };
  running.add(origin);
  clearTimeout(timers.get(origin));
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
    return { changes: changes.length, message: rev.baseline ? 'Baseline recorded' : `${rev.counts.change} changes, ${rev.counts.discovery} discoveries` };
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
