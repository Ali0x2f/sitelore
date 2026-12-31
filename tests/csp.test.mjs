import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsp, parseMetaCsp, sourcesFor, reviewCsp, sourceOf, policyFromTraffic } from '../lib/csp.js';

const keys = (...values) => reviewCsp(parseCsp(values)).map((w) => w.key);
const REST = "; object-src 'none'; base-uri 'none'";

test('a policy is split as CSP Level 3 says', () => {
  const [p] = parseCsp(["  Default-Src 'self'\thttps://a.example ;; IMG-SRC *;img-src 'none' ; made-up x;"]);
  assert.deepEqual([...p.directives], [['default-src', ["'self'", 'https://a.example']], ['img-src', ['*']], ['made-up', ['x']]]);
  assert.deepEqual([p.duplicate, p.unknown], [['img-src'], ['made-up']]);
  assert.equal(parseCsp(["default-src 'self', script-src 'none'", 'img-src *']).length, 3);
  for (const empty of [undefined, null, [], [''], [' ; ; '], [',,'], [null, 5]]) assert.equal(parseCsp(empty).length, 0);
  assert.equal(parseCsp("default-src 'self'").length, 1);
  assert.deepEqual(parseCsp(['constructor x'])[0].unknown, ['constructor']);
});

test('fallbacks', () => {
  const [p] = parseCsp(["default-src 'self'; script-src a.example; child-src c.example"]);
  assert.deepEqual(sourcesFor(p, 'script-src-elem'), ['a.example']);
  assert.deepEqual(sourcesFor(p, 'frame-src'), ['c.example']);
  assert.deepEqual(sourcesFor(p, 'object-src'), ["'self'"]);
  assert.equal(sourcesFor(p, 'base-uri'), null);
  assert.equal(sourcesFor(p, 'frame-ancestors'), null);
});

test('frame-ancestors in a meta tag does nothing', () => {
  assert.equal(parseMetaCsp(["frame-ancestors 'none'"]).length, 0);
  assert.equal(parseMetaCsp(["frame-ancestors 'none'; img-src *"])[0].directives.has('frame-ancestors'), false);
});

test('real weaknesses are found', () => {
  assert.deepEqual(keys(`script-src 'self'${REST}`), []);
  assert.deepEqual(keys("default-src 'none'"), ['base']);
  assert.deepEqual(keys(`img-src *${REST}`), ['scripts']);
  assert.deepEqual(keys(`script-src 'self' 'unsafe-inline'${REST}`), ['inline']);
  assert.deepEqual(keys(`default-src 'self' 'UNSAFE-INLINE'${REST}`), ['inline']);
  assert.deepEqual(keys(`script-src *${REST}`), ['hosts']);
  assert.deepEqual(keys(`script-src 'self' https: data:${REST}`), ['hosts', 'data']);
  assert.deepEqual(keys(`script-src 'self' 'unsafe-eval' https://cdn.jsdelivr.net${REST}`), ['eval', 'cdn']);
  assert.deepEqual(keys(`script-src https://cdn.jsdelivr.net/npm/vue@3.4.21/${REST}`), [], 'one exact path');
  assert.deepEqual(keys("script-src 'self'"), ['objects', 'base']);
  assert.deepEqual(keys(`script-src 'none'; script-src-elem *${REST}`), ['hosts']);
  assert.deepEqual(keys(`script-src *; script-src-elem 'self'; script-src-attr 'none'${REST}`), []);
});

test('a nonce, a hash or strict-dynamic switches unsafe-inline off, and strict-dynamic the hosts too', () => {
  assert.deepEqual(keys(`script-src 'unsafe-inline' 'nonce-r4nd0m+/='${REST}`), []);
  assert.deepEqual(keys(`script-src 'unsafe-inline' 'sha256-abc_-='${REST}`), []);
  assert.deepEqual(keys(`script-src 'strict-dynamic' 'nonce-abc' 'unsafe-inline' https: http: data:${REST}`), []);
  assert.deepEqual(keys(`script-src 'unsafe-inline' 'nonce-'${REST}`), ['inline'], 'an empty nonce is none');
  assert.deepEqual(keys(`script-src 'unsafe-inline' 'nonce-{{NONCE}}'${REST}`), ['inline'], 'a placeholder nobody filled in');
  assert.deepEqual(keys(`script-src 'nonce-abc'; script-src-attr 'unsafe-inline'${REST}`), ['inline'], 'event handlers have a list of their own');
});

