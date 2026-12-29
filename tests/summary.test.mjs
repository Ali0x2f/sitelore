import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { summarize, summaryMarkdown, groupFindings, companiesOf, listOf } from '../lib/summary.js';
import { FINDING_INFO, findingInfo } from '../lib/findings.js';

const site = (o = {}) => ({ origin: 'https://shop.example', requestCount: 120, tech: { 'Next.js': { cats: ['JavaScript frameworks'], version: '14.2' }, Nginx: { kind: 'server' } },
  hosts: { 'shop.example': { count: 90, thirdParty: false, categories: {} }, 'www.google-analytics.com': { count: 6, thirdParty: true, categories: { beacon: 6 } }, 'static.hotjar.com': { count: 2, thirdParty: true, categories: { tracker: 2 } }, 'script.hotjar.com': { count: 1, thirdParty: true, categories: { script: 1 } }, 'cdn.foo.example': { count: 3, thirdParty: true, categories: { image: 3 } } },
  sketchyScore: { score: 40, level: 'sketchy', breakdown: { input: 10, fingerprinting: 30, code: 0 } }, ...o });
const ep = (o) => ({ id: 'e1', method: 'GET', template: '/api/items', category: 'api', hits: 5, sources: ['network'], statuses: { 200: 5 }, lastStatus: 200, firstSeen: 1, ...o });

test('verdict follows the risk score and says why', () => {
  const s = summarize({ site: site(), endpoints: [ep()] });
  assert.equal(s.verdict.level, 'warn');
  assert.match(s.verdict.text, /recognising your device and recording what you do/);
  assert.doesNotMatch(s.verdict.text, /hides what it does/);
});

test('little or no data never reads as a clean bill of health', () => {
  assert.equal(summarize({}).verdict.level, 'none');
  assert.equal(summarize({ site: site({ requestCount: 1 }), endpoints: [ep()] }).verdict.level, 'none');
  assert.equal(summarize({ site: site({ sketchyScore: null }), endpoints: [ep()] }).verdict.level, 'none');
});

test('a clean score with a serious finding is not "nothing worrying"', () => {
  const clean = { score: 0, level: 'clean', breakdown: {} };
  const high = [{ id: 'a', type: 'secret', severity: 'high', title: 'AWS access key in app.js' }];
  assert.equal(summarize({ site: site({ sketchyScore: clean }), endpoints: [ep()] }).verdict.level, 'ok');
  assert.equal(summarize({ site: site({ sketchyScore: clean }), endpoints: [ep()], findings: high }).verdict.level, 'note');
});

test('findings are grouped by type, worst first, background facts apart', () => {
  const f = [{ id: '1', type: 'trackers', severity: 'info', title: 't' }, { id: '2', type: 'js-endpoint', severity: 'low', title: 'a' }, { id: '3', type: 'js-endpoint', severity: 'medium', title: 'b' }, { id: '4', type: 'sketchy:pii-leak', source: 'sketchy', severity: 'high', title: 'c' }];
  const g = groupFindings(f);
  assert.deepEqual(g.map((x) => [x.type, x.severity, x.count]), [['sketchy:pii-leak', 'high', 1], ['js-endpoint', 'medium', 2], ['trackers', 'info', 1]]);
  assert.equal(g[1].title, '2 addresses in the site’s code that no page used');
  assert.equal(g[0].items.length, g[0].count);
  const s = summarize({ site: site(), endpoints: [ep()], findings: f });
  assert.equal(s.notable.length, 2);
  assert.equal(s.info.length, 1);
});

test('hosts fold into companies', () => {
  const c = companiesOf(site());
  assert.deepEqual(c.map((x) => [x.name, x.tracker, x.requests]), [['Google Analytics', true, 6], ['Hotjar', true, 3], ['foo.example', false, 3]]);
});

test('login data that scripts can read is flagged, HttpOnly cookies are not', () => {
  const entries = [{ id: '1', area: 'cookie', key: 'sid', kind: 'session-id', httpOnly: true }, { id: '2', area: 'local', key: 'token', kind: 'auth-token' }, { id: '3', area: 'cookie', key: 'old', kind: 'tracking-id', present: false }];
  const t = summarize({ site: site(), endpoints: [ep()], storage: { entries } }).topics.find((x) => x.id === 'storage');
  assert.equal(t.headline, '1 cookie and 1 other saved item. Scripts can read login data');
  assert.equal(t.lines.find((l) => l.flag).text, 'token');
});

test('a new check is suggested when something new was seen since the last one', () => {
  assert.equal(summarize({ site: site(), endpoints: [ep()] }).needsCheck, true);
  assert.equal(summarize({ site: site({ lastCheck: 10 }), endpoints: [ep()] }).needsCheck, false);
  assert.equal(summarize({ site: site({ lastCheck: 10 }), endpoints: [ep({ firstSeen: 20 })] }).needsCheck, true);
});

test('every finding type the code can produce has a plain-language entry', () => {
  const src = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
  const types = new Set();
  for (const m of src('../background/discover.js').matchAll(/finding\(origin, '\w+', '([\w-]+)'/g)) types.add(m[1]);
  for (const m of src('../lib/sketchy.js').matchAll(/f\(origin, '([\w-]+)'/g)) types.add(`sketchy:${m[1]}`);
  for (const m of src('../lib/storage.js').matchAll(/ f\('([\w-]+)'/g)) types.add(`storage:${m[1]}`);
  assert.ok(types.size > 40, String(types.size));
  assert.deepEqual([...types].filter((t) => !FINDING_INFO[t]), []);
  assert.equal(findingInfo('brand-new_type').name, 'Brand new type');
});

test('the report reads as text and lists', () => {
  const md = summaryMarkdown(summarize({ site: site(), endpoints: [ep()], findings: [{ id: '4', type: 'sketchy:pii-leak', severity: 'high', title: 'Personal data sent to ads.example' }] }), { now: 0 });
  assert.match(md, /^# shop\.example in plain words/);
  assert.match(md, /Risk score: 40 of 100/);
  assert.match(md, /- Personal data sent to ads\.example/);
  assert.doesNotMatch(md, /undefined|null|NaN|\[object/);
});

test('lists read naturally', () => {
  assert.equal(listOf(['a']), 'a');
  assert.equal(listOf(['a', 'b']), 'a and b');
  assert.equal(listOf(['a', 'b', 'c', 'd', 'e']), 'a, b, c and 2 more');
});
