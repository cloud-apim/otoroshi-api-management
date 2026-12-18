// Joining a portal. A person who comes for the first time becomes a consumer of the workspace at once
// — or, when the workspace holds its new members for approval, asks, and waits until an administrator
// of the workspace accepts them. The workspace may ask them about themselves on the way in: the
// `member` fields of its metadata marked for the portal, and a motivation. The answers belong to the
// membership (this person in this workspace), kept on the request with the decision they were judged
// on. Nothing of this reaches the gateway.
//
// The three ways in: a local account created on the portal, a local account that is not a member
// yet, the identity provider of the workspace — unless the workspace lets the people of its identity
// provider in as before, without the form or the review. People added by an administrator, the people
// invited to one of its teams (the owner vouches), and the installation administrators never wait.
//
// The review goes through the steps of the portal (workflow.js), frozen on the request when it is made: the review
// of its administrators — the one step by default —, an external validator by email, the decision of a third-party
// system over HTTP, which may give the metadata of the member. Every request expires after the days of the portal;
// expired, the person asks again at once. The requests made before the steps keep the review, without a deadline.

import { db, newId } from '../db/index.js';
import { badRequest, forbidden, notFound } from '../http/router.js';
import { likePattern } from '../http/paging.js';
import { audit } from './audit.js';
import { listFields, validateValues } from './metadata.js';
import { notify } from './notifications.js';
import * as identity from './identity.js';
import { checkValues } from './metadata.js';
import { normalizeSteps, requestDays, stepsProblems } from './steps.js';
import * as workflow from './workflow.js';

export const DEFAULT_RETRY_DAYS = 7;
// after a rejection the person asks again, with new answers, once a delay has passed — never twice
// in a row without a wait, never while a request waits; or never again, when the reviewer says so
export const RETRY = ['delay', 'never'];

const texts = (v) => (v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([l, t]) => /^[a-z]{2}(-[a-z0-9]+)?$/i.test(l) && typeof t === 'string' && t.trim()).map(([l, t]) => [l, t.trim()])) : typeof v === 'string' && v.trim() ? { en: v.trim() } : {});

// the settings of a portal about joining it, complete
export function joiningOf(portal = {}) {
  const j = portal?.joining || {};
  const days = Number(j.retryAfterDays);
  return {
    approval: !!j.approval,
    // the people of the identity provider come in as before: no form, no review
    identityProviderExempt: !!j.identityProviderExempt,
    motivation: { enabled: !!j.motivation?.enabled, required: !!j.motivation?.enabled && !!j.motivation?.required, prompt: texts(j.motivation?.prompt) },
    retryAfterDays: Number.isInteger(days) && days >= 1 && days <= 365 ? days : DEFAULT_RETRY_DAYS,
    // the steps of the review, in order — none: the review of its administrators —, and how long a request waits
    steps: normalizeSteps(j.steps),
    requestDays: requestDays(j.requestDays),
  };
}

// the steps a request to join runs: the portal's, or the review of its administrators
export const joiningSteps = (ws) => {
  const steps = joiningOf(ws.portal).steps;
  return steps.length ? steps : [{ id: 'review', kind: 'review', name: '' }];
};

export function normalizeJoining(input) {
  if (input === null || input === undefined) return joiningOf({});
  if (typeof input !== 'object' || Array.isArray(input)) throw badRequest('the joining settings of the portal are an object');
  if (input.retryAfterDays !== undefined && input.retryAfterDays !== null && input.retryAfterDays !== '') {
    const d = Number(input.retryAfterDays);
    if (!Number.isInteger(d) || d < 1 || d > 365) throw badRequest('a rejected person asks again after a number of days, from 1 to 365');
  }
  const out = joiningOf({ joining: input });
  const problems = stepsProblems(out.steps, 'the joining of the portal');
  if (problems.length) throw badRequest(problems.join('; '));
  return out;
}

// the decision endpoints its steps call: of the workspace
export async function checkJoiningEndpoints(workspaceId, joining) {
  for (const [i, step] of (joining?.steps || []).entries()) {
    if (step.kind !== 'http') continue;
    const found = await db`select 1 from decision_endpoints where id = ${step.endpointId} and workspace_id = ${workspaceId}`;
    if (!found.length) throw badRequest(`the joining of the portal, step ${i + 1}: ${step.endpointId} is not a decision endpoint of the workspace`);
  }
}

