// SiteLore in a REAL Firefox, driven over WebDriver BiDi (no Selenium, no geckodriver):
// installs the extension as a temporary add-on, runs a local test site (JSON, GraphQL, WebSocket) and
// a few public sites with capture off then on, and checks capture, the page hooks, the popup glance,
// GraphQL introspection and the dashboard. Screenshots of the dashboard go to firefox-shots/.
//   FIREFOX=/path/to/firefox node --experimental-websocket scripts/firefox-test.mjs [--no-public]
// Firefox 140+ (Developer Edition or Nightly also fine). Headless unless HEADED=1.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startServer, TRACKED, WEIGHTS } from './firefox/server.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const FIREFOX = process.env.FIREFOX;
if (!FIREFOX) { console.error('Set FIREFOX to a Firefox binary.'); process.exit(1); }
if (typeof WebSocket !== 'function') { console.error('Needs a global WebSocket: Node 22+, or Node 20 with --experimental-websocket'); process.exit(1); }
const PUBLIC = process.argv.includes('--no-public') ? [] : ['https://en.wikipedia.org/wiki/Firefox', 'https://github.com/mozilla', 'https://nextjs.org/', 'https://developer.mozilla.org/en-US/', 'https://www.bbc.com/news'];
const UUID = '0b5e1a1e-5175-4e7e-9e57-5a7e10000001';
const EXT = `moz-extension://${UUID}`;
const SHOTS = path.join(ROOT, 'firefox-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const ok = (name, pass, detail = '') => { results.push({ name, pass, detail }); console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); };

// ---------------------------------------------------------------- Firefox + BiDi
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sitelore-ff-'));
fs.writeFileSync(path.join(profile, 'user.js'), [
  ['extensions.webextensions.uuids', JSON.stringify({ 'sitelore@ali0x2f': UUID })],
  ['browser.shell.checkDefaultBrowser', false], ['browser.aboutwelcome.enabled', false], ['datareporting.policy.dataSubmissionEnabled', false],
  ['toolkit.telemetry.reportingpolicy.firstRun', false], ['browser.startup.homepage_override.mstone', 'ignore'], ['browser.tabs.warnOnClose', false],
  ['app.update.enabled', false], ['browser.newtabpage.enabled', false], ['devtools.console.stdout.content', false],
  // names that lead to the local server instead of the internet, and an entry for Firefox's own tracker list
  ['network.dns.localDomains', Object.values(TRACKED).join(',')], ['urlclassifier.trackingAnnotationTable.testEntries', TRACKED.listed],
].map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
// Firefox 140 cannot allow private windows over BiDi; it takes the permission over from this file
fs.writeFileSync(path.join(profile, 'extension-preferences.json'), JSON.stringify({ 'sitelore@ali0x2f': { permissions: ['internal:privateBrowsingAllowed'], origins: [], data_collection: [] } }));
const port = 9500 + Math.floor(Math.random() * 400);
const ff = spawn(FIREFOX, [...(process.env.HEADED ? [] : ['--headless']), '--no-remote', '--profile', profile, '--remote-debugging-port', String(port), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } }); // lets BiDi script extension pages
let ffLog = '';
ff.stderr.on('data', (d) => { ffLog += d; });
let ws;
for (let i = 0; i < 100 && !ws; i++) {
  await sleep(300);
  if (!/WebDriver BiDi listening/.test(ffLog)) continue;
  ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; }).catch(() => { ws = null; });
}
if (!ws) { console.error('Firefox did not start:\n' + ffLog.slice(-2000)); ff.kill(); process.exit(1); }
let id = 0;
const pending = new Map();
const logs = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { const { res, rej } = pending.get(d.id); pending.delete(d.id); d.type === 'error' ? rej(new Error(`${d.error}: ${d.message}`)) : res(d.result); }
  else if (d.method === 'log.entryAdded') logs.push(d.params);
};
const bidi = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });

