// WebSocket message capture (opt-in, document_start, every frame of captured sites).
// Firefox's webRequest API only sees the WebSocket handshake, never the messages, so this script
// hooks WebSocket.prototype in the page (send, addEventListener, onmessage) with exportFunction.
// Every hook calls the original unchanged; SiteLore only adds its own read-only 'message' listener
// to each socket. EventTarget and the WebSocket constructor are deliberately left alone.
(() => {
  const pw = window.wrappedJSObject;
  if (!pw || typeof exportFunction !== 'function' || window.__siteloreWS || !pw.WebSocket) return;
  window.__siteloreWS = true;

  const MAX_TEXT = 4096;          // characters kept per frame
  const MAX_PER_SEC = 25;         // frames with content per socket per second; the rest are counted only
  const sockets = new WeakMap();  // socket -> info
  let nextId = 1;
  let queue = [];
  let meta = [];
  let timer = null;

  function flush() {
    timer = null;
    if (!queue.length && !meta.length) return;
    const frames = queue; const socks = meta;
    queue = []; meta = [];
    browser.runtime.sendMessage({ type: 'wsFrames', frames, sockets: socks, page: location.href }).catch(() => {});
  }
  const schedule = () => { if (!timer) timer = setTimeout(flush, 1000); };

  function decode(data) {
    if (typeof data === 'string') return { text: data.slice(0, MAX_TEXT), size: data.length };
    try {
      // A page ArrayBuffer/Blob reaches us behind an Xray wrapper that hides byteLength/size: read them
      // from the unwrapped object (read-only; nothing is written back to the page).
      const raw = (data && data.wrappedJSObject) || data;
      const len = raw && raw.byteLength;
      if (typeof len === 'number') { // ArrayBuffer / typed array
        let text = null;
        try {
          const n = Math.min(len, MAX_TEXT);
          const bytes = new Uint8Array(raw.buffer ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + n) : raw.slice(0, n));
          text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          if (/[\x00-\x08\x0e-\x1f]/.test(text)) text = null;
        } catch { text = null; }
        return { text, size: len, binary: 'arraybuffer' };
      }
      if (raw && typeof raw.size === 'number') return { text: null, size: raw.size, binary: 'blob' };
    } catch { /* cross-compartment oddity: size unknown */ }
    return { text: null, size: 0, binary: 'unknown' };
  }

  function push(info, dir, data) {
    try {
      const now = Date.now();
      const sec = Math.floor(now / 1000);
      if (info.sec !== sec) { info.sec = sec; info.n = 0; }
      const d = decode(data);
      const keep = ++info.n <= MAX_PER_SEC;
      queue.push({ s: info.id, dir, ts: now, size: d.size, data: keep ? d.text : null, binary: d.binary, dropped: keep ? undefined : true });
      if (queue.length > 400) flush(); else schedule();
    } catch { /* never break the page */ }
  }

  // one identity per socket: the Xray view (native methods, page overrides invisible)
  const xray = (o) => { try { return typeof XPCNativeWrapper === 'function' ? XPCNativeWrapper(o) : o; } catch { return o; } };
  const infoOf = (o) => sockets.get(xray(o));

  function hook(raw) {
    try {
      const ws = xray(raw);
      if (!ws || sockets.has(ws)) return;
      const info = { id: `${nextId++}`, sec: 0, n: 0 };
      sockets.set(ws, info);
      meta.push({ s: info.id, url: String(ws.url || ''), protocol: String(ws.protocol || ''), ts: Date.now() });
      ws.addEventListener('message', (e) => push(info, 'in', e.data));
      ws.addEventListener('close', (e) => { meta.push({ s: info.id, url: String(ws.url || ''), closed: { code: e.code, reason: String(e.reason || '').slice(0, 120), clean: !!e.wasClean }, ts: Date.now() }); schedule(); });
      schedule();
    } catch { /* ignore */ }
  }

  const proto = pw.WebSocket.prototype;
  try {
    const send = proto.send;
    exportFunction(function (data) { try { hook(this); push(infoOf(this), 'out', data); } catch { /* */ } return send.call(this, data); }, proto, { defineAs: 'send' });
  } catch { /* ignore */ }
  try {
    // own property on WebSocket.prototype only, shadowing EventTarget's for sockets
    const add = pw.EventTarget.prototype.addEventListener;
    exportFunction(function (type, ...rest) { try { if (type === 'message' || type === 'open') hook(this); } catch { /* */ } return add.call(this, type, ...rest); }, proto, { defineAs: 'addEventListener' });
  } catch { /* ignore */ }
  try {
    const desc = Object.getOwnPropertyDescriptor(proto, 'onmessage');
    if (desc?.set && desc.get) {
      Reflect.defineProperty(proto, 'onmessage', {
        configurable: true, enumerable: desc.enumerable,
        get: exportFunction(function () { return desc.get.call(this); }, pw),
        set: exportFunction(function (v) { try { hook(this); } catch { /* */ } desc.set.call(this, v); }, pw),
      });
    }
  } catch { /* ignore */ }
  try {
    const desc = Object.getOwnPropertyDescriptor(proto, 'onopen');
    if (desc?.set && desc.get) {
      Reflect.defineProperty(proto, 'onopen', {
        configurable: true, enumerable: desc.enumerable,
        get: exportFunction(function () { return desc.get.call(this); }, pw),
        set: exportFunction(function (v) { try { hook(this); } catch { /* */ } desc.set.call(this, v); }, pw),
      });
    }
  } catch { /* ignore */ }
  window.addEventListener('pagehide', flush);
})();
