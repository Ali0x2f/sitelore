// WebSocket message understanding: protocol + message type for each frame, so thousands of frames
// fold into a short list of message types with merged JSON shapes. Pure: no browser APIs.
import { infer, merge } from './schema.js';
import { truncate } from './util.js';

export const MAX_TYPES_PER_SOCKET = 120;
const DISCRIMINATORS = ['type', 'event', 'action', 'method', 'op', 'cmd', 'command', 'topic', 'channel', 't', 'e', 'kind', 'name', 'messageType', 'message_type', 'msg'];
const GQL_WS = new Set(['connection_init', 'connection_ack', 'connection_error', 'connection_terminate', 'subscribe', 'start', 'next', 'data', 'complete', 'stop', 'error', 'ka', 'ping', 'pong']);
const STOMP = /^(CONNECT|STOMP|CONNECTED|SEND|SUBSCRIBE|UNSUBSCRIBE|MESSAGE|RECEIPT|ERROR|ACK|NACK|BEGIN|COMMIT|ABORT|DISCONNECT)\r?\n/;
const ENGINE_IO = { 0: 'open', 1: 'close', 2: 'ping', 3: 'pong', 5: 'upgrade', 6: 'noop' };
const SOCKET_IO = { 0: 'connect', 1: 'disconnect', 2: 'event', 3: 'ack', 4: 'connect_error', 5: 'binary_event', 6: 'binary_ack' };

const label = (v) => (typeof v === 'string' ? (v.length && v.length <= 60 && !/\s{2,}|[\n{}]/.test(v) ? v : null) : typeof v === 'number' && Number.isInteger(v) && Math.abs(v) < 1e6 ? String(v) : null);

function tryJSON(s) { try { return JSON.parse(s); } catch { return undefined; } }

/** Message type of a parsed JSON value (object or array) using common discriminator fields. */
function jsonType(v) {
  if (Array.isArray(v)) {
    // Phoenix channels: [join_ref, ref, topic, event, payload]
    if (v.length === 5 && typeof v[2] === 'string' && typeof v[3] === 'string') return { proto: 'phoenix', type: v[3], payload: v[4] };
    const first = label(v[0]);
    if (first && typeof v[0] === 'string') return { proto: 'json', type: first, payload: v.length === 2 ? v[1] : v.slice(1) };
    return { proto: 'json', type: '(array)', payload: v };
  }
  if (!v || typeof v !== 'object') return { proto: 'json', type: '(value)', payload: v };
  if (v.jsonrpc) {
    const type = label(v.method) || (v.error ? 'error' : 'result');
    return { proto: 'json-rpc', type, payload: v.params ?? v.result ?? v.error };
  }
  if (typeof v.type === 'string' && GQL_WS.has(v.type) && ('id' in v || 'payload' in v || /^connection_|^(ka|ping|pong)$/.test(v.type))) {
    const q = v.payload?.query;
    const op = v.payload?.operationName || (typeof q === 'string' && q.match(/(query|mutation|subscription)\s+(\w+)/)?.[2]);
    return { proto: 'graphql-ws', type: op ? `${v.type} ${op}` : v.type, payload: v.payload };
  }
  // Discord-style {op, t}: the event name lives in t
  if ('op' in v && typeof v.t === 'string') return { proto: 'json', type: label(v.t) || `op ${v.op}`, payload: v.d ?? v };
  for (const k of DISCRIMINATORS) {
    const l = label(v[k]);
    if (l) return { proto: 'json', type: k === 'type' ? l : `${k}=${l}`, payload: v };
  }
  return { proto: 'json', type: '(object)', payload: v };
}

/**
 * Classify one frame.
 * @param {string|null} text  frame text (null for binary frames we could not decode)
 * @param {string} [binary]   'arraybuffer' | 'blob' when the frame was binary
 * @returns {{proto, type, payload}} payload is the JSON part worth a schema (undefined when none)
 */
