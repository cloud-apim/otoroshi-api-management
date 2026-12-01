// The shared entities of a workspace, against the gateway of the stack: any kind of entity the gateway
// declares — but those the product excludes, and those the administrators of the workspace exclude —,
// written as the gateway reads it, written to the gateway when published, usable by the plugins and the
// plans of its workspace and of no other, deleted from the gateway with it once nothing references it.
// And the plans picking what they reference among the entities usable in the workspace.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(30000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'shared-entities-test-token';

const { start } = await import('../server/main.js');
const { otoroshi } = await import('../server/otoroshi/client.js');
const { workOnce } = await import('../server/domain/tasks.js');

const RUN = Date.now().toString(36);
const WS = `shared-${RUN}`;
const WS2 = `shared2-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const AUTH_MODULES = 'security.otoroshi.io/auth-modules';
const CERTIFICATES = 'pki.otoroshi.io/certificates';
const AUTH = 'cp:otoroshi.next.plugins.AuthModule';
const PRODUCER = { name: 'Petra', email: `petra-${RUN}@shared.test`, password: `petra-${RUN}-secret` };
let server;
const ids = {};

async function call(method, path, body, token = 'shared-entities-test-token') {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body, token) {
  const r = await call(method, path, body, token);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const w = (path, ws = WS) => `/workspaces/${ws}${path}`;
const onGateway = (type, id) => otoroshi('GET', `/apis/${type.split('/')[0]}/v1/${type.split('/')[1]}/${id}`).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
const flowWith = (module) => [{ id: 'f', name: 'secured', plugins: module ? [{ plugin: AUTH, enabled: true, config: { module, pass_with_apikey: false } }] : [] }];
const draftWith = ({ module = null, plans } = {}) => ({
  entrypoint: { domain: `shared-${RUN}.oto.tools`, contextPath: '/' },
  backends: [{ id: 'b', name: 'main', targets: [{ hostname: 'echo', port: 8080 }] }],
  flows: flowWith(module),
  resources: [{ id: 'r', name: 'all', path: '/', methods: [], backendId: 'b', flowId: 'f' }],
  plans: plans || [{ id: `plan_${RUN}_free`, name: 'Free', status: 'published', validation: 'auto', auth: { kind: 'keyless' } }],
});
const errorsOf = async (draft, ws = WS, api = ids.api) => (await ok('POST', w(`/apis/${api}/validate`, ws), draft)).errors.map((e) => e.message);
// what the queue would run: the projections a publication queued
const drain = async () => {
  for (let i = 0; i < 5; i++) await workOnce();
};

async function tokenOf(who) {
  const login = await fetch(`${ROOT}/backoffice/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: who.email, password: who.password }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const res = await fetch(`${ROOT}/backoffice/api/me/tokens`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'shared entities test' }) });
  return (await res.json()).token;
}

beforeAll(async () => {
  server = await start();
  await ok('POST', '/workspaces', { name: `Shared ${RUN}`, slug: WS });
  await ok('POST', '/workspaces', { name: `Shared two ${RUN}`, slug: WS2 });
  ids.team = (await ok('POST', w('/teams'), { name: 'Platform' })).id;
  ids.api = (await ok('POST', w('/apis'), { name: 'Partners', team_id: ids.team, domain: `shared-${RUN}.oto.tools` })).id;
  ids.team2 = (await ok('POST', w('/teams', WS2), { name: 'Others' })).id;
  ids.api2 = (await ok('POST', w('/apis', WS2), { name: 'Elsewhere', team_id: ids.team2, domain: `shared2-${RUN}.oto.tools` })).id;
  await ok('POST', w('/members'), { ...PRODUCER, role: 'producer' });
  ids.producer = await tokenOf(PRODUCER);
});

