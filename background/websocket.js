// WebSocket messages from content/wscapture.js: each socket is an endpoint (category websocket, the
// same record the handshake creates), its frames fold into message types with merged JSON shapes
// (ep.ws), and the most recent frames are kept for the dashboard's frame log.
import * as kb from './kb.js';
import * as pipeline from './pipeline.js';
import { isEnabled } from './settings.js';
import { blocks } from './protect.js';
import { absorbFrame, countDropped } from '../lib/wsframes.js';
import { templateUrl } from '../lib/template.js';
import { safeUrl, originOf, isThirdParty, truncate } from '../lib/util.js';

const socketsByTab = new Map(); // `${tabId}:${frameId}:${s}` -> { endpointId, origin }
let buffer = [];
let flushTimer = null;
const pruneDue = new Set();

async function flushFrames() {
  flushTimer = null;
  const batch = buffer; buffer = [];
  if (batch.length) await kb.putMany('wsframes', batch);
  for (const origin of pruneDue) await kb.pruneRequests(origin, kb.WS_FRAME_CAP_PER_SITE, 'wsframes');
  pruneDue.clear();
}

export async function handleFrames({ frames = [], sockets = [], page, sender }) {
  const top = originOf(sender?.tab?.url);
  if (!top || !(await isEnabled(top))) return { ignored: true };
  const topHost = safeUrl(top).hostname;
  const tabKey = `${sender.tab.id}:${sender.frameId || 0}`;

  for (const m of sockets.slice(0, 50)) {
    const u = safeUrl(m.url);
    if (!u || !/^wss?:$/.test(u.protocol) || blocks(top, u.href)) continue;
    const key = `${tabKey}:${m.s}`;
    let ref = socketsByTab.get(key);
    if (!ref) {
      const ep = await pipeline.upsertEndpoint({
        origin: top, method: 'GET', template: templateUrl(u.href, top), category: 'websocket',
        host: u.host, thirdParty: isThirdParty(u.hostname, topHost), source: 'websocket', exampleUrl: u.href,
      });
      ep.ws = ep.ws || null;
      ref = { endpointId: ep.id, origin: top };
      socketsByTab.set(key, ref);
      if (socketsByTab.size > 2000) socketsByTab.delete(socketsByTab.keys().next().value);
      if (!m.closed) {
        ep.wsInfo = ep.wsInfo || { opened: 0, protocols: [], closes: {} };
        ep.wsInfo.opened++;
        if (m.protocol && !ep.wsInfo.protocols.includes(m.protocol)) ep.wsInfo.protocols.push(truncate(m.protocol, 60));
        if (page) { const p = templateUrl(page, top); if (!ep.pages.includes(p) && ep.pages.length < 10) ep.pages.push(p); }
      }
      pipeline.putCachedEndpoint(ep);
    }
    if (m.closed) {
      const ep = pipeline.getCachedEndpoint(ref.endpointId);
      if (ep) {
        ep.wsInfo = ep.wsInfo || { opened: 0, protocols: [], closes: {} };
        const c = String(m.closed.code);
        ep.wsInfo.closes[c] = (ep.wsInfo.closes[c] || 0) + 1;
        if (m.closed.reason) ep.wsInfo.lastCloseReason = m.closed.reason;
        pipeline.putCachedEndpoint(ep);
      }
    }
  }

  let stored = 0;
  for (const f of frames.slice(0, 2000)) {
    const ref = socketsByTab.get(`${tabKey}:${f.s}`);
    if (!ref) continue;
    const ep = pipeline.getCachedEndpoint(ref.endpointId);
    if (!ep) continue;
    const frame = { dir: f.dir === 'out' ? 'out' : 'in', ts: Number(f.ts) || Date.now(), size: Number(f.size) || 0, data: typeof f.data === 'string' ? f.data.slice(0, 4096) : null, binary: f.binary ? String(f.binary).slice(0, 20) : undefined };
    if (f.dropped) {
      // over the per-second budget: counted, not parsed or stored
      ep.ws = countDropped(ep.ws, frame);
      pipeline.putCachedEndpoint(ep);
      continue;
    }
    const r = absorbFrame(ep.ws, frame);
    ep.ws = r.ws;
    buffer.push({ origin: ref.origin, endpointId: ep.id, socket: `${tabKey}:${f.s}`, ts: frame.ts, dir: frame.dir, size: frame.size, proto: r.parsed.proto, type: r.parsed.type, data: frame.data == null ? null : frame.data.slice(0, 2048), binary: frame.binary });
    stored++;
    pipeline.putCachedEndpoint(ep);
  }
  if (stored) {
    pruneDue.add(top);
    pipeline.markSiteDirty(top);
    if (!flushTimer) flushTimer = setTimeout(() => flushFrames().catch((e) => console.error('[sitelore] ws', e)), 1500);
  }
  return { ok: true, stored };
}

export async function getFrames({ origin, endpointId, limit = 500 }) {
  await flushFrames();
  const list = endpointId ? await kb.byIndex('wsframes', 'endpointId', endpointId) : await kb.byIndex('wsframes', 'origin', origin);
  return list.slice(-limit).reverse();
}

/** Drop frames and socket references of a site (after wipe/import). */
export function forget(origin) {
  buffer = buffer.filter((f) => f.origin !== origin);
  pruneDue.delete(origin);
  for (const [k, ref] of socketsByTab) if (ref.origin === origin) socketsByTab.delete(k);
}
