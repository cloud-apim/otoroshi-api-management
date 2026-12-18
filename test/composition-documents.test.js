// The policy groups, shared resources and dictionaries as declarative documents: written with their published
// versions and without their secrets, applied to another workspace as to another installation — the same version
// numbers, so that an Api pinning one is published there —, applied again without change, a published version that
// does not change, a secret left out that keeps the value of the installation, an id kept when it is free, and a remote
// catalog that carries them before its apis.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';
import YAML from 'yaml';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'composition-documents-test-token';

const { start } = await import('../server/main.js');
const { workOnce } = await import('../server/domain/tasks.js');
const { db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const WS = `compose-${RUN}`;
const WS2 = `composed-${RUN}`;
const WS3 = `cataloged-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const AUTH_MODULES = 'security.otoroshi.io/auth-modules';
const SECRETS = { idp: `idp-secret-${RUN}`, entity: `entity-secret-${RUN}`, header: `Bearer dictionary-${RUN}` };
const GROUP = `Security ${RUN}`;
const IDP = `IdP ${RUN}`;
const ENTITY = `Partners ${RUN}`;
const DICT = `tiers_${RUN}`;
const REMOTE = `remote_${RUN}`;
let server;
let catalogSource;
const ids = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer composition-documents-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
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
const header = (value) => ({ plugin: 'cp:otoroshi.next.plugins.AdditionalHeadersIn', enabled: true, config: { headers: { 'x-security': value } } });
const byKind = (docs, kind) => docs.filter((d) => d.kind === kind);
const named = (docs, kind, name) => docs.find((d) => d.kind === kind && d.metadata.name === name);

beforeAll(async () => {
  server = await start();
  for (const [slug, name] of [[WS, 'Compose'], [WS2, 'Composed'], [WS3, 'Cataloged']]) await ok('POST', '/workspaces', { name: `${name} ${RUN}`, slug });
  // a group of two versions, its draft further
  const group = await ok('POST', w('/policy-groups'), { name: GROUP, plugins: [header('v1')] });
  ids.group = group.id;
  await ok('POST', w(`/policy-groups/${group.id}/publish`), { comment: 'first' });
  await ok('PUT', w(`/policy-groups/${group.id}`), { plugins: [header('v2')] });
  await ok('POST', w(`/policy-groups/${group.id}/publish`), { comment: 'second' });
  await ok('PUT', w(`/policy-groups/${group.id}`), { plugins: [header('draft')] });
  // an authorization server, an entity of the gateway, each with a secret
  ids.idp = (await ok('POST', w('/shared-resources'), { name: IDP, kind: 'authorization-server', content: { issuer: 'https://idp.example', jwksUrl: 'https://idp.example/jwks', clientId: 'gateway', clientSecret: SECRETS.idp } })).id;
  await ok('POST', w(`/shared-resources/${ids.idp}/publish`), { comment: 'v1' });
  const template = await ok('GET', w(`/shared-resources/template?type=${AUTH_MODULES}`));
  ids.entity = (await ok('POST', w('/shared-resources'), { name: ENTITY, kind: 'gateway-entity', type: AUTH_MODULES, content: { ...template, type: 'basic', users: [], clientSecret: SECRETS.entity } })).id;
  await ok('POST', w(`/shared-resources/${ids.entity}/publish`), { comment: 'v1' });
  // a static dictionary, and one read from an url with a token
  await ok('POST', w('/dictionaries'), { name: DICT, description: 'the tiers', source: { kind: 'static' }, entries: { gold: 1000, silver: { limit: 10 } } });
  await ok('POST', w('/dictionaries'), { name: REMOTE, source: { kind: 'url', url: 'http://localhost:9/values.json', everySeconds: 600, headers: { authorization: SECRETS.header } } });
  // an api that pins the group v2 and the authorization server v1
  const api = await ok('POST', w('/apis'), { name: `Harbour ${RUN}`, domain: `harbour-${RUN}.compose.oto.tools` });
  ids.api = api.id;
  const draft = api.draft;
  draft.flows[0].plugins = [...(draft.flows[0].plugins || []), { group: group.id, version: 2 }];
  draft.plans = [{ ...draft.plans[0], status: 'published', validation: 'auto', auth: { kind: 'jwt', config: { clientIdPath: 'sub', sharedResource: { id: ids.idp, version: 1 } } } }];
  await ok('PUT', w(`/apis/${api.id}/draft`), { draft });
  await ok('POST', w(`/apis/${api.id}/publish`), { comment: 'v1' });
});

afterAll(async () => {
  try {
    catalogSource?.stop(true);
    for (const ws of [WS, WS2, WS3]) {
      if ((await call('GET', w('', ws))).status !== 200) continue;
      for (const a of (await call('GET', w('/apis', ws))).body || []) await call('DELETE', w(`/apis/${a.id}`, ws));
      for (const r of (await call('GET', w('/shared-resources', ws))).body || []) await call('DELETE', w(`/shared-resources/${r.id}`, ws));
      for (const d of (await call('GET', w('/dictionaries', ws))).body || []) await call('DELETE', w(`/dictionaries/${d.id}`, ws));
      await drain();
      await call('DELETE', w('', ws));
    }
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the documents', () => {
  test('a workspace writes its dictionaries, shared resources and policy groups in their order of need — their versions, their secrets left out', async () => {
    const docs = await ok('GET', w('/documents'));
    const kinds = docs.map((d) => d.kind).filter((k, i, all) => all.indexOf(k) === i);
    expect(kinds).toEqual(['Workspace', 'Dictionary', 'SharedResource', 'PolicyGroup', 'Api']);
    const group = named(docs, 'PolicyGroup', GROUP);
    expect(group.metadata.id).toBe(ids.group);
    expect(group.spec.plugins[0].config.headers['x-security']).toBe('draft');
    expect(group.spec.versions.map((v) => [v.number, v.plugins[0].config.headers['x-security'], v.comment])).toEqual([[1, 'v1', 'first'], [2, 'v2', 'second']]);
    const idp = named(docs, 'SharedResource', IDP);
    expect(idp.spec).toMatchObject({ kind: 'authorization-server', content: { clientSecret: { $secret: 'omitted' } } });
    expect(idp.spec.versions[0].content.clientSecret).toEqual({ $secret: 'omitted' });
    const entity = named(docs, 'SharedResource', ENTITY);
    expect(entity.spec).toMatchObject({ kind: 'gateway-entity', type: AUTH_MODULES, content: { clientSecret: { $secret: 'omitted' } } });
    expect(named(docs, 'Dictionary', DICT).spec).toEqual({ description: 'the tiers', source: { kind: 'static' }, entries: { gold: 1000, silver: { limit: 10 } } });
    expect(named(docs, 'Dictionary', REMOTE).spec.source).toEqual({ kind: 'url', url: 'http://localhost:9/values.json', everySeconds: 600, headers: { authorization: { $secret: 'omitted' } } });
    for (const s of Object.values(SECRETS)) expect(JSON.stringify(docs)).not.toContain(s);
    // one kind, and each one on its own, the same
    expect((await ok('GET', w('/documents?kind=PolicyGroup'))).map((d) => d.kind)).toEqual(['PolicyGroup']);
    expect(await ok('GET', w(`/policy-groups/${ids.group}/document`))).toEqual(group);
    expect(await ok('GET', w(`/shared-resources/${ids.idp}/document`))).toEqual(idp);
    expect((await call('GET', w('/documents?kind=Nothing'))).status).toBe(400);
  });
});

describe('applied elsewhere', () => {
  test('the same version numbers: an Api pinning them is published; the draft of a group published when asked', async () => {
    const docs = await ok('GET', w('/documents'));
    // in any order: the product applies them in their order of need
    const wanted = [...byKind(docs, 'Api'), ...byKind(docs, 'PolicyGroup'), ...byKind(docs, 'SharedResource'), ...byKind(docs, 'Dictionary')];
    const res = await ok('POST', w('/apply?publish=true', WS2), wanted);
    expect(res.map((r) => r.kind)).toEqual(['Dictionary', 'Dictionary', 'SharedResource', 'SharedResource', 'PolicyGroup', 'Api']);
    const group = res.find((r) => r.kind === 'PolicyGroup');
    // its two versions, then its draft, which differs from v2
    expect(group).toMatchObject({ name: GROUP, action: 'created', versions: [1, 2], published: 3 });
    expect(res.find((r) => r.name === IDP)).toMatchObject({ action: 'created', versions: [1] });
    expect(res.find((r) => r.name === IDP).published).toBeUndefined();
    const api = res.find((r) => r.kind === 'Api');
    expect(api.snapshot).toBe(1);
    // the ids of this installation were taken: new ones
    expect(group.id).not.toBe(ids.group);
    const there = await ok('GET', w(`/policy-groups/${group.id}`, WS2));
    expect(there.versions.map((v) => v.number).sort()).toEqual([1, 2, 3]);
    // the secret left out: empty here
    const idp = (await db`select draft from resources where id = ${res.find((r) => r.name === IDP).id}`)[0];
    expect(idp.draft.clientSecret).toBe('');
    // the entity of the gateway, written there at its version
    const entity = res.find((r) => r.name === ENTITY);
    // written through the queue — which another instance on the same database may have run already
    expect(['pending', 'synced']).toContain((await db`select projection from resources where id = ${entity.id}`)[0].projection.status);
    await drain();
    expect((await ok('GET', w(`/shared-resources/${entity.id}`, WS2))).gateway).toMatchObject({ present: true, version: 1 });
    // the values of the dictionary
    expect((await ok('GET', w(`/dictionaries/${DICT}`, WS2))).entries).toEqual({ gold: 1000, silver: { limit: 10 } });
  });

  test('applied again, nothing changes', async () => {
    const docs = await ok('GET', w('/documents', WS2));
    const res = await ok('POST', w('/apply?publish=true', WS2), docs.filter((d) => ['Dictionary', 'SharedResource', 'PolicyGroup'].includes(d.kind)));
    expect(res.map((r) => [r.name, r.action, r.versions, r.published])).toEqual(res.map((r) => [r.name, 'unchanged', undefined, undefined]));
  });

  test('a published version does not change; another version does', async () => {
    const group = await ok('GET', w(`/policy-groups/${ids.group}/document`));
    const changed = { ...group, spec: { ...group.spec, versions: group.spec.versions.map((v) => (v.number === 1 ? { ...v, plugins: [header('rewritten')] } : v)) } };
    const refused = await call('POST', w('/apply', WS2), changed);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('version 1 of policy group');
    // a version 4 the document adds
    const more = { ...group, spec: { ...group.spec, versions: [...group.spec.versions, { number: 4, plugins: [header('v4')], comment: 'from git' }] } };
    const [res] = await ok('POST', w('/apply', WS2), more);
    expect(res).toMatchObject({ action: 'updated', versions: [4] });
  });

  test('a secret left out keeps the value of the installation; one given is taken', async () => {
    const idp = await ok('GET', w(`/shared-resources/${ids.idp}/document`));
    await ok('POST', w('/apply'), { ...idp, spec: { ...idp.spec, description: 'the corporate one' } });
    const kept = (await db`select draft, description from resources where id = ${ids.idp}`)[0];
    expect([kept.description, kept.draft.clientSecret]).toEqual(['the corporate one', SECRETS.idp]);
    const remote = await ok('GET', w(`/dictionaries/${REMOTE}/document`));
    const [same] = await ok('POST', w('/apply'), remote);
    expect(same.action).toBe('unchanged');
    const [given] = await ok('POST', w('/apply'), { ...remote, spec: { ...remote.spec, source: { ...remote.spec.source, headers: { authorization: 'Bearer another' } } } });
    expect(given.action).toBe('updated');
  });

  test('an id the installation does not have is kept: what names it by its id stays right', async () => {
    const id = `dict_${crypto.randomUUID().replace(/-/g, '')}`;
    const [res] = await ok('POST', w('/apply', WS2), { apiVersion: 'otoroshi-apim.io/v1', kind: 'Dictionary', metadata: { name: `kept_${RUN}`, id }, spec: { source: { kind: 'static' }, entries: { a: 1 } } });
    expect([res.action, res.id]).toEqual(['created', id]);
    // a dictionary is not renamed
    expect((await call('POST', w('/apply', WS2), { apiVersion: 'otoroshi-apim.io/v1', kind: 'Dictionary', metadata: { name: `other_${RUN}`, id }, spec: {} })).status).toBe(400);
  });
});

describe('a remote catalog', () => {
  test('carries them before its apis: previewed, then applied and published', async () => {
    const docs = (await ok('GET', w('/documents'))).filter((d) => d.kind !== 'Workspace' && d.metadata.name !== REMOTE);
    const yaml = docs.map((d) => YAML.stringify(d)).join('---\n');
    catalogSource = Bun.serve({ port: 0, fetch: () => new Response(yaml, { headers: { 'content-type': 'application/yaml' } }) });
    const cat = await ok('POST', w('/catalogs', WS3), { name: `Repo ${RUN}`, kind: 'http', url: `http://localhost:${catalogSource.port}/all.yaml`, mode: 'publish', enabled: false });
    const plan = await ok('POST', w(`/catalogs/${cat.id}/preview`, WS3));
    expect(plan.items.map((i) => [i.kind || 'api', i.action])).toEqual([
      ['dictionary', 'create'],
      ['shared-resource', 'create'],
      ['shared-resource', 'create'],
      ['policy-group', 'create'],
      ['api', 'create'],
    ]);
    const sync = await ok('POST', w(`/catalogs/${cat.id}/sync`, WS3));
    expect(sync.ok).toBe(true);
    expect(sync.items.find((i) => i.kind === 'policy-group')).toMatchObject({ versions: [1, 2], published: 3 });
    expect(sync.items.find((i) => (i.kind || 'api') === 'api').snapshot).toBe(1);
    const again = await ok('POST', w(`/catalogs/${cat.id}/preview`, WS3));
    expect(again.items.map((i) => i.action)).toEqual(['unchanged', 'unchanged', 'unchanged', 'unchanged', 'unchanged']);
  });
});
