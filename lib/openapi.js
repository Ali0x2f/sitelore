// OpenAPI 3.1 + Postman v2.1 export, rebuilt from what SiteLore observed. Pure: no browser APIs.
// Input is the knowledge-base export ({ site, endpoints, samples, storage }). Nothing is sent anywhere.
import { SENSITIVE_KEY } from './schema.js';
import { merge } from './schema.js';
import { redactString, redactJSON, shrinkJSON } from './redact.js';
import { safeUrl, siteOf } from './util.js';
import { guessCategory } from './jsextract.js';

const METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const API_CATEGORIES = new Set(['api', 'graphql', 'feed', 'auth']);
const GENERIC_SEG = /^(api|apis|rest|v\d+(\.\d+)?|json|public|internal|ajax|_api|ws|services?|\{.*\})$/i;
const FORMATS = { url: 'uri', email: 'email', uuid: 'uuid', ip: 'ipv4' };
// formats whose examples are personal or secret: types are kept, values never are
const PRIVATE_FORMATS = new Set(['email', 'phone', 'ip', 'jwt', 'hex']);
const PARAM_SCHEMAS = {
  id: { type: 'integer' },
  uuid: { type: 'string', format: 'uuid' },
  oid: { type: 'string', pattern: '^[0-9a-fA-F]{24}$' },
  hash: { type: 'string', pattern: '^[0-9a-fA-F]{16,}$' },
  date: { type: 'string' },
  jwt: { type: 'string' },
  token: { type: 'string' },
  slug: { type: 'string' },
  ref: { type: 'string' },
};

