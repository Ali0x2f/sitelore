// Local test site for the real-Firefox check: JSON API, a GraphQL endpoint (introspection answers with
// the fictional shop schema) and a WebSocket server written on raw sockets (no dependencies).
// The page records what it receives in window.__t so the driver can check SiteLore didn't change it.
import { gzipSync } from 'node:zlib';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';

const SCHEMA = fs.readFileSync(new URL('../preview/shop-schema.json', import.meta.url));

const PACKED = gzipSync(`window.packed = [${Array.from({ length: 5000 }, (_, i) => (i * 7919) % 1000)}];`);
const SIZED = Buffer.from(`window.sized = '${'lamp '.repeat(2000)}';`);
export const WEIGHTS = { get '/'() { return Buffer.byteLength(PAGE); }, '/packed.js': PACKED.length, '/sized.js': SIZED.length };

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>loading</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Store","name":"Test Lamps"}</script>
<script src="/packed.js"></script><script src="/sized.js"></script></head>
<body><h1>Test Lamps</h1><p>A local page for SiteLore's Firefox check.</p>
<script>
const t = window.__t = { received: [], listener: 0, removed: 0, onmessage: 0, onmessageSame: false, opened: false, binary: 0, api: 0, gql: null, errors: [] };
window.addEventListener('error', (e) => t.errors.push(String(e.message)));
(async () => {
  for (const id of [1, 2, 3]) { const r = await fetch('/api/items/' + id); t.api += (await r.json()).id === id ? 1 : 0; }
  const g = await fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ operationName: 'Viewer', query: 'query Viewer { viewer { __typename id firstName } }' }) });
  t.gql = (await g.json()).data.viewer.firstName;
  const ws = new WebSocket('ws://' + location.host + '/ws');
  ws.binaryType = 'arraybuffer';
  const removedFn = () => { t.removed++; };
  ws.addEventListener('message', () => { t.listener++; });
  ws.addEventListener('message', removedFn);
  ws.removeEventListener('message', removedFn);
  const handler = (e) => { t.onmessage++; if (typeof e.data === 'string') t.received.push(JSON.parse(e.data).type); else t.binary += e.data.byteLength; if (t.onmessage === 10) { document.title = 'DONE'; ws.close(1000, 'bye'); } };
  ws.onmessage = handler;
  t.onmessageSame = ws.onmessage === handler;
  ws.onopen = () => { t.opened = true; ws.send(JSON.stringify({ type: 'hello', client: 'web' })); ws.send(JSON.stringify({ type: 'subscribe', channel: 'prices' })); };
})().catch((e) => { t.errors.push(String(e)); document.title = 'FAILED'; });
</script></body></html>`;

// For the protection check: a shop with trackers, a tracking frame, an advertiser only Firefox's lists know, and a
// harmless file host. All names lead to this server (see network.dns.localDomains in firefox-test.mjs), which notes who was asked.
export const TRACKED = { site: 'www.lamps.test', tracker: 'static.hotjar.com', frame: 'tpc.googlesyndication.com', listed: 'ads.flagged.test', files: 'files.lampcdn.test' };
const tracked = (port) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>loading</title></head><body><h1>Tracked lamps</h1>
<script>localStorage.setItem('cart', '3 lamps'); localStorage.setItem('seen', '1'); sessionStorage.setItem('step', '2');</script>
<script src="http://${TRACKED.tracker}:${port}/t.js"></script><script src="http://${TRACKED.listed}:${port}/t.js"></script><script src="http://${TRACKED.files}:${port}/ok.js"></script>
<iframe src="http://${TRACKED.frame}:${port}/frame" width="300" height="80"></iframe>
<script>fetch('/api/items/1').then((r) => r.json()).then((j) => { document.title = j.id === 1 ? 'DONE' : 'FAILED'; });</script></body></html>`;

