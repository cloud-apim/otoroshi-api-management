// Metadata computed on the keys, end to end on the gateway: a field of the subscriptions whose value is an
// expression — the name of the team of the application, the email of the person who asked for it, a metadata
// of the application, of the plan — lands on the keys when the subscription becomes effective, and again when
// what it reads changes, the console told how many keys follow before; the backend reads the name of the team
// of its caller without calling the product.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'computed-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');
const { oto } = await import('../server/otoroshi/client.js');
const { workOnce } = await import('../server/domain/tasks.js');

const RUN = Date.now().toString(36);
const WS = `computed-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const DOMAIN = `ledger-${RUN}.oto.tools`;
const PASSWORD = `pw-${RUN}-secret`;
const email = (who) => `${who}-${RUN}@computed.test`;
const ids = {};
const cookies = {};
let server;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer computed-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function mine(who, method, path, body) {
  const res = await fetch(`${ROOT}/${WS}/front/api${path}`, { method, headers: { 'content-type': 'application/json', ...(cookies[who] ? { cookie: cookies[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json().catch(() => null);
  if (res.status >= 300) throw new Error(`${who} ${method} ${path} -> ${res.status} ${JSON.stringify(out)}`);
  return out;
}
const w = (path) => `/workspaces/${WS}${path}`;
const drain = async () => {
  for (let i = 0; i < 6; i++) await workOnce();
};
// the metadata of the key of the subscription, as the gateway holds it, once it settled on what is wanted
async function keyMeta(wanted = () => true) {
  let last = null;
  for (let i = 0; i < 40; i++) {
    await drain();
    last = (await oto.getApikey(ids.clientId))?.metadata || null;
    if (last && wanted(last)) return last;
    await Bun.sleep(500);
  }
  return last;
}

beforeAll(async () => {
  server = await start();
  await ok('POST', '/workspaces', { name: `Computed ${RUN}`, slug: WS });
  await ok('PUT', w('/metadata-fields'), {
    fields: [
      { scope: 'application', key: 'cost_center', label: 'Cost center', type: 'string', portal: true },
      { scope: 'plan', key: 'tier', label: 'Tier', type: 'string' },
      { scope: 'subscription', key: 'org', label: 'Organisation', type: 'string', computed: '${team.name}', key_name: 'org' },
      { scope: 'subscription', key: 'requester', label: 'Requested by', type: 'email', computed: '${user.email}', key_name: 'requester' },
      { scope: 'subscription', key: 'billing', label: 'Billing', type: 'string', computed: 'cc-${application.metadata.cost_center}', key_name: 'billing' },
    ],
  });
  const team = await ok('POST', w('/teams'), { name: 'Makers' });
  const api = await ok('POST', w('/apis'), { name: 'Ledger', version: '1.0.0', team_id: team.id, domain: DOMAIN, contextPath: '/' });
  const draft = api.draft;
  draft.plans = [
    {
      ...draft.plans[0],
      status: 'published',
      validation: 'auto',
      auth: { kind: 'apikey' },
      metadata: { tier: 'gold' },
      subscriptionFields: [{ key: 'tier', label: 'Tier', type: 'string', computed: '${plan.metadata.tier}', key_name: 'tier' }],
    },
  ];
  await ok('PUT', w(`/apis/${api.id}/draft`), { draft });
  await ok('POST', w(`/apis/${api.id}/publish`), { comment: 'v1', deploy: true });
  ids.api = api.id;
  ids.plan = draft.plans[0].id;
  await ok('POST', w('/members'), { email: email('ann'), name: 'ann', password: PASSWORD, role: 'consumer' });
  const login = await fetch(`${ROOT}/${WS}/front/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email('ann'), password: PASSWORD }) });
  cookies.ann = login.headers.get('set-cookie').split(';')[0];
  ids.team = (await mine('ann', 'POST', '/teams', { name: 'Acme' })).id;
  ids.app = (await mine('ann', 'POST', '/applications', { name: 'Ledger client', team_id: ids.team, metadata: { cost_center: 'C42' } })).id;
  ids.sub = (await mine('ann', 'POST', '/subscriptions', { api_id: ids.api, plan_id: ids.plan, application_id: ids.app })).id;
  ids.clientId = (await mine('ann', 'GET', `/applications/${ids.app}`)).subscriptions[0].credentials[0].client_id;
});

