import test from 'node:test';
import assert from 'node:assert/strict';
import { keepHeaders, noteSecurity, parseHsts, parseFrameOptions, isNosniff, parseReferrer, parsePermissions, securityReport, wantedSettings, serverSettings, guessServer, securityMarkdown, groupBySite, SERVERS } from '../lib/security.js';

const origin = 'https://shop.example';
const list = (headers) => Object.entries(headers).flatMap(([name, v]) => [v].flat().map((value) => ({ name, value })));
/** The check with this id for a page that sent these headers. */
const check = (id, headers, more = {}) => securityReport({ origin, ...more, site: { headerCheck: { url: `${origin}/`, ts: 1, headers: keepHeaders(list(headers)) }, ...more.site } }).checks.find((c) => c.id === id);
const seen = (c) => c.seen.map((x) => x.code ?? x).join('\n');
const fix = (c) => c.fix.map((x) => x.code ?? x).join('\n');

// ---------------------------------------------------------------- recording
test('security headers are kept complete, every one of them, and nothing else', () => {
  const csp = `default-src 'self'; script-src ${Array.from({ length: 100 }, (_, i) => `https://h${i}.example`).join(' ')}`;
  const h = keepHeaders([{ name: 'Content-Security-Policy', value: csp }, { name: 'content-security-policy', value: "frame-ancestors 'none'" }, { name: 'Set-Cookie', value: 'sid=secret' }, { name: 'X-Frame-Options' }, null, {}]);
  assert.deepEqual(h, { 'content-security-policy': [csp, "frame-ancestors 'none'"], 'x-frame-options': [''] });
  assert.equal(keepHeaders([{ name: 'Server', value: 'x'.repeat(1e6) }]).server[0].length, 16384);
  assert.equal(keepHeaders(Array.from({ length: 50 }, () => ({ name: 'Server', value: 'a' }))).server.length, 6);
  assert.deepEqual(keepHeaders(undefined), {});
  assert.deepEqual(keepHeaders([{ name: 'constructor', value: 'x' }]), {});
});

test('only pages that loaded count as the last page', () => {
  const page = (extra) => ({ type: 'main_frame', url: `${origin}/a?token=abc`, status: 200, contentType: 'text/html; charset=utf-8', secHeaders: { server: ['x'] }, ...extra });
  const note = (rec, third) => { const s = {}; noteSecurity(s, rec, third); return s.headerCheck; };
  assert.equal(note(page()).url, `${origin}/a?token=REDACTED`);
  for (const [why, rec, third] of [['redirect', page({ status: 301 })], ['hop', page({ isHop: true })], ['304', page({ status: 304 })], ['error page', page({ status: 503 })], ['download', page({ contentType: 'application/pdf' })], ['no answer', page({ status: undefined })], ['old record', page({ secHeaders: undefined })], ['other site', page(), true]]) {
    assert.equal(note(rec, third), undefined, why);
  }
});

test('answers readable with a login are kept per address, and forgotten once fixed', () => {
  const s = {};
  const answer = (path, allow, cred = 'true') => noteSecurity(s, { type: 'xmlhttprequest', url: origin + path, status: 200, resHeaders: { 'access-control-allow-origin': allow, 'access-control-allow-credentials': cred } }, false);
  answer('/api/me?session=1', 'null');
  answer('/api/me', 'https://a.example');
  answer('/api/public', '*', null);
  answer('/api/odd', '*', 'TRUE'); // not the exact word: browsers do not accept it
  assert.deepEqual(s.cors, [{ url: `${origin}/api/me`, allow: 'https://a.example' }]);
  noteSecurity(s, { type: 'xmlhttprequest', url: `${origin}/api/me?x=2`, resHeaders: {} }, false);
  assert.deepEqual(s.cors, []);
  for (let i = 0; i < 50; i++) answer(`/${i}`, 'null');
  assert.equal(s.cors.length, 20);
  noteSecurity(s, { type: 'image', url: 'x' }, false); // no headers at all
});