export function startServer(port = 0) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const host = (req.headers.host || '').split(':')[0];
    server.asked.push(host);
    if (u.pathname === '/tracked') { res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': ['session_id=8f2c1d; HttpOnly; Path=/', 'theme=dark; Path=/tracked', 'visitor=1; Domain=lamps.test; Path=/'] }); res.end(tracked(server.address().port)); return; }
    if (u.pathname === '/t.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end('window.__trackers = (window.__trackers || 0) + 1;'); return; }
    if (u.pathname === '/packed.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'content-encoding': 'gzip' }); res.end(PACKED); return; } // chunked: no length is sent
    if (u.pathname === '/sized.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'content-length': SIZED.length }); res.end(SIZED); return; }
    if (u.pathname === '/ok.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end('window.__files = 1;'); return; }
    if (u.pathname === '/frame') { res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'ad=7; Path=/' }); res.end('<p>ad</p>'); return; }
    if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-powered-by': 'Express' }); res.end(PAGE); return; }
    // a page with an outdated library, plus small stand-ins for the downloaded lists
    if (u.pathname === '/old-jquery' || u.pathname === '/new-jquery') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<!DOCTYPE html><title>jq</title><script>window.jQuery = { fn: { jquery: '${u.pathname === '/old-jquery' ? '3.4.1' : '3.7.1'}' } };</script>`); return; }
    if (u.pathname === '/late-jquery') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<!DOCTYPE html><title>late</title><script>addEventListener('load', () => setTimeout(() => { window.jQuery = { fn: { jquery: '3.4.1' } }; }, 1500));</script>`); return; }
    if (u.pathname === '/vulns.json') { res.end(JSON.stringify({ jquery: { vulnerabilities: [{ atOrAbove: '1.0.3', below: '3.5.0', severity: 'high', identifiers: { CVE: ['CVE-2020-11023'], summary: 'XSS' }, info: [] }] } })); return; }
    if (u.pathname.startsWith('/rules/')) { res.end(u.pathname.endsWith('/j.json') ? JSON.stringify({ jQuery: { cats: [59], js: { 'jQuery.fn.jquery': '([\\d.]+)\\;version:\\1' } } }) : u.pathname.endsWith('/categories.json') ? '{"59":{"name":"JavaScript libraries"}}' : '{}'); return; }
    const m = u.pathname.match(/^\/api\/items\/(\d+)$/);
    if (m) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: +m[1], name: 'Lamp ' + m[1], price: 10 * m[1], tags: ['light'], owner: { id: 7, email: 'owner@example.com' } })); return; }
    if (u.pathname === '/graphql') {
      if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(body.includes('__schema') ? SCHEMA : JSON.stringify({ data: { viewer: { __typename: 'Customer', id: 'u1', firstName: 'Ada' } } }));
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  server.asked = [];
  server.on('upgrade', (req, sock) => {
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = (data, op = 1) => {
      const p = Buffer.isBuffer(data) ? data : Buffer.from(data);
      const head = p.length < 126 ? Buffer.from([0x80 | op, p.length]) : Buffer.from([0x80 | op, 126, p.length >> 8, p.length & 255]);
      sock.write(Buffer.concat([head, p]));
    };
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 2) {
        const op = buf[0] & 15;
        let len = buf[1] & 127, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        const need = off + 4 + len;
        if (buf.length < need) return;
        const mask = buf.subarray(off, off + 4);
        const p = Buffer.from(buf.subarray(off + 4, need));
        for (let i = 0; i < p.length; i++) p[i] ^= mask[i & 3];
        buf = buf.subarray(need);
        if (op === 8) { send(p, 8); sock.end(); return; }
        if (op !== 1) continue;
        const msg = JSON.parse(p.toString());
        if (msg.type === 'subscribe') {
          let i = 0;
          const timer = setInterval(() => {
            send(JSON.stringify({ type: 'tick', sym: 'LAMP', price: 100 + i, ts: Date.now() }));
            if (++i === 8) { clearInterval(timer); send(Buffer.from([1, 2, 3, 4]), 2); }
          }, 40);
        } else send(JSON.stringify({ type: 'welcome', session: 'ws_' + crypto.randomBytes(3).toString('hex') }));
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r(server)));
}
