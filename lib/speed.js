// Speed: what a page load consisted of and what would make it faster, from the recorded requests.
// Pure functions. Rows from older versions have no `start`, `load`, `wait`, `encoding` or cache fields:
// their times are worked out from the end of the request, and advice that needs a missing field is not given.
import { COMPANIES } from './companies.js';
import { classify } from './classify.js';
import { redactString, redactUrl } from './redact.js';
import { formatBytes, safeUrl, siteOf, truncate } from './util.js';

// Where loading ends. A page keeps asking for things while it is used, and none of that is loading. So a load
// ends as soon as nothing that belongs to it is under way and nothing new has started for IDLE. What does not
// hold a load open: live connections and streams, calls that wait for news (longer than LONG_CALL), signals
// sent to a server without needing the answer, and a call that repeats for the third time (polling).
const IDLE = 1000;
const LONG_CALL = 15000;
const LONGEST_LOAD = 60000;  // a page that never goes quiet: its first minute
const SETTLED = 3000;        // rows are written with a delay, so a load this fresh may still grow

const SLOW_ANSWER = 800;     // ms until an answer starts
const BIG_IMAGE = 300 * 1024; const GOOD_IMAGE = 200 * 1024;
const BIG_SCRIPT = 250 * 1024;
const TEXT_SHRINKS = 2 / 3;  // what gzip or Brotli usually take off HTML, CSS, JavaScript and JSON

const KINDS = {
  document: 'Page', script: 'Script', style: 'Style sheet', image: 'Image', font: 'Font', media: 'Video or sound', api: 'Data', graphql: 'Data',
  auth: 'Login', feed: 'Feed', websocket: 'Live connection', tracker: 'Tracker', beacon: 'Signal',
};
const CALLS = new Set(['api', 'graphql', 'auth', 'other', 'feed']);
const FILES = new Set(['script', 'style', 'image', 'font', 'media']);

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const sum = (list, f) => list.reduce((n, x) => n + (f(x) || 0), 0);
const bare = (u) => String(u || '').split('#')[0];
export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** "2.4 MB", without decimals nobody needs. */
export const sizeText = (n) => (n >= 10240 && n < 1048576 ? `${Math.round(n / 1024)} KB` : formatBytes(n));
export const timeText = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
export const secondsText = (ms) => { const s = (ms / 1000).toFixed(1).replace(/\.0$/, ''); return `${s} ${s === '1' ? 'second' : 'seconds'}`; };
const every = (ms) => { const s = Math.round(ms / 1000); return s > 1 ? `every ${s} seconds` : s === 1 ? 'every second' : 'more than once a second'; };

function group(list, key) {
  const out = new Map();
  for (const x of list) { const k = key(x); if (out.has(k)) out.get(k).push(x); else out.set(k, [x]); }
  return out;
}
/** The value that `p` of the list does not exceed (nearest rank). */
export function percentile(list, p) {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? s[Math.max(0, Math.ceil(p * s.length) - 1)] : null;
}
export function median(list) {
  const s = [...list].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null;
}

/** The name people know a server by. `delivery`: it hands out other companies' files, so its name says little. */
export function companyOf(host) {
  const site = siteOf(String(host || ''));
  const known = [site, site.split('.').slice(-2).join('.')].find((d) => Object.hasOwn(COMPANIES, d));
  if (!known) return { name: site || 'unknown', known: false, delivery: false };
  return { name: COMPANIES[known][0], known: true, delivery: /deliver|hosting/.test(COMPANIES[known][1]) };
}

