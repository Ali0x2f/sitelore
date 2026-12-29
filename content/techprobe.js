// Read-only technology probe shared by the page harvester (captured sites), the popup's quick
// glance (any page, run once when you open the popup) and the vulnerability check (twice per page load at most). It reads meta tags, JS globals, DOM selectors
// and HTML listed by the open-source webappanalyzer rules; nothing on the page is modified or sent
// anywhere but the extension's own background page.
(() => {
  if (typeof globalThis.__siteloreTechProbe === 'function') return;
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
  globalThis.__siteloreTechProbe = async (spec, { yieldEvery = true, light = false } = {}) => {
    const win = window.wrappedJSObject || window;
    const js = {};
    const dom = {};
    for (let i = 0; i < spec.js.length; i++) {
      if (yieldEvery && i % 200 === 0) await idle();
      try { const v = readGlobal(win, spec.js[i]); if (v !== undefined) js[spec.js[i]] = v; } catch { /* getter threw */ }
    }
    for (let i = 0; i < spec.dom.length; i++) {
      if (yieldEvery && i % 150 === 0) await idle();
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
    const scriptSrc = [...document.scripts].map((s) => s.src).filter(Boolean).slice(0, 300);
    if (light) return { js, dom, scriptSrc }; // the check on page load reads no text or HTML
    const meta = {};
    document.querySelectorAll('meta[name], meta[property], meta[http-equiv]').forEach((m) => {
      const k = (m.getAttribute('name') || m.getAttribute('property') || m.getAttribute('http-equiv') || '').toLowerCase();
      if (k) (meta[k] ||= []).push((m.content || '').slice(0, 300));
    });
    const scripts = [...document.scripts].filter((s) => !s.src).map((s) => s.textContent.slice(0, 20000)).join('\n').slice(0, 200000);
    return {
      url: location.href, meta, js, dom, scripts,
      html: document.documentElement.outerHTML.slice(0, 400000),
      text: (document.body?.innerText || '').slice(0, 60000),
      scriptSrc,
    };
  };
})();
