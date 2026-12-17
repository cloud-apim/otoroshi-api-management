// Notifications and emails in the language of their reader, the emails of a portal set in its design: a French
// consumer of a French portal reads in French the notification and the email of their accepted subscription,
// in the layout of the workspace; the workspace changes the text of that email in French and in English, and
// its readers get it in theirs.
//
// Needs the docker stack (mise run up). Sets no email transport for the time of the test — the emails are kept,
// and read —, and puts the settings back.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'language-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');
const { invalidateEmailSettings } = await import('../server/domain/email.js');
const { workOnce } = await import('../server/domain/tasks.js');

const RUN = Date.now().toString(36);
const WS = `language-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const PASSWORD = `pw-${RUN}-secret`;
const email = (who) => `${who}-${RUN}@language.test`;
const ids = {};
const cookies = {};
let server;
let saved;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer language-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function mine(who, method, path, body) {
  const res = await fetch(`${ROOT}/${WS}/front/api${path}`, { method, headers: { 'content-type': 'application/json', ...(cookies[who] ? { cookie: cookies[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json().catch(() => null);
  if (res.status >= 300) throw new Error(`${who} ${method} ${path} -> ${res.status} ${JSON.stringify(out)}`);
  return { body: out, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const w = (path) => `/workspaces/${WS}${path}`;
const drain = async () => {
  for (let i = 0; i < 8; i++) await workOnce();
};
// the last email of a kind written to a person, with what it says
async function lastMail(who, kind) {
  await drain();
  const m = (await ok('GET', `/settings/email/deliveries?q=${encodeURIComponent(email(who))}`)).items.find((x) => x.kind === kind);
  return m ? ok('GET', `/settings/email/deliveries/${m.id}`) : null;
}
// a subscription asked by a person, accepted by the workspace with a message
async function accepted(who, app) {
  const sub = (await mine(who, 'POST', '/subscriptions', { api_id: ids.api, plan_id: ids.plan, application_id: app })).body;
  expect(sub.status).toBe('pending');
  return ok('POST', w(`/subscriptions/${sub.id}/accept`), { message: 'Bienvenue / Welcome' });
}

beforeAll(async () => {
  server = await start();
  saved = (await db`select value from settings where key = 'email'`)[0]?.value || null;
  await ok('PUT', '/settings/email', { transport: 'none' });
  invalidateEmailSettings();
  // a French portal, its notifications sent by email
  ids.ws = (await ok('POST', '/workspaces', { name: `Langue ${RUN}`, slug: WS })).id;
  await ok('PUT', w(''), { portal: { languages: ['fr', 'en'], defaultLanguage: 'fr' } });
  await ok('PUT', w('/email'), { portal: { enabled: true } });
  // its theme: an accent of its own
  await ok('PUT', w('/portal/design'), { mode: 'themed', theme: { accent: '#7a1f5c' }, texts: { title: { fr: 'Développeurs Langue', en: 'Langue developers' } } });
  await ok('POST', w('/portal/publish'), { comment: 'theme' });
  const team = await ok('POST', w('/teams'), { name: 'Makers' });
  const api = await ok('POST', w('/apis'), { name: 'Atlas', version: '1.0.0', team_id: team.id, domain: `atlas-${RUN}.oto.tools`, contextPath: '/' });
  const draft = api.draft;
  draft.plans = [{ ...draft.plans[0], name: 'Or', status: 'published', validation: 'manual', auth: { kind: 'apikey' } }];
  await ok('PUT', w(`/apis/${api.id}/draft`), { draft });
  await ok('POST', w(`/apis/${api.id}/publish`), { comment: 'v1', deploy: true });
  ids.api = api.id;
  ids.plan = draft.plans[0].id;
  // zoe reads French — the portal she signs in from —, bob English
  for (const [who, lang] of [['zoe', 'fr'], ['bob', 'en']]) {
    await ok('POST', w('/members'), { email: email(who), name: who, password: PASSWORD, role: 'consumer' });
    cookies[who] = (await mine(null, 'POST', '/auth/login', { email: email(who), password: PASSWORD, lang })).cookie;
    ids[who] = (await mine(who, 'POST', '/applications', { name: `${who} app` })).body.id;
  }
});

afterAll(async () => {
  try {
    if (saved) await db`update settings set value = ${saved}, updated_at = now() where key = 'email'`;
    else await db`delete from settings where key = 'email'`;
    invalidateEmailSettings();
    if (ids.api) await call('DELETE', w(`/apis/${ids.api}`));
    await drain();
    await db`delete from email_deliveries where address like ${`%-${RUN}@language.test`}`;
    await db`delete from applications where workspace_id = ${ids.ws}`;
    await call('DELETE', w(''));
    for (const u of await db`select id from users where email like ${`%-${RUN}@language.test`}`) await call('DELETE', `/users/${u.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('in the language of the reader', () => {
  test('the account keeps the language its person last used', async () => {
    expect((await db`select lang from users where email = ${email('zoe')}`)[0].lang).toBe('fr');
    await mine('bob', 'PUT', '/me/lang', { lang: 'en' });
    expect((await db`select lang from users where email = ${email('bob')}`)[0].lang).toBe('en');
  });

  test('a French consumer reads the notification and the email of their accepted subscription in French, in the layout of the portal', async () => {
    await accepted('zoe', ids.zoe);
    const { body } = await mine('zoe', 'GET', '/notifications');
    expect(body.items[0]).toMatchObject({ kind: 'subscription.accept', title: 'zoe app — Or : acceptée', body: 'Bienvenue / Welcome' });
    // the same notification, read by a page in English
    expect((await mine('zoe', 'GET', '/notifications?lang=en')).body.items[0].title).toBe('zoe app — Or: accepted');
    const mail = await lastMail('zoe', 'subscription.accept');
    expect(mail.status).toBe('kept');
    expect(mail.subject).toBe('zoe app — Or : acceptée');
    expect(mail.text).toContain('Ouvrir:');
    expect(mail.text).toContain('du portail développeur de Développeurs Langue');
    // the layout of the portal: its name, its accent
    expect(mail.html).toContain('Développeurs Langue');
    expect(mail.html).toContain('#7a1f5c');
    // an English reader of the same portal reads English
    await accepted('bob', ids.bob);
    expect((await lastMail('bob', 'subscription.accept')).subject).toBe('bob app — Or: accepted');
  });

  test('the workspace writes that email in French and in English, previewed, then published', async () => {
    const emails = {
      kinds: {
        'subscription.accept': {
          fr: { subject: 'Bienvenue sur {% $plan %}', body: 'Votre application **{% $application %}** appelle désormais {% $api %}.\n\n{% button href=$link %}Voir mes clés{% /button %}' },
          en: { subject: 'Welcome to {% $plan %}', body: 'Your application **{% $application %}** now calls {% $api %}.\n\n{% button href=$link %}See my keys{% /button %}' },
        },
      },
      layout: { footer: { fr: 'L’équipe de {% $portal %}', en: 'The team of {% $portal %}' } },
    };
    // a text that does not hold is refused
    expect((await call('PUT', w('/portal/design'), { emails: { kinds: { 'subscription.nope': {} } } })).status).toBe(400);
    expect((await call('PUT', w('/portal/design'), { emails: { kinds: { 'subscription.accept': { fr: { subject: 'x' } } } } })).status).toBe(400);
    await ok('PUT', w('/portal/design'), { emails });
    // previewed with sample values, before it is published
    const preview = await ok('POST', w('/portal/emails/preview'), { kind: 'subscription.accept', lang: 'fr' });
    expect(preview.subject).toBe('Bienvenue sur Gold');
    expect(preview.text).toContain('Voir mes clés: https://portal.example.com/apps/app_01');
    const listed = (await ok('GET', w('/portal/emails'))).kinds.find((k) => k.kind === 'subscription.accept');
    expect(listed.set.sort()).toEqual(['en', 'fr']);
    expect(listed.variables).toEqual(expect.arrayContaining(['application', 'plan', 'link', 'portal']));
    // the draft is not what is sent: the published design is
    const second = (await mine('zoe', 'POST', '/applications', { name: 'zoe second' })).body.id;
    await accepted('zoe', second);
    expect((await lastMail('zoe', 'subscription.accept')).subject).toBe('zoe second — Or : acceptée');
    await ok('POST', w('/portal/publish'), { comment: 'emails' });
    const third = (await mine('zoe', 'POST', '/applications', { name: 'zoe third' })).body.id;
    await accepted('zoe', third);
    const fr = await lastMail('zoe', 'subscription.accept');
    expect(fr.subject).toBe('Bienvenue sur Or');
    expect(fr.text).toContain('Votre application zoe third appelle désormais Atlas 1.0.0.');
    expect(fr.text).toContain('L’équipe de Développeurs Langue');
    expect(fr.html).toContain('<strong>zoe third</strong>');
    const second2 = (await mine('bob', 'POST', '/applications', { name: 'bob second' })).body.id;
    await accepted('bob', second2);
    const en = await lastMail('bob', 'subscription.accept');
    expect(en.subject).toBe('Welcome to Or');
    expect(en.text).toContain('See my keys:');
    // the design carries them, as its folder does
    const doc = await ok('GET', w('/portal/document'));
    expect(doc.spec.emails.kinds['subscription.accept'].fr.subject).toBe('Bienvenue sur {% $plan %}');
  });

  test('the emails of the accounts of the portal, in its layout and the language of the page', async () => {
    await ok('PUT', w(''), { portal: { selfSignup: true } });
    await fetch(`${ROOT}/${WS}/front/api/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.7.${Date.now() % 250}.1` }, body: JSON.stringify({ email: email('liv'), name: 'liv', password: PASSWORD, lang: 'fr' }) });
    const mail = await lastMail('liv', 'account.verify');
    expect(mail.subject).toBe('Confirmez votre email pour créer votre compte sur Développeurs Langue');
    expect(mail.html).toContain('#7a1f5c');
    expect(mail.text).toContain('Créer mon compte: ');
  });
});
