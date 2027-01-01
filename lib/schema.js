// JSON shape inference, merging and compact "sketch" rendering (token-lean schema).
import { hash } from './util.js';

const MAX_DEPTH = 8;
const MAX_PROPS = 200;
const ARRAY_SAMPLE = 200;
export const SENSITIVE_KEY = /(pass(word|wd)?|secret|token|api[-_]?key|apikey|auth|session|cookie|csrf|jwt|bearer|private|ssn|credit|card|cvv|iban|email|phone|mobile|address|birth|dob|ip_?addr|^ip$|lat(itude)?$|lng|lon(gitude)?$|salt|hash|^pin$|pin_?code)/i;
const DYN_KEY = /^(\d+|[0-9a-f]{8,}|[0-9a-f-]{36}|[A-Za-z0-9_-]{20,})$/i;

function strFormat(s) {
  if (/^https?:\/\//.test(s)) return 'url';
  if (/^\/[\w\-./%{}]+$/.test(s) && s.length < 200) return 'path';
  if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s)) return 'email';
  if (/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) return 'date';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return 'uuid';
  if (/^eyJ[\w-]+\.[\w-]+\.[\w-]*$/.test(s)) return 'jwt';
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(s)) return 'ip';
  if (/^[0-9a-f]{24,}$/i.test(s)) return 'hex';
  if (/^\+?[\d\s()-]{8,}$/.test(s) && /\d{6,}/.test(s.replace(/\D/g, ''))) return 'phone';
  if (/^#[0-9a-f]{3,8}$/i.test(s)) return 'color';
  if (/^<[a-z!]/i.test(s)) return 'html';
  return null;
}

/** At most ARRAY_SAMPLE entries, from the whole length of a list: later ones may look different. */
function spread(list) {
  if (list.length <= ARRAY_SAMPLE) return list;
  return Array.from({ length: ARRAY_SAMPLE }, (_, i) => list[Math.round(i * (list.length - 1) / (ARRAY_SAMPLE - 1))]);
}

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'arr';
  const t = typeof v;
  if (t === 'boolean') return 'bool';
  if (t === 'number') return Number.isInteger(v) ? 'int' : 'num';
  if (t === 'string') return 'str';
  if (t === 'object') return 'obj';
  return 'str';
}

/** Infer a shape node from a JSON value. */
export function infer(v, depth = 0) {
  const t = typeOf(v);
  const node = { t, n: 1 };
  if (t === 'null') { node.null = true; return node; }
  if (depth >= MAX_DEPTH) { node.deep = true; return node; }
  if (t === 'str') {
    const f = strFormat(v);
    if (f) node.f = f;
    node.ex = v.length > 40 ? v.slice(0, 40) + '…' : v;
  } else if (t === 'int' || t === 'num' || t === 'bool') {
    node.ex = v;
  } else if (t === 'arr') {
    node.len = v.length;
    for (const item of spread(v)) {
      const child = infer(item, depth + 1);
      node.items = node.items ? merge(node.items, child) : child;
    }
  } else if (t === 'obj') {
    const keys = Object.keys(v);
    // dictionaries keyed by ids collapse into one "{key}" entry
    if (keys.length > 5 && keys.filter((k) => DYN_KEY.test(k)).length / keys.length > 0.8) {
      node.dyn = true;
      let merged;
      for (const k of spread(keys)) {
        const child = infer(v[k], depth + 1);
        merged = merged ? merge(merged, child) : child;
      }
      node.props = { '{key}': merged };
      node.keys = keys.length;
    } else {
      node.props = {};
      for (const k of keys.slice(0, MAX_PROPS)) node.props[k] = infer(v[k], depth + 1);
      if (keys.length > MAX_PROPS) node.more = keys.length - MAX_PROPS;
    }
  }
  return node;
}

function mergeType(a, b) {
  if (a === b) return a;
  if (a === 'null') return b;
  if (b === 'null') return a;
  if ((a === 'int' && b === 'num') || (a === 'num' && b === 'int')) return 'num';
  return [...new Set([...a.split('|'), ...b.split('|')])].sort().join('|');
}

// a field may be called "constructor" or "toString", which every object already has
export const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : undefined);

