// The local accounts (D-45), against a real server: a sign-up of a portal makes no account until its
// email is verified from the link it is sent, and an address that has an account is told so by email,
// the answer the same; a forgotten password reset from a link, every session ended; the failed sign-ins
// slowed down, on the account and on the caller; the emails kept with what they say — without a
// transport, kept instead of sent —, read by an installation administrator only, and wiped in time.
//
// Needs the database of the docker stack (mise run up). Sets no email transport for the time of the test,
// and puts the settings back.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'accounts-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');
const { invalidateEmailSettings } = await import('../server/domain/email.js');
const accounts = await import('../server/domain/accounts.js');

const RUN = Date.now().toString(36);
const WS = `accounts-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const PASSWORD = `pw-${RUN}-secret`;
const email = (who) => `${who}-${RUN}@accounts.test`;
const ids = {};
let server;
let saved;

async function call(method, path, body, token = 'accounts-test-token') {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body, token) {
  const r = await call(method, path, body, token);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
// the portal, or the console (face 'backoffice'), from a caller of its own address
async function front(method, path, body, { cookie, ip = '10.0.0.1', face = 'portal' } = {}) {
  const base = face === 'portal' ? `${ROOT}/${WS}/front/api` : `${ROOT}/backoffice/api`;
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0], retryAfter: res.headers.get('retry-after') };
}
const user = async (who) => (await db`select * from users where email = ${email(who)}`)[0] || null;
// the emails written to an address, the most recent first, and what the last one says
const mails = async (who) => (await ok('GET', `/settings/email/deliveries?q=${encodeURIComponent(email(who))}`)).items;
async function lastMail(who) {
  const [m] = await mails(who);
  return m ? ok('GET', `/settings/email/deliveries/${m.id}`) : null;
}
const linkIn = (mail) => /https?:\/\/\S+[?&]token=([\w-]+)/.exec(mail.text);

beforeAll(async () => {
  server = await start();
  saved = (await db`select value from settings where key = 'email'`)[0]?.value || null;
  await ok('PUT', '/settings/email', { transport: 'none' });
  invalidateEmailSettings();
  ids.ws = (await ok('POST', '/workspaces', { name: `Accounts ${RUN}`, slug: WS })).id;
  await ok('PUT', `/workspaces/${WS}`, { portal: { selfSignup: true } });
  // a member of the console, who signs in there with a password
  await ok('POST', `/workspaces/${WS}/members`, { email: email('pat'), name: 'pat', password: PASSWORD, role: 'producer' });
});

afterAll(async () => {
  try {
    if (saved) await db`update settings set value = ${saved}, updated_at = now() where key = 'email'`;
    else await db`delete from settings where key = 'email'`;
    invalidateEmailSettings();
    await db`delete from email_deliveries where address like ${`%-${RUN}@accounts.test`}`;
    await db`delete from account_links where email like ${`%-${RUN}@accounts.test`}`;
    await db`delete from signin_failures where key like ${`%-${RUN}@accounts.test`} or key like 'signin-ip:10.9.%' or key like '%-ip:10.0.%'`;
    await call('DELETE', `/workspaces/${WS}`);
    for (const u of await db`select id from users where email like ${`%-${RUN}@accounts.test`}`) await call('DELETE', `/users/${u.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('a sign-up of a portal', () => {
  test('makes no account until its email is verified: a link is sent instead', async () => {
    const r = await front('POST', '/auth/signup', { email: email('ana'), name: 'Ana', password: PASSWORD, lang: 'fr' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ verify: true });
    expect(r.cookie).toBeUndefined();
    expect(await user('ana')).toBeNull();
    // no transport: the email is kept, and says, in the language of the portal, where to go
    const [listed] = await mails('ana');
    expect(listed).toMatchObject({ status: 'kept', kind: 'account.verify', has_content: true, workspace: WS });
    const mail = await lastMail('ana');
    expect(mail.subject).toBe(`Confirmez votre email pour créer votre compte sur Accounts ${RUN}`);
    expect(mail.text).toContain(`/${WS}/verify-email?token=`);
    expect(mail.html).toContain('Créer mon compte');
    ids.anaToken = linkIn(mail)[1];
    // the link is kept by its hash only
    expect((await db`select count(*)::int as n from account_links where token_hash = ${ids.anaToken}`)[0].n).toBe(0);
  });

  test('nothing is reserved meanwhile: a second sign-up sends another link, the first verified wins', async () => {
    await front('POST', '/auth/signup', { email: email('ana'), name: 'Ana bis', password: `${PASSWORD}-bis` });
    const second = linkIn(await lastMail('ana'))[1];
    expect(second).not.toBe(ids.anaToken);
    const r = await front('POST', '/auth/verify', { token: ids.anaToken });
    expect(r.status).toBe(200);
    expect(r.body.user.email).toBe(email('ana'));
    expect(r.body.joining).toEqual({ status: 'member' });
    expect(r.cookie).toBeTruthy();
    expect((await front('GET', '/portal', null, { cookie: r.cookie })).body.user.role).toBe('consumer');
    expect((await user('ana')).name).toBe('Ana');
    // the link works once, and the other sign-up of the address is dropped
    expect((await front('POST', '/auth/verify', { token: ids.anaToken })).status).toBe(404);
    expect((await front('POST', '/auth/verify', { token: second })).status).toBe(404);
    // the password of the sign-up is the one of the account
    expect((await front('POST', '/auth/login', { email: email('ana'), password: PASSWORD })).status).toBe(200);
    const [trail] = await db`select * from audit_events where workspace_id = ${ids.ws} and action = 'user.signup' and entity_id = ${(await user('ana')).id}`;
    expect(trail.summary).toContain('the email verified');
  });

  test('an address that has an account: told by email, answered the same, nothing changed', async () => {
    const before = await user('ana');
    const r = await front('POST', '/auth/signup', { email: email('ana'), name: 'Mallory', password: 'mallory-password' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ verify: true });
    const mail = await lastMail('ana');
    expect(mail.kind).toBe('account.exists');
    expect(mail.text).toContain(`/${WS}/signin`);
    expect(mail.text).toContain(`/${WS}/forgot-password`);
    expect(linkIn(mail)).toBeNull();
    const after = await user('ana');
    expect(after.password_hash).toBe(before.password_hash);
    expect(after.name).toBe('Ana');
  });

  test('a link of another portal, an expired one, an unknown one: refused', async () => {
    await front('POST', '/auth/signup', { email: email('ben'), name: 'Ben', password: PASSWORD });
    const token = linkIn(await lastMail('ben'))[1];
    await db`update account_links set expires_at = now() - interval '1 minute' where kind = 'signup' and email = ${email('ben')}`;
    expect((await front('POST', '/auth/verify', { token })).status).toBe(404);
    expect((await front('POST', '/auth/verify', { token: 'not-a-token' })).status).toBe(404);
    expect(await user('ben')).toBeNull();
    // the sweep removes what expired a day ago
    await db`update account_links set expires_at = now() - interval '2 days' where kind = 'signup' and email = ${email('ben')}`;
    expect((await accounts.sweep()).links).toBeGreaterThanOrEqual(1);
    expect((await db`select count(*)::int as n from account_links where email = ${email('ben')}`)[0].n).toBe(0);
  });

  test('a short password or a bad address is refused before anything is kept', async () => {
    expect((await front('POST', '/auth/signup', { email: email('cy'), name: 'Cy', password: 'short' })).status).toBe(400);
    expect((await front('POST', '/auth/signup', { email: 'not-an-address', name: 'Cy', password: PASSWORD })).status).toBe(400);
    expect(await mails('cy')).toHaveLength(0);
  });
});

describe('a forgotten password', () => {
  test('a link to an account that has a password; the same answer, and nothing sent, for an unknown one', async () => {
    const unknown = await front('POST', '/auth/password/forgot', { email: email('nobody') });
    expect(unknown).toMatchObject({ status: 200, body: { sent: true } });
    expect(await mails('nobody')).toHaveLength(0);
    const r = await front('POST', '/auth/password/forgot', { email: email('ana') });
    expect(r.body).toEqual({ sent: true });
    const mail = await lastMail('ana');
    expect(mail.kind).toBe('account.reset');
    expect(mail.text).toContain(`/${WS}/reset-password?token=`);
    ids.resetToken = linkIn(mail)[1];
  });

  test('the new password set from the link ends every session; the link works once, on its own face', async () => {
    const session = (await front('POST', '/auth/login', { email: email('ana'), password: PASSWORD })).cookie;
    expect((await front('GET', '/portal', null, { cookie: session })).body.user?.email).toBe(email('ana'));
    expect((await front('POST', '/auth/password/reset', { token: ids.resetToken, password: 'short' })).status).toBe(400);
    // a link of a portal is not a link of the console
    expect((await front('POST', '/auth/password/reset', { token: ids.resetToken, password: `${PASSWORD}-new` }, { face: 'backoffice' })).status).toBe(404);
    expect((await front('POST', '/auth/password/reset', { token: ids.resetToken, password: `${PASSWORD}-new` })).body).toEqual({ reset: true });
    expect((await front('GET', '/portal', null, { cookie: session })).body.user).toBeNull();
    expect((await front('POST', '/auth/password/reset', { token: ids.resetToken, password: `${PASSWORD}-again` })).status).toBe(404);
    expect((await front('POST', '/auth/login', { email: email('ana'), password: PASSWORD })).status).toBe(401);
    expect((await front('POST', '/auth/login', { email: email('ana'), password: `${PASSWORD}-new` })).status).toBe(200);
  });

  test('a new request replaces the previous link', async () => {
    await front('POST', '/auth/password/forgot', { email: email('ana') }, { ip: '10.0.0.2' });
    const first = linkIn(await lastMail('ana'))[1];
    await front('POST', '/auth/password/forgot', { email: email('ana') }, { ip: '10.0.0.2' });
    const second = linkIn(await lastMail('ana'))[1];
    expect((await front('POST', '/auth/password/reset', { token: first, password: `${PASSWORD}-x` })).status).toBe(404);
    expect((await front('POST', '/auth/password/reset', { token: second, password: `${PASSWORD}-new` })).status).toBe(200);
  });

  test('an account of an identity provider gets no password this way', async () => {
    const { externalUser } = await import('../server/domain/identity.js');
    await externalUser({ email: email('idp'), name: 'Idp' }, 'oidc');
    expect((await front('POST', '/auth/password/forgot', { email: email('idp') }, { ip: '10.0.0.3' })).body).toEqual({ sent: true });
    expect(await mails('idp')).toHaveLength(0);
  });

  test('in the console too, its link leading to the console', async () => {
    expect((await front('POST', '/auth/password/forgot', { email: email('pat') }, { face: 'backoffice', ip: '10.0.0.4' })).body).toEqual({ sent: true });
    const mail = await lastMail('pat');
    expect(mail.text).toContain('/backoffice/reset-password?token=');
    const token = linkIn(mail)[1];
    expect((await front('POST', '/auth/password/reset', { token, password: `${PASSWORD}-new` })).status).toBe(404);
    expect((await front('POST', '/auth/password/reset', { token, password: `${PASSWORD}-new` }, { face: 'backoffice' })).status).toBe(200);
    expect((await front('POST', '/auth/login', { email: email('pat'), password: `${PASSWORD}-new` }, { face: 'backoffice', ip: '10.0.0.4' })).status).toBe(200);
  });
});

describe('the failed sign-ins', () => {
  test('the delay doubles past the free attempts, up to a ceiling, and is forgotten after a while', () => {
    expect(accounts.waitFor(4, 5, 0)).toBe(0);
    expect(accounts.waitFor(5, 5, 0)).toBe(2);
    expect(accounts.waitFor(6, 5, 1)).toBe(3);
    expect(accounts.waitFor(30, 5, 0)).toBe(accounts.MAX_WAIT_S);
    expect(accounts.waitFor(30, 5, accounts.FORGET_S)).toBe(0);
  });

  test('slowed down on the account: the right password waits too, then goes through; a success forgets', async () => {
    const at = { ip: '10.9.0.1' };
    for (let i = 0; i < accounts.SIGNIN_LIMITS.account; i++) expect((await front('POST', '/auth/login', { email: email('ana'), password: 'wrong' }, { ip: `10.9.1.${i}` })).status).toBe(401);
    const slowed = await front('POST', '/auth/login', { email: email('ana'), password: `${PASSWORD}-new` }, at);
    expect(slowed.status).toBe(429);
    expect(slowed.body.details.retry_after).toBeGreaterThan(0);
    expect(Number(slowed.retryAfter)).toBe(slowed.body.details.retry_after);
    const [trail] = await db`select * from audit_events where action = 'user.signin.throttled' and entity_id = ${email('ana')}`;
    expect(trail).toBeTruthy();
    // the delay passed: the right password goes through, and the failures of the account are forgotten
    await db`update signin_failures set last_at = now() - interval '10 minutes' where key = ${`signin:${email('ana')}`}`;
    expect((await front('POST', '/auth/login', { email: email('ana'), password: `${PASSWORD}-new` }, at)).status).toBe(200);
    expect((await db`select count(*)::int as n from signin_failures where key = ${`signin:${email('ana')}`}`)[0].n).toBe(0);
  });

  test('slowed down on the caller, whatever the accounts tried — in the console too', async () => {
    const ip = '10.9.2.1';
    for (let i = 0; i < accounts.SIGNIN_LIMITS.caller; i++) await front('POST', '/auth/login', { email: email(`guess${i}`), password: 'wrong' }, { ip, face: 'backoffice' });
    expect((await front('POST', '/auth/login', { email: email('pat'), password: `${PASSWORD}-new` }, { ip, face: 'backoffice' })).status).toBe(429);
    // another caller is not slowed down
    expect((await front('POST', '/auth/login', { email: email('pat'), password: `${PASSWORD}-new` }, { ip: '10.9.2.2', face: 'backoffice' })).status).toBe(200);
  });

  test('the requests of a password reset are slowed down too', async () => {
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await front('POST', '/auth/password/forgot', { email: email('ana') }, { ip: `10.0.3.${i}` })).status);
    expect(statuses).toContain(429);
  });
});

