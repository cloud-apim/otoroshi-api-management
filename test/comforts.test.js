// Small comforts, end to end on the gateway: a subscription named by its consumer; a subscription suspended
// and resumed by its consumer — its key refused then served —, never what the team of the API suspended.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'comforts-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const WS = `comforts-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const DOMAIN = `pier-${RUN}.oto.tools`;
const PASSWORD = `pw-${RUN}-secret`;
const email = (who) => `${who}-${RUN}@comforts.test`;
const ids = {};
const cookies = {};
let server;

async function call(method, path, body, headers = {}) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer comforts-test-token', 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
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
const trail = (action) => db`select * from audit_events where workspace_id = ${ids.ws} and action = ${action} order by id`;

// what the gateway answers the key of the subscription, once it settled
async function gateway(wanted) {
  let last;
  for (let i = 0; i < 40; i++) {
    last = (await fetch('http://localhost:8080/', { headers: { Host: DOMAIN, 'Otoroshi-Client-Id': ids.cred.client_id, 'Otoroshi-Client-Secret': ids.cred.client_secret } })).status;
    if (wanted(last)) return last;
    await Bun.sleep(500);
  }
  return last;
}

beforeAll(async () => {
  server = await start();
  ids.ws = (await ok('POST', '/workspaces', { name: `Comforts ${RUN}`, slug: WS })).id;
  const makers = await ok('POST', `/workspaces/${WS}/teams`, { name: 'Makers' });
  const api = await ok('POST', `/workspaces/${WS}/apis`, { name: 'Pier', version: '1.0.0', team_id: makers.id, domain: DOMAIN, contextPath: '/' });
  const draft = api.draft;
  draft.plans = [{ ...draft.plans[0], status: 'published', validation: 'auto', auth: { kind: 'apikey' } }];
  await ok('PUT', `/workspaces/${WS}/apis/${api.id}/draft`, { draft });
  await ok('POST', `/workspaces/${WS}/apis/${api.id}/publish`, { comment: 'first', deploy: true });
  ids.api = api.id;
  ids.plan = draft.plans[0].id;
  for (const who of ['ann', 'bob']) {
    await ok('POST', `/workspaces/${WS}/members`, { email: email(who), name: who, password: PASSWORD, role: 'consumer' });
    cookies[who] = (await front(null, 'POST', '/auth/login', { email: email(who), password: PASSWORD })).cookie;
  }
  ids.app = (await mine('ann', 'POST', '/applications', { name: 'Pier client' })).id;
});

