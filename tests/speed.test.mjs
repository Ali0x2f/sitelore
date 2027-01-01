import test from 'node:test';
import assert from 'node:assert/strict';
import { advice, companyOf, defaultLoad, headline, median, pageLoads, percentile, readRows, secondsText, shortAddress, sizes, sizeText, slowest, speedMarkdown, visitorTip } from '../lib/speed.js';

const ORIGIN = 'https://shop.example';
const T = 1_760_000_000_000;
const KB = 1024;
const NOW = T + 3_600_000;
/** A stored row as the recorder writes it now; `at` is the start within the load. */
const row = (path, at, took, extra = {}) => {
  const url = path.startsWith('http') ? path : ORIGIN + path;
  return { origin: ORIGIN, pageUrl: `${ORIGIN}/`, url, host: new URL(url).hostname, method: 'GET', type: 'xmlhttprequest', category: 'api', contentType: 'application/json', thirdParty: false,
    status: 200, size: 1000, fromCache: false, load: T, start: T + at, ts: T + at + took, duration: took, wait: Math.round(took / 2), encoding: 'br', ...extra };
};
const page = (extra = {}) => row('/', 0, 300, { type: 'main_frame', category: 'document', contentType: 'text/html', size: 20 * KB, wait: 200, ...extra });
const file = (path, at, took, category, size, extra = {}) => row(path, at, took, { type: category, category, size, cacheControl: 'max-age=31536000', contentType: { image: 'image/webp', script: 'text/javascript', style: 'text/css', font: 'font/woff2' }[category], ...extra });
const load = (rows, o = {}) => defaultLoad(pageLoads(readRows(rows), { now: NOW, ...o }));
const tips = (rows) => { const all = readRows(rows); return advice(defaultLoad(pageLoads(all, { now: NOW })), all); };
const ids = (rows) => tips(rows).map((t) => t.id);
const tip = (rows, id) => tips(rows).find((t) => t.id === id);
/** What 0.5.0 stored: no start, load, wait or header facts. */
const old = ({ start, load: _l, wait, encoding, cacheControl, ...r }) => r; // eslint-disable-line no-unused-vars

test('nothing recorded, or rows that cannot be used, give no load and no error', () => {
  for (const rows of [[], undefined, null, [null, 5, 'x', {}, { url: 7 }, { url: `${ORIGIN}/` }, { url: 'not a url', ts: 'x', duration: 'y', type: 'main_frame' }]]) {
    const all = readRows(rows);
    const loads = pageLoads(all);
    assert.deepEqual(loads, []);
    assert.equal(defaultLoad(loads), null);
    assert.deepEqual(slowest(all), []);
    sizes(all, null);
  }
  assert.equal(median([]), null);
  assert.equal(percentile([], 0.95), null);
});

test('what the page does later is not part of loading', () => {
  const l = load([page(), file('/a.js', 310, 400, 'script', 50 * KB), row('/api/a', 1600, 100), row('/api/click', 9000, 5000), row('/api/more', 14500, 100)]);
  assert.equal(l.took, 1700);
  assert.equal(l.rows.length, 3);
  assert.equal(l.later.length, 2);
  assert.equal(l.bytes, 20 * KB + 50 * KB + 1000);
  assert.equal(headline(l), 'This page loads 71 KB in 3 requests and takes 1.7 seconds');
});

test('streams, long polls, signals and polling do not keep a load going', () => {
  const l = load([page(),
    row('wss://shop.example/live', 200, 0, { category: 'websocket', duration: undefined, status: 101, size: undefined }),
    row('/events', 200, 900000, { contentType: 'text/event-stream' }),
    row('/wait', 200, 30000),
    row('/ping', 1000, 5000, { type: 'beacon', category: 'beacon' }),
    ...Array.from({ length: 60 }, (_, i) => row(`/api/tick?t=${T + i * 800}`, 400 + i * 800, 50))]);
  assert.equal(l.took, 1250); // the page, then the first two ticks
  assert.ok(l.later.length > 50);
});

test('a page that never goes quiet is cut after a minute', () => {
  const l = load([page(), ...Array.from({ length: 200 }, (_, i) => file(`/ad${i}.js`, 100 + i * 900, 100, 'script', 10))]);
  assert.ok(l.took <= 61000 && l.took > 58000);
});

