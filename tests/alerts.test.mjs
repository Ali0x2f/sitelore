import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';

const ev = () => { const fns = []; return { addListener: (f) => fns.push(f), fire: (...a) => Promise.all(fns.map((f) => f(...a))) }; };
const store = {};
const badge = {};
const titles = {};
let notes = [];
let probes = 0;
let page = {};
let probeGate = null;
const tab = { id: 1, url: 'https://old.example/a', incognito: false, windowId: 3 };
globalThis.browser = {
  storage: { local: { get: async (k) => (k in store ? { [k]: structuredClone(store[k]) } : {}), set: async (o) => { Object.assign(store, structuredClone(o)); for (const k of Object.keys(o)) await browser.storage.onChanged.fire({ [k]: { newValue: o[k] } }, 'local'); } }, onChanged: ev() },
  runtime: { sendMessage: async () => {}, onMessage: ev(), getURL: (p) => 'moz-extension://x/' + p },
  tabs: {
    onUpdated: ev(), onRemoved: ev(), get: async () => ({ ...tab }), update: async (id) => { tab.focused = id; return tab; },
    executeScript: async (id, o) => {
      if (o.file) return [];
      probes++;
      assert.match(o.code, /light: true/);
      const result = { js: page, dom: {}, scriptSrc: [] };
      if (probeGate) await probeGate;
      return [result];
    },
  },
  browserAction: { setBadgeText: async ({ tabId, text }) => { badge[tabId] = text; }, setBadgeBackgroundColor: async () => {}, setTitle: async ({ tabId, title }) => { titles[tabId] = title; } },
  notifications: { create: async (id, n) => { notes.push(n); return id; }, clear: async () => {}, onClicked: ev() },
  windows: { update: async () => {} },
};
globalThis.fetch = async (u) => { throw new Error(`unexpected download: ${u}`); };
const kb = await import('../background/kb.js');
const { compactVulns } = await import('../lib/vulns.js');
const version = (n) => ({ [n]: '(.+)\\;version:\\1' });
await kb.put('meta', { key: 'techdb', fetchedAt: Date.now(), categories: {}, technologies: { jQuery: { js: version('jq') }, Lodash: { js: version('lo') }, Nginx: { js: version('ng') } } });
await kb.put('meta', { key: 'vulndb', fetchedAt: Date.now(), libs: compactVulns({
  jquery: { vulnerabilities: [{ below: '3.5.0', severity: 'high', identifiers: { summary: 'x' } }] },
  lodash: { vulnerabilities: [{ below: '4.17.21', severity: 'medium', identifiers: { summary: 'y' } }] },
}) });
const { saveSettings } = await import('../background/settings.js');
const alerts = await import('../background/alerts.js');
alerts.start();
/** Load a page the way Firefox reports it. */
const load = async (url, js) => {
  Object.assign(tab, { url }); page = js; notes = []; probes = 0;
  await browser.tabs.onUpdated.fire(1, { status: 'loading' });
  await alerts.check(1);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const reset = () => saveSettings({ vulnCheck: 'all', vulnBadge: 'low', vulnNotify: 'high', vulnRepeat: 'once', vulnMuted: [], vulnRecheck: 0, techDetect: true });

test('a vulnerable version marks the icon and notifies once per site', async () => {
  await load('https://old.example/a', { jq: '3.4.1' });
  assert.equal(badge[1], '!');
  assert.match(titles[1], /jQuery 3\.4\.1/);
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /old\.example/);
  await load('https://old.example/b', { jq: '3.4.1' });
  assert.equal(badge[1], '!');
  assert.equal(notes.length, 0);
});

test('the mark goes away on a page without known vulnerabilities', async () => {
  await load('https://fine.example/', { jq: '3.7.1' });
  assert.ok(!badge[1] && !titles[1]);
  assert.equal(notes.length, 0);
});

test('icon and notification each have their own severity', async () => {
  await load('https://medium.example/', { lo: '4.17.20' });
  assert.equal(badge[1], '!');
  assert.equal(notes.length, 0); // medium: below the default for notifications
  await saveSettings({ vulnBadge: 'critical', vulnNotify: 'low' });
  await load('https://medium.example/', { lo: '4.17.20' });
  assert.ok(!badge[1]);
  assert.equal(notes.length, 1);
  await reset();
});

