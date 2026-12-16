// The MCP descriptor of an MCP api: what its server lists, kept with the documentation of a version, so that the
// portal shows the reference of its tools without calling the server — as an OpenAPI or an AsyncAPI does for the
// other apis. It is the result of `tools/list` ({ "tools": [...] }); the JSON-RPC answer that carries it, or the
// list of the tools alone, are read too. It may hold what the other lists of the server give: `prompts`
// (prompts/list), `resources` (resources/list), `resourceTemplates` (resources/templates/list), and the
// `instructions` of the server. Like the documentation, it never reaches the gateway.
// No dependency: the server, the console and the portal read it the same way.

const LISTS = [
  ['tools', 'name'],
  ['prompts', 'name'],
  ['resources', 'uri'],
  ['resourceTemplates', 'uriTemplate'],
];

// the descriptor written in a version: { descriptor } when it reads, { error } when it does not, {} when empty
export function parseMcpDescriptor(content) {
  const text = typeof content === 'string' ? content.trim() : '';
  if (!text) return {};
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return { error: `not JSON: ${e.message}` };
  }
  return readMcpDescriptor(doc);
}

// a descriptor as a value: the result of tools/list, its JSON-RPC answer, or the tools alone
export function readMcpDescriptor(doc) {
  if (Array.isArray(doc)) doc = { tools: doc };
  if (doc && typeof doc === 'object' && doc.jsonrpc && doc.error) return { error: `a JSON-RPC error, not a list: ${doc.error.message || JSON.stringify(doc.error)}` };
  if (doc && typeof doc === 'object' && doc.jsonrpc && doc.result && typeof doc.result === 'object') doc = doc.result;
  if (!doc || typeof doc !== 'object') return { error: 'not an object: the result of tools/list is { "tools": [...] }' };
  if (!Array.isArray(doc.tools)) return { error: 'no "tools" list: the result of tools/list is { "tools": [...] }' };
  const descriptor = {};
  for (const [field, key] of LISTS) {
    if (doc[field] === undefined) continue;
    if (!Array.isArray(doc[field])) return { error: `"${field}" is not a list` };
    const bad = doc[field].findIndex((x) => !x || typeof x !== 'object' || typeof x[key] !== 'string' || !x[key].trim());
    if (bad >= 0) return { error: `${field}[${bad}] has no "${key}"` };
    descriptor[field] = doc[field];
  }
  const names = descriptor.tools.map((x) => x.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) return { error: `the tool "${twice}" is listed twice` };
  if (typeof doc.instructions === 'string' && doc.instructions.trim()) descriptor.instructions = doc.instructions;
  return { descriptor };
}

// how many of each a descriptor holds
export function mcpDescriptorSummary(descriptor) {
  return Object.fromEntries(LISTS.map(([field]) => [field, (descriptor?.[field] || []).length]));
}

// the local definitions of a schema ($defs, definitions), for its references
function resolve(schema, root, depth = 0) {
  if (!schema || typeof schema !== 'object' || depth > 8) return schema || {};
  const ref = schema.$ref;
  if (typeof ref === 'string' && ref.startsWith('#/')) {
    const target = ref
      .slice(2)
      .split('/')
      .reduce((o, k) => (o && typeof o === 'object' ? o[k.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined), root);
    if (target) return resolve({ ...target, ...Object.fromEntries(Object.entries(schema).filter(([k]) => k !== '$ref')) }, root, depth + 1);
  }
  return schema;
}
export const resolveSchema = (schema, root) => resolve(schema, root || schema);

// the type a schema says, as a reader reads it: string, integer, array of string, one of…
export function typeOf(schema, root) {
  const s = resolve(schema, root || schema);
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (Array.isArray(s.type)) return s.type.filter((x) => x !== 'null').join(' | ') + (s.type.includes('null') ? ' | null' : '');
  if (s.type === 'array') return `array of ${typeOf(s.items || {}, root || schema)}`;
  if (s.type) return s.type;
  const alt = s.anyOf || s.oneOf;
  if (Array.isArray(alt)) return alt.map((x) => typeOf(x, root || schema)).join(' | ');
  if (s.properties) return 'object';
  if (s.enum) return 'enum';
  return 'any';
}

// arguments to start from, as an input schema says them: its examples, its defaults, its first values, a value of
// its type — every property, to the depth of a reader
export function exampleOf(schema, root, depth = 0) {
  const top = root || schema;
  const s = resolve(schema || {}, top);
  if (Array.isArray(s.examples) && s.examples.length) return s.examples[0];
  if (s.example !== undefined) return s.example;
  if (s.default !== undefined) return s.default;
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  const alt = s.anyOf || s.oneOf;
  if (!s.type && Array.isArray(alt) && alt.length) return exampleOf(alt.find((x) => resolve(x, top).type !== 'null') || alt[0], top, depth);
  const type = Array.isArray(s.type) ? s.type.find((x) => x !== 'null') : s.type || (s.properties ? 'object' : undefined);
  if (depth > 4) return type === 'object' ? {} : type === 'array' ? [] : null;
  switch (type) {
    case 'object':
      return Object.fromEntries(Object.entries(s.properties || {}).map(([k, p]) => [k, exampleOf(p, top, depth + 1)]));
    case 'array':
      return s.items ? [exampleOf(s.items, top, depth + 1)] : [];
    case 'integer':
      return typeof s.minimum === 'number' ? Math.ceil(s.minimum) : 0;
    case 'number':
      return typeof s.minimum === 'number' ? s.minimum : 0;
    case 'boolean':
      return false;
    case 'string':
      return s.format === 'date-time' ? '2026-01-01T00:00:00Z' : s.format === 'date' ? '2026-01-01' : s.format === 'email' ? 'someone@example.com' : s.format === 'uri' ? 'https://example.com' : 'string';
    default:
      return null;
  }
}
