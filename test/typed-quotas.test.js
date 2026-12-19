// The quotas of the tool calls of an MCP server and of the events of an event broker proxy, through the
// gateway: a plan projects the quotas plugin of its extension, each subscription counting apart. A tool
// call over the quota is refused — not a tools/list —; an event published over the quota is not published;
// a stream of events consumed ends when its quota is reached.
//
// Needs the docker stack (mise run up) with the LLM extension 0.0.93 and the Event Brokers extension 1.3.0 or
// later — their quotas plugins (McpToolsQuota, EventBrokersQuota) —, and its Redis.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(120000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'typed-quotas-token';

const { start } = await import('../server/main.js');
const { oto, gatewayPlugins } = await import('../server/otoroshi/client.js');
const { TOOLS_QUOTA_PLUGIN, EVENTS_QUOTA_PLUGIN } = await import('../server/domain/typed-quotas.js');

const RUN = Date.now().toString(36);
const WS = `quotas-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const GATEWAY = process.env.OTOROSHI_GATEWAY || 'http://localhost:8080';
const AI = '/apis/ai-gateway.extensions.cloud-apim.com/v1';
const EB = '/apis/event-brokers.extensions.cloud-apim.com/v1';
const ids = { tool: `tool_q_${RUN}`, server: `server_q_${RUN}`, connection: `connection_q_${RUN}` };
let server;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer typed-quotas-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function until(fn, ms = 45000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await Bun.sleep(500);
  }
  return null;
}

server = await start();
const catalog = await gatewayPlugins();
const has = (id) => catalog.some((p) => p.id === id);
const apis = {};

// an api of a type, a plan of API keys with its quotas, deployed; n subscriptions and their keys
async function deployed(type, name, backend, quota) {
  const domain = `${name.toLowerCase()}-${RUN}.oto.tools`;
  const created = await ok('POST', `/workspaces/${WS}/apis`, { name: `${name} ${RUN}`, type, domain, contextPath: '/v1' });
  const draft = (await ok('GET', `/workspaces/${WS}/apis/${created.id}`)).draft;
  draft.backends[0][type] = { ...draft.backends[0][type], ...backend };
  draft.plans = [{ id: `plan_${type}_${RUN}`, name: 'Counted', status: 'published', rateLimit: { enabled: false }, auth: { kind: 'apikey', config: {} }, ...quota }];
  const saved = await ok('PUT', `/workspaces/${WS}/apis/${created.id}/draft`, draft);
  expect(saved.validation.errors).toEqual([]);
  expect(saved.validation.warnings.map((w) => w.code)).not.toContain('quota_plugin_missing');
  await ok('POST', `/workspaces/${WS}/apis/${created.id}/publish`, { comment: 'quotas', deploy: true });
  const keys = [];
  const subs = [];
  for (const app of [ids.first, ids.second, ids.third]) {
    const sub = await ok('POST', `/workspaces/${WS}/subscriptions`, { api_id: created.id, plan_id: `plan_${type}_${RUN}`, application_id: app });
    keys.push((await ok('GET', `/workspaces/${WS}/subscriptions/${sub.id}`)).credentials[0].bearer);
    subs.push(sub.id);
  }
  return { id: created.id, domain, keys, subs };
}
// the key of a subscription on the gateway carrying a metadata: its synchronisation done, then the gateway's own state
async function keyCarries(subId, name) {
  const clientId = (await ok('GET', `/workspaces/${WS}/subscriptions/${subId}`)).credentials[0].client_id;
  const done = await until(async () => ((await oto.getApikey(clientId))?.metadata?.[name] ? true : null), 30000);
  // the gateway refreshes the keys it holds in memory every few seconds
  await Bun.sleep(12000);
  return done;
}
const gw = (a, path, bearer, { method = 'GET', body, headers = {}, signal } = {}) =>
  fetch(`${GATEWAY}/v1${path}`, {
    method,
    signal,
    headers: { host: a.domain, authorization: `Bearer ${bearer}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeAll(async () => {
  await ok('POST', '/workspaces', { name: `Quotas ${RUN}`, slug: WS });
  const items = [];
  if (has(TOOLS_QUOTA_PLUGIN)) {
    const tool = await oto.getEntity(`${AI}/tool-functions`, '_template');
    await oto.upsertEntity(`${AI}/tool-functions`, { ...tool, id: ids.tool, name: `echo_${RUN}`, description: 'echoes', parameters: { text: { type: 'string' } }, required: ['text'], backend: { kind: 'QuickJs', options: { jsPath: "'inline module';\nexports.tool_call = function(a) { return JSON.parse(a).text; };" } } });
    const srv = await oto.getEntity(`${AI}/mcp-virtual-servers`, '_template');
    await oto.upsertEntity(`${AI}/mcp-virtual-servers`, { ...srv, id: ids.server, name: `Quota tools ${RUN}`, config: { ...(srv.config || {}), refs: [ids.tool] } });
    items.push({ type: 'ai-gateway.extensions.cloud-apim.com/mcp-virtual-servers', id: ids.server });
  }
  if (has(EVENTS_QUOTA_PLUGIN)) {
    const c = await oto.getEntity(`${EB}/event-broker-connections`, '_template?broker=redis');
    await oto.upsertEntity(`${EB}/event-broker-connections`, { ...c, id: ids.connection, name: `Quota redis ${RUN}`, settings: { ...c.settings, uri: 'redis://redis:6379', mode: 'streams' } });
    items.push({ type: 'event-brokers.extensions.cloud-apim.com/event-broker-connections', id: ids.connection });
  }
  await ok('PUT', `/workspaces/${WS}/gateway-entities`, { items });
  const team = await ok('POST', `/workspaces/${WS}/teams`, { name: `Consumers ${RUN}` });
  for (const name of ['first', 'second', 'third']) ids[name] = (await ok('POST', `/workspaces/${WS}/applications`, { name: `${name} ${RUN}`, team_id: team.id })).id;
});

