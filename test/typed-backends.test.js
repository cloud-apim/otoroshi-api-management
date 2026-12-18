// The backends of the apis whose type is not http, through the gateway: what the platform team made on
// it — an AI provider, a tool function, a broker connection — made usable in a workspace, an api of each
// type whose backend picks it, deployed and called with the API key of a subscription:
//  - an AI inference proxy: the models, a chat completion (answered by the mock of the LLM extension);
//  - an MCP server, a virtual server of the gateway: its tools listed, one called;
//  - an event broker proxy: its channels, an event published to Redis and consumed.
// A backend that references what the workspace may not use is refused.
//
// Needs the docker stack (mise run up) with the LLM and Event Brokers extensions on the gateway
// (OTOROSHI_EXTENSIONS) and its Redis.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(120000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'typed-backends-token';

const { start } = await import('../server/main.js');
const { oto } = await import('../server/otoroshi/client.js');

const RUN = Date.now().toString(36);
const WS = `typed-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const GATEWAY = process.env.OTOROSHI_GATEWAY || 'http://localhost:8080';
const AI = '/apis/ai-gateway.extensions.cloud-apim.com/v1';
const EB = '/apis/event-brokers.extensions.cloud-apim.com/v1';
const ids = { provider: `provider_${RUN}`, tool: `tool_${RUN}`, server: `mcp_server_${RUN}`, connection: `connection_${RUN}`, mcpApp: `mcp_app_${RUN}` };
let server;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer typed-backends-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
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
const types = await ok('GET', '/gateway/api-types');
const served = (type) => types.find((t) => t.type === type)?.available === true;
const apis = {};
const AI_BUDGETS_PATH = '/apis/ai-gateway.extensions.cloud-apim.com/v1/ai-budgets';

// an api of a type, its backend set, a plan of API keys, deployed; the bearer of a subscription
async function deployed(type, name, backend, path) {
  const created = await ok('POST', `/workspaces/${WS}/apis`, { name: `${name} ${RUN}`, type, domain: `${name.toLowerCase()}-${RUN}.oto.tools`, contextPath: '/v1' });
  const draft = (await ok('GET', `/workspaces/${WS}/apis/${created.id}`)).draft;
  draft.backends[0][type] = { ...draft.backends[0][type], ...backend };
  draft.plans = [{ id: `plan_${type}_${RUN}`, name: 'Default', status: 'published', auth: { kind: 'apikey', config: {} } }];
  const saved = await ok('PUT', `/workspaces/${WS}/apis/${created.id}/draft`, draft);
  expect(saved.validation.errors).toEqual([]);
  await ok('POST', `/workspaces/${WS}/apis/${created.id}/publish`, { comment: 'typed', deploy: true });
  const sub = await ok('POST', `/workspaces/${WS}/subscriptions`, { api_id: created.id, plan_id: `plan_${type}_${RUN}`, application_id: ids.app });
  const bearer = (await ok('GET', `/workspaces/${WS}/subscriptions/${sub.id}`)).credentials[0].bearer;
  return { id: created.id, domain: `${name.toLowerCase()}-${RUN}.oto.tools`, bearer, path, draft: saved.draft, sub: sub.id, plan: `plan_${type}_${RUN}` };
}
const gw = (a, path, { method = 'GET', body, headers = {}, bearer = a.bearer } = {}) =>
  fetch(`${GATEWAY}/v1${path}`, {
    method,
    headers: { host: a.domain, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });

beforeAll(async () => {
  if (served('ai') || served('mcp')) {
    const provider = await oto.getEntity(`${AI}/providers`, '_template');
    await oto.upsertEntity(`${AI}/providers`, { ...provider, id: ids.provider, name: `Team provider ${RUN}`, connection: { ...provider.connection, token: 'not-a-real-key' }, options: { ...provider.options, model: 'gpt-4o-mini' } });
    const tool = await oto.getEntity(`${AI}/tool-functions`, '_template');
    await oto.upsertEntity(`${AI}/tool-functions`, {
      ...tool,
      id: ids.tool,
      name: `greet_${RUN}`,
      description: 'greets a person',
      parameters: { name: { type: 'string', description: 'who to greet' } },
      required: ['name'],
      backend: { kind: 'QuickJs', options: { jsPath: "'inline module';\nexports.tool_call = function(args_str) { const args = JSON.parse(args_str); return 'hello ' + args.name; };" } },
    });
    // an app its tool shows its result in (MCP Apps): what it is given, and a tool it calls itself through the host
    const app = await oto.getEntity(`${AI}/mcp-apps`, '_template');
    await oto.upsertEntity(`${AI}/mcp-apps`, {
      ...app,
      id: ids.mcpApp,
      name: `Greeting ${RUN}`,
      uri: `ui://team-tools/greeting-${RUN}`,
      entry: 'index.html',
      files: {
        'index.html': `<!doctype html><html><head><title>Greeting</title></head><body><p id="shown">waiting</p><p id="called">calling</p><script src="mcp-app-bridge.js"></script><script>
mcpApp.onToolResult(function (r) { document.getElementById('shown').textContent = 'shown: ' + mcpApp.text(r); });
mcpApp.ready.then(function () { return mcpApp.callTool('greet_${RUN}', { name: 'Grace' }); }).then(function (r) { document.getElementById('called').textContent = 'called: ' + mcpApp.text(r); }, function (e) { document.getElementById('called').textContent = 'failed: ' + e.message; });
</script></body></html>`,
      },
    });
    // the MCP server the platform team made of it: the API exposes it as it is
    const server = await oto.getEntity(`${AI}/mcp-virtual-servers`, '_template');
    await oto.upsertEntity(`${AI}/mcp-virtual-servers`, { ...server, id: ids.server, name: `Team tools ${RUN}`, config: { ...(server.config || {}), refs: [ids.tool], emit_audit_events: true, app_bindings: [{ app_ref: ids.mcpApp, tools: [`greet_${RUN}`] }] } });
  }
  if (served('events')) {
    const connection = await oto.getEntity(`${EB}/event-broker-connections`, '_template?broker=redis');
    await oto.upsertEntity(`${EB}/event-broker-connections`, { ...connection, id: ids.connection, name: `Team redis ${RUN}`, settings: { ...connection.settings, uri: 'redis://redis:6379', mode: 'streams' } });
  }
  await ok('POST', '/workspaces', { name: `Typed ${RUN}`, slug: WS });
  const team = await ok('POST', `/workspaces/${WS}/teams`, { name: `Consumers ${RUN}` });
  ids.app = (await ok('POST', `/workspaces/${WS}/applications`, { name: `Consumer ${RUN}`, team_id: team.id })).id;
});

