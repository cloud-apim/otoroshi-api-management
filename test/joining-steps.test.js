// Joining a portal through the steps of its review, against a real server: a portal asks a partner manager by email,
// then a directory over HTTP — which answers later and gives the metadata of the member —, then its administrators;
// the person is a member once the three said yes, with what the directory gave. A rejection at any step closes the
// request with its message; an administrator decides a step in its place, runs a failed one again; a request nobody
// decides expires, and the person asks again at once; the requests keep the steps of the portal they were made with.
//
// Needs postgres (mise run up); nothing reaches the gateway.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'jsteps-test-token';
config.webhooks.allowPrivate = true;

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');
const { workOnce } = await import('../server/domain/tasks.js');
const { validationSweep } = await import('../server/domain/workflow.js');
const { sign } = await import('../server/domain/webhooks.js');

const RUN = Date.now().toString(36);
const WS = `jsteps-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const PASSWORD = `pw-${RUN}-secret`;
const PARTNERS = `partners-${RUN}@jsteps.test`;
const email = (who) => `${who}-${RUN}@jsteps.test`;
const ids = {};
const cookies = {};
let server;

// the directory: what it received, what it answers next
const directory = { received: [], answer: { status: 200, body: { decision: 'pending', message: 'looking you up' } } };
const directoryServer = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = await req.text();
    directory.received.push({ headers: Object.fromEntries(req.headers), body: JSON.parse(body) });
    return new Response(JSON.stringify(directory.answer.body), { status: directory.answer.status, headers: { 'content-type': 'application/json' } });
  },
});

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer jsteps-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const ws = (p = '') => `/workspaces/${WS}${p}`;
async function front(who, method, path, body) {
  const res = await fetch(`${ROOT}/${WS}/front/api${path}`, { method, headers: { 'content-type': 'application/json', ...(who && cookies[who] ? { cookie: cookies[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
async function drain() {
  for (let i = 0; i < 30; i++) if (!(await workOnce())) break;
}
// the text of the last email sent to an address
async function mailTo(address) {
  const [m] = (await ok('GET', `/settings/email/deliveries?q=${encodeURIComponent(address)}`)).items;
  return m ? (await ok('GET', `/settings/email/deliveries/${m.id}`)).text : '';
}
// a sign-up, its email verified: it asks to join, the portal holding its new members
async function signup(who, answers = { organisation: `${who} & co` }) {
  await front(who, 'POST', '/auth/signup', { email: email(who), name: who, password: PASSWORD, answers, motivation: 'to build' });
  const r = await front(who, 'POST', '/auth/verify', { token: /[?&]token=([\w-]+)/.exec(await mailTo(email(who)))[1] });
  cookies[who] = r.cookie;
  return r.body;
}
const requestOf = async (who) => (await db`select r.* from membership_requests r join users u on u.id = r.user_id where r.workspace_id = ${ids.ws} and u.email = ${email(who)} order by r.created_at desc limit 1`)[0];
const tokenIn = (text) => /\/validate\/([\w-]+)/.exec(text)?.[1];

beforeAll(async () => {
  server = await start();
  ids.ws = (await ok('POST', '/workspaces', { name: `Joining steps ${RUN}`, slug: WS })).id;
  await ok('PUT', ws('/metadata-fields'), {
    fields: [
      { scope: 'member', key: 'organisation', label: 'Organisation', type: 'string', required: true, portal: true },
      { scope: 'member', key: 'tier', label: 'Tier', type: 'string' },
    ],
  });
  const endpoint = await ok('POST', ws('/decision-endpoints'), { name: 'Directory', url: `http://localhost:${directoryServer.port}/decide` });
  [ids.endpoint, ids.secret] = [endpoint.id, endpoint.secret];
});

afterAll(async () => {
  try {
    await call('DELETE', ws());
  } catch (e) {
    console.error('cleanup', e.message);
  }
  directoryServer.stop(true);
  server?.stop(true);
});

