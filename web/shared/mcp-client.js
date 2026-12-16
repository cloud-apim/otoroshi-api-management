// An MCP client over Streamable HTTP, for what the product says to an MCP server: the portal (its MCP tab, its chat,
// the apps of the tools) and the console (the MCP descriptor of an api filled from its server), through the gateway.
// It speaks both revisions of the protocol:
//  - the stateless one first (2026-07-28): no handshake, no session — every request carries the version, the client
//    and its capabilities in `_meta`, mirrored in headers (`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`, and
//    `Mcp-Param-*` for the arguments a tool annotates `x-mcp-header`); `server/discover` says what the server is;
//  - the `initialize` handshake of the earlier ones (2025-11-25 and before) when the server does not speak it.
// No dependency: the server of the product uses it too.

export const MCP_STATELESS = '2026-07-28';
export const MCP_HANDSHAKE = '2025-11-25';
// MCP Apps: the extension of the protocol, and the type of the interface of a tool
export const MCP_APPS_EXTENSION = 'io.modelcontextprotocol/ui';
export const MCP_APP_MIME = 'text/html;profile=mcp-app';
// the clients of the product host MCP Apps (the portal) or keep what a host needs (the descriptor): they say so
const CAPABILITIES = { extensions: { [MCP_APPS_EXTENSION]: { mimeTypes: [MCP_APP_MIME] } } };
// what is said when there is nothing the server says: English, or the dictionary of the caller
const MESSAGES = {
  'mcp.inputRequired': 'the server asks for what the client can not give ({methods})',
  'mcp.incomplete': 'the server did not complete {method}',
  'app.noAnswer': 'the server did not answer',
};
const english = (key, params = {}) => String(MESSAGES[key] || key).replace(/\{(\w+)\}/g, (_, k) => params[k] ?? '');
const META = {
  version: 'io.modelcontextprotocol/protocolVersion',
  client: 'io.modelcontextprotocol/clientInfo',
  capabilities: 'io.modelcontextprotocol/clientCapabilities',
  server: 'io.modelcontextprotocol/serverInfo',
};
const HEADER_MISMATCH = -32020;
// the methods whose `Mcp-Name` header mirrors a parameter
const NAMED = { 'tools/call': 'name', 'prompts/get': 'name', 'resources/read': 'uri' };
// the keywords of a schema whose keys are names, not keywords
const NAME_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']);
const MAX_ROUNDS = 3;
const MAX_PAGES = 20;

// the JSON-RPC answer of a response: a JSON body, or the answer among the events of a stream
export function answerOf(res) {
  const text = String(res?.body || '').trim();
  if (!text) return null;
  try {
    if (text.startsWith('{')) return JSON.parse(text);
    const events = text
      .split(/\r?\n\r?\n/)
      .map((e) =>
        e
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).replace(/^ /, ''))
          .join('\n')
      )
      .filter(Boolean)
      .map((d) => {
        try {
          return JSON.parse(d);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    return events.filter((e) => 'result' in e || 'error' in e).pop() || events.pop() || null;
  } catch {
    return null;
  }
}

// a value in a header: as it is when a header can carry it, in base64 otherwise
export function headerValue(value) {
  const s = String(value);
  const plain = /^[\x20-\x7e\t]*$/.test(s) && !/^[ \t]|[ \t]$/.test(s) && !(s.startsWith('=?base64?') && s.endsWith('?='));
  if (plain) return s;
  let bin = '';
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return `=?base64?${btoa(bin)}?=`;
}

// the `Mcp-Param-*` headers of a call: the arguments its tool annotates `x-mcp-header` (a string, an integer or a
// boolean, reached through `properties`)
export function paramHeaders(schema, args) {
  const found = [];
  const walk = (value, path, nameMap) => {
    if (Array.isArray(value)) value.forEach((c, i) => walk(c, [...path, String(i)], false));
    else if (value && typeof value === 'object')
      for (const [k, c] of Object.entries(value)) {
        if (!nameMap && k === 'x-mcp-header') {
          if (typeof c === 'string') found.push({ name: c, path });
        } else walk(c, [...path, k], !nameMap && NAME_MAPS.has(k));
      }
  };
  walk(schema || {}, [], false);
  const headers = {};
  for (const { name, path } of found) {
    if (!path.length || path.length % 2 || path.some((p, i) => i % 2 === 0 && p !== 'properties')) continue;
    let v = args;
    for (const key of path.filter((_, i) => i % 2 === 1)) v = v && typeof v === 'object' && !Array.isArray(v) ? v[key] : undefined;
    if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isSafeInteger(v))) headers[`mcp-param-${name}`] = headerValue(String(v));
  }
  return headers;
}

// a result without what is the protocol's: its type, its caching hints, the identity of the server
function clean(result) {
  if (!result || typeof result !== 'object') return result;
  const { resultType, ttlMs, cacheScope, ...rest } = result;
  if (rest._meta && typeof rest._meta === 'object') {
    const { [META.server]: _server, ...meta } = rest._meta;
    if (Object.keys(meta).length) rest._meta = meta;
    else delete rest._meta;
  }
  return rest;
}