/** One stored row in the shape used here, or null when it cannot be used. */
function read(r, measured) {
  if (!r || typeof r !== 'object' || typeof r.url !== 'string') return null;
  const error = r.error ? String(r.error) : '';
  const status = num(r.status);
  const took = num(r.duration);
  const ts = num(r.ts);
  const start = num(r.start) ?? (ts == null ? null : ts - (took ?? 0)); // `ts` is when the request was recorded: its end
  const category = typeof r.category === 'string' ? r.category : 'other';
  const redirects = Array.isArray(r.redirects) ? r.redirects : [];
  const hop = r.hop ?? (redirects.length > 0 && (status ? status >= 300 && status < 400 && status !== 304 : !error));
  const cached = !!r.fromCache || status === 304; // 304: the server confirmed the copy the browser had
  const type = String(r.contentType || '').toLowerCase();
  const stream = category === 'websocket' || /event-stream|x-mixed-replace/.test(type);
  return {
    url: r.url, host: String(r.host || safeUrl(r.url)?.hostname || ''), method: String(r.method || 'GET'), page: bare(r.pageUrl), endpointId: r.endpointId,
    category, kind: (category === 'document' && r.type !== 'main_frame' ? 'Embedded page' : Object.hasOwn(KINDS, category) ? KINDS[category] : 'Other') + (hop ? ', redirect' : ''),
    main: r.type === 'main_frame', thirdParty: !!r.thirdParty, load: num(r.load), forced: !!r.forced, exact: num(r.start) != null,
    start, took, end: start == null ? null : start + (took ?? 0), wait: num(r.wait),
    // before 0.6.0 every size was stored as 0
    bytes: cached || hop ? 0 : (num(r.start) == null ? num(r.size) || null : num(r.size)) ?? (masked(r.url) ? null : num(measured.get(r.url))), cached, hop, redirects, status, error, type,
    // stopped before it was sent: by SiteLore, another extension or Firefox's own protection
    blocked: !!r.blocked || /NS_ERROR_ABORT|_URI$/.test(error) && !/MALFORMED/.test(error),
    cancelled: /ABORTED/.test(error),       // the page changed its mind, or the visitor left
    open: stream || took == null || (CALLS.has(category) && took > LONG_CALL),
    stream, encoding: typeof r.encoding === 'string' ? r.encoding.toLowerCase() : null,
    cacheControl: typeof r.cacheControl === 'string' ? r.cacheControl.toLowerCase() : null, expiresIn: num(r.expiresIn), validator: r.validator,
  };
}
/** @param pages  page records: they know the size of files whose answer did not say it */
export function readRows(rows, pages = []) {
  const measured = new Map((Array.isArray(pages) ? pages : []).flatMap((p) => (Array.isArray(p?.sizes) ? p.sizes : [])));
  return (Array.isArray(rows) ? rows : []).map((r) => read(r, measured)).filter(Boolean);
}

/** Parameters that only hold a time or a random number, so two calls differ in nothing else. */
const sameCall = (r) => `${r.method} ${r.endpointId || ''} ${r.url.replace(/([?&])[\w.-]*=\d{10,}(?=&|$)/g, '$1')}`;

// ---------------------------------------------------------------- page loads
/** Which rows belong to which page load: by the name the recorder gave the load, or for older rows by
 *  the address of the page (or of a frame in it). */
function rowsByLoad(rows) {
  const out = new Map(); // key -> { doc, rows }
  const of = (key) => { if (!out.has(key)) out.set(key, { doc: null, rows: [] }); return out.get(key); };
  const old = [];
  for (const r of rows) {
    if (r.start == null) continue;
    if (r.load == null) { old.push(r); continue; }
    const l = of(r.load);
    l.rows.push(r);
    if (r.main && !r.hop) l.doc = r;
  }
  old.sort((a, b) => a.start - b.start);
  const byPage = new Map(); // page or frame address -> loads that showed it, oldest first
  const seenOn = (url, load) => { const k = bare(url); if (byPage.has(k)) byPage.get(k).push(load); else byPage.set(k, [load]); };
  let hops = [];
  old.forEach((r, i) => {
    if (r.main) {
      if (r.hop) { hops.push(r); return; }
      const l = of(`old:${i}`);
      l.doc = r;
      l.rows.push(...(r.redirects.length ? hops.filter((h) => r.start - h.start < 30000) : []), r);
      l.began = r.start;
      hops = [];
      seenOn(r.url, l);
      return;
    }
    const l = byPage.get(r.page)?.findLast((x) => x.began <= r.start + 50); // times of old rows are not exact
    if (!l) return;
    l.rows.push(r);
    if (r.category === 'document') seenOn(r.url, l);
  });
  return [...out].filter(([, l]) => l.doc).map(([key, l]) => ({ key: String(key), ...l }));
}

