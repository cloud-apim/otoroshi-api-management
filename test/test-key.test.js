// The test key of an API, end to end on the gateway: its team gives a key of the gateway — the credential of a
// subscription of its own, with small limits — in the testers of the API; a visitor of the portal without an
// account calls the API from its composer and from its reference (the proxy of Scalar) with it, never seeing
// it; beyond its quota the gateway says so and the visitor subscribes. For the people signed in only, when the
// team says so; taken away, the testers need a subscription again.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'testkey-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');
const { workOnce } = await import('../server/domain/tasks.js');

const RUN = Date.now().toString(36);
const WS = `testkey-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const DOMAIN = `trial-${RUN}.oto.tools`;
const PASSWORD = `pw-${RUN}-secret`;
const ids = {};
let cookie = null;
let server;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer testkey-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function front(method, path, body, withCookie = false) {
  const res = await fetch(`${ROOT}/${WS}/front/api${path}`, { method, headers: { 'content-type': 'application/json', ...(withCookie && cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, body: json, text, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
async function drain() {
  for (let i = 0; i < 30; i++) if (!(await workOnce())) break;
}
// the composer of the portal, with the test key
const tried = (withCookie = false) => front('POST', `/apis/${ids.api}/test`, { method: 'GET', path: '/', subscription_id: 'test-key' }, withCookie);
// the reference of the portal: Scalar through the proxy of the portal
const proxied = (query = '?with=test-key') => front('GET', `/test${query}${query ? '&' : '?'}scalar_url=${encodeURIComponent(`http://${DOMAIN}/`)}`);

beforeAll(async () => {
  server = await start();
  ids.ws = (await ok('POST', '/workspaces', { name: `Test key ${RUN}`, slug: WS })).id;
  ids.makers = (await ok('POST', `/workspaces/${WS}/teams`, { name: 'Makers' })).id;
  const api = await ok('POST', `/workspaces/${WS}/apis`, { name: 'Trial', version: '1.0.0', team_id: ids.makers, domain: DOMAIN, contextPath: '/' });
  const draft = api.draft;
  draft.plans = [
    { ...draft.plans[0], name: 'Public', status: 'published', validation: 'auto', auth: { kind: 'apikey' } },
    // the plan of the test key: not open to the consumers, a small quota
    { ...draft.plans[0], id: `${draft.plans[0].id}-try`, name: 'Try', status: 'published', subscribable: false, auth: { kind: 'apikey' }, quota: { daily: 3, monthly: 100 } },
  ];
  await ok('PUT', `/workspaces/${WS}/apis/${api.id}/draft`, { draft });
  await ok('POST', `/workspaces/${WS}/apis/${api.id}/publish`, { comment: 'first', deploy: true });
  ids.api = api.id;
  // the key of the team: a subscription of one of its applications to the plan Try
  const app = await ok('POST', `/workspaces/${WS}/applications`, { name: 'Trial tester', team_id: ids.makers });
  const sub = await ok('POST', `/workspaces/${WS}/subscriptions`, { api_id: api.id, plan_id: `${draft.plans[0].id}-try`, application_id: app.id, grant: { skip_validation: true, payment: 'offered' } });
  await drain();
  ids.cred = (await ok('GET', `/workspaces/${WS}/subscriptions/${sub.id}`)).credentials[0];
  await ok('POST', `/workspaces/${WS}/members`, { email: `ann-${RUN}@testkey.test`, name: 'ann', password: PASSWORD, role: 'consumer' });
  cookie = (await front('POST', '/auth/login', { email: `ann-${RUN}@testkey.test`, password: PASSWORD })).cookie;
});

afterAll(async () => {
  try {
    if (ids.api) await call('DELETE', `/workspaces/${WS}/apis/${ids.api}`);
    await drain();
    await db`delete from applications where workspace_id = ${ids.ws}`;
    await call('DELETE', `/workspaces/${WS}`);
    for (const u of await db`select id from users where email like ${`%-${RUN}@testkey.test`}`) await call('DELETE', `/users/${u.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the test key of an API', () => {
  test('none: the testers need a subscription', async () => {
    expect((await front('GET', `/apis/${ids.api}`)).body.test_key).toBe(false);
    expect((await tried()).status).toBe(401);
    expect((await proxied()).status).toBe(401);
  });

  test('given by its team: its secret sealed, masked, kept when sent back masked', async () => {
    const T = `/workspaces/${WS}/apis/${ids.api}/testers`;
    // a secret is needed
    expect((await call('PUT', T, { test_key: { client_id: ids.cred.client_id } })).status).toBe(400);
    const set = await ok('PUT', T, { test_key: { client_id: ids.cred.client_id, client_secret: ids.cred.client_secret } });
    expect(set.test_key).toMatchObject({ client_id: ids.cred.client_id, audience: 'everyone' });
    expect(set.test_key.client_secret).not.toBe(ids.cred.client_secret);
    expect(set.test_key.client_secret).toContain('••');
    await ok('PUT', T, { test_key: set.test_key });
    const [row] = await db`select testers from apis where id = ${ids.api}`;
    expect(JSON.stringify(row.testers)).not.toContain(ids.cred.client_secret);
    const [event] = await db`select * from audit_events where workspace_id = ${ids.ws} and action = 'api.testers' order by at desc limit 1`;
    expect(event.summary).toBe(`Trial 1.0.0: the test key ${ids.cred.client_id}, for everyone`);
    expect(JSON.stringify(event.data)).not.toContain(ids.cred.client_secret);
  });

  test('a visitor without an account calls the API with it, from the composer and the reference, never seeing it', async () => {
    const page = await front('GET', `/apis/${ids.api}`);
    expect(page.body.test_key).toBe(true);
    expect(page.text).not.toContain(ids.cred.client_secret);
    let r;
    for (let i = 0; i < 40; i++) {
      r = await tried();
      if (r.status === 200 && r.body.status === 200) break;
      await Bun.sleep(500);
    }
    expect(r.body.status).toBe(200);
    expect(r.text).not.toContain(ids.cred.client_secret);
    // the proxy of the reference adds it, whatever Scalar sent
    const p = await proxied();
    expect(p.status).toBe(200);
    // without it, the proxy sends what Scalar sent: nothing here
    expect((await proxied('')).status).toBe(401);
  });

  test('beyond its quota, the gateway says so: the visitor subscribes for a key of their own', async () => {
    // the quota of the plan Try is 3 a day: the calls above spent some of it
    let last;
    for (let i = 0; i < 6; i++) last = await tried();
    expect(last.body.status).toBe(429);
  });

  test('for the people signed in only, when its team says so; taken away, gone', async () => {
    const T = `/workspaces/${WS}/apis/${ids.api}/testers`;
    const set = await ok('GET', T);
    await ok('PUT', T, { test_key: { ...set.test_key, audience: 'signed_in' } });
    expect((await front('GET', `/apis/${ids.api}`)).body.test_key).toBe(false);
    expect((await tried()).status).toBe(401);
    expect((await front('GET', `/apis/${ids.api}`, null, true)).body.test_key).toBe(true);
    // signed in, the composer sends it (the quota is spent: the gateway answers, the product does not refuse)
    expect((await tried(true)).status).toBe(200);
    await ok('PUT', T, { test_key: null });
    expect((await ok('GET', T)).test_key).toBeNull();
    expect((await tried(true)).status).toBe(403);
  });

  test('made from a plan: the application of the API kept for it, its subscription referenced — a rotation followed —, closed when replaced or removed', async () => {
    const T = `/workspaces/${WS}/apis/${ids.api}/testers`;
    const { plans } = await ok('GET', `/workspaces/${WS}/apis/${ids.api}/plans`);
    const [pub, tryPlan] = [plans.find((p) => p.name === 'Public'), plans.find((p) => p.name === 'Try')];
    const made = (await ok('POST', `${T}/test-key`, { plan_id: pub.id })).test_key;
    expect(made).toMatchObject({ application_name: 'Trial 1.0.0 — test key', plan_name: 'Public', status: 'active', audience: 'everyone' });
    expect((await db`select team_id from applications where id = ${made.application_id}`)[0].team_id).toBe(ids.makers);
    await drain();
    // a visitor tries with it
    const call200 = async () => {
      let r;
      for (let i = 0; i < 40; i++) {
        r = await tried();
        if (r.body?.status === 200) return 200;
        await Bun.sleep(500);
      }
      return r.body?.status ?? r.status;
    };
    expect(await call200()).toBe(200);
    // its key made anew: the testers follow, nothing to copy
    const sub = await ok('GET', `/workspaces/${WS}/subscriptions/${made.subscription_id}`);
    await ok('POST', `/workspaces/${WS}/subscriptions/${made.subscription_id}/credentials/${sub.credentials[0].id}/rotate`);
    await drain();
    expect(await call200()).toBe(200);
    // another plan: the same application, the previous subscription closed
    const next = (await ok('POST', `${T}/test-key`, { plan_id: tryPlan.id, audience: 'signed_in' })).test_key;
    expect(next).toMatchObject({ application_id: made.application_id, plan_name: 'Try', audience: 'signed_in' });
    expect((await db`select status from subscriptions where id = ${made.subscription_id}`)[0].status).toBe('closed');
    // removed: its subscription closed too
    await ok('PUT', T, { test_key: null });
    expect((await db`select status from subscriptions where id = ${next.subscription_id}`)[0].status).toBe('closed');
    expect((await front('GET', `/apis/${ids.api}`)).body.test_key).toBe(false);
  });
});
