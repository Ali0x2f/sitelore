// Technology detection with the open-source webappanalyzer fingerprint database
// (https://github.com/enthec/webappanalyzer, GPL-3.0, the community-maintained fork of the
// formerly open-source Wappalyzer rules). SiteLore does not bundle the rules: the browser
// downloads them from that repository on first use. This file only holds the matching engine,
// which reads the documented rule format (cats, headers, cookies, meta, scriptSrc, scripts, html,
// text, url, xhr, js, dom, implies, requires, requiresCategory, excludes).
const MAX_QUANT = '250';

const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

/** ReDoS guard used by Wappalyzer too: unbounded + and * become {1,250} / {0,250} (outside [...] classes). */
export function boundQuantifiers(src) {
  let out = '';
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') { out += ch + (src[i + 1] ?? ''); i++; continue; }
    if (inClass) { if (ch === ']') inClass = false; out += ch; continue; }
    if (ch === '[') { inClass = true; out += ch; continue; }
    if (ch === '+') { out += `{1,${MAX_QUANT}}`; continue; }
    if (ch === '*') { out += `{0,${MAX_QUANT}}`; continue; }
    out += ch;
  }
  return out;
}

/** "regex\\;version:\\1\\;confidence:50" -> { re, version, confidence }. Bad regexes return null. */
export function parsePattern(str) {
  const parts = String(str ?? '').split('\\;');
  const p = { re: null, src: parts[0], version: '', confidence: 100 };
  for (const extra of parts.slice(1)) {
    const i = extra.indexOf(':');
    if (i < 0) continue;
    const k = extra.slice(0, i);
    const v = extra.slice(i + 1);
    if (k === 'version') p.version = v;
    else if (k === 'confidence') p.confidence = Number(v) || 0;
  }
  try { p.re = new RegExp(boundQuantifiers(p.src), 'i'); } catch { return null; }
  return p;
}

/** The longest plain text one alternative must contain, lower-case; '' if there is none worth checking. */
function longestLiteral(src) {
  let best = '';
  let run = '';
  const end = () => { if (run.length > best.length) best = run; run = ''; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') {
      const next = src[++i] ?? '';
      if (/[xuckpP\d]/.test(next)) return ''; // escapes that take more characters
      if (/[a-z]/i.test(next)) end(); // \d, \w, \b…
      else run += next;
    } else if (ch === '[') {
      end();
      for (i++; i < src.length && src[i] !== ']'; i++) if (src[i] === '\\') i++;
    } else if (ch === '(') {
      end();
      for (let depth = 1; depth && ++i < src.length;) {
        if (src[i] === '\\') i++;
        else if (src[i] === '[') { for (i++; i < src.length && src[i] !== ']'; i++) if (src[i] === '\\') i++; } else if (src[i] === '(') depth++;
        else if (src[i] === ')') depth--;
      }
    } else if (ch === '?' || ch === '*' || ch === '{') {
      run = run.slice(0, -1); // the character before it is optional
      end();
      const q = /^\{\d+(,\d*)?\}/.exec(src.slice(i));
      if (q) i += q[0].length - 1;
    } else if (ch === '+' || ch === '.' || ch === '^' || ch === '$' || ch.charCodeAt(0) > 126) end();
    else run += ch;
  }
  end();
  return best.length >= 3 ? best.toLowerCase() : '';
}

/** Plain texts of which a match must contain at least one (one per top-level alternative), or null when
 *  that can't be told. */
export function requiredText(src) {
  const parts = [''];
  let depth = 0;
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') { parts[parts.length - 1] += ch + (src[++i] ?? ''); continue; }
    if (inClass) { if (ch === ']') inClass = false; } else if (ch === '[') inClass = true;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === '|' && !depth) { parts.push(''); continue; }
    parts[parts.length - 1] += ch;
  }
  const texts = parts.map(longestLiteral);
  return texts.every(Boolean) ? texts : null;
}