// what the portal asks a person who joins: the member fields marked for the portal, the motivation
export async function joinForm(ws) {
  const fields = (await listFields(ws.id, 'member')).filter((f) => f.portal).map(({ workspace_id, ...f }) => f);
  return { fields, motivation: joiningOf(ws.portal).motivation };
}

// whether the workspace asks anything of the people who join: its member fields for the portal, a motivation
export async function asksForm(ws) {
  const form = await joinForm(ws);
  return form.fields.length > 0 || form.motivation.enabled;
}

// whether a person coming this way waits for an administrator
export function reviewed(ws, via) {
  const j = joiningOf(ws.portal);
  return j.approval && !(via === 'oidc' && j.identityProviderExempt);
}

// the answers of a person, checked against the form: the declared fields only, the required ones
// given, the motivation when the workspace requires one
export async function checkAnswers(ws, { answers = {}, motivation = '' } = {}) {
  const form = await joinForm(ws);
  const res = validateValues(form.fields, answers && typeof answers === 'object' ? answers : {});
  const errors = [...res.errors];
  const text = String(motivation || '').trim();
  if (form.motivation.required && !text) errors.push({ key: 'motivation', message: 'a motivation is required' });
  if (text.length > 4000) errors.push({ key: 'motivation', message: 'the motivation is 4000 characters at most' });
  if (errors.length) throw badRequest(`invalid answers: ${errors.map((e) => e.message).join(', ')}`, { errors });
  const known = new Set(form.fields.map((f) => f.key));
  return { answers: Object.fromEntries(Object.entries(res.values).filter(([k]) => known.has(k))), motivation: form.motivation.enabled ? text : '' };
}

export async function lastRequest(workspaceId, userId) {
  return (await db`select * from membership_requests where workspace_id = ${workspaceId} and user_id = ${userId} order by created_at desc limit 1`)[0] || null;
}

// what the portal tells a signed-in person who is not a member: nothing asked yet, waiting, refused
export async function joinState(ws, user, role) {
  if (!user) return null;
  if (role) return { status: 'member' };
  const last = await lastRequest(ws.id, user.id);
  // accepted (and no longer a member), or withdrawn: they may ask
  if (!last || ['accepted', 'withdrawn'].includes(last.status)) return { status: 'none', ...(last?.status === 'withdrawn' ? { withdrawn_at: last.decided_at, request: { answers: last.answers, motivation: last.motivation } } : {}) };
  const out = { status: last.status, request: { id: last.id, created_at: last.created_at, answers: last.answers, motivation: last.motivation, process: last.status === 'pending' ? workflow.consumerProcess(last.process) : null } };
  if (last.status === 'rejected') Object.assign(out, { message: last.message, decided_at: last.decided_at, blocked: last.blocked, retry_at: last.blocked ? null : last.retry_at });
  return out;
}

// an invitation to one of the teams of the workspace waiting for this address
async function invitedTo(workspaceId, email) {
  const rows = await db`select 1 from team_invitations where workspace_id = ${workspaceId} and lower(email) = ${String(email || '').toLowerCase()}
    and status = 'pending' and expires_at > now() limit 1`;
  return rows.length > 0;
}

// the administrators of the workspace see who asks to join
async function notifyAdmins(ws, note) {
  const admins = await db`select user_id from workspace_members where workspace_id = ${ws.id} and role = 'admin'`;
  for (const a of admins) await notify({ ...note, workspaceId: ws.id, face: 'console', userId: a.user_id });
}