test('the newest complete load is shown first; fresh, cancelled and cut off ones are not', () => {
  const at = (n, rows) => rows.map((r) => ({ ...r, load: T + n, start: r.start + n, ts: r.ts + n }));
  const rows = [...at(0, [page()]), ...at(60000, [page(), row('/api/a', 200, 400, { status: undefined, error: 'NS_BINDING_ABORTED' })]), ...at(60700, [page({ status: undefined, error: 'NS_ERROR_NET_RESET' })])];
  const all = readRows(rows);
  assert.equal(pageLoads(all, { now: NOW }).length, 2); // a page that did not come is not a load
  const second = [...rows, ...at(60800, [page()])];
  const loads = pageLoads(readRows(second), { now: T + 60800 + 1000 });
  assert.deepEqual(loads.map((l) => l.complete), [false, false, true]);
  assert.equal(loads[1].interrupted, true);
  assert.equal(defaultLoad(loads).start, T);
  assert.equal(pageLoads(all, { now: NOW, limit: rows.length }).some((l) => l.start === T), false); // its first rows may be missing
});

test('downloads and pages without content are not page loads', () => {
  assert.equal(load([page({ contentType: 'application/zip' })]), null);
  assert.equal(load([page({ status: 204 })]), null);
});

test('rows from older versions still work, and advice they cannot support is not given', () => {
  const rows = [page({ wait: 5000 }), file('/big.js', 310, 400, 'script', 200 * KB, { encoding: 'none', cacheControl: 'no-store' }), file('/a.jpg', 320, 700, 'image', 500 * KB), row('/api/a', 9000, 10),
    row('/frame', 350, 100, { type: 'sub_frame', category: 'document' }), row('/api/in-frame', 460, 100, { pageUrl: `${ORIGIN}/frame` }), row('/api/other-tab', 460, 100, { pageUrl: `${ORIGIN}/other` })].map(old);
  const l = load(rows);
  assert.equal(l.approximate, true);
  assert.equal(l.took, 1020);
  assert.deepEqual(l.rows.map((r) => r.url.slice(ORIGIN.length)), ['/', '/big.js', '/a.jpg', '/frame', '/api/in-frame']);
  assert.deepEqual(ids(rows), ['images']);
});

test('old redirects are recognised by their status, and the page title is found', () => {
  const hop = page({ url: `${ORIGIN}/old`, status: 301, redirects: [{ to: `${ORIGIN}/`, status: 301 }], duration: 100, ts: T + 100, size: undefined });
  const l = load([old(hop), old(page({ start: T + 100, ts: T + 400, redirects: [{ to: `${ORIGIN}/`, status: 301 }] }))], { pages: [{ url: `${ORIGIN}/`, title: 'Lamps' }, null, {}] });
  assert.equal(l.took, 400);
  assert.equal(l.title, 'Lamps');
  assert.equal(tip([old(hop), old(page({ ts: T + 400, redirects: [{}] }))], 'redirects').saving, '100 ms sooner');
});

test('a redirect from an address that was not recorded counts through the name of the load', () => {
  const t = tip([page({ start: T + 250, ts: T + 550 })], 'redirects');
  assert.equal(t.saving, '250 ms sooner');
  assert.equal(t.items.length, 1);
  assert.equal(load([page({ load: 5 })]).took, 300); // a name that is no time, from an edited import
});

test('answers from the cache are not downloads', () => {
  const rows = [page(), file('/a.jpg', 310, 5, 'image', 900 * KB, { fromCache: true, cacheControl: 'no-store' }), file('/b.js', 310, 50, 'script', 900 * KB, { status: 304, encoding: 'none' })];
  const l = load(rows);
  assert.equal(l.bytes, 20 * KB);
  assert.equal(l.cached, 2);
  assert.deepEqual(ids(rows), []);
  assert.equal(slowest(readRows([1, 2, 3].flatMap(() => rows))).length, 1); // only the page itself
});

test('stopped requests are left out of every number', () => {
  const rows = [page(), file('/a.jpg', 310, 5, 'image', 900 * KB, { blocked: true }), row('https://t.hotjar.com/x', 320, 5, { status: undefined, error: 'NS_ERROR_TRACKING_URI', thirdParty: true, category: 'tracker' })];
  const l = load(rows);
  assert.equal(l.rows.length, 1);
  assert.equal(l.blocked, 2);
  assert.deepEqual(ids(rows), []);
  assert.deepEqual(sizes(readRows(rows), l).kinds.map((k) => [k.name, k.count, k.allCount]), [['Page', 1, 1]]);
});

test('large images and scripts', () => {
  const rows = [page(), file('/a.jpg', 310, 500, 'image', 1224 * KB), file('/b.jpg', 310, 500, 'image', 100 * KB), file('/a.js', 310, 500, 'script', 300 * KB)];
  const t = tip(rows, 'images');
  assert.equal(t.title, '1 image is very large');
  assert.equal(t.saving, 'about 1.0 MB less');
  assert.equal(tip(rows, 'scripts').title, '1 script is very large');
  assert.equal(tip([page(), file('/a.js', 310, 500, 'script', 300 * KB, { encoding: 'none' })], 'scripts'), undefined); // compressed it would be fine
});

