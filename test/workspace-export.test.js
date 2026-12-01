// The export of a workspace, whole, and its import: everything it is made of, its secrets sealed with a
// passphrase or left out, its people by their email — moved from one workspace to another of the same
// stack as it would be to another installation, the first one deleted with its people.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'workspace-export-test-token';

const { start } = await import('../server/main.js');
const { workOnce } = await import('../server/domain/tasks.js');

const RUN = Date.now().toString(36);
const WS = `moving-${RUN}`;
const WS2 = `moved-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const PASSPHRASE = `a long passphrase ${RUN}`;
const AUTH_MODULES = 'security.otoroshi.io/auth-modules';
const PRODUCER = { name: 'Pia', email: `pia-${RUN}@moving.test`, password: `pia-${RUN}-secret` };
const CONSUMER = { name: 'Cole', email: `cole-${RUN}@moving.test`, password: `cole-${RUN}-secret` };
const SECRETS = { idp: `idp-secret-${RUN}`, hmac: `hmac-secret-${RUN}`, entity: `entity-secret-${RUN}`, catalog: `Bearer catalog-${RUN}`, dictionary: `Bearer dictionary-${RUN}` };
let server;
const ids = {};
const original = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer workspace-export-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const w = (path, ws = WS) => `/workspaces/${ws}${path}`;
const drain = async () => {
  for (let i = 0; i < 5; i++) await workOnce();
};
// what is the same wherever the workspace lives: no dates, no slug
const VOLATILE = new Set(['exported_at', 'since', 'created_at', 'updated_at', 'draft_updated_at', 'slug_of_workspace']);
function comparable(doc) {
  const strip = (v) => (Array.isArray(v) ? v.map(strip) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !VOLATILE.has(k)).map(([k, x]) => [k, strip(x)])) : v);
  const { workspace, ...rest } = strip(doc);
  const { slug, ...settings } = workspace;
  return { ...rest, workspace: settings };
}
const credentialOf = async (ws, sub) => (await ok('GET', w(`/subscriptions/${sub}`, ws))).credentials[0];

beforeAll(async () => {
  server = await start();
  await ok('POST', '/workspaces', { name: `Moving ${RUN}`, slug: WS });
  await ok('PUT', w(''), { description: 'a workspace about to move', api_domains: [`*.moving-${RUN}.oto.tools`], allow_shared_resources: true });
  await ok('PUT', w('/shared-entity-kinds'), { excluded: ['plugins.otoroshi.io/wasm-plugins'] });
  await ok('PUT', w('/metadata-fields'), { fields: [{ scope: 'plan', key: 'tier', label: 'Tier', type: 'string' }] });
  await ok('POST', w('/members'), { ...PRODUCER, role: 'producer' });
  await ok('POST', w('/members'), { ...CONSUMER, role: 'consumer' });
  ids.team = (await ok('POST', w('/teams'), { name: 'Platform' })).id;
  // the policy groups, shared resources and dictionaries an export used to forget
  const group = await ok('POST', w('/policy-groups'), { name: `Headers ${RUN}`, plugins: [{ plugin: 'cp:otoroshi.next.plugins.AdditionalHeadersIn', enabled: true, config: { headers: { 'x-moved': 'yes' } } }] });
  await ok('POST', w(`/policy-groups/${group.id}/publish`), { comment: 'v1' });
  const idp = await ok('POST', w('/shared-resources'), { name: `IdP ${RUN}`, kind: 'authorization-server', content: { issuer: 'https://idp.example', jwksUrl: 'https://idp.example/jwks', clientId: 'gateway', clientSecret: SECRETS.idp } });
  await ok('POST', w(`/shared-resources/${idp.id}/publish`), { comment: 'v1' });
  const template = await ok('GET', w(`/shared-resources/template?type=${AUTH_MODULES}`));
  ids.entity = (await ok('POST', w('/shared-resources'), { name: `Partners ${RUN}`, kind: 'gateway-entity', type: AUTH_MODULES, content: { ...template, type: 'basic', users: [], clientSecret: SECRETS.entity } })).id;
  await ok('POST', w(`/shared-resources/${ids.entity}/publish`), { comment: 'v1' });
  await ok('POST', w('/dictionaries'), { name: `tiers_${RUN}`, source: { kind: 'static' }, entries: { gold: 1000 } });
  // an api: a jwt plan deriving its verifier from an HMAC secret, and an apikey plan
  const api = await ok('POST', w('/apis'), { name: 'Tides', team_id: ids.team, domain: `tides.moving-${RUN}.oto.tools` });
  ids.api = api.id;
  const draft = api.draft;
  draft.plans = [
    { ...draft.plans[0], status: 'published', validation: 'auto', auth: { kind: 'apikey' } },
    { id: `plan_${RUN}_jwt`, name: 'Tokens', status: 'published', validation: 'auto', auth: { kind: 'jwt', config: { clientIdPath: 'sub', derive: { enabled: true, kind: 'hmac', secret: SECRETS.hmac, issuer: 'https://idp.example' } } } },
  ];
  await ok('PUT', w(`/apis/${api.id}/draft`), { draft });
  await ok('POST', w(`/apis/${api.id}/publish`), { comment: 'v1', deploy: true });
  await drain();
  await ok('POST', w(`/apis/${api.id}/announcements`), { title: 'Tides moves', body: 'the same api, elsewhere', email: false }).catch(() => null);
  ids.app = (await ok('POST', w('/applications'), { name: 'Harbour app', team_id: ids.team })).id;
  ids.sub = (await ok('POST', w('/subscriptions'), { api_id: api.id, plan_id: draft.plans[0].id, application_id: ids.app })).id;
  await drain();
  original.credential = await credentialOf(WS, ids.sub);
  ids.hook = (await ok('POST', w('/webhooks'), { name: 'Ops', url: 'http://localhost:9/hook', types: ['api.published'] })).id;
  original.hookSecret = (await ok('POST', w(`/webhooks/${ids.hook}/secret`))).secret;
  await ok('POST', w('/catalogs'), { name: `Repo ${RUN}`, kind: 'http', url: 'http://localhost:9/catalog.yaml', headers: { authorization: SECRETS.catalog }, mode: 'draft', enabled: false });
});

afterAll(async () => {
  try {
    for (const ws of [WS, WS2]) {
      const exists = await call('GET', w('', ws));
      if (exists.status !== 200) continue;
      for (const a of (await call('GET', w('/apis', ws))).body || []) await call('DELETE', w(`/apis/${a.id}`, ws));
      for (const r of (await call('GET', w('/shared-resources', ws))).body || []) await call('DELETE', w(`/shared-resources/${r.id}`, ws));
      await drain();
      await call('DELETE', w('', ws));
    }
    for (const who of [PRODUCER, CONSUMER]) {
      const u = (await call('GET', `/users?q=${encodeURIComponent(who.email)}`)).body?.items?.[0];
      if (u) await call('DELETE', `/users/${u.id}`);
    }
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the export of a workspace', () => {
  test('everything it is made of — but what it recorded about what happened', async () => {
    const doc = await ok('GET', w('/export'));
    original.plain = doc;
    expect(doc).toMatchObject({ kind: 'otoroshi-apim.io/WorkspaceExport', version: 2, secrets: null });
    expect(doc.workspace).toMatchObject({ description: 'a workspace about to move', api_domains: [`*.moving-${RUN}.oto.tools`], excluded_entity_types: ['plugins.otoroshi.io/wasm-plugins'], allow_shared_resources: true });
    expect(doc.metadata_fields.map((f) => f.key)).toContain('tier');
    expect(doc.members.map((m) => [m.email, m.role])).toEqual(expect.arrayContaining([[PRODUCER.email, 'producer'], [CONSUMER.email, 'consumer']]));
    expect(doc.policy_groups[0].versions.map((v) => v.number)).toEqual([1]);
    expect(doc.shared_resources.map((r) => [r.kind, r.versions.length]).sort()).toEqual([['authorization-server', 1], ['gateway-entity', 1]]);
    expect(doc.dictionaries[0].entries).toEqual({ gold: 1000 });
    expect(doc.apis[0].snapshots.map((s) => s.number)).toEqual([1]);
    expect(doc.applications[0].credentials).toHaveLength(1);
    expect(doc.webhooks[0]).toMatchObject({ name: 'Ops', types: ['api.published'] });
    expect(doc.catalogs[0]).toMatchObject({ name: `Repo ${RUN}`, enabled: false });
    for (const left of ['audit', 'audit_events', 'notifications', 'deployments', 'drift_reports']) expect(doc[left]).toBeUndefined();
    // no password, ever
    expect(JSON.stringify(doc)).not.toContain('password_hash');
  });

  test('its secrets left out, or sealed with a passphrase — never in clear', async () => {
    const plain = JSON.stringify(original.plain);
    for (const s of [...Object.values(SECRETS), original.credential.client_secret, original.hookSecret]) expect(plain).not.toContain(s);
    expect(plain).not.toContain('enc:v1:');
    expect(original.plain.applications[0].credentials[0].client_secret).toEqual({ $secret: 'omitted' });
    expect(original.plain.webhooks[0].secret).toEqual({ $secret: 'omitted' });
    expect(original.plain.catalogs[0].headers.authorization).toEqual({ $secret: 'omitted' });
    expect(original.plain.apis[0].draft.plans.find((p) => p.name === 'Tokens').auth.config.derive.secret).toEqual({ $secret: 'omitted' });
    expect(original.plain.shared_resources.find((r) => r.kind === 'gateway-entity').draft.clientSecret).toEqual({ $secret: 'omitted' });
    expect((await call('POST', w('/export'), { passphrase: 'short' })).status).toBe(400);
    const sealed = await ok('POST', w('/export'), { passphrase: PASSPHRASE });
    original.sealed = sealed;
    expect(sealed.secrets).toMatchObject({ kdf: 'scrypt' });
    const text = JSON.stringify(sealed);
    for (const s of [...Object.values(SECRETS), original.credential.client_secret, original.hookSecret]) expect(text).not.toContain(s);
    expect(sealed.webhooks[0].secret.$secret).not.toBe('omitted');
  });

  test('imported again where it came from: nothing doubles, the secrets left out keep their values', async () => {
    const r = await ok('POST', w('/import'), original.plain);
    expect(r.imported).toMatchObject({ apis: 1, policy_groups: 1, shared_resources: 2, credentials: 1 });
    expect(r.accounts_created).toEqual([]);
    expect((await credentialOf(WS, ids.sub)).client_secret).toBe(original.credential.client_secret);
    expect((await ok('POST', w(`/webhooks/${ids.hook}/secret`))).secret).toBe(original.hookSecret);
    expect(comparable(await ok('GET', w('/export')))).toEqual(comparable(original.plain));
  });

  test('never into another workspace of the same installation, nor sealed without its passphrase', async () => {
    await ok('POST', '/workspaces', { name: `Moved ${RUN}`, slug: WS2 });
    const elsewhere = await call('POST', w('/import', WS2), original.plain);
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.body.error).toContain(`belongs to the workspace ${WS}`);
    expect((await call('POST', w('/import'), { document: original.sealed })).status).toBe(400);
    expect((await call('POST', w('/import'), { document: original.sealed, passphrase: 'not the passphrase at all' })).body.error).toContain('the passphrase does not open');
  });
});

describe('a workspace moved elsewhere', () => {
  test('its first home and its people gone, imported with its passphrase: the same workspace, its people back without a password', async () => {
    for (const a of (await ok('GET', w('/apis'))).map((x) => x.id)) await ok('DELETE', w(`/apis/${a}`));
    for (const r of await ok('GET', w('/shared-resources'))) await call('DELETE', w(`/shared-resources/${r.id}`));
    await drain();
    await ok('DELETE', w(''));
    for (const who of [PRODUCER, CONSUMER]) {
      const u = (await ok('GET', `/users?q=${encodeURIComponent(who.email)}`)).items[0];
      await ok('DELETE', `/users/${u.id}`);
    }
    const r = await ok('POST', w('/import', WS2), { document: original.sealed, passphrase: PASSPHRASE });
    expect(r.accounts_created.sort()).toEqual([PRODUCER.email, CONSUMER.email].sort());
    expect(r.to_write_to_the_gateway).toEqual({ shared_entities: [`Partners ${RUN}`], dictionaries: [`tiers_${RUN}`] });
    expect(r.catalogs_disabled).toEqual([`Repo ${RUN}`]);
    // the same content, the same secrets
    expect(comparable(await ok('GET', w('/export', WS2)))).toEqual(comparable(original.plain));
    expect((await credentialOf(WS2, ids.sub)).client_secret).toBe(original.credential.client_secret);
    expect((await ok('POST', w(`/webhooks/${ids.hook}/secret`, WS2))).secret).toBe(original.hookSecret);
    const resources = await ok('GET', w('/shared-resources', WS2));
    expect(resources.find((x) => x.kind === 'authorization-server').draft.clientSecret).toBe(SECRETS.idp);
    const entity = await ok('GET', w(`/shared-resources/${ids.entity}`, WS2));
    expect(entity.draft.clientSecret).toBe(SECRETS.entity);
    expect(entity.projection).toMatchObject({ status: 'imported', version: 1 });
    const api = await ok('GET', w(`/apis/${ids.api}`, WS2));
    expect(api.draft.plans.find((p) => p.name === 'Tokens').auth.config.derive.secret).toBe(SECRETS.hmac);
    // its people: accounts without a password, their roles back
    const login = await fetch(`${ROOT}/backoffice/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: PRODUCER.email, password: PRODUCER.password }) });
    expect(login.status).toBe(401);
    const members = await ok('GET', w('/members?side=console', WS2));
    expect(members.find((m) => m.email === PRODUCER.email)?.role).toBe('producer');
    // written to the gateway on demand
    await ok('POST', w(`/shared-resources/${ids.entity}/project`, WS2));
    await drain();
    expect((await ok('GET', w(`/shared-resources/${ids.entity}`, WS2))).projection.status).toBe('synced');
  });
});
