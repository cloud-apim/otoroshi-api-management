// The validation of a request in steps (steps.js): the steps of the snapshot it was made on, run in order —
// never in the request path: each one starts in the task queue, the calls of a third-party system are replayed
// by a sweep —, a rejection at any step closing the request with its message, the last yes accepting it (paid, it
// then waits for its payment).
//
// - the review of the team of the API: its producers are told, and accept or reject in the console — with limits
//   of its own, metadata on its keys and a name if they want;
// - an external validator by email: a signed link to each address, once, until it expires, to a page of the
//   portal that shows the request; *one of them* decides, or *all* must accept;
// - a third-party system over HTTP: the request posted to a decision endpoint of the workspace, signed as the
//   webhooks, replayed while it does not answer (5 s, 5 min, 30 min, 2 h, 5 h, 10 h…) until the deadline of the
//   step; it answers accept or reject — with a message, and metadata, limits, a name if it wants —, or `pending`,
//   and calls back a signed url of the product before the deadline.
//
// A step that fails (no answer before its deadline, a decision endpoint deleted, what it gave refused) says why,
// and its producers are told: they run it again, or decide in its place. The consumer drops the request (closes
// it); the request expires after the days of its plan. Every step is audited, so sent to the webhooks.

import { createHash, randomBytes } from 'node:crypto';
import { db, newId } from '../db/index.js';
import { badRequest, conflict, notFound } from '../http/router.js';
import { audit } from './audit.js';
import { enqueue, registerTaskHandler } from './tasks.js';
import { stepLabel } from './steps.js';
import { open, seal } from './secrets.js';
import { RETRY_DELAYS_MS, TIMEOUT_MS, checkUrl, sign } from './webhooks.js';
import * as subs from './subscriptions.js';

const now = () => new Date().toISOString();
const hashToken = (t) => createHash('sha256').update(String(t)).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const DAY = 86400e3;
const RESPONSE_MAX = 2000;

// a request made before steps existed, waiting for the review of the team
const LEGACY = { steps: [{ id: 'review', kind: 'review', name: '' }], at: 0, states: [{ status: 'waiting' }], expires_at: null, legacy: true };
export const processOf = (sub) => sub.process || LEGACY;

export function newProcess(steps, requestDays, at = Date.now()) {
  if (!steps.length) return null;
  return { steps, at: 0, states: steps.map(() => ({ status: 'queued' })), expires_at: new Date(at + requestDays * DAY).toISOString() };
}

const one = async (id) => (await db`select * from subscriptions where id = ${id}`)[0] || null;
const wsOf = async (id) => (await db`select * from workspaces where id = ${id}`)[0];
const systemCtx = (ws, via, who = null) => ({ user: who ? { id: null, email: who, name: who } : null, via, role: 'admin', workspace: ws });

// the process saved over the one read: another writer first, nothing
async function save(sub, process) {
  const [row] = await db`update subscriptions set process = ${process}, updated_at = now()
    where id = ${sub.id} and status = 'pending' and process = ${sub.process}::jsonb returning *`;
  return row || null;
}
const withState = (p, patch) => ({ ...p, states: p.states.map((s, i) => (i === p.at ? { ...s, ...patch } : s)) });

// the links of a step used up: a decision taken, the step run again, the request closed
const voidLinks = (subId, stepId = null) => db`update validation_links set used_at = coalesce(used_at, now()) where subscription_id = ${subId} and (${stepId}::text is null or step_id = ${stepId}) and used_at is null`;

// ---------------------------------------------------------------- what a step is told of the request

async function requestOf(sub) {
  const [row] = await db`select a.name as application, a.id as application_id, a.metadata as application_metadata, t.id as team_id, t.name as team,
      api.name as api_name, api.version as api_version, u.id as requester_id, u.email as requester_email, u.name as requester_name
    from subscriptions s join applications a on a.id = s.application_id join teams t on t.id = a.team_id join apis api on api.id = s.api_id
    left join users u on u.id = s.requested_by where s.id = ${sub.id}`;
  return row || {};
}

// ---------------------------------------------------------------- starting a step

export async function begin(sub) {
  if (!sub.process) return;
  await enqueue('validation_step', { subscription_id: sub.id, at: sub.process.at }, { dedupeKey: `step:${sub.id}:${sub.process.at}` });
}