// Running thousands of expressions over a whole page is slow. One pass over the page notes which
// three-character sequences it contains; a pattern whose required text has one that is missing can't match.
const lowerCode = (c) => (c >= 65 && c <= 90 ? c + 32 : c) & 127;
function eachTriple(text, fn) {
  let k = 0;
  for (let i = 0; i < text.length; i++) {
    k = ((k << 7) | lowerCode(text.charCodeAt(i))) & 0x1fffff;
    if (i > 1) fn(k);
  }
}
function indexInput(input) {
  const values = arr(input).filter(Boolean).map(String);
  const seen = new Uint8Array(values.length ? 0x200000 : 0);
  for (const v of values) eachTriple(v, (k) => { seen[k] = 1; });
  return { values, seen };
}
function mayMatch(p, seen) {
  if (p.need === undefined) p.need = requiredText(p.src)?.map((t) => { const ks = []; eachTriple(t, (k) => ks.push(k)); return ks; }) ?? null;
  return !p.need || p.need.some((ks) => ks.every((k) => seen[k]));
}

/** Version template: "\\1", "\\1?yes:no" (Wappalyzer semantics). */
export function resolveVersion(template, match) {
  if (!template || !match) return '';
  let resolved = template;
  match.forEach((m, index) => {
    const ternary = new RegExp(`\\\\${index}\\?([^:]+):(.*)$`).exec(resolved);
    if (ternary && ternary.length === 3) resolved = resolved.replace(ternary[0], m ? ternary[1] : ternary[2]);
    resolved = resolved.trim().replace(new RegExp(`\\\\${index}`, 'g'), m || '');
  });
  return resolved.length > 40 ? '' : resolved;
}

const pats = (v) => arr(v).map(parsePattern).filter(Boolean);
const keyed = (obj, lower = false) => Object.entries(obj || {}).map(([k, v]) => ({ key: lower ? k.toLowerCase() : k, pats: pats(v) }));
const nameOf = (s) => String(s).split('\\;')[0];
const confOf = (s) => { const m = /\\;confidence:(\d+)/.exec(String(s)); return m ? Number(m[1]) : 100; };

function compileDom(dom) {
  if (!dom) return [];
  if (typeof dom === 'string' || Array.isArray(dom)) return arr(dom).map((sel) => ({ sel: nameOf(sel), exists: true, conf: confOf(sel) }));
  return Object.entries(dom).map(([sel, spec]) => ({
    sel, exists: !spec || 'exists' in spec || !(spec.attributes || spec.properties || spec.text),
    attributes: keyed(spec?.attributes), properties: keyed(spec?.properties), text: spec?.text != null ? pats(spec.text) : null,
  }));
}

/** Compile the raw { technologies, categories } database into matchers. */
export function compile({ technologies = {}, categories = {} }) {
  const techs = [];
  for (const [name, t] of Object.entries(technologies)) {
    techs.push({
      name, cats: t.cats || [], website: t.website, description: t.description, oss: !!t.oss, cpe: t.cpe, icon: t.icon,
      headers: keyed(t.headers, true), cookies: keyed(t.cookies, true), meta: keyed(t.meta, true),
      scriptSrc: pats(t.scriptSrc), scripts: pats(t.scripts), html: pats(t.html), text: pats(t.text),
      url: pats(t.url), xhr: pats(t.xhr), js: keyed(t.js), dom: compileDom(t.dom),
      implies: arr(t.implies).map((s) => ({ name: nameOf(s), conf: confOf(s) })),
      requires: arr(t.requires).map(nameOf), requiresCategory: arr(t.requiresCategory).map(Number), excludes: arr(t.excludes).map(nameOf),
    });
  }
  const cats = Object.fromEntries(Object.entries(categories).map(([id, c]) => [Number(id), c.name]));
  return { techs, byName: new Map(techs.map((t) => [t.name, t])), cats, count: techs.length };
}

/** What the content script must read on the page: JS globals and DOM selectors (deduped). */
export function probeSpec(db) {
  const js = new Set();
  const dom = new Map();
  for (const t of db.techs) {
    for (const { key } of t.js) js.add(key);
    for (const d of t.dom) {
      const cur = dom.get(d.sel) || { sel: d.sel, attributes: new Set(), properties: new Set(), text: false };
      for (const a of d.attributes || []) cur.attributes.add(a.key);
      for (const p of d.properties || []) cur.properties.add(p.key);
      if (d.text) cur.text = true;
      dom.set(d.sel, cur);
    }
  }
  return { js: [...js], dom: [...dom.values()].map((d) => ({ sel: d.sel, attributes: [...d.attributes], properties: [...d.properties], text: d.text })) };
}