/** Split a SiteLore template ("https://api.x.com/v1/users/{id}?page&q#GetUser") into parts. */
export function parseTemplate(template, origin) {
  let rest = template;
  let op = null;
  const hashAt = rest.indexOf('#');
  if (hashAt >= 0) { op = rest.slice(hashAt + 1) || null; rest = rest.slice(0, hashAt); }
  let server = origin;
  const m = rest.match(/^(https?:\/\/[^/?#]+)(.*)$/i);
  if (m) { server = m[1]; rest = m[2] || '/'; }
  const qAt = rest.indexOf('?');
  const query = qAt >= 0 ? rest.slice(qAt + 1).split('&').filter(Boolean) : [];
  let path = qAt >= 0 ? rest.slice(0, qAt) : rest;
  if (!path.startsWith('/')) path = '/' + path;
  // router-style params from JS (":slug", ":path+") become OpenAPI placeholders
  path = path.split('/').map((s) => s.replace(/^:([A-Za-z_]\w*)[+*?]?$/, '{$1}')).join('/');
  return { server, path, query, op };
}

/** Name every {placeholder} uniquely and give it a valid identifier: /a/{id}/b/{id} -> /a/{id}/b/{id2}. */
export function namePathParams(path) {
  const seen = {};
  const params = [];
  const out = path.replace(/\{([^}]*)\}/g, (_, raw) => {
    const kind = raw.replace(/\W+/g, '') || 'param';
    seen[kind] = (seen[kind] || 0) + 1;
    const name = seen[kind] > 1 ? `${kind}${seen[kind]}` : kind;
    params.push({ name, kind });
    return `{${name}}`;
  });
  return { path: out, params };
}

const skeleton = (path) => path.replace(/\{[^}]*\}/g, '{}');

/** SiteLore shape node -> JSON Schema 2020-12 (the dialect OpenAPI 3.1 uses). */
export function shapeToSchema(node, { examples = true, key = '', depth = 0 } = {}) {
  if (!node || node.deep || depth > 12) return {};
  const parts = node.t.split('|');
  const map = { int: 'integer', num: 'number', str: 'string', bool: 'boolean', null: 'null', arr: 'array', obj: 'object' };
  const types = [...new Set(parts.map((t) => map[t] || 'string'))];
  if (node.null && !types.includes('null')) types.push('null');
  const s = { type: types.length === 1 ? types[0] : types };
  const sensitive = !!key && SENSITIVE_KEY.test(key);
  if (sensitive) s['x-sensitive'] = true;
  if (parts.includes('str') && node.f) {
    if (node.f === 'date') s.format = typeof node.ex === 'string' && node.ex.length > 10 ? 'date-time' : 'date';
    else if (FORMATS[node.f]) s.format = FORMATS[node.f];
    else s['x-sitelore-format'] = node.f;
  }
  if (parts.includes('obj') && node.props) {
    const opts = { examples, depth: depth + 1 };
    if (node.dyn) {
      s.additionalProperties = shapeToSchema(node.props['{key}'], opts);
      if (node.keys) s['x-sitelore-keys-seen'] = node.keys;
    } else {
      s.properties = {};
      const required = [];
      for (const [k, child] of Object.entries(node.props)) {
        s.properties[k] = shapeToSchema(child, { ...opts, key: k });
        // a key counts as required only when the object was seen at least twice and the key every time
        if ((node.n || 1) >= 2 && child && (child.n || 1) >= (node.n || 1)) required.push(k);
      }
      if (required.length) s.required = required;
    }
  }
  if (parts.includes('arr')) s.items = node.items ? shapeToSchema(node.items, { examples, depth: depth + 1 }) : {};
  const primitive = !parts.some((t) => t === 'obj' || t === 'arr');
  if (examples && primitive && !sensitive && node.ex !== undefined && node.ex !== '' && !PRIVATE_FORMATS.has(node.f)) {
    s.examples = [typeof node.ex === 'string' ? redactString(node.ex) : node.ex];
  }
  return s;
}

/** Example value built from a JSON Schema (for Postman bodies). */
export function sampleFromSchema(s, depth = 0) {
  if (!s || depth > 5) return null;
  if (s.examples?.length) return s.examples[0];
  const t = Array.isArray(s.type) ? s.type.find((x) => x !== 'null') || 'null' : s.type;
  if (t === 'object') {
    if (s.properties) return Object.fromEntries(Object.entries(s.properties).slice(0, 40).map(([k, v]) => [k, sampleFromSchema(v, depth + 1)]));
    return {};
  }
  if (t === 'array') return s.items && Object.keys(s.items).length ? [sampleFromSchema(s.items, depth + 1)] : [];
  if (t === 'integer' || t === 'number') return 0;
  if (t === 'boolean') return false;
  if (t === 'null') return null;
  return s.format === 'uuid' ? '00000000-0000-0000-0000-000000000000' : '';
}

function tagOf(path, op) {
  if (op) return 'graphql';
  const seg = path.split('/').filter(Boolean).find((s) => !GENERIC_SEG.test(s));
  return seg ? seg.replace(/\.(json|xml|php|aspx?)$/i, '').toLowerCase().slice(0, 40) : 'root';
}

function operationId(method, path, used) {
  const words = path.split('/').filter(Boolean).map((s) => {
    const p = s.match(/^\{(\w+)\}$/);
    return p ? 'By' + p[1][0].toUpperCase() + p[1].slice(1) : s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : '')).replace(/^./, (c) => c.toUpperCase());
  });
  const base = (method + words.join('')).slice(0, 80) || method;
  let id = base; let i = 2;
  while (used.has(id)) id = `${base}${i++}`;
  used.add(id);
  return id;
}

function exampleFromUrls(urls, paramIndex, key) {
  for (const raw of urls || []) {
    const u = safeUrl(raw);
    if (!u) continue;
    if (paramIndex !== undefined) {
      const seg = u.pathname.split('/')[paramIndex];
      if (seg && !/redacted|<secret>/i.test(seg)) { try { return decodeURIComponent(seg); } catch { return seg; } }
    } else if (key) {
      const v = u.searchParams.get(key);
      if (v !== null && v !== 'REDACTED' && !v.includes('<secret>') && !SENSITIVE_KEY.test(key)) return v.slice(0, 100);
    }
  }
  return undefined;
}

