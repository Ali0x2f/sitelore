import { test } from 'node:test';
import assert from 'node:assert/strict';
import { infer, merge } from '../lib/schema.js';
import { compactSchema, toSDL, parseDocument, observedOperations, observedSchema, usedFields, buildQuery, schemaStats, operationType, INTROSPECTION_QUERY } from '../lib/graphql.js';

// tiny introspection result builder
const named = (kind, name) => ({ kind, name, ofType: null });
const nn = (t) => ({ kind: 'NON_NULL', name: null, ofType: t });
const list = (t) => ({ kind: 'LIST', name: null, ofType: t });
const S = (n) => named('SCALAR', n);
const O = (n) => named('OBJECT', n);
const field = (name, type, args = [], extra = {}) => ({ name, type, args: args.map(([n, t]) => ({ name: n, type: t, defaultValue: null, description: null })), isDeprecated: false, deprecationReason: null, description: null, ...extra });
const INTRO = { data: { __schema: {
  queryType: { name: 'Query' }, mutationType: { name: 'Mutation' }, subscriptionType: null,
  types: [
    { kind: 'OBJECT', name: 'Query', fields: [field('me', O('User')), field('user', O('User'), [['id', nn(S('ID'))]]), field('search', nn(list(nn(named('UNION', 'Result')))), [['q', nn(S('String'))]]), field('adminStats', O('Stats'), [], { description: 'Internal' })] },
    { kind: 'OBJECT', name: 'Mutation', fields: [field('updateProfile', O('User'), [['input', nn(named('INPUT_OBJECT', 'ProfileInput'))]]), field('deleteUser', S('Boolean'), [['id', nn(S('ID'))]])] },
    { kind: 'OBJECT', name: 'User', description: 'A person', interfaces: [{ name: 'Node' }], fields: [field('id', nn(S('ID'))), field('name', S('String')), field('email', S('String')), field('role', named('ENUM', 'Role')), field('posts', list(O('Post')), [['first', S('Int')]]), field('oldField', S('String'), [], { isDeprecated: true, deprecationReason: 'use name' })] },
    { kind: 'OBJECT', name: 'Post', fields: [field('id', nn(S('ID'))), field('title', S('String')), field('createdAt', S('DateTime'))] },
    { kind: 'OBJECT', name: 'Stats', fields: [field('users', S('Int'))] },
    { kind: 'INTERFACE', name: 'Node', fields: [field('id', nn(S('ID')))], possibleTypes: [{ name: 'User' }] },
    { kind: 'UNION', name: 'Result', possibleTypes: [{ name: 'User' }, { name: 'Post' }] },
    { kind: 'ENUM', name: 'Role', enumValues: [{ name: 'ADMIN', isDeprecated: false }, { name: 'MEMBER', isDeprecated: false }] },
    { kind: 'INPUT_OBJECT', name: 'ProfileInput', inputFields: [{ name: 'name', type: nn(S('String')), defaultValue: null }, { name: 'bio', type: S('String'), defaultValue: '""' }] },
    { kind: 'SCALAR', name: 'DateTime' }, { kind: 'SCALAR', name: 'String' }, { kind: 'SCALAR', name: 'ID' }, { kind: 'SCALAR', name: 'Boolean' }, { kind: 'SCALAR', name: 'Int' },
    { kind: 'OBJECT', name: '__Schema', fields: [] },
  ],
} } };

test('introspection query asks for the whole schema', () => {
  assert.match(INTROSPECTION_QUERY, /__schema[\s\S]*queryType[\s\S]*possibleTypes/);
  assert.equal(parseDocument(INTROSPECTION_QUERY).operations[0].name, 'IntrospectionQuery', 'it parses with our own parser');
});

test('compactSchema renders type references and drops introspection types', () => {
  const s = compactSchema(INTRO);
  assert.equal(s.source, 'introspection');
  assert.ok(!s.types.some((t) => t.name.startsWith('__')));
  const q = s.types.find((t) => t.name === 'Query');
  assert.equal(q.fields.find((f) => f.name === 'search').type, '[Result!]!');
  assert.deepEqual(q.fields.find((f) => f.name === 'user').args, [{ name: 'id', type: 'ID!' }]);
  assert.equal(s.types.find((t) => t.name === 'User').fields.find((f) => f.name === 'oldField').deprecated, 'use name');
  assert.deepEqual(schemaStats(s), { types: 14, queries: 4, mutations: 2, subscriptions: 0 });
  assert.throws(() => compactSchema({ data: null }));
});

