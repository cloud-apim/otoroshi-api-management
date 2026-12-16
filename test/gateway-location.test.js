// Where the entities of a workspace land on the gateway, through the gateway: a tenant of Otoroshi and
// its teams, set by the installation administrators. The Api of an API and its subscriptions land there;
// the gateway serves them the same way; a workspace moved back, what it has deployed follows, projected
// again.
//
// Needs the docker stack (mise run up), its workers running (the relocation goes through the queue).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(180000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'gateway-location-token';

const { start } = await import('../server/main.js');
const { oto, otoroshi } = await import('../server/otoroshi/client.js');

const RUN = Date.now().toString(36);
const WS = `located-${RUN}`;
const TENANT = `apim-loc-${RUN}`;
const TEAM = `apim-loc-team-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const GATEWAY = process.env.OTOROSHI_GATEWAY || 'http://localhost:8080';
const ORG = '/apis/organize.otoroshi.io/v1';
let server;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer gateway-location-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function until(fn, ms = 90000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await Bun.sleep(1000);
  }
  return null;
}

server = await start();
const ids = {};

beforeAll(async () => {
  // a tenant of the gateway and one of its teams
  await otoroshi('POST', `${ORG}/organizations`, { id: TENANT, name: `Located ${RUN}`, description: '', metadata: {}, tags: [] });
  await otoroshi('POST', `${ORG}/teams`, { id: TEAM, tenant: TENANT, name: `Located team ${RUN}`, description: '', metadata: {}, tags: [] });
  await ok('POST', '/workspaces', { name: `Located ${RUN}`, slug: WS });
  const team = await ok('POST', `/workspaces/${WS}/teams`, { name: `Consumers ${RUN}` });
  ids.app = (await ok('POST', `/workspaces/${WS}/applications`, { name: `App ${RUN}`, team_id: team.id })).id;
});

afterAll(async () => {
  try {
    const left = (await call('GET', `/workspaces/${WS}/apis`)).body;
    for (const a of Array.isArray(left) ? left : []) await call('DELETE', `/workspaces/${WS}/apis/${a.id}`);
    await call('DELETE', `/workspaces/${WS}`);
    await otoroshi('DELETE', `${ORG}/teams/${TEAM}`).catch(() => null);
    await otoroshi('DELETE', `${ORG}/organizations/${TENANT}`).catch(() => null);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the location of a workspace on the gateway', () => {
  test('the tenants and teams of the gateway, offered; a location checked', async () => {
    const known = await ok('GET', '/gateway/locations');
    expect(known.tenants.map((t) => t.id)).toContain(TENANT);
    expect(known.teams.find((t) => t.id === TEAM)?.tenant).toBe(TENANT);
    const bad = await call('PUT', `/workspaces/${WS}`, { gateway_location: { tenant: 'not a tenant!', teams: [] } });
    expect(bad.status).toBe(400);
  });

  test('its API and its subscription land in its tenant; served the same way; moved back, they follow', async () => {
    const ws = await ok('PUT', `/workspaces/${WS}`, { gateway_location: { tenant: TENANT, teams: [TEAM] } });
    expect(ws.gateway_location).toEqual({ tenant: TENANT, teams: [TEAM] });
    const domain = `located-${RUN}.oto.tools`;
    const created = await ok('POST', `/workspaces/${WS}/apis`, { name: `Located ${RUN}`, domain, contextPath: '/v1' });
    const draft = (await ok('GET', `/workspaces/${WS}/apis/${created.id}`)).draft;
    draft.plans = [{ id: `plan_${RUN}`, name: 'Keys', status: 'published', auth: { kind: 'apikey', config: {} }, rateLimit: { enabled: false } }];
    await ok('PUT', `/workspaces/${WS}/apis/${created.id}/draft`, draft);
    await ok('POST', `/workspaces/${WS}/apis/${created.id}/publish`, { comment: 'located', deploy: true });
    const api = await oto.getApi(created.id);
    expect(api._loc).toEqual({ tenant: TENANT, teams: [TEAM] });
    const sub = await ok('POST', `/workspaces/${WS}/subscriptions`, { api_id: created.id, plan_id: `plan_${RUN}`, application_id: ids.app });
    const detail = await ok('GET', `/workspaces/${WS}/subscriptions/${sub.id}`);
    expect((await oto.getSubscription(sub.id))._loc.tenant).toBe(TENANT);
    const key = detail.credentials[0];
    // the gateway serves it the same way, whatever its tenant
    const served = await until(async () => (await fetch(`${GATEWAY}/v1/anything`, { headers: { host: domain, authorization: `Bearer ${key.bearer}` } })).status === 200);
    expect(served).toBe(true);
    // the key the gateway mints from the subscription is where its subscription is (an older gateway builds it in
    // the default location: known limitations) — it is served all the same
    expect((await oto.getApikey(key.client_id))._loc).toEqual({ tenant: TENANT, teams: [TEAM] });
    // the drift detection sees it where it is
    const drift = await ok('POST', `/workspaces/${WS}/drift`);
    expect(JSON.stringify(drift)).not.toContain('_loc');

    // moved back to the default location: what is deployed is projected there again, through the queue
    await ok('PUT', `/workspaces/${WS}`, { gateway_location: null });
    const moved = await until(async () => ((await oto.getApi(created.id))?._loc?.tenant === 'default' ? true : null));
    expect(moved).toBe(true);
    const subMoved = await until(async () => ((await oto.getSubscription(sub.id))?._loc?.tenant === 'default' ? true : null));
    expect(subMoved).toBe(true);
    // its key with it
    expect(await until(async () => ((await oto.getApikey(key.client_id))?._loc?.tenant === 'default' ? true : null))).toBe(true);
    expect((await fetch(`${GATEWAY}/v1/anything`, { headers: { host: domain, authorization: `Bearer ${key.bearer}` } })).status).toBe(200);
    // the history says why it was deployed again
    const history = await ok('GET', `/workspaces/${WS}/apis/${created.id}/deployments`);
    expect(history.history.filter((d) => d.action === 'deploy').length).toBeGreaterThanOrEqual(2);
  });
});