// ---------------------------------------------------------------- single headers
test('Strict-Transport-Security is read as RFC 6797 says', () => {
  const p = (...v) => { const r = parseHsts(v); return r && [r.valid, r.maxAge, r.includeSubDomains, r.preload]; };
  assert.equal(parseHsts([]), null);
  assert.equal(parseHsts(undefined), null);
  assert.deepEqual(p('max-age=31536000; includeSubDomains; preload'), [true, 31536000, true, true]);
  assert.deepEqual(p('MAX-AGE="600" ;INCLUDESUBDOMAINS;'), [true, 600, true, false]);
  assert.deepEqual(p('max-age=0'), [true, 0, false, false]);
  assert.deepEqual(p('max-age=600; future=1'), [true, 600, false, false]);
  for (const bad of ['includeSubDomains', 'max-age', 'max-age=', 'max-age=-1', 'max-age=1y', 'max-age=1; max-age=2', '', 'max-age: 600', "max-age='600'"]) assert.equal(p(bad)[0], false, bad);
  // a second header does not count, whether the browser joined them or not
  assert.deepEqual(p('max-age=600', 'max-age=0'), [true, 600, false, false]);
  assert.deepEqual(p('max-age=600, max-age=0; includeSubDomains'), [true, 600, false, false]);
  assert.equal(parseHsts(['max-age=1', 'max-age=1']).repeated, true);
});

test('X-Frame-Options is read as the HTML standard says', () => {
  const p = (...v) => parseFrameOptions(v);
  assert.equal(p(), null);
  assert.equal(p('DENY'), 'blocked');
  assert.equal(p(' SameOrigin '), 'same');
  assert.equal(p('SAMEORIGIN', 'sameorigin'), 'same');
  assert.equal(p('SAMEORIGIN, SAMEORIGIN'), 'same');
  assert.equal(p('DENY', 'SAMEORIGIN'), 'blocked');
  assert.equal(p('SAMEORIGIN, nonsense'), 'blocked');
  assert.equal(p('ALLOWALL'), 'open');
  assert.equal(p('ALLOW-FROM https://a.example'), 'invalid');
  assert.equal(p(''), 'invalid');
  assert.equal(p('constructor'), 'invalid');
  assert.equal(p('"DENY"'), 'invalid');
});

test('X-Content-Type-Options and Referrer-Policy', () => {
  assert.equal(isNosniff(['NoSniff']), true);
  assert.equal(isNosniff(['nosniff, foo']), true);
  assert.equal(isNosniff(['foo', 'nosniff']), false);
  assert.equal(isNosniff([]), false);
  assert.equal(parseReferrer(['no-referrer, strict-origin-when-cross-origin']), 'strict-origin-when-cross-origin');
  assert.equal(parseReferrer(['origin', 'made-up']), 'origin'); // unknown values are skipped: that is how fallbacks work
  assert.equal(parseReferrer(['UNSAFE-URL']), 'unsafe-url');
  assert.equal(parseReferrer(['strict_origin']), '');
  assert.equal(parseReferrer(undefined), '');
});

test('Permissions-Policy is a structured header: one mistake drops it all', () => {
  const p = (...v) => { const r = parsePermissions(v); return r && { ...r }; };
  assert.deepEqual(p('camera=(), microphone=(self "https://a.example"), geolocation=*'), { camera: [], microphone: ['self', '"https://a.example"'], geolocation: ['*'] });
  assert.deepEqual(p('camera=()', 'usb=self'), { camera: [], usb: ['self'] });
  assert.deepEqual(p('interest-cohort=(),autoplay=(self);report-to=main'), { 'interest-cohort': [], autoplay: ['self'] });
  assert.deepEqual(p('fullscreen=( self )'), { fullscreen: ['self'] });
  for (const bad of ["camera 'none'", "camera 'none'; microphone 'none'", 'camera=(),', 'camera=(', 'camera=();microphone=() geolocation=()', 'Camera=()', "camera=('none')x", '']) assert.equal(p(bad), null, bad);
  assert.equal(parsePermissions(undefined), null);
  const start = Date.now();
  parsePermissions([`camera=(${'a '.repeat(8000)}`]);
  parsePermissions([`camera=(${'a;b'.repeat(5000)}`]);
  assert.ok(Date.now() - start < 1000, 'long broken values are refused quickly');
});

