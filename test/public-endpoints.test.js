// The public resources and endpoints of an api, through the gateway: what is public is called without a
// credential, through a keyless plan the product derives — kept to the public paths by a selection, so
// that a call elsewhere without a credential is refused as before (401), and restricted to them —,
// limited per caller; a credential reaches its own plan. For an AI inference API, an endpoint of its
// plugin (GET /models) opened to the public, and a plan that gives access to one endpoint only.
//
// Needs the docker stack (mise run up); the AI part, the LLM extension and the fake OpenAI server of
// the development stack.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(120000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'public-endpoints-token';

const { start } = await import('../server/main.js');
const { oto, gatewayPlugins } = await import('../server/otoroshi/client.js');

const RUN = Date.now().toString(36);
const WS = `public-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const GATEWAY = process.env.OTOROSHI_GATEWAY || 'http://localhost:8080';
const FAKE_OPENAI = process.env.APIM_DEMO_FAKE_OPENAI || 'http://fake-openai:8080/v1';
const AI = '/apis/ai-gateway.extensions.cloud-apim.com/v1';
const PROVIDER = `provider_public_${RUN}`;
let server;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer public-endpoints-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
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
const gw = (domain, path, { method = 'GET', key, body } = {}) =>
  fetch(`${GATEWAY}${path}`, {
    method,
    headers: { host: domain, ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

server = await start();
const LLM = (await gatewayPlugins()).some((p) => p.id.endsWith('aigateway.plugins.OpenAiCompatApi'));
const ids = {};

beforeAll(async () => {
  await ok('POST', '/workspaces', { name: `Public ${RUN}`, slug: WS });
  const team = await ok('POST', `/workspaces/${WS}/teams`, { name: `Consumers ${RUN}` });
  ids.app = (await ok('POST', `/workspaces/${WS}/applications`, { name: `App ${RUN}`, team_id: team.id })).id;
});

afterAll(async () => {
  try {
    const left = (await call('GET', `/workspaces/${WS}/apis`)).body;
    for (const a of Array.isArray(left) ? left : []) await call('DELETE', `/workspaces/${WS}/apis/${a.id}`);
    await call('DELETE', `/workspaces/${WS}`);
    await oto.deleteEntity(`${AI}/providers`, PROVIDER).catch(() => null);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

// an api published and deployed, a subscription to its first plan, its key once it is on the gateway
async function deployed(draftOf, create) {
  const created = await ok('POST', `/workspaces/${WS}/apis`, create);
  const draft = draftOf((await ok('GET', `/workspaces/${WS}/apis/${created.id}`)).draft);
  const saved = await ok('PUT', `/workspaces/${WS}/apis/${created.id}/draft`, draft);
  expect(saved.validation.errors).toEqual([]);
  await ok('POST', `/workspaces/${WS}/apis/${created.id}/publish`, { comment: 'public', deploy: true });
  const sub = await ok('POST', `/workspaces/${WS}/subscriptions`, { api_id: created.id, plan_id: draft.plans[0].id, application_id: ids.app });
  const key = (await ok('GET', `/workspaces/${WS}/subscriptions/${sub.id}`)).credentials[0].bearer;
  return { id: created.id, key, draft: saved.draft, resolution: saved.resolution_order };
}

describe('the public resources and endpoints of an api', () => {
  test('checked: an endpoint of a plugin is one of its backend, and a resource of an http backend has none', async () => {
    const created = await ok('POST', `/workspaces/${WS}/apis`, { name: `Checked ${RUN}`, domain: `checked-${RUN}.oto.tools` });
    const draft = (await ok('GET', `/workspaces/${WS}/apis/${created.id}`)).draft;
    draft.resources[0].publicEndpoints = ['GET /models'];
    draft.plans = [{ id: 'p', name: 'Keys', status: 'published', auth: { kind: 'apikey', config: {} }, resourceFilter: { mode: 'only', resources: [], endpoints: [{ resource: draft.resources[0].id, endpoint: 'GET /models' }] } }];
    const errors = (await ok('POST', `/workspaces/${WS}/apis/${created.id}/validate`, draft)).errors.map((e) => e.message).join(' | ');
    expect(errors).toContain('only the resources of an AI inference or event broker backend open some of its endpoints');
    expect(errors).toContain('GET /models is not an endpoint of the backend');
    await ok('DELETE', `/workspaces/${WS}/apis/${created.id}`);
  });

  test('an http api: /foo public, the rest behind its keys — a call elsewhere without a key refused as before, the callers limited', async () => {
    const domain = `shipments-${RUN}.oto.tools`;
    const a = await deployed(
      (d) => ({
        ...d,
        resources: [...d.resources, { ...d.resources[0], id: `res_foo_${RUN}`, name: 'Foo', path: '/foo', stripPath: false, public: true }],
        plans: [{ id: `plan_keys_${RUN}`, name: 'Keys', status: 'published', auth: { kind: 'apikey', config: {} }, rateLimit: { enabled: false } }],
        publicAccess: { rateLimit: { enabled: true, calls: 3, windowMs: 60000 } },
      }),
      { name: `Shipments ${RUN}`, domain, contextPath: '/v1' }
    );
    // the plan the product derives, first, kept to the public paths
    expect(a.resolution.map((p) => [p.name, p.kind])).toEqual([
      ['Keys', 'apikey'],
      ['Public endpoints', 'keyless'],
    ]);
    const projected = await oto.getApi(a.id);
    const pub = projected.plans.find((p) => p.id === 'apim_public');
    expect(pub.access_mode_configuration_type).toBe('keyless');
    expect(pub.selection).toEqual([{ path: '$.request.path', value: 'Regex(/v1/foo(/.*)?)' }]);
    expect(await until(async () => (await gw(domain, '/v1/foo')).status === 200)).toBe(true);
    expect((await gw(domain, '/v1/foo/42')).status).toBe(200);
    // elsewhere without a key: no plan identifies the caller — not a 403 of the public plan
    expect((await gw(domain, '/v1/bar')).status).toBe(401);
    // with a key, its own plan
    expect((await until(async () => (await gw(domain, '/v1/bar', { key: a.key })).status === 200 || null))).toBe(true);
    expect((await gw(domain, '/v1/foo', { key: a.key })).status).toBe(200);
    // 3 calls a minute per caller: the fourth refused (the first ones above count)
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await gw(domain, '/v1/foo')).status);
    expect(statuses).toContain(429);
    // on the portal: what is public, where
    const view = (await ok('GET', `/workspaces/${WS}/apis/${a.id}`)).draft.resources.find((r) => r.public);
    expect(view.path).toBe('/foo');
  });

  test.skipIf(!LLM)('an AI inference api: GET /models public, a plan that gives access to the completions only', async () => {
    const provider = await oto.getEntity(`${AI}/providers`, '_template');
    await oto.upsertEntity(`${AI}/providers`, { ...provider, id: PROVIDER, name: `Public models ${RUN}`, connection: { ...provider.connection, base_url: FAKE_OPENAI, token: 'not-a-real-key' }, options: { ...provider.options, model: 'fake-gpt' } });
    await ok('PUT', `/workspaces/${WS}/gateway-entities`, { items: [{ type: 'ai-gateway.extensions.cloud-apim.com/providers', id: PROVIDER }] });
    const domain = `models-${RUN}.oto.tools`;
    const a = await deployed(
      (d) => {
        const r = d.resources[0];
        return {
          ...d,
          backends: [{ ...d.backends[0], ai: { ...d.backends[0].ai, providers: [PROVIDER] } }],
          resources: [{ ...r, publicEndpoints: ['GET /models'] }],
          plans: [{ id: `plan_chat_${RUN}`, name: 'Chat', status: 'published', auth: { kind: 'apikey', config: {} }, rateLimit: { enabled: false }, resourceFilter: { mode: 'only', resources: [], endpoints: [{ resource: r.id, endpoint: 'POST /chat/completions' }] } }],
        };
      },
      { name: `Models ${RUN}`, type: 'ai', domain, contextPath: '/v1' }
    );
    const projected = await oto.getApi(a.id);
    expect(projected.plans.find((p) => p.id === 'apim_public').access_mode_configuration.restrictions.allowed).toEqual([{ method: 'GET', path: '/v1/models', authorized_entity: null }]);
    expect(projected.plans.find((p) => p.id === `plan_chat_${RUN}`).access_mode_configuration.restrictions.allowed).toEqual([{ method: 'POST', path: '/v1/chat/completions', authorized_entity: null }]);
    const models = await until(async () => {
      const r = await gw(domain, '/v1/models');
      return r.status === 200 ? r.json() : null;
    });
    expect(models.data.map((m) => m.id)).toContain('fake-gpt');
    const chat = { messages: [{ role: 'user', content: 'hello' }] };
    expect((await gw(domain, '/v1/chat/completions', { method: 'POST', body: chat })).status).toBe(401);
    const answered = await until(async () => {
      const r = await gw(domain, '/v1/chat/completions', { method: 'POST', body: chat, key: a.key });
      return r.status === 200 ? r.json() : null;
    });
    expect(answered.choices[0].message.content).toContain('hello');
    // the key of a plan that gives access to the completions only: not to the models
    expect((await gw(domain, '/v1/models', { key: a.key })).status).toBe(403);
  });
});