afterAll(async () => {
  try {
    if (ids.api) await call('DELETE', w(`/apis/${ids.api}`));
    await drain();
    await db`delete from applications where workspace_id = (select id from workspaces where slug = ${WS})`;
    await call('DELETE', w(''));
    for (const u of await db`select id from users where email like ${`%-${RUN}@computed.test`}`) await call('DELETE', `/users/${u.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('metadata computed on the keys', () => {
  test('on the key once the subscription is effective: the team, the person, the application, the plan', async () => {
    const meta = await keyMeta((m) => m.org === 'Acme');
    expect(meta).toMatchObject({ org: 'Acme', requester: email('ann'), billing: 'cc-C42', tier: 'gold' });
    // the console reads them on the subscription, and asks nobody for them
    const sub = await ok('GET', w(`/subscriptions/${ids.sub}`));
    expect(sub.computed_values).toEqual({ org: 'Acme', requester: email('ann'), billing: 'cc-C42', tier: 'gold' });
    expect(sub.key_metadata).toMatchObject({ org: 'Acme', requester: email('ann') });
    expect(sub.metadata).toEqual({});
  });

  test('again when what they read changes, the console told how many first', async () => {
    // the team renamed in the console: how many keys follow, then they follow
    expect(await ok('PUT', w(`/teams/${ids.team}?dry_run=true`), { name: 'Acme Corp' })).toEqual({ dry_run: true, keys: 1 });
    await ok('PUT', w(`/teams/${ids.team}`), { name: 'Acme Corp' });
    expect((await keyMeta((m) => m.org === 'Acme Corp')).org).toBe('Acme Corp');
    // the application changes on the portal: its keys follow
    await mine('ann', 'PUT', `/applications/${ids.app}`, { metadata: { cost_center: 'C77' } });
    expect((await keyMeta((m) => m.billing === 'cc-C77')).billing).toBe('cc-C77');
    // what they do not read leaves the keys alone
    expect(await ok('PUT', w(`/applications/${ids.app}?dry_run=true`), { description: 'a ledger' })).toEqual({ dry_run: true, keys: 0 });
    // the trail says why the keys were written again
    const [resync] = await db`select * from audit_events where workspace_id = (select id from workspaces where slug = ${WS}) and action = 'subscription.keys.resync' and entity_kind = 'team'`;
    expect(resync.summary).toBe('the keys of 1 subscription(s) synchronised again: team Acme Corp changed');
  });

  test('the backend reads the name of the team of its caller, without the product', async () => {
    let res;
    for (let i = 0; i < 40; i++) {
      res = await fetch('http://localhost:8080/', { headers: { Host: DOMAIN, 'Otoroshi-Client-Id': ids.clientId, 'Otoroshi-Client-Secret': (await mine('ann', 'GET', `/applications/${ids.app}`)).subscriptions[0].credentials[0].client_secret } });
      if (res.status === 200) break;
      await Bun.sleep(500);
    }
    expect(res.status).toBe(200);
    // the gateway gives the metadata of the key with the identity of the caller: the backend reads them there
    expect((await oto.getApikey(ids.clientId)).metadata.org).toBe('Acme Corp');
  });

  test('what an expression may read, checked', async () => {
    const bad = await call('PUT', w('/metadata-fields'), { fields: [{ scope: 'subscription', key: 'x', label: 'x', type: 'string', computed: '${team.secret}', key_name: 'x' }] });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('team.secret');
    const both = await call('PUT', w('/metadata-fields'), { fields: [{ scope: 'subscription', key: 'x', label: 'x', type: 'string', computed: '${team.name}', value: 'y' }] });
    expect(both.body.error).toContain('not both');
    const elsewhere = await call('PUT', w('/metadata-fields'), { fields: [{ scope: 'application', key: 'x', label: 'x', type: 'string', computed: '${team.name}' }] });
    expect(elsewhere.status).toBe(400);
  });
});
