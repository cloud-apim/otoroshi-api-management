// The local accounts of the installation: the email of a sign-up on a portal verified before the
// account exists, a forgotten password reset by a link, the failed sign-ins slowed down. The product
// does not manage the life of accounts — an identity provider does —, but the local accounts it offers
// get that minimum; two-factor authentication stays the identity provider's.
//
// A link is a token sent by email, kept by its hash, single use, until it expires. Nothing is reserved
// while a sign-up waits: whoever reads the mailbox gets the account. The answers never tell whether an
// email has an account. Without an email transport, the emails are kept for the installation
// administrators to read, in Global settings › Email (email.js).

import { randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { db, newId } from '../db/index.js';
import { badRequest, notFound, tooMany } from '../http/router.js';
import { audit } from './audit.js';
import { deliver } from './email.js';
import { portalUrl } from '../portal-exposure.js';
import { findUserByEmail } from './identity.js';

export const SIGNUP_HOURS = 24;
export const RESET_MINUTES = 30;
export const PASSWORD_MIN = 8;

const hashToken = (token) => new Bun.CryptoHasher('sha256').update(String(token || '')).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const EMAIL = /^[^@\s]+@[^@\s]+$/;
const lower = (email) => String(email || '').trim().toLowerCase();

export function checkNewPassword(password) {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) throw badRequest(`the password must have at least ${PASSWORD_MIN} characters`);
  if (password.length > 1024) throw badRequest('the password is too long');
}

// ---------------------------------------------------------------- attempts slowed down

// Past `free` failures of a key, each attempt waits a delay that doubles at each failure — 2 s, 4 s,
// 8 s… — up to MAX_WAIT_S; the failures of a key are forgotten FORGET_S after its last one. Never a
// lock-out: whoever knows the password gets in once the delay has passed.
export const MAX_WAIT_S = 900;
export const FORGET_S = 3600;

// the seconds an attempt still waits, after `count` failures, the last one `since` seconds ago
export function waitFor(count, free, since) {
  if (since >= FORGET_S || count < free) return 0;
  return Math.max(0, Math.ceil(Math.min(2 ** (count - free + 1), MAX_WAIT_S) - since));
}

// the keys of an attempt: the account, and the caller — so that many accounts are not tried in a row
// from one address
export const SIGNIN_LIMITS = { account: 5, caller: 30 };
const REQUEST_LIMITS = { account: 3, caller: 20 };
const keysOf = (kind, email, ip, limits) => [
  ...(email ? [{ key: `${kind}:${lower(email)}`, free: limits.account }] : []),
  ...(ip ? [{ key: `${kind}-ip:${ip}`, free: limits.caller }] : []),
];

// the seconds the attempt waits, the longest of its keys
export async function wait(keys) {
  if (!keys.length) return 0;
  const rows = await db`select key, count, extract(epoch from now() - last_at)::float as since from signin_failures where key in ${db(keys.map((k) => k.key))}`;
  let out = 0;
  for (const k of keys) {
    const r = rows.find((x) => x.key === k.key);
    if (r) out = Math.max(out, waitFor(r.count, k.free, r.since));
  }
  return out;
}

// a failure counted on each key — started again when the previous ones are forgotten; true when it
// starts a delay on one of them
export async function fail(keys) {
  let starts = false;
  for (const k of keys) {
    const [r] = await db`insert into signin_failures (key, count, last_at) values (${k.key}, 1, now())
      on conflict (key) do update set count = case when signin_failures.last_at < now() - make_interval(secs => ${FORGET_S}) then 1 else signin_failures.count + 1 end, last_at = now()
      returning count`;
    if (r.count === k.free) starts = true;
  }
  return starts;
}

export const forget = (keys) => (keys.length ? db`delete from signin_failures where key in ${db(keys.map((k) => k.key))}` : null);