/** Split a load's rows into loading and what the page did later. */
function splitPhases(doc, rows) {
  const sorted = [...rows].sort((a, b) => a.start - b.start);
  // the name of a load is its start, also when the first address was not recorded (http before https)
  const named = doc.load != null && doc.start - doc.load < LONGEST_LOAD ? doc.load : Infinity;
  const start = Math.min(doc.start, named, ...sorted.filter((r) => r.main).map((r) => r.start));
  let end = doc.end;
  const times = new Map();
  let n = 0;
  for (const r of sorted) {
    if (r.start > end + IDLE || r.start - start > LONGEST_LOAD) break;
    n++;
    const call = sameCall(r);
    times.set(call, (times.get(call) || 0) + 1);
    const polling = CALLS.has(r.category) && times.get(call) > 2;
    if (!r.open && !r.blocked && !r.cancelled && !polling && r.category !== 'beacon') end = Math.max(end, r.end);
  }
  return { start, end, during: sorted.slice(0, n), later: sorted.slice(n) };
}

const PAGE_TYPE = /html|xml|text|json|pdf|image/;
/**
 * Every page load in the recorded requests, newest first.
 * @param rows  result of readRows()
 * @param {{pages?: object[], now?: number, limit?: number}} o  limit: how many rows were asked for, so a load
 *   whose first requests were cut off is left out
 */
export function pageLoads(rows, { pages = [], now = Date.now(), limit = Infinity } = {}) {
  const titles = new Map((Array.isArray(pages) ? pages : []).filter((p) => p?.url).map((p) => [bare(p.url), String(p.title || '').trim()]));
  const oldest = rows.length >= limit ? Math.min(...rows.map((r) => r.start ?? Infinity)) : -Infinity;
  const loads = rowsByLoad(rows)
    .filter(({ doc }) => !doc.error && !doc.blocked && doc.status !== 204 && doc.status !== 205 && (!doc.type || PAGE_TYPE.test(doc.type)))
    .map(({ key, doc, rows: all }) => {
      const { start, end, during, later } = splitPhases(doc, all);
      const list = during.filter((r) => !r.blocked);
      const url = redactUrl(bare(doc.url));
      return {
        id: key, url, path: truncate(safeUrl(url)?.pathname || url, 60), title: truncate(redactString(titles.get(bare(doc.url)) || ''), 60),
        origin: safeUrl(url)?.origin || '', doc, start, end, took: end - start, rows: list, later: later.filter((r) => !r.blocked),
        blocked: during.length - list.length, bytes: sum(list, (r) => r.bytes), unknown: list.filter((r) => r.bytes == null && !r.open && !r.error).length,
        cached: list.filter((r) => r.cached).length, approximate: !doc.exact, settled: now - end > IDLE + SETTLED,
      };
    })
    .filter((l) => l.start > oldest)
    .sort((a, b) => b.start - a.start);
  // left before it was done: the next page began while requests of this one were cancelled
  for (const l of loads) l.interrupted = l.rows.some((r) => r.cancelled && r.end >= l.end - 50 && loads.some((x) => x !== l && Math.abs(x.start - r.end) < 1500));
  for (const l of loads) l.complete = l.settled && !l.interrupted;
  return loads;
}
/** The load to show first: the newest complete one, or else the newest. */
export const defaultLoad = (loads) => loads.find((l) => l.complete) || loads[0] || null;

/** The answer in one sentence. */
export function headline(l) {
  const what = `${l.bytes ? `${sizeText(l.bytes)} in ` : ''}${plural(l.rows.length, 'request')}`;
  return `This page loads ${what} and takes ${l.took < 50 ? 'less than 0.1 seconds' : secondsText(l.took)}`;
}

// ---------------------------------------------------------------- what would help
/** Bytes and time in one number, for the order only: 250 bytes take about 1 ms on a slow phone connection. */
const weight = (bytes, ms = 0) => bytes / 250 + ms;
const less = (bytes) => `about ${sizeText(bytes)} less`;
const answered = (r) => !r.cached && !r.hop && !r.error && r.status >= 200 && r.status < 300;
const isTracker = (r) => r.thirdParty && (r.category === 'tracker' || (r.category === 'beacon' && classify({ url: r.url, type: 'xmlhttprequest', method: r.method }).category === 'tracker'));
const byBytes = (a, b) => b.bytes - a.bytes;
/** Addresses are stored with their secrets masked, so two different ones can look the same. */
const masked = (url) => /REDACTED|<secret>|%3Csecret%3E/.test(url);
const one = (n, single, several) => (n === 1 ? single : several);