// ---------------------------------------------------------------- the checks
test('a site from an older version is told to reload, not that headers are missing', () => {
  const r = securityReport({ origin, site: { securityHeaders: { 'x-frame-options': null }, requestCount: 9 }, requests: [{ type: 'main_frame', url: `${origin}/`, pageUrl: `${origin}/` }] });
  for (const id of ['hsts', 'csp', 'framing', 'nosniff', 'referrer', 'permissions', 'versions', 'cors', 'integrity', 'cookies']) {
    const c = r.checks.find((x) => x.id === id);
    assert.equal(c.result, 'unseen', id);
    assert.match(seen(c), /Reload the site while recording/);
  }
  assert.equal(r.title, '1 of 1 check passes');
  assert.deepEqual(wantedSettings(r.checks, 'x'), { headers: [], hide: [] });
});

test('nothing recorded, and garbage from an imported file, do not break the report', () => {
  assert.equal(securityReport({ origin }).title, 'Nothing to check yet');
  assert.equal(securityReport({ origin: 'http://shop.example' }).title, 'Nothing to check yet');
  for (const bad of [null, 'x', 7, [], {}, { headers: null }, { headers: { server: 'text', 'x-frame-options': [null, 3], 'content-security-policy': {} } }]) {
    const r = securityReport({ origin, site: { headerCheck: bad, cors: [null, 3, {}, { allow: '%%', url: null }], tech: { constructor: { version: 1 }, jQuery: null } }, storage: [null, { area: 'cookie', kind: 'session-id' }, { area: 'local', kind: 'auth-token', scope: 3 }], findings: [null, { type: 'sketchy:vulnerable-library' }, { type: 'source-map' }],
      requests: [null, {}, { url: 'http://[', pageUrl: 3 }], pages: [null, { security: 'x' }, { url: `${origin}/`, security: { csp: 'x', noIntegrity: [3, 'nope'], referrer: 5 } }] });
    assert.ok(r.checks.length >= 14);
    assert.ok(securityMarkdown(r, { origin }).length);
  }
});

test('encryption: unencrypted requests fail until a later load of the page no longer has them', () => {
  const page = `${origin}/`;
  const load = (ts) => ({ type: 'main_frame', url: page, pageUrl: page, ts, duration: 50, status: 200 });
  const img = { type: 'image', url: 'http://img.example/a.png?token=1', pageUrl: page, ts: 1100, duration: 10, status: 200 };
  const run = (requests, o = origin) => securityReport({ origin: o, requests }).checks.find((c) => c.id === 'https');
  assert.deepEqual([run([load(1000), img]).result, run([load(1000), img]).severity], ['fail', 'medium']);
  assert.equal(run([load(1000), { ...img, type: 'script' }]).severity, 'high');
  assert.doesNotMatch(seen(run([load(1000), img])), /token/);
  assert.equal(run([load(1000), img, load(5000)]).result, 'pass');
  assert.equal(run([load(1000), { ...img, url: 'http://localhost:3000/x' }]).result, 'pass');
  assert.equal(run([load(1000), { ...img, pageUrl: 'https://frame.example/' }]).result, 'pass', 'a frame of another site');
  assert.equal(run([load(1000), { ...img, status: 307, url: 'http://img.example/a.png', redirects: [{ to: 'https://img.example/a.png', status: 307 }] }]).result, 'pass', 'upgraded by the browser');
  assert.equal(run([load(1000), { ...img, status: 301, url: 'http://img.example/a.png', redirects: [{ to: 'https://img.example/a.png', status: 301 }] }]).result, 'fail', 'the first request was sent in the clear');
  assert.deepEqual([run([], 'http://shop.example').result, run([], 'http://localhost:3000').result], ['fail', 'na']);
});

