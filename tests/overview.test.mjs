// The dashboard's start page: companies met on several sites, the table, search and comparison.
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { siteCompanies, followers, headline, riskOf, rowOf, sortRows, oldSites, parseQuery, indexSite, matchSite, compareSites } from '../lib/overview.js';
import { infer } from '../lib/schema.js';

// the search's clean-up timer must not keep the test process alive
const { setTimeout: later } = globalThis;
globalThis.setTimeout = (fn, ms, ...a) => { const t = later(fn, ms, ...a); return ms > 5000 ? t.unref() : t; };

const ev = () => ({ addListener() {}, removeListener() {} });
const store = { settings: { enabledSites: ['https://a.example'] } };
globalThis.browser = { storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o) }, onChanged: ev() } };
const kb = await import('../background/kb.js');
const { handlers } = await import('../background/overview.js');

const third = (count = 1, categories = { tracker: count }) => ({ count, bytes: 10, thirdParty: true, categories });
const site = (host, hosts = {}, extra = {}) => ({ origin: `https://${host}`, requestCount: 20, lastSeen: 1000, hosts: { [host]: { count: 5, bytes: 100, thirdParty: false, categories: { document: 1 } }, ...hosts }, tech: {}, ...extra });
const GA = { 'www.google-analytics.com': third() };
const FONTS = { 'fonts.gstatic.com': third(1, { font: 1 }) };

test('services of one owner count as one company', () => {
  const [google, ...rest] = siteCompanies(site('a.example', { ...GA, ...FONTS, 'ad.doubleclick.net': third(3) }));
  assert.deepEqual([google.name, google.tracker, google.requests, rest.length], ['Google', true, 5, 0]);
  assert.deepEqual([...google.purposes].sort(), ['advertising', 'measures visits']); // not the fonts
});

test('a company on its own sites is not following you there', () => {
  const names = (host, ...hosts) => siteCompanies(site(host, Object.fromEntries(hosts.map((x) => [x, third()])))).map((c) => c.name);
  assert.deepEqual(names('www.google.com', 'www.gstatic.com', 'www.google-analytics.com'), []);
  assert.deepEqual(names('www.google.co.uk', 'www.gstatic.com', 'i.ytimg.com'), []);
  assert.deepEqual(names('www.youtube.com', 'ad.doubleclick.net', 'i.ytimg.com'), []);
  assert.deepEqual(names('www.facebook.com', 'static.fbcdn.net', 'www.google-analytics.com'), ['Google']);
  assert.deepEqual(names('github.com', 'github.githubassets.com', 'avatars.githubusercontent.com'), []);
  assert.deepEqual(names('www.shopname.de', 'cdn.shopname.com', 'other.example'), ['other.example']);
  assert.deepEqual(names('a.example', 'localhost', '192.168.0.4', 'constructor'), ['constructor']);
});

test('followers: only trackers seen on more than one site can link visits', () => {
  const f = followers([site('a.example', { ...GA, ...FONTS }), site('b.example', GA), site('c.example', FONTS), site('d.example', { 'cdn.jsdelivr.net': third(1, { script: 1 }) }), site('e.example', { 'cdn.jsdelivr.net': third(1, { script: 1 }) }), site('google.com', GA), { origin: 'https://empty.example' }]);
  assert.equal(f.total, 6); // the site without requests is not counted
  assert.equal(f.trackers.length, 1);
  assert.deepEqual([f.trackers[0].name, f.trackers[0].count, f.trackers[0].also], ['Google', 2, ['https://c.example']]);
  assert.deepEqual(f.others.map((c) => [c.name, c.purpose, c.count]), [['jsDelivr', 'shared files', 2]]);
  assert.equal(headline(f, 7), 'Google can link your visits to 2 of your 6 sites');
});

test('two subdomains of one site are not two sites', () => {
  assert.deepEqual(followers([site('www.shop.example', GA), site('my.shop.example', GA)]).trackers, []);
});