registerTaskHandler('validation_step', async ({ subscription_id, at }) => {
  const sub = await one(subscription_id);
  if (!sub || sub.status !== 'pending' || !sub.process || sub.process.at !== at) return 'stale';
  const state = sub.process.states[at];
  if (state.status !== 'queued') return state.status;
  const step = sub.process.steps[at];
  if (step.kind === 'review') return beginReview(sub, step);
  if (step.kind === 'email') return beginEmail(sub, step);
  return beginHttp(sub, step);
});

async function beginReview(sub, step) {
  const saved = await save(sub, withState(sub.process, { status: 'waiting', started_at: now() }));
  if (!saved) return 'moved';
  await subs.notifyProducers(saved, { kind: 'subscription.request', values: { usage: saved.request?.usage || '', step: step.name || '' } });
  return 'waiting';
}

async function beginEmail(sub, step) {
  const ws = await wsOf(sub.workspace_id);
  const r = await requestOf(sub);
  const expires = new Date(Date.now() + step.linkDays * DAY);
  const tokens = step.emails.map((email) => ({ email, token: newToken() }));
  const saved = await save(sub, withState(sub.process, { status: 'waiting', started_at: now(), deadline_at: expires.toISOString(), votes: {} }));
  if (!saved) return 'moved';
  const { deliver } = await import('./email.js');
  const { portalAccountEmail, portalBase } = await import('./accounts.js');
  const lang = ws.portal?.defaultLanguage || 'en';
  for (const { email, token } of tokens) {
    await db`insert into validation_links (id, subscription_id, step_id, kind, email, token_hash, expires_at) values (${newId('vlk')}, ${sub.id}, ${step.id}, 'email', ${email}, ${hashToken(token)}, ${expires})`;
    const message = await portalAccountEmail(ws, 'validation.ask', lang, {
      link: `${portalBase(ws)}/validate/${token}`,
      api: `${r.api_name} ${r.api_version}`,
      plan: sub.request?.plan_name || sub.plan_id,
      application: r.application,
      team: r.team,
      requester: r.requester_name || r.requester_email || '—',
      step: step.name || '',
      days: step.linkDays,
    });
    await deliver({ to: email, ...message, kind: 'validation.ask', workspaceId: sub.workspace_id });
  }
  await audit(systemCtx(ws, 'workflow'), { action: 'subscription.step.start', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `${stepLabel(step)}: asked ${step.emails.join(', ')} by email (${step.mode === 'all' ? 'all of them' : 'one of them'})` });
  return 'waiting';
}

async function beginHttp(sub, step) {
  const token = newToken();
  const deadline = new Date(Date.now() + step.deadlineHours * 3600e3);
  const saved = await save(sub, withState(sub.process, { status: 'calling', started_at: now(), attempts: 0, next_at: now(), deadline_at: deadline.toISOString() }));
  if (!saved) return 'moved';
  await db`insert into validation_links (id, subscription_id, step_id, kind, token_hash, sealed, expires_at) values (${newId('vlk')}, ${sub.id}, ${step.id}, 'callback', ${hashToken(token)}, ${seal(token)}, ${deadline})`;
  await callOnce(saved);
  return 'called';
}

// ---------------------------------------------------------------- the call of a third-party system

async function payloadOf(sub, step, callbackUrl) {
  const r = await requestOf(sub);
  return {
    type: 'subscription.validation',
    id: `${sub.id}.${step.id}`,
    step: { id: step.id, name: step.name || null, index: sub.process.at + 1, of: sub.process.steps.length },
    subscription: { id: sub.id, name: sub.name || null, requested_at: sub.created_at },
    api: { id: sub.api_id, name: r.api_name, version: r.api_version },
    plan: { id: sub.plan_id, name: sub.request?.plan_name || sub.plan_id },
    application: { id: r.application_id, name: r.application, metadata: r.application_metadata || {} },
    team: { id: r.team_id, name: r.team },
    requester: r.requester_id ? { id: r.requester_id, email: r.requester_email, name: r.requester_name } : null,
    answers: { usage: sub.request?.usage || '', metadata: sub.metadata || {}, terms_accepted: !!sub.request?.terms_accepted },
    callback_url: callbackUrl,
    deadline: sub.process.states[sub.process.at].deadline_at,
  };
}

// what a system gives as it accepts: metadata on the keys, limits of its own, a name
const givenOf = (b = {}) => ({
  ...(b.metadata && typeof b.metadata === 'object' ? { metadata: b.metadata } : {}),
  ...(b.limits && typeof b.limits === 'object' ? { limits: b.limits } : {}),
  ...(typeof b.name === 'string' && b.name.trim() ? { name: b.name.trim() } : {}),
});