// a client of an MCP server: `transport` sends a request ({ method, headers, body }) and answers what came back
// ({ status, headers, body, durationMs }); `client`, who it is; `t`, what it says
export function mcpClient({ transport, client = { name: 'otoroshi-api-management', version: '1.0.0' }, t = english }) {
  let era = null;
  let version = null;
  let session = null;
  let server = null;
  let ids = 1;
  // the tools, for the headers of their calls
  const tools = new Map();

  const post = (method, params, { id = ids++, headers = {} } = {}) =>
    transport({
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', ...(id != null ? { id } : {}), method, ...(params ? { params } : {}) }),
    });

  // a message as the revision of the server wants it
  const send = (method, params = {}, { id } = {}) => {
    if (era === 'stateless') {
      const field = NAMED[method];
      return post(
        method,
        { ...params, _meta: { ...(params._meta || {}), [META.version]: MCP_STATELESS, [META.client]: client, [META.capabilities]: CAPABILITIES } },
        {
          id,
          headers: {
            'mcp-protocol-version': MCP_STATELESS,
            'mcp-method': method,
            ...(field && typeof params[field] === 'string' ? { 'mcp-name': headerValue(params[field]) } : {}),
            ...(method === 'tools/call' ? paramHeaders(tools.get(params.name)?.inputSchema, params.arguments || {}) : {}),
          },
        }
      );
    }
    return post(method, params, { id, headers: { 'mcp-protocol-version': version || MCP_HANDSHAKE, ...(session ? { 'mcp-session-id': session } : {}) } });
  };

  // what the server is, in the revision it speaks: the stateless one when it says it does, the handshake otherwise
  const connect = async () => {
    era = 'stateless';
    version = MCP_STATELESS;
    session = null;
    const discovered = await send('server/discover', {}).catch(() => null);
    const found = answerOf(discovered)?.result;
    if (found && (found.supportedVersions || []).includes(MCP_STATELESS)) {
      server = { era, version, info: found._meta?.[META.server] || null, capabilities: found.capabilities || {}, instructions: found.instructions || null };
      return server;
    }
    era = 'handshake';
    version = MCP_HANDSHAKE;
    const init = await post('initialize', { protocolVersion: MCP_HANDSHAKE, capabilities: CAPABILITIES, clientInfo: client });
    const answer = answerOf(init);
    if (init.status !== 200 || !answer?.result) {
      era = null;
      throw new Error(answer?.error?.message || `${init.status} ${String(init.body || '').slice(0, 300)}`);
    }
    session = init.headers?.['mcp-session-id'] || null;
    version = answer.result.protocolVersion || MCP_HANDSHAKE;
    await send('notifications/initialized', undefined, { id: null });
    server = { era, version, info: answer.result.serverInfo || null, capabilities: answer.result.capabilities || {}, instructions: answer.result.instructions || null };
    return server;
  };

  // a request and its answer, as the server completes it: an interim result asking only to be sent again with its
  // state is; a call whose headers the server no longer expects is made again once its tools are listed again
  const call = async (method, params = {}) => {
    if (!era) await connect();
    let p = params;
    let relisted = false;
    for (let round = 0; round <= MAX_ROUNDS; round++) {
      const res = await send(method, p);
      const answer = answerOf(res);
      const out = { status: res.status, durationMs: res.durationMs, raw: answer ? null : res.body };
      if (answer?.error?.code === HEADER_MISMATCH && method === 'tools/call' && !relisted) {
        relisted = true;
        await listTools();
        continue;
      }
      const result = answer?.result;
      if (result?.resultType === 'input_required') {
        const asked = Object.values(result.inputRequests || {})
          .map((r) => r?.method)
          .filter(Boolean);
        if (asked.length) return { ...out, answer: { ...answer, result: undefined, error: { code: -32603, message: t('mcp.inputRequired', { methods: [...new Set(asked)].join(', ') }) } } };
        if (result.requestState) {
          p = { ...params, requestState: result.requestState };
          continue;
        }
      }
      return { ...out, answer: result ? { ...answer, result: clean(result) } : answer };
    }
    return { status: 0, answer: { error: { code: -32603, message: t('mcp.incomplete', { method }) } } };
  };

  // the result of a request, or why there is none
  const result = async (method, params) => {
    const { answer } = await call(method, params);
    if (!answer) throw new Error(t('app.noAnswer'));
    if (answer.error) throw new Error(answer.error.message || JSON.stringify(answer.error));
    return answer.result;
  };

  // a list of the server, every page of it: its tools, its prompts, its resources, its resource templates
  const listAll = async (method, field) => {
    const all = [];
    let cursor = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await result(method, cursor ? { cursor } : {});
      all.push(...(r?.[field] || []));
      cursor = r?.nextCursor || null;
      if (!cursor) break;
    }
    return all;
  };
  const listTools = async () => {
    const all = await listAll('tools/list', 'tools');
    tools.clear();
    for (const x of all) tools.set(x.name, x);
    return all;
  };
  // what the server offers, as its capabilities say: what its MCP descriptor holds
  const describe = async () => {
    const caps = server?.capabilities || (await connect()).capabilities || {};
    const out = { tools: await listTools() };
    const optional = async (method, field) => (await listAll(method, field).catch(() => [])) || [];
    if (caps.prompts) out.prompts = await optional('prompts/list', 'prompts');
    if (caps.resources) {
      out.resources = await optional('resources/list', 'resources');
      out.resourceTemplates = await optional('resources/templates/list', 'resourceTemplates');
    }
    if (server?.instructions) out.instructions = server.instructions;
    return out;
  };

  return {
    connect,
    call,
    result,
    listAll,
    listTools,
    describe,
    get server() {
      return server;
    },
  };
}

