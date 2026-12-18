// The validation of a request in steps (steps.js): a subscription — the steps of the snapshot it was made on —, or a
// request to join a portal — the steps of the portal when it was made. Run in order, never in the request path: each
// one starts in the task queue, the calls of a third-party system are replayed by a sweep —, a rejection at any step
// closing the request with its message, the last yes accepting it (a paid subscription then waits for its payment).
//
// - the review of those who decide: the team of the API for a subscription — with limits of its own, metadata on its
//   keys and a name if they want —, the administrators of the workspace for a request to join;
// - an external validator by email: a signed link to each address, once, until it expires, to a page of the
//   portal that shows the request; *one of them* decides, or *all* must accept;
// - a third-party system over HTTP: the request posted to a decision endpoint of the workspace, signed as the
//   webhooks, replayed while it does not answer (5 s, 5 min, 30 min, 2 h, 5 h, 10 h…) until the deadline of the
//   step; it answers accept or reject — with a message, and what the request takes (metadata, limits, a name for a
//   subscription; the metadata of the member for a request to join) —, or `pending`, and calls back a signed url of
//   the product before the deadline.
//
// A step that fails (no answer before its deadline, a decision endpoint deleted, what it gave refused) says why,
// and those who decide are told: they run it again, or decide in its place. The request expires after the days of
// its plan, or of its portal. Every step is audited, so sent to the webhooks.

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

// a request made before steps existed, waiting for the review of those who decide
const LEGACY = { steps: [{ id: 'review', kind: 'review', name: '' }], at: 0, states: [{ status: 'waiting' }], expires_at: null, legacy: true };
export const processOf = (req) => req.process || LEGACY;

export function newProcess(steps, requestDays, at = Date.now()) {
  if (!steps.length) return null;
  return { steps, at: 0, states: steps.map(() => ({ status: 'queued' })), expires_at: new Date(at + requestDays * DAY).toISOString() };
}

const wsOf = async (id) => (await db`select * from workspaces where id = ${id}`)[0];
const systemCtx = (ws, via, who = null) => ({ user: who ? { id: null, email: who, name: who } : null, via, role: 'admin', workspace: ws });
const joining = () => import('./joining.js');

// ---------------------------------------------------------------- the kinds of request

// what a subscription gives as it is accepted: metadata on the keys, limits of its own, a name
const subscriptionGiven = (b = {}) => ({
  ...(b.metadata && typeof b.metadata === 'object' ? { metadata: b.metadata } : {}),
  ...(b.limits && typeof b.limits === 'object' ? { limits: b.limits } : {}),
  ...(typeof b.name === 'string' && b.name.trim() ? { name: b.name.trim() } : {}),
});

async function subscriptionRequest(sub) {
  const [row] = await db`select a.name as application, a.id as application_id, a.metadata as application_metadata, t.id as team_id, t.name as team,
      api.name as api_name, api.version as api_version, u.id as requester_id, u.email as requester_email, u.name as requester_name
    from subscriptions s join applications a on a.id = s.application_id join teams t on t.id = a.team_id join apis api on api.id = s.api_id
    left join users u on u.id = s.requested_by where s.id = ${sub.id}`;
  return row || {};
}

async function memberLabels(workspaceId, scope) {
  const fields = await db`select key, label from metadata_fields where workspace_id = ${workspaceId} and scope = ${scope}`;
  return Object.fromEntries(fields.map((f) => [f.key, f.label || f.key]));
}