test('text without compression', () => {
  const js = (extra) => [page(), file('/a.js', 310, 500, 'script', 90 * KB, extra)];
  assert.equal(tip(js({ encoding: 'none' }), 'compression').saving, 'about 60 KB less');
  for (const extra of [{ encoding: 'gzip' }, { encoding: undefined }, { encoding: 'none', contentType: 'font/woff2' }, { encoding: 'none', size: 12 * KB }, { encoding: 'none', size: undefined }]) assert.equal(tip(js(extra), 'compression'), undefined);
});

test('files the browser may not keep', () => {
  const js = (extra) => tip([page(), file('/a.js', 310, 500, 'script', 90 * KB, extra)], 'keeping');
  for (const cc of ['no-store', 'no-cache', 'private, max-age=0']) assert.equal(js({ cacheControl: cc }).saving, '90 KB less on the next visit', cc);
  assert.ok(js({ cacheControl: '', expiresIn: 0 }));
  assert.ok(js({ cacheControl: '' }));
  // kept, unknown, only checked with the server (too few of them), or up to the browser
  for (const extra of [{ cacheControl: 'max-age=600' }, { cacheControl: 's-maxage=0, max-age=60' }, { cacheControl: undefined }, { cacheControl: 'no-cache', validator: 'etag' }, { cacheControl: '', validator: 'date' }, { cacheControl: '', expiresIn: 500 }, { cacheControl: 'max-age=0, stale-while-revalidate=60' }]) assert.equal(js(extra), undefined, JSON.stringify(extra));
  const checked = tip([page(), ...[1, 2, 3].map((i) => file(`/${i}.js`, 310, 50, 'script', 90 * KB, { cacheControl: 'max-age=0', validator: 'etag' }))], 'keeping');
  assert.equal(checked.title, '3 files are checked again on every visit');
  assert.equal(checked.saving, '3 requests fewer on the next visit');
});

test('the same thing loaded several times', () => {
  const twice = (extra) => [page(), row('/api/a', 310, 50, { size: 30 * KB, ...extra }), row('/api/a', 320, 50, { size: 30 * KB, ...extra })];
  assert.equal(tip(twice(), 'repeats').saving, '30 KB and 1 request less');
  // different calls can look the same once secrets are masked; a POST can carry anything; partial content is one file
  for (const extra of [{ url: `${ORIGIN}/api/a?token=REDACTED` }, { method: 'POST' }, { status: 206 }, { fromCache: true }, { size: 100 }]) assert.equal(tip(twice(extra), 'repeats'), undefined, JSON.stringify(extra));
});

test('files fetched several times because the browser was told to skip its copies are not the page’s fault', () => {
  const fonts = [1, 2, 3].map((i) => file('/f.woff2', 300 + i, 40, 'font', 47 * KB));
  assert.ok(tip([page(), ...fonts], 'repeats'));
  assert.equal(tip([page({ forced: true }), ...fonts], 'repeats'), undefined);
});

test('an icon the browser asks for by itself is not a failed request of the page', () => {
  const missing = (path) => row(path, 400, 20, { type: 'image', category: 'image', status: 404 });
  assert.equal(tip([page(), missing('/favicon.ico')], 'failed'), undefined);
  assert.ok(tip([page(), missing('/logo.png')], 'failed'));
});

test('slow answers, with median and slowest', () => {
  const visits = [0, 60000, 120000].flatMap((n, i) => [page({ load: T + n, start: T + n, ts: T + n + 2000, duration: 2000, wait: 1000 + i * 400 }), row('/api/a', 2100, 1500, { load: T + n, start: T + n + 2100, ts: T + n + 3600, wait: 900 + i * 100, endpointId: 'constructor' })]);
  const t = tip(visits, 'page');
  assert.equal(t.saving, '1.0 s sooner');
  assert.match(t.why, /Over 3 recorded loads of this page the median is 1\.4 s and the slowest 1\.8 s/);
  assert.deepEqual(tip(visits, 'calls').items[0].cells, ['1.1 s', '1.0 s', '1.1 s']);
  assert.equal(tip([page(), row('/api/a', 310, 2000, { wait: undefined })], 'calls'), undefined);
});