afterAll(async () => {
  try {
    const left = (await call('GET', `/workspaces/${WS}/apis`)).body;
    for (const a of Array.isArray(left) ? left : []) await call('DELETE', `/workspaces/${WS}/apis/${a.id}`);
    await call('DELETE', `/workspaces/${WS}`);
    await oto.deleteEntity(`${AI}/providers`, ids.provider).catch(() => null);
    await oto.deleteEntity(`${AI}/mcp-virtual-servers`, ids.server).catch(() => null);
    await oto.deleteEntity(`${AI}/tool-functions`, ids.tool).catch(() => null);
    await oto.deleteEntity(`${AI}/mcp-apps`, ids.mcpApp).catch(() => null);
    await oto.deleteEntity(`${EB}/event-broker-connections`, ids.connection).catch(() => null);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the backends of the apis of the extensions', () => {
  test.skipIf(!served('ai'))('a backend references what the workspace may use only; made usable, it is offered', async () => {
    const created = await ok('POST', `/workspaces/${WS}/apis`, { name: `Refused ${RUN}`, type: 'ai', domain: `refused-${RUN}.oto.tools` });
    const draft = (await ok('GET', `/workspaces/${WS}/apis/${created.id}`)).draft;
    // a new api of the type: one backend of its kind, one resource that calls it
    expect(draft.backends.map((b) => b.kind)).toEqual(['ai']);
    expect(draft.resources.map((r) => [r.path, r.backendId])).toEqual([['/', draft.backends[0].id]]);
    draft.backends[0].ai.providers = [ids.provider];
    const refused = await ok('POST', `/workspaces/${WS}/apis/${created.id}/validate`, draft);
    expect(refused.errors.map((e) => e.message).join(' ')).toContain('which this workspace may not use');
    await ok('PUT', `/workspaces/${WS}/gateway-entities`, {
      items: [
        { type: 'ai-gateway.extensions.cloud-apim.com/providers', id: ids.provider },
        { type: 'ai-gateway.extensions.cloud-apim.com/mcp-virtual-servers', id: ids.server },
        ...(served('events') ? [{ type: 'event-brokers.extensions.cloud-apim.com/event-broker-connections', id: ids.connection }] : []),
      ],
    });
    const offered = await ok('GET', `/workspaces/${WS}/backend-references/ai`);
    expect(offered.find((r) => r.field === 'providers').options.map((o) => o.id)).toEqual([ids.provider]);
    expect((await ok('POST', `/workspaces/${WS}/apis/${created.id}/validate`, draft)).errors).toEqual([]);
    // a backend that serves nothing is refused
    draft.backends[0].ai.providers = [];
    expect((await ok('POST', `/workspaces/${WS}/apis/${created.id}/validate`, draft)).errors.map((e) => e.message).join(' ')).toContain('serves no model');
    await ok('DELETE', `/workspaces/${WS}/apis/${created.id}`);
  });

  test.skipIf(!served('ai'))('an AI inference proxy: its models and a chat completion, with the API key of a subscription', async () => {
    apis.ai = await deployed('ai', 'Inference', { providers: [ids.provider] });
    // a completion the mock of the extension answers: no call to the provider
    const completion = { model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }], mock_response: 'hello from the mock' };
    const answered = await until(async () => {
      const r = await gw(apis.ai, '/chat/completions', { method: 'POST', body: completion });
      return r.status === 200 ? r.json() : null;
    });
    expect(answered?.choices?.[0]?.message?.content).toBe('hello from the mock');
    // the plans of the api apply: no key, no call
    expect((await gw(apis.ai, '/chat/completions', { method: 'POST', body: completion, bearer: null })).status).toBeGreaterThanOrEqual(400);
  });

  test.skipIf(!served('mcp'))('an MCP server: its tools listed and one called, with the API key of a subscription', async () => {
    apis.mcp = await deployed('mcp', 'Tools', { server: ids.server });
    // a session of the streamable HTTP transport: initialized, then its id on every request
    let session = null;
    const rpc = (method, params, id) =>
      gw(apis.mcp, '/mcp', {
        method: 'POST',
        body: { jsonrpc: '2.0', ...(id ? { id } : {}), method, ...(params ? { params } : {}) },
        headers: { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', ...(session ? { 'mcp-session-id': session } : {}) },
      });
    const read = async (r) => {
      const text = await r.text();
      const data = text.trim().startsWith('{') ? text : text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).pop();
      return JSON.parse(data);
    };
    const initialized = await until(async () => {
      const r = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }, 1);
      if (r.status !== 200) return null;
      session = r.headers.get('mcp-session-id');
      return read(r);
    });
    expect(initialized?.result?.protocolVersion).toBeTruthy();
    await rpc('notifications/initialized');
    const listed = await read(await rpc('tools/list', {}, 2));
    expect(listed.result.tools.map((t) => t.name)).toContain(`greet_${RUN}`);
    const called = await read(await rpc('tools/call', { name: `greet_${RUN}`, arguments: { name: 'Ada' } }, 3));
    expect(JSON.stringify(called.result.content)).toContain('hello Ada');
    expect((await gw(apis.mcp, '/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 3, method: 'tools/list' }, bearer: null })).status).toBeGreaterThanOrEqual(400);
  });

  test.skipIf(!served('events'))('an event broker proxy: its channels, an event published to Redis and consumed', async () => {
    apis.events = await deployed('events', 'Orders', { channels: [{ name: 'orders', description: 'the orders of the shop', enabled: true, operations: ['publish', 'subscribe'], connection: ids.connection, options: { stream: `orders-${RUN}` }, allowedTopics: [] }] });
    const channels = await until(async () => {
      const r = await gw(apis.events, '/channels');
      return r.status === 200 ? r.json() : null;
    });
    expect(channels.channels.map((c) => [c.name, c.operations])).toEqual([['orders', ['publish', 'subscribe']]]);
    // a consumer reading the channel as it comes (ndjson), then the event published: the first line it reads
    const abort = new AbortController();
    const consumer = await fetch(`${GATEWAY}/v1/channels/orders/events`, { headers: { host: apis.events.domain, authorization: `Bearer ${apis.events.bearer}` }, signal: abort.signal });
    expect(consumer.status).toBe(200);
    const first = (async () => {
      const reader = consumer.body.getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return null;
        buffer += new TextDecoder().decode(value);
        const line = buffer.split('\n').find((l) => l.trim());
        if (line && buffer.includes('\n')) return JSON.parse(line);
      }
    })();
    await Bun.sleep(1000);
    const published = await gw(apis.events, '/channels/orders/events', { method: 'POST', body: { order: 42 } });
    expect(published.status).toBe(200);
    expect((await published.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l).published)).toEqual([true]);
    const event = await Promise.race([first, Bun.sleep(15000).then(() => null)]);
    abort.abort();
    expect(event?.data).toEqual({ order: 42 });
    expect((await gw(apis.events, '/channels', { bearer: null })).status).toBeGreaterThanOrEqual(400);
  });

  test.skipIf(!served('ai'))('in sync with the gateway: the plugin of the backend at the end of the flow of its route', async () => {
    const { checkApi } = await import('../server/otoroshi/drift.js');
    const api = await ok('GET', `/workspaces/${WS}/apis/${apis.ai.id}`);
    const report = await checkApi({ id: api.id, workspace_id: api.workspace_id, lifecycle: 'published' });
    expect(report.status).toBe('in_sync');
    const entity = await oto.getApi(apis.ai.id);
    const route = entity.routes[0];
    const flow = entity.flows.find((f) => f.id === route.flow_ref);
    expect(flow.plugins.map((p) => p.plugin.split('.').pop())).toContain('OpenAiCompatApi');
    expect(flow.plugins.find((p) => p.plugin.endsWith('OpenAiCompatApi')).config.language_model_refs).toEqual([ids.provider]);
    // the plugin of an AI inference API serves no tools: they are an MCP server, an api of its own
    expect(flow.plugins.find((p) => p.plugin.endsWith('OpenAiCompatApi')).config.mcp_server_ref ?? null).toBeNull();
  });

  test.skipIf(!served('ai'))('a snapshot of an older model: what it has the model no longer has, or lacks, is no change to publish', async () => {
    const { db } = await import('../server/db/index.js');
    const [snap] = await db`select id, content from api_snapshots where api_id = ${apis.ai.id} order by number desc limit 1`;
    const { sharedResources, ...older } = snap.content;
    older.draft.backends[0].ai.mcpServer = null;
    await db`update api_snapshots set content = ${older} where id = ${snap.id}`;
    try {
      expect((await ok('GET', `/workspaces/${WS}/apis/${apis.ai.id}`)).pending_changes.hasChanges).toBe(false);
      expect((await call('POST', `/workspaces/${WS}/apis/${apis.ai.id}/publish`, { comment: 'nothing' })).status).toBe(409);
    } finally {
      await db`update api_snapshots set content = ${snap.content} where id = ${snap.id}`;
    }
  });
});