afterAll(async () => {
  try {
    if (ids.api) await call('DELETE', `/workspaces/${WS}/apis/${ids.api}`);
    await db`delete from applications where workspace_id = ${ids.ws}`;
    await call('DELETE', `/workspaces/${WS}`);
    for (const u of await db`select id from users where email like ${`%-${RUN}@comforts.test`}`) await call('DELETE', `/users/${u.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('a subscription named by its consumer', () => {
  test('named when it is made, renamed, and the name taken off', async () => {
    const sub = await mine('ann', 'POST', '/subscriptions', { api_id: ids.api, plan_id: ids.plan, application_id: ids.app, name: '  Production key  ' });
    expect(sub.name).toBe('Production key');
    ids.sub = sub.id;
    ids.cred = (await mine('ann', 'GET', `/applications/${ids.app}`)).subscriptions[0].credentials[0];
    expect((await mine('ann', 'PUT', `/subscriptions/${ids.sub}/name`, { name: 'CI' })).name).toBe('CI');
    expect((await mine('ann', 'GET', `/applications/${ids.app}`)).subscriptions[0].name).toBe('CI');
    // the console reads it beside the plan
    expect((await ok('GET', `/workspaces/${WS}/subscriptions/${ids.sub}`)).name).toBe('CI');
    expect((await front('ann', 'PUT', `/subscriptions/${ids.sub}/name`, { name: 'x'.repeat(81) })).status).toBe(400);
    // someone of another team does not name it
    expect((await front('bob', 'PUT', `/subscriptions/${ids.sub}/name`, { name: 'Mine' })).status).toBe(403);
    expect((await ok('PUT', `/workspaces/${WS}/subscriptions/${ids.sub}/name`, { name: null })).name).toBeNull();
    await mine('ann', 'PUT', `/subscriptions/${ids.sub}/name`, { name: 'Production key' });
    // named when made, it is the request; each rename after, in the trail
    expect((await trail('subscription.name')).map((e) => e.summary)).toEqual([`subscription ${ids.sub} named CI`, `subscription ${ids.sub} no longer named`, `subscription ${ids.sub} named Production key`]);
  });
});

describe('a subscription suspended by its consumer', () => {
  test('its key refused at once, then served again once resumed', async () => {
    expect(await gateway((s) => s === 200)).toBe(200);
    const suspended = await mine('ann', 'POST', `/subscriptions/${ids.sub}/suspend`);
    expect(suspended.status).toBe('suspended');
    expect(suspended.review).toMatchObject({ suspended_by: email('ann'), suspended_by_consumer: true });
    expect(await gateway((s) => s !== 200)).not.toBe(200);
    const resumed = await mine('ann', 'POST', `/subscriptions/${ids.sub}/resume`);
    expect(resumed.status).toBe('active');
    expect(await gateway((s) => s === 200)).toBe(200);
    expect((await trail('subscription.suspend')).at(-1).summary).toBe(`subscription ${ids.sub} suspended by its consumer`);
    expect((await trail('subscription.resume')).at(-1).summary).toBe(`subscription ${ids.sub} resumed by its consumer`);
  });

  test('never what the team of the API suspended; a producer takes a suspension over', async () => {
    await ok('POST', `/workspaces/${WS}/subscriptions/${ids.sub}/suspend`, { message: 'abuse', byConsumer: true });
    const r = await front('ann', 'POST', `/subscriptions/${ids.sub}/resume`);
    expect(r.status).toBe(403);
    expect(r.body.error).toContain('suspended by the team of the API');
    await ok('POST', `/workspaces/${WS}/subscriptions/${ids.sub}/resume`, {});
    // suspended by its consumer, then by a producer: the consumer no longer resumes it
    await mine('ann', 'POST', `/subscriptions/${ids.sub}/suspend`);
    const taken = await ok('POST', `/workspaces/${WS}/subscriptions/${ids.sub}/suspend`, { message: 'under review' });
    expect(taken.review).toMatchObject({ suspended_by_consumer: false, suspension_message: 'under review' });
    expect((await front('ann', 'POST', `/subscriptions/${ids.sub}/resume`)).status).toBe(403);
    await ok('POST', `/workspaces/${WS}/subscriptions/${ids.sub}/resume`, {});
    // nor what a missing payment suspended
    await mine('ann', 'POST', `/subscriptions/${ids.sub}/suspend`);
    await db`update subscriptions set payment = ${{ suspended_for_payment: true }} where id = ${ids.sub}`;
    expect((await front('ann', 'POST', `/subscriptions/${ids.sub}/resume`)).body.error).toContain('for want of payment');
    await db`update subscriptions set payment = ${{}} where id = ${ids.sub}`;
    expect((await mine('ann', 'POST', `/subscriptions/${ids.sub}/resume`)).status).toBe('active');
    // someone of another team neither suspends nor resumes it
    expect((await front('bob', 'POST', `/subscriptions/${ids.sub}/suspend`)).status).toBe(403);
  });
});

describe('the sessions of a person', () => {
  test('listed where they are signed in, one ended, then all of them', async () => {
    // a second session of ann, from another browser
    const other = await fetch(`${ROOT}/${WS}/front/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Second browser/1.0', 'x-forwarded-for': '10.1.2.3' }, body: JSON.stringify({ email: email('ann'), password: PASSWORD }) });
    cookies.annOther = other.headers.get('set-cookie').split(';')[0];
    const list = await ok('GET', `/users/${encodeURIComponent(email('ann'))}/sessions`);
    expect(list.length).toBe(2);
    expect(list.every((x) => x.face === 'portal' && x.workspace === WS && x.handle.length === 16)).toBe(true);
    const second = list.find((x) => x.user_agent === 'Second browser/1.0');
    expect(second.ip).toBe('10.1.2.3');
    // a session is named by a handle, never by what its cookie carries
    expect(JSON.stringify(list)).not.toContain(cookies.annOther.split('=')[1]);
    const annId = (await db`select id from users where email = ${email('ann')}`)[0].id;
    const ofAnn = (action) => db`select * from audit_events where action = ${action} and entity_id = ${annId} order by id`;
    expect((await ofAnn('user.sessions.read')).length).toBe(1);
    // the second one ended: signed out there, the first one still in
    expect(await ok('DELETE', `/users/${encodeURIComponent(email('ann'))}/sessions/${second.handle}`)).toEqual({ ended: 1 });
    expect((await front('annOther', 'GET', '/portal')).body.user).toBeNull();
    expect((await front('ann', 'GET', '/portal')).body.user.email).toBe(email('ann'));
    expect((await call('DELETE', `/users/${encodeURIComponent(email('ann'))}/sessions/nope`)).status).toBe(404);
    // all of them
    expect(await ok('DELETE', `/users/${encodeURIComponent(email('ann'))}/sessions`)).toEqual({ ended: 1 });
    expect((await front('ann', 'GET', '/portal')).body.user).toBeNull();
    expect((await ofAnn('user.sessions.end')).map((e) => e.summary)).toEqual([`a session of ${email('ann')} ended`, `every session of ${email('ann')} ended (1)`]);
    cookies.ann = (await front(null, 'POST', '/auth/login', { email: email('ann'), password: PASSWORD })).cookie;
  });
});

