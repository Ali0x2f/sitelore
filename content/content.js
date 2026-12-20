// Content script: harvests what the network layer can't see. Inline JSON, page state blobs,
// forms and hidden inputs, HTML comments, hidden links, feeds, script sources and meta tags.
(() => {
  if (window.__siteloreInjected) return;
  window.__siteloreInjected = true;

  const MAX_BLOB = 512 * 1024;
  // one odd element must not abort the whole harvest: every collector fails on its own
  const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
  const STATE_GLOBALS = [
    '__NEXT_DATA__', '__NUXT__', '__INITIAL_STATE__', '__PRELOADED_STATE__', '__APOLLO_STATE__',
    '__remixContext', '__staticRouterHydrationData', '__REDUX_STATE__', '__APP_STATE__', '__DATA__',
    '__INITIAL_DATA__', '__SERVER_DATA__', '__RELAY_STORE__', 'ytInitialData', '__sveltekit_data',
  ];

  function safeStringify(v) {
    try {
      const s = JSON.stringify(v);
      return s && s.length <= MAX_BLOB ? s : s ? s.slice(0, MAX_BLOB) : null;
    } catch { return null; }
  }

  function collectInline() {
    const blobs = [];
    document.querySelectorAll('script[type="application/ld+json"], script[type="application/json"], script[type="text/x-magento-init"], script[type="application/x-sveltekit-data"]').forEach((s, i) => {
      const text = (s.textContent || '').trim();
      if (!text || text.length > MAX_BLOB) return;
      try {
        JSON.parse(text);
        blobs.push({ kind: s.type === 'application/ld+json' ? 'ld+json' : (s.id || 'app-json'), index: i, text });
      } catch { /* not JSON */ }
    });
    // window globals: Firefox exposes the page's objects through wrappedJSObject (Xray vision)
    const pageWin = window.wrappedJSObject || window;
    for (const g of STATE_GLOBALS) {
      try {
        const v = pageWin[g];
        if (v === undefined || v === null || typeof v === 'function') continue;
        const text = safeStringify(v);
        if (text && text.length > 2) blobs.push({ kind: `window.${g}`, text });
      } catch { /* cross-compartment errors */ }
    }
    return blobs;
  }

  function collectComments() {
    const out = [];
    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_COMMENT);
    let n;
    while ((n = walker.nextNode()) && out.length < 60) {
      const t = (n.nodeValue || '').trim();
      if (t.length >= 4 && !/^\[if |^\[endif|^ko |^\/ko|^\$|^\/?ng|^react-/i.test(t)) out.push(t.slice(0, 400));
    }
    return out;
  }

  function isHidden(el) {
    if (!el.getClientRects().length) return true;
    const cs = getComputedStyle(el);
    return cs.visibility === 'hidden' || cs.opacity === '0';
  }

  function collectLinks() {
    const seen = new Set();
    const links = [];
    const hidden = [];
    document.querySelectorAll('a[href]').forEach((a) => {
      const href = a.href;
      if (!href || seen.has(href) || /^(javascript|mailto|tel):/i.test(href)) return;
      seen.add(href);
      if (links.length < 800) links.push(href);
      try { if (isHidden(a) && hidden.length < 100) hidden.push({ href, text: (a.textContent || '').trim().slice(0, 80) }); } catch { /* */ }
    });
    return { links, hidden };
  }

  function collectFeeds() {
    const out = [];
    document.querySelectorAll('link[rel~="alternate"][type], link[type*="rss"], link[type*="atom"], link[type="application/feed+json"]').forEach((l) => {
      if (/rss|atom|feed|json/i.test(l.type)) out.push({ href: l.href, type: l.type, title: l.title || '' });
    });
    document.querySelectorAll('a[href*="rss"], a[href*="/feed"], a[href$=".xml"]').forEach((a) => {
      if (out.length < 40 && !out.some((f) => f.href === a.href)) out.push({ href: a.href, type: 'link', title: (a.textContent || '').trim().slice(0, 60) });
    });
    return out;
  }

  function collectForms() {
    return [...document.forms].slice(0, 40).map((f) => ({
      action: f.action, method: (f.method || 'get').toUpperCase(), id: f.id || f.name || '',
      fields: safe(() => [...f.elements], []).slice(0, 60).filter((e) => e.name).map((e) => ({
        name: e.name, type: e.type || e.tagName.toLowerCase(),
        hidden: e.type === 'hidden' || (() => { try { return isHidden(e); } catch { return false; } })(),
        // values of hidden inputs are kept short; they're often CSRF tokens (redacted later)
        value: e.type === 'hidden' ? String(e.value || '').slice(0, 80) : undefined,
      })),
    }));
  }

  function collectMeta() {
    const meta = {};
    document.querySelectorAll('meta[name], meta[property]').forEach((m) => {
      const k = (m.getAttribute('name') || m.getAttribute('property') || '').toLowerCase();
      if (/generator|description|application-name|csrf|api|version|build|og:type|og:site_name|robots|framework/.test(k))
        meta[k] = (m.content || '').slice(0, 200);
    });
    return meta;
  }

  function collectHiddenElements() {
    // elements carrying data but not displayed: [hidden], display:none blocks with text, data-* attributes with URLs
    const out = [];
    document.querySelectorAll('[hidden], [style*="display:none"], [style*="display: none"], [aria-hidden="true"]').forEach((el) => {
      if (out.length >= 40) return;
      const text = (el.textContent || '').trim();
      if (text.length > 20) out.push({ tag: el.tagName.toLowerCase(), id: el.id || '', cls: String(el.className || '').slice(0, 60), text: text.slice(0, 200) });
    });
    const dataUrls = [];
    document.querySelectorAll('*').forEach((el) => {
      if (dataUrls.length >= 80) return;
      for (const a of el.attributes) {
        if (a.name.startsWith('data-') && /^(https?:)?\/[\w/.\-?=&%{}]+$/.test(a.value) && a.value.length < 300) {
          dataUrls.push({ attr: a.name, value: a.value });
        }
      }
    });
    return { elements: out, dataUrls };
  }

  // ---- web storage snapshot (localStorage, sessionStorage, IndexedDB names) -------------------
  const MAX_KEYS = 500;
  const MAX_VALUE = 16 * 1024;
  function readArea(area) {
    const out = {};
    try {
      const st = window[area];
      const n = Math.min(st.length, MAX_KEYS);
      for (let i = 0; i < n; i++) {
        const k = st.key(i);
        if (k == null) continue;
        const v = st.getItem(k) ?? '';
        out[k] = { value: v.length > MAX_VALUE ? v.slice(0, MAX_VALUE) : v, size: k.length + v.length, truncated: v.length > MAX_VALUE };
      }
    } catch { /* storage blocked (e.g. sandboxed frame or disabled cookies) */ }
    return out;
  }
  let lastStorageHash = '';
  async function sendStorage(reason) {
    const local = readArea('localStorage');
    const session = readArea('sessionStorage');
    let idb = [];
    try { idb = (await Promise.race([indexedDB.databases(), new Promise((r) => setTimeout(() => r([]), 800))])).map((d) => ({ name: d.name, version: d.version })); } catch { /* */ }
    const sig = JSON.stringify([local, session, idb]);
    if (sig === lastStorageHash && reason !== 'manual') return;
    lastStorageHash = sig;
    browser.runtime.sendMessage({ type: 'storageSnapshot', reason, scope: location.origin, url: location.href, local, session, idb }).catch(() => {});
  }

  function harvest(reason) {
    const { links, hidden } = safe(collectLinks, { links: [], hidden: [] });
    const hiddenEls = safe(collectHiddenElements, { elements: [], dataUrls: [] });
    const payload = {
      type: 'pageInfo', reason,
      page: {
        url: location.href, title: document.title, ts: Date.now(),
        scripts: safe(() => [...document.scripts].map((s) => s.src).filter(Boolean).slice(0, 200), []),
        inlineScriptCount: safe(() => [...document.scripts].filter((s) => !s.src).length, 0),
        meta: safe(collectMeta, {}), feeds: safe(collectFeeds, []), forms: safe(collectForms, []), comments: safe(collectComments, []),
        links, hiddenLinks: hidden, hiddenElements: hiddenEls.elements, dataUrls: hiddenEls.dataUrls,
        text: (document.body?.innerText || '').slice(0, 100000),
      },
      inline: safe(collectInline, []),
    };
    browser.runtime.sendMessage(payload).catch(() => {});
    sendStorage(reason);
  }

  // ---- technology probe: read-only look at meta tags, JS globals and DOM selectors listed by the
  // open-source webappanalyzer rules (the background sends the list; nothing on the page is modified)
  const idle = () => new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 1500 }) : setTimeout(r, 50)));
  function readGlobal(win, path) {
    let o = win;
    for (const part of path.split('.')) {
      if (o == null || (typeof o !== 'object' && typeof o !== 'function')) return undefined;
      o = o[part];
    }
    if (o === undefined || o === null) return undefined;
    if (typeof o === 'string' || typeof o === 'number') return String(o).slice(0, 200);
    if (typeof o === 'boolean') return o ? true : undefined;
    return true;
  }
  async function techProbe() {
    let spec;
    try { spec = await browser.runtime.sendMessage({ type: 'techSpec' }); } catch { return; }
    if (!spec) return;
    const win = window.wrappedJSObject || window;
    const js = {};
    const dom = {};
    for (let i = 0; i < spec.js.length; i++) {
      if (i % 200 === 0) await idle();
      try { const v = readGlobal(win, spec.js[i]); if (v !== undefined) js[spec.js[i]] = v; } catch { /* getter threw */ }
    }
    for (let i = 0; i < spec.dom.length; i++) {
      if (i % 150 === 0) await idle();
      const d = spec.dom[i];
      let el;
      try { el = document.querySelector(d.sel); } catch { continue; }
      if (!el) continue;
      const r = {};
      if (d.attributes.length) { r.attributes = {}; for (const a of d.attributes) { const v = el.getAttribute(a); if (v != null) r.attributes[a] = v.slice(0, 200); } }
      if (d.properties.length) { r.properties = {}; for (const p of d.properties) { try { const v = readGlobal(el.wrappedJSObject || el, p); if (v !== undefined) r.properties[p] = v === true ? '' : v; } catch { /* */ } } }
      if (d.text) r.text = (el.textContent || '').slice(0, 200);
      dom[d.sel] = r;
    }
    const meta = {};
    document.querySelectorAll('meta[name], meta[property], meta[http-equiv]').forEach((m) => {
      const k = (m.getAttribute('name') || m.getAttribute('property') || m.getAttribute('http-equiv') || '').toLowerCase();
      if (k) (meta[k] ||= []).push((m.content || '').slice(0, 300));
    });
    const scripts = [...document.scripts].filter((s) => !s.src).map((s) => s.textContent.slice(0, 20000)).join('\n').slice(0, 200000);
    browser.runtime.sendMessage({ type: 'pageTech', probe: {
      url: location.href, meta, js, dom, scripts,
      html: document.documentElement.outerHTML.slice(0, 400000),
      text: (document.body?.innerText || '').slice(0, 60000),
      scriptSrc: [...document.scripts].map((s) => s.src).filter(Boolean).slice(0, 300),
    } }).catch(() => {});
  }

  // first pass after load, then once more for SPAs that hydrate late, then on URL changes
  const start = () => setTimeout(() => { harvest('load'); setTimeout(() => techProbe().catch(() => {}), 1500); }, 1200);
  if (document.readyState === 'complete') start(); else window.addEventListener('load', start, { once: true });
  let lastUrl = location.href;
  setInterval(() => { if (location.href !== lastUrl) { lastUrl = location.href; setTimeout(() => harvest('navigate'), 1500); } }, 1000);

  // ---- DOM tricks: autofill traps, invisible iframes, click-jacking overlays (read-only checks) -------------------------------------------------------------
  const AUTOFILL = /^(email|tel|tel-national|name|given-name|family-name|street-address|address-line1|address-line2|postal-code|country|organization|cc-number|cc-exp|cc-name|cc-csc|bday|username)$/;
  const invisible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width <= 2 || r.height <= 2 || cs.opacity === '0' || cs.visibility === 'hidden' || r.right < 0 || r.bottom < 0 || r.left > innerWidth + 2000 || cs.clipPath === 'inset(50%)';
  };
  const dom = new Map();
  function scanDom() {
    try {
      const traps = [];
      const FIELDS = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio])';
      document.querySelectorAll(FIELDS).forEach((el) => {
        const ac = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).pop();
        if (ac === 'off' || ac === 'new-password') return;
        const looks = AUTOFILL.test(ac) || /^(e-?mail|phone|tel|mobile|address|street|zip|postcode|city|cc|card(number)?|firstname|lastname)$/i.test(el.name || '');
        if (!looks || !el.form || el.closest('[hidden],details:not([open])')) return;
        // display:none (no boxes) = a closed modal or collapsed section, not a trap
        if (!el.getClientRects().length || !invisible(el)) return;
        // a trap hides extra fields beside fields the user can see and fill in
        const visibleSibling = [...el.form.querySelectorAll(FIELDS)].some((o) => o !== el && o.getClientRects().length && !invisible(o));
        if (visibleSibling) traps.push(ac || el.name);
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
      if (dom.size) browser.runtime.sendMessage({ type: 'watchEvents', frameUrl: location.href, events: [], dom: [...dom.values()] }).catch(() => {});
    } catch { /* ignore */ }
  }
  setTimeout(scanDom, 2500);
  setTimeout(scanDom, 10000);

  // storage changes while the user is on the page (logins, carts, flags): re-snapshot, cheaply
  setInterval(() => sendStorage('interval'), 15000);
  window.addEventListener('pagehide', () => sendStorage('pagehide'));

  browser.runtime.onMessage.addListener((m) => {
    if (m?.type === 'rescan') { harvest('manual'); return Promise.resolve({ ok: true }); }
    if (m?.type === 'visibleCheck') {
      const text = document.body?.innerText || '';
      return Promise.resolve({ visible: (m.values || []).map((v) => text.includes(String(v))) });
    }
    return undefined;
  });
})();