afterAll(async () => {
  try {
    const left = (await call('GET', `/workspaces/${WS}/apis`)).body;
    for (const a of Array.isArray(left) ? left : []) await call('DELETE', `/workspaces/${WS}/apis/${a.id}`);
    await call('DELETE', `/workspaces/${WS}`);
    await oto.deleteEntity(`${AI}/mcp-virtual-servers`, ids.server).catch(() => null);
    await oto.deleteEntity(`${AI}/tool-functions`, ids.tool).catch(() => null);
    await oto.deleteEntity(`${EB}/event-broker-connections`, ids.connection).catch(() => null);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the quotas of the APIs of the extensions', () => {
  test('checked: a whole number, the type of the api', async () => {
    const created = await ok('POST', `/workspaces/${WS}/apis`, { name: `Checked ${RUN}`, domain: `checked-${RUN}.oto.tools` });
    const draft = (await ok('GET', `/workspaces/${WS}/apis/${created.id}`)).draft;
    draft.plans = [{ id: 'p', name: 'Odd', status: 'published', auth: { kind: 'apikey', config: {} }, toolsQuota: { perDay: 2.5 } }];
    const errors = (await ok('POST', `/workspaces/${WS}/apis/${created.id}/validate`, draft)).errors.map((e) => e.message).join(' | ');
    expect(errors).toContain('only the plans of an MCP server have quotas of tool calls');
    expect(errors).toContain('a quota is a whole number');
    await ok('DELETE', `/workspaces/${WS}/apis/${created.id}`);
  });

  test.skipIf(!has(TOOLS_QUOTA_PLUGIN))('an MCP server: the tool calls of a subscription counted — not its tools/list —, the others apart', async () => {
    apis.mcp = await deployed('mcp', 'Tools', { server: ids.server }, { toolsQuota: { perDay: 2 } });
    const plan = (await oto.getApi(apis.mcp.id)).plans[0];
    expect(plan.plugins.plugins.find((p) => p.plugin === TOOLS_QUOTA_PLUGIN).config).toEqual({ partition_by: '${apikey.metadata.apim_subscription_id}', per_minute: 0, per_day: 2, per_month: 0 });
    const headers = { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' };
    const rpc = async (key, method, params) => {
      const r = await gw(apis.mcp, '/mcp', key, { method: 'POST', body: { jsonrpc: '2.0', id: 1, method, params }, headers });
      const text = await r.text();
      return { status: r.status, body: text.trim().startsWith('{') ? JSON.parse(text) : JSON.parse(text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).pop()) };
    };
    const [first, second] = apis.mcp.keys;
    expect(await until(async () => (await rpc(first, 'tools/list', {})).status === 200)).toBe(true);
    const callTool = (key) => rpc(key, 'tools/call', { name: `echo_${RUN}`, arguments: { text: 'hi' } });
    expect((await callTool(first)).body.result.isError).toBeFalsy();
    expect((await callTool(first)).body.result.isError).toBeFalsy();
    const third = (await callTool(first)).body.result;
    expect(third.isError).toBe(true);
    expect(JSON.stringify(third.content)).toContain('the quota of tool calls is exceeded: 2 a day');
    // a list of the tools is not a tool call; another subscription counts apart
    expect((await rpc(first, 'tools/list', {})).body.result.tools.length).toBe(1);
    expect((await callTool(second)).body.result.isError).toBeFalsy();
    // a subscription with quotas of its own: three a day, on its keys, instead of the two of its plan
    const own = await ok('PUT', `/workspaces/${WS}/subscriptions/${apis.mcp.subs[2]}/overrides`, { toolsQuota: { perDay: 3 } });
    expect(own.resync).toBe(true);
    expect((await ok('GET', `/workspaces/${WS}/subscriptions/${apis.mcp.subs[2]}`)).key_metadata.mcp_tools_quota).toBe('per_minute=0,per_day=3,per_month=0');
    const thirdKey = apis.mcp.keys[2];
    expect(await keyCarries(apis.mcp.subs[2], 'mcp_tools_quota')).toBe(true);
    for (const n of [1, 2, 3]) {
      const r = (await callTool(thirdKey)).body;
      expect(r.result.isError).toBeFalsy();
    }
    expect(JSON.stringify((await callTool(thirdKey)).body.result.content)).toContain('the quota of tool calls is exceeded: 3 a day');
  });

  test.skipIf(!has(EVENTS_QUOTA_PLUGIN))('an event broker proxy: the events published over the quota not published; a stream ends at its quota', async () => {
    const channel = { name: 'orders', description: '', enabled: true, operations: ['publish', 'subscribe'], connection: ids.connection, options: { stream: `quota-orders-${RUN}` }, allowedTopics: [] };
    apis.events = await deployed('events', 'Orders', { channels: [channel] }, { eventsQuota: { published: { perDay: 2 }, consumed: { perDay: 1 } } });
    const [publisher, consumer, other] = apis.events.keys;
    expect(await until(async () => (await gw(apis.events, '/channels', publisher)).status === 200)).toBe(true);
    // a batch of three events: two published, the third over the quota
    const events = [1, 2, 3].map((n) => ({ specversion: '1.0', id: `e${n}-${RUN}`, source: '/test', type: 'order.created', datacontenttype: 'application/json', data: { n } }));
    const batch = await gw(apis.events, '/channels/orders/events', publisher, { method: 'POST', body: events, headers: { 'content-type': 'application/cloudevents-batch+json' } });
    expect(batch.status).toBe(200);
    const results = (await batch.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
    expect(results.map((r) => r.published)).toEqual([true, true, false]);
    expect(results[2].error_description).toContain('the quota of the events published is exceeded: 2 a day');
    // a consumer allowed one event a day: its stream ends after it
    const abort = new AbortController();
    const stream = await gw(apis.events, '/channels/orders/events', consumer, { signal: abort.signal });
    expect(stream.status).toBe(200);
    const read = stream.text();
    await Bun.sleep(1000);
    for (const n of [10, 11]) await gw(apis.events, '/channels/orders/events', other, { method: 'POST', body: { n } });
    const got = await Promise.race([read, Bun.sleep(15000).then(() => null)]);
    abort.abort();
    expect(got).not.toBe(null);
    expect(got.split('\n').filter(Boolean).map((l) => JSON.parse(l).data)).toEqual([{ n: 10 }]);
    // the publisher with quotas of its own: six events a day instead of two — three counted already, the refused one too
    await ok('PUT', `/workspaces/${WS}/subscriptions/${apis.events.subs[0]}/overrides`, { eventsQuota: { published: { perDay: 6 }, consumed: { perDay: 1 } } });
    expect((await ok('GET', `/workspaces/${WS}/subscriptions/${apis.events.subs[0]}`)).key_metadata.event_brokers_quota).toContain('published.per_day=6');
    expect(await keyCarries(apis.events.subs[0], 'event_brokers_quota')).toBe(true);
    const more = await gw(apis.events, '/channels/orders/events', publisher, { method: 'POST', body: events, headers: { 'content-type': 'application/cloudevents-batch+json' } });
    expect((await more.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l).published)).toEqual([true, true, true]);
  });
});
