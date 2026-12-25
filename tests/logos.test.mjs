import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';

const changed = [];
const store = {};
globalThis.browser = {
  storage: {
    local: { get: async (k) => (k in store ? { [k]: structuredClone(store[k]) } : {}), set: async (o) => { Object.assign(store, structuredClone(o)); } },
    onChanged: { addListener: (f) => changed.push(f) },
  },
  runtime: { sendMessage: async () => {}, onMessage: { addListener() {} } },
};
const kb = await import('../background/kb.js');
const { saveSettings } = await import('../background/settings.js');
const { getLogos } = await import('../background/logos.js');
const { COMMON, isLogoFile } = await import('../lib/logos.js');

const technologies = {
  WordPress: { cats: [1], icon: 'WordPress.svg' }, 'Google Analytics': { cats: [1], icon: 'Google Analytics.png' }, React: { cats: [1], icon: 'gone.svg' },
  Rare: { cats: [1], icon: 'Rare.svg' }, Sneaky: { cats: [1], icon: '../../secret.svg' }, Plain: { cats: [1] }, Other: { cats: [1], icon: 'Other.svg' },
};
await kb.put('meta', { key: 'techdb', fetchedAt: Date.now(), base: 'https://rules.example/src', technologies, categories: {} });
let asked = [];
let online = true;
globalThis.fetch = async (url, opts) => {
  asked.push(String(url));
  assert.equal(opts.credentials, 'omit');
  if (!online) throw new TypeError('offline');
  return String(url).endsWith('gone.svg') ? new Response('', { status: 404 }) : new Response('<svg/>');
};
const files = () => asked.map((u) => u.replace('https://rules.example/src/images/icons/', '')).sort();
const FIXED = ['Google%20Analytics.png', 'WordPress.svg', 'gone.svg'];

test('the first download is the same whatever was detected', async () => {
  const got = await getLogos({ names: ['WordPress', 'Rare', 'React', 'Plain', 'Unknown'] });
  assert.deepEqual(files(), FIXED);
  assert.deepEqual(Object.keys(got), ['WordPress']);
  assert.equal(got.WordPress, `data:image/svg+xml;base64,${btoa('<svg/>')}`);
});

test('logos are kept, and missing ones are not asked for again', async () => {
  asked = [];
  const got = await getLogos({ names: ['Google Analytics', 'React'] });
  assert.deepEqual(asked, []);
  assert.match(got['Google Analytics'], /^data:image\/png;base64,/);
  assert.ok((await kb.get('meta', 'techlogos')).logos['WordPress.svg']);
});

test('other logos are fetched only when allowed, and never from another path', async () => {
  asked = [];
  await saveSettings({ techLogosAll: true });
  const got = await getLogos({ names: ['Rare', 'Sneaky'] });
  assert.deepEqual(files(), ['Rare.svg']);
  assert.deepEqual(Object.keys(got), ['Rare']);
});

test('no logos and no requests when technology detection is off', async () => {
  asked = [];
  await saveSettings({ techDetect: false });
  assert.deepEqual(await getLogos({ names: ['WordPress'] }), {});
  assert.deepEqual(asked, []);
  await saveSettings({ techDetect: true });
});

test('when the server cannot be reached, it is not asked again at once', async () => {
  asked = [];
  online = false;
  assert.deepEqual(await getLogos({ names: ['Other'] }), {});
  assert.deepEqual(files(), ['Other.svg']);
  await getLogos({ names: ['Other'] });
  assert.equal(asked.length, 1);
  assert.ok(!(await kb.get('meta', 'techlogos')).missing['Other.svg']); // still wanted later
});

test('the common list has no duplicates and file names are checked', () => {
  assert.equal(new Set(COMMON).size, COMMON.length);
  assert.ok(isLogoFile('Next.js.svg') && isLogoFile('A b.PNG'));
  for (const f of ['../x.svg', 'a/b.svg', 'a\\b.png', 'x.html', '', null]) assert.ok(!isLogoFile(f));
});