test('Strict-Transport-Security: results and the value to send', () => {
  const run = (v, o) => { const c = check('hsts', v === undefined ? {} : { 'Strict-Transport-Security': v }, o ? { origin: o } : {}); return [c.result, c.severity, c.set?.[0].value]; };
  const good = 'max-age=31536000; includeSubDomains';
  assert.deepEqual(run(undefined), ['fail', 'medium', good]);
  assert.deepEqual(run('max-age=0'), ['fail', 'medium', good]);
  assert.deepEqual(run('max-age=31536000 includeSubDomains'), ['fail', 'medium', good]);
  assert.deepEqual(run('max-age=300; includeSubDomains'), ['better', 'medium', good]);
  assert.deepEqual(run('max-age=63072000; preload'), ['better', 'low', 'max-age=63072000; includeSubDomains; preload']);
  assert.deepEqual(run(good), ['pass', null, undefined]);
  assert.equal(run(undefined, 'http://shop.example')[0], 'na');
  assert.equal(run(undefined, 'https://192.168.1.4')[0], 'na');
});

test('framing: frame-ancestors overrides X-Frame-Options, and only counts in an enforced header', () => {
  const run = (h, more) => check('framing', h, more).result;
  assert.equal(run({}), 'fail');
  assert.equal(run({ 'X-Frame-Options': 'sameorigin' }), 'pass');
  assert.equal(run({ 'X-Frame-Options': 'ALLOW-FROM https://a.example' }), 'fail');
  assert.equal(run({ 'Content-Security-Policy': "frame-ancestors 'none'" }), 'pass');
  assert.equal(run({ 'Content-Security-Policy': 'frame-ancestors *', 'X-Frame-Options': 'DENY' }), 'fail');
  assert.equal(run({ 'Content-Security-Policy': "frame-ancestors https:, frame-ancestors 'self'" }), 'pass', 'every policy applies');
  assert.equal(run({ 'Content-Security-Policy': "default-src 'none'" }), 'fail', 'default-src is no fallback here');
  assert.equal(run({ 'Content-Security-Policy-Report-Only': "frame-ancestors 'none'" }), 'fail');
  const meta = check('framing', {}, { pages: [{ url: `${origin}/`, security: { csp: ["frame-ancestors 'none'"] } }] });
  assert.equal(meta.result, 'fail');
  assert.match(seen(meta), /<meta> tag, where browsers ignore it/);
  assert.equal(check('framing', { 'Content-Security-Policy': 'frame-ancestors *' }).set, undefined, 'the policy has to change, not X-Frame-Options');
});

test('content security policy: missing, on trial, in the page, weak, good', () => {
  const run = (h, more) => { const c = check('csp', h, more); return [c.result, c.severity]; };
  assert.deepEqual(run({}), ['fail', 'medium']);
  assert.deepEqual(run({ 'Content-Security-Policy': '' }), ['fail', 'medium']);
  assert.deepEqual(run({ 'Content-Security-Policy-Report-Only': "default-src 'none'" }), ['better', 'medium']);
  assert.deepEqual(run({ 'Content-Security-Policy': 'upgrade-insecure-requests' }), ['better', 'medium']);
  assert.deepEqual(run({ 'Content-Security-Policy': "default-src 'self'" }), ['better', 'low']);
  assert.deepEqual(run({ 'Content-Security-Policy': "default-src 'self'; base-uri 'none'" }), ['pass', null]);
  const page = (url) => ({ url, ts: 1, security: { csp: ["default-src 'self'; base-uri 'none'"] } });
  assert.deepEqual(run({}, { pages: [page(`${origin}/`)] }), ['pass', null]);
  assert.deepEqual(run({}, { pages: [page('https://frame.example/')] }), ['fail', 'medium'], 'the policy of a frame is not the policy of the site');
  const cut = check('csp', { 'Content-Security-Policy': `script-src 'self' ${'https://a.example '.repeat(2000)}` });
  assert.doesNotMatch(seen(cut), /missing/);
  assert.match(seen(cut), /Only the beginning was judged/);
});