// a person joins: a member at once, or a request that waits. `checked` are answers already checked
// `via` decides whether they wait (the identity provider may be exempt); `recordedVia` is what the
// reviewer reads, when the way they came differs from the rules applied
export async function join(ctx, ws, user, { via = 'portal', recordedVia = null, answers = {}, motivation = '' } = {}, { checked = false } = {}) {
  if (user.is_admin || (await identity.membership(ws.id, user.id))) return { status: 'member' };
  const given = checked ? { answers, motivation } : await checkAnswers(ws, { answers, motivation });
  const actx = { ...ctx, user };
  // invited to one of its teams, a person is let in without a review: the owner of the team vouches
  const vouched = reviewed(ws, via) && (await invitedTo(ws.id, user.email));
  if (!reviewed(ws, via) || vouched) {
    await identity.addMember(ws.id, user.id, 'consumer', { metadata: given.answers });
    await identity.personalTeam(actx, ws.id, user);
    await audit(actx, { action: 'membership.join', workspaceId: ws.id, entityKind: 'user', entityId: user.id, summary: `${user.email} joined the portal${vouched ? ', invited to a team' : ''}`, data: { via: recordedVia || via, ...(vouched ? { invited: true } : {}) } });
    return { status: 'member' };
  }
  const last = await lastRequest(ws.id, user.id);
  if (last?.status === 'pending') return joinState(ws, user, null);
  if (last?.status === 'rejected') {
    if (last.blocked) throw forbidden('your request to join this portal was declined, and cannot be made again');
    if (last.retry_at && new Date(last.retry_at) > new Date()) throw forbidden(`your request to join this portal was declined: you can ask again from ${new Date(last.retry_at).toISOString().slice(0, 10)}`);
  }
  const id = newId('mreq');
  // the steps of the portal now, frozen on the request: a change of the portal does not move it
  const process = workflow.newProcess(joiningSteps(ws), joiningOf(ws.portal).requestDays);
  const made = await db`insert into membership_requests (id, workspace_id, user_id, via, answers, motivation, process)
    values (${id}, ${ws.id}, ${user.id}, ${recordedVia || via}, ${given.answers}, ${given.motivation}, ${process})
    on conflict (workspace_id, user_id) where status = 'pending' do nothing returning id`;
  if (!made.length) return joinState(ws, user, null);
  await audit(actx, { action: 'membership.request', workspaceId: ws.id, entityKind: 'membership_request', entityId: id, summary: `${user.email} asks to join the portal`, data: { via: recordedVia || via, steps: process.steps.length } });
  // its first step: the review of the administrators told at once, the others through the queue
  await workflow.beginNow(await workflow.loadRequest('membership', id));
  return joinState(ws, user, null);
}

// ---------------------------------------------------------------- the person, while their request waits

async function waiting(ws, user) {
  const last = await lastRequest(ws.id, user.id);
  if (!last || last.status !== 'pending') throw badRequest('no request of yours to join this portal waits');
  return last;
}

// withdrawn: not a refusal — they ask again when they want
export async function withdrawRequest(ctx, ws, user) {
  const r = await waiting(ws, user);
  const [row] = await db`update membership_requests set status = 'withdrawn', decided_by = ${user.email}, decided_at = now(), retry_at = null
    where id = ${r.id} and status = 'pending' returning id`;
  if (!row) throw badRequest('this request was decided meanwhile');
  if (r.process) await workflow.closeLinks(await workflow.loadRequest('membership', r.id));
  await audit({ ...ctx, user }, { action: 'membership.withdraw', workspaceId: ws.id, entityKind: 'membership_request', entityId: r.id, summary: `${user.email} withdrew their request to join the portal` });
  return joinState(ws, user, null);
}

// their answers changed, checked again: the decisions taken were on others — the review starts over at its first step,
// the administrators told
export async function changeAnswers(ctx, ws, user, { answers = {}, motivation = '' } = {}) {
  const r = await waiting(ws, user);
  const given = await checkAnswers(ws, { answers, motivation });
  await db`update membership_requests set answers = ${given.answers}, motivation = ${given.motivation} where id = ${r.id} and status = 'pending'`;
  const actx = { ...ctx, user };
  await audit(actx, { action: 'membership.change', workspaceId: ws.id, entityKind: 'membership_request', entityId: r.id, summary: `${user.email} changed their answers` });
  const req = await workflow.loadRequest('membership', r.id);
  const restarted = req.process && !(req.process.at === 0 && req.process.states[0]?.status === 'queued');
  if (restarted) await workflow.restart(actx, req, 'the answers changed');
  await notifyAdmins(ws, { kind: 'membership.change', values: { person: user.name || user.email, email: user.email, restarted: !!restarted }, link: `/portal/users?view=requests&request=${r.id}`, data: { request_id: r.id } });
  return joinState(ws, user, null);
}