test('another company with a large share is named; an unknown file server is not blamed', () => {
  const heavy = (host) => ids([page(), file(`https://${host}/x.js`, 310, 50, 'script', 200 * KB, { thirdParty: true })]);
  assert.deepEqual(heavy('js.stripe.com'), ['company:Stripe']);
  assert.deepEqual(heavy('cdn-files.example.net'), []);
  assert.deepEqual(heavy('d111.cloudfront.net'), []);
  assert.equal(companyOf('constructor').name, 'constructor');
  assert.equal(companyOf(undefined).name, 'unknown');
});

test('failures: not signed in, cancelled and tracker requests are not counted', () => {
  const rows = [page(), row('/api/me', 310, 5, { status: 401 }), row('/api/b', 310, 5, { status: undefined, error: 'NS_BINDING_ABORTED' }), row('https://x.hotjar.com/a', 310, 5, { status: 500, category: 'tracker', thirdParty: true })];
  assert.equal(tip(rows, 'failed'), undefined);
  assert.equal(tip([...rows, row('/c', 310, 5, { status: 404, category: 'constructor' })], 'failed').title, '1 request failed');
});

test('polling needs a steady pace', () => {
  const calls = (starts, extra) => [page(), ...starts.map((s) => row('/api/news', s, 40, extra))];
  const t = tip(calls([400, 5400, 10410, 15400, 20390, 25400]), 'polling');
  assert.equal(t.title, 'The page calls the same address every 5 seconds');
  assert.equal(t.saving, 'about 10 requests a minute fewer');
  assert.equal(tip(calls([400, 5400, 10400, 15400]), 'polling'), undefined);
  assert.equal(tip(calls([400, 900, 9000, 9900, 25000, 26000]), 'polling'), undefined);
  assert.equal(tip(calls([400, 5400, 10400, 15400, 20400, 25400], { duration: 4900 }), 'polling'), undefined); // waits for news
});

test('the visitor is only told about trackers when they matter', () => {
  const t = (i) => row(`https://www.google-analytics.com/g?i=${i}`, 310, 5, { type: 'beacon', category: 'beacon', thirdParty: true });
  assert.equal(visitorTip(load([page()])), '');
  assert.equal(visitorTip(load([page(), t(1), t(2)])), '');
  assert.match(visitorTip(load([page(), t(1), t(2), t(3)])), /^Trackers make up 75% of the requests \(3 of 4\)/);
  assert.equal(visitorTip(load([page(), ...[1, 2, 3].map((i) => row(`https://api.partner.example/${i}`, 310, 5, { type: 'beacon', category: 'beacon', thirdParty: true }))])), '');
});

test('slowest addresses need 3 answers', () => {
  const rows = readRows([...[100, 300, 200].map((ms) => row('/api/a?x=1', 0, ms, { endpointId: 'e1' })), row('/api/b', 0, 900), row('/api/b', 0, 900)]);
  assert.deepEqual(slowest(rows, [{ id: 'e1', template: '/api/a?x' }]).map((s) => [s.address, s.median, s.p95, s.count]), [['/api/a?x', 200, 300, 3]]);
});

test('sizes by kind and company cope with odd names', () => {
  const rows = readRows([page(), row('/x', 0, 1, { category: 'constructor' }), row('https://js.stripe.com/v3', 0, 1, { thirdParty: true, size: 5000 })]);
  const s = sizes(rows, null, 'This site');
  assert.deepEqual(s.companies.map((c) => c.name), ['This site', 'Stripe']);
  assert.ok(s.kinds.some((k) => k.name === 'Other'));
});

test('the copied text masks secrets and stays on its lines', () => {
  const rows = [page(), row('/reset?token=hunter2secret&x=`a`', 310, 5, { status: 500 }), row('/b', 310, 5, { status: undefined, error: 'NS_\n# <b>x</b>' })];
  const all = readRows(rows);
  const l = pageLoads(all, { now: NOW, pages: [{ url: `${ORIGIN}/`, title: 'Hi <img>\n# x' }] })[0];
  const md = speedMarkdown({ load: l, tips: advice(l, all), slow: slowest(readRows([...rows, ...rows, ...rows])) });
  assert.ok(!md.includes('hunter2'));
  assert.ok(!/<(img|b)>/.test(md));
  assert.ok(!/^# /m.test(md));
  assert.match(md, /\/reset\?token=REDACTED/);
  assert.match(md, /2 requests failed/);
});

test('numbers in words', () => {
  assert.equal(secondsText(1000), '1 second');
  assert.equal(secondsText(3140), '3.1 seconds');
  assert.equal(sizeText(350 * KB + 300), '350 KB');
  assert.equal(shortAddress(`${ORIGIN}/a?key=abc`, ORIGIN), '/a?key=REDACTED');
  assert.equal(shortAddress('https://x.example/a', ORIGIN), 'x.example/a');
});