const KINDS = {
  subscription: {
    entity: 'subscription',
    one: async (id) => (await db`select * from subscriptions where id = ${id}`)[0] || null,
    save: async (req, process) =>
      (await db`update subscriptions set process = ${process}, updated_at = now() where id = ${req.id} and status = 'pending' and process = ${req.process}::jsonb returning *`)[0] || null,
    pending: () => db`select * from subscriptions where status = 'pending' and process is not null`,
    linkOf: (l) => l.subscription_id,
    insertLink: (req, l) =>
      db`insert into validation_links (id, subscription_id, step_id, kind, email, token_hash, sealed, expires_at) values (${newId('vlk')}, ${req.id}, ${l.step_id}, ${l.kind}, ${l.email || null}, ${l.token_hash}, ${l.sealed || null}, ${l.expires_at})`,
    voidLinks: (id, stepId) => db`update validation_links set used_at = coalesce(used_at, now()) where subscription_id = ${id} and (${stepId}::text is null or step_id = ${stepId}) and used_at is null`,
    callbackOf: (id, stepId) => db`select sealed from validation_links where subscription_id = ${id} and step_id = ${stepId} and kind = 'callback' and used_at is null order by created_at desc limit 1`,
    accepted: (id, stepId) => db`select count(*)::int as yes from validation_links where subscription_id = ${id} and step_id = ${stepId} and kind = 'email' and decision = 'accept'`,
    reviewStarts: (req, step) => subs.notifyProducers(req, { kind: 'subscription.request', values: { usage: req.request?.usage || '', step: step.name || '' } }),
    stepAccepted: (req, values) => subs.notifyConsumer(req, { kind: 'subscription.step', values }),
    stepFailed: (req, values) => subs.notifyProducers(req, { kind: 'subscription.step.failed', values }),
    givenOf: subscriptionGiven,
    async applyGiven(ctx, req, given = {}) {
      if (given.metadata) await subs.setOwnMetadata(ctx, req, given.metadata);
      if (given.limits) await subs.setSubscriptionOverrides(ctx, await KINDS.subscription.one(req.id), given.limits);
      if (given.name) await subs.nameSubscription(ctx, await KINDS.subscription.one(req.id), given.name);
    },
    accept: (ctx, req, o) => subs.finishAccept(ctx, req, o),
    reject: (ctx, req, o) => subs.finishReject(ctx, req, o),
    async payload(req, step, callbackUrl) {
      const r = await subscriptionRequest(req);
      return {
        type: 'subscription.validation',
        subscription: { id: req.id, name: req.name || null, requested_at: req.created_at },
        api: { id: req.api_id, name: r.api_name, version: r.api_version },
        plan: { id: req.plan_id, name: req.request?.plan_name || req.plan_id },
        application: { id: r.application_id, name: r.application, metadata: r.application_metadata || {} },
        team: { id: r.team_id, name: r.team },
        requester: r.requester_id ? { id: r.requester_id, email: r.requester_email, name: r.requester_name } : null,
        answers: { usage: req.request?.usage || '', metadata: req.metadata || {}, terms_accepted: !!req.request?.terms_accepted },
      };
    },
    async email(req, step) {
      const r = await subscriptionRequest(req);
      return {
        kind: 'validation.ask',
        values: { api: `${r.api_name} ${r.api_version}`, plan: req.request?.plan_name || req.plan_id, application: r.application, team: r.team, requester: r.requester_name || r.requester_email || '—', step: step.name || '', days: step.linkDays },
      };
    },
    async view(req) {
      const r = await subscriptionRequest(req);
      const labels = await memberLabels(req.workspace_id, 'subscription');
      return {
        kind: 'subscription',
        api: `${r.api_name} ${r.api_version}`,
        plan: req.request?.plan_name || req.plan_id,
        application: r.application,
        team: r.team,
        requester: r.requester_id ? { name: r.requester_name, email: r.requester_email } : null,
        usage: req.request?.usage || '',
        answers: Object.entries(req.metadata || {}).map(([k, v]) => ({ label: labels[k] || k, value: v })),
        requested_at: req.created_at,
      };
    },
  },

  // a request to join a portal: the administrators of the workspace decide, a step may give the metadata of the member
  membership: {
    entity: 'membership_request',
    one: async (id) => (await db`select r.*, u.email, u.name from membership_requests r join users u on u.id = r.user_id where r.id = ${id}`)[0] || null,
    async save(req, process) {
      const [row] = await db`update membership_requests set process = ${process} where id = ${req.id} and status = 'pending' and process = ${req.process}::jsonb returning id`;
      return row ? KINDS.membership.one(row.id) : null;
    },
    pending: () => db`select r.*, u.email, u.name from membership_requests r join users u on u.id = r.user_id where r.status = 'pending' and r.process is not null`,
    linkOf: (l) => l.membership_request_id,
    insertLink: (req, l) =>
      db`insert into validation_links (id, membership_request_id, step_id, kind, email, token_hash, sealed, expires_at) values (${newId('vlk')}, ${req.id}, ${l.step_id}, ${l.kind}, ${l.email || null}, ${l.token_hash}, ${l.sealed || null}, ${l.expires_at})`,
    voidLinks: (id, stepId) => db`update validation_links set used_at = coalesce(used_at, now()) where membership_request_id = ${id} and (${stepId}::text is null or step_id = ${stepId}) and used_at is null`,
    callbackOf: (id, stepId) => db`select sealed from validation_links where membership_request_id = ${id} and step_id = ${stepId} and kind = 'callback' and used_at is null order by created_at desc limit 1`,
    accepted: (id, stepId) => db`select count(*)::int as yes from validation_links where membership_request_id = ${id} and step_id = ${stepId} and kind = 'email' and decision = 'accept'`,
    reviewStarts: async (req) => (await joining()).notifyRequest(req),
    stepAccepted: async (req, values) => (await joining()).tellPerson(req, { kind: 'membership.step', values }),
    stepFailed: async (req, values) => (await joining()).tellAdmins(req, { kind: 'membership.step.failed', values }),
    givenOf: (b = {}) => (b.metadata && typeof b.metadata === 'object' && !Array.isArray(b.metadata) ? { metadata: b.metadata } : {}),
    applyGiven: async (ctx, req, given = {}) => (given.metadata ? (await joining()).completeAnswers(ctx, req, given.metadata) : null),
    accept: async (ctx, req, { message, by }) => (await joining()).acceptRequest(ctx, req, { message, by }),
    reject: async (ctx, req, { message, by, step, expired, retry }) => (await joining()).rejectRequest(ctx, req, { message, by, step, expired, ...(retry ? { retry } : {}) }),
    async payload(req) {
      const ws = await wsOf(req.workspace_id);
      return {
        type: 'membership.validation',
        request: { id: req.id, requested_at: req.created_at, via: req.via },
        workspace: { id: ws.id, slug: ws.slug, name: ws.name },
        person: { id: req.user_id, email: req.email, name: req.name },
        answers: { metadata: req.answers || {}, motivation: req.motivation || '' },
      };
    },
    email: async (req, step) => ({ kind: 'membership.ask', values: { person: req.name || req.email, email: req.email, step: step.name || '', days: step.linkDays } }),
    async view(req) {
      const labels = await memberLabels(req.workspace_id, 'member');
      return {
        kind: 'membership',
        person: { name: req.name, email: req.email },
        via: req.via,
        motivation: req.motivation || '',
        answers: Object.entries(req.answers || {}).map(([k, v]) => ({ label: labels[k] || k, value: v })),
        requested_at: req.created_at,
      };
    },
  },
};

