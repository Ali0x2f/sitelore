// Tiny messaging helper used by popup, dashboard and options pages.
export async function send(type, payload = {}) {
  const res = await browser.runtime.sendMessage({ type, ...payload });
  if (res && res.error) throw new Error(res.error);
  return res;
}

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; // only ever used with static strings
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function timeAgo(ts) {
  if (!ts) return '—';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/** Souls-style centred announcement: loreBanner('LORE ACQUIRED', '42 endpoints explained'). */
export function loreBanner(title, sub = '') {
  const el = h('div', { class: 'lore-banner' }, h('span', { class: 'lore-title' }, title), sub ? h('small', {}, sub) : null);
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => el.classList.remove('show'), 2600);
  setTimeout(() => el.remove(), 3400);
}
