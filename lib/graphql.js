// GraphQL: introspection, a schema rebuilt from observed traffic when introspection is off, field
// usage, SDL and a query builder. Pure: no browser APIs.
import { safeUrl } from './util.js';
import { own } from './schema.js';

export const INTERESTING_FIELD = /(admin|internal|debug|secret|password|passwd|token|api_?key|private|role|permission|impersonat|staff|superuser|feature_?flag|beta|ssn|credit|billing|invoice|export|upload|delete|destroy|ban|refund|payout|config)/i;
const BUILTIN_SCALARS = new Set(['String', 'Int', 'Float', 'Boolean', 'ID']);

const TYPE_REF = 'kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } } }';
export const INTROSPECTION_QUERY = `query IntrospectionQuery {
  __schema {
    queryType { name } mutationType { name } subscriptionType { name }
    types {
      kind name description
      fields(includeDeprecated: true) { name description args { name description type { ${TYPE_REF} } defaultValue } type { ${TYPE_REF} } isDeprecated deprecationReason }
      inputFields { name description type { ${TYPE_REF} } defaultValue }
      interfaces { name }
      enumValues(includeDeprecated: true) { name description isDeprecated deprecationReason }
      possibleTypes { name }
    }
  }
}`;

// ------------------------------------------------------------------ schema format
const cut = (s, n = 300) => (s ? String(s).slice(0, n) : undefined);

export function renderTypeRef(ref) {
  if (!ref) return 'Unknown';
  if (ref.kind === 'NON_NULL') return renderTypeRef(ref.ofType) + '!';
  if (ref.kind === 'LIST') return `[${renderTypeRef(ref.ofType)}]`;
  return ref.name || 'Unknown';
}
export const baseType = (t) => String(t || '').replace(/[[\]!]/g, '');

/** Introspection result ({data:{__schema}} or {__schema}) -> compact schema used everywhere else. */
export function compactSchema(result) {
  const s = result?.data?.__schema || result?.__schema;
  if (!s || !Array.isArray(s.types)) throw new Error('Not an introspection result');
  const types = s.types.filter((t) => t?.name && !t.name.startsWith('__')).map((t) => {
    const o = { name: t.name, kind: t.kind };
    if (t.description) o.description = cut(t.description);
    if (t.fields) o.fields = t.fields.map((f) => ({
      name: f.name, type: renderTypeRef(f.type),
      args: (f.args || []).map((a) => ({ name: a.name, type: renderTypeRef(a.type), ...(a.defaultValue != null ? { defaultValue: cut(a.defaultValue, 100) } : {}), ...(a.description ? { description: cut(a.description, 200) } : {}) })),
      ...(f.description ? { description: cut(f.description) } : {}),
      ...(f.isDeprecated ? { deprecated: cut(f.deprecationReason, 200) || true } : {}),
    }));
    if (t.inputFields) o.inputFields = t.inputFields.map((f) => ({ name: f.name, type: renderTypeRef(f.type), ...(f.defaultValue != null ? { defaultValue: cut(f.defaultValue, 100) } : {}), ...(f.description ? { description: cut(f.description, 200) } : {}) }));
    if (t.enumValues) o.enumValues = t.enumValues.map((v) => ({ name: v.name, ...(v.isDeprecated ? { deprecated: cut(v.deprecationReason, 200) || true } : {}), ...(v.description ? { description: cut(v.description, 200) } : {}) }));
    if (t.interfaces?.length) o.interfaces = t.interfaces.map((i) => i.name);
    if (t.possibleTypes?.length) o.possibleTypes = t.possibleTypes.map((i) => i.name);
    return o;
  });
  return { source: 'introspection', queryType: s.queryType?.name || null, mutationType: s.mutationType?.name || null, subscriptionType: s.subscriptionType?.name || null, types };
}

export function schemaStats(schema) {
  const by = new Map((schema?.types || []).map((t) => [t.name, t]));
  const count = (n) => (n && by.get(n)?.fields?.length) || 0;
  return { types: schema?.types?.length || 0, queries: count(schema?.queryType), mutations: count(schema?.mutationType), subscriptions: count(schema?.subscriptionType) };
}

// ------------------------------------------------------------------ SDL
function descBlock(d, indent) {
  if (!d) return '';
  return `${indent}"""${String(d).replace(/"""/g, '\\"""')}"""\n`;
}
const deprecatedTag = (d) => (d ? ` @deprecated${d === true ? '' : `(reason: ${JSON.stringify(String(d))})`}` : '');