// a request carries its kind (not stored, not spread): a subscription when it does not say
const tag = (kind, row) => (row ? Object.defineProperty(row, '_kind', { value: kind, enumerable: false, configurable: true }) : row);
const kindOf = (req) => req?._kind || 'subscription';
const label = (req, step) => stepLabel(step, kindOf(req));
const K = (req) => KINDS[kindOf(req)];
export const loadRequest = async (kind, id) => tag(kind, await KINDS[kind].one(id));
const reload = async (req) => tag(kindOf(req), await K(req).one(req.id));

// the process saved over the one read: another writer first, nothing
async function save(req, process) {
  return tag(kindOf(req), await K(req).save(req, process));
}
const withState = (p, patch) => ({ ...p, states: p.states.map((s, i) => (i === p.at ? { ...s, ...patch } : s)) });

// the links of a step used up: a decision taken, the step run again, the request closed
const voidLinks = (req, stepId = null) => K(req).voidLinks(req.id, stepId);
const auditStep = (ctx, req, action, summary) => audit(ctx, { action: `${kindOf(req)}.step.${action}`, workspaceId: req.workspace_id, entityKind: K(req).entity, entityId: req.id, summary });

// ---------------------------------------------------------------- starting a step

export async function begin(req) {
  if (!req.process) return;
  const kind = kindOf(req);
  await enqueue('validation_step', { kind, id: req.id, at: req.process.at }, { dedupeKey: `step:${req.id}:${req.process.at}` });
}

