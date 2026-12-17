// Asking for access, end to end: a partner team finds an API listed on request (semi_public), asks for it with a
// message, is accepted, subscribes — its key working on the gateway —; another team still sees it and cannot
// subscribe until it asks, nor the personal team of the partner; a refusal is told with its reason. A plan listed
// on request of a public API, a plan out of self-service asked for an application, the access given and taken
// back by the team of the API, a new version that keeps it.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'access-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');
const { workOnce } = await import('../server/domain/tasks.js');

const RUN = Date.now().toString(36);
const WS = `access-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const DOMAIN = `vault-${RUN}.oto.tools`;
const PASSWORD = `pw-${RUN}-secret`;
const email = (who) => `${who}-${RUN}@access.test`;
const ids = {};
const cookies = {};
let server;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer access-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function front(who, method, path, body) {
  const res = await fetch(`${ROOT}/${WS}/front/api${path}`, { method, headers: { 'content-type': 'application/json', ...(cookies[who] ? { cookie: cookies[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
async function mine(who, method, path, body) {
  const r = await front(who, method, path, body);
  if (r.status >= 300) throw new Error(`${who} ${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const userId = async (who) => (await db`select id from users where email = ${email(who)}`)[0].id;
const subscribe = (who, api, plan, app) => front(who, 'POST', '/subscriptions', { api_id: api, plan_id: plan, application_id: app });

async function drain() {
  for (let i = 0; i < 30; i++) if (!(await workOnce())) break;
}
async function called(cred) {
  let last;
  for (let i = 0; i < 40; i++) {
    last = await fetch('http://localhost:8080/', { headers: { Host: DOMAIN, 'Otoroshi-Client-Id': cred.client_id, 'Otoroshi-Client-Secret': cred.client_secret } });
    if (last.status === 200) return 200;
    await Bun.sleep(500);
  }
  return last.status;
}

// an API of the makers, its plans as given, published and deployed
async function apiWith(name, visibility, plans, domain = `${name.toLowerCase()}-${RUN}.oto.tools`) {
  const api = await ok('POST', `/workspaces/${WS}/apis`, { name, version: '1.0.0', team_id: ids.makers, domain, contextPath: '/', visibility });
  const draft = api.draft;
  const base = draft.plans[0];
  draft.plans = plans.map((p, i) => ({ ...base, id: i ? `${base.id}-${i}` : base.id, status: 'published', validation: 'auto', auth: { kind: 'apikey' }, ...p }));
  await ok('PUT', `/workspaces/${WS}/apis/${api.id}/draft`, { draft });
  await ok('POST', `/workspaces/${WS}/apis/${api.id}/publish`, { comment: 'first', deploy: true });
  await drain();
  return { id: api.id, plans: draft.plans.map((p) => p.id) };
}

beforeAll(async () => {
  server = await start();
  ids.ws = (await ok('POST', '/workspaces', { name: `Access ${RUN}`, slug: WS })).id;
  ids.makers = (await ok('POST', `/workspaces/${WS}/teams`, { name: 'Makers' })).id;
  // Vault: listed on request, a plan open to self-service, a plan out of it
  const vault = await apiWith('Vault', 'semi_public', [{ name: 'Standard' }, { name: 'Contract', subscribable: false }], DOMAIN);
  [ids.vault, ids.standard, ids.contract] = [vault.id, ...vault.plans];
  // Ledger: public, its plan Gold listed on request
  const ledger = await apiWith('Ledger', 'public', [{ name: 'Gold', visibility: 'semi_public' }]);
  [ids.ledger, ids.gold] = [ledger.id, ledger.plans[0]];
  for (const who of ['ann', 'bob']) {
    await ok('POST', `/workspaces/${WS}/members`, { email: email(who), name: who, password: PASSWORD, role: 'consumer' });
    cookies[who] = (await front(null, 'POST', '/auth/login', { email: email(who), password: PASSWORD })).cookie;
  }
  // ann: the team of her company, an application in it — and one in her personal team; bob: his personal one
  ids.partners = (await mine('ann', 'POST', '/teams', { name: 'Partners' })).id;
  ids.app = (await mine('ann', 'POST', '/applications', { name: 'Partner app', team_id: ids.partners })).id;
  const own = await mine('ann', 'POST', '/applications', { name: 'Ann own app' });
  [ids.annApp, ids.annTeam] = [own.id, own.team_id];
  const bobs = await mine('bob', 'POST', '/applications', { name: 'Bob app' });
  [ids.bobApp, ids.bobTeam] = [bobs.id, bobs.team_id];
});

afterAll(async () => {
  try {
    for (const a of await db`select id from apis where workspace_id = ${ids.ws}`) await call('DELETE', `/workspaces/${WS}/apis/${a.id}`);
    await drain();
    await db`delete from applications where workspace_id = ${ids.ws}`;
    await call('DELETE', `/workspaces/${WS}`);
    for (const u of await db`select id from users where email like ${`%-${RUN}@access.test`}`) await call('DELETE', `/users/${u.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('an API listed on request', () => {
  test('is seen by everyone, and subscribed to by no one until asked', async () => {
    // listed in the catalogue, to anonymous visitors too
    expect((await front(null, 'GET', '/apis')).body.map((a) => a.id)).toContain(ids.vault);
    const page = await mine('bob', 'GET', `/apis/${ids.vault}`);
    expect(page.on_request).toBe(true);
    // nobody has the access: each team of the reader is told so
    const access = await mine('ann', 'GET', `/apis/${ids.vault}/access`);
    expect(access.on_request).toBe(true);
    expect(access.teams.map((t) => [t.name, t.has])).toEqual(expect.arrayContaining([['Partners', false]]));
    const r = await subscribe('ann', ids.vault, ids.standard, ids.app);
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('Partners has no access to Vault yet: ask for it from its page');
  });

  test('a team asks, with a message; the team of the API is told; one request waits at a time', async () => {
    const req = await mine('ann', 'POST', `/apis/${ids.vault}/access-requests`, { team_id: ids.partners, message: 'We build the shop of Acme.' });
    expect(req).toMatchObject({ kind: 'access', status: 'pending', team_name: 'Partners', api_name: 'Vault', plan_id: null, message: 'We build the shop of Acme.' });
    ids.request = req.id;
    expect((await front('ann', 'POST', `/apis/${ids.vault}/access-requests`, { team_id: ids.partners })).status).toBe(409);
    // on behalf of one of her teams only
    expect((await front('ann', 'POST', `/apis/${ids.vault}/access-requests`, { team_id: ids.bobTeam })).status).toBe(403);
    const [note] = await db`select * from notifications where team_id = ${ids.makers} and kind = 'access.request'`;
    expect(note).toMatchObject({ face: 'console', title: 'Vault 1.0.0 — Partners asks for the access', body: 'We build the shop of Acme.' });
    const listed = await ok('GET', `/workspaces/${WS}/access-requests?status=pending`);
    expect(listed.items.map((x) => x.id)).toEqual([ids.request]);
    expect((await ok('GET', `/workspaces/${WS}/access-requests?q=acme`)).total).toBe(1);
    expect((await ok('GET', `/workspaces/${WS}/access-requests?q=nothing-like-it`)).total).toBe(0);
    expect((await mine('ann', 'GET', `/apis/${ids.vault}/access`)).teams.find((t) => t.id === ids.partners).pending).toBe(ids.request);
    const [event] = await db`select * from audit_events where workspace_id = ${ids.ws} and action = 'access.request'`;
    expect(event).toMatchObject({ entity_id: ids.vault, summary: 'Partners asks for the access of Vault 1.0.0' });
  });

  test('accepted: the team subscribes, its key works; its members elsewhere and other teams do not', async () => {
    const done = await ok('POST', `/workspaces/${WS}/access-requests/${ids.request}/accept`, { message: 'Welcome aboard.' });
    expect(done).toMatchObject({ status: 'accepted', answer: 'Welcome aboard.', decided_by: 'admin@otoroshi.io' });
    expect((await ok('GET', `/workspaces/${WS}/apis/${ids.vault}/access`)).api).toEqual([{ id: ids.partners, name: 'Partners' }]);
    const [note] = await db`select * from notifications where user_id = ${await userId('ann')} and kind = 'access.accept'`;
    expect(note).toMatchObject({ face: 'portal', title: 'Vault 1.0.0: Partners has the access', body: 'Welcome aboard.', link: `/apis/${ids.vault}` });
    const sub = await subscribe('ann', ids.vault, ids.standard, ids.app);
    expect(sub.status).toBe(200);
    expect(sub.body.status).toBe('active');
    ids.sub = sub.body.id;
    await drain();
    const cred = (await mine('ann', 'GET', `/applications/${ids.app}`)).subscriptions[0].credentials[0];
    expect(await called(cred)).toBe(200);
    // the access is of the team: not of the personal team of ann, not of bob
    expect((await subscribe('ann', ids.vault, ids.standard, ids.annApp)).status).toBe(403);
    expect((await subscribe('bob', ids.vault, ids.standard, ids.bobApp)).status).toBe(403);
    // a request decided is not decided again
    expect((await call('POST', `/workspaces/${WS}/access-requests/${ids.request}/reject`, {})).status).toBe(400);
  });

  test('rejected: the person is told, with the reason', async () => {
    const req = await mine('bob', 'POST', `/apis/${ids.vault}/access-requests`, { team_id: ids.bobTeam, message: 'please' });
    const done = await ok('POST', `/workspaces/${WS}/access-requests/${req.id}/reject`, { message: 'Partners only, for now.' });
    expect(done).toMatchObject({ status: 'rejected', answer: 'Partners only, for now.' });
    const [note] = await db`select * from notifications where user_id = ${await userId('bob')} and kind = 'access.reject'`;
    expect(note).toMatchObject({ title: `Vault 1.0.0: the request of ${done.team_name} was declined`, body: 'Partners only, for now.' });
    expect((await subscribe('bob', ids.vault, ids.standard, ids.bobApp)).status).toBe(403);
    // bob may ask again
    expect((await mine('bob', 'GET', `/apis/${ids.vault}/access`)).requests.map((r) => r.status)).toEqual(['rejected']);
  });

  test('a plan listed on request of a public API: the access to the plan', async () => {
    expect((await subscribe('ann', ids.ledger, ids.gold, ids.app)).status).toBe(403);
    const req = await mine('ann', 'POST', `/apis/${ids.ledger}/access-requests`, { team_id: ids.partners, plan_id: ids.gold, message: 'Gold, please' });
    expect(req).toMatchObject({ plan_id: ids.gold, plan_name: 'Gold' });
    await ok('POST', `/workspaces/${WS}/access-requests/${req.id}/accept`, {});
    expect((await ok('GET', `/workspaces/${WS}/apis/${ids.ledger}/access`)).plans).toEqual({ [ids.gold]: [{ id: ids.partners, name: 'Partners' }] });
    expect((await subscribe('ann', ids.ledger, ids.gold, ids.app)).status).toBe(200);
    // the access to a public API is not asked for
    expect((await front('ann', 'POST', `/apis/${ids.ledger}/access-requests`, { team_id: ids.partners })).status).toBe(400);
  });

  test('a plan out of self-service, asked for an application: granted, its subscription made', async () => {
    expect((await subscribe('ann', ids.vault, ids.contract, ids.app)).status).toBe(400);
    // for an application of the team
    expect((await front('ann', 'POST', `/apis/${ids.vault}/access-requests`, { team_id: ids.partners, plan_id: ids.contract, kind: 'subscription', application_id: ids.annApp })).status).toBe(400);
    const req = await mine('ann', 'POST', `/apis/${ids.vault}/access-requests`, { team_id: ids.partners, plan_id: ids.contract, kind: 'subscription', application_id: ids.app, message: 'our contract #42' });
    const [asked] = await db`select * from notifications where team_id = ${ids.makers} and kind = 'access.request' and data->>'request_id' = ${req.id}`;
    expect(asked.title).toBe('Vault 1.0.0 — Partners asks for Contract for Partner app');
    const done = await ok('POST', `/workspaces/${WS}/access-requests/${req.id}/accept`, { message: 'signed' });
    expect(done.subscription_id).toBeTruthy();
    const [sub] = await db`select * from subscriptions where id = ${done.subscription_id}`;
    expect(sub).toMatchObject({ application_id: ids.app, plan_id: ids.contract, status: 'active' });
    const [note] = await db`select * from notifications where user_id = ${await userId('ann')} and kind = 'access.accept' and data->>'request_id' = ${req.id}`;
    expect(note).toMatchObject({ title: 'Vault 1.0.0 — Contract: granted to Partner app', link: `/apps/${ids.app}` });
  });

  test('given and taken back by the team of the API; kept by a new version', async () => {
    await ok('POST', `/workspaces/${WS}/apis/${ids.vault}/access`, { team_id: ids.bobTeam });
    expect((await subscribe('bob', ids.vault, ids.standard, ids.bobApp)).status).toBe(200);
    // a team of the console is not given an access of the portal
    expect((await call('POST', `/workspaces/${WS}/apis/${ids.vault}/access`, { team_id: ids.makers })).status).toBe(400);
    // a new version keeps who has the access
    const next = await ok('POST', `/workspaces/${WS}/apis/${ids.vault}/versions`, { version: '2.0.0' });
    expect((await ok('GET', `/workspaces/${WS}/apis/${next.id}/access`)).api.map((t) => t.name).sort()).toEqual([expect.any(String), 'Partners'].sort());
    // taken back: no new subscription; those running stay
    const left = await ok('DELETE', `/workspaces/${WS}/apis/${ids.vault}/access/${ids.partners}`);
    expect(left.api.map((t) => t.id)).toEqual([ids.bobTeam]);
    const app2 = await mine('ann', 'POST', '/applications', { name: 'Partner app 2', team_id: ids.partners });
    expect((await subscribe('ann', ids.vault, ids.standard, app2.id)).status).toBe(403);
    expect((await db`select status from subscriptions where id = ${ids.sub}`)[0].status).toBe('active');
    expect((await call('DELETE', `/workspaces/${WS}/apis/${ids.vault}/access/${ids.partners}`)).status).toBe(404);
    const actions = (await db`select action from audit_events where workspace_id = ${ids.ws} and action like 'access.%' order by at`).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['access.request', 'access.accept', 'access.reject', 'access.grant', 'access.revoke']));
  });
});
