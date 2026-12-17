// An application moved to another team, end to end on the gateway: a developer moves the application of
// their personal team to the team of their company, with its subscriptions and its keys — which keep
// working —, the colleagues see it, both teams are told; refused to a member who does not own the team it
// leaves, to another side, to a team that has an application of that name, for an application a source
// declares, and while a paid subscription is under way.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'move-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const WS = `move-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const DOMAIN = `quay-${RUN}.oto.tools`;
const PASSWORD = `pw-${RUN}-secret`;
const email = (who) => `${who}-${RUN}@move.test`;
const ids = {};
const cookies = {};
const tokens = {};
let server;

async function call(method, path, body, token = 'move-test-token') {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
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
const noted = (teamId, kind) => db`select * from notifications where team_id = ${teamId} and kind = ${kind}`;

// the gateway answers the key of the application
async function called(cred) {
  let last;
  for (let i = 0; i < 40; i++) {
    last = await fetch('http://localhost:8080/', { headers: { Host: DOMAIN, 'Otoroshi-Client-Id': cred.client_id, 'Otoroshi-Client-Secret': cred.client_secret } });
    if (last.status === 200) return 200;
    await Bun.sleep(500);
  }
  return last.status;
}

beforeAll(async () => {
  server = await start();
  ids.ws = (await ok('POST', '/workspaces', { name: `Move ${RUN}`, slug: WS })).id;
  ids.makers = (await ok('POST', `/workspaces/${WS}/teams`, { name: 'Makers' })).id;
  const api = await ok('POST', `/workspaces/${WS}/apis`, { name: 'Quay', version: '1.0.0', team_id: ids.makers, domain: DOMAIN, contextPath: '/' });
  const draft = api.draft;
  draft.plans = [{ ...draft.plans[0], status: 'published', validation: 'auto', auth: { kind: 'apikey' } }];
  await ok('PUT', `/workspaces/${WS}/apis/${api.id}/draft`, { draft });
  await ok('POST', `/workspaces/${WS}/apis/${api.id}/publish`, { comment: 'first', deploy: true });
  ids.api = api.id;
  ids.plan = draft.plans[0].id;
  for (const [who, role] of [['ann', 'consumer'], ['bob', 'consumer'], ['pia', 'producer']]) {
    await ok('POST', `/workspaces/${WS}/members`, { email: email(who), name: who, password: PASSWORD, role });
    if (role === 'consumer') cookies[who] = (await front(null, 'POST', '/auth/login', { email: email(who), password: PASSWORD })).cookie;
    else {
      const login = await fetch(`${ROOT}/backoffice/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email(who), password: PASSWORD }) });
      const cookie = login.headers.get('set-cookie').split(';')[0];
      tokens[who] = (await (await fetch(`${ROOT}/backoffice/api/me/tokens`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'move test' }) })).json()).token;
    }
  }
  // ann tried the API from her personal team
  const app = await mine('ann', 'POST', '/applications', { name: 'Quay client' });
  ids.app = app.id;
  ids.personal = app.team_id;
  ids.sub = (await mine('ann', 'POST', '/subscriptions', { api_id: ids.api, plan_id: ids.plan, application_id: app.id })).id;
  ids.cred = (await mine('ann', 'GET', `/applications/${app.id}`)).subscriptions[0].credentials[0];
  expect(await called(ids.cred)).toBe(200);
  // then her company made a team on the portal, bob in it
  ids.company = (await mine('ann', 'POST', '/teams', { name: 'Company' })).id;
  await mine('ann', 'POST', `/teams/${ids.company}/invitations`, { email: email('bob') });
  const [inv] = await mine('bob', 'GET', '/teams/invitations');
  await mine('bob', 'POST', `/teams/invitations/${inv.id}/accept`);
});

afterAll(async () => {
  try {
    if (ids.api) await call('DELETE', `/workspaces/${WS}/apis/${ids.api}`);
    await db`delete from applications where workspace_id = ${ids.ws}`;
    await call('DELETE', `/workspaces/${WS}`);
    for (const u of await db`select id from users where email like ${`%-${RUN}@move.test`}`) await call('DELETE', `/users/${u.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('an application moved to another team', () => {
  test('from a personal team to the team of the company, its keys working, the colleagues seeing it', async () => {
    expect((await mine('bob', 'GET', '/applications')).map((a) => a.id)).not.toContain(ids.app);
    const moved = await mine('ann', 'POST', `/applications/${ids.app}/move`, { team_id: ids.company });
    expect(moved).toMatchObject({ id: ids.app, team_id: ids.company, team_name: 'Company' });
    // the colleagues see it, its subscription and its key unchanged
    const seen = await mine('bob', 'GET', `/applications/${ids.app}`);
    expect(seen.subscriptions.map((s) => [s.id, s.status])).toEqual([[ids.sub, 'active']]);
    expect(seen.subscriptions[0].credentials[0]).toMatchObject({ client_id: ids.cred.client_id, client_secret: ids.cred.client_secret });
    expect(await called(ids.cred)).toBe(200);
    // both teams told, the trail says so
    expect((await noted(ids.personal, 'application.move'))[0].title).toBe('Quay client moved to Company');
    expect((await noted(ids.company, 'application.move'))[0]).toMatchObject({ face: 'portal', link: `/apps/${ids.app}` });
    const [moveEvent] = await db`select * from audit_events where workspace_id = ${ids.ws} and action = 'application.move'`;
    expect(moveEvent).toMatchObject({ entity_id: ids.app, data: { from: { id: ids.personal }, to: { id: ids.company, name: 'Company' } } });
    // what is to come goes to the team that took it
    await ok('POST', `/workspaces/${WS}/subscriptions/${ids.sub}/suspend`, { message: 'maintenance' });
    expect((await noted(ids.company, 'subscription.suspend')).length).toBe(1);
    expect((await noted(ids.personal, 'subscription.suspend')).length).toBe(0);
    await ok('POST', `/workspaces/${WS}/subscriptions/${ids.sub}/resume`, {});
  });

  test('by an owner of the team it leaves, to a team of the person', async () => {
    // bob is a member of Company, not its owner: he does not take it to his own team
    const bobs = (await mine('bob', 'GET', '/teams')).find((t) => t.personal);
    const r = await front('bob', 'POST', `/applications/${ids.app}/move`, { team_id: bobs.id });
    expect(r.status).toBe(403);
    expect(r.body.error).toContain('owner');
    // nor to a team he is not a member of
    expect((await front('ann', 'POST', `/applications/${ids.app}/move`, { team_id: bobs.id })).status).toBe(404);
  });

  test('refused to a team that has an application of that name, to another side, for a declared one', async () => {
    const twin = await mine('ann', 'POST', '/applications', { name: 'quay CLIENT' });
    const r = await front('ann', 'POST', `/applications/${twin.id}/move`, { team_id: ids.company });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('Company has an application named Quay client already: rename one of them first');
    // a team of the console does not take an application of the portal
    const side = await call('POST', `/workspaces/${WS}/applications/${twin.id}/move`, { team_id: ids.makers });
    expect(side.status).toBe(400);
    expect(side.body.error).toContain('a team of the console');
    // what a source declares is the source's
    await db`update applications set managed_by = 'kubernetes' where id = ${twin.id}`;
    expect((await call('POST', `/workspaces/${WS}/applications/${twin.id}/move`, { team_id: ids.company })).status).toBe(409);
    await db`update applications set managed_by = null where id = ${twin.id}`;
    await mine('ann', 'DELETE', `/applications/${twin.id}`);
  });

  test('refused while a paid subscription is under way: its payer is the account of its team', async () => {
    await db`update subscriptions set payment = ${{ provider: 'stripe', account: 'acct_test', customer: 'cus_test', provider_subscription: 'sub_test', status: 'paid' }} where id = ${ids.sub}`;
    const r = await front('ann', 'POST', `/applications/${ids.app}/move`, { team_id: ids.personal });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('is paid through the account of Company: cancel it at the end of its period');
    // cancelled at the provider, it moves
    await db`update subscriptions set payment = ${{ provider: 'stripe', account: 'acct_test', customer: 'cus_test', provider_subscription: 'sub_test', status: 'canceled' }} where id = ${ids.sub}`;
    expect((await front('ann', 'POST', `/applications/${ids.app}/move`, { team_id: ids.personal })).status).toBe(200);
    await db`update subscriptions set payment = ${{}} where id = ${ids.sub}`;
  });

  test('in the admin API: an administrator, or a producer member of both teams', async () => {
    const back = await ok('POST', `/workspaces/${WS}/applications/${ids.app}/move`, { team_id: ids.company });
    expect(back.team_id).toBe(ids.company);
    // a producer who is not a member of the teams of the portal sees the application, and does not move it
    expect((await call('POST', `/workspaces/${WS}/applications/${ids.app}/move`, { team_id: ids.personal }, tokens.pia)).status).toBe(403);
    expect((await call('POST', `/workspaces/${WS}/applications/${ids.app}/move`, { team_id: 'team_nope' })).status).toBe(404);
    expect(await called(ids.cred)).toBe(200);
  });
});