// a step started at once, where it may be: a review only tells who decides — the request of a person to join reads
// so in the console as soon as it is made; the others go through the queue
export async function beginNow(req) {
  if (!req.process) return null;
  const step = req.process.steps[req.process.at];
  if (step.kind === 'review' && req.process.states[req.process.at].status === 'queued') return beginReview(req, step);
  return begin(req);
}

registerTaskHandler('validation_step', async ({ kind = 'subscription', id, subscription_id, at }) => {
  const req = await loadRequest(kind, id || subscription_id);
  if (!req || req.status !== 'pending' || !req.process || req.process.at !== at) return 'stale';
  const state = req.process.states[at];
  if (state.status !== 'queued') return state.status;
  const step = req.process.steps[at];
  if (step.kind === 'review') return beginReview(req, step);
  if (step.kind === 'email') return beginEmail(req, step);
  return beginHttp(req, step);
});

async function beginReview(req, step) {
  const saved = await save(req, withState(req.process, { status: 'waiting', started_at: now() }));
  if (!saved) return 'moved';
  await K(saved).reviewStarts(saved, step);
  return 'waiting';
}

async function beginEmail(req, step) {
  const ws = await wsOf(req.workspace_id);
  const expires = new Date(Date.now() + step.linkDays * DAY);
  const tokens = step.emails.map((email) => ({ email, token: newToken() }));
  const saved = await save(req, withState(req.process, { status: 'waiting', started_at: now(), deadline_at: expires.toISOString(), votes: {} }));
  if (!saved) return 'moved';
  const { deliver } = await import('./email.js');
  const { portalAccountEmail, portalBase } = await import('./accounts.js');
  const lang = ws.portal?.defaultLanguage || 'en';
  const { kind, values } = await K(saved).email(saved, step);
  for (const { email, token } of tokens) {
    await K(saved).insertLink(saved, { step_id: step.id, kind: 'email', email, token_hash: hashToken(token), expires_at: expires });
    const message = await portalAccountEmail(ws, kind, lang, { link: `${portalBase(ws)}/validate/${token}`, ...values });
    await deliver({ to: email, ...message, kind, workspaceId: req.workspace_id });
  }
  await auditStep(systemCtx(ws, 'workflow'), saved, 'start', `${label(req, step)}: asked ${step.emails.join(', ')} by email (${step.mode === 'all' ? 'all of them' : 'one of them'})`);
  return 'waiting';
}

async function beginHttp(req, step) {
  const token = newToken();
  const deadline = new Date(Date.now() + step.deadlineHours * 3600e3);
  const saved = await save(req, withState(req.process, { status: 'calling', started_at: now(), attempts: 0, next_at: now(), deadline_at: deadline.toISOString() }));
  if (!saved) return 'moved';
  await K(saved).insertLink(saved, { step_id: step.id, kind: 'callback', token_hash: hashToken(token), sealed: seal(token), expires_at: deadline });
  await callOnce(saved);
  return 'called';
}