export function toSDL(schema) {
  const out = [];
  const roots = [['query', schema.queryType, 'Query'], ['mutation', schema.mutationType, 'Mutation'], ['subscription', schema.subscriptionType, 'Subscription']].filter(([, n]) => n);
  if (roots.some(([, n, def]) => n !== def)) out.push(`schema {\n${roots.map(([k, n]) => `  ${k}: ${n}`).join('\n')}\n}\n`);
  const referenced = new Set();
  for (const t of schema.types) {
    for (const f of [...(t.fields || []), ...(t.inputFields || [])]) {
      referenced.add(baseType(f.type));
      for (const a of f.args || []) referenced.add(baseType(a.type));
    }
  }
  const declared = new Set(schema.types.map((t) => t.name));
  for (const name of referenced) if (!declared.has(name) && !BUILTIN_SCALARS.has(name)) out.push(`scalar ${name}\n`);
  const args = (list) => (list?.length ? `(${list.map((a) => `${a.name}: ${a.type}${a.defaultValue != null ? ` = ${a.defaultValue}` : ''}`).join(', ')})` : '');
  for (const t of schema.types) {
    if (t.kind === 'SCALAR' && BUILTIN_SCALARS.has(t.name)) continue;
    const d = descBlock(t.description, '');
    const fields = (list) => list.map((f) => `${descBlock(f.description, '  ')}  ${f.name}${args(f.args)}: ${f.type}${deprecatedTag(f.deprecated)}${f.defaultValue != null && !f.args ? ` = ${f.defaultValue}` : ''}`).join('\n');
    if (t.kind === 'SCALAR') out.push(`${d}scalar ${t.name}\n`);
    else if (t.kind === 'UNION') out.push(`${d}union ${t.name} = ${(t.possibleTypes || []).join(' | ')}\n`);
    else if (t.kind === 'ENUM') out.push(`${d}enum ${t.name} {\n${(t.enumValues || []).map((v) => `${descBlock(v.description, '  ')}  ${v.name}${deprecatedTag(v.deprecated)}`).join('\n')}\n}\n`);
    else if (t.kind === 'INPUT_OBJECT') out.push(`${d}input ${t.name} {\n${fields((t.inputFields || []).map((f) => ({ ...f, args: null })))}\n}\n`);
    else {
      const kw = t.kind === 'INTERFACE' ? 'interface' : 'type';
      const impl = t.interfaces?.length ? ` implements ${t.interfaces.join(' & ')}` : '';
      out.push(`${d}${kw} ${t.name}${impl} {\n${fields(t.fields || []) || '  _empty: Boolean'}\n}\n`);
    }
  }
  return out.join('\n');
}

// ------------------------------------------------------------------ parsing the site's own queries
function tokenize(src) {
  const toks = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '#') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === ',' || c === '\ufeff') { i++; continue; }
    if (c === '.' && src.startsWith('...', i)) { toks.push({ p: '...' }); i += 3; continue; }
    if ('!$&()=:@[]{}|'.includes(c)) { toks.push({ p: c }); i++; continue; }
    if (src.startsWith('"""', i)) { const j = src.indexOf('"""', i + 3); i = j < 0 ? n : j + 3; toks.push({ s: true }); continue; }
    if (c === '"') { i++; while (i < n && src[i] !== '"' && src[i] !== '\n') { if (src[i] === '\\') i++; i++; } i++; toks.push({ s: true }); continue; }
    if (/[A-Za-z_]/.test(c)) { let j = i + 1; while (j < n && /\w/.test(src[j])) j++; toks.push({ n: src.slice(i, j) }); i = j; continue; }
    if (/[-\d]/.test(c)) { let j = i + 1; while (j < n && /[\w.+-]/.test(src[j])) j++; toks.push({ num: true }); i = j; continue; }
    i++;
  }
  return toks;
}

/**
 * Parse a GraphQL document leniently (truncated documents give partial results).
 * @returns {{operations:[{type,name,variables:{name:type},selections}], fragments:{name:{on,selections}}}}
 */
