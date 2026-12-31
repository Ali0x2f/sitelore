// TypeScript types from what SiteLore observed: the merged shapes of requests and answers, and the
// site's GraphQL schema when it is known. Pure: no browser APIs.
import { merge } from './schema.js';
import { parseTemplate } from './openapi.js';
import { baseType } from './graphql.js';
import { safeUrl, truncate } from './util.js';

const METHODS = new Set(['GET', 'PUT', 'POST', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH', 'ANY']);
const GENERIC = /^(api|apis|rest|json|_api|v\d+(\.\d+)?)$/i;
const PRIMITIVE = { int: 'number', num: 'number', str: 'string', bool: 'boolean' };
const MAX_DEPTH = 20; // of a shape from an imported file; recorded ones are at most 8 deep

// ---------------------------------------------------------------- names and text
const pascal = (s) => String(s).replace(/['’]/g, '').split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('').slice(0, 60);

/** products → Product, categories → Category. Something else when there is no obvious singular. */
function singular(name) {
  if (/[^aeiou]ies$/i.test(name)) return `${name.slice(0, -3)}y`;
  if (/(x|ch|sh|ss|us)es$/i.test(name)) return name.slice(0, -2);
  if (/[^sui]s$/i.test(name)) return name.slice(0, -1);
  return `${name}Item`;
}

/** Recorded text inside a comment or a quoted key: it cannot end either, or hide what follows. */
const visible = (s) => s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const comment = (s) => visible(truncate(String(s), 300)).replace(/\*\//g, '*\\/');
const key = (k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : visible(JSON.stringify(k)));

/** Hands out every name once: Item, Item2, … */
function namer() {
  const used = new Set();
  return (wanted) => {
    let name = wanted; let i = 2;
    while (used.has(name)) name = `${wanted}${i++}`;
    used.add(name);
    return name;
  };
}

/** GET /api/v2/products/{id}/reviews → GetProductsByIdReviews. GraphQL operations keep their name. */
function nameOf(method, path, op) {
  if (op) return pascal(op) || 'Operation';
  const words = path.split('/').filter((s) => s && !GENERIC.test(s)).map((s) => {
    const param = /^\{(.*)\}$/.exec(s)?.[1];
    return param === undefined ? pascal(s.replace(/\.(json|php|aspx?)$/i, '')) : `By${pascal(param) || 'Value'}`;
  });
  return (method === 'ANY' ? 'Get' : pascal(method.toLowerCase())) + (words.join('').slice(0, 80) || 'Root');
}

// ---------------------------------------------------------------- shapes
/** The type of a shape. Objects become interfaces of their own, added to `out`. */
function typeOf(node, name, ctx, depth = 0) {
  if (!node || typeof node.t !== 'string' || depth > MAX_DEPTH) return ['unknown'];
  const kinds = node.t.split('|');
  const types = new Set();
  for (const kind of kinds) {
    if (kind === 'null') continue;
    if (Object.hasOwn(PRIMITIVE, kind)) types.add(PRIMITIVE[kind]);
    else if (kind === 'obj') types.add(objectType(node, name, ctx, depth));
    else if (kind === 'arr') types.add(node.items ? arrayOf(typeOf(node.items, kinds.includes('obj') ? `${name}Item` : name, ctx, depth + 1)) : 'unknown[]');
    else return ['unknown'];
  }
  if (node.null || kinds.includes('null')) types.add('null');
  return types.has('unknown') || !types.size ? ['unknown'] : [...types];
}
const arrayOf = (types) => (types.length > 1 ? `(${types.join(' | ')})[]` : `${types[0]}[]`);

function objectType(node, name, ctx, depth) {
  const props = Object.entries(node.props || {});
  if (!props.length) return 'Record<string, unknown>';
  if (node.dyn) { // keyed by ids: every value has the same shape
    const value = props.map(([, child]) => child).reduce((a, b) => merge(a, b), null);
    return `Record<string, ${typeOf(value, `${name}Value`, ctx, depth + 1).join(' | ')}>`;
  }
  const own = ctx.name(name);
  const slot = ctx.out.push('') - 1; // the outer type is written before the ones inside it
  const lines = props.map(([k, child]) => {
    const inArray = child?.t?.split('|').includes('arr') && !child.t.includes('obj');
    const word = pascal(k) || 'Field';
    const optional = child && (child.n || 1) < (node.n || 1);
    return `  ${key(k)}${optional ? '?' : ''}: ${typeOf(child, own + (inArray ? singular(word) : word), ctx, depth + 1).join(' | ')};`;
  });
  if (node.more) lines.push(`  // and ${node.more} more ${node.more === 1 ? 'field' : 'fields'}`);
  ctx.out[slot] = `export interface ${own} {\n${lines.join('\n')}\n}`;
  return own;
}

/** One request or answer: its interface or type, then the ones inside. `about` is the comment on top. */
function declare(node, name, about, ctx) {
  const start = ctx.out.length;
  const plain = node.t === 'obj' && !node.null && !node.dyn && Object.keys(node.props || {}).length;
  if (plain) typeOf(node, name, ctx);
  else {
    const own = ctx.name(name);
    const slot = ctx.out.push('') - 1;
    ctx.out[slot] = `export type ${own} = ${typeOf(node, `${own}Item`, ctx).join(' | ')};`;
  }
  ctx.out[start] = `/** ${comment(about)} */\n${ctx.out[start]}`;
}

function declareEndpoint({ method, path, op, reqSchema, schema }, ctx) {
  const base = nameOf(method, path, op);
  const about = op ? `GraphQL ${op}` : `${method === 'ANY' ? '' : `${method} `}${path}`;
  if (reqSchema) declare(reqSchema, `${base}Request`, `Sent with ${about}`, ctx);
  if (schema) declare(schema, `${base}Response`, `Answer of ${about}`, ctx);
}

const partsOf = (ep) => {
  const t = parseTemplate(String(ep.template || '/'), ep.origin);
  // the "operation" of data inside a page is where it was found: window.__NEXT_DATA__, ld+json:Product
  return ep.method === 'INLINE' ? { method: 'Page', path: `${t.path}/${t.op || 'data'}`, op: null } : { method: String(ep.method || 'GET').toUpperCase(), path: t.path, op: t.op };
};

/** The types of one endpoint, or '' when no fields are known. */
export function endpointTypes(ep) {
  const ctx = { out: [], name: namer() };
  declareEndpoint({ ...partsOf(ep), reqSchema: ep.reqSchema, schema: ep.schema }, ctx);
  return ctx.out.join('\n\n');
}

// ---------------------------------------------------------------- GraphQL schema
const SCALARS = { String: 'string', ID: 'string', Int: 'number', Float: 'number', Boolean: 'boolean' };
const RESERVED = new Set(('any unknown never void null undefined string number boolean symbol object bigint break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new '
  + 'return super switch this throw true try typeof var while with implements interface let package private protected public static yield').split(' '));

/** "[Product!]!" → Product[] */
function graphqlType(ref, names) {
  const text = String(ref || '').trim();
  const required = text.endsWith('!');
  const inner = required ? text.slice(0, -1) : text;
  let type;
  if (inner.startsWith('[') && inner.endsWith(']')) {
    const item = graphqlType(inner.slice(1, -1), names);
    type = item.includes(' | ') ? `(${item})[]` : `${item}[]`;
  } else type = Object.hasOwn(SCALARS, inner) ? SCALARS[inner] : names.get(inner) || 'unknown';
  return required || type === 'unknown' ? type : `${type} | null`;
}

function graphqlTypes(schema) {
  const types = (schema?.types || []).filter((t) => t?.name && !t.inferred && !Object.hasOwn(SCALARS, t.name));
  if (!types.length) return '';
  const unique = namer();
  const names = new Map();
  for (const t of types) names.set(t.name, unique(RESERVED.has(t.name) ? `${t.name}_` : /^[A-Za-z_]\w*$/.test(t.name) ? t.name : pascal(t.name).replace(/^(?=\d|$)/, 'Type')));
  const out = types.map((t) => {
    const name = names.get(t.name);
    const about = t.description ? `/** ${comment(t.description.replace(/\s+/g, ' ').trim())} */\n` : '';
    if (t.kind === 'ENUM') return `${about}export type ${name} = ${(t.enumValues || []).map((v) => visible(JSON.stringify(String(v.name)))).join(' | ') || 'string'};`;
    if (t.kind === 'UNION') return `${about}export type ${name} = ${(t.possibleTypes || []).map((p) => names.get(baseType(p)) || 'unknown').join(' | ') || 'unknown'};`;
    if (t.kind === 'SCALAR') return `${about}export type ${name} = unknown;`;
    const input = t.kind === 'INPUT_OBJECT';
    const fields = (input ? t.inputFields : t.fields) || [];
    // what may be null may be left out of an input
    return `${about}export interface ${name} {\n${fields.map((f) => `  ${key(String(f.name))}${input && !String(f.type).endsWith('!') ? '?' : ''}: ${graphqlType(f.type, names)};`).join('\n')}\n}`;
  });
  return `/** The site's GraphQL schema. */\nexport namespace GraphQL {\n${out.join('\n\n').replace(/^(?=.)/gm, '  ')}\n}`;
}

// ---------------------------------------------------------------- the whole API
/**
 * Types for every address of the site whose fields are known.
 * @param data  knowledge-base export: { site, endpoints, graphql? }
 * @returns {{ text: string, count: number }}  count: addresses in the file
 */
export function apiTypes(data, { now = Date.now() } = {}) {
  const { site, endpoints, graphql } = data || {};
  // variants of one address (other query, other server) are one entry, as in the OpenAPI export
  const groups = new Map();
  for (const ep of endpoints || []) {
    if (!ep || ep.thirdParty || !METHODS.has(ep.method) || !(ep.schema || ep.reqSchema)) continue;
    const parts = partsOf(ep);
    const id = JSON.stringify([parts.path, parts.method, parts.op]);
    const g = groups.get(id) || { ...parts, schema: null, reqSchema: null };
    g.schema = merge(g.schema, ep.schema);
    g.reqSchema = merge(g.reqSchema, ep.reqSchema);
    groups.set(id, g);
  }
  const ctx = { out: [], name: namer() };
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  for (const g of [...groups.values()].sort((a, b) => compare(a.path, b.path) || compare(a.method, b.method) || compare(a.op || '', b.op || ''))) declareEndpoint(g, ctx);
  const schema = graphqlTypes(graphql?.schema);
  if (schema) ctx.out.push(schema);
  const host = safeUrl(site?.origin)?.host || 'this site';
  const head = `// What ${host} sends and receives, worked out by SiteLore from recorded traffic on ${new Date(now).toISOString().slice(0, 10)}.\n`
    + '// This is not an official description. A field is optional (?) when it was missing at least once.\n'
    + '// A field that was always there may still be missing in answers nobody has seen yet.';
  return { text: `${[head, ...ctx.out].join('\n\n')}\n`, count: groups.size };
}