function securitySchemes(auth, storage) {
  const schemes = {};
  const names = [];
  for (const a of auth) {
    if (a === 'cookie') {
      const c = (storage || []).find((e) => e.area === 'cookie' && ['session-id', 'auth-token'].includes(e.kind));
      schemes.cookieAuth = { type: 'apiKey', in: 'cookie', name: c?.key || 'session', description: c ? 'Session cookie seen in the browser.' : 'Cookies were sent; the session cookie name was not identified.' };
      names.push('cookieAuth');
    } else if (a === 'bearer' || a === 'basic' || a === 'digest') {
      const n = `${a}Auth`;
      schemes[n] = a === 'bearer' ? { type: 'http', scheme: 'bearer' } : { type: 'http', scheme: a };
      names.push(n);
    } else if (/^x-(api-key|auth|access-token)/.test(a)) {
      const n = a.replace(/[^a-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : '')) + 'Header';
      schemes[n] = { type: 'apiKey', in: 'header', name: a };
      names.push(n);
    } else if (/^x-(csrf|xsrf)/.test(a)) {
      // anti-CSRF header: a parameter, not a credential
    } else if (/^[a-z][\w-]*$/.test(a) && a !== 'authorization') {
      const n = `${a}Auth`;
      schemes[n] = { type: 'http', scheme: a };
      names.push(n);
    } else {
      schemes.authorizationHeader = { type: 'apiKey', in: 'header', name: 'Authorization' };
      names.push('authorizationHeader');
    }
  }
  return { schemes, names: [...new Set(names)] };
}

const BORING_HEADERS = /^(accept|accept-encoding|accept-language|cache-control|connection|content-length|content-type|cookie|authorization|host|origin|pragma|referer|user-agent|sec-|te$|dnt|upgrade-insecure-requests|priority|if-none-match|if-modified-since|range|x-requested-with)/i;

/**
 * Build an OpenAPI 3.1 document.
 * @param data  knowledge-base export: { site, endpoints, samples?, storage? }
 * @param opts  { includeThirdParty=false, includeUnverified=true, examples=true }
 */