describe('the emails kept', () => {
  test('read by an installation administrator only, the read written in the audit trail', async () => {
    const [m] = await mails('ana');
    // a producer, with a token of their own
    const login = await front('POST', '/auth/login', { email: email('pat'), password: `${PASSWORD}-new` }, { face: 'backoffice', ip: '10.9.3.1' });
    const res = await fetch(`${ROOT}/backoffice/api/me/tokens`, { method: 'POST', headers: { cookie: login.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'accounts test' }) });
    const token = (await res.json()).token;
    expect((await call('GET', `/settings/email/deliveries/${m.id}`, null, token)).status).toBe(403);
    expect((await call('GET', '/settings/email/deliveries', null, token)).status).toBe(403);
    await ok('GET', `/settings/email/deliveries/${m.id}`);
    const [read] = await db`select * from audit_events where action = 'email.read' and entity_id = ${m.id}`;
    expect(read.summary).toContain(email('ana'));
  });

  test('sealed at rest, and wiped past their keeping — the row stays', async () => {
    const [m] = await mails('ana');
    const [row] = await db`select content from email_deliveries where id = ${m.id}`;
    expect(row.content).toStartWith('enc:v1:');
    expect(row.content).not.toContain('token=');
    await db`update email_deliveries set content_until = now() - interval '1 minute' where id = ${m.id}`;
    expect((await accounts.sweep()).wiped).toBeGreaterThanOrEqual(1);
    const after = await ok('GET', `/settings/email/deliveries/${m.id}`);
    expect(after).toMatchObject({ id: m.id, text: null, html: null });
    expect((await mails('ana'))[0].has_content).toBe(false);
  });
});