// ---------------------------------------------------------------- the review, by an administrator

const VIEWS = ['pending', 'accepted', 'rejected', 'withdrawn'];

const view = (r) => ({
  id: r.id,
  workspace_id: r.workspace_id,
  user_id: r.user_id,
  email: r.email,
  name: r.name,
  status: r.status,
  via: r.via,
  answers: r.answers,
  motivation: r.motivation,
  created_at: r.created_at,
  decided_by: r.decided_by,
  decided_at: r.decided_at,
  message: r.message,
  retry_at: r.retry_at,
  blocked: r.blocked,
  // its steps, where it stands, what each said (the administrators read them all); none for a request made before
  process: r.process || null,
});

// the requests of a workspace, the most recent first: searched (the person, the answers, the
// motivation) and paged on the server
export async function listRequests(workspaceId, { status = null, q = '', limit = 50, offset = 0 } = {}) {
  if (status && !VIEWS.includes(status)) throw badRequest(`status is one of ${VIEWS.join(', ')}`);
  const pattern = q ? likePattern(q) : null;
  const where = () => db`r.workspace_id = ${workspaceId} and (${status}::text is null or r.status = ${status})
    and (${pattern}::text is null or u.email ilike ${pattern} or u.name ilike ${pattern} or r.motivation ilike ${pattern} or r.answers::text ilike ${pattern})`;
  const [items, [{ total }], [{ pending }]] = await Promise.all([
    db`select r.*, u.email, u.name from membership_requests r join users u on u.id = r.user_id where ${where()} order by r.created_at desc limit ${limit} offset ${offset}`,
    db`select count(*)::int as total from membership_requests r join users u on u.id = r.user_id where ${where()}`,
    db`select count(*)::int as pending from membership_requests where workspace_id = ${workspaceId} and status = 'pending'`,
  ]);
  return { items: items.map(view), total, limit, offset, pending };
}

// a request, by its id — or the latest of a person, by their email
export async function getRequest(workspaceId, idOrEmail) {
  const rows = String(idOrEmail).includes('@')
    ? await db`select r.*, u.email, u.name from membership_requests r join users u on u.id = r.user_id
        where r.workspace_id = ${workspaceId} and lower(u.email) = lower(${idOrEmail}) order by r.created_at desc limit 1`
    : await db`select r.*, u.email, u.name from membership_requests r join users u on u.id = r.user_id where r.workspace_id = ${workspaceId} and r.id = ${idOrEmail}`;
  if (!rows[0]) throw notFound('membership request not found');
  return rows[0];
}

// a request with the earlier ones of the same person, and whether they are a member now
export async function requestDetail(workspaceId, idOrEmail) {
  const r = await getRequest(workspaceId, idOrEmail);
  const [history, role] = await Promise.all([
    db`select r.*, u.email, u.name from membership_requests r join users u on u.id = r.user_id
      where r.workspace_id = ${workspaceId} and r.user_id = ${r.user_id} and r.id <> ${r.id} order by r.created_at desc`,
    identity.membership(workspaceId, r.user_id),
  ]);
  return { ...view(r), member: role, history: history.map(view) };
}

async function told(r, { kind, values }) {
  await notify({ workspaceId: r.workspace_id, userId: r.user_id, face: 'portal', kind, values, link: '/join', data: { request_id: r.id } });
}

// what the steps tell (workflow.js): the administrators, as a review starts or a step fails; the person, as a step
// accepts them
export async function notifyRequest(r) {
  const ws = await identity.findWorkspace(r.workspace_id);
  await notifyAdmins(ws, { kind: 'membership.request', values: { person: r.name || r.email, email: r.email, motivation: r.motivation || '' }, link: `/portal/users?view=requests&request=${r.id}`, data: { request_id: r.id } });
}
export async function tellAdmins(r, { kind, values }) {
  const ws = await identity.findWorkspace(r.workspace_id);
  await notifyAdmins(ws, { kind, values: { person: r.name || r.email, email: r.email, ...values }, link: `/portal/users?view=requests&request=${r.id}`, data: { request_id: r.id } });
}
export async function tellPerson(r, { kind, values }) {
  const ws = await identity.findWorkspace(r.workspace_id);
  await told(r, { kind, values: { workspace: ws.name, ...values } });
}