export function parseDocument(src) {
  const toks = tokenize(String(src || ''));
  let p = 0;
  const isP = (v) => toks[p]?.p === v;
  const eat = (v) => (isP(v) ? (p++, true) : false);
  const name = () => (toks[p]?.n !== undefined ? toks[p++].n : null);
  function skipBalanced(open, close) {
    let depth = 0;
    while (p < toks.length) {
      if (isP(open)) depth++;
      else if (isP(close)) { depth--; if (depth === 0) { p++; return; } }
      p++;
    }
  }
  function value() {
    if (eat('$')) return { var: name() };
    if (isP('[')) { skipBalanced('[', ']'); return {}; }
    if (isP('{')) { skipBalanced('{', '}'); return {}; }
    p++;
    return {};
  }
  function type() {
    let t;
    if (eat('[')) { t = `[${type()}]`; eat(']'); } else t = name() || 'Unknown';
    if (eat('!')) t += '!';
    return t;
  }
  function directives() { while (eat('@')) { name(); if (isP('(')) skipBalanced('(', ')'); } }
  function args() {
    const out = [];
    if (!eat('(')) return out;
    while (p < toks.length && !eat(')')) {
      const n = name();
      if (!n) { p++; continue; }
      eat(':');
      out.push({ name: n, ...value() });
    }
    return out;
  }
  function selectionSet(depth = 0) {
    const out = [];
    if (!eat('{')) return out;
    while (p < toks.length && !eat('}')) {
      if (depth > 40) { p++; continue; }
      if (eat('...')) {
        if (toks[p]?.n === 'on') { p++; const on = name(); directives(); out.push({ inline: true, on, selections: selectionSet(depth + 1) }); }
        else if (isP('{') || isP('@')) { directives(); out.push({ inline: true, on: null, selections: selectionSet(depth + 1) }); }
        else { out.push({ spread: name() }); directives(); }
        continue;
      }
      let n = name();
      if (!n) { p++; continue; }
      let alias = null;
      if (eat(':')) { alias = n; n = name() || n; }
      const a = args();
      directives();
      const f = { name: n };
      if (alias) f.alias = alias;
      if (a.length) f.args = a;
      if (isP('{')) f.selections = selectionSet(depth + 1);
      out.push(f);
    }
    return out;
  }
  const operations = [];
  const fragments = {};
  while (p < toks.length) {
    const t = toks[p];
    if (t.n === 'query' || t.n === 'mutation' || t.n === 'subscription') {
      p++;
      const opName = toks[p]?.n !== undefined ? name() : null;
      const variables = {};
      if (eat('(')) {
        while (p < toks.length && !eat(')')) {
          if (!eat('$')) { p++; continue; }
          const v = name();
          eat(':');
          variables[v] = type();
          if (eat('=')) value();
          directives();
        }
      }
      directives();
      operations.push({ type: t.n, name: opName, variables, selections: selectionSet() });
    } else if (t.n === 'fragment') {
      p++;
      const fname = name();
      if (toks[p]?.n === 'on') p++;
      const on = name();
      directives();
      fragments[fname] = { on, selections: selectionSet() };
    } else if (isP('{')) {
      operations.push({ type: 'query', name: null, variables: {}, selections: selectionSet() });
    } else p++;
  }
  return { operations, fragments };
}

/** Selections with fragment spreads expanded (and inline fragments kept with their type condition). */
function expand(selections, fragments, seen = new Set()) {
  const out = [];
  for (const s of selections || []) {
    if (s.spread) {
      const f = fragments[s.spread];
      if (f && !seen.has(s.spread)) out.push({ inline: true, on: f.on, selections: expand(f.selections, fragments, new Set([...seen, s.spread])) });
    } else if (s.inline) out.push({ ...s, selections: expand(s.selections, fragments, seen) });
    else out.push(s.selections ? { ...s, selections: expand(s.selections, fragments, seen) } : s);
  }
  return out;
}