test('with several policies something is only open if all of them allow it', () => {
  assert.deepEqual(keys("frame-ancestors 'self'", `script-src 'self'${REST}`), []);
  assert.deepEqual(keys("script-src 'self' 'unsafe-inline'", `img-src *${REST}`), ['inline'], 'the second one does not limit scripts at all');
  assert.deepEqual(keys(`script-src 'self' 'unsafe-inline'${REST}`, 'script-src *'), []);
});

test('slips in the syntax are named', () => {
  assert.deepEqual(keys(`script-src self unsafe-inline${REST}`), ['quotes']);
  assert.deepEqual(keys(`script-src 'self'${REST}; script-src *`), ['duplicate']);
  assert.deepEqual(keys(`script-src ‘self’${REST}`), ['scripts', 'ignored'], 'curly quotes: browsers skip the directive');
  assert.deepEqual(keys(`script-src 'self'${REST}; script-sources *`), ['unknown']);
  assert.deepEqual(reviewCsp([]), []);
});

// ---------------------------------------------------------------- from traffic
const origin = 'https://shop.example';
const req = (type, url, extra = {}) => ({ type, url, pageUrl: `${origin}/`, ...extra });
const build = (requests, more = {}) => policyFromTraffic({ origin, requests, ...more });
const get = (p, d) => p.directives.find(([k]) => k === d)?.[1];

