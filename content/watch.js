// Runtime watcher (opt-in \"deep watch\", document_start, every frame of captured sites). It wraps sensitive page APIs with Firefox's
// exportFunction, so it works even under a strict CSP. Every wrapper calls the original and returns
// its result unchanged: the page is never blocked or altered, we only count who called what.
(() => {
  const pw = window.wrappedJSObject;
  if (!pw || typeof exportFunction !== 'function' || window.__siteloreWatch) return;
  window.__siteloreWatch = true;

  const events = new Map(); // api|script -> {api, script, count, detail, inactive}
  const dom = new Map();
  const apiCalls = {};
  const measureCount = new Map();
  let dirty = false;

  function caller() {
    const st = new Error().stack || '';
    for (const line of st.split('\n')) {
      const m = line.match(/@((?:https?|blob):[^\s]+?):\d+:\d+$/);
      if (m) return m[1].replace(/^blob:/, '');
    }
    return location.href;
  }
  const inactive = () => { try { return !navigator.userActivation?.isActive; } catch { return false; } };

  /** Record an API use. Stack walks are sampled so hot paths stay cheap. */
  function record(api, detail, { always = false } = {}) {
    try {
      const n = (apiCalls[api] = (apiCalls[api] || 0) + 1);
      if (!always && n > 30 && n % 100 !== 0) return;
      const script = caller();
      const key = `${api}|${script}`;
      const e = events.get(key) || { api, script, count: 0, detail: '', inactive: false };
      e.count++;
      if (detail && !String(e.detail).includes(detail)) e.detail = (e.detail ? e.detail + ', ' : '') + detail;
      if (inactive()) e.inactive = true;
      events.set(key, e);
      dirty = true;
      return script;
    } catch { return null; }
  }

  function wrapMethod(proto, name, before) {
    try {
      if (!proto) return;
      const orig = proto[name];
      if (typeof orig !== 'function') return;
      exportFunction(function (...args) {
        try { before.call(this, args); } catch { /* never break the page */ }
        // not orig.apply(): `args` belongs to this script, and a function of the page may not read it
        return Reflect.apply(orig, this, args);
      }, proto, { defineAs: name });
    } catch { /* ignore */ }
  }

  // ---- fingerprinting --------------------------------------------------------------------
  const small = (w, h) => w * h > 0 && w * h <= 400 * 400;
  wrapMethod(pw.HTMLCanvasElement?.prototype, 'toDataURL', function () { if (small(this.width, this.height)) record('canvas.read', `toDataURL ${this.width}x${this.height}`); });
  wrapMethod(pw.HTMLCanvasElement?.prototype, 'toBlob', function () { if (small(this.width, this.height)) record('canvas.read', `toBlob ${this.width}x${this.height}`); });
  wrapMethod(pw.CanvasRenderingContext2D?.prototype, 'getImageData', function (a) { if (small(a[2], a[3])) record('canvas.read', `getImageData ${a[2]}x${a[3]}`); });
  wrapMethod(pw.CanvasRenderingContext2D?.prototype, 'measureText', function () {
    const n = (apiCalls.measureText = (apiCalls.measureText || 0) + 1);
    if (n === 1 || n % 50 === 0) {
      const s = caller();
      const c = (measureCount.get(s) || 0) + (n === 1 ? 1 : 50);
      measureCount.set(s, c);
      if (c >= 50) record('font.probe', `measureText ≥${c}`, { always: true });
    }
  });
  wrapMethod(pw.FontFaceSet?.prototype, 'check', function () { if ((apiCalls.fontcheck = (apiCalls.fontcheck || 0) + 1) >= 20 && apiCalls.fontcheck % 20 === 0) record('font.probe', `fonts.check ≥${apiCalls.fontcheck}`, { always: true }); });
  for (const P of [pw.WebGLRenderingContext?.prototype, pw.WebGL2RenderingContext?.prototype]) {
    wrapMethod(P, 'getParameter', function (a) { if (a[0] === 37445 || a[0] === 37446) record('webgl.renderer', 'UNMASKED_VENDOR/RENDERER'); });
  }
  wrapMethod(pw.OfflineAudioContext?.prototype, 'startRendering', function () { record('audio.offline', 'OfflineAudioContext'); });
  wrapMethod(pw.Navigator?.prototype, 'getBattery', function () { record('battery', 'getBattery'); });
  wrapMethod(pw.RTCPeerConnection?.prototype, 'createOffer', function () { record('webrtc', 'createOffer'); });
  wrapMethod(pw.RTCPeerConnection?.prototype, 'createDataChannel', function () { record('webrtc', 'createDataChannel'); });
  // Navigator getters, addEventListener and the input value getter are deliberately NOT wrapped:
  // redefining them is what anti-bot systems detect, and it broke logins/challenges on some sites.

  // ---- manipulation ------------------------------------------------------------------------
  wrapMethod(pw.Clipboard?.prototype, 'readText', function () { record('clipboard.read', 'readText', { always: true }); });
  wrapMethod(pw.Clipboard?.prototype, 'read', function () { record('clipboard.read', 'read', { always: true }); });
  wrapMethod(pw.Clipboard?.prototype, 'writeText', function () { record('clipboard.write', 'writeText', { always: true }); });
  wrapMethod(pw.Document?.prototype, 'execCommand', function (a) { const c = String(a[0]).toLowerCase(); if (c === 'copy' || c === 'cut') record('clipboard.write', `execCommand(${c})`, { always: true }); });
  wrapMethod(pw, 'open', function (a) { if (inactive()) record('popup', String(a[0] || '').slice(0, 120), { always: true }); });
  const pushTimes = [];
  let flooded = false;
  wrapMethod(pw.History?.prototype, 'pushState', function () {
    const now = Date.now();
    pushTimes.push(now);
    while (pushTimes.length && now - pushTimes[0] > 2000) pushTimes.shift();
    if (pushTimes.length >= 8 && !flooded) { flooded = true; record('history.flood', `${pushTimes.length} pushState in 2s`, { always: true }); }
  });
  wrapMethod(pw.Notification, 'requestPermission', function () { if (inactive()) record('permission.noclick', 'notifications', { always: true }); });
  wrapMethod(pw.Geolocation?.prototype, 'getCurrentPosition', function () { if (inactive()) record('permission.noclick', 'geolocation', { always: true }); });
  wrapMethod(pw.Geolocation?.prototype, 'watchPosition', function () { if (inactive()) record('permission.noclick', 'geolocation', { always: true }); });

  // ---- code tricks -------------------------------------------------------------------------
  wrapMethod(pw.WebAssembly, 'instantiate', function () { record('wasm', 'instantiate'); });
  wrapMethod(pw.WebAssembly, 'instantiateStreaming', function () { record('wasm', 'instantiateStreaming'); });
  wrapMethod(pw.WebAssembly, 'compile', function () { record('wasm', 'compile'); });
  // eval is NOT wrapped: a wrapper turns direct eval into indirect eval and changes its scope.

  // ---- reporting ---------------------------------------------------------------------------
  function flush() {
    if (!dirty) return;
    dirty = false;
    browser.runtime.sendMessage({ type: 'watchEvents', frameUrl: location.href, events: [...events.values()], dom: [...dom.values()] }).catch(() => {});
  }
  setInterval(flush, 3000);
  window.addEventListener('pagehide', flush);
})();