/**
 * Match signals against the compiled DB.
 * signals = { url: [str], headers: {name: [values]}, cookies: {name: value}, meta: {name: [content]},
 *   scriptSrc: [url], scripts: str, html: str, text: str, xhr: [hostname], js: {path: value},
 *   dom: {selector: {attributes: {}, properties: {}, text}} }  (header/cookie/meta names lower-case)
 * Returns [{ name, version, confidence, cats: [name], website, description, oss, evidence: [str] }].
 */
export function detect(db, signals) {
  const hits = new Map();
  const hit = (t, conf, version, evidence) => {
    const h = hits.get(t.name) || { t, confidence: 0, version: '', reported: false, evidence: [] };
    h.confidence = Math.min(100, h.confidence + conf);
    // what the library itself reports beats a guess from an address: /1.19.5/jquery.validate.js is not jQuery 1.19.5
    const reported = /^(js|dom|meta|header) /.test(evidence);
    const vaguer = h.version.startsWith(`${version}.`); // "5" adds nothing to "5.10.2"
    if (version && !vaguer && (reported === h.reported ? version.length > h.version.length : reported)) { h.version = version; h.reported = reported; }
    if (h.evidence.length < 4 && !h.evidence.includes(evidence)) h.evidence.push(evidence);
    hits.set(t.name, h);
  };
  const test = (t, list, values, label) => {
    for (const p of list) {
      for (const v of values) {
        if (v == null) continue;
        const s = String(v);
        const m = p.re.exec(s);
        if (m) {
          const shown = s.length > 80 ? (m[0] || s).slice(0, 80) : s;
          hit(t, p.confidence, resolveVersion(p.version, m), shown && !/^(cookie |header (set-)?cookie$)/.test(label) ? `${label}: ${shown}` : label) /* a cookie can be a login */;
          break;
        }
      }
    }
  };
  const scan = (t, list, input, label) => {
    const likely = list.filter((p) => mayMatch(p, input.seen));
    if (likely.length) test(t, likely, input.values, label);
  };
  const S = { url: [], headers: {}, cookies: {}, meta: {}, scriptSrc: [], scripts: '', html: '', text: '', xhr: [], js: {}, dom: {}, ...signals };
  const I = Object.fromEntries(['url', 'scriptSrc', 'xhr', 'html', 'scripts', 'text'].map((k) => [k, indexInput(S[k])]));
  for (const t of db.techs) {
    if (t.url.length) scan(t, t.url, I.url, 'url');
    for (const { key, pats: p } of t.headers) if (S.headers[key]) (p.length ? test(t, p, S.headers[key], `header ${key}`) : hit(t, 100, '', `header ${key}`));
    for (const { key, pats: p } of t.cookies) {
      if (key.includes('*')) {
        const re = new RegExp('^' + key.split('*').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
        const name = Object.keys(S.cookies).find((n) => re.test(n));
        if (name) (p.length ? test(t, p, [S.cookies[name]], `cookie ${name}`) : hit(t, 100, '', `cookie ${name}`));
      } else if (key in S.cookies) (p.length ? test(t, p, [S.cookies[key]], `cookie ${key}`) : hit(t, 100, '', `cookie ${key}`));
    }
    for (const { key, pats: p } of t.meta) if (S.meta[key]) test(t, p, S.meta[key], `meta ${key}`);
    if (t.scriptSrc.length) scan(t, t.scriptSrc, I.scriptSrc, 'script');
    if (t.xhr.length) scan(t, t.xhr, I.xhr, 'xhr');
    if (t.html.length && S.html) scan(t, t.html, I.html, 'html');
    if (t.scripts.length && S.scripts) scan(t, t.scripts, I.scripts, 'inline script');
    if (t.text.length && S.text) scan(t, t.text, I.text, 'text');
    for (const { key, pats: p } of t.js) {
      if (!(key in S.js)) continue;
      const v = S.js[key];
      if (!p.length) hit(t, 100, '', `js ${key}`);
      else test(t, p, [v === true ? '' : v], `js ${key}`);
    }
    for (const d of t.dom) {
      const r = S.dom[d.sel];
      if (!r) continue;
      if (d.exists) hit(t, d.conf ?? 100, '', `dom ${d.sel}`);
      for (const { key, pats: p } of d.attributes || []) if (r.attributes?.[key] != null) (p.length ? test(t, p, [r.attributes[key]], `dom ${d.sel}[${key}]`) : hit(t, 100, '', `dom ${d.sel}[${key}]`));
      for (const { key, pats: p } of d.properties || []) if (r.properties?.[key] != null) (p.length ? test(t, p, [r.properties[key]], `dom ${d.sel}.${key}`) : hit(t, 100, '', `dom ${d.sel}.${key}`));
      if (d.text && r.text != null) test(t, d.text, [r.text], `dom ${d.sel} text`);
    }
  }
  // implies (transitively), then requires / requiresCategory / excludes
  const queue = [...hits.values()];
  while (queue.length) {
    const h = queue.shift();
    for (const imp of h.t.implies) {
      const t = db.byName.get(imp.name);
      if (!t || hits.has(t.name)) continue;
      const n = { t, confidence: Math.min(imp.conf, h.confidence), version: '', evidence: [`implied by ${h.t.name}`] };
      hits.set(t.name, n);
      queue.push(n);
    }
  }
  const catsFound = new Set([...hits.values()].flatMap((h) => h.t.cats));
  for (const [name, h] of hits) {
    if (h.t.requires.length && !h.t.requires.every((r) => hits.has(r))) hits.delete(name);
    else if (h.t.requiresCategory.length && !h.t.requiresCategory.some((c) => catsFound.has(c))) hits.delete(name);
  }
  // a weak match rules nothing out: Lodash and Underscore share _.VERSION and would remove each other
  for (const h of [...hits.values()]) if (h.confidence >= 50 && hits.has(h.t.name)) for (const ex of h.t.excludes) hits.delete(ex);
  return [...hits.values()].filter((h) => h.confidence >= 50).map((h) => ({
    name: h.t.name, version: h.version, reported: h.reported, confidence: h.confidence, cats: h.t.cats.map((c) => db.cats[c] || String(c)),
    website: h.t.website, description: h.t.description, oss: h.t.oss, evidence: h.evidence,
  })).sort((a, b) => a.cats[0]?.localeCompare(b.cats[0] || '') || a.name.localeCompare(b.name));
}

export const SOURCE = {
  name: 'webappanalyzer',
  repo: 'https://github.com/enthec/webappanalyzer',
  license: 'GPL-3.0',
  base: 'https://raw.githubusercontent.com/enthec/webappanalyzer/main/src',
  files: ['_', ...'abcdefghijklmnopqrstuvwxyz'].map((c) => `technologies/${c}.json`),
};

// SiteLore's few built-in rules use short kinds; show them under webappanalyzer's category names so
// one category never appears twice ("analytics" next to "Analytics").
const KIND_CATEGORY = { analytics: 'Analytics', api: 'API', baas: 'PaaS', backend: 'Web frameworks', cdn: 'CDN', cms: 'CMS', ecommerce: 'Ecommerce', frontend: 'JavaScript frameworks', hosting: 'PaaS', monitoring: 'Monitoring', payments: 'Payment processors', search: 'Search engines', security: 'Security', server: 'Web servers', other: 'Other' };
export function techCategory(t) {
  const c = t?.cats?.[0] || t?.kind || 'other';
  return KIND_CATEGORY[c] || c;
}

/** Most telling categories first, for short "built with" lists. */
export const CATEGORY_ORDER = ['CMS', 'Ecommerce', 'Blogs', 'Wikis', 'JavaScript frameworks', 'Web frameworks', 'Static site generator', 'UI frameworks', 'JavaScript libraries', 'Programming languages', 'Databases', 'Web servers', 'Reverse proxies', 'PaaS', 'IaaS', 'CDN', 'Hosting', 'Authentication', 'Payment processors', 'Analytics', 'Tag managers', 'Advertising', 'Security'];
export const categoryRank = (c) => { const i = CATEGORY_ORDER.indexOf(c); return i < 0 ? CATEGORY_ORDER.length : i; };
