// The types of an api: http, an AI inference proxy, an MCP server, an event broker proxy. The gateway
// says which ones it serves — the extensions it has —; the type is chosen when the api is created, and
// does not change; the apis are listed by type.
//
// Needs the docker stack (mise run up); the types of the extensions with the LLM and Event Brokers
// extensions on the gateway (OTOROSHI_EXTENSIONS).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'api-types-token';

const { start } = await import('../server/main.js');

const RUN = Date.now().toString(36);
const WS = `types-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
let server;
const ids = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer api-types-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

server = await start();
const types = await ok('GET', '/gateway/api-types');
const served = (type) => types.find((t) => t.type === type)?.available === true;

beforeAll(async () => {
  await ok('POST', '/workspaces', { name: `Types ${RUN}`, slug: WS });
});

afterAll(async () => {
  try {
    const left = (await call('GET', `/workspaces/${WS}/apis`)).body;
    for (const a of Array.isArray(left) ? left : []) await call('DELETE', `/workspaces/${WS}/apis/${a.id}`);
    await call('DELETE', `/workspaces/${WS}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the types of an api', () => {
  test('the gateway says which ones it serves: http always, the others with their extension', () => {
    expect(types.map((t) => t.type)).toEqual(['http', 'ai', 'mcp', 'events']);
    expect(types[0]).toMatchObject({ type: 'http', available: true, extension: null });
    expect(types.find((t) => t.type === 'events')).toMatchObject({ extension: 'Event Brokers extension', plugin: expect.stringContaining('EventsGateway') });
  });

  test('an api is http by default; another type is chosen when it is created', async () => {
    ids.http = (await ok('POST', `/workspaces/${WS}/apis`, { name: `Plain ${RUN}`, domain: `plain-${RUN}.oto.tools` })).id;
    expect((await ok('GET', `/workspaces/${WS}/apis/${ids.http}`)).draft.type).toBe('http');
    expect((await call('POST', `/workspaces/${WS}/apis`, { name: `Soap ${RUN}`, type: 'soap', domain: `soap-${RUN}.oto.tools` })).status).toBe(400);
  });

  test.skipIf(!served('mcp'))('a type the gateway serves: created, listed by type, and it does not change', async () => {
    ids.mcp = (await ok('POST', `/workspaces/${WS}/apis`, { name: `Tools ${RUN}`, type: 'mcp', domain: `tools-${RUN}.oto.tools` })).id;
    const api = await ok('GET', `/workspaces/${WS}/apis/${ids.mcp}`);
    expect(api.draft.type).toBe('mcp');
    expect((await ok('GET', `/workspaces/${WS}/apis?type=mcp`)).map((a) => [a.id, a.type])).toEqual([[ids.mcp, 'mcp']]);
    expect((await ok('GET', `/workspaces/${WS}/apis?type=http`)).map((a) => a.id)).toEqual([ids.http]);
    const changed = await call('PUT', `/workspaces/${WS}/apis/${ids.mcp}/draft`, { ...api.draft, type: 'http' });
    expect(changed.status).toBe(400);
    expect(changed.body.error).toContain('chosen at its creation');
  });
});