const server = await startServer();
const LOCAL = `http://127.0.0.1:${server.address().port}`;
let exitCode = 1;
try {
  const caps = await bidi('session.new', { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: 'accept' } } } });
  ok('Firefox started', true, `${caps.capabilities.browserName} ${caps.capabilities.browserVersion}`);
  await bidi('session.subscribe', { events: ['log.entryAdded'] });
  // BiDi refuses to navigate a tab to moz-extension:// URLs, so the add-on is installed from a copy whose
  // background page opens the options page once; the driver then works inside that tab.
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'sitelore-ext-'));
  fs.cpSync(ROOT, copy, { recursive: true, filter: (src) => !/[\\/](node_modules|\.git|firefox-shots|web-ext-artifacts|docs|tests)$/.test(src) });
  // headless Firefox has no desktop to show notifications on and drops them at once, so the calls it accepts are recorded
  fs.writeFileSync(path.join(copy, 'background/test-open.js'), `browser.tabs.create({ url: browser.runtime.getURL('options/options.html') });
window.sentNotes = [];
const create = browser.notifications.create.bind(browser.notifications);
browser.notifications.create = async (id, n) => { const r = await create(id, n); window.sentNotes.push({ id: r, text: n.title + ' / ' + n.message }); return r; };
browser.notifications.onShown.addListener((id) => window.sentNotes.push({ shown: id }));
browser.notifications.onClosed.addListener((id) => window.sentNotes.push({ closed: id }));
`);
  const vulnsJs = path.join(copy, 'lib/vulns.js'); // the vulnerability list comes from the local server
  fs.writeFileSync(vulnsJs, fs.readFileSync(vulnsJs, 'utf8').replace(/url: 'https:[^']+jsrepository[^']+'/, `url: '${LOCAL}/vulns.json'`));
  const bg = path.join(copy, 'background/background.html');
  fs.writeFileSync(bg, fs.readFileSync(bg, 'utf8').replace('</body>', '<script src="test-open.js"></script></body>'));
  const { extension } = await bidi('webExtension.install', { extensionData: { type: 'path', path: copy }, 'moz:allowPrivateBrowsing': true });
  ok('installed as a temporary add-on', extension === 'sitelore@ali0x2f', extension);

  let tree;
  for (let i = 0; i < 40; i++) { tree = (await bidi('browsingContext.getTree', {})).contexts; if (tree.some((c) => c.url.startsWith(EXT))) break; await sleep(250); }
  await sleep(1500); // the private browsing permission restarts the add-on once, which opens a second page
  tree = (await bidi('browsingContext.getTree', {})).contexts;
  const site = tree.find((c) => !c.url.startsWith(EXT)).context;
  const extTab = tree.findLast((c) => c.url.startsWith(EXT))?.context;
  ok('extension page opened', !!extTab, tree.map((c) => c.url).join(', '));
  const nav = (context, url) => bidi('browsingContext.navigate', { context, url, wait: 'complete' });
  let navN = 0;
  const extNav = async (url) => { // navigation started by the extension page itself
    const u = new URL(url); u.searchParams.set('n', ++navN);
    await evaluate(extTab, `(setTimeout(() => { location.href = ${JSON.stringify(u.href)}; }, 0), true)`);
    await sleep(300);
    await waitFor(extTab, `location.search.includes('n=${navN}') && document.readyState === 'complete'`);
  };
  const evaluate = async (context, expression) => {
    const r = await bidi('script.evaluate', { expression: `(async () => JSON.stringify(await (${expression})))()`, target: { context }, awaitPromise: true });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return r.result.value === undefined ? undefined : JSON.parse(r.result.value);
  };
  const waitFor = async (context, expression, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await evaluate(context, expression); if (v) return v; } catch { /* page navigating */ } await sleep(250); } return v; };
  const call = (type, payload = {}) => evaluate(extTab, `browser.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`);
  const st0 = await call('getStatus', { origin: LOCAL });
  ok('background answers', st0 && st0.enabled === false, JSON.stringify(st0).slice(0, 80));
  const siteTabId = await evaluate(extTab, `browser.tabs.query({}).then((ts) => ts.find((t) => !t.url.startsWith('moz-extension')).id)`);
  const pageErrors = (since) => logs.slice(since).filter((l) => l.level === 'error' && l.source?.context === site).map((l) => l.text);

  // ---------------------------------------------------------- local site: capture off, then on
  let mark = logs.length;
  await nav(site, LOCAL + '/');
  const offTitle = await waitFor(site, `document.title !== 'loading' && document.title`);
  const offT = await evaluate(site, 'window.__t');
  ok('local page works with capture off', offTitle === 'DONE', `${offTitle} ${JSON.stringify(offT)}`);
  const offStatus = await call('getStatus', { origin: LOCAL });
  ok('nothing recorded while capture is off', !offStatus.site?.requestCount, `requests ${offStatus.site?.requestCount || 0}`);

  await call('saveSettings', { patch: { wsCapture: true, deepWatch: true } });
  await call('toggleCapture', { origin: LOCAL, on: true });
  await sleep(500);
  mark = logs.length;
  await nav(site, LOCAL + '/');
  const onTitle = await waitFor(site, `document.title !== 'loading' && document.title`);
  const onT = await evaluate(site, 'window.__t');
  ok('local page still works with capture + WebSocket + runtime watcher on', onTitle === 'DONE' && !onT.errors.length, `${onTitle} errors ${JSON.stringify(onT.errors)}`);
  ok('WebSocket: page gets every message', onT.onmessage === 10 && onT.listener === 10 && onT.binary === 4 && onT.received.filter((x) => x === 'tick').length === 8, JSON.stringify({ onmessage: onT.onmessage, listener: onT.listener, binary: onT.binary }));
  ok('WebSocket: removeEventListener still removes', onT.removed === 0, `removed listener called ${onT.removed}×`);
  ok('WebSocket: ws.onmessage reads back the page function', onT.onmessageSame === true);
  const watched = await evaluate(site, `(async () => { const out = {}; const at = location.href; const c = document.createElement('canvas'); c.width = c.height = 20; const x = c.getContext('2d');
    const t = async (name, fn) => { try { await fn(); } catch (e) { out[name] = e.message; } };
    await t('pushState', () => { history.pushState({ a: [1] }, '', '/moved'); if (location.pathname !== '/moved') throw new Error('address did not change'); history.replaceState(null, '', at); });
    await t('toDataURL', () => c.toDataURL()); await t('toBlob', () => new Promise((r) => c.toBlob(r))); await t('getImageData', () => x.getImageData(0, 0, 5, 5)); await t('measureText', () => x.measureText('a')); await t('fonts', () => document.fonts.check('12px serif'));
    await t('execCommand', () => document.execCommand('copy')); await t('wasm', () => WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]), {})); await t('audio', () => new OfflineAudioContext(1, 100, 44100).startRendering());
    return out; })()`);
  ok('the page functions the watcher looks at still work', !Object.keys(watched).length, JSON.stringify(watched));
  const hookLeak = await evaluate(site, `({ send: WebSocket.prototype.send.toString(), ctor: typeof WebSocket, sockets: Object.keys(window).filter((k) => /sitelore/i.test(k)) })`);
  ok('no SiteLore globals on the page', !hookLeak.sockets.length, JSON.stringify(hookLeak.sockets));
  ok('no page errors with capture on', !pageErrors(mark).length, pageErrors(mark).slice(0, 3).join(' | '));
  await sleep(2500); // pipeline flush + the 1 s WebSocket batch

  const eps = await call('getEndpoints', { origin: LOCAL });
  const tpl = eps.map((e) => `${e.method} ${e.template}`);
  ok('endpoints captured and templated', tpl.includes('GET /api/items/{id}') && eps.find((e) => e.template === '/api/items/{id}')?.hits === 3, tpl.join(' | '));
  const itemEp = eps.find((e) => e.template === '/api/items/{id}');
  ok('response bodies read (schema inferred)', !!itemEp?.schema && JSON.stringify(itemEp.schema).includes('email'), JSON.stringify(itemEp?.schema || null).slice(0, 120));
  const wsEp = eps.find((e) => e.category === 'websocket');
  const types = Object.keys(wsEp?.ws?.messages || {});
  ok('WebSocket endpoint with message types', !!wsEp && ['in tick', 'out subscribe', 'out hello', 'in welcome'].every((t) => types.includes(t)), types.join(', '));
  const binType = Object.entries(wsEp?.ws?.messages || {}).find(([k]) => k.startsWith('in') && /binary/.test(k));
  ok('WebSocket binary frame size read through the Xray wrapper', binType?.[1]?.bytes === 4, `${binType?.[0]}: ${binType?.[1]?.bytes} bytes`);
  const frames = wsEp ? await call('getWsFrames', { origin: LOCAL, endpointId: wsEp.id }) : [];
  const frameList = Array.isArray(frames) ? frames : frames?.frames || [];
  ok('WebSocket frames stored', frameList.length >= 11, `${frameList.length} frames`);
  const storage = await call('getStorage', { origin: LOCAL });
  ok('storage snapshot arrives', !!storage, JSON.stringify(storage).slice(0, 100));
  const pages = await call('getPages', { origin: LOCAL });
  ok('page info (JSON-LD) captured', JSON.stringify(pages).includes('Test Lamps'), `${pages?.length} pages`);

  // private windows: SiteLore may run there, but never records them, even on a captured site
  const known = (await bidi('browsingContext.getTree', {})).contexts.map((c) => c.context);
  const runsThere = await evaluate(extTab, 'browser.extension.isAllowedIncognitoAccess()');
  const win = await evaluate(extTab, `browser.windows.create({ incognito: true, url: ${JSON.stringify(`${LOCAL}/?window=private`)} }).then((w) => ({ id: w.id, incognito: w.incognito, tab: w.tabs[0].id }))`);
  let priv;
  for (let i = 0; i < 40 && !priv; i++) { priv = (await bidi('browsingContext.getTree', {})).contexts.find((c) => !known.includes(c.context) && c.url.startsWith(LOCAL))?.context; await sleep(150); }
  await waitFor(priv, `document.title === 'DONE'`);
  await evaluate(priv, `(localStorage.setItem('private-key', 'x'), document.cookie = 'private-cookie=1', true)`);
  await nav(priv, LOCAL + '/?window=private2');
  await waitFor(priv, `document.title === 'DONE'`);
  await call('techGlance', { tabId: win.tab });
  await call('refreshStorage', { origin: LOCAL });
  await sleep(2500);
  const kept = JSON.stringify([await call('exportSite', { origin: LOCAL }), await call('getStorage', { origin: LOCAL })]);
  ok('a private window is never recorded', runsThere && win.incognito && !/window=private|private-key|private-cookie/.test(kept) && (await call('getEndpoints', { origin: LOCAL })).find((e) => e.template === '/api/items/{id}').hits === 3,
    JSON.stringify({ runsThere, ...win }));
  await evaluate(extTab, `browser.windows.remove(${win.id})`);

  // vulnerability alerts: icon mark and notification as soon as the page has loaded
  const techUrl = (await call('getSettings')).techDbUrl;
  await call('saveSettings', { patch: { techDbUrl: LOCAL + '/rules' } });
  await call('updateTechDb');
  const badge = () => evaluate(extTab, `browser.browserAction.getBadgeText({ tabId: ${siteTabId} })`);
  const notes = () => evaluate(extTab, 'browser.runtime.getBackgroundPage().then((w) => w.sentNotes)');
  await nav(site, LOCAL + '/old-jquery');
  for (let i = 0; i < 20 && await badge() !== '!'; i++) await sleep(150);
  const title = await evaluate(extTab, `browser.browserAction.getTitle({ tabId: ${siteTabId} })`);
  ok('a vulnerable library marks the toolbar icon', await badge() === '!' && title.includes('jQuery 3.4.1'), title);
  await sleep(400);
  const sent = await notes();
  ok('and sends one notification that Firefox accepts', sent.filter((n) => n.text).length === 1 && /jQuery 3\.4\.1/.test(sent.find((n) => n.text).text), JSON.stringify(sent));
  await call('saveSettings', { patch: { vulnRecheck: 3 } });
  await nav(site, LOCAL + '/late-jquery');
  await sleep(900);
  const early = await badge();
  for (let i = 0; i < 30 && await badge() !== '!'; i++) await sleep(150);
  ok('a library that loads late is found by the second look', early !== '!' && await badge() === '!');
  await call('saveSettings', { patch: { vulnRecheck: 5 } });
  await call('muteVulns', { origin: LOCAL, on: true });
  await sleep(300);
  ok('muting the site clears the mark', await badge() !== '!');
  await call('muteVulns', { origin: LOCAL, on: false, tabId: siteTabId });
  ok('and unmuting brings it back', await badge() === '!');
  const jqueryVersion = async (v) => { for (let i = 0; i < 40; i++) { if ((await call('getSite', { origin: LOCAL }))?.tech?.jQuery?.version === v) return true; await sleep(200); } return false; };
  const libFinding = async () => { await call('detectSketchy', { origin: LOCAL }); return (await call('getFindings', { origin: LOCAL })).find((f) => f.type === 'sketchy:vulnerable-library'); };
  await jqueryVersion('3.4.1');
  const lib = await libFinding();
  ok('on a captured site it becomes a finding', /^jQuery 3\.4\.1: 1 known vulnerability, fixed in 3\.5\.0$/.test(lib?.title), lib?.title || 'none');
  await nav(site, LOCAL + '/new-jquery');
  await sleep(1500);
  ok('an up-to-date version is not marked', await badge() !== '!');
  ok('and the finding goes away after the update', await jqueryVersion('3.7.1') && !(await libFinding()));
  await call('saveSettings', { patch: { techDbUrl: techUrl } });
  await nav(site, LOCAL + '/');
  await waitFor(site, `document.title === 'DONE'`);

  // popup glance: what the toolbar popup asks for
  let glance;
  for (let i = 0; i < 40; i++) { glance = await call('techGlance', { tabId: siteTabId }); if (!glance?.pending) break; await sleep(1500); }
  ok('popup glance answers for the tab', Array.isArray(glance?.items), glance?.message || `${glance?.items?.length} technologies: ${glance?.items?.map((t) => t.name).join(', ')}`);

  // popup page renders in Firefox
  mark = logs.length;
  await extNav(`${EXT}/popup/popup.html`);
  await sleep(1500);
  const popupText = await evaluate(extTab, `document.querySelector('main').innerText.trim().replace(/\\s+/g, ' ')`); // the popup is the open tab here, so it is not on a website
  const popupErrs = logs.slice(mark).filter((l) => l.level === 'error' && l.source?.context === extTab).map((l) => l.text);
  ok('popup page renders without errors', popupText.startsWith('Open a website') && !popupErrs.length, popupErrs.join(' | ') || popupText);

  // sizes: by the length the server sends, by the body read, and by the page's own measurements
  const weighed = await evaluate(extTab, `(async () => {
    const { readRows } = await import('/lib/speed.js');
    const ask = (type) => browser.runtime.sendMessage({ type, origin: ${JSON.stringify(LOCAL)} });
    const rows = readRows(await ask('getRequests'), await ask('getPages'));
    return Object.fromEntries(rows.filter((r) => !r.cached && r.bytes != null).map((r) => [new URL(r.url).pathname, r.bytes]));
  })()`);
  // Firefox up to 140 at least tells extensions a size that includes the headers (see transferSize in lib/util.js)
  const withHeaders = await evaluate(extTab, `browser.runtime.getBrowserInfo().then((i) => parseInt(i.version, 10) <= 140)`) ? 400 : 0;
  ok('response sizes are known', Object.entries(WEIGHTS).every(([p, n]) => weighed[p] >= n && weighed[p] <= n + withHeaders), JSON.stringify({ expected: WEIGHTS, weighed }));

  // GraphQL: observed operations, then introspection
  const g0 = await call('getGraphql', { origin: LOCAL });
  ok('GraphQL operations seen in traffic', JSON.stringify(g0).includes('Viewer'), `${g0?.operations?.length} operations`);
  const intro = await call('gqlIntrospect', { origin: LOCAL, url: LOCAL + '/graphql' });
  const g1 = await call('getGraphql', { origin: LOCAL });
  ok('GraphQL introspection in Firefox', !intro?.error && g1?.stats?.types > 10, intro?.error || `${g1?.stats?.types} types`);

  // dashboard tabs render; screenshots
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const tab of ['summary', 'traffic', 'traffic/trackers', 'traffic/graphql', 'traffic/live', 'traffic/pages', 'traffic/requests', 'storage', 'speed', 'security', 'changes', 'ask']) {
    mark = logs.length;
    await extNav(`${EXT}/popup/popup.css`);
    await extNav(`${EXT}/dashboard/dashboard.html#${encodeURIComponent(LOCAL)}`);
    await sleep(900);
    const [section, kind] = tab.split('/');
    await evaluate(extTab, `(document.querySelector('#tabs a[data-tab="${section}"]').click(), true)`);
    if (kind) { await sleep(500); await evaluate(extTab, `(document.querySelector('[data-k="Kind of traffic:${kind}"]').click(), true)`); }
    await sleep(1200);
    const errs = logs.slice(mark).filter((l) => l.level === 'error' && l.source?.context === extTab).map((l) => l.text);
    const { len, stray, lost } = await evaluate(extTab, `(() => { const text = document.querySelector('main').innerText; return { len: text.length, stray: /\\bnull\\b|\\bundefined\\b|\\bNaN\\b|\\[object/.test(text), lost: /could not be shown/.test(text) || !location.hash.endsWith('${tab === 'summary' ? '' : tab}') }; })()`);
    ok(`dashboard ${tab} tab renders`, len > 100 && !errs.length && !stray && !lost, errs.join(' | ') || JSON.stringify({ len, stray, lost }));
    const shot = await bidi('browsingContext.captureScreenshot', { context: extTab });
    fs.writeFileSync(path.join(SHOTS, `${tab.replace('/', '-')}.png`), Buffer.from(shot.data, 'base64'));
  }

  // pages that belong to no site
  for (const [name, page, expected] of [['start', 'dashboard/dashboard.html#home', 'Your '], ['welcome', 'welcome/welcome.html', 'SiteLore'], ['settings', 'options/options.html', 'Tracker protection']]) {
    mark = logs.length;
    await extNav(`${EXT}/popup/popup.css`);
    await extNav(`${EXT}/${page}`);
    await sleep(1200);
    const errs = logs.slice(mark).filter((l) => l.level === 'error' && l.source?.context === extTab).map((l) => l.text);
    const { text, wide } = await evaluate(extTab, `({ text: document.body.innerText, wide: document.documentElement.scrollWidth > innerWidth })`);
    ok(`${name} page renders`, text.includes(expected) && !wide && !errs.length && !/\bnull\b|\bundefined\b|\bNaN\b|\[object|could not be shown/.test(text), errs.join(' | ') || JSON.stringify({ wide, text: text.slice(0, 200) }));
    const shot = await bidi('browsingContext.captureScreenshot', { context: extTab });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(shot.data, 'base64'));
  }

  // ---------------------------------------------------------- developer tools
  const press = (...keys) => bidi('input.performActions', { context: extTab, actions: [{ type: 'key', id: 'kb', actions: [...keys.map((value) => ({ type: 'keyDown', value })), ...keys.reverse().map((value) => ({ type: 'keyUp', value }))] }] });
  mark = logs.length;
  await extNav(`${EXT}/popup/popup.css`);
  await extNav(`${EXT}/dashboard/dashboard.html#${encodeURIComponent(LOCAL)}`);
  await sleep(1200);
  await press('\uE009', 'k'); // Ctrl+K
  await sleep(600);
  for (const c of 'items') await press(c);
  await sleep(400);
  const quick = await evaluate(extTab, `({ open: !!document.querySelector('dialog.quick[open]'), typed: document.querySelector('dialog.quick input')?.value, first: document.querySelector('#quickList li')?.innerText || '' })`);
  ok('Ctrl+K finds an address by typing', quick.open && quick.typed === 'items' && quick.first.includes('/api/items/{id}'), JSON.stringify(quick));
  await press('\uE007'); // Enter
  await sleep(900);
  const dev = await evaluate(extTab, `({ closed: !document.querySelector('dialog.quick'), code: document.querySelector('.dev pre')?.innerText || '', types: [...document.querySelectorAll('.dev details pre')].map((x) => x.textContent).join('') })`);
  ok('an address can be copied as code and as types', dev.closed && dev.code.startsWith('curl ') && dev.code.includes('/api/items/') && /price\??: number/.test(dev.types), JSON.stringify(dev));
  const made = await evaluate(extTab, `(async () => {
    const [{ toHAR }, { apiTypes }] = await Promise.all([import('/lib/har.js'), import('/lib/typescript.js')]);
    const data = await browser.runtime.sendMessage({ type: 'exportSite', origin: ${JSON.stringify(LOCAL)} });
    const { entries } = toHAR(data).log;
    const page = entries.find((e) => new URL(e.request.url).pathname === '/sized.js');
    return { entries: entries.length, size: page?.response.bodySize, types: apiTypes(data).count };
  })()`);
  ok('HAR and TypeScript are made from the recording', made.entries > 5 && made.size === WEIGHTS['/sized.js'] && made.types >= 1, JSON.stringify(made));
  const devErrs = logs.slice(mark).filter((l) => l.level === 'error' && l.source?.context === extTab).map((l) => l.text);
  ok('the developer tools log no errors', !devErrs.length, devErrs.join(' | '));

  // ---------------------------------------------------------- summary, routing, state
  const dash = (js) => evaluate(extTab, js);
  const route = `${EXT}/dashboard/dashboard.html#${encodeURIComponent(LOCAL)}`;
  const shoot = async (name) => { const s = await bidi('browsingContext.captureScreenshot', { context: extTab }); fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(s.data, 'base64')); };
  const blank = () => extNav(`${EXT}/popup/popup.css`); // leave the page, so a new hash loads it again
  mark = logs.length;
  const check = await call('fullCheck', { origin: LOCAL });
  ok('full check runs every local check', /^Check done/.test(check?.message) && !check.failed?.length, check?.message || JSON.stringify(check));
  await blank(); await extNav(route); await sleep(1500);
  const sum = await dash(`({ title: document.querySelector('#view h1')?.innerText || '', heads: [...document.querySelectorAll('#view h2')].map((x) => x.innerText), current: document.querySelector('#tabs [aria-current=page]').innerText, askHidden: document.querySelector('#tabs [data-tab=ask]').hidden, stray: /\\bnull\\b|\\bundefined\\b|\\[object/.test(document.querySelector('main').innerText), wide: document.documentElement.scrollWidth > innerWidth })`);
  ok('the Summary opens first with a verdict', !!sum.title && sum.heads.length >= 6 && sum.current === 'Summary' && sum.askHidden && !sum.stray && !sum.wide, JSON.stringify(sum));
  await shoot('summary');

  await dash(`(document.querySelector('#view .rows summary').click(), true)`);
  await sleep(200);
  const evidence = await dash(`document.querySelectorAll('#view .rows details[open] li').length`);
  ok('a finding opens to its evidence', evidence > 0, `${evidence} items`);
  await call('toggleCapture', { origin: LOCAL, on: true });
  await dash(`(document.querySelector('#captureToggle').click(), true)`);
  await sleep(1800);
  const cap = await dash(`({ open: document.querySelector('#view .rows details').open, checked: document.querySelector('#captureToggle').checked })`);
  const capOff = await call('getStatus', { origin: LOCAL });
  ok('the record switch works and a redraw keeps findings open', cap.open && !cap.checked && capOff.enabled === false, JSON.stringify({ ...cap, enabled: capOff.enabled }));
  await dash(`(document.querySelector('#captureToggle').click(), true)`);
  await sleep(800);
  await blank(); await extNav(`${route}/sketchy`); await sleep(1200);
  const moved = [];
  for (const old of ['sketchy', 'sockets', 'history']) { await dash(`(location.hash = '#${encodeURIComponent(LOCAL)}/${old}', true)`); await sleep(700); moved.push(await dash(`document.querySelector('#tabs [aria-current=page]').innerText + (document.querySelector('[aria-label="Kind of traffic"] [aria-pressed=true]') ? ', ' + document.querySelector('[aria-label="Kind of traffic"] [aria-pressed=true]').innerText : '')`)); }
  ok('links to the old tabs still lead somewhere', moved.join(' | ') === 'Summary | Traffic, Live messages | Changes', moved.join(' | '));

  await dash(`(document.querySelector('#tabs [data-tab="traffic"]').click(), true)`);
  await sleep(900);
  await dash(`(() => { const i = document.querySelector('input[data-k="q:ep"]'); i.focus(); i.value = 'items'; i.dispatchEvent(new Event('input')); return true; })()`);
  await sleep(700);
  const typed = await dash(`({ value: document.activeElement?.value, key: document.activeElement?.dataset?.k, rows: document.querySelectorAll('#view .traffic tbody tr').length })`);
  ok('filtering keeps focus and text', typed.key === 'q:ep' && typed.value === 'items' && typed.rows > 0, JSON.stringify(typed));
  await dash(`(() => { const r = [...document.querySelectorAll('#view .traffic .link')].find((x) => !x.hasAttribute('aria-expanded')); r.focus(); r.click(); return true; })()`);
  await sleep(700);
  const drawerOpen = await dash(`!document.querySelector('#drawer').hidden`);
  await dash(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
  ok('an address opens its details, Escape closes them and gives the focus back', drawerOpen && await dash(`document.querySelector('#drawer').hidden && document.activeElement.matches('.traffic .link')`));

  // a second site: nothing typed for the first may show up there
  const OTHER = 'https://other.example';
  const other = JSON.parse(JSON.stringify(await call('exportSite', { origin: LOCAL })).replaceAll(LOCAL, OTHER));
  const imported = await call('importSite', { data: other });
  ok('import adds the site', imported?.origin === OTHER, JSON.stringify(imported));
  await blank(); await extNav(`${route}/traffic/graphql`); await sleep(1500);
  const setHeader = await dash(`(() => { const el = [...document.querySelectorAll('#view textarea, #view input')].find((x) => /authorization|header/i.test(x.placeholder + (x.getAttribute('aria-label') || ''))); if (!el) return false; el.value = 'Authorization: Bearer secret-of-site-one'; el.dispatchEvent(new Event('input')); return true; })()`);
  await dash(`(location.hash = '#${encodeURIComponent(OTHER)}/traffic/graphql', true)`);
  await sleep(1500);
  const leak = await dash(`({ title: document.querySelector('#site').selectedOptions[0].text, leaked: [...document.querySelectorAll('#view textarea, #view input')].some((x) => x.value.includes('secret-of-site-one')) })`);
  ok('typed GraphQL headers do not follow to another site', setHeader && leak.title === 'other.example' && !leak.leaked, JSON.stringify({ setHeader, ...leak }));
  await dash(`(window.confirm = () => true, document.querySelector('#wipeBtn').click(), true)`);
  await sleep(1500);
  const gone = await dash(`({ title: document.querySelector('#site').selectedOptions[0].text, listed: [...document.querySelectorAll('#site option')].some((o) => o.text.includes('other.example')), checkOff: document.querySelector('#checkBtn').disabled, note: document.querySelector('#progress span').innerText })`);
  ok('deleting a site clears it from the page', gone.title === 'All sites' && !gone.listed && gone.checkOff, JSON.stringify(gone));

  await blank(); await extNav(`${EXT}/options/options.html`); await sleep(900);
  const optsPage = await dash(`(() => { const s = document.querySelector('#save'); const before = s.disabled; const c = document.querySelector('#deepWatch'); c.click(); const after = s.disabled; c.click(); return { before, after, sites: document.querySelectorAll('#sitesBox .pill').length, provider: document.querySelector('#bulkProvider').value }; })()`);
  ok('settings page loads, Save wakes up on change', optsPage.before && !optsPage.after && optsPage.sites > 0 && optsPage.provider === 'none', JSON.stringify(optsPage));
  await dash(`(document.querySelector('#save').click(), true)`); await sleep(700);
  ok('settings save', /Saved/.test(await dash(`document.querySelector('#saved').innerText`)));
  const uiErrs = logs.slice(mark).filter((l) => l.level === 'error' && l.source?.context === extTab).map((l) => l.text);
  ok('no errors in the new views', !uiErrs.length, uiErrs.slice(0, 3).join(' | '));

  // ---------------------------------------------------------- protection: count, block, delete
  const SHOP = `http://${TRACKED.site}:${server.address().port}`;
  mark = logs.length;
  await call('toggleCapture', { origin: SHOP, on: true });
  const visitShop = async () => {
    server.asked.length = 0;
    await nav(site, SHOP + '/tracked');
    await waitFor(site, `document.title === 'DONE'`);
    await sleep(300);
    return { page: await evaluate(site, `({ title: document.title, trackers: window.__trackers || 0, files: window.__files || 0, frames: document.querySelectorAll('iframe').length })`), asked: [...new Set(server.asked)], ...await call('getProtection', { tabId: siteTabId, origin: SHOP }) };
  };
  const tell = (v) => JSON.stringify({ page: v.page, asked: v.asked, companies: v.companies.map((c) => `${c.name} ${c.requests}/${c.blocked}`), trackers: v.trackers, blocked: v.blocked });
  const free = await visitShop();
  ok('trackers are counted without blocking', free.trackers >= 2 && free.blocked === 0 && free.page.trackers === 2 && free.companies.some((c) => c.name === 'Hotjar' && c.tracker) && free.companies.find((c) => c.name === 'lampcdn.test')?.tracker === false, tell(free));
  ok('a tracker only Firefox knows is recognised by its lists', free.companies.find((c) => c.name === 'flagged.test')?.tracker === true, tell(free));
  await sleep(2000);
  const asSite = async () => { const s = await call('getSite', { origin: SHOP }); const e = await call('getEndpoints', { origin: SHOP }); return { hotjar: s?.hosts?.[TRACKED.tracker]?.count || 0, aborted: e.filter((x) => /NS_/.test(Object.keys(x.statuses || {}).join())).map((x) => x.template) }; };
  const recorded = await asSite();
  await call('setBlocking', { origin: SHOP, on: true, tabId: siteTabId });
  const held = await visitShop();
  ok('blocking cancels them before they are contacted, and the page still works', held.page.title === 'DONE' && held.page.files === 1 && held.blocked === 2 && !held.asked.some((x) => [TRACKED.tracker, TRACKED.frame].includes(x)), tell(held));
  // a listed address without a known purpose is counted and left alone: it may be something the page needs
  ok('what is not blocked is still counted as told', held.trackers === 1 && held.companies.find((c) => c.name === 'flagged.test')?.requests === 1, tell(held));
  await sleep(2000);
  const after = await asSite();
  ok('blocked requests are not recorded as visits or failures', recorded.hotjar === 1 && after.hotjar === 1 && !after.aborted.length, JSON.stringify({ recorded, after }));
  { const s = await bidi('browsingContext.captureScreenshot', { context: site }); fs.writeFileSync(path.join(SHOTS, 'blocked-page.png'), Buffer.from(s.data, 'base64')); }

  // a private window: blocked as well, only in memory, and never mixed with the normal window's data
  const others = (await bidi('browsingContext.getTree', {})).contexts.map((c) => c.context);
  const pw = await evaluate(extTab, `browser.windows.create({ incognito: true, url: '${SHOP}/tracked?w=private' }).then((w) => ({ id: w.id, tab: w.tabs[0].id }))`);
  let secret;
  for (let i = 0; i < 40 && !secret; i++) { secret = (await bidi('browsingContext.getTree', {})).contexts.find((c) => !others.includes(c.context) && c.url.startsWith(SHOP))?.context; await sleep(150); }
  await waitFor(secret, `document.title === 'DONE'`);
  const inPrivate = await call('getProtection', { tabId: pw.tab, origin: SHOP });
  const refusal = await call('setBlocking', { origin: SHOP, on: false, tabId: pw.tab });
  const wiped = await call('clearSiteData', { origin: SHOP, tabId: pw.tab });
  const normal = await call('siteDataCount', { origin: SHOP, tabId: siteTabId });
  ok('private windows: blocked too, the switch is refused, deleting stays inside', inPrivate.blocked === 2 && /private window/.test(refusal?.error) && (await call('getSettings')).blockSites.includes(SHOP) && wiped.cookies === 3 && wiped.items === 3 && normal.cookies >= 4 && normal.items === 3, JSON.stringify({ blocked: inPrivate.blocked, refusal, wiped: wiped.message, normal: normal.text }));
  await evaluate(extTab, `browser.windows.remove(${pw.id})`);

  // the popup's part, drawn for the shop's tab
  await blank(); await extNav(`${EXT}/popup/popup.html`); await sleep(600);
  const shopTab = JSON.stringify({ origin: SHOP, tab: { id: siteTabId } });
  await dash(`import('/popup/protect.js').then((m) => m.renderProtect(document.querySelector('#protect'), { ...${shopTab}, flash() {}, failed(e) { document.title = String(e); } })).then(() => true)`);
  const drawn = () => dash(`document.querySelector('#protect').innerText.replace(/\\s+/g, ' ')`);
  const shown = await drawn();
  ok('the popup says what was blocked', /^1 company still tracks you/.test(shown) && /Blocked 2 requests on this page\./.test(shown) && /switch this off/.test(shown) && await dash(`document.querySelector('#blockTrackers').checked`), shown);
  await shoot('protect');
  await dash(`(document.querySelector('#blockTrackers').click(), true)`);
  await waitFor(extTab, `!document.querySelector('#protect .state').hidden && /Reload the page to load/.test(document.querySelector('#protect .state').innerText)`);
  const released = await visitShop();
  ok('switched off, the page loads as before', released.page.trackers === 2 && released.blocked === 0 && !released.reload, tell(released));

  // deleting what the site stored, in this container and another one
  await evaluate(extTab, `browser.cookies.set({ url: '${SHOP}/', name: 'elsewhere', value: '1', storeId: 'firefox-container-2' })`).catch(() => {});
  const jar = () => evaluate(extTab, `Promise.all(['firefox-default', 'firefox-container-2'].map((storeId) => Promise.all([browser.cookies.getAll({ domain: 'lamps.test', storeId }), browser.cookies.getAll({ partitionKey: { topLevelSite: 'http://lamps.test' }, storeId })]))).then((r) => [...new Set(r.flat(2).map((c) => c.name))].sort().join())`);
  const kept0 = await jar();
  await dash(`(document.querySelector('#clearData').click(), true)`);
  await waitFor(extTab, `!!document.querySelector('#clearYes')`);
  const asks = await dash(`document.querySelector('#protect .data').innerText.replace(/\\s+/g, ' ')`);
  await shoot('protect-confirm');
  await dash(`(document.querySelector('#clearYes').click(), true)`);
  await waitFor(extTab, `/Deleted|nothing/.test(document.querySelector('#protect .data').innerText)`);
  const told = await dash(`document.querySelector('#protect .data').innerText.replace(/\\s+/g, ' ')`);
  const stays = { jar: await jar(), page: await evaluate(site, `({ local: localStorage.length, session: sessionStorage.length, cookie: document.cookie })`) };
  ok('deleting the site\'s data removes cookies, containers and partitions included, and saved items', kept0 === 'ad,elsewhere,session_id,theme,visitor' && stays.jar === '' && !stays.page.local && !stays.page.session && !stays.page.cookie, JSON.stringify({ kept0, ...stays }));
  ok('and says so', /Delete 5 cookies and 3 saved items\? If you are signed in/.test(asks) && /Deleted 5 cookies and 3 saved items\. If you were signed in here, you are signed out now\./.test(told), `${asks} / ${told}`);
  const protErrs = logs.slice(mark).filter((l) => l.level === 'error' && l.source?.context === extTab).map((l) => l.text);
  ok('no errors from protection', !protErrs.length, protErrs.slice(0, 3).join(' | '));

  // ---------------------------------------------------------- public sites: capture off vs on
  for (const url of PUBLIC) {
    const origin = new URL(url).origin;
    try {
      await call('toggleCapture', { origin, on: false });
      mark = logs.length;
      await nav(site, url);
      await sleep(2500);
      const off = await evaluate(site, `({ title: document.title, text: document.body?.innerText.length || 0 })`);
      const offErrs = new Set(pageErrors(mark));
      await call('toggleCapture', { origin, on: true });
      await sleep(400);
      mark = logs.length;
      await nav(site, url);
      await sleep(4000);
      const on = await evaluate(site, `({ title: document.title, text: document.body?.innerText.length || 0 })`);
      const allOn = pageErrors(mark);
      const onErrs = allOn.filter((e) => !offErrs.has(e)); // errors the site also logs without SiteLore don't count
      const st = await call('getStatus', { origin });
      const n = await call('getEndpoints', { origin });
      const sameish = on.title === off.title && on.text > off.text * 0.7;
      ok(`${origin}: page unchanged with capture on`, sameish && !onErrs.length, `title ${on.title === off.title ? 'same' : `"${off.title}" → "${on.title}"`}, text ${off.text} → ${on.text}, console errors ${offErrs.size} → ${allOn.length}, new: ${onErrs.length}${onErrs.length ? ' ' + onErrs.slice(0, 2).join(' | ').slice(0, 200) : ''}`);
      ok(`${origin}: recorded`, st.site?.requestCount > 5 && n.length > 0, `${st.site?.requestCount} requests, ${n.length} endpoints, tech: ${Object.keys(st.site?.tech || {}).slice(0, 6).join(', ')}`);
    } catch (e) { ok(`${origin}: checked`, false, e.message); }
  }

  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed. Dashboard screenshots: ${path.relative(process.cwd(), SHOTS)}/`);
  exitCode = failed ? 1 : 0;
} catch (e) {
  console.error('ERROR', e.stack || e.message);
} finally {
  try { await bidi('session.end'); } catch { /* closing */ }
  ff.kill();
  server.close();
  if (process.env.SITELORE_FF_LOG) fs.writeFileSync(process.env.SITELORE_FF_LOG, ffLog);
}
process.exit(exitCode);
