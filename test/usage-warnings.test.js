// The consumers told before it counts: a key about to expire (the closest reminder its plan says, once), the secret of a
// key rotating (the next one given beside the current one, told when it is there and the day before the grace ends,
// the new one kept once the gateway replaced the current one), a quota of calls nearly spent as the gateway counts it
// (each share its plan says, once a day). Each one a notification of the team of the application and an event of the
// workspace, which its webhooks take.
//
// Needs the docker stack (mise run up): the gateway makes the keys and counts the calls.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'usage-warnings-token';

const { start } = await import('../server/main.js');
const { db, adb } = await import('../server/db/index.js');
const { oto } = await import('../server/otoroshi/client.js');
const { workOnce } = await import('../server/domain/tasks.js');
const { keySweep, usageSweep } = await import('../server/domain/usage-warnings.js');
const { normalizeDraft, validateDraft } = await import('../server/domain/model.js');

const RUN = Date.now().toString(36);
const WS = `warned-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const GATEWAY = process.env.OTOROSHI_GATEWAY || 'http://localhost:8080';
const NEXT = `next-secret-${RUN}-0123456789abcdef`;
let server;
const ids = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer usage-warnings-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const w = (path) => `/workspaces/${WS}${path}`;
const drain = async () => {
  for (let i = 0; i < 5; i++) await workOnce();
};
async function until(fn, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await fn()) return true;
    await Bun.sleep(400);
  }
  return false;
}
const gw = async (secret) => (await fetch(`${GATEWAY}/anything`, { headers: { host: ids.domain, authorization: 'Basic ' + btoa(`${ids.client}:${secret}`) } })).status;
const told = (kind) => db`select "values", face from notifications where team_id = ${ids.team} and kind = ${kind} order by created_at`;
const events = (action) => db`select data from audit_events where workspace_id = ${ids.ws} and action = ${action} order by id`;
const credential = async () => (await ok('GET', w(`/subscriptions/${ids.sub}`))).credentials.find((c) => c.client_id === ids.client);

beforeAll(async () => {
  server = await start();
  ids.ws = (await ok('POST', '/workspaces', { name: `Warned ${RUN}`, slug: WS })).id;
  ids.domain = `meter-${RUN}.oto.tools`;
  const api = await ok('POST', w('/apis'), { name: `Meter ${RUN}`, version: '1.0.0', domain: ids.domain, contextPath: '/' });
  ids.api = api.id;
  const draft = api.draft;
  draft.plans = [
    {
      ...draft.plans[0],
      status: 'published',
      validation: 'auto',
      auth: { kind: 'apikey', config: { ...draft.plans[0].auth.config, validityDays: 3, keyReminders: [7, 1], rotation: { enabled: true, everyHours: 744, graceHours: 48 } } },
      rateLimit: { enabled: false, calls: 10, windowMs: 1000 },
      quota: { daily: 10, monthly: null },
      usageWarnings: [50, 100],
    },
  ];
  await ok('PUT', w(`/apis/${api.id}/draft`), draft);
  await ok('POST', w(`/apis/${api.id}/publish`), { comment: 'warned', deploy: true });
  ids.team = (await ok('POST', w('/teams'), { name: 'Metered' })).id;
  ids.app = (await ok('POST', w('/applications'), { name: 'Meter reader', team_id: ids.team })).id;
  ids.sub = (await ok('POST', w('/subscriptions'), { api_id: api.id, plan_id: draft.plans[0].id, application_id: ids.app })).id;
  await drain();
  const c = (await ok('GET', w(`/subscriptions/${ids.sub}`))).credentials[0];
  ids.client = c.client_id;
  ids.secret = c.client_secret;
});

afterAll(async () => {
  try {
    await adb`delete from calls where req_id = ${`warned-${RUN}`}`;
    await call('DELETE', w(`/apis/${ids.api}`));
    await drain();
    await call('DELETE', w(''));
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the plan', () => {
  test('says its shares and its reminders: up to five, a share between 1 and 100 %, a reminder between 1 and 365 days', () => {
    const plan = (over) => normalizeDraft({ name: 'x', plans: [{ name: 'P', auth: { kind: 'apikey', config: { keyReminders: over.keyReminders } }, usageWarnings: over.usageWarnings }] });
    expect(plan({}).plans[0].usageWarnings).toEqual([80, 100]);
    expect(plan({}).plans[0].auth.config.keyReminders).toEqual([7, 1]);
    expect(plan({ usageWarnings: [100, '90', 90] }).plans[0].usageWarnings).toEqual([90, 100]);
    const errors = validateDraft(plan({ usageWarnings: [0, 150], keyReminders: [400] })).errors.map((e) => e.path);
    expect(errors).toContain('plans[0].usageWarnings');
    expect(errors).toContain('plans[0].auth.config.keyReminders');
  });
});

describe('a key', () => {
  test('about to expire: the closest reminder told, once — a notification and an event of the workspace', async () => {
    expect(await until(async () => !!(await oto.getApikey(ids.client))?.validUntil, 15000)).toBe(true);
    await keySweep();
    await keySweep();
    const notes = await told('credential.expiring');
    expect(notes.length).toBe(1);
    expect(notes[0].values).toMatchObject({ client_id: ids.client, plan: expect.any(String) });
    expect(notes[0].values.days).toBeGreaterThanOrEqual(2);
    expect(notes[0].values.days).toBeLessThanOrEqual(3);
    expect((await events('credential.expiring')).map((e) => e.data.client_id)).toEqual([ids.client]);
  });

  test('whose secret rotates: the next one given beside the current one, told when it is there and the day before; the new one kept once it replaced the current one', async () => {
    const key = await oto.getApikey(ids.client);
    await oto.updateApikey({ ...key, rotation: { ...key.rotation, nextSecret: NEXT } });
    await keySweep();
    let c = await credential();
    expect([c.client_secret, c.next_secret]).toEqual([ids.secret, NEXT]);
    expect(c.next_bearer).toBeTruthy();
    expect(Date.parse(c.rotation_ends_at) - Date.now()).toBeGreaterThan(47 * 3600000);
    expect((await told('credential.rotating')).map((n) => n.values.stage)).toEqual(['ready']);
    // the end of the grace within a day: told again, once
    await db`update credentials set warned = jsonb_set(warned, '{rotation,ends_at}', to_jsonb((now() + interval '1 hour')::text)) where client_id = ${ids.client}`;
    await keySweep();
    await keySweep();
    expect((await told('credential.rotating')).map((n) => n.values.stage)).toEqual(['ready', 'eve']);
    // the gateway replaced the secret: the product keeps the new one, and nobody is told again
    const now = await oto.getApikey(ids.client);
    await oto.updateApikey({ ...now, clientSecret: NEXT, rotation: { ...now.rotation, nextSecret: null } });
    await keySweep();
    c = await credential();
    expect([c.client_secret, c.next_secret, c.rotated_at !== null]).toEqual([NEXT, null, true]);
    expect((await events('credential.rotated')).length).toBe(1);
    expect((await told('credential.rotating')).length).toBe(2);
    expect(await until(async () => (await gw(NEXT)) === 200)).toBe(true);
  });
});

describe('a quota', () => {
  const spent = async () => (await oto.apikeyQuotas(ids.client)).currentCallsPerDay;
  const callUntil = async (n) => {
    while ((await spent()) < n) expect(await gw(NEXT)).toBe(200);
  };

  test('nearly spent: each share its plan says told once a day, as the gateway counts it', async () => {
    await callUntil(5);
    await usageSweep({ subscriptionIds: [ids.sub] });
    await usageSweep({ subscriptionIds: [ids.sub] });
    let notes = await told('subscription.quota');
    expect(notes.map((n) => [n.values.measure, n.values.percent, n.values.limit])).toEqual([['calls.day', 50, 10]]);
    await callUntil(10);
    await usageSweep({ subscriptionIds: [ids.sub] });
    notes = await told('subscription.quota');
    expect(notes.map((n) => n.values.percent)).toEqual([50, 100]);
    const day = new Date().toISOString().slice(0, 10);
    expect((await db`select usage_warnings from subscriptions where id = ${ids.sub}`)[0].usage_warnings).toEqual({ [`calls.day:${day}`]: [50, 100] });
    expect((await events('subscription.quota')).map((e) => e.data.percent)).toEqual([50, 100]);
  });

  test('read for the subscriptions whose calls arrived since the last sweep', async () => {
    await adb`insert into calls (at, req_id, workspace_id, api_id, subscription_id, method, path, status) values (now(), ${`warned-${RUN}`}, ${ids.ws}, ${ids.api}, ${ids.sub}, 'GET', '/anything', 200)`;
    const r = await usageSweep();
    expect(r.read).toBeGreaterThanOrEqual(1);
    // everything was told already
    expect((await told('subscription.quota')).length).toBe(2);
  });
});