export function parseFrame(text, binary) {
  if (text == null) return { proto: 'binary', type: binary ? `(binary ${binary})` : '(binary)' };
  const s = String(text);
  const t = s.trim();
  if (!t) return { proto: 'text', type: '(empty)' };
  // SignalR: JSON records terminated by \x1e (record separator)
  if (s.includes('\x1e')) {
    const rec = tryJSON(s.split('\x1e')[0]);
    if (rec && typeof rec === 'object') {
      const kinds = { 1: 'invocation', 2: 'stream item', 3: 'completion', 4: 'stream invocation', 5: 'cancel', 6: 'ping', 7: 'close' };
      return { proto: 'signalr', type: label(rec.target) || kinds[rec.type] || (rec.protocol ? 'handshake' : '(record)'), payload: rec.arguments ?? rec.result ?? rec };
    }
  }
  // STOMP frames: COMMAND\nheaders\n\nbody\0
  const stomp = t.match(STOMP);
  if (stomp) {
    const [head, ...rest] = s.split(/\r?\n\r?\n/);
    const dest = head.match(/^destination:(.+)$/m)?.[1]?.trim();
    const body = rest.join('\n\n').replace(/\0+$/, '');
    return { proto: 'stomp', type: dest ? `${stomp[1]} ${truncate(dest, 60)}` : stomp[1], payload: tryJSON(body) };
  }
  // engine.io / socket.io: "0{…}", "2", "3", "40", "42[\"event\",{…}]", "42/chat,1[\"e\"]"
  const eio = t.match(/^([0-6])(?:([0-6])(\/[^,[{]*,)?(\d+)?)?([[{][\s\S]*)?$/);
  if (eio && (eio[1] !== '4' || eio[2] !== undefined) && (eio[5] !== undefined ? tryJSON(eio[5]) !== undefined : t.length <= 2)) {
    const json = eio[5] !== undefined ? tryJSON(eio[5]) : undefined;
    const ns = eio[3] ? eio[3].slice(0, -1) + ' ' : '';
    if (eio[1] !== '4') return { proto: 'socket.io', type: `engine ${ENGINE_IO[eio[1]]}`, payload: json };
    const kind = SOCKET_IO[eio[2]];
    if ((kind === 'event' || kind === 'binary_event') && Array.isArray(json) && typeof json[0] === 'string') {
      return { proto: 'socket.io', type: `${ns}${truncate(json[0], 60)}`, payload: json.length === 2 ? json[1] : json.slice(1) };
    }
    return { proto: 'socket.io', type: `${ns}${kind}`, payload: json };
  }
  if (t[0] === '{' || t[0] === '[') {
    const v = tryJSON(t);
    if (v !== undefined) return jsonType(v);
    // long frames are cut by the capture limit: the message type is usually near the start
    if (s.length >= 4000) {
      const head = t.slice(0, 600);
      if (t[0] === '[') { const l = label(head.match(/^\[\s*"([^"\\]{1,60})"/)?.[1]); if (l) return { proto: 'json', type: l }; }
      for (const k of DISCRIMINATORS) {
        const l = label(head.match(new RegExp(`"${k}"\\s*:\\s*"([^"\\\\]{1,60})"`))?.[1]);
        if (l) return { proto: 'json', type: k === 'type' ? l : `${k}=${l}` };
      }
      return { proto: 'json', type: '(long message)' };
    }
  }
  if (/^(ping|pong|heartbeat|hb|keepalive|ka)$/i.test(t)) return { proto: 'text', type: t.toLowerCase() };
  return { proto: 'text', type: '(text)' };
}

export function newSocketSummary(ts) {
  return { in: 0, out: 0, bytesIn: 0, bytesOut: 0, protos: [], messages: {}, closes: {}, sockets: 0, firstFrame: ts, lastFrame: ts };
}

/** A frame over the per-second budget: counted, not parsed. */
export function countDropped(ws, frame) {
  const w = ws || newSocketSummary(frame.ts);
  const dir = frame.dir === 'out' ? 'out' : 'in';
  w[dir]++;
  w[dir === 'in' ? 'bytesIn' : 'bytesOut'] += frame.size || 0;
  w.dropped = (w.dropped || 0) + 1;
  w.lastFrame = Math.max(w.lastFrame || 0, frame.ts || 0);
  return w;
}

/**
 * Fold one frame into a socket summary kept on the endpoint (ep.ws).
 * Message types are keyed by direction: "in trade", "out subscribe".
 */
export function absorbFrame(ws, frame) {
  const w = ws || newSocketSummary(frame.ts);
  const dir = frame.dir === 'out' ? 'out' : 'in';
  w[dir]++;
  w[dir === 'in' ? 'bytesIn' : 'bytesOut'] += frame.size || 0;
  w.lastFrame = Math.max(w.lastFrame || 0, frame.ts || 0);
  const p = parseFrame(frame.data, frame.binary);
  if (!w.protos.includes(p.proto) && w.protos.length < 6) w.protos.push(p.proto);
  let key = `${dir} ${p.type}`;
  if (!w.messages[key] && Object.keys(w.messages).length >= MAX_TYPES_PER_SOCKET) key = `${dir} (other types)`;
  const m = w.messages[key] || (w.messages[key] = { dir, type: key.slice(dir.length + 1), proto: p.proto, count: 0, bytes: 0, first: frame.ts, last: frame.ts, schema: null, example: null });
  m.count++;
  m.bytes += frame.size || 0;
  m.last = frame.ts;
  if (p.payload !== undefined && p.payload !== null && typeof p.payload === 'object') {
    m.schema = merge(m.schema, infer(p.payload));
    if (!m.example && frame.data) m.example = truncate(String(frame.data), 600);
  }
  return { ws: w, parsed: p, key };
}
