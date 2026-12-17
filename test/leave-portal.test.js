// Leaving a portal, the account with its last membership, end to end on the gateway: a consumer deletes their
// account from their only portal — their personal application and its key gone from the gateway, a team they
// were alone in closed, a team they owned taken over by its oldest member, who is told —, and cannot sign in any
// more. A person of two portals leaves one and keeps their account for the other; a member of a console leaves
// the portal and keeps theirs; a member of the console of this workspace leaves it from the console. An
// administrator deleting a person hands their teams over the same way.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'leave-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');
const { workOnce } = await import('../server/domain/tasks.js');

const RUN = Date.now().toString(36);
const WS = `leave-${RUN}`;
const WS2 = `leave2-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const DOMAIN = `exit-${RUN}.oto.tools`;
const PASSWORD = `pw-${RUN}-secret`;
const email = (who) => `${who}-${RUN}@leave.test`;
const ids = {};
const cookies = {};
let server;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer leave-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function front(who, method, path, body, ws = WS) {
  const res = await fetch(`${ROOT}/${ws}/front/api${path}`, { method, headers: { 'content-type': 'application/json', ...(cookies[who] ? { cookie: cookies[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
async function mine(who, method, path, body, ws = WS) {
  const r = await front(who, method, path, body, ws);
  if (r.status >= 300) throw new Error(`${who} ${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const signIn = async (who, ws = WS) => (await front(null, 'POST', '/auth/login', { email: email(who), password: PASSWORD }, ws)).cookie;
const userOf = async (who) => (await db`select * from users where email = ${email(who)}`)[0];
async function drain() {
  for (let i = 0; i < 30; i++) if (!(await workOnce())) break;
}
async function gateway(cred) {
  return (await fetch('http://localhost:8080/', { headers: { Host: DOMAIN, 'Otoroshi-Client-Id': cred.client_id, 'Otoroshi-Client-Secret': cred.client_secret } })).status;
}
async function until(fn, want) {
  let last;
  for (let i = 0; i < 40; i++) {
    last = await fn();
    if (last === want) return last;
    await Bun.sleep(500);
  }
  return last;
}
// a consumer of the portal, signed in
async function consumer(who, ws = WS) {
  await ok('POST', `/workspaces/${ws}/members`, { email: email(who), name: who, password: PASSWORD, role: 'consumer' });
  cookies[who] = await signIn(who, ws);
}

beforeAll(async () => {
  server = await start();
  ids.ws = (await ok('POST', '/workspaces', { name: `Leave ${RUN}`, slug: WS })).id;
  ids.ws2 = (await ok('POST', '/workspaces', { name: `Leave two ${RUN}`, slug: WS2 })).id;
  ids.makers = (await ok('POST', `/workspaces/${WS}/teams`, { name: 'Makers' })).id;
  const api = await ok('POST', `/workspaces/${WS}/apis`, { name: 'Exit', version: '1.0.0', team_id: ids.makers, domain: DOMAIN, contextPath: '/' });
  const draft = api.draft;
  draft.plans = [{ ...draft.plans[0], status: 'published', validation: 'auto', auth: { kind: 'apikey' } }];
  await ok('PUT', `/workspaces/${WS}/apis/${api.id}/draft`, { draft });
  await ok('POST', `/workspaces/${WS}/apis/${api.id}/publish`, { comment: 'first', deploy: true });
  [ids.api, ids.plan] = [api.id, draft.plans[0].id];
  await drain();
  for (const who of ['ann', 'bob', 'cid', 'cara', 'dave']) await consumer(who);
  // ann: a personal application subscribed; a team she owns, bob then cid joined; a team she is alone in
  const app = await mine('ann', 'POST', '/applications', { name: 'Ann app' });
  ids.sub = (await mine('ann', 'POST', '/subscriptions', { api_id: ids.api, plan_id: ids.plan, application_id: app.id })).id;
  await drain();
  ids.cred = (await mine('ann', 'GET', `/applications/${app.id}`)).subscriptions[0].credentials[0];
  ids.crew = (await mine('ann', 'POST', '/teams', { name: 'Crew' })).id;
  for (const who of ['bob', 'cid']) {
    await mine('ann', 'POST', `/teams/${ids.crew}/invitations`, { email: email(who) });
    const [inv] = await mine(who, 'GET', '/teams/invitations');
    await mine(who, 'POST', `/teams/invitations/${inv.id}/accept`);
    await Bun.sleep(20);
  }
  ids.solo = (await mine('ann', 'POST', '/teams', { name: 'Solo' })).id;
  await mine('ann', 'POST', '/applications', { name: 'Solo app', team_id: ids.solo });
  // cara: a member of the second portal too; dave: a producer of its console
  await ok('POST', `/workspaces/${WS2}/members`, { user_id: (await userOf('cara')).id, role: 'consumer' });
  await ok('POST', `/workspaces/${WS2}/members`, { user_id: (await userOf('dave')).id, role: 'producer' });
});

afterAll(async () => {
  try {
    if (ids.api) await call('DELETE', `/workspaces/${WS}/apis/${ids.api}`);
    await drain();
    for (const w of [ids.ws, ids.ws2]) await db`delete from applications where workspace_id = ${w}`;
    await call('DELETE', `/workspaces/${WS}`);
    await call('DELETE', `/workspaces/${WS2}`);
    for (const u of await db`select id from users where email like ${`%-${RUN}@leave.test`}`) await call('DELETE', `/users/${u.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('leaving a portal', () => {
  test('what goes is said first: the account with this last portal, the teams closed and taken over', async () => {
    expect(await until(() => gateway(ids.cred), 200)).toBe(200);
    const plan = await mine('ann', 'GET', '/me/leave');
    expect(plan).toMatchObject({ console_member: false, deletes_account: true, kept_for: null, password: true, subscriptions: 1 });
    expect(plan.applications.map((a) => [a.name, a.subscriptions])).toEqual([['Ann app', 1]]);
    expect(plan.teams.closed.map((t) => t.name)).toEqual(['Solo']);
    // bob joined Crew before cid: he takes it over
    expect(plan.teams.handed).toEqual([{ id: ids.crew, name: 'Crew', to: expect.objectContaining({ email: email('bob') }) }]);
    expect(JSON.stringify(plan)).not.toContain('_apps');
  });

  test('the password asked again; done, the keys stop, the team taken over, the account gone', async () => {
    expect((await front('ann', 'POST', '/me/leave', { password: 'not-it' })).status).toBe(403);
    const ann = await userOf('ann');
    const done = await mine('ann', 'POST', '/me/leave', { password: PASSWORD });
    expect(done).toMatchObject({ left: true, deleted: true, applications: 1, subscriptions: 1 });
    await drain();
    expect(await until(() => gateway(ids.cred), 401)).not.toBe(200);
    // closed, then deleted with its application
    expect((await db`select id from subscriptions where id = ${ids.sub}`).length).toBe(0);
    expect(await userOf('ann')).toBeUndefined();
    expect((await front(null, 'POST', '/auth/login', { email: email('ann'), password: PASSWORD })).status).toBe(401);
    // Crew is bob's now, he is told; Solo is closed
    const bob = await userOf('bob');
    expect((await db`select role from team_members where team_id = ${ids.crew} and user_id = ${bob.id}`)[0].role).toBe('owner');
    const [note] = await db`select * from notifications where user_id = ${bob.id} and kind = 'team.owner'`;
    expect(note.title).toBe('You are an owner of the team Crew');
    expect((await db`select id from teams where id = ${ids.solo}`).length).toBe(0);
    const actions = (await db`select action from audit_events where entity_id = ${ann.id} and action in ('user.leave', 'user.delete') order by at`).map((e) => e.action);
    expect(actions).toEqual(['user.leave', 'user.delete']);
  });

  test('a person of two portals leaves one: the account stays for the other', async () => {
    const plan = await mine('cara', 'GET', '/me/leave');
    expect(plan).toMatchObject({ deletes_account: false, kept_for: 'portals', other_portals: 1 });
    expect((await mine('cara', 'POST', '/me/leave', { password: PASSWORD })).deleted).toBe(false);
    expect(await userOf('cara')).toBeTruthy();
    expect((await db`select 1 from workspace_members where workspace_id = ${ids.ws} and user_id = ${(await userOf('cara')).id}`).length).toBe(0);
    // signed out here, still in the other portal
    expect((await front('cara', 'GET', '/me')).body?.role ?? null).toBeNull();
    expect((await front(null, 'POST', '/auth/login', { email: email('cara'), password: PASSWORD }, WS2)).status).toBe(200);
  });

  test('a member of a console leaves the portal, keeps the account; one of the console of this workspace leaves it from there', async () => {
    expect(await mine('dave', 'GET', '/me/leave')).toMatchObject({ deletes_account: false, kept_for: 'console' });
    expect((await mine('dave', 'POST', '/me/leave', { password: PASSWORD })).deleted).toBe(false);
    expect(await userOf('dave')).toBeTruthy();
    // a producer of this workspace on its portal
    await ok('POST', `/workspaces/${WS}/members`, { email: email('pia'), name: 'pia', password: PASSWORD, role: 'producer' });
    cookies.pia = await signIn('pia');
    expect((await mine('pia', 'GET', '/me/leave')).console_member).toBe(true);
    const r = await front('pia', 'POST', '/me/leave', { password: PASSWORD });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('leave it from the console');
  });

  test('an administrator deleting a person hands their teams over the same way', async () => {
    // bob owns Crew, cid is its other member
    const bob = await userOf('bob');
    await ok('DELETE', `/users/${bob.id}`);
    const cid = await userOf('cid');
    expect((await db`select role from team_members where team_id = ${ids.crew} and user_id = ${cid.id}`)[0].role).toBe('owner');
  });
});