describe('a portal under maintenance', () => {
  test('its message to its visitors, its consumers not signed in, its administrators in', async () => {
    const m = await ok('PUT', `/workspaces/${WS}/portal/maintenance`, { enabled: true, message: { en: 'Back at noon.', fr: 'Retour à midi.' } });
    expect(m).toEqual({ enabled: true, message: { en: 'Back at noon.', fr: 'Retour à midi.' } });
    // what the portal is: its message
    expect((await front(null, 'GET', '/portal')).body.portal.maintenance).toEqual(m);
    // nothing else, even for a consumer already signed in
    const apis = await front('ann', 'GET', '/apis');
    expect(apis.status).toBe(503);
    expect(apis.body).toMatchObject({ maintenance: true });
    expect((await front(null, 'GET', '/apis')).status).toBe(503);
    // a consumer does not sign in, nor does anyone sign up
    expect((await front(null, 'POST', '/auth/login', { email: email('bob'), password: PASSWORD })).status).toBe(503);
    expect((await front(null, 'POST', '/auth/signup', { email: email('new'), name: 'new', password: PASSWORD })).status).toBe(503);
    // an administrator of the workspace signs in and uses it
    await ok('POST', `/workspaces/${WS}/members`, { email: email('ada'), name: 'ada', password: PASSWORD, role: 'admin' });
    const ada = await front(null, 'POST', '/auth/login', { email: email('ada'), password: PASSWORD });
    expect(ada.status).toBe(200);
    cookies.ada = ada.cookie;
    expect((await front('ada', 'GET', '/apis')).status).toBe(200);
    // the gateway serves the APIs as before
    expect(await gateway((s) => s === 200)).toBe(200);
    expect((await trail('portal.maintenance')).map((e) => e.summary)).toEqual([`the portal of Comforts ${RUN} put under maintenance: only its administrators sign in`]);
    // open again
    await ok('PUT', `/workspaces/${WS}/portal/maintenance`, { enabled: false });
    expect((await front('ann', 'GET', '/apis')).status).toBe(200);
    expect((await call('PUT', `/workspaces/${WS}/portal/maintenance`, { enabled: true, message: 'x'.repeat(2001) })).status).toBe(400);
  });
});
