import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFromJS, normalizeCandidate, matchKey, parseRobots, parseSitemap } from '../lib/jsextract.js';

test('extracts API paths and template literals, skips assets and MIME types', () => {
  const src = 'fetch("/api/v1/users");const u=`/api/v1/users/${id}/orders`;x("/img/logo.png");t="application/json";a.get("https://api.example.com/v2/items");y="/admin/debug"';
  const vals = extractFromJS(src).endpoints.map((e) => e.value);
  assert.ok(vals.includes('/api/v1/users'));
  assert.ok(vals.includes('/api/v1/users/{var}/orders'));
  assert.ok(vals.includes('https://api.example.com/v2/items'));
  assert.ok(vals.includes('/admin/debug'));
  assert.ok(!vals.some((v) => v.includes('logo.png')));
  assert.equal(extractFromJS(src).endpoints.find((e) => e.value === '/admin/debug').interesting, true);
});

test('secrets are masked, source maps found', () => {
  const r = extractFromJS('var k="AKIAABCDEFGHIJKLMNOP";\n//# sourceMappingURL=main.js.map');
  assert.equal(r.secrets[0].type, 'AWS access key');
  assert.ok(!r.secrets[0].value.includes('ABCDEFGHIJKLMNOP'));
  assert.ok(!r.secrets[0].context.includes('AKIAABCDEFGHIJKLMNOP'));
  assert.equal(r.sourceMap, 'main.js.map');
});

test('candidate normalisation and match keys', () => {
  assert.equal(normalizeCandidate('api/v1/x'), '/api/v1/x');
  assert.equal(normalizeCandidate('/'), null);
  assert.equal(normalizeCandidate('text/html'), null);
  assert.equal(matchKey('/api/users/{id}?page'), matchKey('/api/users/{var}/'));
});

test('robots and sitemap parsing', () => {
  const r = parseRobots('User-agent: *\nDisallow: /admin/\nDisallow: /\nSitemap: https://x.com/sm.xml');
  assert.deepEqual(r.disallow, ['/admin/']);
  assert.deepEqual(r.sitemaps, ['https://x.com/sm.xml']);
  assert.deepEqual(parseSitemap('<urlset><url><loc>https://x.com/a</loc></url></urlset>').locs, ['https://x.com/a']);
});
