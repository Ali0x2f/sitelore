// Runtime watcher (document_start, every frame). It wraps sensitive page APIs with Firefox's
// exportFunction, so it works even under a strict CSP. Every wrapper calls the original and returns
// its result unchanged: the page is never blocked or altered, we only count who called what.
(() => {
  const pw = window.wrappedJSObject;
  if (!pw || typeof exportFunction !== 'function' || window.__siteloreWatch) return;
  window.__siteloreWatch = true;

  const events = new Map(); // api|script -> {api, script, count, detail, inactive}
  const dom = new Map();
  const apiCalls = {};
  const navProps = new Map(); // script -> Set(prop)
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
        return orig.apply(this, args);
      }, proto, { defineAs: name });
    } catch { /* ignore */ }
  }

  function wrapGetter(proto, prop, before) {
    try {
      const desc = Object.getOwnPropertyDescriptor(proto, prop);
      if (!desc || !desc.get) return;
      const get = desc.get;
      Object.defineProperty(proto, prop, {
        configurable: true, enumerable: desc.enumerable,
        get: exportFunction(function () { try { before.call(this); } catch { /* */ } return get.call(this); }, pw),
        set: desc.set,
      });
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
  const NAV = ['plugins', 'mimeTypes', 'hardwareConcurrency', 'deviceMemory', 'platform', 'languages', 'webdriver', 'maxTouchPoints', 'connection', 'doNotTrack', 'vendor', 'oscpu', 'buildID', 'productSub', 'pdfViewerEnabled'];
  for (const prop of NAV) {
    wrapGetter(pw.Navigator?.prototype, prop, function () {
      const k = `nav.${prop}`;
      const n = (apiCalls[k] = (apiCalls[k] || 0) + 1);
      if (n > 5) return;
      const s = caller();
      const set = navProps.get(s) || new Set();
      set.add(prop);
      navProps.set(s, set);
      if (prop === 'hardwareConcurrency') record('navigator.hwc', 'hardwareConcurrency', { always: true });
      if (set.size >= 6) record('navigator.enum', `${set.size} props: ${[...set].slice(0, 8).join(',')}`, { always: true });
    });
  }

  // ---- input capture -----------------------------------------------------------------------
  const KEY_EVENTS = new Set(['keydown', 'keyup', 'keypress', 'input', 'paste', 'copy', 'beforeinput', 'compositionend']);
  wrapMethod(pw.EventTarget?.prototype, 'addEventListener', function (a) {
    const type = String(a[0]);
    if (type === 'beforeunload') { record('beforeunload', 'beforeunload'); return; }
    if (!KEY_EVENTS.has(type)) return;
    const t = this;
    const isDocLevel = t === pw || t === pw.document || t === pw.document?.body || t === pw.document?.documentElement;
    const isField = t instanceof pw.HTMLInputElement || t instanceof pw.HTMLTextAreaElement || t instanceof pw.HTMLFormElement;
    if (isDocLevel || isField) record('listen.keys', `${type}@${isDocLevel ? 'document' : 'field'}`);
  });
  wrapGetter(pw.HTMLInputElement?.prototype, 'value', function () {
    const type = (this.type || '').toLowerCase();
    const ac = (this.autocomplete || '').toLowerCase();
    if (type === 'password' || type === 'email' || type === 'tel' || ac.startsWith('cc-')) record('input.read-sensitive', ac.startsWith('cc-') ? 'card' : type);
  });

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
  wrapMethod(pw, 'eval', function () { record('eval', 'eval'); });
  wrapMethod(pw, 'setTimeout', function (a) { if (typeof a[0] === 'string') record('eval', 'setTimeout(string)'); });
  wrapMethod(pw, 'setInterval', function (a) { if (typeof a[0] === 'string') record('eval', 'setInterval(string)'); });

  // ---- DOM tricks (after load) -------------------------------------------------------------
  const AUTOFILL = /^(email|tel|tel-national|name|given-name|family-name|street-address|address-line1|address-line2|postal-code|country|organization|cc-number|cc-exp|cc-name|cc-csc|bday|username)$/;
  const invisible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width <= 2 || r.height <= 2 || cs.opacity === '0' || cs.visibility === 'hidden' || r.right < 0 || r.bottom < 0 || r.left > innerWidth + 2000 || cs.clipPath === 'inset(50%)';
  };
  function scanDom() {
    try {
      const traps = [];
      document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio])').forEach((el) => {
        const ac = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).pop();
        if (ac === 'off' || ac === 'new-password') return;
        const looks = AUTOFILL.test(ac) || /^(e-?mail|phone|tel|mobile|address|street|zip|postcode|city|cc|card(number)?|firstname|lastname)$/i.test(el.name || '');
        if (looks && invisible(el) && !el.closest('[hidden],details:not([open])')) traps.push(ac || el.name);
      });
      if (traps.length >= 1) dom.set('autofill', { kind: 'autofill-trap', key: traps.join(','), detail: [...new Set(traps)].join(', '), page: location.href });
      document.querySelectorAll('iframe[src]').forEach((f) => {
        try {
          const u = new URL(f.src, location.href);
          if (u.hostname !== location.hostname && invisible(f)) dom.set('if:' + u.hostname, { kind: 'hidden-iframe', key: u.hostname, detail: u.hostname, page: location.href });
        } catch { /* */ }
      });
      const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      if (el && el !== document.body && el !== document.documentElement) {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (Number(cs.opacity) < 0.05 && r.width * r.height > innerWidth * innerHeight * 0.8 && cs.pointerEvents !== 'none') {
          dom.set('overlay', { kind: 'overlay', key: el.tagName + (el.id || ''), detail: `<${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}> opacity ${cs.opacity}`, page: location.href });
        }
      }
      if (dom.size) dirty = true;
    } catch { /* ignore */ }
  }
  window.addEventListener('load', () => { setTimeout(scanDom, 2500); setTimeout(scanDom, 10000); }, { once: true });

  // ---- reporting ---------------------------------------------------------------------------
  function flush() {
    if (!dirty) return;
    dirty = false;
    browser.runtime.sendMessage({ type: 'watchEvents', frameUrl: location.href, events: [...events.values()], dom: [...dom.values()] }).catch(() => {});
  }
  setInterval(flush, 3000);
  window.addEventListener('pagehide', flush);
})();
