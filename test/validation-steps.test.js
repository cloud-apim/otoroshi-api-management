// The validation of a plan in steps, end to end on the gateway: a plan asks its legal owner by email, then a CRM
// over HTTP, then the team of the API; the subscription is active once the three said yes, with the metadata the
// CRM gave, its key working. The CRM answers later, by the signed url it is given. A rejection at any step closes
// the request with its message; a call that fails is replayed, fails at its deadline, is run again by a producer;
// a request expires; the request keeps the steps of the snapshot it was made on.
//
// Needs the docker stack (mise run up).

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'steps-test-token';
config.webhooks.allowPrivate = true;

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');
const { workOnce } = await import('../server/domain/tasks.js');
const { validationSweep } = await import('../server/domain/workflow.js');
const { sign } = await import('../server/domain/webhooks.js');

const RUN = Date.now().toString(36);
const WS = `steps-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const DOMAIN = `steps-${RUN}.oto.tools`;
const PASSWORD = `pw-${RUN}-secret`;
const LEGAL = `legal-${RUN}@steps.test`;
const ids = {};
let cookie = null;
let server;

// the CRM: what it received, what it answers next
const crm = { received: [], answer: { status: 200, body: { decision: 'pending', message: 'ticket CRM-42 opened' } } };
const crmServer = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = await req.text();
    crm.received.push({ headers: Object.fromEntries(req.headers), body: JSON.parse(body) });
    return new Response(JSON.stringify(crm.answer.body), { status: crm.answer.status, headers: { 'content-type': 'application/json' } });
  },
});

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer steps-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function front(method, path, body, withCookie = true) {
  const res = await fetch(`${ROOT}/${WS}/front/api${path}`, { method, headers: { 'content-type': 'application/json', ...(withCookie && cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
async function drain() {
  for (let i = 0; i < 30; i++) if (!(await workOnce())) break;
}
const subOf = async (id) => (await db`select * from subscriptions where id = ${id}`)[0];
// the links the validator was sent, the most recent first
async function linksTo(address) {
  const items = (await ok('GET', `/settings/email/deliveries?q=${encodeURIComponent(address)}`)).items;
  const out = [];
  for (const m of items) out.push(/\/validate\/([\w-]+)/.exec((await ok('GET', `/settings/email/deliveries/${m.id}`)).text)?.[1]);
  return out;
}
const subscribe = async (plan, app) => (await front('POST', '/subscriptions', { api_id: ids.api, plan_id: plan, application_id: app })).body;

beforeAll(async () => {
  server = await start();
  ids.ws = (await ok('POST', '/workspaces', { name: `Steps ${RUN}`, slug: WS })).id;
  ids.makers = (await ok('POST', `/workspaces/${WS}/teams`, { name: 'Makers' })).id;
  const endpoint = await ok('POST', `/workspaces/${WS}/decision-endpoints`, { name: 'CRM', url: `http://localhost:${crmServer.port}/decide` });
  [ids.endpoint, ids.secret] = [endpoint.id, endpoint.secret];
  const api = await ok('POST', `/workspaces/${WS}/apis`, { name: 'Steps', version: '1.0.0', team_id: ids.makers, domain: DOMAIN, contextPath: '/' });
  const draft = api.draft;
  const base = { ...draft.plans[0], status: 'published', auth: { kind: 'apikey' } };
  draft.plans = [
    { ...base, name: 'Contract', validation: 'steps', steps: [{ kind: 'email', name: 'Legal', emails: [LEGAL], mode: 'any' }, { kind: 'http', name: 'CRM', endpointId: ids.endpoint, deadlineHours: 2 }, { kind: 'review' }] },
    { ...base, id: `${base.id}-crm`, name: 'Crm only', validation: 'steps', steps: [{ kind: 'http', endpointId: ids.endpoint, deadlineHours: 1 }] },
  ];
  // a step without what it needs is refused
  const bad = await call('PUT', `/workspaces/${WS}/apis/${api.id}/draft`, { draft: { ...draft, plans: [{ ...base, validation: 'steps', steps: [{ kind: 'email', emails: [] }] }] } });
  expect(JSON.stringify(bad.body)).toContain('the address of a validator at least');
  await ok('PUT', `/workspaces/${WS}/apis/${api.id}/draft`, { draft });
  await ok('POST', `/workspaces/${WS}/apis/${api.id}/publish`, { comment: 'first', deploy: true });
  const saved = (await ok('GET', `/workspaces/${WS}/apis/${api.id}`)).draft;
  [ids.api, ids.contract, ids.crmOnly] = [api.id, saved.plans[0].id, saved.plans[1].id];
  await drain();
  await ok('POST', `/workspaces/${WS}/members`, { email: `ann-${RUN}@steps.test`, name: 'Ann', password: PASSWORD, role: 'consumer' });
  cookie = (await front('POST', '/auth/login', { email: `ann-${RUN}@steps.test`, password: PASSWORD }, false)).cookie;
  ids.app = (await front('POST', '/applications', { name: 'Shop' })).body.id;
  ids.app2 = (await front('POST', '/applications', { name: 'Shop two' })).body.id;
  ids.app3 = (await front('POST', '/applications', { name: 'Shop three' })).body.id;
});