test('repeat, capture-only, off and muted are respected', async () => {
  await saveSettings({ vulnRepeat: 'always' });
  await load('https://old.example/a', { jq: '3.4.1' });
  assert.equal(notes.length, 1);
  for (const patch of [{ vulnCheck: 'off' }, { vulnCheck: 'captured' }, { techDetect: false }, { vulnBadge: 'never', vulnNotify: 'never' }, { vulnMuted: ['https://old.example'] }]) {
    await reset();
    await saveSettings(patch);
    await load('https://old.example/a', { jq: '3.4.1' });
    assert.ok(!badge[1] && !notes.length && probes === 0, JSON.stringify(patch));
  }
  await reset();
  await saveSettings({ vulnCheck: 'captured', enabledSites: ['https://old.example'] });
  await load('https://old.example/a', { jq: '3.4.1' });
  assert.equal(badge[1], '!');
  await reset();
});

test('muting clears the mark at once, unmuting brings it back', async () => {
  await load('https://old.example/a', { jq: '3.4.1' });
  await alerts.mute({ origin: 'https://old.example', on: true });
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(!badge[1]);
  await alerts.mute({ origin: 'https://old.example', on: false, tabId: 1 });
  assert.equal(badge[1], '!');
});

test('a private window gets the mark but no system notification', async () => {
  tab.incognito = true;
  await load('https://private.example/', { jq: '3.4.1' });
  tab.incognito = false;
  assert.equal(badge[1], '!');
  assert.equal(notes.length, 0);
});

test('a slow check does not mark the page opened after it', async () => {
  let open;
  await load('https://fine.example/', {});
  tab.url = 'https://slow.example/'; page = { jq: '3.4.1' };
  probeGate = new Promise((r) => { open = r; });
  const slow = alerts.check(1);
  await new Promise((r) => setTimeout(r, 10));
  await browser.tabs.onUpdated.fire(1, { status: 'loading' });
  open(); probeGate = null;
  await slow;
  assert.ok(!badge[1]);
  assert.equal(notes.length, 0);
});

test('clicking the notification goes to the tab', async () => {
  await browser.notifications.onClicked.fire('sitelore-vuln-1');
  assert.equal(tab.focused, 1);
});

test('a library that loads late is found by the second look', async () => {
  await saveSettings({ vulnRecheck: 0.05 });
  Object.assign(tab, { url: 'https://late.example/' }); page = {}; notes = []; probes = 0;
  await browser.tabs.onUpdated.fire(1, { status: 'loading' });
  await browser.tabs.onUpdated.fire(1, { status: 'complete' });
  await wait(20);
  assert.ok(!badge[1] && probes === 1);
  page = { jq: '3.4.1' };
  await wait(100);
  assert.equal(badge[1], '!');
  assert.equal(notes.length, 1);
  assert.equal(probes, 2); // one second look, not a loop
});

test('the second look reports only what is new, even when every page load notifies', async () => {
  await saveSettings({ vulnRepeat: 'always', vulnNotify: 'low' });
  await load('https://two.example/', { jq: '3.4.1' });
  assert.equal(notes.length, 1);
  page = { lo: '4.17.20' }; // jQuery removed its global meanwhile
  await alerts.check(1, { again: true });
  assert.equal(notes.length, 2);
  assert.match(notes[1].message, /Lodash/);
  assert.doesNotMatch(notes[1].message, /jQuery/);
  assert.match(titles[1], /jQuery 3\.4\.1, Lodash/);
  page = { jq: '3.7.1' }; // the version turned out to be another one
  await alerts.check(1, { again: true });
  assert.doesNotMatch(titles[1], /jQuery/);
  await reset();
});

test('no second look after leaving the page, or when it is turned off', async () => {
  for (const [seconds, leave] of [[0.05, 'loading'], [0.05, 'closed'], [0, null]]) {
    await saveSettings({ vulnRecheck: seconds });
    probes = 0;
    await browser.tabs.onUpdated.fire(1, { status: 'complete' });
    await wait(10);
    if (leave === 'loading') await browser.tabs.onUpdated.fire(1, { status: 'loading' });
    if (leave === 'closed') await browser.tabs.onRemoved.fire(1);
    await wait(100);
    assert.equal(probes, 1, `${seconds} ${leave}`);
  }
});

test('nothing about visited sites is stored', async () => {
  await load('https://old.example/a', { jq: '3.4.1' });
  assert.deepEqual(store.settings.vulnMuted, []);
  assert.ok(!JSON.stringify({ ...store.settings, enabledSites: [] }).includes('old.example'));
  assert.equal((await kb.all('sites')).length, 0);
});