describe('joining a portal in steps', () => {
  test('the steps of the portal: checked, and a decision endpoint of the workspace', async () => {
    const set = (joining) => call('PUT', ws(), { portal: { joining } });
    expect((await set({ approval: true, steps: [{ kind: 'email', emails: [] }] })).status).toBe(400);
    expect((await set({ approval: true, steps: [{ kind: 'http', endpointId: 'dep_nowhere' }] })).status).toBe(400);
    const r = await set({
      approval: true,
      motivation: { enabled: true },
      requestDays: 10,
      steps: [
        { kind: 'email', name: 'Partners', emails: [PARTNERS], mode: 'any' },
        { kind: 'http', name: 'Directory', endpointId: ids.endpoint, deadlineHours: 2 },
        { kind: 'review' },
      ],
    });
    expect(r.status).toBe(200);
    expect(r.body.portal.joining).toMatchObject({ approval: true, requestDays: 10, steps: [{ kind: 'email' }, { kind: 'http' }, { kind: 'review' }] });
  });

  test('a partner by email, the directory later, then the administrators: a member, with what the directory gave', async () => {
    const asked = await signup('ann');
    expect(asked.joining).toMatchObject({ status: 'pending', request: { process: { at: 0, steps: [{ name: 'Partners', kind: 'email' }, { name: 'Directory', kind: 'http' }, { kind: 'review' }] } } });
    const req = await requestOf('ann');
    ids.ann = req.id;
    expect(new Date(req.process.expires_at) - new Date(req.created_at)).toBeGreaterThan(9.9 * 86400e3);
    // the partner manager: a link to the portal, no account needed — the email first goes through the queue
    await drain();
    const token = tokenIn(await mailTo(PARTNERS));
    expect(await mailTo(PARTNERS)).toContain(`ann (${email('ann')}) asks to join`);
    const view = await front(null, 'GET', `/validations/${token}`);
    expect(view.body).toMatchObject({ kind: 'membership', email: PARTNERS, person: { name: 'ann', email: email('ann') }, motivation: 'to build', answers: [{ label: 'Organisation', value: 'ann & co' }], step: { name: 'Partners', index: 1, of: 3 } });
    expect((await front(null, 'POST', `/validations/${token}`, { decision: 'accept', message: 'a partner indeed' })).status).toBe(200);
    expect((await front(null, 'GET', `/validations/${token}`)).status).toBe(404);
    // the person is told the step accepted them
    expect((await db`select * from notifications where workspace_id = ${ids.ws} and kind = 'membership.step'`).length).toBe(1);
    // the directory: called, signed as the webhooks, answers later
    await drain();
    const call1 = directory.received.at(-1);
    expect(call1.body).toMatchObject({ type: 'membership.validation', step: { name: 'Directory', index: 2, of: 3 }, person: { email: email('ann') }, answers: { metadata: { organisation: 'ann & co' }, motivation: 'to build' } });
    const h = call1.headers;
    expect(h['webhook-signature']).toBe(`v1,${sign(ids.secret, h['webhook-id'], h['webhook-timestamp'], JSON.stringify(call1.body))}`);
    expect((await requestOf('ann')).process.states[1].status).toBe('waiting');
    // it calls back: accepted, the tier of the member given
    const back = await fetch(call1.body.callback_url.replace(/^https?:\/\/[^/]+/, ROOT), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'accept', metadata: { tier: 'gold' } }) });
    expect(back.status).toBe(200);
    // the administrators: their review, told in the console
    const r = await requestOf('ann');
    expect([r.status, r.process.at, r.process.states[2].status, r.answers]).toEqual(['pending', 2, 'waiting', { organisation: 'ann & co', tier: 'gold' }]);
    expect((await front('ann', 'GET', '/portal')).body.user.role).toBeFalsy();
    const detail = await ok('POST', ws(`/membership-requests/${ids.ann}/accept`), { message: 'welcome' });
    expect(detail).toMatchObject({ status: 'accepted', member: 'consumer' });
    const member = (await ok('GET', ws('/members'))).find((m) => m.email === email('ann'));
    expect(member.metadata).toEqual({ organisation: 'ann & co', tier: 'gold' });
    const actions = (await db`select action from audit_events where workspace_id = ${ids.ws} and entity_id = ${ids.ann} order by at`).map((x) => x.action);
    expect(actions).toEqual(['membership.request', 'membership.step.start', 'membership.step.accept', 'membership.step.wait', 'membership.answers', 'membership.step.accept', 'membership.step.accept', 'membership.accept']);
  });

  test('rejected at a step: closed with its message, the person asks again after the delay', async () => {
    await signup('bea');
    await drain();
    const token = tokenIn(await mailTo(PARTNERS));
    await front(null, 'POST', `/validations/${token}`, { decision: 'reject', message: 'not one of ours' });
    const r = await requestOf('bea');
    expect([r.status, r.message, r.blocked]).toEqual(['rejected', 'not one of ours', false]);
    expect(new Date(r.retry_at) > new Date(Date.now() + 86400e3)).toBe(true);
    expect((await front('bea', 'GET', '/join')).body.state).toMatchObject({ status: 'rejected', message: 'not one of ours' });
  });

  test('an administrator decides a step in its place, runs a failed one again; refused for good', async () => {
    await signup('cid');
    await drain();
    const req = await requestOf('cid');
    // the partner step decided by an administrator, in its place: the directory is called next, and fails
    directory.answer = { status: 500, body: {} };
    await ok('POST', ws(`/membership-requests/${req.id}/accept`), { message: 'I know them' });
    let r = await requestOf('cid');
    expect([r.process.at, r.process.states[0]]).toMatchObject([1, { status: 'accepted', instead: true }]);
    await drain();
    r = await requestOf('cid');
    expect(r.process.states[1]).toMatchObject({ status: 'calling', attempts: 1, error: 'Directory answered 500' });
    // its deadline passed: failed, the administrators told
    await db`update membership_requests set process = jsonb_set(jsonb_set(process, '{states,1,deadline_at}', to_jsonb(now() - interval '1 minute')), '{states,1,next_at}', to_jsonb(now() - interval '1 minute')) where id = ${req.id}`;
    await validationSweep();
    r = await requestOf('cid');
    expect(r.process.states[1].status).toBe('failed');
    expect((await db`select * from notifications where workspace_id = ${ids.ws} and kind = 'membership.step.failed'`).length).toBeGreaterThan(0);
    // run again: it answers, rejects
    directory.answer = { status: 200, body: { decision: 'reject', message: 'unknown company' } };
    await ok('POST', ws(`/membership-requests/${req.id}/step/retry`));
    await drain();
    r = await requestOf('cid');
    expect([r.status, r.message]).toEqual(['rejected', 'unknown company']);
    // a request rejected for good by an administrator at a step: never again
    directory.answer = { status: 200, body: { decision: 'pending' } };
    await signup('dee');
    await drain();
    const dee = await requestOf('dee');
    await ok('POST', ws(`/membership-requests/${dee.id}/reject`), { message: 'no', retry: 'never' });
    expect(await requestOf('dee')).toMatchObject({ status: 'rejected', blocked: true, retry_at: null });
  });

  test('a request nobody decides expires; the person asks again at once, with the steps of the portal now', async () => {
    await signup('eli');
    const req = await requestOf('eli');
    await db`update membership_requests set process = jsonb_set(process, '{expires_at}', to_jsonb(now() - interval '1 minute')) where id = ${req.id}`;
    await validationSweep();
    const r = await requestOf('eli');
    expect([r.status, r.message]).toEqual(['rejected', 'the request expired before it was decided']);
    expect(new Date(r.retry_at) <= new Date()).toBe(true);
    // the portal changed meanwhile: the new request takes its steps, the old ones keep theirs
    await ok('PUT', ws(), { portal: { joining: { approval: true, steps: [] } } });
    const again = await front('eli', 'POST', '/join', { answers: { organisation: 'eli & co' } });
    expect(again.status).toBe(200);
    const next = await requestOf('eli');
    expect(next.id).not.toBe(req.id);
    expect(next.process.steps.map((s) => s.kind)).toEqual(['review']);
    expect(next.process.states[0].status).toBe('waiting');
    expect((await ok('GET', ws(`/membership-requests/${next.id}`))).process.steps).toHaveLength(1);
  });

  test('the person changes their answers — the review starts over —, or withdraws the request and asks again', async () => {
    await ok('PUT', ws(), { portal: { joining: { approval: true, motivation: { enabled: true }, steps: [{ kind: 'email', name: 'Partners', emails: [PARTNERS] }, { kind: 'review' }] } } });
    await signup('fay');
    await drain();
    const first = tokenIn(await mailTo(PARTNERS));
    await front(null, 'POST', `/validations/${first}`, { decision: 'accept' });
    let r = await requestOf('fay');
    expect([r.process.at, r.process.states[0].status]).toEqual([1, 'accepted']);
    // new answers: what the partner accepted changed — the review starts over at its first step, the same deadline
    const changed = await front('fay', 'PUT', '/join', { answers: { organisation: 'fay & sons' }, motivation: 'to build more' });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ status: 'pending', request: { answers: { organisation: 'fay & sons' }, motivation: 'to build more', process: { at: 0 } } });
    const after = await requestOf('fay');
    // (its first step starts again at once, or from the queue)
    expect([after.id, after.process.at, after.process.states[1].status, after.process.expires_at]).toEqual([r.id, 0, 'queued', r.process.expires_at]);
    expect(['queued', 'waiting']).toContain(after.process.states[0].status);
    expect(after.process.history).toMatchObject([{ reason: 'the answers changed', was_at: 1, states: [{ status: 'accepted' }, { status: 'waiting' }] }]);
    // answers checked as at the first time
    expect((await front('fay', 'PUT', '/join', { answers: {} })).status).toBe(400);
    // the partner asked again, with a new link
    await drain();
    const second = tokenIn(await mailTo(PARTNERS));
    expect(second).not.toBe(first);
    expect((await front(null, 'GET', `/validations/${second}`)).body.answers).toEqual([{ label: 'Organisation', value: 'fay & sons' }]);
    const actions = (await db`select action from audit_events where workspace_id = ${ids.ws} and entity_id = ${r.id} order by at`).map((x) => x.action);
    expect(actions).toContain('membership.change');
    expect(actions).toContain('membership.step.restart');
    // withdrawn: not a refusal — its links used up, a new request at once
    const gone = await front('fay', 'DELETE', '/join');
    expect(gone.body).toMatchObject({ status: 'none', withdrawn_at: expect.any(String) });
    expect((await requestOf('fay')).status).toBe('withdrawn');
    expect((await front(null, 'GET', `/validations/${second}`)).status).toBe(404);
    expect((await front('fay', 'DELETE', '/join')).status).toBe(400);
    expect((await front('fay', 'PUT', '/join', { answers: { organisation: 'x' } })).status).toBe(400);
    expect((await ok('GET', ws('/membership-requests?status=withdrawn'))).items.map((x) => x.email)).toContain(email('fay'));
    const again = await front('fay', 'POST', '/join', { answers: { organisation: 'fay & sons' }, motivation: 'again' });
    expect(again.body.status).toBe('pending');
    expect((await requestOf('fay')).id).not.toBe(r.id);
  });
});
