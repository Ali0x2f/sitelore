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

test('live-site filters: static files, junk strings, third-party APIs, categories, interesting paths', async () => {
  const { STATIC_FILE, PREPROD_HOST, junkPath, thirdPartyApi, guessCategory, isInterestingPath } = await import('../lib/jsextract.js');
  assert.ok(STATIC_FILE.test('/cdn/shopifycloud/checkout-web/assets/c1/bcb24314.DSvDSJYQ.js'));
  assert.ok(STATIC_FILE.test('/assets/cube-transformed.glb'));
  assert.ok(!STATIC_FILE.test('/api/v2/products'));
  for (const p of ['/%7D,%7Bbegin:/@', '/a/b/c', '/{id}/{id}', '//cdn', '/', '/123', '/0:00']) assert.ok(junkPath(p), p);
  for (const p of ['/users/@me', '/api/v1/ping', '/a']) assert.ok(!junkPath(p), p);
  assert.ok(thirdPartyApi(new URL('https://api.permutive.app/ctx/v1/segment')));
  assert.ok(thirdPartyApi(new URL('https://example.net/graphql')));
  assert.ok(!thirdPartyApi(new URL('https://github.com/zloirock/core-js/blob/v3.40.0/LICENSE')));
  assert.ok(!thirdPartyApi(new URL('https://spec.openapis.org/oas/3.1/dialect/base')));
  assert.ok(PREPROD_HOST.test('federated-id.stage.api.bbc.co.uk') && PREPROD_HOST.test('api-staging.example.com') && !PREPROD_HOST.test('www.testudo.com'));
  assert.equal(guessCategory('/w/index.php?title=Special:Search'), 'api');
  assert.equal(guessCategory('/wiki/Special:Random'), 'document');
  assert.equal(guessCategory('/api/v1/whoami'), 'api');
  assert.equal(guessCategory('/firefox/landing/tech/'), 'document');
  assert.ok(!isInterestingPath('/box/supernav-python-downloads/'));
  assert.ok(!isInterestingPath('https://console.python.org/'));
  assert.ok(isInterestingPath('https://x.org/admin/users') && isInterestingPath('/.env') && isInterestingPath('/api/debug?x=1'));
});
