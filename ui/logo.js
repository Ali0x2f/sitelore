// Logo of a technology. Shows its first letter at once and the image as soon as the background has it.
import { send, h } from './api.js';

const known = new Map(); // name -> data: URL
let waiting = new Map(); // name -> elements to fill, asked for together

function show(el, url) {
  el.classList.add('img');
  el.replaceChildren(h('img', { src: url, alt: '' }));
}

async function ask() {
  const batch = waiting;
  waiting = new Map();
  const logos = await send('techLogos', { names: [...batch.keys()] }).catch(() => ({}));
  for (const [name, url] of Object.entries(logos || {})) {
    known.set(name, url);
    for (const el of batch.get(name) || []) show(el, url);
  }
}

export function logo(name) {
  const el = h('span', { class: 'logo', 'aria-hidden': 'true' }, name.slice(0, 1).toUpperCase());
  if (known.has(name)) { show(el, known.get(name)); return el; }
  if (!waiting.size) queueMicrotask(ask);
  waiting.set(name, [...(waiting.get(name) || []), el]);
  return el;
}
