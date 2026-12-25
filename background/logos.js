// Technology logos from the same repository as the rules, kept in IndexedDB as data: URLs.
import * as kb from './kb.js';
import { getSettings } from './settings.js';
import { logoSource } from './tech.js';
import { COMMON, isLogoFile } from '../lib/logos.js';

const MAX_BYTES = 100 * 1024;
const RETRY_MS = 10 * 60 * 1000;
let store = null;   // promise of { key, logos: { file: dataUrl }, missing: { file: true } }
let queue = Promise.resolve();
let retryAt = 0;

/** A data: URL, or null when there is no usable logo. Throws when the server can't be reached. */
async function download(base, file) {
  const r = await fetch(`${base}/images/icons/${encodeURIComponent(file)}`, { credentials: 'omit' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_BYTES) return null;
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return `data:image/${/\.png$/i.test(file) ? 'png' : 'svg+xml'};base64,${btoa(bin)}`;
}

async function fetchMissing(rec, base, files) {
  const todo = [...new Set(files)].filter((f) => isLogoFile(f) && !rec.logos[f] && !rec.missing[f]);
  if (!todo.length || Date.now() < retryAt) return;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (todo.length && Date.now() >= retryAt) {
      const f = todo.shift();
      try {
        const url = await download(base, f);
        if (url) rec.logos[f] = url; else rec.missing[f] = true;
      } catch { retryAt = Date.now() + RETRY_MS; } // offline or blocked: keep what arrived, try again later
    }
  }));
  await kb.put('meta', rec);
}

/** { name: dataUrl } for the technologies that have a logo. */
export async function getLogos({ names = [] }) {
  const src = await logoSource();
  if (!src) return {};
  store ||= kb.get('meta', 'techlogos').then((r) => r || { key: 'techlogos', logos: {}, missing: {} });
  const rec = await store;
  const files = COMMON.map(src.fileOf);
  if ((await getSettings()).techLogosAll) files.push(...names.map(src.fileOf));
  queue = queue.then(() => fetchMissing(rec, src.base, files)).catch((e) => console.warn('[sitelore] logos', e));
  await queue;
  return Object.fromEntries(names.map((n) => [n, rec.logos[src.fileOf(n)]]).filter(([, url]) => url));
}
