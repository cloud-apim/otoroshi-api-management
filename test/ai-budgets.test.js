// The AI budget of a plan of an AI inference api, through the gateway: described by the plan, the product
// derives an AiBudget of the LLM extension, counted per subscription; its keys name it. A subscription
// that spent its budget is refused, another one of the same plan is not; what each spent is read from
// the gateway. A plan may reference a budget of the gateway instead.
//
// Needs the docker stack (mise run up) with the LLM extension on the gateway and the fake OpenAI server
// of the stack (it counts the tokens of its answers).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(120000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'ai-budgets-token';

const { start } = await import('../server/main.js');
const { oto } = await import('../server/otoroshi/client.js');

const RUN = Date.now().toString(36);
const WS = `budgets-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const GATEWAY = process.env.OTOROSHI_GATEWAY || 'http://localhost:8080';
const AI = '/apis/ai-gateway.extensions.cloud-apim.com/v1';
const DOMAIN = `budgets-${RUN}.oto.tools`;
const ids = { provider: `provider_budget_${RUN}`, budget: `budget_team_${RUN}`, described: `plan_described_${RUN}`, referenced: `plan_referenced_${RUN}` };
let server;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer ai-budgets-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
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
const chat = (bearer, content = 'Tell me something') =>
  fetch(`${GATEWAY}/v1/chat/completions`, { method: 'POST', headers: { host: DOMAIN, authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content }] }) });

server = await start();
const served = (await ok('GET', '/gateway/api-types')).find((t) => t.type === 'ai')?.available === true;
const subs = {};

beforeAll(async () => {
  if (!served) return;
  // the provider of the platform team, on the fake OpenAI server of the stack
  const provider = await oto.getEntity(`${AI}/providers`, '_template');
  await oto.upsertEntity(`${AI}/providers`, { ...provider, id: ids.provider, name: `Budget provider ${RUN}`, connection: { ...provider.connection, base_url: 'http://fake-openai:8080/v1', token: 'not-a-real-key' }, options: { ...provider.options, model: 'fake-gpt' } });
  // a budget of the platform team, bound to the keys that name it, counted per subscription
  await oto.upsertEntity(`${AI}/ai-budgets`, {
    _loc: { tenant: 'default', teams: ['default'] },
    id: ids.budget,
    name: `Team budget ${RUN}`,
    description: '',
    metadata: {},
    tags: [],
    enabled: true,
    start_at: '2020-01-01T00:00:00.000Z',
    end_at: '2100-01-01T00:00:00.000Z',
    duration: { value: 1, unit: 'day' },
    limits: { total_tokens: 100000 },
    scope: { extract_from_apikey_meta: true, partition_by: '${apikey.metadata.apim_subscription_id}' },
    action_on_exceed: { mode: 'block', alert_on_exceed: false, alert_on_almost_exceed: false, alert_on_almost_exceed_percentage: 80 },
  });
  await ok('POST', '/workspaces', { name: `Budgets ${RUN}`, slug: WS });
  await ok('PUT', `/workspaces/${WS}/gateway-entities`, {
    items: [
      { type: 'ai-gateway.extensions.cloud-apim.com/providers', id: ids.provider },
      { type: 'ai-gateway.extensions.cloud-apim.com/ai-budgets', id: ids.budget },
    ],
  });
  const team = await ok('POST', `/workspaces/${WS}/teams`, { name: `Consumers ${RUN}` });
  for (const name of ['first', 'second', 'third']) ids[name] = (await ok('POST', `/workspaces/${WS}/applications`, { name: `${name} ${RUN}`, team_id: team.id })).id;
});

afterAll(async () => {
  if (!served) return;
  try {
    const left = (await call('GET', `/workspaces/${WS}/apis`)).body;
    for (const a of Array.isArray(left) ? left : []) await call('DELETE', `/workspaces/${WS}/apis/${a.id}`);
    await call('DELETE', `/workspaces/${WS}`);
    await oto.deleteEntity(`${AI}/ai-budgets`, ids.budget).catch(() => null);
    await oto.deleteEntity(`${AI}/providers`, ids.provider).catch(() => null);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe.skipIf(!served)('the AI budget of a plan', () => {
  test('described or referenced, checked: an AI api only, a limit, a budget the workspace may use', async () => {
    const created = await ok('POST', `/workspaces/${WS}/apis`, { name: `Inference ${RUN}`, type: 'ai', domain: DOMAIN, contextPath: '/v1' });
    ids.api = created.id;
    const draft = (await ok('GET', `/workspaces/${WS}/apis/${ids.api}`)).draft;
    draft.backends[0].ai.providers = [ids.provider];
    draft.plans = [
      { id: ids.described, name: 'Tight', status: 'published', rateLimit: { enabled: false }, auth: { kind: 'apikey', config: {} }, aiBudget: { mode: 'described', period: 'day', action: 'block' } },
      { id: ids.referenced, name: 'Team', status: 'published', rateLimit: { enabled: false }, auth: { kind: 'apikey', config: {} }, aiBudget: { mode: 'reference', ref: 'not_usable' } },
    ];
    const v = await ok('POST', `/workspaces/${WS}/apis/${ids.api}/validate`, draft);
    const messages = v.errors.map((e) => e.message).join(' | ');
    expect(messages).toContain('says neither tokens nor dollars');
    expect(messages).toContain('may not use');
    draft.plans[0].aiBudget.tokens = 120;
    draft.plans[1].aiBudget.ref = ids.budget;
    const saved = await ok('PUT', `/workspaces/${WS}/apis/${ids.api}/draft`, draft);
    expect(saved.validation.errors).toEqual([]);
    await ok('POST', `/workspaces/${WS}/apis/${ids.api}/publish`, { comment: 'budgets', deploy: true });
  });

  test('the budget described, derived: counted per subscription, bound to the keys of the plan', async () => {
    const budget = await oto.getEntity(`${AI}/ai-budgets`, `apim_budget_${ids.api}_${ids.described}`);
    expect(budget).toMatchObject({ enabled: true, duration: { value: 1, unit: 'day' }, limits: { total_tokens: 120 }, scope: { extract_from_apikey_meta: true, partition_by: '${apikey.metadata.apim_subscription_id}' }, action_on_exceed: { mode: 'block' } });
    expect(budget.metadata).toMatchObject({ apim_api_id: ids.api, apim_plan_id: ids.described, apim_derived: 'true' });
    for (const [name, plan] of [['first', ids.described], ['second', ids.described], ['third', ids.referenced]]) {
      const sub = await ok('POST', `/workspaces/${WS}/subscriptions`, { api_id: ids.api, plan_id: plan, application_id: ids[name] });
      const cred = (await ok('GET', `/workspaces/${WS}/subscriptions/${sub.id}`)).credentials[0];
      subs[name] = { id: sub.id, bearer: cred.bearer, clientId: cred.client_id };
    }
    // the keys name the budget of their plan
    const keyOf = async (name) => (await until(async () => oto.getApikey(subs[name].clientId)))?.metadata;
    expect((await keyOf('first')).ai_budget_ref).toBe(`apim_budget_${ids.api}_${ids.described}`);
    expect((await keyOf('third')).ai_budget_ref).toBe(ids.budget);
  });

  test('a subscription that spent its budget is refused; another one of the same plan is not', async () => {
    expect(await until(async () => (await chat(subs.first.bearer)).status === 200)).toBe(true);
    // the fake model answers about thirty tokens a call: the budget of 120 is spent after a few
    let refused = null;
    for (let i = 0; i < 12 && !refused; i++) {
      const r = await chat(subs.first.bearer, `call number ${i}`);
      if (r.status !== 200) refused = { status: r.status, body: await r.text() };
      await Bun.sleep(300);
    }
    expect(refused?.status).toBe(400);
    expect(refused.body).toContain('budget');
    expect((await chat(subs.second.bearer)).status).toBe(200);
    // what each one spent, read from the gateway
    const first = await ok('GET', `/workspaces/${WS}/subscriptions/${subs.first.id}/budget`);
    expect(first.budget).toMatchObject({ id: `apim_budget_${ids.api}_${ids.described}`, limits: { tokens: 120 }, blocking: true, per_subscription: true });
    expect(first.consumption.tokens.allowed).toBe(120);
    expect(first.consumption.tokens.used).toBeGreaterThanOrEqual(120);
  });

  test('a plan that references a budget of the gateway: its subscriptions counted there', async () => {
    expect(await until(async () => (await chat(subs.third.bearer)).status === 200)).toBe(true);
    const third = await ok('GET', `/workspaces/${WS}/subscriptions/${subs.third.id}/budget`);
    expect(third.budget).toMatchObject({ id: ids.budget, per_subscription: true });
    expect(third.consumption).toBeTruthy();
  });

  test('the budget a plan no longer describes leaves the gateway, its keys no longer name it', async () => {
    const draft = (await ok('GET', `/workspaces/${WS}/apis/${ids.api}`)).draft;
    draft.plans[0].aiBudget = { mode: 'none' };
    await ok('PUT', `/workspaces/${WS}/apis/${ids.api}/draft`, draft);
    await ok('POST', `/workspaces/${WS}/apis/${ids.api}/publish`, { comment: 'no budget', deploy: true });
    expect(await oto.getEntity(`${AI}/ai-budgets`, `apim_budget_${ids.api}_${ids.described}`).catch(() => null)).toBeFalsy();
    expect(await until(async () => !(await oto.getApikey(subs.first.clientId))?.metadata?.ai_budget_ref)).toBe(true);
  });
});