describe('the access of the keys: what a plan lets them use, what a subscription has of its own', () => {
  // the access of a subscription, replaced as a whole: its keys synchronised again by the queue
  const own = (type, access) => ok('PUT', `/workspaces/${WS}/subscriptions/${apis[type].sub}/overrides`, { access });
  const status = async (r) => ({ status: r.status, text: await r.text() });

  test.skipIf(!served('ai'))('an AI inference API: the models its keys may call, a subscription with its own', async () => {
    const chat = (model) => gw(apis.ai, '/chat/completions', { method: 'POST', body: { model, messages: [{ role: 'user', content: 'hi' }], mock_response: 'fine' } }).then(status);
    expect((await own('ai', { models: { mode: 'selected', selected: ['another-model'] } })).resync).toBe(true);
    const refused = await until(async () => {
      const r = await chat('gpt-4o-mini');
      return r.status >= 400 ? r : null;
    });
    expect(refused.text).toContain("can't use this model");
    // its keys carry the rule, matched exactly
    expect((await ok('GET', `/workspaces/${WS}/subscriptions/${apis.ai.sub}`)).key_metadata.ai_models_include).toBe('another-model');
    // its own rules: allowed by an expression, one blocked
    await own('ai', { models: { mode: 'rules', include: ['gpt-4o.*'], exclude: ['.*-preview'] } });
    expect(await until(async () => ((await chat('gpt-4o-mini')).status === 200 ? true : null))).toBe(true);
    expect((await chat('gpt-4o-preview')).status).toBeGreaterThanOrEqual(400);
    // all of its plan again: every model, nothing left on its keys
    await own('ai', {});
    expect(await until(async () => ((await chat('gpt-4o-preview')).status === 200 ? true : null))).toBe(true);
  });

  test.skipIf(!served('mcp'))('an MCP server: the tools its keys see and call', async () => {
    let session = null;
    const rpc = (method, params, id) =>
      gw(apis.mcp, '/mcp', {
        method: 'POST',
        body: { jsonrpc: '2.0', ...(id ? { id } : {}), method, ...(params ? { params } : {}) },
        headers: { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', ...(session ? { 'mcp-session-id': session } : {}) },
      });
    const read = async (r) => {
      const text = await r.text();
      const data = text.trim().startsWith('{') ? text : text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).pop();
      return JSON.parse(data);
    };
    const tools = async () => {
      session = null;
      const r = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }, 1);
      session = r.headers.get('mcp-session-id');
      await rpc('notifications/initialized');
      return (await read(await rpc('tools/list', {}, 2))).result.tools.map((t) => t.name);
    };
    await own('mcp', { tools: { mode: 'selected', selected: ['another_tool'] }, scopes: ['bookings'] });
    expect(await until(async () => (!(await tools()).includes(`greet_${RUN}`) ? true : null))).toBe(true);
    const called = await read(await rpc('tools/call', { name: `greet_${RUN}`, arguments: { name: 'Ada' } }, 3));
    expect(called.error?.code).toBe(-32602);
    expect((await ok('GET', `/workspaces/${WS}/subscriptions/${apis.mcp.sub}`)).key_metadata).toMatchObject({ mcp_tools_include: 'another_tool', mcp_scopes: 'bookings' });
    await own('mcp', {});
    expect(await until(async () => ((await tools()).includes(`greet_${RUN}`) ? true : null))).toBe(true);
  });

  test.skipIf(!served('events'))('an event broker proxy: the channels and operations of a plan, a subscription with its own', async () => {
    const publish = () => gw(apis.events, '/channels/orders/events', { method: 'POST', body: { order: 1 } }).then(status);
    // the plan: subscribe only, deployed — its subscriptions synchronised again
    const api = await ok('GET', `/workspaces/${WS}/apis/${apis.events.id}`);
    const draft = { ...api.draft, plans: api.draft.plans.map((p) => (p.id === apis.events.plan ? { ...p, access: { channels: { mode: 'selected', selected: ['orders:subscribe'] } } } : p)) };
    expect((await ok('PUT', `/workspaces/${WS}/apis/${apis.events.id}/draft`, draft)).validation.errors).toEqual([]);
    expect((await ok('GET', `/workspaces/${WS}/apis/${apis.events.id}/keys-impact`)).plans).toEqual([apis.events.plan]);
    await ok('POST', `/workspaces/${WS}/apis/${apis.events.id}/publish`, { comment: 'subscribe only', deploy: true });
    const refused = await until(async () => {
      const r = await publish();
      return r.status === 403 ? r : null;
    });
    expect(refused.text).toContain('cannot publish');
    expect((await gw(apis.events, '/channels').then((r) => r.json())).channels.map((c) => [c.name, c.operations])).toEqual([['orders', ['subscribe']]]);
    // a subscription with every channel of its own
    await own('events', { channels: { mode: 'all' } });
    expect(await until(async () => ((await publish()).status === 200 ? true : null))).toBe(true);
    // the drift sees what the keys carry
    const { checkSubscription } = await import('../server/otoroshi/drift.js');
    expect((await checkSubscription(await ok('GET', `/workspaces/${WS}/subscriptions/${apis.events.sub}`))).status).toBe('in_sync');
    // all of its plan again; the plan gives every channel back, deployed
    await own('events', {});
    const back = await ok('GET', `/workspaces/${WS}/apis/${apis.events.id}`);
    await ok('PUT', `/workspaces/${WS}/apis/${apis.events.id}/draft`, { ...back.draft, plans: back.draft.plans.map((p) => (p.id === apis.events.plan ? { ...p, access: {} } : p)) });
    await ok('POST', `/workspaces/${WS}/apis/${apis.events.id}/publish`, { comment: 'every channel', deploy: true });
    expect(await until(async () => ((await publish()).status === 200 ? true : null))).toBe(true);
  });
});

describe('the limits of a subscription of its own', () => {
  const own = (type, overrides) => ok('PUT', `/workspaces/${WS}/subscriptions/${apis[type].sub}/overrides`, overrides);

  test.skipIf(!served('events'))('its rate limit and quotas, on the subscription: the gateway applies them to its keys', async () => {
    await own('events', { rateLimit: { calls: 2, windowMs: 60000 }, quota: { daily: 1000 } });
    const clientId = (await ok('GET', `/workspaces/${WS}/subscriptions/${apis.events.sub}`)).credentials[0].client_id;
    expect(await until(async () => ((await oto.getApikey(clientId))?.throttlingStrategy?.quota?.window === 2 ? true : null))).toBe(true);
    await Bun.sleep(12000);
    const calls = [];
    for (let i = 0; i < 3; i++) calls.push((await gw(apis.events, '/channels')).status);
    expect(calls).toEqual([200, 200, 429]);
    const sub = await ok('GET', `/workspaces/${WS}/subscriptions/${apis.events.sub}`);
    expect(sub.limits.own).toEqual({ rateLimit: { enabled: true, calls: 2, windowMs: 60000 }, quota: { daily: 1000, monthly: null } });
    expect(sub.projection.warning ?? null).toBe(null);
    const { checkSubscription } = await import('../server/otoroshi/drift.js');
    expect((await checkSubscription(sub)).status).toBe('in_sync');
    // its plan's again
    await own('events', {});
    expect(await until(async () => ((await oto.getApikey(clientId))?.throttlingStrategy?.quota?.window !== 2 ? true : null))).toBe(true);
  });

  test.skipIf(!served('ai'))('its AI budget: a budget of its own, named by its keys, gone with it', async () => {
    const id = `apim_budget_${apis.ai.sub}`;
    await own('ai', { aiBudget: { usd: 1, period: 'day', action: 'block' } });
    const budget = await until(() => oto.getEntity(AI_BUDGETS_PATH, id).catch(() => null));
    expect(budget).toMatchObject({ limits: { total_usd: 1 }, duration: { value: 1, unit: 'day' }, metadata: { apim_subscription_id: apis.ai.sub } });
    expect((await ok('GET', `/workspaces/${WS}/subscriptions/${apis.ai.sub}`)).key_metadata.ai_budget_ref).toBe(id);
    await own('ai', {});
    expect(await until(async () => ((await oto.getEntity(AI_BUDGETS_PATH, id).catch(() => null)) ? null : true))).toBe(true);
  });
});

