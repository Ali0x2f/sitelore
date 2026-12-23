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
import { startServer } from './firefox/server.mjs';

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
].map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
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
  fs.writeFileSync(path.join(copy, 'background/test-open.js'), "browser.tabs.create({ url: browser.runtime.getURL('options/options.html') });\n");
  const bg = path.join(copy, 'background/background.html');
  fs.writeFileSync(bg, fs.readFileSync(bg, 'utf8').replace('</body>', '<script src="test-open.js"></script></body>'));
  const { extension } = await bidi('webExtension.install', { extensionData: { type: 'path', path: copy } });
  ok('installed as a temporary add-on', extension === 'sitelore@ali0x2f', extension);

  let tree;
  for (let i = 0; i < 40; i++) { tree = (await bidi('browsingContext.getTree', {})).contexts; if (tree.some((c) => c.url.startsWith(EXT))) break; await sleep(250); }
  const site = tree.find((c) => !c.url.startsWith(EXT)).context;
  const extTab = tree.find((c) => c.url.startsWith(EXT))?.context;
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

  // popup glance: what the toolbar popup asks for
  let glance;
  for (let i = 0; i < 40; i++) { glance = await call('techGlance', { tabId: siteTabId }); if (!glance?.pending) break; await sleep(1500); }
  ok('popup glance answers for the tab', Array.isArray(glance?.items), glance?.message || `${glance?.items?.length} technologies: ${glance?.items?.map((t) => t.name).join(', ')}`);

  // popup page renders in Firefox
  mark = logs.length;
  await extNav(`${EXT}/popup/popup.html`);
  await sleep(1500);
  const popupText = await evaluate(extTab, `document.body.innerText.length`);
  const popupErrs = logs.slice(mark).filter((l) => l.level === 'error' && l.source?.context === extTab).map((l) => l.text);
  ok('popup page renders without errors', popupText > 50 && !popupErrs.length, popupErrs.join(' | ') || `${popupText} chars`);

  // GraphQL: observed operations, then introspection
  const g0 = await call('getGraphql', { origin: LOCAL });
  ok('GraphQL operations seen in traffic', JSON.stringify(g0).includes('Viewer'), `${g0?.operations?.length} operations`);
  const intro = await call('gqlIntrospect', { origin: LOCAL, url: LOCAL + '/graphql' });
  const g1 = await call('getGraphql', { origin: LOCAL });
  ok('GraphQL introspection in Firefox', !intro?.error && g1?.stats?.types > 10, intro?.error || `${g1?.stats?.types} types`);

  // dashboard tabs render; screenshots
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const tab of ['overview', 'endpoints', 'graphql', 'sockets', 'storage']) {
    mark = logs.length;
    await extNav(`${EXT}/dashboard/dashboard.html#${encodeURIComponent(LOCAL)}`);
    await sleep(1200);
    await evaluate(extTab, `(document.querySelector('#tabs button[data-tab="${tab}"]')?.click(), true)`);
    await sleep(1200);
    const errs = logs.slice(mark).filter((l) => l.level === 'error' && l.source?.context === extTab).map((l) => l.text);
    const len = await evaluate(extTab, `document.querySelector('main').innerText.length`);
    ok(`dashboard ${tab} tab renders`, len > 100 && !errs.length, errs.join(' | ') || `${len} chars`);
    const shot = await bidi('browsingContext.captureScreenshot', { context: extTab });
    fs.writeFileSync(path.join(SHOTS, `${tab}.png`), Buffer.from(shot.data, 'base64'));
  }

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