// ---------------------------------------------------------------- the call of a third-party system

async function payloadOf(req, step, callbackUrl) {
  return {
    ...(await K(req).payload(req, step)),
    id: `${req.id}.${step.id}`,
    step: { id: step.id, name: step.name || null, index: req.process.at + 1, of: req.process.steps.length },
    callback_url: callbackUrl,
    deadline: req.process.states[req.process.at].deadline_at,
  };
}

export async function callOnce(req) {
  const p = req.process;
  const state = p?.states[p.at];
  if (!state || state.status !== 'calling' || new Date(state.next_at) > new Date()) return null;
  // claimed for a minute: another instance, or the sweep, skips it
  const claimed = await save(req, withState(p, { next_at: new Date(Date.now() + 60000).toISOString() }));
  if (!claimed) return null;
  const step = p.steps[p.at];
  const ws = await wsOf(req.workspace_id);
  const [endpoint] = await db`select * from decision_endpoints where id = ${step.endpointId} and workspace_id = ${req.workspace_id}`;
  if (!endpoint) return fail(claimed, 'its decision endpoint was deleted');
  const { portalBase } = await import('./accounts.js');
  const [back] = await K(req).callbackOf(req.id, step.id);
  if (!back) return fail(claimed, 'its call back url is used or expired');
  const { id: _, ...payload } = await payloadOf(claimed, step, `${portalBase(ws)}/front/api/validations/callback/${open(back.sealed)}`);
  const id = `${req.id}.${step.id}`;
  const body = JSON.stringify({ type: payload.type, id, ...payload });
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
  const fresh = await reload(req);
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
    await auditStep(ctx, fresh, 'wait', `${label(req, step)}: ${endpoint.name} answers later${answer.message ? `: ${answer.message}` : ''}`);
    return { pending: true };
  }
  await save(fresh, withState(fresh.process, { attempts, error: null, last_status: status }));
  return decideStep(ctx, await reload(req), { accept: answer.decision === 'accept', message: String(answer.message || ''), given: K(req).givenOf(answer), by: endpoint.name, source: 'http' }).catch((e) =>
    failNow(req, `what ${endpoint.name} gave is refused: ${e.message}`)
  );
}

async function failNow(req, error) {
  const fresh = await reload(req);
  return fresh?.status === 'pending' ? fail(fresh, error) : null;
}

async function fail(req, error) {
  const step = req.process.steps[req.process.at];
  const saved = await save(req, withState(req.process, { status: 'failed', error, failed_at: now() }));
  if (!saved) return null;
  const ws = await wsOf(req.workspace_id);
  await auditStep(systemCtx(ws, 'workflow'), saved, 'fail', `${label(req, step)} failed: ${error}`);
  await K(saved).stepFailed(saved, { step: label(req, step), error });
  return { failed: error };
}

// ---------------------------------------------------------------- deciding

