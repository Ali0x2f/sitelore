import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundQuantifiers, parsePattern, resolveVersion, compile, detect, probeSpec, requiredText } from '../lib/techdb.js';

// A tiny database in the webappanalyzer format (the real one is downloaded at runtime).
const DB = compile({
  categories: { 1: { name: 'CMS' }, 12: { name: 'JavaScript frameworks' }, 22: { name: 'Web servers' }, 27: { name: 'Programming languages' }, 59: { name: 'JavaScript libraries' }, 10: { name: 'Analytics' } },
  technologies: {
    WordPress: { cats: [1], meta: { generator: 'WordPress ?([\\d.]+)?\\;version:\\1' }, html: ['<link rel=["\']stylesheet["\'] [^>]+/wp-(?:content|includes)/'], implies: ['PHP'], website: 'https://wordpress.org' },
    PHP: { cats: [27], headers: { 'X-Powered-By': '^php/?([\\d.]+)?\\;version:\\1' } },
    Nginx: { cats: [22], headers: { Server: 'nginx(?:/([\\d.]+))?\\;version:\\1' } },
    'Next.js': { cats: [12], js: { 'next.version': '^(.+)$\\;version:\\1', __NEXT_DATA__: '' }, implies: ['React\\;confidence:50'] },
    React: { cats: [12], dom: { '[data-reactroot]': { exists: '' } } },
    jQuery: { cats: [59], scriptSrc: ['jquery(?:\\.min)?\\.js(?:\\?ver=([\\d.]+))?\\;version:\\1'] },
    'Google Analytics': { cats: [10], cookies: { _ga: '', '_ga_*': '' } },
    'WP Plugin': { cats: [1], requires: ['WordPress'], html: ['wp-plugin-x'] },
    Lonely: { cats: [1], requires: ['Drupal'], html: ['wp-plugin-x'] },
    Weak: { cats: [1], html: ['weak-signal\\;confidence:25'] },
  },
});

test('boundQuantifiers bounds + and * outside character classes only', () => {
  assert.equal(boundQuantifiers('a+b*'), 'a{1,250}b{0,250}');
  assert.equal(boundQuantifiers('[+*]\\+x'), '[+*]\\+x');
});

test('parsePattern reads version and confidence tags', () => {
  const p = parsePattern('nginx(?:/([\\d.]+))?\\;version:\\1\\;confidence:60');
  assert.equal(p.confidence, 60);
  assert.equal(resolveVersion(p.version, p.re.exec('nginx/1.25.3')), '1.25.3');
  assert.equal(resolveVersion('\\1?modern:legacy', ['x', '']), 'legacy');
  assert.equal(parsePattern('('), null);
});

test('detect matches headers, meta, js, dom, scripts and cookies with versions', () => {
  const found = detect(DB, {
    headers: { server: ['nginx/1.25.3'], 'x-powered-by': ['PHP/8.2.1'] },
    meta: { generator: ['WordPress 6.4.2'] },
    js: { 'next.version': '14.1.0', __NEXT_DATA__: true },
    scriptSrc: ['https://ex.com/wp-includes/js/jquery/jquery.min.js?ver=3.7.1'],
    cookies: { _ga_abc123: '' },
    html: '<div class="wp-plugin-x"></div> weak-signal',
  });
  const by = Object.fromEntries(found.map((f) => [f.name, f]));
  assert.equal(by.Nginx.version, '1.25.3');
  assert.equal(by.PHP.version, '8.2.1');
  assert.equal(by.WordPress.version, '6.4.2');
  assert.equal(by['Next.js'].version, '14.1.0');
  assert.equal(by.jQuery.version, '3.7.1');
  assert.ok(by['Google Analytics'], 'wildcard cookie name');
  assert.equal(by.React.confidence, 50); // implied with confidence 50
  assert.ok(by['WP Plugin'], 'requires satisfied');
  assert.ok(!by.Lonely, 'requires not satisfied');
  assert.ok(!by.Weak, 'below 50% confidence is dropped');
  assert.deepEqual(by.WordPress.cats, ['CMS']);
});

test('probeSpec lists JS globals and DOM selectors for the content script', () => {
  const spec = probeSpec(DB);
  assert.ok(spec.js.includes('next.version'));
  assert.ok(spec.dom.some((d) => d.sel === '[data-reactroot]'));
});

test('requiredText only names text that every match contains', () => {
  assert.deepEqual(requiredText('jquery(?:\\.min)?\\.js(?:\\?ver=([\\d.]+))?'), ['jquery']);
  assert.deepEqual(requiredText('/WP-(?:content|includes)/'), ['/wp-']);
  assert.deepEqual(requiredText('cdn\\.shop|static\\.shop\\.io'), ['cdn.shop', 'static.shop.io']);
  assert.deepEqual(requiredText('colou?r-x{2,3}theme'), ['theme']);
  assert.deepEqual(requiredText('[|(]widgets+x'), ['widgets']);
  // nothing certain: always run the expression
  for (const src of ['', 'a|foobar', '(?:foo|bar)', 'ab?', '\\x41bcdef', '(foo)\\1bar', '^.+$']) assert.equal(requiredText(src), null, src);
});

test('detect finds matches in any letter case and in later values', () => {
  const db = compile({ technologies: { Shop: { scriptSrc: '^https://CDN\\.shop\\.io/v([\\d.]+)\\;version:\\1' }, Alt: { html: 'data-foo|data-bar' }, Any: { url: '^.+\\.dev/$' } } });
  const found = detect(db, { scriptSrc: ['https://a.example/cdn.shop.io/', 'https://cdn.SHOP.io/v2.1/x.js'], html: '<p DATA-BAR>', url: ['https://x.dev/'] });
  assert.deepEqual(found.map((f) => [f.name, f.version]), [['Alt', ''], ['Any', ''], ['Shop', '2.1/x.js'.slice(0, 3)]]);
});