// ------------------------------------------------------------------ observed operations
function requestDocs(body) {
  if (!body) return [];
  let v;
  try { v = JSON.parse(body); } catch {
    // form-encoded or raw GraphQL body
    if (/^\s*(query|mutation|subscription|\{)/.test(body)) return [{ query: body }];
    try { const q = new URLSearchParams(body).get('query'); return q ? [{ query: q }] : []; } catch { return []; }
  }
  return (Array.isArray(v) ? v : [v]).filter((x) => x && typeof x === 'object');
}

/**
 * Operations the site actually sent, from GraphQL endpoints' samples and example URLs.
 * @returns [{type, name, rootFields, variables, persisted, hash, endpointId, endpoint, hits, selections, fragments, response}]
 */
export function observedOperations(endpoints = [], samples = []) {
  const byEp = new Map();
  for (const s of samples) if (s.requestBody || s.url) (byEp.get(s.endpointId) || byEp.set(s.endpointId, []).get(s.endpointId)).push(s);
  const ops = new Map();
  for (const ep of endpoints) {
    if (ep.category !== 'graphql') continue;
    const docs = [];
    for (const s of byEp.get(ep.id) || []) docs.push(...requestDocs(s.requestBody));
    for (const u of [...(ep.examples || []), ...(byEp.get(ep.id) || []).map((s) => s.url)]) {
      const url = safeUrl(u);
      const q = url?.searchParams.get('query');
      if (q) docs.push({ query: q, operationName: url.searchParams.get('operationName') });
      const ext = url?.searchParams.get('extensions');
      if (ext && /persistedQuery/.test(ext)) { try { docs.push({ operationName: url.searchParams.get('operationName'), extensions: JSON.parse(ext) }); } catch { /* */ } }
    }
    const opName = ep.template.includes('#') ? ep.template.split('#').pop() : null;
    if (!docs.length && opName) docs.push({ operationName: opName });
    for (const d of docs) {
      const hash = d.extensions?.persistedQuery?.sha256Hash;
      const parsed = typeof d.query === 'string' ? parseDocument(d.query) : { operations: [], fragments: {} };
      const list = parsed.operations.length ? parsed.operations : [{ type: d.query === undefined && hash ? 'query' : 'query', name: d.operationName || opName, variables: {}, selections: [] }];
      for (const o of list) {
        const name = o.name || d.operationName || opName || '(anonymous)';
        if (d.operationName && o.name && d.operationName !== o.name && parsed.operations.length > 1) continue;
        const selections = expand(o.selections, parsed.fragments);
        const key = `${o.type} ${name}`;
        const prev = ops.get(key);
        if (prev && prev.selections.length >= selections.length) { prev.hits = Math.max(prev.hits, ep.hits || 0); continue; }
        ops.set(key, {
          type: o.type, name, variables: o.variables, selections,
          rootFields: selections.filter((s) => s.name).map((s) => s.name),
          persisted: !d.query && !!hash, hash: hash || undefined, endpointId: ep.id,
          endpoint: ep.template.split('#')[0], hits: ep.hits || 0, response: ep.schema?.props?.data || null,
        });
      }
    }
  }
  return [...ops.values()].sort((a, b) => (a.type === b.type ? b.hits - a.hits : a.type.localeCompare(b.type)));
}

// ------------------------------------------------------------------ schema from traffic
const pascal = (s) => String(s).replace(/(^|_)(\w)/g, (_, __, c) => c.toUpperCase());
function scalarOf(node) {
  if (!node?.t) return null;
  const t = node.t.split('|').filter((x) => x !== 'null');
  if (t.includes('arr')) return null;
  if (t.length !== 1) return t.length ? 'String' : 'Unknown';
  return { int: 'Int', num: 'Float', str: node.f === 'uuid' ? 'ID' : 'String', bool: 'Boolean' }[t[0]] || null;
}

/**
 * When introspection is off: rebuild the part of the schema the site uses, from its own queries and
 * the JSON shapes of the responses (__typename gives real type names when the client asks for it).
 */
export function observedSchema(ops) {
  const types = new Map();
  const typeOf = (name, inferred) => {
    if (!types.has(name)) types.set(name, { name, kind: 'OBJECT', fields: new Map(), ...(inferred ? { inferred: true } : {}) });
    return types.get(name);
  };
  const roots = { query: 'Query', mutation: 'Mutation', subscription: 'Subscription' };
  function walk(typeName, selections, shape, vars) {
    const t = typeOf(typeName);
    for (const s of selections) {
      if (s.inline) { walk(s.on || typeName, s.selections || [], shape, vars); continue; }
      if (!s.name || s.name === '__typename') continue;
      const key = s.alias || s.name;
      let child = own(shape?.props, key);
      let list = false;
      if (child && child.t.includes('arr')) { list = true; child = child.items; }
      let ret;
      if (s.selections?.length) {
        const tn = child?.props?.__typename?.ex;
        ret = typeof tn === 'string' && /^\w+$/.test(tn) ? tn : pascal(s.name);
        typeOf(ret, !(typeof tn === 'string'));
        walk(ret, s.selections, child, vars);
      } else ret = scalarOf(child) || 'Unknown';
      const f = t.fields.get(s.name) || { name: s.name, args: [], type: ret };
      if (f.type === 'Unknown' && ret !== 'Unknown') f.type = ret;
      f.type = list && !f.type.startsWith('[') ? `[${f.type}]` : f.type;
      for (const a of s.args || []) if (!f.args.some((x) => x.name === a.name)) f.args.push({ name: a.name, type: (a.var && vars[a.var]) || 'Unknown' });
      t.fields.set(s.name, f);
    }
  }
  for (const op of ops) if (op.selections.length) walk(roots[op.type] || 'Query', op.selections, op.response, op.variables || {});
  const has = (n) => types.has(n);
  return {
    source: 'observed',
    queryType: has('Query') ? 'Query' : null, mutationType: has('Mutation') ? 'Mutation' : null, subscriptionType: has('Subscription') ? 'Subscription' : null,
    types: [...types.values()].map((t) => ({ ...t, fields: [...t.fields.values()] })),
  };
}

/** "Type.field" keys the site's own operations use, resolved against a schema. */
export function usedFields(schema, ops) {
  const by = new Map((schema?.types || []).map((t) => [t.name, t]));
  const used = new Set();
  const roots = { query: schema?.queryType, mutation: schema?.mutationType, subscription: schema?.subscriptionType };
  function walk(typeName, selections, depth) {
    const t = by.get(typeName);
    if (!t || depth > 30) return;
    for (const s of selections) {
      if (s.inline) { walk(s.on || typeName, s.selections || [], depth + 1); continue; }
      if (!s.name || s.name.startsWith('__')) continue;
      const f = (t.fields || []).find((x) => x.name === s.name);
      if (!f) continue;
      used.add(`${typeName}.${s.name}`);
      if (s.selections) walk(baseType(f.type), s.selections, depth + 1);
    }
  }
  for (const op of ops) if (roots[op.type]) walk(roots[op.type], op.selections, 0);
  return used;
}

// ------------------------------------------------------------------ query builder
function placeholder(type, by) {
  if (!type.endsWith('!')) return null;
  const t = type.slice(0, -1);
  if (t.startsWith('[')) return [];
  const b = baseType(t);
  const k = by.get(b)?.kind;
  if (b === 'Int' || b === 'Float') return 0;
  if (b === 'Boolean') return false;
  if (k === 'ENUM') return by.get(b).enumValues?.[0]?.name ?? '';
  if (k === 'INPUT_OBJECT') return Object.fromEntries((by.get(b).inputFields || []).filter((f) => f.type.endsWith('!')).map((f) => [f.name, placeholder(f.type, by)]));
  return '';
}

/** A ready-to-run operation for one root field: variables for every argument, scalar fields to `depth`. */
export function buildQuery(schema, rootTypeName, fieldName, { depth = 2, maxFields = 25 } = {}) {
  const by = new Map(schema.types.map((t) => [t.name, t]));
  const field = by.get(rootTypeName)?.fields?.find((f) => f.name === fieldName);
  if (!field) throw new Error(`${rootTypeName}.${fieldName} not found`);
  const opType = rootTypeName === schema.mutationType ? 'mutation' : rootTypeName === schema.subscriptionType ? 'subscription' : 'query';
  function selection(typeName, level, indent) {
    const t = by.get(typeName);
    if (!t || t.kind === 'SCALAR' || t.kind === 'ENUM' || !t.kind && !t.fields?.length) return '';
    if (t.kind === 'UNION') {
      const parts = (t.possibleTypes || []).slice(0, 8).map((pt) => { const s = level > 0 ? selection(pt, level - 1, indent + '  ') : ''; return s ? `${indent}  ... on ${pt}${s}` : null; }).filter(Boolean);
      return ` {\n${indent}  __typename\n${parts.join('\n')}${parts.length ? '\n' : ''}${indent}}`;
    }
    const fields = (t.fields || []).filter((f) => !f.args?.some((a) => a.type.endsWith('!')) && !f.deprecated);
    const leaves = fields.filter((f) => { const k = by.get(baseType(f.type))?.kind; return !k || k === 'SCALAR' || k === 'ENUM'; }).slice(0, maxFields).map((f) => `${indent}  ${f.name}`);
    const nested = level > 0 ? fields.filter((f) => ['OBJECT', 'INTERFACE', 'UNION'].includes(by.get(baseType(f.type))?.kind)).slice(0, 6)
      .map((f) => { const s = selection(baseType(f.type), level - 1, indent + '  '); return s ? `${indent}  ${f.name}${s}` : null; }).filter(Boolean) : [];
    const lines = [...leaves, ...nested];
    if (!lines.length) lines.push(`${indent}  __typename`);
    return ` {\n${lines.join('\n')}\n${indent}}`;
  }
  const args = field.args || [];
  const varDefs = args.length ? `(${args.map((a) => `$${a.name}: ${a.type}`).join(', ')})` : '';
  const argUse = args.length ? `(${args.map((a) => `${a.name}: $${a.name}`).join(', ')})` : '';
  const query = `${opType} ${pascal(fieldName)}${varDefs} {\n  ${fieldName}${argUse}${selection(baseType(field.type), depth, '  ')}\n}`;
  const variables = Object.fromEntries(args.map((a) => [a.name, placeholder(a.type, by)]));
  return { query, variables, operationType: opType };
}

/** Operation type of a document's first operation ('query' when unsure). */
export function operationType(query) {
  return parseDocument(query).operations[0]?.type || 'query';
}