export async function callOnce(sub) {
  const p = sub.process;
  const state = p?.states[p.at];
  if (!state || state.status !== 'calling' || new Date(state.next_at) > new Date()) return null;
  // claimed for a minute: another instance, or the sweep, skips it
  const claimed = await save(sub, withState(p, { next_at: new Date(Date.now() + 60000).toISOString() }));
  if (!claimed) return null;
  const step = p.steps[p.at];
  const ws = await wsOf(sub.workspace_id);
  const [endpoint] = await db`select * from decision_endpoints where id = ${step.endpointId} and workspace_id = ${sub.workspace_id}`;
  if (!endpoint) return fail(claimed, 'its decision endpoint was deleted');
  const { portalBase } = await import('./accounts.js');
  const [back] = await db`select sealed from validation_links where subscription_id = ${sub.id} and step_id = ${step.id} and kind = 'callback' and used_at is null order by created_at desc limit 1`;
  if (!back) return fail(claimed, 'its call back url is used or expired');
  const body = JSON.stringify(await payloadOf(claimed, step, `${portalBase(ws)}/front/api/validations/callback/${open(back.sealed)}`));
  const id = `${sub.id}.${step.id}`;
  const timestamp = Math.floor(Date.now() / 1000);
  let status = null;
  let error = null;
  let answer = null;
  try {
    const url = await checkUrl(endpoint.url);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'otoroshi-api-management-validation', 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': `v1,${sign(open(endpoint.secret), id, timestamp, body)}` },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = res.status;
    const text = (await res.text().catch(() => '')).slice(0, RESPONSE_MAX);
    if (status < 200 || status >= 300) error = `${endpoint.name} answered ${status}`;
    else {
      try {
        answer = JSON.parse(text);
      } catch {}
      if (!['accept', 'reject', 'pending'].includes(answer?.decision)) error = `${endpoint.name} answered without a decision: accept, reject or pending`;
    }
  } catch (e) {
    error = e.name === 'TimeoutError' ? `${endpoint.name}: no answer within ${TIMEOUT_MS / 1000} s` : `${endpoint.name}: ${String(e.message || e)}`;
  }
  const attempts = (state.attempts || 0) + 1;
  const fresh = await one(sub.id);
  if (!fresh || fresh.status !== 'pending' || fresh.process?.at !== p.at) return null;
  if (error) {
    const next = new Date(Date.now() + RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1]);
    if (next > new Date(state.deadline_at)) return fail(fresh, `${error} — and no answer before its deadline`);
    await save(fresh, withState(fresh.process, { attempts, next_at: next.toISOString(), error, last_status: status }));
    return { attempts, error };
  }
  const ctx = systemCtx(ws, 'decision_endpoint');
  if (answer.decision === 'pending') {
    await save(fresh, withState(fresh.process, { status: 'waiting', attempts, error: null, last_status: status, message: String(answer.message || '') }));
    await audit(ctx, { action: 'subscription.step.wait', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `${stepLabel(step)}: ${endpoint.name} answers later${answer.message ? `: ${answer.message}` : ''}` });
    return { pending: true };
  }
  await save(fresh, withState(fresh.process, { attempts, error: null, last_status: status }));
  return decideStep(ctx, await one(sub.id), { accept: answer.decision === 'accept', message: String(answer.message || ''), given: givenOf(answer), by: endpoint.name, source: 'http' }).catch((e) => failNow(sub.id, `what ${endpoint.name} gave is refused: ${e.message}`));
}

async function failNow(id, error) {
  const sub = await one(id);
  return sub?.status === 'pending' ? fail(sub, error) : null;
}

async function fail(sub, error) {
  const step = sub.process.steps[sub.process.at];
  const saved = await save(sub, withState(sub.process, { status: 'failed', error, failed_at: now() }));
  if (!saved) return null;
  const ws = await wsOf(sub.workspace_id);
  await audit(systemCtx(ws, 'workflow'), { action: 'subscription.step.fail', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `${stepLabel(step)} failed: ${error}` });
  await subs.notifyProducers(saved, { kind: 'subscription.step.failed', values: { step: stepLabel(step), error } });
  return { failed: error };
}

// ---------------------------------------------------------------- deciding

async function applyGiven(ctx, sub, given = {}) {
  if (given.metadata) await subs.setOwnMetadata(ctx, sub, given.metadata);
  if (given.limits) await subs.setSubscriptionOverrides(ctx, await one(sub.id), given.limits);
  if (given.name) await subs.nameSubscription(ctx, await one(sub.id), given.name);
}

