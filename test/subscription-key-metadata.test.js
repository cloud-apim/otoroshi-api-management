// The metadata of the subscriptions, on the keys of the gateway: the fields of the workspace, of the
// API and of the plan merged, values written in hard, and the fields given a name on the key landing in
// the metadata of the ApiSubscription — which Otoroshi copies on the key it mints. A change of what
// lands there synchronises the subscriptions with keys again; a hand on the gateway is a drift.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'key-metadata-test-token';

const { start } = await import('../server/main.js');
const { otoroshi } = await import('../server/otoroshi/client.js');
const { workOnce } = await import('../server/domain/tasks.js');
const { checkSubscription } = await import('../server/otoroshi/drift.js');
const { db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const WS = `keymeta-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const SUBS = '/apis/apis.otoroshi.io/v1/apisubscriptions';
let server;
const ids = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer key-metadata-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const w = (path) => `/workspaces/${WS}${path}`;
const drain = async () => {
  for (let i = 0; i < 6; i++) await workOnce();
};
const WS_FIELDS = (partner = 'acme') => [
  { scope: 'subscription', key: 'tier', label: 'Tier', type: 'enum', options: ['gold', 'silver'], portal: true, key_name: 'tier' },
  { scope: 'subscription', key: 'contract', label: 'Contract', type: 'string' },
  { scope: 'subscription', key: 'partner', label: 'Partner', type: 'string', value: partner, key_name: 'partner' },
];
const keyOf = async (sub) => {
  const s = await ok('GET', w(`/subscriptions/${sub}`));
  return s.credentials[0] ? otoroshi('GET', `/api/apikeys/${s.credentials[0].client_id}`) : null;
};
// a condition on the gateway, met once it rebuilt the keys
async function until(fn, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await fn().catch(() => false)) return true;
    await Bun.sleep(500);
  }
  return false;
}

beforeAll(async () => {
  server = await start();
  await ok('POST', '/workspaces', { name: `Key metadata ${RUN}`, slug: WS });
  await ok('PUT', w('/metadata-fields'), { fields: WS_FIELDS() });
  ids.team = (await ok('POST', w('/teams'), { name: 'Platform' })).id;
  const api = await ok('POST', w('/apis'), { name: 'Tides', team_id: ids.team, domain: `tides-${RUN}.oto.tools` });
  ids.api = api.id;
  const draft = api.draft;
  draft.subscriptionFields = [{ key: 'region', label: 'Region', type: 'string', required: true, portal: true, key_name: 'region' }];
  draft.plans = [
    { id: `plan_${RUN}_free`, name: 'Free', status: 'published', validation: 'auto', auth: { kind: 'apikey' } },
    { id: `plan_${RUN}_gold`, name: 'Gold', status: 'published', validation: 'auto', auth: { kind: 'apikey' }, subscriptionFields: [{ key: 'tier', label: 'Tier', type: 'enum', options: ['gold'], value: 'gold', key_name: 'tier' }] },
  ];
  ids.free = draft.plans[0].id;
  ids.gold = draft.plans[1].id;
  await ok('PUT', w(`/apis/${api.id}/draft`), { draft });
  await ok('POST', w(`/apis/${api.id}/publish`), { comment: 'v1', deploy: true });
  await drain();
  ids.app = (await ok('POST', w('/applications'), { name: 'Harbour', team_id: ids.team })).id;
  ids.app2 = (await ok('POST', w('/applications'), { name: 'Lighthouse', team_id: ids.team })).id;
});

afterAll(async () => {
  try {
    for (const a of (await call('GET', w('/apis'))).body || []) await call('DELETE', w(`/apis/${a.id}`));
    await drain();
    await call('DELETE', w(''));
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the fields of the subscriptions of a plan', () => {
  test('the workspace’s, the API’s and the plan’s merged; one written in hard is not asked', async () => {
    const free = await ok('POST', w('/subscriptions'), { api_id: ids.api, plan_id: ids.free, application_id: ids.app, metadata: { region: 'eu', tier: 'silver', contract: 'C-1' } });
    ids.subFree = free.id;
    expect(free.metadata).toEqual({ region: 'eu', tier: 'silver', contract: 'C-1' });
    // the api's field is required, by every plan
    const refused = await call('POST', w('/subscriptions'), { api_id: ids.api, plan_id: ids.gold, application_id: ids.app2, metadata: {} });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain('Region is required');
    // written in hard on the plan: what a requester gives is not kept
    const gold = await ok('POST', w('/subscriptions'), { api_id: ids.api, plan_id: ids.gold, application_id: ids.app2, metadata: { region: 'us', tier: 'silver' } });
    ids.subGold = gold.id;
    expect(gold.metadata).toEqual({ region: 'us' });
    const detail = await ok('GET', w(`/subscriptions/${gold.id}`));
    expect(detail.metadata_fields.map((f) => [f.key, f.origin, f.overrides || null])).toEqual([
      ['tier', 'plan', 'workspace'],
      ['contract', 'workspace', null],
      ['partner', 'workspace', null],
      ['region', 'api', null],
    ]);
    expect(detail.key_metadata).toEqual({ tier: 'gold', partner: 'acme', region: 'us' });
    // the request form of the portal, plan by plan: what is asked, not what is written in hard
    const asked = async (plan) => (await fetch(`${ROOT}/${WS}/front/api/metadata-fields?api=${ids.api}&plan=${plan}`).then((r) => r.json())).map((f) => f.key);
    expect(await asked(ids.free)).toEqual(['tier', 'region']);
    expect(await asked(ids.gold)).toEqual(['region']);
  });

  test('on the keys of the gateway: in the metadata of the subscription, copied by Otoroshi on its key', async () => {
    await drain();
    const sub = await otoroshi('GET', `${SUBS}/${ids.subGold}`);
    expect(sub.metadata).toMatchObject({ tier: 'gold', partner: 'acme', region: 'us', apim_subscription_id: ids.subGold });
    const key = await keyOf(ids.subGold);
    expect(key.metadata).toMatchObject({ tier: 'gold', partner: 'acme', region: 'us' });
    // a field without a name on the key stays in the product
    expect((await keyOf(ids.subFree)).metadata).toMatchObject({ tier: 'silver', partner: 'acme', region: 'eu' });
    expect((await keyOf(ids.subFree)).metadata.contract).toBeUndefined();
  });
});

describe('the keys follow', () => {
  test('a subscription’s metadata on its key changed: said by a dry run, its key rebuilt', async () => {
    const dry = await ok('PUT', w(`/subscriptions/${ids.subFree}/metadata?dry_run=true`), { tier: 'gold' });
    expect(dry).toMatchObject({ dry_run: true, resync: true, key_metadata: { before: { tier: 'silver' }, after: { tier: 'gold' } } });
    expect((await ok('PUT', w(`/subscriptions/${ids.subFree}/metadata?dry_run=true`), { contract: 'C-2' })).resync).toBe(false);
    expect((await ok('PUT', w(`/subscriptions/${ids.subFree}/metadata`), { tier: 'gold' })).resync).toBe(true);
    await drain();
    expect((await keyOf(ids.subFree)).metadata.tier).toBe('gold');
  });

  test('metadata given by hand, outside its fields: on its key, after its fields and the product’s; removed, its key loses them', async () => {
    const dry = await ok('PUT', w(`/subscriptions/${ids.subGold}/own-metadata?dry_run=true`), { tenant: 'acme-eu', seats: 12 });
    expect(dry).toMatchObject({ dry_run: true, resync: true, key_metadata: { after: { tenant: 'acme-eu', seats: '12', tier: 'gold' } } });
    // a name a field puts on its keys, or the product, is theirs
    expect((await call('PUT', w(`/subscriptions/${ids.subGold}/own-metadata`), { tier: 'platinum' })).status).toBe(400);
    expect((await call('PUT', w(`/subscriptions/${ids.subGold}/own-metadata`), { apim_subscription_id: 'other' })).status).toBe(400);
    const saved = await ok('PUT', w(`/subscriptions/${ids.subGold}/own-metadata`), { tenant: 'acme-eu', seats: 12 });
    expect(saved).toMatchObject({ resync: true, own_metadata: { tenant: 'acme-eu', seats: '12' } });
    await drain();
    expect((await otoroshi('GET', `${SUBS}/${ids.subGold}`)).metadata).toMatchObject({ tenant: 'acme-eu', seats: '12', tier: 'gold', apim_subscription_id: ids.subGold });
    expect(await until(async () => (await keyOf(ids.subGold)).metadata.tenant === 'acme-eu')).toBe(true);
    expect((await ok('GET', w(`/subscriptions/${ids.subGold}`))).key_metadata).toMatchObject({ tenant: 'acme-eu', seats: '12' });
    // the same again: nothing to synchronise
    expect((await ok('PUT', w(`/subscriptions/${ids.subGold}/own-metadata?dry_run=true`), { seats: '12', tenant: 'acme-eu' })).resync).toBe(false);
    // one removed: its key loses it, keeps the other
    await ok('PUT', w(`/subscriptions/${ids.subGold}/own-metadata`), { tenant: 'acme-eu' });
    await drain();
    expect(await until(async () => (await keyOf(ids.subGold)).metadata.seats === undefined)).toBe(true);
    expect((await keyOf(ids.subGold)).metadata.tenant).toBe('acme-eu');
    const audit = await ok('GET', w(`/audit?entity=${ids.subGold}`));
    expect((audit.items || audit).map((a) => a.action)).toContain('subscription.own_metadata');
  });

  test('the workspace changes what it writes in hard: said by a dry run, every subscription with keys synchronised again', async () => {
    const dry = await ok('PUT', w('/metadata-fields?dry_run=true'), { fields: WS_FIELDS('acme-corp') });
    expect(dry).toEqual({ dry_run: true, keys_change: true, subscriptions: 2 });
    expect(await ok('PUT', w('/metadata-fields?dry_run=true'), { fields: WS_FIELDS().map((f) => ({ ...f, help: 'only the help' })) })).toEqual({ dry_run: true, keys_change: false, subscriptions: 0 });
    await ok('PUT', w('/metadata-fields'), { fields: WS_FIELDS('acme-corp') });
    await drain();
    expect((await keyOf(ids.subGold)).metadata.partner).toBe('acme-corp');
    expect((await keyOf(ids.subFree)).metadata.partner).toBe('acme-corp');
  });

  test('a plan gives its field another name on the key: the deployment says which keys change, and rebuilds them', async () => {
    const api = await ok('GET', w(`/apis/${ids.api}`));
    const draft = api.draft;
    draft.plans = draft.plans.map((p) => (p.id === ids.gold ? { ...p, subscriptionFields: [{ ...p.subscriptionFields[0], key_name: 'level' }] } : p));
    await ok('PUT', w(`/apis/${ids.api}/draft`), { draft });
    expect(await ok('GET', w(`/apis/${ids.api}/keys-impact`))).toEqual({ plans: [ids.gold], subscriptions: 1 });
    await ok('POST', w(`/apis/${ids.api}/publish`), { comment: 'the level' });
    const plan = await ok('POST', w(`/apis/${ids.api}/deploy`), { dry_run: true });
    expect(plan.keys).toEqual({ plans: [ids.gold], subscriptions: 1 });
    await ok('POST', w(`/apis/${ids.api}/deploy`), {});
    await drain();
    expect((await keyOf(ids.subGold)).metadata).toMatchObject({ level: 'gold', partner: 'acme-corp', region: 'us' });
  });

  test('a hand on the gateway is a drift; the product’s own marks stay the product’s', async () => {
    const sub = await otoroshi('GET', `${SUBS}/${ids.subFree}`);
    await otoroshi('PUT', `${SUBS}/${ids.subFree}`, { ...sub, metadata: { ...sub.metadata, region: 'mars' } });
    const report = await checkSubscription((await db`select * from subscriptions where id = ${ids.subFree}`)[0]);
    expect(report.diff).toContainEqual({ op: 'change', path: 'metadata.region', before: 'eu', after: 'mars' });
  });
});

describe('what is refused', () => {
  test('a name on the key the gateway or the product puts there; a value written in hard outside the subscriptions', async () => {
    const api = await ok('GET', w(`/apis/${ids.api}`));
    const errors = (await ok('POST', w(`/apis/${ids.api}/validate`), { ...api.draft, subscriptionFields: [{ key: 'x', key_name: 'apim_subscription_id' }, { key: 'y', type: 'number', value: 'many' }] })).errors.map((e) => e.message);
    expect(errors).toContain('the subscriptions of the api: field x: apim_subscription_id is a name the gateway or the product puts on a key itself');
    expect(errors).toContain('the subscriptions of the api: field y: its value written in hard must be a number');
    const refused = await call('PUT', w('/metadata-fields'), { fields: [{ scope: 'plan', key: 'z', type: 'string', key_name: 'z' }] });
    expect(refused.status).toBe(400);
    // the fields of an API never reach its Api on the gateway
    expect(JSON.stringify(await otoroshi('GET', `/apis/apis.otoroshi.io/v1/apis/${ids.api}`))).not.toContain('subscriptionFields');
  });
});