// what a step gives as it accepts: the metadata of the member, over the answers — checked as the member fields
export async function completeAnswers(ctx, r, metadata) {
  // checked with what the person answered: the required fields given by one or the other
  const answers = await checkValues(r.workspace_id, 'member', { ...(r.answers || {}), ...metadata });
  const values = Object.fromEntries(Object.keys(metadata).filter((k) => k in answers).map((k) => [k, answers[k]]));
  await db`update membership_requests set answers = ${answers} where id = ${r.id}`;
  await audit(ctx, { action: 'membership.answers', workspaceId: r.workspace_id, entityKind: 'membership_request', entityId: r.id, summary: `${r.email}: ${Object.keys(values).join(', ')} given by a step`, data: { keys: Object.keys(values) } });
}

// accepted: a consumer of the workspace, the answers the metadata of the membership. A request
// rejected can be accepted afterwards: the administrator changed their mind
export async function acceptRequest(ctx, r, { message = '', by = ctx.user?.email || null } = {}) {
  if (!['pending', 'rejected'].includes(r.status)) throw badRequest(`a request ${r.status} cannot be accepted`);
  const user = await identity.findUser(r.user_id);
  if (!user) throw notFound('this person is gone');
  await db`update membership_requests set status = 'accepted', decided_by = ${by}, decided_at = now(), message = ${String(message || '')},
    retry_at = null, blocked = false where id = ${r.id}`;
  // the answers as the steps left them: a step may have given metadata
  const answers = (await db`select answers from membership_requests where id = ${r.id}`)[0]?.answers || r.answers;
  if (!(await identity.membership(r.workspace_id, r.user_id))) await identity.addMember(r.workspace_id, r.user_id, 'consumer', { metadata: answers });
  await identity.personalTeam({ ...ctx, user }, r.workspace_id, user);
  await audit(ctx, { action: 'membership.accept', workspaceId: r.workspace_id, entityKind: 'membership_request', entityId: r.id, summary: `${user.email} accepted as a member${message ? `: ${message}` : ''}` });
  const ws = await identity.findWorkspace(r.workspace_id);
  await told(r, { kind: 'membership.accept', values: { workspace: ws.name, message: message || '' } });
  return requestDetail(r.workspace_id, r.id);
}

// rejected, with a message: the person may ask again after the delay of the workspace, or never. Expired — nobody
// decided before its deadline —, it is not a refusal: they ask again at once
export async function rejectRequest(ctx, r, { message = '', retry = 'delay', by = ctx.user?.email || null, step = null, expired = false } = {}) {
  if (r.status !== 'pending') throw badRequest(`a request ${r.status} cannot be rejected`);
  if (!RETRY.includes(retry)) throw badRequest(`retry is one of ${RETRY.join(', ')}`);
  const ws = await identity.findWorkspace(r.workspace_id);
  const days = joiningOf(ws.portal).retryAfterDays;
  const retryAt = retry === 'never' ? null : expired ? new Date() : new Date(Date.now() + days * 86400e3);
  await db`update membership_requests set status = 'rejected', decided_by = ${by}, decided_at = now(), message = ${String(message || '')},
    retry_at = ${retryAt}, blocked = ${retry === 'never'} where id = ${r.id}`;
  await audit(ctx, {
    action: expired ? 'membership.expire' : 'membership.reject',
    workspaceId: r.workspace_id,
    entityKind: 'membership_request',
    entityId: r.id,
    summary: expired ? `the request of ${r.email} to join expired before it was decided` : `${r.email} not accepted as a member${step ? ` (${step})` : ''}${message ? `: ${message}` : ''}`,
    data: { retry, ...(step ? { step } : {}), ...(expired ? { expired: true } : {}) },
  });
  await told(r, { kind: 'membership.reject', values: { workspace: ws.name, message: message || '', never: retry === 'never', retry_at: retryAt ? retryAt.toISOString() : null } });
  return requestDetail(r.workspace_id, r.id);
}