test('toSDL writes readable SDL', () => {
  const sdl = toSDL(compactSchema(INTRO));
  assert.match(sdl, /type User implements Node \{/);
  assert.match(sdl, /"""A person"""/);
  assert.match(sdl, /user\(id: ID!\): User/);
  assert.match(sdl, /search\(q: String!\): \[Result!\]!/);
  assert.match(sdl, /oldField: String @deprecated\(reason: "use name"\)/);
  assert.match(sdl, /union Result = User \| Post/);
  assert.match(sdl, /enum Role \{\n {2}ADMIN/);
  assert.match(sdl, /input ProfileInput \{\n {2}name: String!\n {2}bio: String = ""/);
  assert.match(sdl, /scalar DateTime/);
  assert.ok(!/scalar String/.test(sdl) && !/schema \{/.test(sdl), 'built-ins and default roots are implicit');
});

test('parseDocument handles variables, aliases, fragments, inline fragments and truncation', () => {
  const doc = parseDocument(`# comment
    query GetUser($id: ID!, $n: Int = 5) @cached {
      me: user(id: $id) { ...UserBits posts(first: $n) { id title } ... on User { role } }
    }
    fragment UserBits on User { id name email }`);
  const op = doc.operations[0];
  assert.equal(op.name, 'GetUser');
  assert.deepEqual(op.variables, { id: 'ID!', n: 'Int' });
  const f = op.selections[0];
  assert.equal(f.name, 'user'); assert.equal(f.alias, 'me');
  assert.deepEqual(f.args, [{ name: 'id', var: 'id' }]);
  assert.deepEqual(doc.fragments.UserBits.selections.map((s) => s.name), ['id', 'name', 'email']);
  assert.equal(parseDocument('{ viewer { login } }').operations[0].type, 'query');
  const cut = parseDocument('mutation Save($x: String!) { save(x: $x) { id na');
  assert.equal(cut.operations[0].selections[0].name, 'save', 'truncated documents still parse');
  assert.equal(operationType('mutation X { a }'), 'mutation');
  assert.equal(operationType('subscription { a }'), 'subscription');
});

const ep = (template, extra) => ({ id: template, category: 'graphql', template, hits: 3, examples: [], ...extra });
const samples = [
  { endpointId: '/graphql#GetUser', requestBody: JSON.stringify({ operationName: 'GetUser', variables: { id: '1' }, query: 'query GetUser($id: ID!) { user(id: $id) { ...U posts(first: 2) { id title } } } fragment U on User { __typename id name }' }) },
  { endpointId: '/graphql#Feed', requestBody: JSON.stringify({ operationName: 'Feed', variables: {}, extensions: { persistedQuery: { version: 1, sha256Hash: 'abc123' } } }) },
  { endpointId: '/graphql#Save', requestBody: JSON.stringify([{ operationName: 'Save', query: 'mutation Save($input: ProfileInput!) { updateProfile(input: $input) { id } }' }]) },
];
const response = merge(infer({ data: { user: { __typename: 'User', id: '1', name: 'Ann', posts: [{ id: '9', title: 'Hi' }] } } }), infer({ data: { user: { __typename: 'User', id: '2', name: 'Bo', posts: [] } } }));
const endpoints = [ep('/graphql#GetUser', { schema: response, hits: 10 }), ep('/graphql#Feed'), ep('/graphql#Save'), { id: 'x', category: 'api', template: '/api/x' }];

test('observedOperations reads the site\'s own queries, persisted hashes and batches', () => {
  const ops = observedOperations(endpoints, samples);
  const names = ops.map((o) => `${o.type} ${o.name}${o.persisted ? ' (persisted)' : ''}`);
  assert.deepEqual(names.sort(), ['mutation Save', 'query Feed (persisted)', 'query GetUser'].sort());
  const get = ops.find((o) => o.name === 'GetUser');
  assert.deepEqual(get.rootFields, ['user']);
  assert.equal(get.hits, 10);
  assert.ok(get.selections[0].selections.some((s) => s.inline && s.on === 'User'), 'fragment expanded');
});

test('observedSchema rebuilds the used part of the schema from queries and response shapes', () => {
  const s = observedSchema(observedOperations(endpoints, samples));
  assert.equal(s.source, 'observed');
  const q = s.types.find((t) => t.name === 'Query');
  const user = q.fields.find((f) => f.name === 'user');
  assert.equal(user.type, 'User', 'real type name from __typename');
  assert.deepEqual(user.args, [{ name: 'id', type: 'ID!' }], 'argument type from the variable definition');
  const U = s.types.find((t) => t.name === 'User');
  assert.equal(U.fields.find((f) => f.name === 'name').type, 'String');
  assert.equal(U.fields.find((f) => f.name === 'posts').type, '[Posts]');
  assert.ok(s.types.find((t) => t.name === 'Posts').inferred, 'names guessed without __typename are marked');
  assert.equal(s.types.find((t) => t.name === 'Mutation').fields[0].args[0].type, 'ProfileInput!');
  assert.match(toSDL(s), /type Query \{\n {2}user\(id: ID!\): User/);
});

test('usedFields marks what the UI uses; the rest is unused surface', () => {
  const schema = compactSchema(INTRO);
  const used = usedFields(schema, observedOperations(endpoints, samples));
  assert.ok(used.has('Query.user') && used.has('User.name') && used.has('Post.title') && used.has('Mutation.updateProfile'));
  assert.ok(!used.has('Query.adminStats') && !used.has('User.email') && !used.has('Mutation.deleteUser'));
});

test('buildQuery writes a runnable operation with variables', () => {
  const schema = compactSchema(INTRO);
  const q = buildQuery(schema, 'Query', 'user', { depth: 1 });
  assert.equal(q.operationType, 'query');
  assert.match(q.query, /^query User\(\$id: ID!\) \{\n {2}user\(id: \$id\) \{/);
  assert.match(q.query, /\n {4}email\n/);
  assert.match(q.query, /posts \{\n {6}id\n {6}title\n {6}createdAt\n {4}\}/);
  assert.ok(!q.query.includes('oldField'), 'deprecated fields skipped');
  assert.deepEqual(q.variables, { id: '' });
  const m = buildQuery(schema, 'Mutation', 'updateProfile');
  assert.equal(m.operationType, 'mutation');
  assert.deepEqual(m.variables, { input: { name: '' } });
  assert.match(buildQuery(schema, 'Query', 'search').query, /__typename\n {4}\.\.\. on User \{/);
  assert.equal(parseDocument(q.query).operations[0].selections[0].name, 'user', 'output parses');
});
