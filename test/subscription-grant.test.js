// A subscription granted from the console by a producer or an administrator: for an application of their
// own, of a user of the console, or of a user of the portal — made for them when they have none. The
// validation of the plan skipped or not, the terms not asked; the team of the application told; its key
// served by the gateway. Nobody else grants: not a viewer, not a consumer.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(120000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'grant-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const WS = `grant-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const DOMAIN = `grant-${RUN}.oto.tools`;
const CONSUMER = { email: `consumer-${RUN}@grant.test`, password: `consumer-${RUN}-pw`, name: 'Consumer' };
const PRODUCER = { email: `producer-${RUN}@grant.test`, password: `producer-${RUN}-pw`, name: 'Producer' };
const VIEWER = { email: `viewer-${RUN}@grant.test`, password: `viewer-${RUN}-pw`, name: 'Viewer' };
const PLANS = { manual: `plan_manual_${RUN}`, terms: `plan_terms_${RUN}` };
const state = {};
let server;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer grant-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
// a person signed in, to the console or to the portal: its cookie on each call
async function session(face, who) {
  const login = face === 'console' ? `${ROOT}/backoffice/api/auth/login` : `${ROOT}/${WS}/front/api/auth/login`;
  const res = await fetch(login, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: who.email, password: who.password }) });
  expect(res.status).toBe(200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const base = face === 'console' ? `${ROOT}/backoffice/api/workspaces/${WS}` : `${ROOT}/${WS}/front/api`;
  return async (method, path, body) => {
    const r = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
}
const grant = (application_id, plan_id, g = {}, extra = {}) => ok('POST', `/workspaces/${WS}/subscriptions`, { api_id: state.api, plan_id, application_id, grant: g, ...extra });

beforeAll(async () => {
  server = await start();
  await ok('POST', '/workspaces', { name: `Grant ${RUN}`, slug: WS });
  state.team = (await ok('POST', `/workspaces/${WS}/teams`, { name: `Producers ${RUN}` })).id;
  const api = await ok('POST', `/workspaces/${WS}/apis`, { name: `Granted ${RUN}`, domain: DOMAIN, contextPath: '/' });
  state.api = api.id;
  const draft = api.draft;
  draft.plans = [
    { id: PLANS.manual, name: 'Partners', status: 'published', auth: { kind: 'apikey' }, validation: 'manual', subscribable: false, visibility: 'private', rateLimit: { enabled: false } },
    { id: PLANS.terms, name: 'Terms', status: 'published', auth: { kind: 'apikey' }, validation: 'auto', rateLimit: { enabled: false }, terms: { enabled: true, url: 'https://example.com/terms' }, usageStatement: { enabled: true, required: true, prompt: 'What for?' } },
  ];
  await ok('PUT', `/workspaces/${WS}/apis/${api.id}/draft`, draft);
  await ok('POST', `/workspaces/${WS}/apis/${api.id}/publish`, { comment: 'grant', deploy: true });
  // a consumer of the portal, a producer and a viewer of the console
  state.consumer = (await ok('POST', `/workspaces/${WS}/members`, { ...CONSUMER, role: 'consumer' })).user_id;
  state.producer = (await ok('POST', `/workspaces/${WS}/members`, { ...PRODUCER, role: 'producer' })).user_id;
  await ok('POST', `/workspaces/${WS}/members`, { ...VIEWER, role: 'viewer' });
  const members = await ok('GET', `/workspaces/${WS}/members`);
  state.consumer ||= members.find((m) => m.email === CONSUMER.email).id;
  state.producer ||= members.find((m) => m.email === PRODUCER.email).id;
  // the producer is a member of a team of the console
  await ok('POST', `/workspaces/${WS}/teams/${state.team}/members`, { user_id: state.producer });
});

afterAll(async () => {
  try {
    await call('DELETE', `/workspaces/${WS}/apis/${state.api}`);
    await db`delete from applications where workspace_id = (select id from workspaces where slug = ${WS})`;
    await call('DELETE', `/workspaces/${WS}`);
    for (const who of [CONSUMER, PRODUCER, VIEWER])
      for (const u of await db`select id from users where email = ${who.email}`) {
        for (const t of ['sessions', 'team_members', 'workspace_members', 'notification_states', 'api_tokens']) await db.unsafe(`delete from ${t} where user_id = $1`, [u.id]);
        await db`delete from users where id = ${u.id}`.catch(() => null);
      }
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('a subscription granted from the console', () => {
  test('for a user of the portal who has no application: one made in their team, a plan of contract granted at once, they are told and see it', async () => {
    const app = await ok('POST', `/workspaces/${WS}/applications`, { name: `For the consumer ${RUN}`, for_user: state.consumer });
    const team = (await db`select side, personal from teams where id = ${app.team_id}`)[0];
    expect(team).toEqual({ side: 'portal', personal: true });
    // a plan out of self-service, with a manual validation, not visible to the consumer: granted, skipped
    const sub = await grant(app.id, PLANS.manual, { skip_validation: true, note: 'as agreed in the contract' });
    expect(sub.status).toBe('active');
    expect(sub.request.granted).toMatchObject({ skip_validation: true, payment: null, note: 'as agreed in the contract' });
    const told = await db`select face, kind, title, body from notifications where team_id = ${app.team_id}`;
    expect(told).toEqual([{ face: 'portal', kind: 'subscription.grant', title: `For the consumer ${RUN} — Partners of Granted ${RUN} 1.0.0: granted`, body: 'as agreed in the contract' }]);
    // the consumer sees it on the portal, with its key
    const portal = await session('portal', CONSUMER);
    const apps = (await portal('GET', '/applications')).body;
    expect(apps.map((a) => a.id)).toContain(app.id);
    const mine = (await portal('GET', `/applications/${app.id}`)).body;
    expect(mine.subscriptions.find((s) => s.id === sub.id).status).toBe('active');
    // the gateway serves its key
    const key = (await ok('GET', `/workspaces/${WS}/subscriptions/${sub.id}`)).credentials[0];
    const served = async () => (await fetch('http://localhost:8080/anything', { headers: { Host: DOMAIN, authorization: `Bearer ${key.bearer}` } })).status;
    for (let i = 0; i < 40 && (await served()) !== 200; i++) await Bun.sleep(500);
    expect(await served()).toBe(200);
  });

  test('the validation not skipped: to review, like a request', async () => {
    const app = await ok('POST', `/workspaces/${WS}/applications`, { name: `Reviewed ${RUN}`, for_user: state.consumer });
    const sub = await grant(app.id, PLANS.manual, { skip_validation: false });
    expect(sub.status).toBe('pending');
  });

  test('for a user of the console, in one of their teams; and for oneself — the terms and the usage not asked', async () => {
    // not a team of theirs
    const other = await ok('POST', `/workspaces/${WS}/teams`, { name: `Others ${RUN}` });
    expect((await call('POST', `/workspaces/${WS}/applications`, { name: 'Elsewhere', for_user: state.producer, team_id: other.id })).status).toBe(400);
    // a user of the console has several teams: one is chosen
    expect((await call('POST', `/workspaces/${WS}/applications`, { name: 'Somewhere', for_user: state.producer })).status).toBe(400);
    const app = await ok('POST', `/workspaces/${WS}/applications`, { name: `For the producer ${RUN}`, for_user: state.producer, team_id: state.team });
    const sub = await grant(app.id, PLANS.terms);
    expect(sub.status).toBe('active');
    expect(sub.request.terms_accepted).toBe(false);
    const told = await db`select face, link from notifications where team_id = ${state.team} and kind = 'subscription.grant'`;
    expect(told).toEqual([{ face: 'console', link: `/applications/${app.id}` }]);
    // for oneself: an application of a team of one's own, granted by the producer signed in
    const producer = await session('console', PRODUCER);
    const own = (await producer('POST', '/applications', { name: `Mine ${RUN}`, team_id: state.team })).body;
    const mine = await producer('POST', '/subscriptions', { api_id: state.api, plan_id: PLANS.manual, application_id: own.id, grant: {} });
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ status: 'active', request: { granted: { by: PRODUCER.email, skip_validation: true } } });
    // their applications, by user and side
    const listed = await ok('GET', `/workspaces/${WS}/applications?user=${state.producer}&side=console`);
    expect(listed.map((a) => a.name).sort()).toEqual([`For the producer ${RUN}`, `Mine ${RUN}`]);
  });

  test('nobody else grants: not a viewer, not a consumer; nor makes an application for someone else', async () => {
    const app = (await db`select id from applications where name = ${`Mine ${RUN}`}`)[0];
    const viewer = await session('console', VIEWER);
    expect((await viewer('POST', '/subscriptions', { api_id: state.api, plan_id: PLANS.terms, application_id: app.id, grant: {} })).status).toBe(403);
    expect((await viewer('POST', '/applications', { name: 'Not mine', for_user: state.consumer })).status).toBe(403);
    const consumer = await session('portal', CONSUMER);
    const theirs = (await consumer('GET', '/applications')).body[0];
    expect((await consumer('POST', '/subscriptions', { api_id: state.api, plan_id: PLANS.terms, application_id: theirs.id, grant: {} })).status).toBe(403);
    // the audit trail says who granted what
    const audited = await db`select summary from audit_events where action = 'subscription.grant' and workspace_id = (select id from workspaces where slug = ${WS})`;
    expect(audited.length).toBe(4);
  });
});