// The current step decided: by whom the step asks — the team of the API, a validator, a system —, or by a
// producer in its place. Accepted, the next step starts, or the request is accepted; rejected, it is closed with
// the message
export async function decideStep(ctx, sub, { accept, message = '', given = {}, by = ctx.user?.email || null, source = 'producer' }) {
  if (sub.status !== 'pending') throw badRequest(`a ${sub.status} subscription is not waiting for a decision`);
  const text = String(message || '').trim().slice(0, 2000);
  if (!sub.process) {
    // a request made before the steps: the review of the team, as before
    if (accept) await applyGiven(ctx, sub, given);
    return accept ? subs.finishAccept(ctx, await one(sub.id), { message: text, by }) : subs.finishReject(ctx, sub, { message: text, by });
  }
  const p = sub.process;
  const step = p.steps[p.at];
  const instead = source === 'producer' && step.kind !== 'review';
  if (accept) await applyGiven(ctx, sub, given);
  const current = (await one(sub.id)) || sub;
  const decided = withState(current.process, { status: accept ? 'accepted' : 'rejected', decided_at: now(), by, ...(instead ? { instead: true } : {}), message: text, ...(Object.keys(given).length ? { given } : {}) });
  const last = p.at + 1 >= p.steps.length;
  const next = accept && !last ? { ...decided, at: p.at + 1 } : decided;
  const saved = await save(current, next);
  if (!saved) throw conflict('the request moved on meanwhile: read it again');
  await voidLinks(sub.id, step.id);
  await audit(ctx, {
    action: accept ? 'subscription.step.accept' : 'subscription.step.reject',
    workspaceId: sub.workspace_id,
    entityKind: 'subscription',
    entityId: sub.id,
    summary: `${stepLabel(step)}: ${accept ? 'accepted' : 'rejected'}${instead ? ` by ${by}, in its place` : by ? ` by ${by}` : ''}${text ? `: ${text}` : ''}`,
  });
  if (!accept) return subs.finishReject(ctx, saved, { message: text, by, step: stepLabel(step) });
  if (last) return subs.finishAccept(ctx, saved, { message: text, by });
  await subs.notifyConsumer(saved, { kind: 'subscription.step', values: { step: stepLabel(step), next: stepLabel(p.steps[p.at + 1]), message: text } });
  await begin(saved);
  return one(sub.id);
}

// a step run again by a producer: a call that failed, links nobody answered or to send again
export async function retryStep(ctx, sub) {
  if (sub.status !== 'pending' || !sub.process) throw badRequest('only a request waiting at a step is run again');
  const p = sub.process;
  const step = p.steps[p.at];
  if (step.kind === 'review') throw badRequest('the review of the team is decided, not run again');
  const saved = await save(sub, withState(p, { status: 'queued', error: null, votes: {}, attempts: 0 }));
  if (!saved) throw conflict('the request moved on meanwhile: read it again');
  await voidLinks(sub.id, step.id);
  await audit(ctx, { action: 'subscription.step.retry', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `${stepLabel(step)}: run again` });
  await begin(saved);
  return one(sub.id);
}

// ---------------------------------------------------------------- the links: an external validator, a call back

async function linkOf(token, kind) {
  const [l] = await db`select * from validation_links where token_hash = ${hashToken(token)} and kind = ${kind}`;
  if (!l || l.used_at || new Date(l.expires_at) < new Date()) throw notFound('this link is used, expired, or unknown');
  const sub = await one(l.subscription_id);
  const step = sub?.process?.steps[sub.process.at];
  if (!sub || sub.status !== 'pending' || step?.id !== l.step_id) throw notFound('this request is decided already, or no longer waits for this link');
  return { link: l, sub, step };
}

// what an external validator reads before deciding: the request, who asks, its answers
export async function validatorView(workspaceId, token) {
  const { link, sub, step } = await linkOf(token, 'email');
  if (sub.workspace_id !== workspaceId) throw notFound('this link is used, expired, or unknown');
  const r = await requestOf(sub);
  const fields = await db`select key, label from metadata_fields where workspace_id = ${sub.workspace_id} and scope = 'subscription'`;
  const labels = Object.fromEntries(fields.map((f) => [f.key, f.label || f.key]));
  return {
    email: link.email,
    expires_at: link.expires_at,
    step: { name: step.name || null, mode: step.mode, validators: step.emails.length, index: sub.process.at + 1, of: sub.process.steps.length },
    api: `${r.api_name} ${r.api_version}`,
    plan: sub.request?.plan_name || sub.plan_id,
    application: r.application,
    team: r.team,
    requester: r.requester_id ? { name: r.requester_name, email: r.requester_email } : null,
    usage: sub.request?.usage || '',
    answers: Object.entries(sub.metadata || {}).map(([k, v]) => ({ label: labels[k] || k, value: v })),
    requested_at: sub.created_at,
  };
}