afterAll(async () => {
  try {
    for (const ws of [WS, WS2]) {
      for (const a of (await call('GET', w('/apis', ws))).body || []) await call('DELETE', w(`/apis/${a.id}`, ws));
      for (const g of (await call('GET', w('/policy-groups', ws))).body || []) await call('DELETE', w(`/policy-groups/${g.id}`, ws));
      for (const r of (await call('GET', w('/shared-resources', ws))).body || []) await call('DELETE', w(`/shared-resources/${r.id}`, ws));
      await drain();
      await call('DELETE', w('', ws));
    }
    const u = (await call('GET', `/users?q=${encodeURIComponent(PRODUCER.email)}`)).body?.items?.[0];
    if (u) await call('DELETE', `/users/${u.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the kinds a workspace may create', () => {
  test('every kind the gateway declares, but the product’s own, those that administer the gateway, and the remote catalogs', async () => {
    const kinds = await ok('GET', w('/shared-entity-kinds'));
    const of = (type) => kinds.find((k) => k.type === type)?.excluded;
    expect(of(AUTH_MODULES)).toBeNull();
    expect(of('plugins.otoroshi.io/wasm-plugins')).toBeNull();
    expect(of('proxy.otoroshi.io/routes')).toBe('product');
    expect(of('apim.otoroshi.io/apikeys')).toBe('product');
    expect(of('catalogs.otoroshi.io/remote-catalogs')).toBe('product');
    expect(of('plugins.otoroshi.io/scripts')).toBe('gateway');
    expect(of('security.otoroshi.io/admins')).toBe('gateway');
    expect((await call('POST', w('/shared-resources'), { name: 'A route', kind: 'gateway-entity', type: 'proxy.otoroshi.io/routes' })).status).toBe(400);
    expect((await call('GET', w('/shared-resources/template?type=catalogs.otoroshi.io/remote-catalogs'))).status).toBe(400);
  });

  test('the administrators of a workspace exclude others; a producer does not', async () => {
    const wasm = 'plugins.otoroshi.io/wasm-plugins';
    expect((await call('PUT', w('/shared-entity-kinds'), { excluded: [wasm] }, ids.producer)).status).toBe(403);
    expect((await call('PUT', w('/shared-entity-kinds'), { excluded: ['nowhere.example.com/things'] })).status).toBe(400);
    const kinds = await ok('PUT', w('/shared-entity-kinds'), { excluded: [wasm, 'proxy.otoroshi.io/routes'] });
    expect(kinds.find((k) => k.type === wasm).excluded).toBe('workspace');
    // the product's stays the product's
    expect(kinds.find((k) => k.type === 'proxy.otoroshi.io/routes').excluded).toBe('product');
    const refused = await call('POST', w('/shared-resources'), { name: 'A plugin', kind: 'gateway-entity', type: wasm }, ids.producer);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain('the administrators of this workspace exclude this kind');
    // another workspace: its own list
    expect((await ok('GET', w('/shared-entity-kinds', WS2))).find((k) => k.type === wasm).excluded).toBeNull();
    await ok('PUT', w('/shared-entity-kinds'), { excluded: [] });
  });
});

describe('a shared entity', () => {
  test('made by a producer from the template of the gateway: nothing on the gateway before it is published', async () => {
    const template = await ok('GET', w(`/shared-resources/template?type=${AUTH_MODULES}`), null, ids.producer);
    expect(template.id).toBeUndefined();
    expect(template.type).toBeTruthy();
    const r = await ok('POST', w('/shared-resources'), { name: `Partners ${RUN}`, kind: 'gateway-entity', type: AUTH_MODULES, content: { ...template, type: 'basic', name: `Partners ${RUN}`, users: [], id: 'ignored' } }, ids.producer);
    ids.entity = r.id;
    expect(r).toMatchObject({ kind: 'gateway-entity', entity_type: AUTH_MODULES });
    expect(r.draft.id).toBeUndefined();
    const read = await ok('GET', w(`/shared-resources/${r.id}`));
    expect(read).toMatchObject({ entity_kind: 'AuthModule', gateway: null, usage: [] });
    expect(await onGateway(AUTH_MODULES, r.id)).toBeNull();
    // nothing given: the template, named after the resource
    const bare = await ok('POST', w('/shared-resources'), { name: `Bare ${RUN}`, kind: 'gateway-entity', type: AUTH_MODULES });
    expect(bare.draft.name).toBe(`Bare ${RUN}`);
    await ok('DELETE', w(`/shared-resources/${bare.id}`));
  });

  test('published: written to the gateway at once, under its id, marked as the product’s', async () => {
    const v = await ok('POST', w(`/shared-resources/${ids.entity}/publish`), { comment: 'v1' }, ids.producer);
    expect(v.number).toBe(1);
    await drain();
    const e = await onGateway(AUTH_MODULES, ids.entity);
    expect(e).toMatchObject({ id: ids.entity, name: `Partners ${RUN}`, type: 'basic' });
    expect(e.metadata).toMatchObject({ created_by: 'external=otoroshi-api-management', apim_workspace: WS, apim_resource_id: ids.entity, apim_resource_version: '1' });
    const read = await ok('GET', w(`/shared-resources/${ids.entity}`));
    expect(read.projection).toMatchObject({ status: 'synced', version: 1 });
    expect(read.gateway).toMatchObject({ reachable: true, present: true, version: 1 });
    // a new version: what references it sees the change
    await ok('PUT', w(`/shared-resources/${ids.entity}`), { content: { ...read.draft, name: `Partners ${RUN}`, desc: 'the partners, v2' } });
    await ok('POST', w(`/shared-resources/${ids.entity}/publish`), { comment: 'v2' });
    await drain();
    expect(await onGateway(AUTH_MODULES, ids.entity)).toMatchObject({ desc: 'the partners, v2', metadata: { apim_resource_version: '2' } });
    // not pinned: nothing to upgrade
    expect((await call('POST', w(`/shared-resources/${ids.entity}/upgrade`), {})).status).toBe(400);
  });

  test('deleted on the gateway: said, and written again on demand', async () => {
    await otoroshi('DELETE', `/apis/security.otoroshi.io/v1/auth-modules/${ids.entity}`);
    expect((await ok('GET', w(`/shared-resources/${ids.entity}`))).gateway).toMatchObject({ reachable: true, present: false });
    await ok('POST', w(`/shared-resources/${ids.entity}/project`), null, ids.producer);
    await drain();
    expect(await onGateway(AUTH_MODULES, ids.entity)).toMatchObject({ id: ids.entity, metadata: { apim_resource_version: '2' } });
  });

  test('usable in its workspace — offered by the forms, accepted by the validation —, in no other', async () => {
    const usable = (await ok('GET', w('/gateway-entities'))).usable.find((u) => u.id === ids.entity);
    expect(usable).toMatchObject({ type: AUTH_MODULES, scope: 'shared', name: `Partners ${RUN}`, attributes: { type: 'basic' } });
    const options = (await ok('GET', w(`/gateway-entities/options?from=${encodeURIComponent('/bo/api/proxy/api/auths?types=basic')}`), null, ids.producer)).options;
    expect(options.find((o) => o.id === ids.entity)).toMatchObject({ scope: 'shared', present: true });
    expect((await errorsOf(draftWith({ module: ids.entity }))).filter((m) => m.includes('Authentication'))).toEqual([]);
    expect(await errorsOf(draftWith({ module: ids.entity }), WS2, ids.api2)).toContain(`flow "secured": Authentication references the AuthModule ${ids.entity}, which this workspace may not use — make it usable in Workspace settings › Gateway entities`);
    // never a candidate to choose elsewhere: the product's own
    const candidates = await ok('GET', w(`/gateway-entities/candidates?type=${AUTH_MODULES}`, WS2));
    expect(candidates.some((c) => c.id === ids.entity)).toBe(false);
  });

  test('not deleted while an API or a policy group references it; then gone from the gateway with it', async () => {
    await ok('PUT', w(`/apis/${ids.api}/draft`), draftWith({ module: ids.entity }));
    const group = await ok('POST', w('/policy-groups'), { name: `Guard ${RUN}`, plugins: [{ plugin: AUTH, enabled: true, config: { module: ids.entity } }] });
    const read = await ok('GET', w(`/shared-resources/${ids.entity}`));
    expect(read.usage.map((u) => [u.kind, u.id]).sort()).toEqual([['api', ids.api], ['policy-group', group.id]].sort());
    const refused = await call('DELETE', w(`/shared-resources/${ids.entity}`));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain('still used by');
    await ok('PUT', w(`/apis/${ids.api}/draft`), draftWith());
    await ok('DELETE', w(`/policy-groups/${group.id}`));
    await ok('DELETE', w(`/shared-resources/${ids.entity}`));
    await drain();
    expect(await onGateway(AUTH_MODULES, ids.entity)).toBeNull();
    expect((await ok('GET', w('/gateway-entities'))).usable.some((u) => u.id === ids.entity)).toBe(false);
  });
});

describe('the plans pick what they reference among the usable entities', () => {
  const plan = (kind, config) => ({ id: `plan_${RUN}_${kind}`, name: `By ${kind}`, status: 'published', validation: 'auto', auth: { kind, config } });

  test('a JWT verifier, an auth module, a key pair, a CA: usable in the workspace, or a draft error', async () => {
    const errors = await errorsOf(
      draftWith({
        plans: [
          plan('jwt', { verifier: `nowhere_${RUN}` }),
          plan('oauth2-remote', { verifier: `nowhere_${RUN}`, audiences: ['partners'] }),
          plan('oauth2-local', { defaultKeyPair: 'otoroshi-root-ca' }),
          plan('mtls', { trustedCaRefs: ['otoroshi-intermediate-ca'], clientIdField: 'CN' }),
        ],
      })
    );
    expect(errors).toContain(`plan "By jwt" references the JwtVerifier nowhere_${RUN}, which this workspace may not use — make it usable in Workspace settings › Gateway entities`);
    expect(errors).toContain(`plan "By oauth2-remote" references the AuthModule nowhere_${RUN}, which this workspace may not use — make it usable in Workspace settings › Gateway entities`);
    expect(errors).toContain('plan "By oauth2-local" references the Certificate otoroshi-root-ca, which this workspace may not use — make it usable in Workspace settings › Gateway entities');
    expect(errors).toContain('plan "By mtls" references the Certificate otoroshi-intermediate-ca, which this workspace may not use — make it usable in Workspace settings › Gateway entities');
    // the key pair of the gateway, always
    expect((await errorsOf(draftWith({ plans: [plan('oauth2-local', { defaultKeyPair: 'otoroshi-jwt-signing' })] }))).filter((m) => m.includes('By oauth2-local'))).toEqual([]);
  });

  test('offered by kind: the CAs and the key pairs among the usable certificates; a referenced CA projected with the plan', async () => {
    // the kinds the plans reference are made usable, though no plugin references them
    expect((await ok('GET', w('/gateway-entities'))).types.find((t) => t.type === 'security.otoroshi.io/jwt-verifiers')?.plugins).toContain('jwt plans');
    await ok('PUT', w('/gateway-entities'), { items: [{ type: CERTIFICATES, id: 'otoroshi-intermediate-ca' }, { type: CERTIFICATES, id: 'otoroshi-jwt-signing' }] });
    const refs = await ok('GET', w('/gateway-references'), null, ids.producer);
    expect(refs.cas.map((c) => c.id)).toEqual(['otoroshi-intermediate-ca']);
    expect(refs.keyPairs.map((c) => c.id)).toEqual(['otoroshi-jwt-signing']);
    expect(refs).toMatchObject({ jwtVerifiers: [], authModules: [], defaultKeyPair: 'otoroshi-jwt-signing' });
    const mtls = plan('mtls', { trustedCaRefs: ['otoroshi-intermediate-ca'], clientIdField: 'CN' });
    await ok('PUT', w(`/apis/${ids.api}/draft`), draftWith({ plans: [mtls] }));
    expect((await errorsOf(draftWith({ plans: [mtls] }))).filter((m) => m.includes('By mtls'))).toEqual([]);
    await ok('POST', w(`/apis/${ids.api}/publish`), { comment: 'mtls', deploy: true });
    await drain();
    const projected = await otoroshi('GET', `/apis/apis.otoroshi.io/v1/apis/${ids.api}`);
    expect(projected.plans.find((p) => p.id === mtls.id).access_mode_configuration.trusted_ca_refs).toEqual(['otoroshi-intermediate-ca']);
  });
});

describe('whether a workspace creates shared resources', () => {
  test('its administrators decide; off, none is created, the ones it has keep working', async () => {
    const r = await ok('POST', w('/shared-resources'), { name: `Kept ${RUN}`, kind: 'gateway-entity', type: AUTH_MODULES });
    expect((await call('PUT', w(''), { allow_shared_resources: false }, ids.producer)).status).toBe(403);
    expect((await call('PUT', w(''), { allow_shared_resources: 'no' })).status).toBe(400);
    expect((await ok('PUT', w(''), { allow_shared_resources: false })).allow_shared_resources).toBe(false);
    for (const body of [{ name: 'Another', kind: 'gateway-entity', type: AUTH_MODULES }, { name: 'An IdP', kind: 'authorization-server' }]) {
      const refused = await call('POST', w('/shared-resources'), body, ids.producer);
      expect(refused.status).toBe(400);
      expect(refused.body.error).toContain('this workspace does not allow creating shared resources');
    }
    // the one it has: published, written to the gateway, deleted
    await ok('POST', w(`/shared-resources/${r.id}/publish`), { comment: 'v1' }, ids.producer);
    await drain();
    expect(await onGateway(AUTH_MODULES, r.id)).toMatchObject({ id: r.id });
    // another workspace: its own say
    expect((await call('POST', w('/shared-resources', WS2), { name: `Elsewhere ${RUN}`, kind: 'authorization-server' })).status).toBe(200);
    await ok('PUT', w(''), { allow_shared_resources: true });
    await ok('DELETE', w(`/shared-resources/${r.id}`));
    await drain();
    expect(await onGateway(AUTH_MODULES, r.id)).toBeNull();
  });
});