/** Merge two shape nodes (counts are summed so optional keys can be detected). */
export function merge(a, b) {
  if (!a) return b;
  if (!b) return a;
  const out = { t: mergeType(a.t, b.t), n: (a.n || 1) + (b.n || 1) };
  if (a.null || b.null) out.null = true;
  if (a.f || b.f) out.f = a.f === b.f || !b.f ? a.f : !a.f ? b.f : null;
  if (!out.f) delete out.f;
  if (a.ex !== undefined) out.ex = a.ex; else if (b.ex !== undefined) out.ex = b.ex;
  if (a.deep || b.deep) out.deep = true;
  if (a.items || b.items) out.items = merge(a.items, b.items);
  if (a.len !== undefined || b.len !== undefined) out.len = Math.max(a.len || 0, b.len || 0);
  if (a.props || b.props) {
    out.props = {};
    const keys = new Set([...Object.keys(a.props || {}), ...Object.keys(b.props || {})]);
    let i = 0;
    for (const k of keys) {
      if (i++ >= MAX_PROPS) { out.more = (out.more || 0) + 1; continue; }
      out.props[k] = merge(own(a.props, k), own(b.props, k));
    }
    if (a.dyn || b.dyn) { out.dyn = true; out.keys = Math.max(a.keys || 0, b.keys || 0); }
  }
  return out;
}

/** Objects seen in a parent context: a key is optional if seen fewer times than its parent. */
function sketchNode(node, depth, opts, parentN) {
  if (!node) return '?';
  if (node.deep || depth > opts.maxDepth) return '…';
  let s;
  const base = node.t.split('|').filter((x) => x !== 'null');
  if (node.t.includes('obj') && node.props) {
    const entries = Object.entries(node.props);
    const shown = entries.slice(0, opts.maxKeys).map(([k, child]) => {
      const opt = child && child.n < node.n ? '?' : '';
      const sens = SENSITIVE_KEY.test(k) ? '*' : '';
      return `${k}${opt}${sens}:${sketchNode(child, depth + 1, opts, node.n)}`;
    });
    const extra = entries.length - shown.length + (node.more || 0);
    if (extra > 0) shown.push(`…+${extra}`);
    s = `{${shown.join(',')}}`;
    if (node.dyn) s = `map${node.keys ? `(${node.keys})` : ''}${s}`;
  } else if (node.t.includes('arr')) {
    s = node.items ? `[${sketchNode(node.items, depth + 1, opts, node.n)}]` : '[]';
  } else {
    s = base.map((t) => (t === 'str' && node.f ? node.f : t)).join('|') || 'null';
    if (opts.examples && node.ex !== undefined && !node.f && base.length === 1) {
      const ex = typeof node.ex === 'string' ? JSON.stringify(String(node.ex).slice(0, 24)) : String(node.ex);
      s += `=${ex}`;
    }
  }
  if (node.null && !s.endsWith('|null') && s !== 'null') s += '|null';
  return s;
}

/** Compact one-line schema: {id:int,name:str,tags:[str],owner:{email*:email}} */
export function sketch(node, { maxDepth = 6, maxKeys = 40, examples = false } = {}) {
  return sketchNode(node, 0, { maxDepth, maxKeys, examples }, node?.n || 1);
}

export function schemaHash(node) {
  return node ? hash(sketch(node, { maxDepth: 10, maxKeys: 400 })) : '';
}

/** All key paths: ["data.items[].id", ...] – used for search and the hidden-field finder. */
export function keyPaths(node, prefix = '', out = [], limit = 2000) {
  if (!node || out.length >= limit) return out;
  if (node.props) {
    for (const [k, child] of Object.entries(node.props)) {
      const p = prefix ? `${prefix}.${k}` : k;
      out.push(p);
      keyPaths(child, p, out, limit);
    }
  }
  if (node.items) keyPaths(node.items, prefix + '[]', out, limit);
  return out;
}

/** Leaf string examples with their key paths (for checking visibility in the DOM). */
export function leafExamples(node, prefix = '', out = [], limit = 300) {
  if (!node || out.length >= limit) return out;
  if (node.props) for (const [k, c] of Object.entries(node.props)) leafExamples(c, prefix ? `${prefix}.${k}` : k, out, limit);
  else if (node.items) leafExamples(node.items, prefix + '[]', out, limit);
  else if (node.ex !== undefined && node.ex !== '') out.push({ path: prefix, ex: node.ex, f: node.f });
  return out;
}