test('the small headers are minor, and invalid values are named', () => {
  assert.deepEqual([check('nosniff', {}).result, check('nosniff', {}).severity], ['fail', 'low']);
  assert.equal(check('nosniff', { 'X-Content-Type-Options': 'nosniff' }).result, 'pass');
  assert.deepEqual([check('permissions', {}).result, check('permissions', {}).severity], ['better', 'low']);
  assert.match(seen(check('permissions', { 'Permissions-Policy': "camera 'none'" })), /cannot read this value/);
  assert.match(seen(check('permissions', { 'Feature-Policy': "camera 'none'" })), /old name/);
  assert.match(seen(check('permissions', { 'Permissions-Policy': 'camera=*' })), /every frame: camera/);
  assert.equal(check('permissions', { 'Permissions-Policy': 'geolocation=(self)' }).result, 'pass');
  assert.deepEqual([check('referrer', {}).result, check('referrer', {}).severity], ['better', 'low']);
  assert.equal(check('referrer', { 'Referrer-Policy': 'unsafe-url' }).result, 'fail');
  assert.equal(check('referrer', { 'Referrer-Policy': 'same-origin' }).result, 'pass');
  assert.equal(check('referrer', { 'Referrer-Policy': 'same-origin' }, { pages: [{ url: `${origin}/`, security: { referrer: 'unsafe-url' } }] }).result, 'fail', 'the page overrides the header');
  const v = check('versions', { Server: 'Apache/2.4.57 (Debian)', 'X-Powered-By': 'PHP/8.1.2' });
  assert.deepEqual([v.result, v.severity, v.hide], ['better', 'low', ['Server', 'X-Powered-By']]);
  assert.match(fix(v), /expose_php/);
  assert.equal(check('versions', { Server: 'cloudflare' }).result, 'pass');
});

test('login cookies', () => {
  const cookie = (o) => ({ area: 'cookie', kind: 'session-id', key: 'sid', httpOnly: true, secure: true, sameSite: 'lax', hostOnly: true, path: '/', value: 'topsecret', ...o });
  const run = (...storage) => securityReport({ origin, site: { storageStats: {} }, storage }).checks.find((c) => c.id === 'cookies');
  assert.equal(run(cookie()).result, 'pass');
  assert.match(fix(run(cookie())), /__Host-sid/);
  assert.equal(run(cookie({ key: '__Host-sid' })).fix.length, 0);
  assert.equal(run(cookie({ hostOnly: false })).fix.length, 0, 'the prefix would break a cookie shared with subdomains');
  assert.equal(run(cookie({ httpOnly: false })).result, 'fail');
  assert.equal(run(cookie({ secure: false })).result, 'fail');
  assert.deepEqual([run(cookie({ sameSite: 'no_restriction' })).result, run(cookie({ sameSite: undefined })).result], ['better', 'better']);
  assert.equal(run(cookie({ httpOnly: false, thirdParty: true }), cookie({ httpOnly: false, present: false }), cookie({ kind: 'csrf', httpOnly: false })).result, 'na');
  assert.equal(run().result, 'na');
  const hostile = run(cookie({ key: 'x"; evil\n', httpOnly: false }));
  assert.match(fix(hostile), /Set-Cookie: session=…/);
  assert.doesNotMatch(JSON.stringify(run(cookie({ httpOnly: false }))), /topsecret/);
});

test('logins in web storage', () => {
  const entry = (o) => ({ area: 'local', kind: 'auth-token', key: 'access_token', scope: origin, value: 'topsecret', ...o });
  const run = (...storage) => securityReport({ origin, site: { storageStats: {} }, storage }).checks.find((c) => c.id === 'tokens').result;
  assert.equal(run(entry()), 'fail');
  assert.equal(run(entry({ area: 'session' })), 'better');
  assert.equal(run(entry({ jwt: { expired: true } })), 'pass');
  assert.equal(run(entry({ kind: 'csrf' })), 'pass');
  assert.equal(run(entry({ scope: 'https://frame.example' })), 'pass');
  assert.equal(run(entry({ scope: 'https://www.shop.example' })), 'fail');
  assert.equal(run(entry({ present: false }), { area: 'local', kind: 'app-state', key: 'x' }), 'pass');
});