describe('on the portal: a reference for each type, tried with a subscription', () => {
  const READER = { email: `typed-reader-${RUN}@example.com`, password: `typed-reader-${RUN}`, name: 'Typed reader' };
  let portal;
  const subs = {};
  // a person signed in to the portal: its cookie on each call
  async function session(who) {
    const res = await fetch(`${ROOT}/${WS}/front/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: who.email, password: who.password }) });
    expect(res.status).toBe(200);
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    return async (method, path, body) => {
      const r = await fetch(`${ROOT}/${WS}/front/api${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
  }
  // through the gateway, with the subscription of the reader
  const tryIt = (type, request) => portal('POST', `/apis/${apis[type].id}/test`, { ...request, subscription_id: subs[type] });

  beforeAll(async () => {
    const user = await ok('POST', '/users', READER);
    await ok('POST', `/workspaces/${WS}/members`, { user_id: user.id, role: 'consumer' });
    portal = await session(READER);
    const app = (await portal('POST', '/applications', { name: `Reader app ${RUN}` })).body;
    for (const type of ['ai', 'mcp', 'events']) {
      if (!apis[type]) continue;
      const r = await portal('POST', '/subscriptions', { api_id: apis[type].id, plan_id: `plan_${type}_${RUN}`, application_id: app.id });
      expect(r.status).toBe(200);
      subs[type] = r.body.id;
    }
  });

  test.skipIf(!served('ai'))('an AI inference proxy: its OpenAI-compatible API, as an OpenAPI, its base url, a completion tried', async () => {
    const view = (await portal('GET', `/apis/${apis.ai.id}`)).body;
    expect(view).toMatchObject({ type: 'ai', has_openapi: true });
    expect(view.endpoints.map((e) => [e.kind, e.url])).toEqual([['ai', `${view.base_url}`]]);
    const spec = (await portal('GET', `/apis/${apis.ai.id}/openapi`)).body;
    expect(Object.keys(spec.paths)).toHaveLength(20);
    expect(spec.paths['/chat/completions'].post.description).not.toContain('answers 404');
    expect(spec.servers[0].url).toBe(view.endpoints[0].url);
    expect(Object.keys(spec.components.securitySchemes)).toContain('gateway-api-key');
    // the key of the subscription on the gateway, once it is projected
    const r = await until(async () => {
      const x = (await tryIt('ai', { method: 'POST', path: '/chat/completions', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], mock_response: 'tried from the portal' }) })).body;
      return x.status === 200 ? x : null;
    });
    expect(JSON.parse(r.body).choices[0].message.content).toBe('tried from the portal');
  });

  test.skipIf(!served('mcp'))('an MCP server: its endpoint, a session opened and its tools listed', async () => {
    const view = (await portal('GET', `/apis/${apis.mcp.id}`)).body;
    expect(view).toMatchObject({ type: 'mcp', has_openapi: false });
    expect(view.endpoints.map((e) => e.url)).toEqual([`${view.base_url}/mcp`]);
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' };
    const init = await until(async () => {
      const x = (await tryIt('mcp', { method: 'POST', path: '/mcp', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'portal', version: '1' } } }) })).body;
      return x.status === 200 ? x : null;
    });
    expect(init.body).toContain('protocolVersion');
    // the session the server opened, if it keeps one
    const sid = init.headers['mcp-session-id'];
    const inSession = { ...headers, ...(sid ? { 'mcp-session-id': sid } : {}) };
    await tryIt('mcp', { method: 'POST', path: '/mcp', headers: inSession, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    const listed = (await tryIt('mcp', { method: 'POST', path: '/mcp', headers: inSession, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) })).body;
    expect(listed.body).toContain(`greet_${RUN}`);
  });

  test.skipIf(!served('events'))('an event broker proxy: its channels as an AsyncAPI, an event published while listening', async () => {
    const view = (await portal('GET', `/apis/${apis.events.id}`)).body;
    expect(view).toMatchObject({ type: 'events', has_asyncapi: true });
    expect(view.endpoints[0].channels.map((c) => c.name)).toEqual(['orders']);
    const spec = (await portal('GET', `/apis/${apis.events.id}/asyncapi`)).body;
    expect(spec.asyncapi).toBe('3.0.0');
    expect(spec.channels.orders.address).toBe('/v1/channels/orders/events');
    // as the plugin of the route serves it: published, consumed as ndjson or Server-Sent Events, over a websocket
    expect(spec.channels.orders_ws.address).toBe('/v1/channels/orders/ws');
    expect(Object.keys(spec.servers).sort()).toEqual(['http', 'websocket']);
    expect(Object.entries(spec.operations).map(([k, o]) => [k, o.action])).toEqual([
      ['orders.publish', 'receive'],
      ['orders.consume', 'send'],
      ['orders.consume.sse', 'send'],
      ['orders.websocket.publish', 'receive'],
      ['orders.websocket.subscribe', 'send'],
    ]);
    await until(async () => (await tryIt('events', { method: 'GET', path: '/channels' })).body.status === 200);
    // listened to for a few seconds — the stream does not end —, an event published meanwhile
    const listened = tryIt('events', { method: 'GET', path: '/channels/orders/events', max_ms: 5000 });
    await Bun.sleep(1500);
    const published = (await tryIt('events', { method: 'POST', path: '/channels/orders/events', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order: 7 }) })).body;
    expect(published.status).toBe(200);
    const heard = (await listened).body;
    expect(heard.status).toBe(200);
    expect(heard.body.split('\n').filter(Boolean).map((l) => JSON.parse(l).data)).toEqual([{ order: 7 }]);
  });

  // what the extensions report, sent to the ingester as the data exporter sends it: the completions of
  // the AI api (LLMUsageAudit), the tool calls of the MCP server (McpAudit — a tools/list is not one),
  // the events of the channels (EventBrokerTrafficReport, aggregated by key). Their names are this
  // run's, the gateway reporting the calls of the tests above as well
  test.skipIf(!served('ai') || !served('mcp') || !served('events'))('their own figures: tokens and cost, tool calls, events published and consumed — in the console, in the report, on the portal', async () => {
    const { invalidateAttributionCache } = await import('../server/domain/ingest.js');
    invalidateAttributionCache();
    const clientId = async (type) => (await ok('GET', `/workspaces/${WS}/subscriptions/${subs[type]}`)).credentials[0].client_id;
    const [ai, mcp, events] = [await clientId('ai'), await clientId('mcp'), await clientId('events')];
    const model = `model-${RUN}`;
    const tool = (name) => `${name}_${RUN}`;
    const audit = (id, key, apiId, extra) => ({ '@type': 'AuditEvent', '@id': id, '@timestamp': Date.now(), apikey: { clientId: key }, route: { id: `route_${RUN}`, metadata: { 'Otoroshi-Api-Ref': apiId } }, ...extra });
    const mcpCall = (id, method, name, extra = {}) =>
      audit(id, mcp, apis.mcp.id, { audit: 'McpAudit', status: 'success', duration: 10, mcp_method: method, mcp_request_payload: { method, params: name ? { name, arguments: { secret: 'x' } } : {} }, ...extra });
    // an impact of the extension: a range, its middle kept
    const range = (avg, unit) => ({ value: { min: avg / 2, max: avg * 1.5, avg }, unit });
    const traffic = (id, channel, counts) => ({
      '@type': 'EventBrokerTrafficReport',
      '@id': id,
      '@timestamp': Date.now(),
      window: { from: Date.now() - 30000, to: Date.now(), duration_ms: 30000 },
      route: { id: `route_${RUN}`, name: 'events', groups: [`virtual_group_for_${apis.events.id}`] },
      channel,
      access: 'http',
      apikey: { clientId: events, clientName: 'k' },
      published: 0,
      publish_failed: 0,
      consumed: 0,
      bytes_in: 0,
      bytes_out: 0,
      ...counts,
    });
    // the broker of the channel, its topic, the type and content type of its events, the node
    const broker = { connection: { id: `conn_${RUN}`, name: `Shop broker ${RUN}`, broker: 'redis' }, topic: `orders-topic-${RUN}`, type: 'order.created', content_type: 'application/json', node: { name: `node-${RUN}` } };
    const body = [
      audit(`llm-${RUN}`, ai, apis.ai.id, {
        audit: 'LLMUsageAudit',
        provider_kind: 'openai',
        model,
        call_duration: 120,
        usage: { prompt_tokens: 40, generation_tokens: 10, cached_tokens: 30, reasoning_tokens: 4 },
        finish_reason: 'stop',
        consumed_using: 'chat/completion/blocking',
        costs: { input_cost: 0.0002, output_cost: 0.0003, total_cost: 0.0005, currency: 'dollar' },
        impacts: { energy: range(0.002, 'kWh'), gwp: range(0.001, 'kgCO2eq'), wcf: range(0.01, 'L'), embodied: { gwp: range(0.0002, 'kgCO2eq') } },
      }),
      // a model the extension knows no price of
      audit(`llm-2-${RUN}`, ai, apis.ai.id, { audit: 'LLMUsageAudit', provider_kind: 'openai', model: `${model}-unpriced`, call_duration: 80, usage: { prompt_tokens: 10, generation_tokens: 10 }, finish_reason: 'content_filter', consumed_using: 'chat/completion/stream' }),
      // a call its provider failed
      audit(`llm-3-${RUN}`, ai, apis.ai.id, { audit: 'LLMUsageAudit', provider_kind: 'openai', model: `${model}-down`, call_duration: 40, consumed_using: 'embeddings', error: { message: `provider down ${RUN}` } }),
      mcpCall(`mcp-1-${RUN}`, 'tools/call', tool('forecast'), { client_name: 'Claude' }),
      // a tool that answered an error
      mcpCall(`mcp-2-${RUN}`, 'tools/call', tool('forecast'), { duration: 30, client_name: 'Claude', mcp_response: { isError: true, content: [{ type: 'text', text: `no forecast ${RUN}` }] } }),
      mcpCall(`mcp-3-${RUN}`, 'tools/call', tool('search'), { client_name: 'ChatGPT' }),
      mcpCall(`mcp-4-${RUN}`, 'tools/list', null, { client_name: 'Cursor' }),
      // a tool the server does not have: refused by the protocol
      mcpCall(`mcp-5-${RUN}`, 'tools/call', tool('nope'), { client_name: 'Cursor', status: 'error', mcp_response: { error: { code: -32602, message: `unknown tool nope_${RUN}` } } }),
      traffic(`tr-1-${RUN}`, `orders-${RUN}`, { ...broker, published: 3, consumed: 2, acked: 2, bytes_in: 60, bytes_out: 40, publish: { batches: 2, ms_sum: 30, ms_max: 20 }, subscriptions: { opened: 1, open: 2 } }),
      traffic(`tr-2-${RUN}`, `orders-${RUN}`, { ...broker, published: 1, publish_failed: 1, bytes_in: 20, publish: { batches: 1, ms_sum: 50, ms_max: 50 } }),
      // its broker lost, then found again
      { '@type': 'EventBrokerConnectionEvent', '@id': `cs-1-${RUN}`, '@timestamp': Date.now() - 2000, connection: broker.connection, node: broker.node, previous_state: 'connected', state: 'unavailable', status: { error: 'connection refused' } },
      { '@type': 'EventBrokerConnectionEvent', '@id': `cs-2-${RUN}`, '@timestamp': Date.now() - 1000, connection: broker.connection, node: broker.node, previous_state: 'unavailable', state: 'connected', status: {} },
      traffic(`tr-3-${RUN}`, `refunds-${RUN}`, { consumed: 5, bytes_out: 100 }),
    ];
    const res = await fetch(`${ROOT}/ingest`, { method: 'POST', headers: { authorization: `Bearer ${config.ingest.token}` }, body: body.map((e) => JSON.stringify(e)).join('\n') });
    expect((await res.json()).traffic).toBe(3);

    // in the console, of each api
    const typed = (type) => ok('GET', `/workspaces/${WS}/analytics/typed?api=${apis[type].id}`);
    const a = await typed('ai');
    expect(a.type).toBe('ai');
    // what it cost, what it weighed: the middle of the ranges of the extension
    const priced = a.byModel.find((m) => m.key === `openai / ${model}`);
    expect(priced).toMatchObject({ calls: 1, input_tokens: 40, output_tokens: 10, tokens: 50, cost_usd: 0.0005, priced: 1, cost_per_call_usd: 0.0005, cost_per_1k_tokens_usd: 0.01, avg_ms: 120 });
    expect([priced.energy_kwh, priced.gwp_kgco2eq, priced.gwp_embodied_kgco2eq, priced.water_l, priced.gwp_per_1k_tokens_g]).toEqual([0.002, 0.001, 0.0002, 0.01, 20]);
    expect(a.byModel.find((m) => m.key === `openai / ${model}-unpriced`)).toMatchObject({ calls: 1, priced: 0, cost_usd: 0, cost_per_call_usd: null });
    expect(a.totals.unpriced).toBeGreaterThanOrEqual(1);
    expect(a.totals.projected_month_usd).toBeGreaterThanOrEqual(0.0005 * 30);
    const series = a.series.reduce((s, p) => ({ cost: s.cost + p.cost_usd, embodied: s.embodied + p.gwp_embodied_g }), { cost: 0, embodied: 0 });
    expect(series.cost).toBeGreaterThanOrEqual(0.0005);
    expect(series.embodied).toBeGreaterThanOrEqual(0.2);
    expect(a.bySubscription.find((s) => s.key === subs.ai).label).toBe(`Reader app ${RUN}`);
    // its tokens read from the cache, its reasoning, what was called, why its answers ended, its errors, its time
    expect(priced).toMatchObject({ cached_tokens: 30, reasoning_tokens: 4, cache_rate: 0.75 });
    expect(a.byEndpoint.map((x) => x.key)).toEqual(expect.arrayContaining(['chat/completion/blocking', 'chat/completion/stream', 'embeddings']));
    expect(a.totals.filtered).toBeGreaterThanOrEqual(1);
    expect(a.finishReasons.map((x) => x.key)).toEqual(expect.arrayContaining(['stop', 'content_filter']));
    expect(a.errors.map((x) => x.key)).toContain(`provider down ${RUN}`);
    expect(a.totals.p95).toBeGreaterThan(0);
    // against the period before: its models new, the series of the most used ones, by tokens and by spend
    expect(a.previous).toBeTruthy();
    expect(a.trending.models.tokens.find((x) => x.key === `openai / ${model}`)).toMatchObject({ new: true });
    expect(a.modelSeries.tokens.keys.map((k) => k.label)).toContain(`openai / ${model}`);
    expect(a.modelSeries.spend).toBeTruthy();
    expect(Array.isArray(a.budgets)).toBe(true);
    const m = await typed('mcp');
    expect(m.byTool.filter((t) => [tool('forecast'), tool('search')].includes(t.key)).map((t) => [t.key, t.tool_calls, t.failed, t.avg_ms])).toEqual([
      [tool('forecast'), 2, 1, 20],
      [tool('search'), 1, 0, 10],
    ]);
    // the errors of a tool call: the tool's, the protocol's
    expect(m.byTool.find((t) => t.key === tool('forecast'))).toMatchObject({ tool_errors: 1, protocol_errors: 0 });
    expect(m.byTool.find((t) => t.key === tool('nope'))).toMatchObject({ tool_calls: 1, protocol_errors: 1, tool_errors: 0 });
    expect(m.errors.map((x) => x.key)).toEqual(expect.arrayContaining([`no forecast ${RUN}`, `unknown tool nope_${RUN}`]));
    // its clients, the methods of the protocol
    expect(m.byClient.find((c) => c.key === 'Claude')).toMatchObject({ messages: 2, tool_calls: 2, failed: 1 });
    expect(m.byClient.map((c) => c.key)).toEqual(expect.arrayContaining(['ChatGPT', 'Cursor']));
    expect(m.byMethod.find((x) => x.key === 'tools/call').messages).toBeGreaterThanOrEqual(4);
    expect(m.byMethod.find((x) => x.key === 'tools/list').messages).toBeGreaterThanOrEqual(1);
    expect(m.totals.clients).toBeGreaterThanOrEqual(3);
    expect(m.toolSeries.keys.map((k) => k.label)).toContain(tool('forecast'));
    const e = await typed('events');
    expect(e.byChannel.filter((c) => c.key.endsWith(RUN)).map((c) => [c.key, c.published, c.publish_failed, c.consumed])).toEqual([
      [`orders-${RUN}`, 4, 1, 2],
      [`refunds-${RUN}`, 0, 0, 5],
    ]);
    // the failure rate of the publications, the time the broker took for a batch
    expect(e.byChannel.find((c) => c.key === `orders-${RUN}`)).toMatchObject({ acked: 2, failure_rate: 0.2, publish_avg_ms: 27, publish_ms_max: 50 });
    expect(e.byAccess.find((x) => x.key === 'http').published).toBeGreaterThanOrEqual(4);
    expect(e.bySubscription.find((s) => s.key === subs.events)).toMatchObject({ label: `Reader app ${RUN}` });
    expect(e.series.length).toBeGreaterThan(20);
    // its broker, named as it said, its topic, the type and content type of its events, the node; its outage
    expect(e.byBroker.find((x) => x.key === `conn_${RUN}`)).toMatchObject({ label: `Shop broker ${RUN}`, published: 4, publish_failed: 1 });
    expect(e.byBrokerKind.find((x) => x.key === 'redis').published).toBeGreaterThanOrEqual(4);
    expect(e.byTopic.find((x) => x.key === `orders-topic-${RUN}`).published).toBe(4);
    expect(e.byEventType.find((x) => x.key === 'order.created').published).toBeGreaterThanOrEqual(4);
    expect(e.byContentType.find((x) => x.key === 'application/json').published).toBeGreaterThanOrEqual(4);
    expect(e.byNode.find((x) => x.key === `node-${RUN}`).published).toBe(4);
    expect(e.totals.subscriptions_open_max).toBeGreaterThanOrEqual(2);
    expect(e.totals.outages).toBeGreaterThanOrEqual(1);
    expect(e.brokerStates.filter((c) => c.connection === `conn_${RUN}`).map((c) => [c.state, c.previous, c.label])).toEqual([
      ['connected', 'unavailable', `Shop broker ${RUN}`],
      ['unavailable', 'connected', `Shop broker ${RUN}`],
    ]);
    expect(e.brokerStates.find((c) => c.state === 'unavailable' && c.connection === `conn_${RUN}`).error).toBe('connection refused');
    // of one api: no split by api
    expect(a.byApi).toBeUndefined();

    // in observability, the apis of a type together: each one named, its subscriptions named with their
    // api; an application, a plan narrow them
    const workspace = (q) => ok('GET', `/workspaces/${WS}/analytics/typed?${q}`);
    const aiApi = await ok('GET', `/workspaces/${WS}/apis/${apis.ai.id}`);
    const allAi = await workspace('type=ai');
    const ofAi = allAi.byApi.find((x) => x.key === apis.ai.id);
    expect(ofAi.label).toBe(`${aiApi.name} ${aiApi.version}`);
    expect(ofAi.cost_usd).toBeGreaterThanOrEqual(0.0005);
    expect(allAi.bySubscription.find((s) => s.key === subs.ai).label).toBe(`Reader app ${RUN} — ${aiApi.name}`);
    expect((await workspace('type=mcp')).byApi.find((x) => x.key === apis.mcp.id).tool_calls).toBeGreaterThanOrEqual(3);
    expect((await workspace('type=events')).byApi.find((x) => x.key === apis.events.id).published).toBeGreaterThanOrEqual(4);
    const readerApp = (await ok('GET', `/workspaces/${WS}/subscriptions/${subs.ai}`)).application_id;
    expect((await workspace(`type=ai&application=${readerApp}`)).bySubscription.map((s) => s.key)).toEqual([subs.ai]);
    expect((await workspace(`type=ai&application=${readerApp}&plan=plan_none_${RUN}`)).totals.calls).toBe(0);
    // the type of each api: the tabs of observability
    expect((await ok('GET', `/workspaces/${WS}/analytics/scope`)).apis.find((x) => x.id === apis.ai.id).type).toBe('ai');

    // in the usage report, by api: the columns of the types present
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86400e3).toISOString().slice(0, 10);
    const report = await ok('GET', `/workspaces/${WS}/reports/usage?from=${today}&to=${tomorrow}&by=api`);
    expect([report.ai, report.mcp, report.events]).toEqual([true, true, true]);
    const row = (type) => report.rows.find((r) => r.ids.api === apis[type].id);
    expect(row('events').events_published).toBeGreaterThanOrEqual(4);
    expect(row('mcp').tool_calls).toBeGreaterThanOrEqual(3);
    expect(row('ai').input_tokens).toBeGreaterThanOrEqual(40);
    expect(row('ai').gwp_kgco2eq).toBeGreaterThanOrEqual(0.001);
    expect(row('ai').cost_usd).toBeGreaterThanOrEqual(0.0005);
    const csv = await (await fetch(`${ROOT}/api/workspaces/${WS}/reports/usage?from=${today}&to=${tomorrow}&by=api&format=csv`, { headers: { authorization: 'Bearer typed-backends-token' } })).text();
    expect(csv.split('\r\n')[0]).toContain('AI cost (USD),AI emissions (kgCO2eq),AI energy (kWh),AI water (L),Tool calls,Events published,Events consumed');

    // on the portal: the consumer's own subscriptions. What their AI calls cost is the producer's
    // purchase price: not given to them, unless the portal says so
    const spend = async () => (await portal('GET', `/analytics/typed?api=${apis.ai.id}`)).body;
    const hidden = await spend();
    expect(hidden.spend).toBe(false);
    expect(hidden.totals.tokens).toBeGreaterThanOrEqual(50);
    expect(hidden.totals.gwp_kgco2eq).toBeGreaterThanOrEqual(0.001);
    const amounts = (o) => Object.keys(o).filter((k) => /cost|priced|projected/.test(k));
    expect([hidden.totals, hidden.previous, ...hidden.series, ...hidden.byModel, ...hidden.byEndpoint, ...hidden.bySubscription].flatMap(amounts)).toEqual([]);
    // what moved and the models over time: by their tokens only
    expect(hidden.trending.models.spend).toBeUndefined();
    expect(hidden.modelSeries.spend).toBeUndefined();
    expect(hidden.modelSeries.tokens.keys.length).toBeGreaterThan(0);
    await ok('PUT', `/workspaces/${WS}`, { portal: { aiSpend: true } });
    const shown = await spend();
    expect(shown.spend).toBe(true);
    expect(shown.byModel.find((m) => m.key === `openai / ${model}`)).toMatchObject({ cost_usd: 0.0005, cost_per_1k_tokens_usd: 0.01 });
    await ok('PUT', `/workspaces/${WS}`, { portal: { aiSpend: false } });
    expect((await spend()).spend).toBe(false);
    const mine = (await portal('GET', `/analytics/typed?api=${apis.events.id}`)).body;
    expect(mine.byChannel.find((c) => c.key === `refunds-${RUN}`).consumed).toBe(5);
    // the brokers and their outages are the gateway's, not the consumer's
    expect(mine.byBroker).toBeUndefined();
    expect(mine.brokerStates).toBeUndefined();
    expect(mine.totals.outages).toBeUndefined();
    expect(mine.byTopic.find((x) => x.key === `orders-topic-${RUN}`)).toBeTruthy();
    expect((await portal('GET', `/analytics/typed?api=${apis.mcp.id}`)).body.totals.tool_calls).toBeGreaterThanOrEqual(3);
    // someone else's subscription is not theirs to read
    const listed = await ok('GET', `/workspaces/${WS}/subscriptions`);
    const other = (Array.isArray(listed) ? listed : listed.items).find((s) => s.api_id === apis.events.id && s.id !== subs.events);
    if (other) expect((await portal('GET', `/analytics/typed?api=${apis.events.id}&subscription=${other.id}`)).status).toBe(403);
  });
});