test('the headline fits every number of sites', () => {
  assert.equal(headline(followers([site('a.example', GA)]), 1), 'One site recorded so far');
  assert.equal(headline(followers([site('a.example', GA), site('b.example', GA)]), 2), 'Google can link your visits to both of your sites');
  assert.equal(headline(followers(['a', 'b', 'c'].map((x) => site(`${x}.example`, GA))), 3), 'Google can link your visits to all 3 of your sites');
  assert.equal(headline(followers([site('a.example', GA), site('b.example')]), 2), 'No tracker was seen on more than one of your 2 sites');
  assert.equal(headline(followers([]), 2), '2 sites, most with nothing recorded yet');
});

test('risk in words, for old and empty records too', () => {
  assert.equal(riskOf({ origin: 'https://a.example' }).text, 'Nothing recorded yet');
  assert.equal(riskOf(site('a.example')).text, 'Not checked yet');
  assert.deepEqual(riskOf(site('a.example', {}, { sketchyScore: { score: 40, level: 'sketchy' } })), { text: 'Be careful', score: 40, level: 'sketchy' });
  assert.equal(riskOf(site('a.example', {}, { sketchyScore: { score: 4, level: 'constructor' } })).text, 'Checked');
  assert.equal(riskOf(site('a.example', {}, { requestCount: 1, sketchyScore: { score: 0, level: 'clean' } })).text, 'Not enough seen yet');
  assert.deepEqual(rowOf({ origin: 'https://a.example' }), { origin: 'https://a.example', name: 'a.example', risk: { text: 'Nothing recorded yet', score: null, level: '' }, score: null, trackers: null, vulnerable: null, requests: 0, bytes: null, lastSeen: null, recording: false });
});

test('sorting keeps unknown values last in both directions', () => {
  const rows = [['b', 5], ['a', null], ['c', 50]].map(([name, score]) => ({ name, score, lastSeen: 1 }));
  assert.deepEqual(sortRows(rows, 'risk', 'desc').map((r) => r.name), ['c', 'b', 'a']);
  assert.deepEqual(sortRows(rows, 'risk', 'asc').map((r) => r.name), ['b', 'c', 'a']);
  assert.deepEqual(sortRows(rows, 'name', 'asc').map((r) => r.name), ['a', 'b', 'c']);
  assert.equal(sortRows(rows, 'constructor').length, 3);
});

test('old sites: more than 90 days, and only when the last visit is known', () => {
  const day = 86400000; const now = 1000 * day;
  assert.deepEqual(oldSites([{ name: 'new', lastSeen: now - 89 * day }, { name: 'old', lastSeen: now - 91 * day }, { name: 'unknown', lastSeen: null }], now).map((r) => r.name), ['old']);
});

test('search finds addresses, fields, technologies, companies and findings', () => {
  const s = site('a.example', GA, { tech: { jQuery: { version: '3.4.1' }, constructor: null } });
  const index = indexSite(s, [
    { id: 'e1', method: 'GET', template: '/api/users/{id}', schema: infer({ user: { email: 'ada@a.example' } }) },
    { id: 'e2', method: 'POST', template: 'https://api.other.example/v1/login', reqSchema: infer({ password: 'x' }) }, { id: 'e3' },
  ], [{ type: 'secret', title: 'Key AKIAABCDEFGHIJKLMNOP in main.js', severity: 'high' }, {}]);
  const find = (q, limit) => matchSite(index, parseQuery(q), limit);
  assert.deepEqual(find('EMAIL').addresses, [{ id: 'e1', address: 'GET /api/users/{id}', fields: ['user.email'], moreFields: 0 }]);
  assert.equal(find('post login').addresses[0].id, 'e2');
  assert.equal(find('jquery 3').technologies[0].name, 'jQuery');
  assert.equal(find('google-analytics.com').companies[0].name, 'Google Analytics');
  assert.equal(find('https://a.example/api/users/77?x=1').addresses[0].id, 'e1');
  assert.equal(find('https://api.other.example/v1/login').total, 1);
  assert.equal(find('https://b.example/api/users/77'), null);
  assert.equal(find('zzz'), null);
  assert.equal(find('a.example').named, true);
  assert.doesNotMatch(JSON.stringify(find('main.js')), /AKIA/); // secrets are masked in results
  assert.equal(parseQuery(' x '), null);
  assert.equal(parseQuery(undefined), null);
  const many = matchSite(indexSite(s, Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, method: 'GET', template: `/p/${i}` }))), parseQuery('/p/'), 5);
  assert.deepEqual([many.addresses.length, many.counts.addresses, many.total], [5, 30, 30]);
});