// The current step decided: by whom the step asks — the team of the API or the administrators, a validator, a
// system —, or by one who decides in its place. Accepted, the next step starts, or the request is accepted;
// rejected, it is closed with the message
export async function decideStep(ctx, req, { accept, message = '', given = {}, by = ctx.user?.email || null, source = 'producer', closing = {} }) {
  if (req.status !== 'pending') throw badRequest(`a ${req.status} ${kindOf(req) === 'membership' ? 'request' : 'subscription'} is not waiting for a decision`);
  const k = K(req);
  const text = String(message || '').trim().slice(0, 2000);
  if (!req.process) {
    // a request made before the steps: the review, as before
    if (accept) await k.applyGiven(ctx, req, given);
    return accept ? k.accept(ctx, (await reload(req)) || req, { message: text, by }) : k.reject(ctx, req, { message: text, by, ...closing });
  }
  const p = req.process;
  const step = p.steps[p.at];
  const instead = source === 'producer' && step.kind !== 'review';
  if (accept) await k.applyGiven(ctx, req, given);
  const current = (await reload(req)) || req;
  const decided = withState(current.process, { status: accept ? 'accepted' : 'rejected', decided_at: now(), by, ...(instead ? { instead: true } : {}), message: text, ...(Object.keys(given).length ? { given } : {}) });
  const last = p.at + 1 >= p.steps.length;
  const next = accept && !last ? { ...decided, at: p.at + 1 } : decided;
  const saved = await save(current, next);
  if (!saved) throw conflict('the request moved on meanwhile: read it again');
  await voidLinks(req, step.id);
  await auditStep(ctx, req, accept ? 'accept' : 'reject', `${label(req, step)}: ${accept ? 'accepted' : 'rejected'}${instead ? ` by ${by}, in its place` : by ? ` by ${by}` : ''}${text ? `: ${text}` : ''}`);
  // what closes it says how: a request to join refused for good (closing.retry)
  if (!accept) return k.reject(ctx, saved, { message: text, by, step: label(req, step), ...closing });
  if (last) return k.accept(ctx, saved, { message: text, by });
  await k.stepAccepted(saved, { step: label(req, step), next: label(req, p.steps[p.at + 1]), message: text });
  await begin(saved);
  return reload(req);
}

// a step run again by one who decides: a call that failed, links nobody answered or to send again
export async function retryStep(ctx, req) {
  if (req.status !== 'pending' || !req.process) throw badRequest('only a request waiting at a step is run again');
  const p = req.process;
  const step = p.steps[p.at];
  if (step.kind === 'review') throw badRequest('a review is decided, not run again');
  const saved = await save(req, withState(p, { status: 'queued', error: null, votes: {}, attempts: 0 }));
  if (!saved) throw conflict('the request moved on meanwhile: read it again');
  await voidLinks(req, step.id);
  await auditStep(ctx, req, 'retry', `${label(req, step)}: run again`);
  await begin(saved);
  return reload(req);
}

// the review started over at its first step — what it was decided on changed —: the same steps, the same deadline, the
// links of the steps used up, what each step said kept in its history
export async function restart(ctx, req, reason) {
  if (req.status !== 'pending' || !req.process) return req;
  const p = req.process;
  if (p.at === 0 && p.states[0]?.status === 'queued') return req;
  const next = { steps: p.steps, at: 0, states: p.steps.map(() => ({ status: 'queued' })), expires_at: p.expires_at, history: [...(p.history || []), { at: now(), reason, was_at: p.at, states: p.states }] };
  const saved = await save(req, next);
  if (!saved) throw conflict('the request moved on meanwhile: read it again');
  await voidLinks(req);
  await auditStep(ctx, req, 'restart', `the review starts over at its first step: ${reason}`);
  await beginNow(saved);
  return reload(req);
}

// a request closed by whoever made it: the links of its steps used up
export const closeLinks = (req) => voidLinks(req);

// ---------------------------------------------------------------- the links: an external validator, a call back

async function linkOf(token, kind) {
  const [l] = await db`select * from validation_links where token_hash = ${hashToken(token)} and kind = ${kind}`;
  if (!l || l.used_at || new Date(l.expires_at) < new Date()) throw notFound('this link is used, expired, or unknown');
  const req = l.membership_request_id ? await loadRequest('membership', l.membership_request_id) : await loadRequest('subscription', l.subscription_id);
  const step = req?.process?.steps[req.process.at];
  if (!req || req.status !== 'pending' || step?.id !== l.step_id) throw notFound('this request is decided already, or no longer waits for this link');
  return { link: l, req, step };
}

// what an external validator reads before deciding: the request, who asks, its answers
export async function validatorView(workspaceId, token) {
  const { link, req, step } = await linkOf(token, 'email');
  if (req.workspace_id !== workspaceId) throw notFound('this link is used, expired, or unknown');
  return {
    email: link.email,
    expires_at: link.expires_at,
    step: { name: step.name || null, mode: step.mode, validators: step.emails.length, index: req.process.at + 1, of: req.process.steps.length },
    ...(await K(req).view(req)),
  };
}

