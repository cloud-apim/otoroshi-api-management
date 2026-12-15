// The routes of the gateway an api adopts: another team writes a route for the apis only (api_only);
// the gateway does not serve it on its own. The administrators of a workspace make it usable there, an
// api of the workspace adopts it, and once deployed the gateway serves it with the plans of the api —
// under the base url of the api, its context path stripped before the backend, or on its own url. A
// route is adopted by one api; the adoption is in sync with the gateway.
//
// Needs the docker stack (mise run up) on Otoroshi 18.3 or later: the gateway serves the calls, the echo
// service answers them.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'adopted-routes-token';

const { start } = await import('../server/main.js');
const { oto } = await import('../server/otoroshi/client.js');
const { checkApi } = await import('../server/otoroshi/drift.js');
const { adoptionSupported } = await import('../server/otoroshi/adopted-routes.js');

const RUN = Date.now().toString(36);
const WS = `adopt-routes-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const GATEWAY = process.env.OTOROSHI_GATEWAY || 'http://localhost:8080';
const ROUTES = '/apis/proxy.otoroshi.io/v1/routes';
const TYPE = 'proxy.otoroshi.io/routes';
const API_DOMAIN = `users-api-${RUN}.oto.tools`;
const TEAM_DOMAIN = `users-team-${RUN}.oto.tools`;
const supported = await adoptionSupported();
let server;
const ids = { route: `route_users_${RUN}`, plain: `route_plain_${RUN}` };

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer adopted-routes-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function until(fn, ms = 45000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(500);
  }
  return null;
}
// a route of the gateway the way another team writes it: its domain, its backend, its own plugins
const teamRoute = (id, apiOnly) => ({
  id,
  name: `Users of the team ${RUN}${apiOnly ? '' : ' (served on its own)'}`,
  description: 'written by the team of the users',
  tags: [],
  metadata: {},
  enabled: true,
  api_only: apiOnly,
  _loc: { tenant: 'default', teams: ['default'] },
  frontend: { domains: [`${apiOnly ? TEAM_DOMAIN : `plain-${TEAM_DOMAIN}`}/users`], strip_path: false, exact: false, headers: {}, query: {}, cookies: {}, methods: [] },
  backend: { targets: [{ id: 'echo', hostname: 'echo', port: 8080, tls: false, weight: 1 }], root: '/', rewrite: false, load_balancing: { type: 'RoundRobin' } },
  plugins: [{ plugin: 'cp:otoroshi.next.plugins.OverrideHost', enabled: true, include: [], exclude: [], config: {} }],
});
const get = (domain, path, bearer) => fetch(`${GATEWAY}${path}`, { headers: { host: domain, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) } });
const draftOf = async (api) => (await ok('GET', `/workspaces/${WS}/apis/${api}`)).draft;
const deploy = async (api, draft, comment) => {
  await ok('PUT', `/workspaces/${WS}/apis/${api}/draft`, draft);
  await ok('POST', `/workspaces/${WS}/apis/${api}/publish`, { comment, deploy: true });
};

beforeAll(async () => {
  if (!supported) return;
  server = await start();
  await oto.upsertEntity(ROUTES, teamRoute(ids.route, true));
  await oto.upsertEntity(ROUTES, teamRoute(ids.plain, false));
  await ok('POST', '/workspaces', { name: `Adopted routes ${RUN}`, slug: WS });
  ids.api = (await ok('POST', `/workspaces/${WS}/apis`, { name: `Users ${RUN}`, version: '1.0.0', domain: API_DOMAIN, contextPath: '/v1' })).id;
  ids.other = (await ok('POST', `/workspaces/${WS}/apis`, { name: `Users again ${RUN}`, version: '1.0.0', domain: `again-${API_DOMAIN}`, contextPath: '/' })).id;
});

afterAll(async () => {
  if (!supported) return;
  try {
    for (const a of [ids.api, ids.other]) if (a) await call('DELETE', `/workspaces/${WS}/apis/${a}`);
    await call('DELETE', `/workspaces/${WS}`);
    for (const r of [ids.route, ids.plain]) await oto.deleteEntity(ROUTES, r).catch(() => null);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe.skipIf(!supported)('the routes of the gateway an api adopts', () => {
  test('a route written for the apis only is not served on its own; the other routes are', async () => {
    expect(await until(async () => (await get(`plain-${TEAM_DOMAIN}`, '/users')).status === 200)).toBe(true);
    expect((await get(TEAM_DOMAIN, '/users')).status).toBe(404);
  });

  test('adopted once made usable in the workspace: before, the api offers nothing and its draft is refused', async () => {
    expect((await ok('GET', `/workspaces/${WS}/apis/${ids.api}/adoptable-routes`)).routes).toEqual([]);
    const draft = { ...(await draftOf(ids.api)), adoptedRoutes: { ids: [ids.route], mount: true } };
    const refused = await ok('POST', `/workspaces/${WS}/apis/${ids.api}/validate`, draft);
    expect(refused.errors.map((e) => e.message).join(' ')).toContain('may not be adopted in this workspace');
    // only the routes written for the apis only can be made usable
    expect((await call('PUT', `/workspaces/${WS}/gateway-entities`, { items: [{ type: TYPE, id: ids.plain }] })).status).toBe(400);
    await ok('PUT', `/workspaces/${WS}/gateway-entities`, { items: [{ type: TYPE, id: ids.route }] });
    const offered = await ok('GET', `/workspaces/${WS}/apis/${ids.api}/adoptable-routes`);
    expect(offered.supported).toBe(true);
    expect(offered.routes).toEqual([
      expect.objectContaining({ id: ids.route, api_only: true, usable: true, present: true, adopted_by: null, domains: [`${TEAM_DOMAIN}/users`], targets: ['http://echo:8080'] }),
    ]);
  });

  test('an api of adopted routes only, its context path stripped: served under its base url, with its plans', async () => {
    const draft = await draftOf(ids.api);
    draft.entrypoint.stripContextPath = true;
    draft.adoptedRoutes = { ids: [ids.route], mount: true };
    draft.resources = [];
    draft.backends = [];
    draft.plans = [{ id: `plan_users_${RUN}`, name: 'Default', status: 'published', auth: { kind: 'apikey', config: {} } }];
    const v = await ok('POST', `/workspaces/${WS}/apis/${ids.api}/validate`, draft);
    expect(v.errors).toEqual([]);
    expect(v.warnings.map((w) => w.code)).not.toContain('gateway_too_old');
    await deploy(ids.api, draft, 'adopts the users of the team');
    // on the gateway: the Api names the route, strips its context path
    const entity = await oto.getApi(ids.api);
    expect(entity.strip_context_path).toBe(true);
    expect(entity.external_routes).toMatchObject({ ids: [ids.route], mount: true });
    // a consumer subscribes and calls with the API key of the plan
    const team = await ok('POST', `/workspaces/${WS}/teams`, { name: `Consumers ${RUN}` });
    const app = await ok('POST', `/workspaces/${WS}/applications`, { name: `Consumer ${RUN}`, team_id: team.id });
    const sub = await ok('POST', `/workspaces/${WS}/subscriptions`, { api_id: ids.api, plan_id: `plan_users_${RUN}`, application_id: app.id });
    ids.bearer = (await ok('GET', `/workspaces/${WS}/subscriptions/${sub.id}`)).credentials[0].bearer;
    const answered = await until(async () => {
      const r = await get(API_DOMAIN, '/v1/users/42', ids.bearer);
      return r.status === 200 ? r.json() : null;
    });
    // the backend of the route receives its path, without the context path of the api
    expect(answered?.path).toBe('/users/42');
    // the plans of the api apply: no key, no call
    expect((await get(API_DOMAIN, '/v1/users/42')).status).toBeGreaterThanOrEqual(400);
    expect((await get(API_DOMAIN, '/v1/users/42', `${ids.bearer.slice(0, -4)}0000`)).status).toBe(401);
    // mounted: its own domain is left out
    expect((await get(TEAM_DOMAIN, '/users', ids.bearer)).status).toBe(404);
    // in sync: what the gateway holds is what the product deployed
    const report = await checkApi({ id: ids.api, workspace_id: (await ok('GET', `/workspaces/${WS}/apis/${ids.api}`)).workspace_id, lifecycle: 'published' });
    expect(report.status).toBe('in_sync');
    // the console says it is adopted by this api, not by another one
    const offered = await ok('GET', `/workspaces/${WS}/apis/${ids.api}/adoptable-routes`);
    expect(offered.routes[0].adopted_by).toBe(null);
  });

  test('on its own url: the route answers on its domain, still with the plans of the api', async () => {
    const draft = await draftOf(ids.api);
    draft.adoptedRoutes = { ids: [ids.route], mount: false };
    const v = await ok('POST', `/workspaces/${WS}/apis/${ids.api}/validate`, draft);
    expect(v.warnings.map((w) => w.code)).toContain('adopted_routes_own_urls');
    await deploy(ids.api, draft, 'on its own url');
    const answered = await until(async () => {
      const r = await get(TEAM_DOMAIN, '/users/7', ids.bearer);
      return r.status === 200 ? r.json() : null;
    });
    expect(answered?.path).toBe('/users/7');
    expect((await get(TEAM_DOMAIN, '/users/7')).status).toBeGreaterThanOrEqual(400);
  });

  test('a route is adopted by one api: another api of the workspace naming it is refused', async () => {
    const offered = await ok('GET', `/workspaces/${WS}/apis/${ids.other}/adoptable-routes`);
    expect(offered.routes[0].adopted_by).toMatchObject({ id: ids.api, product: true });
    const draft = { ...(await draftOf(ids.other)), adoptedRoutes: { ids: [ids.route], mount: true } };
    const refused = await ok('POST', `/workspaces/${WS}/apis/${ids.other}/validate`, draft);
    expect(refused.errors.map((e) => e.message).join(' ')).toContain('already adopted by the api');
  });

  test('the api gone, the route is not served any more', async () => {
    await ok('DELETE', `/workspaces/${WS}/apis/${ids.api}`);
    ids.api = null;
    expect(await until(async () => (await get(TEAM_DOMAIN, '/users/7', ids.bearer)).status === 404)).toBe(true);
  });
});