test('what the pages loaded becomes a policy', () => {
  const p = build([
    req('main_frame', `${origin}/`), req('script', `${origin}/a.js`), req('script', 'https://js.example/x.js?token=1'), req('stylesheet', 'https://css.example:8443/a.css'), req('imageset', 'https://b.img.example/1'), req('image', 'https://a.img.example/1'),
    req('font', 'https://font.example/f'), req('xmlhttprequest', 'https://api.example/v1'), req('websocket', 'wss://shop.example/live'), req('beacon', 'https://api.example/b'), req('media', 'https://video.example/1.mp4'), req('sub_frame', 'https://pay.example/frame'),
    req('script', 'https://inside.example/x.js', { pageUrl: 'https://pay.example/frame' }), req('csp_report', 'https://report.example/'),
  ], { pages: [{ url: `${origin}/`, forms: [{ action: 'https://login.example/in' }, { action: {} }, { action: 'javascript:void(0)' }] }, { url: 'https://pay.example/frame', forms: [{ action: 'https://bank.example/' }] }],
    endpoints: [{ category: 'websocket', template: 'wss://chat.example/socket?v', examples: ['wss://chat.example/socket?v=1'] }, { category: 'api', template: '/api' }] });
  assert.equal(p.value, "default-src 'self'; script-src 'self' https://js.example; style-src 'self' https://css.example:8443; img-src 'self' https://a.img.example https://b.img.example; font-src 'self' https://font.example; "
    + "connect-src 'self' https://api.example wss://chat.example wss://shop.example; media-src 'self' https://video.example; frame-src 'self' https://pay.example; form-action 'self' https://login.example; object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
  assert.deepEqual([p.requests, p.pages], [11, 1]);
  assert.deepEqual(reviewCsp(parseCsp([p.value])), [], 'the result has none of the weaknesses it is meant to fix');
});

test('no traffic, old records and odd rows', () => {
  for (const p of [policyFromTraffic({ origin }), build([null, {}, { type: 'constructor', url: 'x', pageUrl: `${origin}/` }, req('script', undefined), req('image', 'data:image/png;base64,x')])]) {
    assert.equal(p.value, "default-src 'self'; form-action 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
  }
  assert.equal(policyFromTraffic({ origin }).requests, 0);
  assert.deepEqual(get(build([req('object', `${origin}/doc.pdf`)]), 'object-src'), ["'self'"]);
});

test('hostile host names cannot add anything to the policy', () => {
  const evil = ["https://a;script-src/", "https://a;base-uri/", "https://x'y.example/", 'https://a,b.example/', 'https://*.example/', 'https://$host.example/', 'https://a"b.example/', 'https://{env}.example/', 'https://[2001:db8::1]/', "https://'unsafe-inline'/", 'https://a`b.example/', 'https://a&b.example/'];
  const p = build(evil.map((u) => req('script', u)));
  assert.equal(p.value, "default-src 'self'; form-action 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
  assert.ok(p.skipped.length >= 8, p.skipped.join());
  for (const u of ['https://a.example/;script-src *', "https://a.example/\n'unsafe-inline'", 'https://a.example?;x', 'https://user:pa;ss@a.example/', 'https://A.EXAMPLE./x']) assert.equal(sourceOf(u, origin), 'https://a.example', u);
  assert.equal(sourceOf('https://bücher.example/', origin), 'https://xn--bcher-kva.example');
  for (const u of ['', null, undefined, 'blob:https://a.example/1', 'javascript:alert(1)', 'moz-extension://x/', 'https://']) assert.equal(sourceOf(u, origin), null);
});

test('schemes: an https page gets encrypted sources, an http page keeps what it used', () => {
  assert.equal(sourceOf('http://a.example/', origin), 'https://a.example');
  assert.equal(sourceOf('ws://a.example/', origin), 'wss://a.example');
  assert.equal(sourceOf('http://a.example:8080/', 'http://shop.example'), 'http://a.example:8080');
  assert.equal(sourceOf(`${origin}:443/x`, origin), "'self'");
  assert.equal(sourceOf('http://shop.example/x', origin), 'https://shop.example');
  assert.equal(sourceOf('https://a.example', 'nonsense'), null);
});

test('wildcards stand in for many subdomains only, and never for hosts anyone can rent', () => {
  const many = (site, count) => Array.from({ length: count }, (_, i) => req('image', `https://i${i}.${site}/x`));
  assert.deepEqual(get(build(many('cdn.example', 5)), 'img-src'), ["'self'", 'https://*.cdn.example']);
  assert.equal(get(build(many('cdn.example', 4)), 'img-src').length, 5);
  assert.deepEqual(get(build([...many('cdn.example', 5), req('image', 'https://cdn.example/x'), req('image', 'https://i1.cdn.example:444/x')]), 'img-src'), ["'self'", 'https://*.cdn.example', 'https://cdn.example', 'https://i1.cdn.example:444']);
  for (const shared of ['s3.amazonaws.com', 'cloudfront.net', 'github.io', 'myshopify.com', 'co.uk']) assert.doesNotMatch(build(many(shared, 9)).value, /\*/, shared);
  assert.doesNotMatch(build(Array.from({ length: 9 }, (_, i) => req('image', `https://10.0.0.${i}/x`))).value, /\*/);
});

test('trackers can be left out, everywhere they were used', () => {
  const t = { category: 'tracker', thirdParty: true };
  const requests = [req('script', 'https://js.example/a'), req('script', 'https://t.track.example/a', t), req('image', 'https://t.track.example/p.gif', { category: 'image', thirdParty: true }), req('ping', `${origin}/log`, { category: 'beacon', thirdParty: false}),
    ...Array.from({ length: 6 }, (_, i) => req('script', `https://s${i}.track.example/a`, { category: 'script', thirdParty: true }))];
  const all = build(requests);
  assert.deepEqual(all.trackers, [{ host: 't.track.example', uses: ['script-src', 'img-src'] }]);
  assert.deepEqual(get(all, 'script-src'), ["'self'", 'https://*.track.example', 'https://js.example']);
  const without = build(requests, { withTrackers: false });
  assert.deepEqual(without.trackers, all.trackers, 'still listed');
  assert.doesNotMatch(without.value, /t\.track|\*/, 'a wildcard would let it back in');
  assert.match(without.value, /https:\/\/s0\.track\.example/);
  assert.equal(get(without, 'img-src'), undefined);
});