// an external validator decides: *one of them* decides the step; with *all*, a rejection decides it, the
// acceptances are counted until every address accepted
export async function validatorDecides(workspaceId, token, { accept, message = '' }) {
  const { link, req, step } = await linkOf(token, 'email');
  if (req.workspace_id !== workspaceId) throw notFound('this link is used, expired, or unknown');
  const text = String(message || '').trim().slice(0, 2000);
  await db`update validation_links set used_at = now(), decision = ${accept ? 'accept' : 'reject'}, message = ${text} where id = ${link.id} and used_at is null`;
  const ws = await wsOf(req.workspace_id);
  const ctx = systemCtx(ws, 'validator', link.email);
  if (!accept || step.mode === 'any') return decideStep(ctx, req, { accept, message: text, by: link.email, source: 'email' }).then(() => ({ decided: true, accepted: accept }));
  const [{ yes }] = await K(req).accepted(req.id, step.id);
  if (yes >= step.emails.length) return decideStep(ctx, req, { accept: true, message: text, by: link.email, source: 'email' }).then(() => ({ decided: true, accepted: true }));
  const state = req.process.states[req.process.at];
  await save(req, withState(req.process, { votes: { ...(state.votes || {}), [link.email]: 'accept' } }));
  await auditStep(ctx, req, 'vote', `${label(req, step)}: ${link.email} accepted — ${yes} of ${step.emails.length}`);
  return { decided: false, accepted: true, waiting_for: step.emails.length - yes };
}

// a third-party system that answered `pending` calls back with its decision
export async function callback(token, body = {}) {
  const { link, req, step } = await linkOf(token, 'callback');
  if (!['accept', 'reject'].includes(body.decision)) throw badRequest('decision: accept or reject');
  const [endpoint] = await db`select name from decision_endpoints where id = ${step.endpointId}`;
  const ws = await wsOf(req.workspace_id);
  await db`update validation_links set used_at = now(), decision = ${body.decision} where id = ${link.id} and used_at is null`;
  const by = endpoint?.name || 'a third-party system';
  try {
    await decideStep(systemCtx(ws, 'decision_endpoint'), req, { accept: body.decision === 'accept', message: String(body.message || ''), given: K(req).givenOf(body), by, source: 'http' });
  } catch (e) {
    await failNow(req, `what ${by} gave is refused: ${e.message}`);
    throw badRequest(`refused: ${e.message}`);
  }
  return { ok: true };
}

// where a request stands, as the one who asks reads it: the steps by their name, what each said — never the
// addresses of the validators, the endpoints, nor what a system answered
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
  let n = 0;
  for (const kind of Object.keys(KINDS)) {
    for (const row of await KINDS[kind].pending()) {
      const req = tag(kind, row);
      const p = req.process;
      const state = p.states[p.at];
      const step = p.steps[p.at];
      try {
        if (p.expires_at && new Date(p.expires_at) < new Date()) {
          const ws = await wsOf(req.workspace_id);
          await voidLinks(req);
          await K(req).reject(systemCtx(ws, 'workflow'), req, { message: 'the request expired before it was decided', by: null, expired: true });
          n++;
        } else if (state.status === 'queued') await begin(req);
        else if (state.status === 'calling' && new Date(state.next_at) <= new Date()) n += (await callOnce(req)) ? 1 : 0;
        else if (state.status === 'waiting' && state.deadline_at && new Date(state.deadline_at) < new Date()) {
          await fail(req, step.kind === 'email' ? 'no validator answered before the links expired' : 'the third-party system did not answer before its deadline');
          n++;
        }
      } catch (e) {
        console.error('[apim] validation sweep', req.id, e.message);
      }
    }
  }
  return n;
}