// an external validator decides: *one of them* decides the step; with *all*, a rejection decides it, the
// acceptances are counted until every address accepted
export async function validatorDecides(workspaceId, token, { accept, message = '' }) {
  const { link, sub, step } = await linkOf(token, 'email');
  if (sub.workspace_id !== workspaceId) throw notFound('this link is used, expired, or unknown');
  const text = String(message || '').trim().slice(0, 2000);
  await db`update validation_links set used_at = now(), decision = ${accept ? 'accept' : 'reject'}, message = ${text} where id = ${link.id} and used_at is null`;
  const ws = await wsOf(sub.workspace_id);
  const ctx = systemCtx(ws, 'validator', link.email);
  if (!accept || step.mode === 'any') return decideStep(ctx, sub, { accept, message: text, by: link.email, source: 'email' }).then(() => ({ decided: true, accepted: accept }));
  const [{ yes }] = await db`select count(*)::int as yes from validation_links where subscription_id = ${sub.id} and step_id = ${step.id} and kind = 'email' and decision = 'accept'`;
  if (yes >= step.emails.length) return decideStep(ctx, sub, { accept: true, message: text, by: link.email, source: 'email' }).then(() => ({ decided: true, accepted: true }));
  const state = sub.process.states[sub.process.at];
  await save(sub, withState(sub.process, { votes: { ...(state.votes || {}), [link.email]: 'accept' } }));
  await audit(ctx, { action: 'subscription.step.vote', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `${stepLabel(step)}: ${link.email} accepted — ${yes} of ${step.emails.length}` });
  return { decided: false, accepted: true, waiting_for: step.emails.length - yes };
}

// a third-party system that answered `pending` calls back with its decision
export async function callback(token, body = {}) {
  const { link, sub, step } = await linkOf(token, 'callback');
  if (!['accept', 'reject'].includes(body.decision)) throw badRequest('decision: accept or reject');
  const [endpoint] = await db`select name from decision_endpoints where id = ${step.endpointId}`;
  const ws = await wsOf(sub.workspace_id);
  await db`update validation_links set used_at = now(), decision = ${body.decision} where id = ${link.id} and used_at is null`;
  const by = endpoint?.name || 'a third-party system';
  try {
    await decideStep(systemCtx(ws, 'decision_endpoint'), sub, { accept: body.decision === 'accept', message: String(body.message || ''), given: givenOf(body), by, source: 'http' });
  } catch (e) {
    await failNow(sub.id, `what ${by} gave is refused: ${e.message}`);
    throw badRequest(`refused: ${e.message}`);
  }
  return { ok: true };
}

// where a request stands, as its consumer reads it: the steps by their name, what each said — never the addresses
// of the validators, the endpoints, nor what a system answered
export function consumerProcess(process) {
  if (!process) return null;
  return {
    at: process.at,
    expires_at: process.expires_at,
    steps: process.steps.map((s, i) => ({ name: s.name || null, kind: s.kind, status: process.states[i]?.status || 'queued' })),
  };
}

// ---------------------------------------------------------------- the sweep: calls due, deadlines, requests expired

export async function validationSweep() {
  const pending = await db`select * from subscriptions where status = 'pending' and process is not null`;
  let n = 0;
  for (const sub of pending) {
    const p = sub.process;
    const state = p.states[p.at];
    const step = p.steps[p.at];
    try {
      if (p.expires_at && new Date(p.expires_at) < new Date()) {
        const ws = await wsOf(sub.workspace_id);
        await voidLinks(sub.id);
        await subs.finishReject(systemCtx(ws, 'workflow'), sub, { message: 'the request expired before it was decided', by: null, expired: true });
        n++;
      } else if (state.status === 'queued') await begin(sub);
      else if (state.status === 'calling' && new Date(state.next_at) <= new Date()) n += (await callOnce(sub)) ? 1 : 0;
      else if (state.status === 'waiting' && state.deadline_at && new Date(state.deadline_at) < new Date()) {
        await fail(sub, step.kind === 'email' ? 'no validator answered before the links expired' : 'the third-party system did not answer before its deadline');
        n++;
      }
    } catch (e) {
      console.error('[apim] validation sweep', sub.id, e.message);
    }
  }
  return n;
}