const RULES = {
  images({ rows }) {
    const big = rows.filter((r) => answered(r) && r.category === 'image' && r.bytes >= BIG_IMAGE).sort(byBytes);
    if (!big.length) return null;
    const saved = sum(big, (r) => r.bytes - GOOD_IMAGE);
    return { title: `${plural(big.length, 'image')} ${one(big.length, 'is', 'are')} very large`, saving: less(saved), score: weight(saved),
      why: `A photo that fills a screen usually fits in 200 KB. If ${one(big.length, 'this one was that size', 'each of these was that size')}, the page would load ${sizeText(saved)} less.`,
      todo: 'Save images in the size they are shown (srcset and sizes), as WebP or AVIF, and load the ones further down the page later (loading="lazy").',
      head: ['Size', 'Took'], items: big.map((r) => [r, sizeText(r.bytes), took(r)]) };
  },
  scripts({ rows }) {
    // a script sent without compression is measured by what would be left of it: that part is advice of its own
    const net = (r) => (r.encoding === 'none' ? r.bytes * (1 - TEXT_SHRINKS) : r.bytes);
    const big = rows.filter((r) => answered(r) && r.category === 'script' && net(r) >= BIG_SCRIPT).sort(byBytes);
    if (!big.length) return null;
    return { title: `${plural(big.length, 'script')} ${one(big.length, 'is', 'are')} very large`, saving: '', score: weight(sum(big, net) / 2),
      why: `The browser has to download, read and run ${one(big.length, 'it', 'them')} before the page fully works. On a phone that takes much longer than on a computer.`,
      todo: 'Split the code per page (dynamic import), load what is not needed at once later, and look for libraries that are included in full for one function.',
      head: ['Size', 'Took'], items: big.map((r) => [r, sizeText(r.bytes), took(r)]) };
  },
  compression({ rows }) {
    const plain = rows.filter((r) => answered(r) && r.status !== 206 && r.encoding === 'none' && r.bytes >= 10240 && !r.stream && /html|css|javascript|ecmascript|json|xml|text\/plain/.test(r.type)).sort(byBytes);
    const saved = sum(plain, (r) => r.bytes * TEXT_SHRINKS);
    if (saved < 20480) return null;
    return { title: `${plural(plain.length, 'text file')} ${one(plain.length, 'is', 'are')} sent without compression`, saving: less(saved), score: weight(saved),
      why: `Servers can shrink text before they send it, usually by about two thirds. ${one(plain.length, 'This file was', 'These files were')} sent in full. The saving is an estimate.`,
      todo: 'Switch on Brotli or gzip on the server or the CDN for HTML, CSS, JavaScript, JSON and SVG (the answers had no content-encoding header).',
      head: ['Size', 'Compressed size'], items: plain.map((r) => [r, sizeText(r.bytes), sizeText(r.bytes * (1 - TEXT_SHRINKS))]) };
  },
  keeping({ rows }) {
    const files = rows.filter((r) => answered(r) && FILES.has(r.category) && !companyOf(r.host).known && r.status === 200).map((r) => [r, keeping(r)]).filter(([, k]) => k);
    const again = files.filter(([, k]) => k.again);
    const bytes = sum(again, ([r]) => r.bytes);
    if (files.length < 3 && bytes < 51200) return null;
    const show = bytes >= 51200 ? again : files;
    show.sort((a, b) => byBytes(a[0], b[0]));
    return { title: `${plural(show.length, 'file')} ${one(show.length, 'is', 'are')} ${show === again ? 'downloaded' : 'checked'} again on every visit`,
      saving: show === again ? `${sizeText(bytes)} less on the next visit` : `${plural(files.length, 'request')} fewer on the next visit`,
      score: show === again ? weight(bytes) / 2 : files.length * 20,
      why: show === again ? 'The site does not let the browser keep a copy, so people who come back wait for the same files again.'
        : 'The browser may keep a copy, but has to ask the server each time whether it is still good. That costs a round trip per file.',
      todo: 'Put a version or hash in the file name and send cache-control: public, max-age=31536000, immutable.',
      head: ['Size', 'What the server said'], items: show.map(([r, k]) => [r, sizeText(r.bytes || 0), k.said]) };
  },
  repeats({ load, rows, polled }) {
    // "Record and reload" skips the browser's copies, and Firefox then fetches a file for every use of it
    const files = load?.doc?.forced ? new Set() : FILES;
    const candidates = rows.filter((r) => answered(r) && r.method === 'GET' && r.status !== 206 && !r.stream && !masked(r.url) && !polled.has(sameCall(r)) && (files.has(r.category) || CALLS.has(r.category)) && r.category !== 'media');
    const same = [...group(candidates, (r) => r.url).values()].filter((l) => l.length > 1);
    const extra = sum(same, (l) => l.length - 1);
    const saved = sum(same, (l) => sum(l.slice(1), (r) => r.bytes));
    // one tiny call made twice is not worth anyone's time
    if (!same.length || (saved < 10240 && extra < 3)) return null;
    same.sort((a, b) => b.length - a.length);
    return { title: `${plural(same.length, 'address', 'addresses')} ${one(same.length, 'was', 'were')} loaded more than once`,
      saving: saved >= 1024 ? `${sizeText(saved)} and ${plural(extra, 'request')} less` : `${plural(extra, 'request')} fewer`, score: weight(saved, extra * 40),
      why: 'The page asked for exactly the same thing again while it was loading, and the browser had to fetch it again.',
      todo: 'Share one answer between the parts of the page that need it. For files, check that a preload matches how the file is used (crossorigin, for fonts) and that the answer may be cached.',
      head: ['Times', 'Size of each'], items: same.map((l) => [l[0], String(l.length), sizeText(l[0].bytes || 0)]) };
  },
  redirects({ load, rows }) {
    const hops = rows.filter((r) => r.hop && r.main);
    const before = load.doc.start - load.start;
    const files = rows.filter((r) => r.hop && (r.category === 'script' || r.category === 'style') && r.took >= 50);
    if (before < 50 && !files.length) return null;
    const page = before >= 50;
    return { title: page ? 'The browser is sent on before the page comes' : `${plural(files.length, 'file')} ${one(files.length, 'has', 'have')} moved to another address`,
      saving: page ? `${timeText(before)} sooner` : '', score: page ? before : 50 * files.length,
      why: [page ? `The address you opened answered with "go to another address", and nothing can load until that is done. That took ${timeText(before)}.` : '',
        files.length ? 'Scripts and style sheets that have moved arrive later, and the page can wait for them.' : ''].filter(Boolean).join(' '),
      todo: 'Link straight to the final address (https, with or without www, trailing slash), so no redirect is needed.',
      head: ['Result', 'Took'], items: [...(!page || hops.length ? [] : [[load.doc, 'came after it', timeText(before)]]), ...[...(page ? hops : []), ...files].map((r) => [r, r.status ? String(r.status) : 'redirect', took(r)])] };
  },
  page({ load, all }) {
    const { doc } = load;
    if (doc.cached || doc.wait == null || doc.wait < SLOW_ANSWER + 100) return null; // a few ms are not worth a line
    const waits = all.filter((r) => r.main && !r.hop && !r.cached && !r.error && r.wait != null && samePath(r.url, doc.url)).map((r) => r.wait);
    return { title: 'The server takes long to answer with the page', saving: `${timeText(doc.wait - SLOW_ANSWER)} sooner`, score: doc.wait - SLOW_ANSWER,
      why: `The answer began after ${timeText(doc.wait)}, and until then the screen stays as it was. A good answer begins within ${timeText(SLOW_ANSWER)}.${waits.length > 2 ? ` Over ${plural(waits.length, 'recorded load')} of this page the median is ${timeText(median(waits))} and the slowest ${timeText(Math.max(...waits))}.` : ''}`,
      todo: 'Find out what the server does before its first byte (database, other services, templates) and keep finished pages in a cache. The time includes setting up the connection.',
      head: ['Answer began', 'Took'], items: [[doc, timeText(doc.wait), took(doc)]] };
  },
  calls({ rows, all }) {
    const timed = (list) => list.filter((r) => CALLS.has(r.category) && !r.thirdParty && !r.cached && !r.hop && !r.error && !r.open && r.wait != null);
    const mine = timed(rows);
    const slow = mine.filter((r) => r.wait >= SLOW_ANSWER).sort((a, b) => b.wait - a.wait);
    if (!slow.length) return null;
    const waits = mine.map((r) => r.wait);
    const history = group(timed(all), (r) => r.endpointId || r.url);
    return { title: `${plural(slow.length, 'data call')} ${one(slow.length, 'takes', 'take')} long to answer`, saving: '', score: (slow[0].wait - SLOW_ANSWER) / 2 + slow.length * 50,
      why: `Parts of the page stay empty until their data is there. The slowest answer began after ${timeText(slow[0].wait)}${waits.length > 2 ? `; the median of all ${waits.length} calls is ${timeText(median(waits))}` : ''}.`,
      todo: 'Look at what these calls do on the server (queries without an index, calls to other services) and cache answers that rarely change.',
      head: ['Answer began', 'Usually', 'Slowest seen'], items: slow.map((r) => {
        const seen = (history.get(r.endpointId || r.url) || [r]).map((x) => x.wait);
        return [r, timeText(r.wait), seen.length > 2 ? timeText(median(seen)) : 'unknown', timeText(Math.max(...seen))];
      }) };
  },
  company({ load, rows }) {
    const others = group(rows.filter((r) => r.thirdParty && !r.hop && !r.cached), (r) => companyOf(r.host).name);
    const sent = rows.filter((r) => !r.cached).length;
    return [...others].map(([name, list]) => {
      const { known, delivery } = companyOf(list[0].host);
      // an unknown name may be the site's own file server
      if (delivery || (!known && list.filter(isTracker).length < list.length / 2)) return null;
      const bytes = sum(list, (r) => r.bytes);
      const heavy = bytes >= 102400 && bytes / load.bytes >= 0.25;
      if (!heavy && !(list.length >= 10 && list.length / sent >= 0.25)) return null;
      return { key: name, title: `${name} makes up ${percent(heavy ? bytes / load.bytes : list.length / sent)} of the ${heavy ? 'download' : 'requests'}`,
        saving: heavy ? `up to ${sizeText(bytes)} less` : `up to ${plural(list.length, 'request')} fewer`, score: weight(bytes, list.length * 20) / 2,
        why: `${plural(list.length, 'request')} and ${sizeText(bytes)} of this load went to another company. The saving is what the page would lose without it.`,
        todo: 'Ask whether the page still needs it. If so, load it after the page is usable, or only when somebody uses it.',
        head: ['Kind', 'Size'], items: [...list].sort(byBytes).map((r) => [r, r.kind, r.bytes == null ? '' : sizeText(r.bytes)]) };
    }).filter(Boolean);
  },
  failed({ rows }) {
    // "not signed in" is a normal answer to a data call, and a tracker that fails is usually being blocked
    // the browser asks for /favicon.ico by itself, whether the page names an icon or not
    const bad = rows.filter((r) => !isTracker(r) && !(r.status === 404 && /^https?:\/\/[^/]+\/favicon\.ico$/.test(r.url)) && ((r.error && !r.cancelled) || (r.status >= 400 && !(CALLS.has(r.category) && (r.status === 401 || r.status === 403)))));
    if (!bad.length) return null;
    const login = rows.some((r) => CALLS.has(r.category) && (r.status === 401 || r.status === 403));
    return { title: `${plural(bad.length, 'request')} failed`, saving: '', score: 60 + bad.length * 40,
      why: 'The browser asked for something and did not get it. That costs time, and something on the page may be missing.' + (login ? ' Answers that only say you are not signed in are not counted.' : ''),
      todo: 'Remove links to files that no longer exist, and look up the errors in the server log.',
      head: ['Result', 'Took'], items: bad.map((r) => [r, r.error || String(r.status), took(r)]) };
  },
  polling({ polled }) {
    const list = [...polled.values()].sort((a, b) => a.every - b.every);
    if (!list.length) return null;
    const perMinute = sum(list, (p) => 60000 / p.every);
    const fewer = Math.round(perMinute - list.length * 2);
    return { title: list.length === 1 ? `The page calls the same address ${every(list[0].every)}` : `The page keeps calling ${list.length} addresses again and again`,
      saving: fewer > 0 ? `about ${plural(fewer, 'request')} a minute fewer` : '', score: perMinute * 5,
      why: 'This goes on for as long as the page is open. It does not slow down the first load, but it uses battery and data. The saving is for asking every 30 seconds.',
      todo: 'Ask less often, stop while the tab is hidden, or let the server send news when there is any (server-sent events or a WebSocket).',
      head: ['Times seen', 'How often'], items: list.map((p) => [p.row, String(p.times), every(p.every)]) };
  },
};
const took = (r) => (r.took == null ? '' : timeText(r.took));
const percent = (x) => `${Math.round(x * 100)}%`;
const samePath = (a, b) => a.split(/[?#]/)[0] === b.split(/[?#]/)[0];

/** May the browser keep this file? null when it may, or when the row does not say. */
function keeping(r) {
  const cc = r.cacheControl;
  if (cc == null) return null;
  if (/no-store/.test(cc)) return { again: true, said: 'no-store' };
  const age = /(?:^|[\s,])max-age\s*=\s*"?(\d+)/.exec(cc)?.[1];
  if (/stale-while-revalidate\s*=\s*"?[1-9]/.test(cc)) return null;
  const fresh = /(?:^|[\s,])no-cache/.test(cc) ? 0 : age != null ? Number(age) : r.expiresIn;
  if (fresh > 0) return null;
  // without any rule a browser guesses from the date of the last change
  if (fresh == null && r.validator === 'date') return null;
  return { again: !r.validator, said: cc || (r.expiresIn === 0 ? 'already expired' : 'nothing') };
}

/** Calls the page repeats at a steady pace, over the whole time it was open. */
function pollingOf(rows) {
  const out = new Map();
  for (const [key, list] of group(rows.filter((r) => CALLS.has(r.category) && !r.stream && !r.hop && r.took != null && !isTracker(r)), sameCall)) {
    if (list.length < 5) continue;
    const starts = list.map((r) => r.start).sort((a, b) => a - b);
    const gaps = starts.slice(1).map((s, i) => s - starts[i]);
    const m = median(gaps);
    if (m < 200 || m > 10000 || gaps.filter((g) => Math.abs(g - m) <= m * 0.3).length < gaps.length * 0.7) continue;
    if (median(list.map((r) => r.took)) > m * 0.8) continue; // a call that is held open until there is news
    out.set(key, { row: list[0], times: list.length, every: m });
  }
  return out;
}

/**
 * What would make this load faster, the most useful first.
 * @param load  one of pageLoads()
 * @param all   every row (readRows), for how an address usually does
 * @returns {{id,title,saving,why,todo,head:string[],items:{row,cells:string[]}[]}[]}
 */
export function advice(load, all = []) {
  const ctx = { load, rows: load.rows, all, polled: pollingOf([...load.rows, ...load.later]) };
  return Object.entries(RULES).flatMap(([id, rule]) => [rule(ctx)].flat().filter(Boolean).map((a) => ({ ...a, id: a.key ? `${id}:${a.key}` : id })))
    .sort((a, b) => b.score - a.score)
    .map(({ items, key, ...a }) => ({ ...a, items: items.map(([row, ...cells]) => ({ row, cells })) }));
}

/** What a visitor can do about it, or '' when there is nothing true to say. */
export function visitorTip(load) {
  const n = load.rows.filter(isTracker).length;
  const share = n / load.rows.length;
  if (n < 3 || share < 0.1) return '';
  return `Trackers make up ${percent(share)} of the requests (${n} of ${load.rows.length}). "Block trackers on this site" in the SiteLore popup avoids most of them.`;
}

// ---------------------------------------------------------------- everything recorded
/** Addresses by how long their answers take. At least 3 answers, copies from the browser left out. */
export function slowest(rows, endpoints = []) {
  const names = new Map((endpoints || []).map((e) => [e.id, e]));
  const timed = rows.filter((r) => !r.blocked && !r.cached && !r.hop && !r.error && !r.open && r.status);
  return [...group(timed, (r) => r.endpointId || `${r.method} ${r.url.split(/[?#]/)[0]}`).values()].filter((l) => l.length >= 3).map((l) => {
    const e = names.get(l[0].endpointId);
    const times = l.map((r) => r.took);
    return { row: l[0], method: l[0].method, address: e?.template?.replace(/^https?:\/\//, '') || null, host: l[0].host, thirdParty: l[0].thirdParty, kind: l[0].kind, count: l.length, median: median(times), p95: percentile(times, 0.95) };
  }).sort((a, b) => b.median - a.median);
}

/** Bytes and requests per kind and per company, for one load next to everything recorded. */
export function sizes(rows, load, own = 'This site') {
  const table = (nameOf) => {
    const out = new Map();
    const add = (list, bytes, count) => {
      for (const r of list) {
        if (r.blocked) continue;
        const name = nameOf(r);
        if (!out.has(name)) out.set(name, { name, bytes: 0, count: 0, allBytes: 0, allCount: 0 });
        const x = out.get(name);
        x[bytes] += r.bytes || 0;
        x[count]++;
      }
    };
    add(load?.rows || [], 'bytes', 'count');
    add(rows, 'allBytes', 'allCount');
    return [...out.values()].sort((a, b) => b.bytes - a.bytes || b.allBytes - a.allBytes || b.allCount - a.allCount);
  };
  return { kinds: table((r) => r.kind.replace(', redirect', '')), companies: table((r) => (r.thirdParty ? companyOf(r.host).name : own)) };
}

/** An address the way people read it: the path on the site itself, the server name in front elsewhere. */
export function shortAddress(url, origin, max = 90) {
  const u = safeUrl(url);
  const safe = u ? redactUrl(url) : redactString(String(url));
  return truncate(u && u.origin === origin ? safe.slice(origin.length) || '/' : safe.replace(/^\w+:\/\//, ''), max);
}

// ---------------------------------------------------------------- as text
const line = (s) => redactString(String(s ?? '')).replace(/\s+/g, ' ').trim();
const code = (s) => `\`${line(s).replace(/`/g, '%60')}\``;
const text = (s) => line(s).replace(/</g, '&lt;').replace(/\[/g, '\\[');

/** The findings as short Markdown, safe to paste into a ticket. */
export function speedMarkdown({ load, tips, slow = [] }) {
  const L = [`## Speed of ${text(load.title || load.path)}`, '', `${text(headline(load))}.`, '', `Address: ${code(load.url)}  `,
    `Recorded: ${new Date(load.start).toISOString().slice(0, 16).replace('T', ' ')} UTC, in one browser on one connection${load.cached ? `; ${load.cached} of the requests were answered from the browser's own copies` : ''}`, ''];
  L.push('### What would help', '');
  if (!tips.length) L.push('Nothing stands out in this load.');
  tips.forEach((a, i) => {
    L.push(`${i + 1}. **${text(a.title)}**${a.saving ? ` (${text(a.saving)})` : ''}. ${text(a.why)} ${text(a.todo)}`);
    for (const { row, cells } of a.items.slice(0, 5)) L.push(`   - ${code(shortAddress(row.url, load.origin, 120))}: ${cells.map((c, n) => `${a.head[n].toLowerCase()}: ${text(c)}`).join(', ')}`);
    if (a.items.length > 5) L.push(`   - and ${a.items.length - 5} more`);
  });
  if (slow.length) {
    L.push('', '### Slowest addresses in everything recorded', '');
    for (const s of slow.slice(0, 5)) L.push(`- ${code(`${s.method} ${s.address || shortAddress(s.row.url, load.origin, 120)}`)}: median ${timeText(s.median)}, 95th percentile ${timeText(s.p95)}, ${plural(s.count, 'answer')}`);
  }
  return `${L.join('\n')}\n`;
}