// the MCP messages a page of the portal sends a server, through the portal (`/apis/<api>/test`): their method,
// their params, the headers they carry
function mcpSent(page, api) {
  const sent = [];
  page.on('request', (r) => {
    if (r.method() !== 'POST' || !r.url().endsWith(`/apis/${api}/test`)) return;
    try {
      const b = JSON.parse(r.postData());
      const m = JSON.parse(b.body || '{}');
      sent.push({ method: m.method, params: m.params, headers: b.headers || {} });
    } catch {}
  });
  return sent;
}

describe('the chat of the portal: an MCP server tried with the LLM of the portal', () => {
  const { existsSync } = require('node:fs');
  const CHROMIUM = process.env.CHROMIUM || '/usr/bin/chromium';
  const UI = existsSync(CHROMIUM) && existsSync(new URL('../dist/portal/index.html', import.meta.url).pathname);
  const CHATTER = { email: `typed-chatter-${RUN}@example.com`, password: `typed-chatter-${RUN}`, name: 'Typed chatter' };
  // a stand-in for the LLM of the portal: asks for the first tool offered, then says what it answered
  const seen = [];
  let llm;
  let sub;
  beforeAll(async () => {
    llm = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = await req.json();
        seen.push({ path: new URL(req.url).pathname, authorization: req.headers.get('authorization'), body });
        const last = body.messages.at(-1);
        const message =
          last.role === 'tool'
            ? { role: 'assistant', content: `The tool says: ${last.content}` }
            : body.tools?.length
              ? { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: body.tools[0].function.name, arguments: JSON.stringify({ name: 'Ada' }) } }] }
              : { role: 'assistant', content: 'no tool to call' };
        return Response.json({ id: 'c', object: 'chat.completion', model: body.model, choices: [{ index: 0, message, finish_reason: 'stop' }] });
      },
    });
    if (!apis.mcp) return;
    const user = await ok('POST', '/users', CHATTER);
    await ok('POST', `/workspaces/${WS}/members`, { user_id: user.id, role: 'consumer' });
  });
  afterAll(() => llm?.stop(true));

  test.skipIf(!served('mcp'))('the LLM of the chat of an MCP server, set on the API: its key sealed, never shown, never given to the portal', async () => {
    const T = `/workspaces/${WS}/apis/${apis.mcp.id}/testers`;
    await ok('PUT', T, { chat: { url: `http://localhost:${llm.port}/v1/`, model: 'stand-in', apiKey: 'sk-playground' } });
    const set = await ok('GET', T);
    expect(set.chat).toMatchObject({ url: `http://localhost:${llm.port}/v1`, model: 'stand-in' });
    expect(set.chat.apiKey).not.toContain('playground');
    // saved again as the console shows it, masked: the key is kept
    await ok('PUT', T, { chat: set.chat });
    const page = await (await fetch(`${ROOT}/${WS}/front/api/apis/${apis.mcp.id}`)).json();
    expect(page.chat).toEqual({ model: 'stand-in' });
    expect(JSON.stringify(page)).not.toContain(`${llm.port}`);
    // the chat is the one of an MCP server; the portal of the workspace no longer has one
    const other = Object.values(apis).find((a) => a && a.id !== apis.mcp.id);
    if (other) expect((await call('PUT', `/workspaces/${WS}/apis/${other.id}/testers`, { chat: { url: 'https://llm.example.com/v1' } })).status).toBe(400);
    await ok('PUT', `/workspaces/${WS}`, { portal: { playground: { url: 'https://llm.example.com/v1' } } });
    expect((await ok('GET', `/workspaces/${WS}`)).portal.playground).toBeUndefined();
  });

  test.skipIf(!served('mcp'))('a completion through the portal: for a consumer with an active subscription only, the key added by the product', async () => {
    const res = await fetch(`${ROOT}/${WS}/front/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: CHATTER.email, password: CHATTER.password }) });
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const post = async (path, body, withCookie = true) => {
      const r = await fetch(`${ROOT}/${WS}/front/api${path}`, { method: 'POST', headers: { ...(withCookie ? { cookie } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    const app = (await post('/applications', { name: `Chatter app ${RUN}` })).body;
    sub = (await post('/subscriptions', { api_id: apis.mcp.id, plan_id: `plan_mcp_${RUN}`, application_id: app.id })).body.id;
    const messages = [{ role: 'user', content: 'greet Ada' }];
    expect((await post(`/apis/${apis.mcp.id}/playground/chat`, { subscription_id: sub, messages }, false)).status).toBe(401);
    // what a model reasoned before, and a setting of reasoning: never forwarded — some models refuse tools with them
    const earlier = [{ role: 'user', content: 'hello' }, { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret thoughts' }, { type: 'text', text: 'Hi' }], reasoning_content: 'secret thoughts' }];
    const answer = (await post(`/apis/${apis.mcp.id}/playground/chat`, { subscription_id: sub, messages: [...earlier, ...messages], tools: [{ type: 'function', function: { name: 'greet', parameters: {} } }], mock: 'not forwarded', reasoning_effort: 'high' })).body;
    expect(answer.status).toBe(200);
    expect(answer.body.choices[0].message.tool_calls[0].function.name).toBe('greet');
    const last = seen.at(-1);
    expect(last).toMatchObject({ path: '/v1/chat/completions', authorization: 'Bearer sk-playground' });
    expect(Object.keys(last.body).sort()).toEqual(['messages', 'model', 'stream', 'tools']);
    expect(last.body.model).toBe('stand-in');
    expect(last.body.messages[1]).toEqual({ role: 'assistant', content: 'Hi' });
    expect(JSON.stringify(last.body)).not.toContain('secret thoughts');
    expect(last.body.tools[0].function).toMatchObject({ name: 'greet', strict: false });
  });

  test.skipIf(!served('mcp') || !UI)('in a browser: the LLM asks for a tool, the browser calls it on the server with the subscription, the answer says what it gave', async () => {
    // the key of the subscription on the gateway, once it is projected
    const key = (await ok('GET', `/workspaces/${WS}/subscriptions/${sub}`)).credentials[0].bearer;
    expect(await until(async () => (await gw(apis.mcp, '/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'ping' }, bearer: key, headers: { accept: 'application/json, text/event-stream' } })).status !== 401)).toBe(true);
    const puppeteer = (await import('puppeteer-core')).default;
    const browser = await puppeteer.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage();
      await page.goto(`${ROOT}/${WS}/`, { waitUntil: 'networkidle2' });
      await page.evaluate(async (who) => fetch(location.pathname.replace(/\/$/, '') + '/front/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(who) }), { email: CHATTER.email, password: CHATTER.password });
      // what the browser sends the server, through the portal
      const sent = mcpSent(page, apis.mcp.id);
      await page.goto(`${ROOT}/${WS}/apis/${apis.mcp.id}/chat?with=${sub}`, { waitUntil: 'networkidle2' });
      await page.waitForSelector('textarea[aria-label]');
      // nothing to send yet: the button says so
      const sendDisabled = () => page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Send')?.disabled);
      expect(await sendDisabled()).toBe(true);
      await page.type('textarea[aria-label]', 'greet Ada');
      expect(await sendDisabled()).toBe(false);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.body.innerText.includes('The tool says:'), { timeout: 30000 });
      const text = await page.evaluate(() => document.querySelector('.pt-chat-messages').innerText);
      expect(text).toContain(`greet_${RUN}`);
      expect(text).toContain('The tool says: hello Ada');
      // its app in the conversation: in a sandboxed frame of the portal, shown the result of the call, and calling a
      // tool of the server itself, through the chat, with the subscription
      await page.waitForSelector('.pt-app-host iframe', { timeout: 20000 });
      const sandbox = await page.evaluate(() => document.querySelector('.pt-app-host iframe')?.getAttribute('sandbox'));
      expect(sandbox).toBe('allow-scripts allow-forms');
      const appText = async () => {
        const f = page.frames().find((x) => x.url().endsWith('/_mcp-app'));
        return f ? f.evaluate(() => document.body?.innerText || '').catch(() => '') : '';
      };
      expect(await until(async () => ((await appText()).includes('shown: hello Ada') ? true : null), 20000)).toBe(true);
      expect(await until(async () => ((await appText()).includes('called: hello Grace') ? true : null), 20000)).toBe(true);
      // the frame has an origin of its own: the session of the portal is not its
      const f = page.frames().find((x) => x.url().endsWith('/_mcp-app'));
      expect(await f.evaluate(() => window.origin)).toBe('null');
      // the model was told which tool shows an app
      const asked = seen.filter((x) => x.path === '/v1/chat/completions').at(-1);
      expect(asked.body.messages[0]).toMatchObject({ role: 'system' });
      expect(asked.body.messages[0].content).toContain(`greet_${RUN}`);
      // a server of the revisions with the initialize handshake (the default of the server): the stateless revision
      // asked first, the handshake then
      expect(sent.map((x) => x.method).slice(0, 2)).toEqual(['server/discover', 'initialize']);
    } finally {
      await browser.close();
    }
  });

  test.skipIf(!served('mcp') || !UI)('in a browser, a server of the stateless revision (2026-07-28): no initialize, every request says what it is, its app shown', async () => {
    const server = await oto.getEntity(`${AI}/mcp-virtual-servers`, ids.server);
    await oto.upsertEntity(`${AI}/mcp-virtual-servers`, { ...server, config: { ...server.config, protocol_version: '2026-07-28' } });
    try {
      const key = (await ok('GET', `/workspaces/${WS}/subscriptions/${sub}`)).credentials[0].bearer;
      const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };
      // the gateway serves it once its state has it
      expect(
        await until(async () => (await gw(apis.mcp, '/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta } }, bearer: key, headers: { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' } })).status === 200)
      ).toBe(true);
      const puppeteer = (await import('puppeteer-core')).default;
      const browser = await puppeteer.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });
      try {
        const page = await browser.newPage();
        await page.goto(`${ROOT}/${WS}/`, { waitUntil: 'networkidle2' });
        await page.evaluate(async (who) => fetch(location.pathname.replace(/\/$/, '') + '/front/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(who) }), { email: CHATTER.email, password: CHATTER.password });
        const sent = mcpSent(page, apis.mcp.id);
        // a tool tried in the modal over the reference (a link to it: the server listed at once, the modal open)
        await page.goto(`${ROOT}/${WS}/apis/${apis.mcp.id}/reference?with=${sub}&test=tool-greet_${RUN}`, { waitUntil: 'networkidle2' });
        await page.waitForSelector('.pt-mtest #mtest-input', { timeout: 20000 });
        // its app shows the result, and calls a tool of the server itself
        await page.click('#mtest-input');
        await page.keyboard.down('Control');
        await page.keyboard.press('KeyA');
        await page.keyboard.up('Control');
        await page.keyboard.press('Backspace');
        await page.keyboard.type('{"name": "Lin"}');
        await page.evaluate(() => [...document.querySelectorAll('.pt-mtest button')].find((b) => b.innerText.trim() === 'Send')?.click());
        // the revision the server speaks, said once it answered
        await page.waitForFunction(() => document.querySelector('.pt-mtest-request')?.innerText.includes('MCP 2026-07-28'), { timeout: 20000 });
        await page.waitForSelector('.pt-app-host iframe', { timeout: 20000 });
        const appText = async () => {
          const f = page.frames().find((x) => x.url().endsWith('/_mcp-app'));
          return f ? f.evaluate(() => document.body?.innerText || '').catch(() => '') : '';
        };
        expect(await until(async () => ((await appText()).includes('shown: hello Lin') ? true : null), 20000)).toBe(true);
        expect(await until(async () => ((await appText()).includes('called: hello Grace') ? true : null), 20000)).toBe(true);
        // never the handshake; each request with its revision and its method, a call and a read with what they name
        const methods = sent.map((x) => x.method);
        expect(methods[0]).toBe('server/discover');
        expect(methods).not.toContain('initialize');
        expect(methods).toEqual(expect.arrayContaining(['tools/list', 'tools/call', 'resources/read']));
        for (const x of sent) {
          expect(x.headers['mcp-protocol-version']).toBe('2026-07-28');
          expect(x.headers['mcp-method']).toBe(x.method);
          expect(x.headers['mcp-session-id']).toBeUndefined();
          expect(x.params?._meta?.['io.modelcontextprotocol/protocolVersion']).toBe('2026-07-28');
          expect(x.params?._meta?.['io.modelcontextprotocol/clientCapabilities']?.extensions?.['io.modelcontextprotocol/ui']).toBeTruthy();
        }
        expect(sent.find((x) => x.method === 'tools/call').headers['mcp-name']).toBe(`greet_${RUN}`);
        expect(sent.find((x) => x.method === 'resources/read').headers['mcp-name']).toBe(`ui://team-tools/greeting-${RUN}`);
      } finally {
        await browser.close();
      }
    } finally {
      await oto.upsertEntity(`${AI}/mcp-virtual-servers`, server);
    }
  });

  test.skipIf(!served('mcp') || !UI)('the reference of an MCP server: listed by the server once connected; then from its MCP descriptor, filled from the server, without calling it', async () => {
    const id = apis.mcp.id;
    // an api that is no MCP server has no descriptor; a descriptor that does not read is refused
    const other = Object.values(apis).find((x) => x?.id && x.id !== id);
    if (other) expect((await call('POST', `/workspaces/${WS}/apis/${other.id}/design/mcp-descriptor?dry_run=true`, { content: '{"tools": []}' })).status).toBe(400);
    expect((await call('POST', `/workspaces/${WS}/apis/${id}/design/mcp-descriptor?dry_run=true`, { content: '{"tools": 3}' })).status).toBe(400);
    // listed by the deployed server, through the gateway, with a subscription: nothing saved by a dry run
    const listed = await ok('POST', `/workspaces/${WS}/apis/${id}/design/mcp-descriptor?dry_run=true`, { from_server: true, subscription_id: apis.mcp.sub });
    expect(JSON.parse(listed.content).tools.map((x) => x.name)).toContain(`greet_${RUN}`);
    expect(listed.server.info).toBeTruthy();
    expect((await ok('GET', `/workspaces/${WS}/apis/${id}`)).draft.mcpDescriptor.content).toBe('');
    const puppeteer = (await import('puppeteer-core')).default;
    const browser = await puppeteer.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });
    try {
      const page = await browser.newPage();
      await page.goto(`${ROOT}/${WS}/`, { waitUntil: 'networkidle2' });
      await page.evaluate(async (who) => fetch(location.pathname.replace(/\/$/, '') + '/front/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(who) }), { email: CHATTER.email, password: CHATTER.password });
      // no descriptor: the reader connects, the server lists its tools
      await page.goto(`${ROOT}/${WS}/apis/${id}/reference?with=${sub}`, { waitUntil: 'networkidle2' });
      await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Connect')?.click());
      await page.waitForFunction((tool) => document.getElementById(`tool-${tool}`), { timeout: 20000 }, `greet_${RUN}`);
      // how to call it, in a read-only editor loaded on first use
      await page.waitForFunction((tool) => document.getElementById(`tool-${tool}`)?.querySelector('.monaco-editor .view-lines')?.textContent.includes('tools/call'), { timeout: 20000 }, `greet_${RUN}`);
      const section = await page.evaluate((tool) => document.getElementById(`tool-${tool}`).innerText, `greet_${RUN}`);
      expect(section).toContain('greets a person');
      expect(section).toContain('name');
      expect(section).toContain('required');
      expect(section).toContain('tools/call');
      // the descriptor filled from the server, published: the reference shows it, the server not called
      const saved = await ok('POST', `/workspaces/${WS}/apis/${id}/design/mcp-descriptor`, { from_server: true, subscription_id: apis.mcp.sub });
      expect(saved.summary.tools).toBeGreaterThan(0);
      await ok('POST', `/workspaces/${WS}/apis/${id}/publish`, { comment: 'its MCP descriptor', deploy: true });
      const portal = (path) => page.evaluate(async (p) => {
        const r = await fetch(location.pathname.split('/apis/')[0] + '/front/api' + p);
        return { status: r.status, body: await r.json().catch(() => null) };
      }, path);
      expect(await until(async () => (await portal(`/apis/${id}`)).body?.has_mcp_descriptor === true)).toBe(true);
      expect((await portal(`/apis/${id}/mcp-descriptor`)).body.tools.map((x) => x.name)).toContain(`greet_${RUN}`);
      const sent = mcpSent(page, id);
      await page.goto(`${ROOT}/${WS}/apis/${id}/reference`, { waitUntil: 'networkidle2' });
      await page.waitForFunction((tool) => document.getElementById(`tool-${tool}`), { timeout: 20000 }, `greet_${RUN}`);
      expect(await page.evaluate(() => document.body.innerText)).toContain('MCP descriptor');
      expect(sent).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});