test('comparison names the main difference and splits what is shared', () => {
  const a = site('a.example', { ...GA, 'x.hotjar.com': third() }, { tech: { React: {}, nginx: {} }, sketchyScore: { score: 50, level: 'sketchy' }, securityHeaders: { 'content-security-policy': "frame-ancestors 'none'", 'x-frame-options': null } });
  const b = site('b.example', GA, { tech: { React: {} }, sketchyScore: { score: 5, level: 'clean' } });
  const c = compareSites(a, b);
  assert.equal(c.difference, 'a.example has the higher risk: 50 of 100, against 5 for b.example.');
  assert.deepEqual(c.companies, { both: ['Google'], a: ['Hotjar'], b: [] });
  assert.deepEqual(c.tech, { both: ['React'], a: ['nginx'], b: [] });
  assert.deepEqual(c.a.protection, [false, true, true]);
  assert.equal(c.b.protection, null);
  assert.deepEqual(c.a.perPage, { requests: 20, bytes: 120 });
  assert.match(compareSites(site('a.example'), site('b.example')).difference, /^a\.example and b\.example have no risk result yet/);
  const bare = compareSites({ origin: 'https://a.example' }, { origin: 'https://b.example' });
  assert.deepEqual([bare.a.perPage, bare.a.trackers, bare.tech.both], [null, [], []]);
});

test('background: overview, search in parts and cancelling', async () => {
  await kb.put('sites', site('a.example', GA, { sketchyScore: { score: 8, level: 'clean', ts: 1, breakdown: { libraries: 4 } } }));
  await kb.put('sites', { origin: 'https://b.example' }); // an old, nearly empty record
  await kb.putMany('endpoints', Array.from({ length: 20 }, (_, i) => ({ id: `e${i}`, origin: 'https://a.example', method: 'GET', template: `/api/${i}` })));
  await kb.put('findings', { id: 'f1', origin: 'https://a.example', type: 'sketchy:vulnerable-library', title: 'jQuery 1.0', vuln: { name: 'jQuery', version: '1.0' } });
  const { rows } = await handlers.getOverview();
  const [a, b] = ['https://a.example', 'https://b.example'].map((o) => rows.find((r) => r.origin === o));
  assert.deepEqual([a.recording, a.vulnerable, a.bytes > 500], [true, ['jQuery 1.0'], true]);
  assert.deepEqual([b.recording, b.vulnerable, b.requests], [false, null, 0]);

  const first = await handlers.searchAll({ q: '/api/', budget: -1 }); // no time left after the first site
  assert.deepEqual([first.searched, first.of], [1, 2]);
  const second = await handlers.searchAll({ q: '/api/', budget: -1 });
  assert.deepEqual([second.searched, second.total, second.sites[0].addresses.length], [2, 20, 5]);

  const [old, now] = await Promise.all([handlers.searchAll({ q: 'api' }), handlers.searchAll({ q: '/api/1' })]);
  assert.equal(old.cancelled, true);
  assert.equal(now.total, 11);
  await kb.put('endpoints', { id: 'e99', origin: 'https://a.example', method: 'GET', template: '/api/1/new' });
  assert.equal((await handlers.searchAll({ q: '/api/1' })).total, 12); // nothing stale
  assert.equal((await handlers.searchAll({ q: '' })).total, 0);
});