// refused with the seconds to wait, when the attempt is slowed down
async function slowed(keys, what) {
  const seconds = await wait(keys);
  if (seconds > 0) throw tooMany(`too many ${what}: try again in ${seconds} seconds`, seconds);
}

// a sign-in with a password: slowed down on the account and the caller, before the password is even
// checked; a failure counted, a success forgetting the failures of the account. `check` answers the user
// or null. The audit says when a delay starts
export async function signIn({ email, password, ip, face, via }, check, observe = () => {}) {
  const keys = keysOf('signin', email, ip, SIGNIN_LIMITS);
  try {
    await slowed(keys, 'failed sign-ins');
  } catch (e) {
    observe('throttled');
    throw e;
  }
  const user = await check(email, password);
  if (!user) {
    observe('failed');
    if (await fail(keys))
      await audit({ via, ip }, { action: 'user.signin.throttled', entityKind: 'user', entityId: lower(email), summary: `failed sign-ins on ${lower(email)} slowed down (${face})`, data: { face } });
    return null;
  }
  observe('ok');
  await forget(keys.filter((k) => k.key.startsWith('signin:')));
  return user;
}

// ---------------------------------------------------------------- the emails of an account

const TEXTS = {
  en: {
    verify: {
      subject: (p) => `Confirm your email to create your account on ${p}`,
      lines: (p) => [`Someone, probably you, asked for an account on ${p} with this email address.`, 'Open the link below to confirm it and create the account.', `The link works once, for ${SIGNUP_HOURS} hours. If you did not ask for it, ignore this email: no account is created.`],
      action: 'Create my account',
    },
    exists: {
      subject: (p) => `Your account on ${p}`,
      lines: (p) => [`Someone, probably you, tried to create an account on ${p} with this email address. An account with this address already exists.`, 'Sign in with it, or reset its password if you forgot it. If you did not ask for anything, ignore this email: nothing changed.'],
      action: 'Sign in',
      second: 'Reset my password',
    },
    reset: {
      subject: (p) => `Reset your password on ${p}`,
      lines: (p) => [`Someone, probably you, asked to reset the password of your account on ${p}.`, 'Open the link below to choose a new one: you will be signed out everywhere else.', `The link works once, for ${RESET_MINUTES} minutes. If you did not ask for it, ignore this email: your password does not change.`],
      action: 'Choose a new password',
    },
    invite: {
      subject: (p, v) => `${v.by} invites you to the team ${v.team} on ${p}`,
      lines: (p, v) => [`${v.by} invites you to join the team ${v.team} on ${p}, to share its applications and their keys.`, 'Sign in to the portal to accept or decline the invitation: it waits for you in Teams.', `The invitation is valid for ${v.days} days. If you do not know this team, ignore this email: nothing happens.`],
      action: 'Open the invitation',
    },
    inviteSignup: {
      subject: (p, v) => `${v.by} invites you to the team ${v.team} on ${p}`,
      lines: (p, v) => [`${v.by} invites you to join the team ${v.team} on ${p}, to share its applications and their keys.`, 'Create your account on the portal with this email address to accept it: the invitation waits for you in Teams.', `The invitation is valid for ${v.days} days. If you do not know this team, ignore this email: no account is created.`],
      action: 'Create my account',
    },
    validation: {
      subject: (p, v) => `A request to decide on ${p}: ${v.application}, ${v.plan} of ${v.api}`,
      lines: (p, v) => [`${v.requester} asks, for the application ${v.application} of the team ${v.team}, the plan ${v.plan} of ${v.api} on ${p}.`, 'You are asked to accept or reject it: the request, its answers and who asks are on the page of the link — no account needed.', `The link is valid for ${v.days} days, and only once. If you do not expect this request, ignore this email.`],
      action: 'Decide',
    },
    membershipValidation: {
      subject: (p, v) => `A request to join ${p}: ${v.person}`,
      lines: (p, v) => [`${v.person} (${v.email}) asks to join ${p}.`, 'You are asked to accept or reject it: the request, its answers and who asks are on the page of the link — no account needed.', `The link is valid for ${v.days} days, and only once. If you do not expect this request, ignore this email.`],
      action: 'Decide',
    },
    footer: (p) => `You receive this email because this address was given on ${p}.`,
  },
  fr: {
    verify: {
      subject: (p) => `Confirmez votre email pour créer votre compte sur ${p}`,
      lines: (p) => [`Quelqu’un, sans doute vous, a demandé un compte sur ${p} avec cette adresse email.`, 'Ouvrez le lien ci-dessous pour la confirmer et créer le compte.', `Le lien ne sert qu’une fois, pendant ${SIGNUP_HOURS} heures. Si vous n’avez rien demandé, ignorez cet email : aucun compte n’est créé.`],
      action: 'Créer mon compte',
    },
    exists: {
      subject: (p) => `Votre compte sur ${p}`,
      lines: (p) => [`Quelqu’un, sans doute vous, a tenté de créer un compte sur ${p} avec cette adresse email. Un compte existe déjà avec cette adresse.`, 'Connectez-vous avec, ou réinitialisez son mot de passe si vous l’avez oublié. Si vous n’avez rien demandé, ignorez cet email : rien n’a changé.'],
      action: 'Se connecter',
      second: 'Réinitialiser mon mot de passe',
    },
    reset: {
      subject: (p) => `Réinitialisez votre mot de passe sur ${p}`,
      lines: (p) => [`Quelqu’un, sans doute vous, a demandé à réinitialiser le mot de passe de votre compte sur ${p}.`, 'Ouvrez le lien ci-dessous pour en choisir un nouveau : vous serez déconnecté partout ailleurs.', `Le lien ne sert qu’une fois, pendant ${RESET_MINUTES} minutes. Si vous n’avez rien demandé, ignorez cet email : votre mot de passe ne change pas.`],
      action: 'Choisir un nouveau mot de passe',
    },
    invite: {
      subject: (p, v) => `${v.by} vous invite dans l’équipe ${v.team} sur ${p}`,
      lines: (p, v) => [`${v.by} vous invite à rejoindre l’équipe ${v.team} sur ${p}, pour partager ses applications et leurs clés.`, 'Connectez-vous au portail pour accepter ou refuser l’invitation : elle vous attend dans Équipes.', `L’invitation est valable ${v.days} jours. Si vous ne connaissez pas cette équipe, ignorez cet email : rien ne se passe.`],
      action: 'Ouvrir l’invitation',
    },
    inviteSignup: {
      subject: (p, v) => `${v.by} vous invite dans l’équipe ${v.team} sur ${p}`,
      lines: (p, v) => [`${v.by} vous invite à rejoindre l’équipe ${v.team} sur ${p}, pour partager ses applications et leurs clés.`, 'Créez votre compte sur le portail avec cette adresse email pour l’accepter : l’invitation vous attend dans Équipes.', `L’invitation est valable ${v.days} jours. Si vous ne connaissez pas cette équipe, ignorez cet email : aucun compte n’est créé.`],
      action: 'Créer mon compte',
    },
    validation: {
      subject: (p, v) => `Une demande à décider sur ${p} : ${v.application}, ${v.plan} de ${v.api}`,
      lines: (p, v) => [`${v.requester} demande, pour l’application ${v.application} de l’équipe ${v.team}, le plan ${v.plan} de ${v.api} sur ${p}.`, 'Il vous est demandé de l’accepter ou de la refuser : la demande, ses réponses et qui la fait sont sur la page du lien — sans compte.', `Le lien est valable ${v.days} jours, et une seule fois. Si vous n’attendez pas cette demande, ignorez cet email.`],
      action: 'Décider',
    },
    membershipValidation: {
      subject: (p, v) => `Une demande pour rejoindre ${p} : ${v.person}`,
      lines: (p, v) => [`${v.person} (${v.email}) demande à rejoindre ${p}.`, 'Il vous est demandé de l’accepter ou de la refuser : la demande, ses réponses et qui la fait sont sur la page du lien — sans compte.', `Le lien est valable ${v.days} jours, et une seule fois. Si vous n’attendez pas cette demande, ignorez cet email.`],
      action: 'Décider',
    },
    footer: (p) => `Vous recevez cet email parce que cette adresse a été donnée sur ${p}.`,
  },
};
const textsOf = (lang) => TEXTS[String(lang || '').slice(0, 2).toLowerCase()] || TEXTS.en;

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// an email of an account: its lines, its links — the first one a button —, its footer
export function renderAccountEmail({ lang, kind, place, links, vars = {} }) {
  const t = textsOf(lang);
  const k = t[kind];
  const labels = [k.action, k.second].filter(Boolean);
  const lines = k.lines(place, vars);
  const subject = k.subject(place, vars);
  const text = [...lines, ...links.map((l, i) => `${labels[i] || ''}: ${l}`), `—\n${t.footer(place)}`].join('\n\n');
  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;font-size:15px;line-height:1.5;color:#1a1d21;max-width:560px">
<p style="font-size:17px;font-weight:600;margin:0 0 12px">${escapeHtml(subject)}</p>
${lines.map((l) => `<p style="margin:0 0 12px">${escapeHtml(l)}</p>`).join('\n')}
${links.map((l, i) => (i === 0 ? `<p style="margin:20px 0"><a href="${escapeHtml(l)}" style="background:#0061bd;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">${escapeHtml(labels[i])}</a></p>` : `<p style="margin:0 0 12px"><a href="${escapeHtml(l)}" style="color:#0061bd">${escapeHtml(labels[i])}</a></p>`)).join('\n')}
<p style="font-size:12px;color:#6b7280;margin:16px 0 0;word-break:break-all">${links.map(escapeHtml).join('<br>')}</p>
<p style="font-size:12px;color:#6b7280;margin:16px 0 0">${escapeHtml(t.footer(place))}</p>
</div>`;
  return { subject, text, html };
}

// The product's text of an email of an account, as a template of the emails of a portal (portal-emails.js):
// its values as Markdoc variables — the portal, the team, who invites, the days —, its links as buttons
const ACCOUNT_KEYS = { 'account.verify': 'verify', 'account.exists': 'exists', 'account.reset': 'reset', 'account.invite': 'invite', 'validation.ask': 'validation', 'membership.ask': 'membershipValidation' };
export function accountTemplate(lang, kind, { signup = false } = {}) {
  const t = textsOf(lang);
  const k = t[kind === 'account.invite' && signup ? 'inviteSignup' : ACCOUNT_KEYS[kind]];
  if (!k) return null;
  const P = '{% $portal %}';
  // every value of the kind as its Markdoc variable
  const V = new Proxy({}, { get: (_, k) => (typeof k === 'string' ? `{% $${k} %}` : undefined) });
  const buttons = [`{% button href=$link %}${k.action}{% /button %}`, ...(k.second ? [`{% button href=$second_link %}${k.second}{% /button %}`] : [])];
  return { subject: k.subject(P, V), lines: k.lines(P, V), action: k.action, body: [...k.lines(P, V), ...buttons].join('\n\n'), footer: t.footer(P) };
}

// an email of an account on a portal: in the layout of the portal, its text the one its design sets for that
// kind and language, the product's otherwise
export async function portalAccountEmail(ws, kind, lang, values, { signup = false } = {}) {
  const tpl = accountTemplate(lang, kind, { signup });
  const { publishedDesign } = await import('./portal-design.js');
  const { portalNameOf, writePortalEmail } = await import('./portal-emails.js');
  const published = await publishedDesign(ws).catch(() => null);
  const design = published?.design || null;
  const name = portalNameOf(published, ws, lang);
  const { subject, text, html } = writePortalEmail({ design, base: portalBase(ws), portalName: name, kind, lang, values, fallback: { subject: tpl.subject, body: tpl.body }, footer: tpl.footer });
  return { subject, text, html };
}

// where a link of a portal, or of the console, leads
export const portalBase = (ws) => (portalUrl(ws.slug) || `${config.publicUrl}/${ws.slug}/`).replace(/\/$/, '');
const consoleBase = () => `${config.publicUrl.replace(/\/$/, '')}/backoffice`;

async function link(kind, { email, userId = null, workspaceId = null, data = {}, ms }) {
  const token = newToken();
  await db`insert into account_links (id, kind, token_hash, email, user_id, workspace_id, data, expires_at)
    values (${newId('lnk')}, ${kind}, ${hashToken(token)}, ${lower(email)}, ${userId}, ${workspaceId}, ${data}, ${new Date(Date.now() + ms)})`;
  return token;
}

// a link by its token, of a kind, neither used nor expired; on the portal of a workspace when it says one
async function openLink(kind, token, workspaceId = undefined) {
  const [l] = await db`select * from account_links where token_hash = ${hashToken(token)} and kind = ${kind}`;
  if (!l || l.used_at || l.expires_at < new Date() || (workspaceId !== undefined && l.workspace_id !== workspaceId)) return null;
  return l;
}

// ---------------------------------------------------------------- a sign-up of a portal

// A sign-up is kept, with what it gives — the name, the hash of the password, the answers to the
// questions of the portal —, and a link sent to its address; the account is made from the link. An
// address that has an account gets an email that says so; the answer is the same either way.
export async function requestSignup(ctx, ws, { email, name, password, given = {}, next = null, lang = null }) {
  const address = lower(email);
  if (!EMAIL.test(address)) throw badRequest('a valid email is required');
  checkNewPassword(password);
  const keys = keysOf('signup', address, ctx.ip, REQUEST_LIMITS);
  await slowed(keys, 'sign-ups');
  await fail(keys);
  const base = portalBase(ws);
  const existing = await findUserByEmail(address);
  if (existing) {
    const message = await portalAccountEmail(ws, 'account.exists', lang, { link: `${base}/signin`, second_link: `${base}/forgot-password` });
    await deliver({ to: address, ...message, kind: 'account.exists', workspaceId: ws.id, userId: existing.id });
    await audit(ctx, { action: 'user.signup.existing', workspaceId: ws.id, entityKind: 'user', entityId: existing.id, summary: `a sign-up on the portal with the email of ${address}, who has an account: told by email` });
    return { verify: true };
  }
  const data = { name: String(name || '').trim().slice(0, 200) || address.split('@')[0], password_hash: await Bun.password.hash(password), given, next: typeof next === 'string' ? next.slice(0, 500) : null, lang: typeof lang === 'string' ? lang.slice(0, 5) : null };
  const token = await link('signup', { email: address, workspaceId: ws.id, data, ms: SIGNUP_HOURS * 3600000 });
  const message = await portalAccountEmail(ws, 'account.verify', lang, { link: `${base}/verify-email?token=${token}` });
  const sent = await deliver({ to: address, ...message, kind: 'account.verify', workspaceId: ws.id });
  await audit(ctx, { action: 'user.signup.request', workspaceId: ws.id, entityKind: 'user', entityId: address, summary: `${address} signs up on the portal: a link to verify the email ${sent.status}` });
  return { verify: true };
}

// The link of a sign-up opened: the account made — unless one was made meanwhile with that email —,
// the other sign-ups of the address dropped. Answers the account and what the sign-up gave, for the
// portal to join
export async function verifySignup(ctx, ws, token, createUser) {
  const l = await openLink('signup', token, ws.id);
  if (!l) throw notFound('this link is not valid any more: sign up again');
  const [used] = await db`update account_links set used_at = now() where id = ${l.id} and used_at is null returning id`;
  if (!used) throw notFound('this link is not valid any more: sign up again');
  await db`delete from account_links where kind = 'signup' and lower(email) = ${l.email} and id <> ${l.id}`;
  if (await findUserByEmail(l.email)) throw badRequest('an account with this email exists already: sign in');
  const user = await createUser({ email: l.email, name: l.data.name, passwordHash: l.data.password_hash });
  await audit({ ...ctx, user }, { action: 'user.signup', workspaceId: ws.id, entityKind: 'user', entityId: user.id, summary: `${user.email} signed up on the portal, the email verified` });
  return { user, given: l.data.given || {}, next: l.data.next || null };
}

// ---------------------------------------------------------------- a password forgotten

// A link to set a new password, sent to an account that has one — an account of an identity provider
// gets none: it would open a sign-in the provider never allowed. The answer is the same whether the
// account exists or not. On a portal, or the console (ws null)
export async function requestReset(ctx, { email, ws = null, lang = null }) {
  const address = lower(email);
  if (!EMAIL.test(address)) throw badRequest('a valid email is required');
  const keys = keysOf('reset', address, ctx.ip, REQUEST_LIMITS);
  await slowed(keys, 'password resets');
  await fail(keys);
  const user = await findUserByEmail(address);
  if (!user?.password_hash) return { sent: true };
  await db`delete from account_links where kind = 'reset' and user_id = ${user.id} and used_at is null`;
  const token = await link('reset', { email: address, userId: user.id, workspaceId: ws?.id || null, data: { face: ws ? 'portal' : 'console', lang }, ms: RESET_MINUTES * 60000 });
  const at = ws ? `${portalBase(ws)}/reset-password` : `${consoleBase()}/reset-password`;
  // the reader's language: the last one they used, the one of the page otherwise
  const reading = user.lang || lang;
  const message = ws
    ? await portalAccountEmail(ws, 'account.reset', reading, { link: `${at}?token=${token}` })
    : renderAccountEmail({ lang: reading, kind: 'reset', place: 'Otoroshi API Management', links: [`${at}?token=${token}`] });
  const sent = await deliver({ to: address, ...message, kind: 'account.reset', workspaceId: ws?.id || null, userId: user.id });
  await audit(ctx, { action: 'user.password.reset.request', workspaceId: ws?.id || null, entityKind: 'user', entityId: user.id, summary: `a link to reset the password of ${address} ${sent.status}` });
  return { sent: true };
}

// The new password set from a link: every session of the person ended, their other links dropped
export async function resetPassword(ctx, { token, password, ws = null }) {
  checkNewPassword(password);
  const l = await openLink('reset', token, ws ? ws.id : null);
  if (!l) throw notFound('this link is not valid any more: ask for a new one');
  const [used] = await db`update account_links set used_at = now() where id = ${l.id} and used_at is null returning id`;
  if (!used) throw notFound('this link is not valid any more: ask for a new one');
  const [user] = await db`update users set password_hash = ${await Bun.password.hash(password)}, updated_at = now() where id = ${l.user_id} and password_hash is not null returning id, email`;
  if (!user) throw notFound('this link is not valid any more: ask for a new one');
  await db`delete from sessions where user_id = ${user.id}`;
  await db`delete from account_links where kind = 'reset' and user_id = ${user.id} and used_at is null`;
  await forget(keysOf('signin', user.email, null, SIGNIN_LIMITS));
  await audit({ ...ctx, user }, { action: 'user.password.reset', workspaceId: ws?.id || null, entityKind: 'user', entityId: user.id, summary: `the password of ${user.email} reset from a link, every session ended` });
  return { reset: true };
}

// ---------------------------------------------------------------- housekeeping

// the links expired a day ago, the failures forgotten, what the emails said past its keeping
export async function sweep() {
  const links = await db`delete from account_links where expires_at < now() - interval '1 day' returning id`;
  const failures = await db`delete from signin_failures where last_at < now() - make_interval(secs => ${FORGET_S}) returning key`;
  const { wipeContent } = await import('./email.js');
  const { wiped } = await wipeContent();
  return { links: links.length, failures: failures.length, wiped };
}
