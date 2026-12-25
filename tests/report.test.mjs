import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownReport } from '../lib/report.js';

const site = (o = {}) => ({ origin: 'https://shop.example', requestCount: 12, ...o });
const ep = (o = {}) => ({ id: 'e1', method: 'GET', template: '/api/items', category: 'api', hits: 5, sources: ['network'], statuses: { 200: 5 }, ...o });
const finding = (o = {}) => ({ id: 'f1', type: 'html-comment', severity: 'low', title: 'Title', detail: 'Detail', ...o });
const lines = (md) => md.split('\n');
const headings = (md) => lines(md).filter((l) => /^#{1,3} /.test(l));

test('an empty knowledge base still gives a valid report', () => {
  const md = markdownReport({});
  assert.match(md, /^# Sitelore report: unknown site\n/);
  assert.match(md, /0 requests · 0 endpoints · 0 findings/);
  assert.deepEqual(headings(md).slice(1), ['## Endpoints']);
});

test('endpoints are grouped by category and sorted by hits', () => {
  const md = markdownReport({ site: site(), endpoints: [
    ep({ template: '/api/rare', hits: 1 }), ep({ template: '/login', category: 'auth', method: 'POST', hits: 2, statuses: { 200: 1, 401: 1 } }), ep({ template: '/api/busy', hits: 90, sources: ['network', 'js'], ai: { purpose: 'Lists items' } }),
  ] });
  assert.ok(md.includes('### api (2)') && md.includes('### auth (1)'));
  assert.ok(md.indexOf('/api/busy') < md.indexOf('/api/rare'));
  assert.ok(md.includes('- `GET /api/busy` · 90 hits · 200 · via network, js\n  - Lists items'));
  assert.ok(md.includes('- `POST /login` · 2 hits · 200/401 · via network'));
});

test('hosts are listed busiest first, at most 50', () => {
  const hosts = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`h${i}.example`, { count: i, bytes: 0, thirdParty: i === 59, categories: { api: i } }]));
  const rows = lines(markdownReport({ site: site({ hosts }) })).filter((l) => /^\| h\d/.test(l));
  assert.equal(rows.length, 50);
  assert.match(rows[0], /^\| h59\.example \| 59 \|.*\| ✓ \| api \|$/);
  assert.match(rows[1], /^\| h58\.example .*\|  \| api \|$/);
});

test('findings are sorted worst first, unknown severities last', () => {
  const md = markdownReport({ site: site(), findings: ['info', 'odd', 'high', 'low', 'medium'].map((severity) => finding({ severity })) });
  assert.deepEqual([...md.matchAll(/^- \*\*\[(\w+)\]/gm)].map((m) => m[1]), ['high', 'medium', 'low', 'info', 'odd']);
});

test('history is newest first and leaves out the baseline', () => {
  const day = (d) => Date.UTC(2026, 0, d, 9, 30);
  const change = (title) => [{ severity: 'info', title }];
  const md = markdownReport({ site: site(), history: [{ ts: day(1), baseline: true, changes: change('first') }, { ts: day(2), changes: change('older') }, { ts: day(3), changes: change('newer') }] });
  assert.deepEqual(headings(md).filter((h) => /2026/.test(h)), ['### 2026-01-03 09:30', '### 2026-01-02 09:30']);
  assert.ok(!md.includes('first'));
});

test('feeds seen on several pages are listed once', () => {
  const feeds = [{ href: 'https://shop.example/rss' }];
  const md = markdownReport({ site: site(), pages: [{ feeds }, { feeds }, {}] });
  assert.equal(md.split('- https://shop.example/rss').length - 1, 1);
});

test('text captured from a page cannot break the layout of the report', () => {
  const md = markdownReport({ site: site(), findings: [finding({ title: 'HTML comment: a\n# Fake heading', detail: '<div#promo> one\n\n## Another\n<img src="https://t.example/x.png"> ![x](https://t.example/y.png)' })] });
  assert.deepEqual(headings(md).slice(1), ['## Endpoints', '## Findings']);
  assert.ok(!md.includes('<div') && !md.includes('<img'));
  assert.ok(md.includes('&lt;div#promo> one ## Another &lt;img'));
  assert.ok(md.includes('!\\[x](https://t.example/y.png)'));
});

test('evidence with backticks or line breaks stays in one code span', () => {
  const md = markdownReport({ site: site(), findings: [finding({ evidence: 'fetch(`/api/${id}`)\n  .then(ok)' }), finding({ evidence: 'plain' })] });
  assert.ok(md.includes('  - evidence: `` fetch(`/api/${id}`) .then(ok) ``\n'));
  assert.ok(md.includes('  - evidence: `plain`\n'));
});