test('libraries, source maps and scripts from others', () => {
  const run = (id, more) => securityReport({ origin, ...more }).checks.find((c) => c.id === id);
  const lib = (severity, fixed) => ({ type: 'sketchy:vulnerable-library', vuln: { name: 'jQuery', version: '1.8.0', severity, fixed, count: 1 } });
  assert.equal(run('libraries', { findings: [lib('critical', '3.5.0')] }).result, 'fail');
  assert.match(seen(run('libraries', { findings: [lib('low', '3.5.0')] })), /1 known vulnerability, the worst rated low/);
  assert.match(fix(run('libraries', { findings: [lib('low', '')] })), /no fix/);
  assert.equal(run('libraries', { site: { tech: { jQuery: { version: '9.9.9' } } } }).result, 'unseen', 'not looked up yet');
  assert.equal(run('libraries', { site: { tech: { jQuery: { version: '9.9.9' } }, sketchyScore: {} } }).result, 'pass');
  assert.equal(run('libraries', { site: { tech: { nginx: { version: '1.0' } }, sketchyScore: {} } }).result, 'unseen', 'servers are not on the list');

  assert.equal(run('sourcemaps', {}).result, 'unseen');
  assert.equal(run('sourcemaps', { site: { lastCheck: 5 } }).result, 'pass');
  assert.equal(run('sourcemaps', { findings: [{ type: 'source-map', evidence: `${origin}/a.js.map` }] }).result, 'better');

  const scripts = (noIntegrity, integrity = []) => ({ pages: [{ url: `${origin}/`, security: { noIntegrity, integrity } }] });
  const c = run('integrity', scripts(['https://cdn.jsdelivr.net/npm/vue@3.4.21/dist/vue.global.js?a="><script>']));
  assert.equal(c.result, 'better');
  assert.doesNotMatch(fix(c), /"><script>/);
  assert.equal(run('integrity', scripts(['https://www.googletagmanager.com/gtag/js'])).result, 'na');
  assert.equal(run('integrity', scripts(['https://cdn.shop.example/1.2.3/a.js'])).result, 'na', 'the site’s own host');
  assert.equal(run('integrity', scripts([], ['https://code.jquery.com/jquery-3.7.1.min.js'])).result, 'pass');
});

test('answers that other sites may read', () => {
  const run = (cors) => check('cors', {}, { site: { cors } });
  const c = (allow) => ({ url: `${origin}/api/it's`, allow });
  assert.equal(run(undefined).result, 'pass');
  assert.deepEqual([run([c('null')]).result, run([c('null')]).severity], ['fail', 'high']);
  assert.equal(run([c('https://partner.example')]).result, 'better');
  assert.equal(run([c('*')]).severity, 'low');
  assert.equal(run([c(origin), c('https://www.shop.example')]).result, 'pass');
  assert.match(seen(run([c(origin)])), /cannot see what happens when another site asks/);
  assert.match(seen(run([c(origin)])), /'https:\/\/shop\.example\/api\/it'\\''s'/, 'quoted for the shell');
});

test('the count and the sentence for visitors', () => {
  const good = { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains', 'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'self'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Permissions-Policy': 'camera=()' };
  const report = (headers, more = {}) => securityReport({ origin, ...more, site: { storageStats: {}, lastCheck: 1, headerCheck: { url: origin, headers: keepHeaders(list(headers)) } } });
  const r = report(good);
  assert.equal(r.passed, r.counted);
  assert.equal(report({}).visitor, 'Your connection is encrypted. The site does not protect itself against being shown inside another page.');
  assert.match(securityReport({ origin: 'http://shop.example' }).visitor, /not encrypted/);
  assert.deepEqual(r.checks.map((c) => c.result), [...r.checks.map((c) => c.result)].sort((a, b) => ['fail', 'better', 'unseen', 'pass', 'na'].indexOf(a) - ['fail', 'better', 'unseen', 'pass', 'na'].indexOf(b)));
});

// ---------------------------------------------------------------- settings to copy
const wantedOf = (headers, policy = "default-src 'self'; script-src 'self' https://cdn.example; object-src 'none'") => wantedSettings(securityReport({ origin, site: { headerCheck: { headers: keepHeaders(list(headers)) } } }).checks, policy);

test('settings only name what is missing or weak', () => {
  const w = wantedOf({ 'Strict-Transport-Security': 'max-age=60', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', Server: 'nginx/1.25.3', 'Content-Security-Policy': "default-src 'self'" });
  assert.deepEqual(w.headers.map((x) => [x.name, x.replace]), [['Strict-Transport-Security', true], ['Permissions-Policy', false]]);
  assert.deepEqual(w.hide, ['Server']);
  for (const s of Object.keys(SERVERS)) assert.equal(serverSettings(s, { headers: [], hide: [] }), '');
  assert.equal(serverSettings('made-up', w), '');
});

test('nginx: always, quotes, and weak headers of the app are hidden first', () => {
  const t = serverSettings('nginx', wantedOf({ 'X-Frame-Options': 'ALLOWALL', Server: 'nginx/1.2.3', 'X-Powered-By': 'PHP/8.1' }));
  assert.match(t, /^add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;$/m);
  assert.match(t, /^add_header Content-Security-Policy-Report-Only "default-src 'self'; script-src 'self' https:\/\/cdn\.example; object-src 'none'" always;$/m);
  assert.match(t, /^proxy_hide_header X-Frame-Options;$/m);
  assert.match(t, /^proxy_hide_header X-Powered-By;$/m);
  assert.match(t, /^server_tokens off;$/m);
  assert.doesNotMatch(t, /proxy_hide_header (Strict|Server)/);
  assert.ok(t.split('\n').every((l) => /^#|;$/.test(l)));
});

test('Apache, Caddy and _headers', () => {
  const w = wantedOf({ 'X-Frame-Options': 'ALLOWALL', Server: 'Apache/2.4.1', 'X-Powered-By': 'PHP/8.1' });
  const apache = serverSettings('apache', w);
  assert.match(apache, /^Header onsuccess unset X-Frame-Options$/m);
  assert.match(apache, /^Header always set X-Frame-Options "SAMEORIGIN"$/m);
  assert.match(apache, /^ServerTokens Prod$/m);
  const caddy = serverSettings('caddy', w);
  assert.match(caddy, /^header \{$/m);
  assert.match(caddy, /^\tPermissions-Policy "camera=\(\), microphone=\(\), geolocation=\(\)"$/m);
  assert.match(caddy, /^\t-Server$/m);
  assert.match(caddy, /^\tdefer$/m);
  const files = serverSettings('headers', w);
  assert.match(files, /^\/\*\n {2}[\w-]+: .*(\n {2}[\w-]+: .*)*\n {2}X-Frame-Options: SAMEORIGIN$/m);
  assert.match(files, /Cannot be changed here: Server, X-Powered-By/);
  assert.match(serverSettings('headers', wantedOf({}, `script-src ${'https://a.example '.repeat(200)}`)), /2000 characters/);
});

test('Next.js and Express settings are valid JavaScript', () => {
  const w = wantedOf({ 'X-Powered-By': 'Express/4.18.2', Server: 'nginx/1.2.3' });
  const module = { exports: {} };
  new Function('module', serverSettings('next', w))(module);
  return module.exports.headers().then((rules) => {
    assert.equal(module.exports.poweredByHeader, false);
    assert.equal(rules[0].headers.find((x) => x.key === 'X-Frame-Options').value, 'SAMEORIGIN');
    assert.equal(rules[0].headers.find((x) => x.key.startsWith('Content')).value, "default-src 'self'; script-src 'self' https://cdn.example; object-src 'none'");
    const calls = [];
    const helmet = new Proxy({}, { get: (_, k) => (o) => { calls.push([k, o]); return k; } });
    const app = { use: (m) => { if (typeof m === 'function') m(null, { setHeader: (k, v) => calls.push([k, v]) }, () => {}); }, disable: (k) => calls.push(['disable', k]) };
    new Function('require', 'app', serverSettings('express', w))(() => helmet, app);
    const got = Object.fromEntries(calls);
    assert.equal(got.disable, 'x-powered-by');
    assert.deepEqual(got.strictTransportSecurity, { maxAge: 31536000, includeSubDomains: true });
    assert.deepEqual(got.contentSecurityPolicy, { useDefaults: false, reportOnly: true, directives: { 'default-src': ["'self'"], 'script-src': ["'self'", 'https://cdn.example'], 'object-src': ["'none'"] } });
    assert.equal(got['Permissions-Policy'], 'camera=(), microphone=(), geolocation=()');
  });
});

test('no value can break out of a configuration', () => {
  const evil = 'a";\n}\nevil on; $host {env.SECRET} \\" `x` %{REMOTE_USER}e </script> é';
  for (const s of Object.keys(SERVERS)) {
    const t = serverSettings(s, { headers: [{ name: 'X-Test', value: evil, replace: false }] });
    const line = t.split('\n').find((l) => l.includes('X-Test'));
    assert.match(line, /a;\s*evil on; host env\.SECRET/, s);
    assert.doesNotMatch(line, /\$|\\|`|%|<|é|\{env/, s);
    assert.ok((line.match(/"/g) || []).length <= 2, s);
  }
});

test('the server offered first follows what the site says', () => {
  const g = (h) => guessServer({ headerCheck: { headers: keepHeaders(list(h)) } });
  assert.equal(g({ Server: 'nginx', 'X-Powered-By': 'Next.js' }), 'next');
  assert.equal(g({ Server: 'Apache/2.4' }), 'apache');
  assert.equal(g({ Server: 'Netlify' }), 'headers');
  assert.equal(g({}), 'nginx');
  assert.equal(guessServer(undefined), 'nginx');
});

// ---------------------------------------------------------------- the report as text
test('the copied report is complete, escaped and free of secrets', () => {
  const site = { storageStats: {}, headerCheck: { url: origin, headers: keepHeaders(list({ Server: 'x/1.0 `` | <img src=x> \n# Heading', 'Content-Security-Policy-Report-Only': "default-src 'self'; report-uri https://r.example/?sentry_key=0123456789abcdef0123456789abcdef&api_key=hunter2secret" })) } };
  const storage = [{ area: 'local', kind: 'auth-token', key: 'tok|en*', scope: origin, value: 'topsecretvalue' }];
  const r = securityReport({ origin, site, storage });
  const md = securityMarkdown(r, { origin, date: '2026-12-31', severityLabel: { medium: 'Worth a look' }, settings: { label: 'nginx', text: 'add_header A "b" always;' }, policy: "default-src 'self'" });
  assert.match(md, /^# Security of shop\.example$/m);
  assert.match(md, /^\| Being shown inside other pages \| Fails \| Worth a look \|$/m);
  assert.match(md, /^## Settings for nginx$/m);
  assert.match(md, /^Content-Security-Policy-Report-Only: default-src 'self'$/m);
  assert.doesNotMatch(md, /topsecretvalue|hunter2secret|^# Heading/m);
  assert.match(md, /^- ``` Server: x\/1\.0 `` \| <img src=x>/m);
});

test('trackers are grouped by site', () => {
  assert.deepEqual(groupBySite([{ host: 'a.t.example' }, { host: 'x.example' }, { host: 'b.t.example' }]).map((g) => [g.site, g.list.length]), [['t.example', 2], ['x.example', 1]]);
});
