// Render README/AMO screenshots of the real UI (popup + dashboard tabs) with a fictional shop's data.
// Needs a Chromium/Chrome binary:  CHROME=/path/to/chrome npm run screenshots [-- popup overview …]
// Writes docs/screenshots/*.png, or to OUT. SCHEME=dark renders the dark theme. See scripts/preview/preview.js for how the data is produced.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { SOURCE } from '../lib/techdb.js';
import { VULN_SOURCE } from '../lib/vulns.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CHROME = process.env.CHROME;
if (!CHROME) { console.error('Set CHROME to a Chromium/Chrome binary (headless shell works).'); process.exit(1); }
const OUT = process.env.OUT || path.join(ROOT, 'docs/screenshots');
fs.mkdirSync(OUT, { recursive: true });

// technology rules: downloaded once into a cache so every run is fast and identical
const RULES = path.join(os.tmpdir(), 'sitelore-rules');
fs.mkdirSync(RULES, { recursive: true });
for (const f of ['categories.json', ...SOURCE.files, 'vulns.json']) {
  const dest = path.join(RULES, f);
  if (fs.existsSync(dest)) continue;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = await fetch(f === 'vulns.json' ? VULN_SOURCE.url : `${SOURCE.base}/${f}`);
  if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
// logos are cached like the rules, when the page asks for them
async function cacheLogo(file, name) {
  const r = await fetch(`${SOURCE.base}/images/icons/${encodeURIComponent(name)}`).catch(() => null);
  if (!r?.ok) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}
const server = http.createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = p.startsWith('/__rules/') ? path.join(RULES, p.slice(9)) : path.join(ROOT, p);
  const base = p.startsWith('/__rules/') ? RULES : ROOT;
  const logo = /^\/__rules\/images\/icons\/([^/\\]+)$/.exec(p)?.[1];
  if (logo && file.startsWith(base) && !fs.existsSync(file)) await cacheLogo(file, logo);
  if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const SHOTS = [
  ['popup', 'view=popup', 360, 610],
  ['summary', 'view=dashboard&open=find:sketchy:vulnerable-library', 1280, 1100],
  ['traffic', 'view=dashboard&tab=traffic', 1280, 900],
  ['graphql', 'view=dashboard&tab=traffic/graphql', 1280, 900],
  ['messages', 'view=dashboard&tab=traffic/live', 1280, 900],
  ['storage', 'view=dashboard&tab=storage', 1280, 900],
  ['changes', 'view=dashboard&tab=changes', 1280, 900],
  ['home', 'view=dashboard&home', 1280, 900],
  ['speed', 'view=dashboard&tab=speed', 1280, 1100],
  ['security', 'view=dashboard&tab=security', 1280, 1100],
  ['settings', 'view=options', 1000, 1400],
  ['welcome', 'view=welcome', 1000, 1050, true],
  // layout checks, not used in the README: written only when named
  ['narrow', 'view=dashboard&open=more:risk', 390, 1000, true],
  ['popup-blocking', 'view=popup&protect=on&click=%23protect summary,%23clearData', 360, 760, true],
  ['popup-new', 'view=popup&new', 360, 480, true],
  ['home-narrow', 'view=dashboard&home', 390, 1000, true],
  ['speed-narrow', 'view=dashboard&tab=speed', 390, 1000, true],
  ['requests', 'view=dashboard&tab=traffic/requests', 390, 900, true],
  ['security-narrow', 'view=dashboard&tab=security', 390, 1000, true],
  ['drawer', 'view=dashboard&tab=traffic&click=.traffic .link:not([aria-expanded])', 1280, 900, true],
  ['drawer-narrow', 'view=dashboard&tab=traffic&click=.traffic .link:not([aria-expanded])', 390, 1600, true],
  ['palette', 'view=dashboard&key=ctrl%2Bk&type=cart', 1280, 900, true],
  ['palette-narrow', 'view=dashboard&key=ctrl%2Bk&type=cart', 390, 800, true],
  ['palette-home', 'view=dashboard&home&key=/', 1280, 900, true],
  ['shortcuts', 'view=dashboard&key=?', 1280, 900, true],
];
// Chromium over the DevTools protocol: wait until the page sets document.title = 'READY', then capture.
if (typeof WebSocket !== 'function') { console.error('Needs a global WebSocket: Node 22+, or Node 20 with --experimental-websocket'); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { const { res, rej } = pending.get(d.id); pending.delete(d.id); d.error ? rej(new Error(d.error.message)) : res(d.result); } };
  return { send: (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); }), close: () => ws.close() };
}
async function shoot(name, query, w, h) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sitelore-shot-'));
  const proc = spawn(CHROME, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', `--user-data-dir=${profile}`,
    '--remote-debugging-port=0', `--window-size=${w},${h}`, 'about:blank'], { stdio: 'ignore' });
  try {
    let target;
    // Chromium picks a free port and writes it down, so several runs at once never share a browser
    for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* not up yet */ } }
    if (!target) throw new Error('Chromium did not start');
    const c = await cdp(target.webSocketDebuggerUrl);
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    if (process.env.SCHEME) await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: process.env.SCHEME }] });
    await c.send('Page.navigate', { url: `${origin}/scripts/preview/preview.html?${query}` });
    let title = '';
    for (let i = 0; i < 240 && title !== 'READY'; i++) { await sleep(500); title = (await c.send('Runtime.evaluate', { expression: 'globalThis.previewReady ? "READY" : document.title' })).result.value; }
    if (title !== 'READY') throw new Error('page did not finish in 120 s');
    const { data } = await c.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
    c.close();
    console.log(`ok   ${name}`);
  } catch (e) { console.log(`FAIL ${name}: ${e.message}`); } finally { proc.kill(); }
}
const only = process.argv.slice(2);
for (const [name, query, w, h, extra] of SHOTS) if (only.length ? only.includes(name) : !extra) await shoot(name, query, w, h);
server.close();