afterAll(async () => {
  try {
    if (ids.api) await call('DELETE', `/workspaces/${WS}/apis/${ids.api}`);
    await drain();
    await db`delete from applications where workspace_id = ${ids.ws}`;
    await call('DELETE', `/workspaces/${WS}`);
    for (const u of await db`select id from users where email like ${`%-${RUN}@steps.test`}`) await call('DELETE', `/users/${u.id}`);
    await db`delete from email_deliveries where address = ${LEGAL}`;
  } catch (e) {
    console.error('cleanup', e.message);
  }
  crmServer.stop(true);
  server?.stop(true);
});

describe('the validation of a plan in steps', () => {
  test('legal by email, then the CRM later, then the team: active with what the CRM gave', async () => {
    const sub = await subscribe(ids.contract, ids.app);
    expect(sub.status).toBe('pending');
    ids.sub = sub.id;
    expect(sub.process.steps.map((s) => s.kind)).toEqual(['email', 'http', 'review']);
    // the legal owner got a link to the portal, no account needed
    const [token] = await linksTo(LEGAL);
    expect(token).toBeTruthy();
    const view = await front('GET', `/validations/${token}`, null, false);
    expect(view.body).toMatchObject({ email: LEGAL, plan: 'Contract', application: 'Shop', requester: { name: 'Ann' }, step: { name: 'Legal', index: 1, of: 3 } });
    expect((await front('POST', `/validations/${token}`, { decision: 'accept', message: 'signed' }, false)).status).toBe(200);
    // used once
    expect((await front('GET', `/validations/${token}`, null, false)).status).toBe(404);
    // the CRM called, the request signed as the webhooks; it answers later
    await drain();
    const asked = crm.received.at(-1);
    expect(asked.body).toMatchObject({ type: 'subscription.validation', step: { name: 'CRM', index: 2, of: 3 }, plan: { name: 'Contract' }, application: { name: 'Shop' }, requester: { email: `ann-${RUN}@steps.test` } });
    const h = asked.headers;
    expect(h['webhook-signature']).toBe(`v1,${sign(ids.secret, h['webhook-id'], h['webhook-timestamp'], JSON.stringify(asked.body))}`);
    let s = await subOf(ids.sub);
    expect(s.process.at).toBe(1);
    expect(s.process.states[1].status).toBe('waiting');
    // the consumer is told where it stands
    const told = await db`select title from notifications where kind = 'subscription.step' and data->>'subscription_id' = ${ids.sub}`;
    expect(told[0].title).toBe('Shop — Contract: Legal accepted');
    // the CRM calls back, with metadata for the keys
    const back = await fetch(asked.body.callback_url.replace(/^https?:\/\/[^/]+/, ROOT).replace(`${ROOT}/`, `${ROOT}/`), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'accept', message: 'customer known', metadata: { tier: 'gold' } }) });
    expect(back.status).toBe(200);
    s = await subOf(ids.sub);
    expect(s.process.at).toBe(2);
    expect(s.own_metadata).toEqual({ tier: 'gold' });
    // the team of the API is told, and accepts: active, its key working
    expect((await db`select 1 from notifications where team_id = ${ids.makers} and kind = 'subscription.request' and data->>'subscription_id' = ${ids.sub}`).length).toBe(1);
    const done = await ok('POST', `/workspaces/${WS}/subscriptions/${ids.sub}/accept`, { message: 'welcome' });
    expect(done.status).toBe('active');
    await drain();
    const cred = (await ok('GET', `/workspaces/${WS}/subscriptions/${ids.sub}`)).credentials[0];
    let status;
    for (let i = 0; i < 40; i++) {
      status = (await fetch('http://localhost:8080/', { headers: { Host: DOMAIN, 'Otoroshi-Client-Id': cred.client_id, 'Otoroshi-Client-Secret': cred.client_secret } })).status;
      if (status === 200) break;
      await Bun.sleep(500);
    }
    expect(status).toBe(200);
    const actions = (await db`select action from audit_events where entity_id = ${ids.sub} and action like 'subscription.step.%' order by at`).map((e) => e.action);
    expect(actions).toEqual(['subscription.step.start', 'subscription.step.accept', 'subscription.step.wait', 'subscription.step.accept', 'subscription.step.accept']);
  });

  test('a rejection at a step closes the request with its message', async () => {
    const sub = await subscribe(ids.contract, ids.app2);
    const [token] = await linksTo(LEGAL);
    await front('POST', `/validations/${token}`, { decision: 'reject', message: 'no contract with this company' }, false);
    const s = await subOf(sub.id);
    expect(s.status).toBe('rejected');
    expect(s.review).toMatchObject({ decision: 'rejected', by: LEGAL, message: 'no contract with this company', step: 'Legal' });
    const [note] = await db`select body from notifications where kind = 'subscription.reject' and data->>'subscription_id' = ${sub.id}`;
    expect(note.body).toBe('no contract with this company');
  });

  test('a system that fails is called again, fails at its deadline, is run again by a producer', async () => {
    crm.answer = { status: 503, body: { error: 'down' } };
    const sub = await subscribe(ids.crmOnly, ids.app3);
    await drain();
    let s = await subOf(sub.id);
    expect(s.process.states[0]).toMatchObject({ status: 'calling', attempts: 1, error: 'CRM answered 503' });
    // its next try is due, after the deadline: failed, the producers told
    await db`update subscriptions set process = jsonb_set(jsonb_set(process, '{states,0,next_at}', to_jsonb(now() - interval '1 minute')), '{states,0,deadline_at}', to_jsonb(now() + interval '1 second')) where id = ${sub.id}`;
    await validationSweep();
    s = await subOf(sub.id);
    expect(s.process.states[0].status).toBe('failed');
    expect(s.process.states[0].error).toContain('no answer before its deadline');
    expect((await db`select 1 from notifications where team_id = ${ids.makers} and kind = 'subscription.step.failed' and data->>'subscription_id' = ${sub.id}`).length).toBe(1);
    // run again, the CRM back: accepted at once, with a name
    crm.answer = { status: 200, body: { decision: 'accept', name: 'Prod key' } };
    const again = await ok('POST', `/workspaces/${WS}/subscriptions/${sub.id}/step/retry`);
    expect(again.status).toBe('active');
    expect(again.name).toBe('Prod key');
  });

  test('a producer decides in the place of a step; a request expires; the steps are the snapshot’s', async () => {
    crm.answer = { status: 200, body: { decision: 'pending' } };
    const sub = await subscribe(ids.contract, (await front('POST', '/applications', { name: 'Shop four' })).body.id);
    const decided = await ok('POST', `/workspaces/${WS}/subscriptions/${sub.id}/accept`, { message: 'legal said yes on the phone' });
    expect(decided.process.states[0]).toMatchObject({ status: 'accepted', instead: true, by: 'admin@otoroshi.io' });
    // the plan changes: the request keeps its three steps
    const { draft } = await ok('GET', `/workspaces/${WS}/apis/${ids.api}`);
    draft.plans[0].steps = [{ kind: 'review' }];
    await ok('PUT', `/workspaces/${WS}/apis/${ids.api}/draft`, { draft });
    await ok('POST', `/workspaces/${WS}/apis/${ids.api}/publish`, { comment: 'review only', deploy: true });
    expect((await subOf(sub.id)).process.steps.length).toBe(3);
    // past its days, it expires
    await db`update subscriptions set process = jsonb_set(process, '{expires_at}', to_jsonb(now() - interval '1 minute')) where id = ${sub.id}`;
    await validationSweep();
    const s = await subOf(sub.id);
    expect(s.status).toBe('rejected');
    expect(s.review).toMatchObject({ decision: 'expired', message: 'the request expired before it was decided' });
  });
});
