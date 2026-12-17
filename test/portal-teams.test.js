// The teams of the portal, end to end on the gateway: an owner invites a colleague who has an
// account, and one who has none — told by email, who signs up from it and comes in without the review of a
// portal that holds its new members; the invitee accepts or declines; a member who is not an owner sees no
// secret when the team says so, and still calls through the portal; an owner removes a member and makes
// anew the secrets they saw; the team keeps an owner, and left by everyone it is closed, its keys revoked.
// The administrators of the workspace do the same from the admin API.
//
// Needs the docker stack (mise run up). Sets no email transport for the time of the test, and puts the
// settings back.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'teams-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');
const { oto } = await import('../server/otoroshi/client.js');
const { invalidateEmailSettings } = await import('../server/domain/email.js');

const RUN = Date.now().toString(36);
const WS = `teams-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const PASSWORD = `pw-${RUN}-secret`;
const email = (who) => `${who}-${RUN}@teams.test`;
const ids = {};
const cookies = {};
let server;
let saved;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer teams-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
// the portal, as a person signed in (a cookie) or not
async function front(who, method, path, body) {
  const res = await fetch(`${ROOT}/${WS}/front/api${path}`, { method, headers: { 'content-type': 'application/json', ...(cookies[who] ? { cookie: cookies[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
async function mine(who, method, path, body) {
  const r = await front(who, method, path, body);
  if (r.status >= 300) throw new Error(`${who} ${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function signIn(who) {
  const r = await front(null, 'POST', '/auth/login', { email: email(who), password: PASSWORD });
  if (r.status !== 200) throw new Error(`${who} cannot sign in: ${r.status}`);
  cookies[who] = r.cookie;
}
const userId = async (who) => (await db`select id from users where email = ${email(who)}`)[0]?.id || null;
const mails = async (who) => (await ok('GET', `/settings/email/deliveries?q=${encodeURIComponent(email(who))}`)).items;
const mailNamed = async (who, kind) => {
  const m = (await mails(who)).find((x) => x.kind === kind);
  return m ? ok('GET', `/settings/email/deliveries/${m.id}`) : null;
};
const noted = (who, kind) => db`select * from notifications n join users u on u.id = n.user_id where u.email = ${email(who)} and n.kind = ${kind}`;
const trail = (action) => db`select * from audit_events where workspace_id = ${ids.ws} and action = ${action} order by id`;
const partners = (who) => mine(who, 'GET', '/teams').then((list) => list.find((t) => t.id === ids.team) || null);

// the gateway takes a moment to pick up a key: called through the portal, with a subscription
async function tried(who, wanted) {
  let last;
  for (let i = 0; i < 40; i++) {
    last = await front(who, 'POST', `/apis/${ids.api}/test`, { method: 'GET', path: '/', subscription_id: ids.sub });
    if (last.status === 200 && wanted(last.body.status)) return last.body.status;
    await Bun.sleep(500);
  }
  return last.body?.status ?? last.status;
}

beforeAll(async () => {
  server = await start();
  saved = (await db`select value from settings where key = 'email'`)[0]?.value || null;
  await ok('PUT', '/settings/email', { transport: 'none' });
  invalidateEmailSettings();
  ids.ws = (await ok('POST', '/workspaces', { name: `Teams ${RUN}`, slug: WS })).id;
  // a portal anyone signs up to, that holds its new members for approval
  await ok('PUT', `/workspaces/${WS}`, { portal: { selfSignup: true, joining: { approval: true } } });
  const makers = await ok('POST', `/workspaces/${WS}/teams`, { name: 'Makers' });
  const api = await ok('POST', `/workspaces/${WS}/apis`, { name: 'Harbour', version: '1.0.0', team_id: makers.id, domain: `harbour-${RUN}.oto.tools`, contextPath: '/' });
  const draft = api.draft;
  draft.plans = [{ ...draft.plans[0], status: 'published', validation: 'auto', auth: { kind: 'apikey' } }];
  await ok('PUT', `/workspaces/${WS}/apis/${api.id}/draft`, { draft });
  await ok('POST', `/workspaces/${WS}/apis/${api.id}/publish`, { comment: 'first', deploy: true });
  ids.api = api.id;
  ids.plan = draft.plans[0].id;
  // ann and bob are users of the portal, added by an administrator; dee is a producer of the console
  for (const [who, role] of [['ann', 'consumer'], ['bob', 'consumer'], ['fay', 'consumer'], ['dee', 'producer']]) {
    await ok('POST', `/workspaces/${WS}/members`, { email: email(who), name: who, password: PASSWORD, role });
    if (role === 'consumer') await signIn(who);
  }
  // ann's team, its application, a key
  ids.team = (await mine('ann', 'POST', '/teams', { name: 'Partners' })).id;
  ids.app = (await mine('ann', 'POST', '/applications', { name: 'Partner app', team_id: ids.team })).id;
  const sub = await mine('ann', 'POST', '/subscriptions', { api_id: ids.api, plan_id: ids.plan, application_id: ids.app });
  expect(sub.status).toBe('active');
  ids.sub = sub.id;
});

afterAll(async () => {
  try {
    if (saved) await db`update settings set value = ${saved}, updated_at = now() where key = 'email'`;
    else await db`delete from settings where key = 'email'`;
    invalidateEmailSettings();
    if (ids.api) await call('DELETE', `/workspaces/${WS}/apis/${ids.api}`);
    await db`delete from email_deliveries where address like ${`%-${RUN}@teams.test`}`;
    await db`delete from account_links where email like ${`%-${RUN}@teams.test`}`;
    await db`delete from applications where workspace_id = ${ids.ws}`;
    await call('DELETE', `/workspaces/${WS}`);
    for (const u of await db`select id from users where email like ${`%-${RUN}@teams.test`}`) await call('DELETE', `/users/${u.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('invitations', () => {
  test('a person of the portal is invited, told on the portal, and accepts', async () => {
    expect(await mine('ann', 'POST', `/teams/${ids.team}/invitations`, { email: email('bob') })).toEqual({ invited: true });
    // invited is not a member yet
    expect((await partners('ann')).members.map((m) => m.email)).toEqual([email('ann')]);
    expect((await partners('ann')).invitations.map((i) => [i.email, i.role])).toEqual([[email('bob'), 'member']]);
    expect(await partners('bob')).toBeNull();
    const [note] = await noted('bob', 'team.invite');
    expect(note).toMatchObject({ face: 'portal', link: '/teams' });
    expect(note.title).toBe(`ann invites you to the team Partners`);
    const [inv] = await mine('bob', 'GET', '/teams/invitations');
    expect(inv).toMatchObject({ team_id: ids.team, team_name: 'Partners', role: 'member', invited_by_email: email('ann') });
    expect(await mine('bob', 'POST', `/teams/invitations/${inv.id}/accept`)).toMatchObject({ joined: true, role: 'member' });
    expect((await partners('bob')).members.map((m) => [m.email, m.role])).toEqual([[email('ann'), 'owner'], [email('bob'), 'member']]);
    expect((await partners('bob')).my_role).toBe('member');
    // once only; the owner is told
    expect((await front('bob', 'POST', `/teams/invitations/${inv.id}/accept`)).status).toBe(404);
    expect((await noted('ann', 'team.join')).length).toBe(1);
    expect((await trail('team.join')).map((e) => e.summary)).toEqual([`${email('bob')} joined Partners as member, invited`]);
  });

  test('an address without an account gets a link to sign up; signed up, it comes in without the review, and accepts', async () => {
    expect(await mine('ann', 'POST', `/teams/${ids.team}/invitations`, { email: email('cid'), role: 'member', lang: 'fr' })).toEqual({ invited: true });
    const mail = await mailNamed('cid', 'team.invite');
    expect(mail.status).toBe('kept');
    expect(mail.subject).toBe(`ann vous invite dans l’équipe Partners sur Teams ${RUN}`);
    expect(mail.text).toContain(`/${WS}/signup?next=/teams`);
    // the sign-up of the portal, its email verified
    expect((await front(null, 'POST', '/auth/signup', { email: email('cid'), name: 'cid', password: PASSWORD })).status).toBe(200);
    const verify = await mailNamed('cid', 'account.verify');
    const token = /[?&]token=([\w-]+)/.exec(verify.text)[1];
    const r = await front(null, 'POST', '/auth/verify', { token });
    expect(r.status).toBe(200);
    // the portal holds its new members for approval: the invitation lets them in
    expect(r.body.joining).toEqual({ status: 'member' });
    cookies.cid = r.cookie;
    expect((await db`select count(*)::int as n from membership_requests where user_id = ${await userId('cid')}`)[0].n).toBe(0);
    const [join] = (await trail('membership.join')).filter((e) => e.summary.includes(email('cid')));
    expect(join.summary).toBe(`${email('cid')} joined the portal, invited to a team`);
    const [inv] = await mine('cid', 'GET', '/teams/invitations');
    await mine('cid', 'POST', `/teams/invitations/${inv.id}/accept`);
    expect((await partners('cid')).members.map((m) => m.email)).toContain(email('cid'));
  });

  test('declined, the owners are told; cancelled, it is gone', async () => {
    await mine('ann', 'POST', `/teams/${ids.team}/invitations`, { email: email('fay') });
    const [inv] = await mine('fay', 'GET', '/teams/invitations');
    expect(await mine('fay', 'POST', `/teams/invitations/${inv.id}/decline`)).toEqual({ declined: true });
    expect(await partners('fay')).toBeNull();
    expect((await noted('ann', 'team.invite.decline')).length).toBe(1);
    // an invitation taken back by the owner
    await mine('ann', 'POST', `/teams/${ids.team}/invitations`, { email: email('gil') });
    const waiting = (await partners('ann')).invitations.find((i) => i.email === email('gil'));
    await mine('ann', 'DELETE', `/teams/${ids.team}/invitations/${waiting.id}`);
    expect((await partners('ann')).invitations.map((i) => i.email)).not.toContain(email('gil'));
    expect((await trail('team.invite.cancel')).length).toBe(1);
  });

  test('a member of the console is not taken, and the answer says nothing; a member does not invite', async () => {
    expect(await mine('ann', 'POST', `/teams/${ids.team}/invitations`, { email: email('dee') })).toEqual({ invited: true });
    expect(await mailNamed('dee', 'team.invite')).toBeNull();
    expect((await noted('dee', 'team.invite')).length).toBe(0);
    expect((await front('bob', 'POST', `/teams/${ids.team}/invitations`, { email: email('hal') })).status).toBe(403);
    expect((await front('bob', 'PUT', `/teams/${ids.team}/members/${await userId('cid')}`, { role: 'owner' })).status).toBe(403);
    expect((await front('bob', 'DELETE', `/teams/${ids.team}/members/${await userId('cid')}`)).status).toBe(403);
    // a personal team takes nobody
    const own = (await mine('ann', 'GET', '/teams')).find((t) => t.personal);
    expect((await front('ann', 'POST', `/teams/${own.id}/invitations`, { email: email('bob') })).status).toBe(400);
  });
});

describe('who sees the secrets', () => {
  test('every member by default; its owners only when the team says so', async () => {
    const asBob = await mine('bob', 'GET', `/applications/${ids.app}`);
    expect(asBob.secrets_hidden).toBe(false);
    ids.secret = asBob.subscriptions[0].credentials[0].client_secret;
    expect(ids.secret).toBeTruthy();
    // a member does not choose
    expect((await front('bob', 'PUT', `/teams/${ids.team}`, { secrets: 'owners' })).status).toBe(403);
    expect((await mine('ann', 'PUT', `/teams/${ids.team}`, { secrets: 'owners' })).secrets).toBe('owners');
    const hidden = await mine('bob', 'GET', `/applications/${ids.app}`);
    expect(hidden.secrets_hidden).toBe(true);
    const [cred] = hidden.subscriptions[0].credentials;
    expect(cred.client_id).toBeTruthy();
    expect(cred.client_secret).toBeUndefined();
    expect(cred.bearer).toBeUndefined();
    expect(cred.hidden).toBe(true);
    // nor read to try the API in the browser, nor made anew
    expect((await front('bob', 'GET', `/apis/${ids.api}/my-subscriptions/${ids.sub}/credential`)).status).toBe(403);
    expect((await mine('bob', 'GET', `/apis/${ids.api}/my-subscriptions`))[0].secrets_hidden).toBe(true);
    expect((await front('bob', 'POST', `/subscriptions/${ids.sub}/credentials/${cred.id}/rotate`)).status).toBe(403);
    // the owners see them
    expect((await mine('ann', 'GET', `/applications/${ids.app}`)).subscriptions[0].credentials[0].client_secret).toBe(ids.secret);
    expect((await mine('ann', 'GET', `/apis/${ids.api}/my-subscriptions/${ids.sub}/credential`)).bearer).toBeTruthy();
    // and the trail says who chose
    expect((await trail('team.update')).at(-1).summary).toBe('team Partners updated: its secrets seen by its owners only');
  });

  test('a member who does not see them still calls with them, through the portal', async () => {
    expect(await tried('bob', (s) => s === 200)).toBe(200);
  });
});

describe('roles, members removed, teams left', () => {
  test('a team keeps an owner', async () => {
    const ann = await userId('ann');
    expect((await front('ann', 'PUT', `/teams/${ids.team}/members/${ann}`, { role: 'member' })).status).toBe(400);
    expect((await front('ann', 'DELETE', `/teams/${ids.team}/members/${ann}`)).body.error).toContain('last owner');
    await mine('ann', 'PUT', `/teams/${ids.team}/members/${await userId('cid')}`, { role: 'owner' });
    expect((await partners('cid')).my_role).toBe('owner');
  });

  test('an owner removes a member, and makes anew the secrets they saw', async () => {
    await mine('ann', 'PUT', `/teams/${ids.team}`, { secrets: 'members' });
    const r = await mine('cid', 'DELETE', `/teams/${ids.team}/members/${await userId('bob')}?rotate=true`);
    expect(r).toMatchObject({ removed: true, closed: null, failed: [] });
    expect(r.rotated).toBe(1);
    // they no longer see the team, nor its application
    expect(await partners('bob')).toBeNull();
    expect((await front('bob', 'GET', `/applications/${ids.app}`)).status).toBe(403);
    const [note] = await noted('bob', 'team.member.remove');
    expect(note.title).toBe('You are no longer a member of the team Partners');
    // the secret they saw stops working on the gateway
    const now = (await mine('ann', 'GET', `/applications/${ids.app}`)).subscriptions[0].credentials[0];
    expect(now.client_secret).not.toBe(ids.secret);
    expect((await oto.getApikey(now.client_id)).clientSecret).toBe(now.client_secret);
    expect((await trail('team.member.remove')).at(-1).summary).toBe(`${email('bob')} removed from Partners`);
  });

  test('a member leaves; the last one closes the team, its keys revoked', async () => {
    const r = await mine('cid', 'DELETE', `/teams/${ids.team}/members/${await userId('cid')}`);
    expect(r).toMatchObject({ removed: true, closed: null, rotated: 0 });
    expect((await trail('team.leave')).map((e) => e.summary)).toEqual([`${email('cid')} left Partners`]);
    const clientId = (await mine('ann', 'GET', `/applications/${ids.app}`)).subscriptions[0].credentials[0].client_id;
    const last = await mine('ann', 'DELETE', `/teams/${ids.team}/members/${await userId('ann')}`);
    expect(last.closed).toEqual({ applications: 1, subscriptions: 1 });
    expect((await db`select count(*)::int as n from teams where id = ${ids.team}`)[0].n).toBe(0);
    // its subscription closed first — gone with its application —, the trail says so
    expect((await db`select count(*)::int as n from audit_events where action = 'subscription.close' and entity_id = ${ids.sub}`)[0].n).toBe(1);
    expect((await trail('team.delete')).at(-1).summary).toBe('team Partners left by everyone, deleted: 1 application(s), 1 subscription(s) closed');
    // the gateway no longer takes its key
    let key = await oto.getApikey(clientId);
    for (let i = 0; i < 20 && key && key.enabled !== false; i++) {
      await Bun.sleep(500);
      key = await oto.getApikey(clientId);
    }
    expect(!key || key.enabled === false).toBe(true);
  });
});

describe('the administrators of the workspace', () => {
  test('read and act from the admin API', async () => {
    const team = await mine('fay', 'POST', '/teams', { name: 'Fay team' });
    await mine('fay', 'POST', '/applications', { name: 'Fay app', team_id: team.id });
    // they invite, see the invitations, take one back
    await ok('POST', `/workspaces/${WS}/teams/${team.id}/invitations`, { email: email('ann'), role: 'owner' });
    const read = await ok('GET', `/workspaces/${WS}/teams/${team.id}`);
    expect(read).toMatchObject({ side: 'portal', secrets: 'members', can_manage: true });
    expect(read.invitations.map((i) => [i.email, i.role])).toEqual([[email('ann'), 'owner']]);
    const [inv] = await mine('ann', 'GET', '/teams/invitations');
    expect(inv.team_id).toBe(team.id);
    await mine('ann', 'POST', `/teams/invitations/${inv.id}/accept`);
    // who sees the secrets, set there; the last owner kept
    expect((await ok('PUT', `/workspaces/${WS}/teams/${team.id}`, { secrets: 'owners' })).secrets).toBe('owners');
    expect((await call('PUT', `/workspaces/${WS}/teams/${(await ok('GET', `/workspaces/${WS}/teams?side=console`))[0].id}`, { secrets: 'owners' })).status).toBe(400);
    await ok('POST', `/workspaces/${WS}/teams/${team.id}/members`, { user_id: await userId('fay'), role: 'member' });
    const demote = await call('POST', `/workspaces/${WS}/teams/${team.id}/members`, { user_id: await userId('ann'), role: 'member' });
    expect(demote.status).toBe(400);
    // a member removed there, as an owner would
    const removed = await ok('DELETE', `/workspaces/${WS}/teams/${team.id}/members/${await userId('fay')}`);
    expect(removed.members.map((m) => m.email)).toEqual([email('ann')]);
    // the export of the workspace keeps who sees the secrets
    const doc = await ok('GET', `/workspaces/${WS}/export`);
    expect(doc.teams.find((t) => t.id === team.id)).toMatchObject({ side: 'portal', secrets: 'owners' });
  });
});