export function toOpenAPI(data, { includeThirdParty = false, includeUnverified = true, examples = true } = {}) {
  const { site = {}, endpoints = [], samples = [], storage = [] } = data || {};
  const origin = site.origin || endpoints[0]?.origin || 'https://example.invalid';
  const host = safeUrl(origin)?.hostname || origin;
  const skipped = { thirdParty: 0, unverified: 0, notApi: 0, method: 0 };

  // 1. group endpoints that become one OpenAPI operation: same server, same path skeleton, same method
  const groups = new Map();
  for (const ep of endpoints) {
    // routes found in JavaScript carry no method ("ANY"): exported as GET and marked as assumed
    const anyMethod = ep.method === 'ANY';
    const method = anyMethod ? 'get' : String(ep.method || '').toLowerCase();
    if (!METHODS.has(method)) { skipped.method++; continue; }
    if (!API_CATEGORIES.has(ep.category) && !(ep.schema && ep.category !== 'document')) { skipped.notApi++; continue; }
    const t = parseTemplate(ep.template, origin);
    // robots.txt / sitemap lines are pages unless the path looks like an API (older knowledge bases labelled them api)
    if ((ep.sources || []).every((s) => s === 'robots' || s === 'sitemap') && !ep.schema && guessCategory(t.path) !== 'api') { skipped.notApi++; continue; }
    const thirdParty = ep.thirdParty || siteOf(safeUrl(t.server)?.hostname) !== siteOf(host);
    if (thirdParty && !includeThirdParty) { skipped.thirdParty++; continue; }
    const observed = (ep.sources || []).includes('network') || Object.keys(ep.statuses || {}).length > 0;
    if (!observed && !includeUnverified) { skipped.unverified++; continue; }
    // the same route on several hosts (prod + staging, www + api) is one operation with several servers
    const key = `${skeleton(t.path)} ${method}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { servers: new Set(), rawPath: t.path, method, eps: [], ops: [], query: new Map(), thirdParty, assumed: true }));
    g.servers.add(t.server);
    if (!thirdParty) g.thirdParty = false;
    g.eps.push(ep);
    if (!anyMethod) g.assumed = false;
    if (t.op && !g.ops.includes(t.op)) g.ops.push(t.op);
    for (const q of t.query) g.query.set(q, (g.query.get(q) || 0) + 1);
  }

  const doc = {
    openapi: '3.1.0',
    info: {
      title: `${host} (observed API)`,
      version: new Date(site.lastSeen || Date.now()).toISOString().slice(0, 10),
      description: '',
    },
    jsonSchemaDialect: 'https://spec.openapis.org/oas/3.1/dialect/base',
    servers: [{ url: origin }],
    tags: [],
    paths: {},
    components: { securitySchemes: {} },
  };
  const usedIds = new Set();
  const tags = new Map();
  const pathOwner = new Map(); // skeleton -> { path, params }: one naming per path
  const samplesBy = new Map();
  for (const s of samples) {
    if (!s.endpointId || typeof s.body !== 'string') continue;
    const prev = samplesBy.get(s.endpointId);
    if (!prev || (s.ts || 0) > (prev.ts || 0)) samplesBy.set(s.endpointId, s);
  }
  let operations = 0;

  const sorted = [...groups.values()].sort((a, b) => a.rawPath.localeCompare(b.rawPath) || a.method.localeCompare(b.method));
  for (const g of sorted) {
    // 2. one path key per skeleton
    const skel = skeleton(g.rawPath);
    let owner = pathOwner.get(skel);
    if (!owner) pathOwner.set(skel, (owner = namePathParams(g.rawPath)));
    const item = doc.paths[owner.path] || (doc.paths[owner.path] = {});
    const servers = [...g.servers].sort((a, b) => (a === origin ? -1 : b === origin ? 1 : a.localeCompare(b)));

    // 3. merge everything observed for this operation
    let schema = null; let reqSchema = null;
    const statuses = {}; const contentTypes = new Set(); const reqTypes = new Set(); const auth = new Set(); const headers = new Set();
    const sources = new Set(); const pages = new Set(); const urls = [];
    let hits = 0; let firstSeen = Infinity; let lastSeen = 0; let purpose = ''; let notes = '';
    for (const ep of g.eps) {
      schema = merge(schema, ep.schema); reqSchema = merge(reqSchema, ep.reqSchema);
      for (const [k, v] of Object.entries(ep.statuses || {})) statuses[k] = (statuses[k] || 0) + v;
      (ep.contentTypes || []).forEach((c) => contentTypes.add(c));
      (ep.reqTypes || []).forEach((c) => reqTypes.add(c));
      (ep.auth || []).forEach((a) => auth.add(a));
      (ep.reqHeaderNames || []).forEach((h) => headers.add(h.toLowerCase()));
      (ep.sources || []).forEach((s) => sources.add(s));
      (ep.pages || []).forEach((p) => pages.add(p));
      urls.push(...(ep.examples || []));
      hits += ep.hits || 0;
      firstSeen = Math.min(firstSeen, ep.firstSeen || Infinity); lastSeen = Math.max(lastSeen, ep.lastSeen || 0);
      if (!purpose && ep.ai?.purpose) { purpose = ep.ai.purpose; notes = ep.ai.notes || ''; }
    }
    const observed = sources.has('network') || Object.keys(statuses).length > 0;

    const op = {};
    if (servers.length > 1 || servers[0] !== origin) op.servers = servers.map((url) => ({ url }));
    const tag = tagOf(owner.path, g.ops.length ? g.ops[0] : null);
    op.tags = [tag];
    tags.set(tag, (tags.get(tag) || 0) + 1);
    op.summary = purpose ? purpose.split(/(?<=[.!?])\s/)[0].slice(0, 120) : g.ops.length ? `GraphQL: ${g.ops.slice(0, 3).join(', ')}${g.ops.length > 3 ? '…' : ''}` : `${g.method.toUpperCase()} ${owner.path}`;
    const desc = [];
    if (purpose) desc.push(purpose);
    if (notes) desc.push(`Notes: ${notes}`);
    if (!observed) desc.push('Found in the site\'s JavaScript or robots/sitemap; never seen in traffic, so it may be stale or need parameters.');
    if (g.assumed) desc.push('The HTTP method was not visible where this route was found; GET is assumed.');
    else desc.push(`Seen ${hits} time${hits === 1 ? '' : 's'}${pages.size ? ` on ${[...pages].slice(0, 5).join(', ')}` : ''}.`);
    if (g.ops.length) desc.push(`GraphQL operations: ${g.ops.join(', ')}.`);
    op.description = desc.join('\n\n');
    op.operationId = operationId(g.method, owner.path, usedIds);

    // parameters
    const params = [];
    const segIndex = {};
    owner.path.split('/').forEach((s, i) => { const m = s.match(/^\{(\w+)\}$/); if (m) segIndex[m[1]] = i; });
    for (const p of owner.params) {
      // placeholders in routes found in JS stand for any value; only observed URLs tell the type
      const param = { name: p.name, in: 'path', required: true, schema: { ...((observed && PARAM_SCHEMAS[p.kind]) || { type: 'string' }) } };
      const ex = examples ? exampleFromUrls(urls, segIndex[p.name]) : undefined;
      if (ex !== undefined && !/^(jwt|token)$/.test(p.kind)) param.example = param.schema.type === 'integer' && /^\d+$/.test(ex) ? Number(ex) : ex;
      params.push(param);
    }
    for (const [q, n] of [...g.query].sort()) {
      const param = { name: q, in: 'query', required: false, schema: { type: 'string' } };
      if (g.eps.length > 1 && n === g.eps.length) param.description = 'Sent on every observed call.';
      if (SENSITIVE_KEY.test(q)) param['x-sensitive'] = true;
      const ex = examples ? exampleFromUrls(urls, undefined, q) : undefined;
      if (ex !== undefined) param.example = ex;
      params.push(param);
    }
    for (const h of [...headers].sort()) {
      if (BORING_HEADERS.test(h) || auth.has(h) && /^x-(api-key|auth|access-token)/.test(h)) continue;
      params.push({ name: h, in: 'header', required: false, schema: { type: 'string' }, ...(/^x-(csrf|xsrf)/.test(h) ? { description: 'Anti-CSRF token.' } : {}) });
    }
    if (params.length) op.parameters = params;

    // request body
    if (reqSchema || g.ops.length) {
      const type = reqTypes.has('application/json') ? 'application/json' : ['multipart/form-data', 'application/x-www-form-urlencoded'].find((t) => reqTypes.has(t)) || 'application/json';
      op.requestBody = { content: { [type]: { schema: reqSchema ? shapeToSchema(reqSchema, { examples }) : { type: 'object', properties: { query: { type: 'string' }, operationName: { type: 'string' }, variables: { type: 'object' } } } } } };
    }

    // responses
    const codes = Object.keys(statuses).filter((c) => /^[1-5]\d\d$/.test(c)).sort();
    const okCode = codes.find((c) => c.startsWith('2')) || (schema ? '200' : null);
    const responses = {};
    const ctype = [...contentTypes].find((c) => /json/.test(c)) || [...contentTypes][0] || (g.eps[0].category === 'feed' ? 'application/rss+xml' : 'application/json');
    for (const c of new Set([...codes, ...(okCode ? [okCode] : [])])) {
      const r = { description: `${c.startsWith('2') ? 'Success' : c.startsWith('3') ? 'Redirect' : c === '401' || c === '403' ? 'Not authorised' : c === '404' ? 'Not found' : c.startsWith('4') ? 'Client error' : 'Server error'}${statuses[c] ? ` (seen ${statuses[c]}×)` : ''}` };
      if (c === okCode && schema) {
        const media = { schema: shapeToSchema(schema, { examples }) };
        if (examples) {
          const s = g.eps.map((ep) => samplesBy.get(ep.id)).find(Boolean);
          if (s) { try { media.example = shrinkJSON(redactJSON(JSON.parse(s.body)), { arr: 2, str: 120, depth: 6 }); } catch { /* truncated or not JSON */ } }
        }
        r.content = { [/json/.test(ctype) ? ctype : 'application/json']: media };
      }
      responses[c] = r;
    }
    if (!Object.keys(responses).length) responses.default = { description: observed ? 'Response not recorded.' : 'Not observed.' };
    op.responses = responses;

    // security
    const sec = securitySchemes([...auth], storage);
    Object.assign(doc.components.securitySchemes, sec.schemes);
    if (sec.names.length) op.security = sec.names.map((n) => ({ [n]: [] }));

    op['x-sitelore'] = {
      observed, hits, sources: [...sources],
      ...(Number.isFinite(firstSeen) ? { firstSeen: new Date(firstSeen).toISOString() } : {}),
      ...(lastSeen ? { lastSeen: new Date(lastSeen).toISOString() } : {}),
      ...(g.ops.length ? { graphqlOperations: g.ops } : {}),
      ...(g.assumed ? { methodAssumed: true } : {}),
      ...(g.thirdParty ? { thirdParty: true } : {}),
    };
    item[g.method] = op;
    operations++;
  }

  doc.tags = [...tags].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, description: `${n} operation${n === 1 ? '' : 's'}` }));
  if (!Object.keys(doc.components.securitySchemes).length) delete doc.components;
  const notes = [
    `Reconstructed by SiteLore from browser traffic on ${origin}: ${operations} operations. This is not an official API description.`,
    'Schemas come from observed responses: a field marked required was present every time it was seen; types and formats are inferred. Values of sensitive fields are never included.',
  ];
  if (site.summary?.overview) notes.push(site.summary.overview);
  const left = [];
  if (skipped.thirdParty) left.push(`${skipped.thirdParty} third-party endpoints`);
  if (skipped.unverified) left.push(`${skipped.unverified} endpoints only found in JavaScript`);
  if (left.length) notes.push(`Left out: ${left.join(', ')}.`);
  doc.info.description = notes.join('\n\n');
  doc['x-sitelore'] = { generator: 'SiteLore', exportedAt: new Date().toISOString(), operations, skipped };
  return doc;
}

/** Postman collection v2.1 from an OpenAPI document made by toOpenAPI. */
export function toPostman(doc) {
  const base = doc.servers?.[0]?.url || '';
  const folders = new Map();
  let bearer = false;
  for (const [path, item] of Object.entries(doc.paths || {})) {
    for (const [method, op] of Object.entries(item)) {
      if (!METHODS.has(method)) continue;
      const server = op.servers?.[0]?.url;
      const params = op.parameters || [];
      const pathSegs = path.split('/').filter(Boolean).map((s) => s.replace(/^\{(\w+)\}$/, ':$1'));
      const query = params.filter((p) => p.in === 'query').map((p) => ({ key: p.name, value: p.example !== undefined ? String(p.example) : '' }));
      const hostPart = server ? server : '{{baseUrl}}';
      const qs = query.length ? '?' + query.map((q) => `${q.key}=${q.value}`).join('&') : '';
      const request = {
        method: method.toUpperCase(),
        header: params.filter((p) => p.in === 'header').map((p) => ({ key: p.name, value: '', disabled: true })),
        url: {
          raw: `${hostPart}/${pathSegs.join('/')}${qs}`,
          host: [hostPart],
          path: pathSegs,
          ...(query.length ? { query } : {}),
          ...(params.some((p) => p.in === 'path') ? { variable: params.filter((p) => p.in === 'path').map((p) => ({ key: p.name, value: p.example !== undefined ? String(p.example) : '' })) } : {}),
        },
        description: op.description || '',
      };
      const content = op.requestBody?.content;
      if (content) {
        const [type, media] = Object.entries(content)[0];
        const sample = sampleFromSchema(media.schema);
        if (type === 'multipart/form-data') {
          request.body = { mode: 'formdata', formdata: Object.entries(sample || {}).map(([key, value]) => ({ key, value: value == null ? '' : String(value), type: 'text' })) };
        } else if (type === 'application/x-www-form-urlencoded') {
          request.body = { mode: 'urlencoded', urlencoded: Object.entries(sample || {}).map(([key, value]) => ({ key, value: value == null ? '' : String(value) })) };
        } else {
          request.body = { mode: 'raw', raw: JSON.stringify(sample, null, 2), options: { raw: { language: 'json' } } };
        }
        request.header.push({ key: 'Content-Type', value: type });
      }
      const schemes = (op.security || []).flatMap((s) => Object.keys(s));
      const scheme = schemes.map((n) => doc.components?.securitySchemes?.[n]).find(Boolean);
      if (scheme?.type === 'http' && scheme.scheme === 'bearer') { request.auth = { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}', type: 'string' }] }; bearer = true; }
      else if (scheme?.type === 'apiKey' && scheme.in === 'header') request.auth = { type: 'apikey', apikey: [{ key: 'key', value: scheme.name, type: 'string' }, { key: 'value', value: '{{apiKey}}', type: 'string' }, { key: 'in', value: 'header', type: 'string' }] };
      const tag = op.tags?.[0] || 'root';
      if (!folders.has(tag)) folders.set(tag, []);
      folders.get(tag).push({ name: op.summary || `${method.toUpperCase()} ${path}`, request });
    }
  }
  const variable = [{ key: 'baseUrl', value: base, type: 'string' }];
  if (bearer) variable.push({ key: 'token', value: '', type: 'string' });
  if ([...folders.values()].flat().some((r) => r.request.auth?.type === 'apikey')) variable.push({ key: 'apiKey', value: '', type: 'string' });
  return {
    info: {
      name: doc.info?.title || 'SiteLore export',
      description: doc.info?.description || '',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: [...folders].map(([name, item]) => ({ name, item })),
    variable,
  };
}
