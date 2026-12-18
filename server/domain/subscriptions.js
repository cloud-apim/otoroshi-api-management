// Subscriptions: (application x plan) -> state + credentials. The approval workflow belongs entirely
// to the product: Otoroshi only carries `validation` as a label. A subscription is projected once it
// is effective (active, or suspended: its keys disabled) — a pending one, waiting for a producer or a
// payment, is not on the gateway at all.

import { db, newId } from '../db/index.js';
import { badRequest, conflict, forbidden, notFound } from '../http/router.js';
import { hasAccess } from './access.js';
import { stepsOf } from './steps.js';
import * as workflow from './workflow.js';
import { audit } from './audit.js';
import { CREDENTIAL_KINDS, DEFAULT_REMINDERS, normalizeDraft, plansAreEquivalent, termEnd, termMs, termOf } from './model.js';
import { enqueue, registerTaskHandler, PermanentError } from './tasks.js';
import { currentDeployment, deployedSnapshot } from './deployments.js';
import { aclAllows, isTeamMember, userAclTags } from './identity.js';
import { oto } from '../otoroshi/client.js';
import { buildOtoroshiSubscription } from '../otoroshi/projection.js';
import { validateValues } from './metadata.js';
import { keyMetadata, normalizeOwnMetadata } from './field-rules.js';
import { stable } from './diff.js';
import { keyMetadataFor, runningDraft, subscriptionFields } from './subscription-fields.js';
import { normalizeOverrides, overridesProblems, ownBudget, ownBudgetId, ownLimits } from './subscription-overrides.js';
import { derivedBudget } from './ai-budgets.js';
import { DERIVED_PATHS, META, OWNER_MARKER } from '../otoroshi/client.js';
import { notify, notifyApiTeam } from './notifications.js';
import { requireUnmanaged } from './applications.js';
import { config } from '../config.js';
import { open, seal } from './secrets.js';
import { apikeyBearer } from '../otoroshi/bearer.js';
import { workspaceLocation } from './gateway-location.js';

// expired: its end date passed — its keys disabled on the gateway, kept, until it is renewed or closed
export const OPEN_STATUSES = ['pending', 'pending_payment', 'active', 'suspended', 'expired'];
// the statuses a subscription is on the gateway in: active, the others with their keys disabled
export const PROJECTED_STATUSES = ['active', 'suspended', 'expired'];

export async function listSubscriptions(workspaceId, { apiId, applicationId, status, userId, planId } = {}) {
  return db`select s.*, a.name as api_name, a.translations as api_translations, a.version as api_version, a.slug as api_slug, app.name as application_name,
      app.team_id as application_team_id, t.name as team_name, u.email as requested_by_email,
      (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'client_id', c.client_id, 'kind', c.kind, 'status', c.status, 'shared', c.shared)), '[]')
         from credentials c where (c.subscription_id = s.id and c.kind <> 'alias')
           or (s.shares_credential and c.shared and c.application_id = s.application_id and c.status = 'active' and s.status in ('active', 'suspended', 'expired'))) as credentials_summary
    from subscriptions s join apis a on a.id = s.api_id join applications app on app.id = s.application_id
      join teams t on t.id = app.team_id left join users u on u.id = s.requested_by
    where s.workspace_id = ${workspaceId}
      and (${apiId || null}::text is null or s.api_id = ${apiId || null})
      and (${applicationId || null}::text is null or s.application_id = ${applicationId || null})
      and (${planId || null}::text is null or s.plan_id = ${planId || null})
      and (${status || null}::text is null or s.status = ${status || null})
      and (${userId || null}::text is null or exists (select 1 from team_members tm where tm.team_id = app.team_id and tm.user_id = ${userId || null}))
    order by s.created_at desc`;
}

export async function getSubscription(workspaceId, id) {
  const rows = await db`select s.*, a.name as api_name, a.translations as api_translations, a.version as api_version, app.name as application_name, app.team_id as application_team_id
    from subscriptions s join apis a on a.id = s.api_id join applications app on app.id = s.application_id
    where s.workspace_id = ${workspaceId} and s.id = ${id}`;
  if (!rows[0]) throw notFound('subscription not found');
  return rows[0];
}

// the secret of a credential is sealed at rest. The key of an apikey plan — its own, or the credential
// of its application it shares — is also called with its bearer, made of the client id and the secret:
// not the client credentials of an oauth2-local plan, nor an alias, which has no secret
const openCredential = (c) => {
  if (!c) return c;
  const secret = open(c.client_secret);
  // the next secret of a key whose secret rotates, given beside the current one until it replaces it
  const next = c.next_secret ? open(c.next_secret) : null;
  return {
    ...c,
    client_secret: secret,
    bearer: c.kind === 'apikey' ? apikeyBearer(c.client_id, secret) : null,
    next_secret: next || null,
    next_bearer: next && c.kind === 'apikey' ? apikeyBearer(c.client_id, next) : null,
    ...(next && c.warned?.rotation?.ends_at ? { rotation_ends_at: c.warned.rotation.ends_at } : {}),
  };
};

// the plans whose subscriptions can share the credential of their application: one client id and one
// secret for every API, each subscription calling through an alias key of its own on the gateway
export const SHARED_CREDENTIAL_KINDS = ['apikey'];

// the credentials a consumer calls a subscription with: its own keys, or, while it is on the gateway,
// the credential of its application it shares. Never its alias, which has no secret
export async function credentialsOf(subscriptionId) {
  const rows = await db`select c.*, case when c.shared then (select count(*)::int from subscriptions o
        where o.application_id = c.application_id and o.shares_credential and o.status = any(${'{' + PROJECTED_STATUSES.join(',') + '}'}::text[])) end as shared_with
    from credentials c, subscriptions s
    where s.id = ${subscriptionId}
      and ((c.subscription_id = s.id and c.kind <> 'alias')
        or (s.shares_credential and c.shared and c.application_id = s.application_id and s.status = any(${'{' + PROJECTED_STATUSES.join(',') + '}'}::text[])))
    order by c.created_at`;
  return rows.map(openCredential);
}

// the key the gateway counts the calls of a credential on: the alias of the subscription for the
// credential of its application, the credential itself otherwise
export async function countedKeyOf(sub, cred) {
  if (!cred.shared) return cred.client_id;
  return (await db`select client_id from credentials where subscription_id = ${sub.id} and kind = 'alias' and status = 'active' order by created_at desc limit 1`)[0]?.client_id || null;
}

// the credential of an application, as the gateway holds it: one active at most, its secret sealed
export async function recordSharedCredential(applicationId, key) {
  const info = { enabled: key.enabled, sharedCredential: key.sharedCredential || null };
  await db`update credentials set status = 'revoked', revoked_at = now()
    where application_id = ${applicationId} and shared and status = 'active' and client_id <> ${key.clientId}`;
  const found = (await db`select id from credentials where application_id = ${applicationId} and shared and client_id = ${key.clientId}`)[0];
  if (found) await db`update credentials set client_secret = ${seal(key.clientSecret)}, status = 'active', otoroshi = ${info}, revoked_at = null where id = ${found.id}`;
  else
    await db`insert into credentials (id, subscription_id, application_id, kind, client_id, client_secret, otoroshi, shared)
      values (${newId('cred')}, ${null}, ${applicationId}, 'apikey', ${key.clientId}, ${seal(key.clientSecret)}, ${info}, true)`;
}

// the subscriptions of an application that share its credential on an api: one at most, the
// credential naming one alias per api
async function sharesOn(applicationId, apiId, exceptId = null) {
  return (await db`select id from subscriptions where application_id = ${applicationId} and api_id = ${apiId} and shares_credential
    and status = any(${'{' + OPEN_STATUSES.join(',') + '}'}::text[]) and id <> ${exceptId || ''}`).length > 0;
}

// the plans a consumer can subscribe to are those of the snapshot running on the gateway
export async function subscribablePlans(api) {
  const snap = await deployedSnapshot(api.id);
  if (!snap) return { snapshot: null, plans: [] };
  const draft = normalizeDraft(snap.content.draft);
  return { snapshot: snap, plans: draft.plans };
}

export async function findPlan(api, planId) {
  const { snapshot, plans } = await subscribablePlans(api);
  if (!snapshot) throw badRequest('this api is not deployed: there is nothing to subscribe to');
  const plan = plans.find((p) => p.id === planId);
  if (!plan) throw badRequest('unknown plan for the deployed version of this api');
  return { plan, snapshot };
}

function now() {
  return new Date().toISOString();
}

const DAY = 86400000;

// the reminders already due when an end date is set are not sent: the consumer learns the date then
export function remindersFor(endingAt, reminders = DEFAULT_REMINDERS, at = Date.now()) {
  return { for: endingAt, days: (reminders || []).filter((d) => new Date(endingAt).getTime() - d * DAY <= at) };
}

// a subscription starts: the term its plan gave it, when it has one, ends it — unless a producer
// set its end by hand while it was waiting
export function startDates(sub, at = now()) {
  const term = sub.request?.term;
  if (!term || sub.dates?.ending_at) return { started_at: at };
  const ending = termEnd(at, term);
  return { started_at: at, ending_at: ending, ending_from: 'term', reminded: remindersFor(ending, term.reminders, new Date(at).getTime()) };
}

// the gateway serves one consumer per client id and plan: two applications cannot subscribe to a
// token or certificate plan with the same client id
export async function clientIdTaken(apiId, planId, clientId, applicationId) {
  if (!clientId) return false;
  const rows = await db`select s.id from subscriptions s join applications a on a.id = s.application_id
    where s.api_id = ${apiId} and s.plan_id = ${planId} and a.client_id = ${clientId} and a.id <> ${applicationId}
      and s.status = any(${'{' + OPEN_STATUSES.join(',') + '}'}::text[])`;
  return rows.length > 0;
}

// the name of a subscription: 80 characters at most, none when empty
export function subscriptionName(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw badRequest('the name of a subscription is a text');
  const name = value.trim();
  if (name.length > 80) throw badRequest('the name of a subscription has 80 characters at most');
  return name || null;
}

// its consumer names a subscription — Production key, CI —, shown beside its plan; none, its plan
export async function nameSubscription(ctx, sub, value) {
  const name = subscriptionName(value);
  const [row] = await db`update subscriptions set name = ${name}, updated_at = now() where id = ${sub.id} returning *`;
  await audit(ctx, { action: 'subscription.name', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: name ? `subscription ${sub.id} named ${name}` : `subscription ${sub.id} no longer named` });
  return row;
}

export async function requestSubscription(ctx, workspaceId, input) {
  const { api_id, plan_id, application_id } = input;
  const name = subscriptionName(input.name);
  // granted by a producer or an administrator, for an application of their own or of someone else (of
  // the console or of the portal): the validation of the plan skipped or not, its payment waived or the
  // consumer's to make — their choice. The terms are not asked: the grant stands for them
  const grant = input.grant
    ? { skipValidation: input.grant.skip_validation !== false, payment: input.grant.payment === 'consumer' ? 'consumer' : 'offered', note: String(input.grant.note || '').trim() }
    : null;
  const api = (await db`select * from apis where id = ${api_id} and workspace_id = ${workspaceId}`)[0];
  if (!api) throw notFound('api not found');
  if (['deprecated', 'archived'].includes(api.lifecycle)) throw badRequest(`this api is ${api.lifecycle}: new subscriptions are closed`);
  const app = (await db`select * from applications where id = ${application_id} and workspace_id = ${workspaceId}`)[0];
  if (!app) throw notFound('application not found');
  const privileged = ctx.user?.is_admin || ctx.role === 'admin' || ctx.role === 'producer';
  if (grant && (!privileged || ctx.via === 'portal')) throw forbidden('only the producers and the administrators of the workspace grant a subscription');
  if (!privileged && !(await isTeamMember(app.team_id, ctx.user.id))) throw forbidden('you are not a member of the team owning this application');
  const { plan, snapshot } = await findPlan(api, plan_id);
  if (plan.status !== 'published') throw badRequest(`plan ${plan.name} is ${plan.status}: it does not accept subscriptions`);
  // a non subscribable plan is out of self-service: only a producer can put a consumer on it (a contract)
  if (!plan.subscribable && !privileged) throw badRequest(`plan ${plan.name} is not open to self-service subscription`);
  const tags = await userAclTags(ctx.user, workspaceId);
  if (!privileged && !aclAllows(plan.visibility, plan.acl, tags)) throw forbidden('this plan is not visible to you');
  // listed on request: the team of the application obtained the access — to the API, to the plan (access.js)
  if (!privileged) {
    const access = hasAccess({ api, snapshotApi: snapshot?.content?.api, plan, teamId: app.team_id, userTags: tags });
    if (!access.ok) {
      const [team] = await db`select name from teams where id = ${app.team_id}`;
      throw forbidden(`${team?.name || 'the team of this application'} has no access to ${access.api ? `plan ${plan.name}` : api.name} yet: ask for it from its page`);
    }
  }
  if (!grant && plan.usageStatement?.enabled && plan.usageStatement?.required && !(input.usage || '').trim())
    throw badRequest('this plan asks you to describe your intended usage');
  if (!grant && plan.terms?.enabled && !input.terms_accepted) throw badRequest('you must accept the terms of use of this plan');
  if (['oauth2-remote', 'jwt', 'mtls'].includes(plan.auth.kind) && !app.client_id)
    throw badRequest(`a ${plan.auth.kind} plan identifies the consumer by its client_id: declare the expected client_id on the application first`);
  if (['oauth2-remote', 'jwt', 'mtls'].includes(plan.auth.kind) && (await clientIdTaken(api.id, plan.id, app.client_id, app.id)))
    throw conflict(`another application subscribed to ${plan.name} with the client_id ${app.client_id}: the gateway serves one consumer per client id and plan`);
  const dup = await db`select id from subscriptions where application_id = ${app.id} and api_id = ${api.id} and plan_id = ${plan.id}
    and status = any(${'{' + OPEN_STATUSES.join(',') + '}'}::text[])`;
  if (dup.length) throw conflict('this application already has an open subscription to this plan');

  // the request form of the plan: the fields of its subscriptions — the workspace's, the api's, the
  // plan's — asked to the requester; the ones written in hard are the plan's, nobody gives them
  const fields = await subscriptionFields(workspaceId, api.id, plan.id);
  // granted: the producer fills them all, the ones the portal asks and the producer's
  const checked = validateValues(fields, input.metadata || {}, { only: grant ? null : (f) => f.portal });
  if (checked.errors.length) throw badRequest(`invalid metadata: ${checked.errors.map((e) => e.message).join(', ')}`, { errors: checked.errors });
  const metadata = checked.values;
  const paid = plan.pricing?.kind === 'paid';
  // a paid plan granted: offered, or paid by the consumer from the portal
  const offered = paid && grant?.payment === 'offered';
  // a paid plan is sold through the Stripe account the workspace linked
  if (paid && !offered && (config.payments.provider === 'off' || !(await db`select payments from workspaces where id = ${workspaceId}`)[0]?.payments?.account?.id))
    throw badRequest(`${plan.name} is a paid plan, and this portal does not sell its plans yet: its administrators link a Stripe account first`);
  // the steps of its validation, as the snapshot says them: the request keeps them (workflow.js); granted with its
  // validation skipped, none
  const steps = grant?.skipValidation ? [] : stepsOf(plan);
  const process = workflow.newProcess(steps, plan.requestDays || 30);
  let status = steps.length ? 'pending' : paid && !offered ? 'pending_payment' : 'active';
  // the application calls every api with its credential: this subscription shares it, unless another
  // one of the application already does on this api — it then gets a key of its own
  const shares = !!app.shared_credential && SHARED_CREDENTIAL_KINDS.includes(plan.auth.kind) && !(await sharesOn(app.id, api.id));
  const id = newId('sub');
  const request = {
    usage: input.usage || '',
    terms_accepted: !!input.terms_accepted,
    terms_url: plan.terms?.enabled ? plan.terms.url || plan.terms.pageSlug || '' : '',
    accepted_at: input.terms_accepted ? now() : null,
    plan_name: plan.name,
    // the term of the plan as it was asked for: a later publication does not change it
    term: termOf(plan),
    // who granted it, and what they chose
    ...(grant ? { granted: { by: ctx.user?.email || null, at: now(), skip_validation: grant.skipValidation, payment: paid ? grant.payment : null, note: grant.note } } : {}),
  };
  const dates = { created_at: now(), ...(status === 'active' ? { processed_at: now(), ...startDates({ request }) } : {}) };
  const rows = await db`insert into subscriptions (id, workspace_id, api_id, plan_id, application_id, auth_kind, status, request, dates,
      payment, projection, requested_by, metadata, shares_credential, name, process)
    values (${id}, ${workspaceId}, ${api.id}, ${plan.id}, ${app.id}, ${plan.auth.kind}, ${status}, ${request}, ${dates},
      ${offered ? { status: 'offered', by: ctx.user?.email || null, at: now() } : paid ? { status: 'awaiting_payment', provider: plan.pricing.provider } : {}}, ${{ status: status === 'active' ? 'pending' : 'none' }},
      ${ctx.user?.id || null}, ${metadata}, ${shares}, ${name}, ${process}) returning *`;
  await audit(ctx, {
    action: grant ? 'subscription.grant' : 'subscription.request',
    workspaceId,
    entityKind: 'subscription',
    entityId: id,
    summary: grant
      ? `${ctx.user?.email || 'a producer'} granted ${app.name} ${api.name} ${api.version} / ${plan.name} (${status}${stepsOf(plan).length ? (grant.skipValidation ? ', validation skipped' : ', to review') : ''}${paid ? (offered ? ', offered' : ', paid by the consumer') : ''})`
      : `${app.name} requested ${api.name} ${api.version} / ${plan.name} (${status})`,
  });
  if (status === 'active') await enqueue('sync_subscription', { subscription_id: id }, { dedupeKey: `sub:${id}` });
  const created = (await db`select * from subscriptions where id = ${id}`)[0];
  // its first step starts: the team of the API told, a validator asked, a system called
  if (status === 'pending') await workflow.begin(created);
  // the team of the application is told, on its side
  if (grant) await notifyConsumer(created, { kind: 'subscription.grant', values: { status, note: grant.note } });
  return created;
}

async function setStatus(ctx, sub, status, { review, datesPatch = {}, action, summary, payment, note = null } = {}) {
  const dates = { ...sub.dates, ...datesPatch };
  const rows = await db`update subscriptions set status = ${status}, dates = ${dates}, review = ${review ?? sub.review},
      payment = ${payment ?? sub.payment}, projection = ${{ ...sub.projection, status: 'pending' }}, updated_at = now()
    where id = ${sub.id} returning *`;
  await audit(ctx, { action, workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary });
  await enqueue('sync_subscription', { subscription_id: sub.id }, { dedupeKey: `sub:${sub.id}` });
  await notifyConsumer(sub, { kind: action, values: { status, message: review?.message || '', ...(note?.values || {}) }, data: note?.data || {} });
  return (await db`select * from subscriptions where id = ${sub.id}`)[0] || rows[0];
}

// what a notification of a subscription says, beside what each one adds: its application, its plan, its API
async function subscriptionValues(sub) {
  const [app] = await db`select a.name from applications a where a.id = ${sub.application_id}`;
  const [api] = await db`select name, version from apis where id = ${sub.api_id}`;
  return { application: app?.name || '', plan: sub.request?.plan_name || sub.plan_id, api: api ? `${api.name} ${api.version}` : '' };
}

// the team owning the application sees what happens to its subscriptions (systematic), in the language of
// each of its members (notification-texts.js)
export async function notifyConsumer(sub, { kind, values = {}, data = {} }) {
  const app = (await db`select a.team_id, a.name, t.side from applications a join teams t on t.id = a.team_id where a.id = ${sub.application_id}`)[0];
  if (!app) return;
  // the application of a team of the console is told in the console
  const console_ = app.side === 'console';
  await notify({
    workspaceId: sub.workspace_id,
    teamId: app.team_id,
    face: console_ ? 'console' : 'portal',
    kind,
    values: { ...(await subscriptionValues(sub)), ...values },
    link: console_ ? `/applications/${sub.application_id}` : `/apps/${sub.application_id}`,
    data: { subscription_id: sub.id, ...data },
  });
}

// the producers of the api see what they have to decide: its team, or the administrators of the
// workspace for an api of no team
export async function notifyProducers(sub, { kind, values = {}, data = {} }) {
  const api = (await db`select team_id, name, version from apis where id = ${sub.api_id}`)[0];
  if (!api) return;
  await notifyApiTeam(api.team_id, { workspaceId: sub.workspace_id, face: 'console', kind, values: { ...(await subscriptionValues(sub)), ...values }, link: `/subscriptions?open=${sub.id}`, data: { subscription_id: sub.id, ...data } });
}

// A producer decides the step the request waits at: the review of the team — or, in its place, a validator or a
// system (workflow.js). Accepting, they may give it limits of its own, metadata on its keys, a name
export async function acceptSubscription(ctx, sub, { message = '', own_metadata, overrides, name } = {}) {
  if (sub.status !== 'pending') throw badRequest(`a ${sub.status} subscription cannot be accepted`);
  // an end date set while pending runs from the acceptance: past already, the subscription expires
  if (sub.dates?.ending_at && new Date(sub.dates.ending_at).getTime() <= Date.now()) throw badRequest('its end date has passed: move it before accepting');
  const given = { ...(own_metadata ? { metadata: own_metadata } : {}), ...(overrides ? { limits: overrides } : {}), ...(name ? { name } : {}) };
  return workflow.decideStep(ctx, sub, { accept: true, message, given });
}

export async function rejectSubscription(ctx, sub, { message = '' } = {}) {
  if (sub.status !== 'pending') throw badRequest(`a ${sub.status} subscription cannot be rejected`);
  return workflow.decideStep(ctx, sub, { accept: false, message });
}

// its last step said yes: accepted — paid, it waits for its payment
export async function finishAccept(ctx, sub, { message = '', by = ctx.user?.email || null } = {}) {
  const api = (await db`select * from apis where id = ${sub.api_id}`)[0];
  const { plan } = await findPlan(api, sub.plan_id);
  const paid = plan.pricing?.kind === 'paid';
  return setStatus(ctx, sub, paid ? 'pending_payment' : 'active', {
    review: { decision: 'accepted', by, at: now(), message },
    datesPatch: { processed_at: now(), ...(paid ? {} : startDates(sub)) },
    action: 'subscription.accept',
    summary: `subscription ${sub.id} accepted${message ? `: ${message}` : ''}`,
  });
}

// a step said no — or the request expired: closed with its message
export async function finishReject(ctx, sub, { message = '', by = ctx.user?.email || null, step = null, expired = false } = {}) {
  return setStatus(ctx, sub, 'rejected', {
    review: { decision: expired ? 'expired' : 'rejected', by, at: now(), message, ...(step ? { step } : {}) },
    datesPatch: { processed_at: now() },
    action: 'subscription.reject',
    summary: `subscription ${sub.id} ${expired ? 'expired before it was decided' : 'rejected'}${step ? ` at ${step}` : ''}${message ? `: ${message}` : ''}`,
  });
}

// Suspended: its keys disabled on the gateway, the subscription kept. By a producer — or by its consumer, a
// member of the team of its application, for a key they fear leaked or a client to stop: they resume it
// themselves, never what a producer or a missing payment suspended. A producer who suspends a subscription its
// consumer suspended takes the suspension over. A payment goes on meanwhile: closing it stops it
export async function suspendSubscription(ctx, sub, { message = '', byConsumer = false } = {}) {
  if (sub.status === 'suspended' && sub.review?.suspended_by_consumer && !byConsumer) {
    const [row] = await db`update subscriptions set review = ${{ ...sub.review, suspended_by: ctx.user?.email, suspension_message: message, suspended_by_consumer: false }}, updated_at = now() where id = ${sub.id} returning *`;
    await audit(ctx, { action: 'subscription.suspend', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `subscription ${sub.id}, suspended by its consumer, suspended by a producer: its consumer no longer resumes it` });
    return row;
  }
  if (sub.status !== 'active') throw badRequest(`a ${sub.status} subscription cannot be suspended`);
  return setStatus(ctx, sub, 'suspended', {
    review: { ...sub.review, suspended_by: ctx.user?.email, suspension_message: message, suspended_by_consumer: !!byConsumer },
    datesPatch: { suspended_at: now() },
    action: 'subscription.suspend',
    summary: byConsumer ? `subscription ${sub.id} suspended by its consumer` : `subscription ${sub.id} suspended`,
  });
}

export async function resumeSubscription(ctx, sub, { byConsumer = false } = {}) {
  if (sub.status !== 'suspended') throw badRequest(`a ${sub.status} subscription cannot be resumed`);
  if (byConsumer && (!sub.review?.suspended_by_consumer || sub.payment?.suspended_for_payment))
    throw forbidden(sub.payment?.suspended_for_payment ? 'this subscription is suspended for want of payment: it resumes once paid' : 'this subscription was suspended by the team of the API: it resumes it');
  return setStatus(ctx, sub, 'active', {
    review: { ...sub.review, suspended_by_consumer: false },
    datesPatch: { resumed_at: now() },
    action: 'subscription.resume',
    summary: byConsumer ? `subscription ${sub.id} resumed by its consumer` : `subscription ${sub.id} resumed`,
  });
}

// the end of a subscription, at a date a producer sets: past it, the subscription expires (its keys
// disabled). Moving the date forward, or removing it, renews an expired subscription with its keys.
export async function setEnding(ctx, sub, { at = null } = {}) {
  requireUnmanaged(ctx, sub, 'subscription');
  if (!['pending', 'active', 'suspended', 'expired'].includes(sub.status)) throw badRequest(`a ${sub.status} subscription has no end date to set`);
  const api = (await db`select * from apis where id = ${sub.api_id}`)[0];
  const { plan } = await findPlan(api, sub.plan_id).catch(() => ({ plan: null }));
  // a plan paid once for its term has nothing at the payment provider to follow: its end is the producer's
  if (sub.payment?.provider_subscription || (isPaid(plan) && !sub.request?.term))
    throw badRequest('a paid subscription ends with its subscription at the payment provider: cancel it there, or close it');
  const ending = at ? new Date(at) : null;
  if (ending && isNaN(ending.getTime())) throw badRequest('the end date is not a date');
  const datesPatch = ending
    ? { ending_at: ending.toISOString(), ending_from: 'producer', reminded: remindersFor(ending.toISOString(), sub.request?.term?.reminders) }
    : { ending_at: null, ending_from: null, reminded: null };
  const past = ending && ending.getTime() <= Date.now();
  if (past && ['active', 'suspended'].includes(sub.status))
    return setStatus(ctx, sub, 'expired', { datesPatch: { ...datesPatch, expired_at: now() }, action: 'subscription.expire', summary: `subscription ${sub.id} expired: it ended on ${ending.toISOString()}` });
  if (!past && sub.status === 'expired')
    return setStatus(ctx, sub, 'active', {
      datesPatch: { ...datesPatch, renewed_at: now() },
      action: 'subscription.renew',
      summary: `subscription ${sub.id} renewed ${ending ? `until ${ending.toISOString()}` : 'without an end date'}`,
    });
  await db`update subscriptions set dates = ${{ ...sub.dates, ...datesPatch }}, updated_at = now() where id = ${sub.id}`;
  await audit(ctx, { action: 'subscription.ending', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `subscription ${sub.id} ${ending ? `ends on ${ending.toISOString()}` : 'has no end date any more'}` });
  await notifyConsumer(sub, { kind: 'subscription.ending', values: { date: ending ? ending.toISOString() : null } });
  return (await db`select * from subscriptions where id = ${sub.id}`)[0];
}

// the subscriptions whose end date passed expire: run by the workers, every minute
export async function expirySweep() {
  const due = await db`select * from subscriptions where status in ('active', 'suspended')
    and dates->>'ending_at' is not null and (dates->>'ending_at')::timestamptz <= now()`;
  for (const sub of due) {
    const ws = (await db`select * from workspaces where id = ${sub.workspace_id}`)[0];
    await setStatus({ user: null, via: 'expiry', role: 'admin', workspace: ws, managedBy: sub.managed_by || null }, sub, 'expired', {
      datesPatch: { expired_at: now() },
      action: 'subscription.expire',
      summary: `subscription ${sub.id} expired: it ended on ${sub.dates.ending_at}`,
    });
  }
  return due.length;
}

// the consumer is told before the end: the days of the term of its plan, or a week and a day before
// an end set by hand. Several due at once, the closest one only
export async function reminderSweep() {
  const subs = await db`select * from subscriptions where status in ('active', 'suspended')
    and dates->>'ending_at' is not null and (dates->>'ending_at')::timestamptz > now()
    and (dates->>'ending_at')::timestamptz <= now() + interval '366 days'`;
  let sent = 0;
  for (const sub of subs) {
    const ending = sub.dates.ending_at;
    const reminders = sub.request?.term?.reminders || DEFAULT_REMINDERS;
    // an end date older than the reminders: they count from now on
    if (sub.dates.reminded?.for !== ending) {
      await db`update subscriptions set dates = dates || ${{ reminded: remindersFor(ending, reminders) }} where id = ${sub.id} and dates->>'ending_at' = ${ending}`;
      continue;
    }
    const done = sub.dates.reminded.days || [];
    const due = reminders.filter((d) => !done.includes(d) && new Date(ending).getTime() - d * DAY <= Date.now());
    if (!due.length) continue;
    // the end date may have moved since it was read: the reminder belongs to the one it was read with
    const marked = await db`update subscriptions set dates = dates || ${{ reminded: { for: ending, days: [...done, ...due] } }}
      where id = ${sub.id} and dates->>'ending_at' = ${ending} and status in ('active', 'suspended') returning id`;
    if (!marked.length) continue;
    const days = Math.max(1, Math.ceil((new Date(ending).getTime() - Date.now()) / DAY));
    const plan = sub.request?.plan_name || 'Subscription';
    const renewal = await renewalState(sub).catch(() => null);
    await notifyConsumer(sub, {
      kind: 'subscription.expiring',
      values: { plan, date: ending, days, renewable: !!renewal?.renewable, opens_at: renewal?.renewable && !renewal.can ? renewal.opens_at : null },
      data: { ending_at: ending, days },
    });
    sent++;
  }
  return sent;
}

// ---------------------------------------------------------------- renewals

const iso = (ms) => new Date(ms).toISOString();

// a renewal of a subscription, as its plan runs now: the term it would get, the window its plan opens
// for the consumer — some days before the end, until some days after it —, how many times it was
// renewed, and whether the consumer may renew it now (else why not)
export function renewalInfo(sub, plan, at = Date.now()) {
  const term = termOf(plan);
  const r = plan?.term?.renewal || {};
  const count = (sub.renewals || []).length;
  const ending = sub.dates?.ending_at ? new Date(sub.dates.ending_at).getTime() : null;
  const out = { renewable: !!(term && r.enabled), term, count, max: r.max ?? null, opens_at: null, closes_at: null, next_end: null, can: false, reason: null, pending: sub.pending_renewal || null };
  if (!plan) return { ...out, reason: 'its plan is no longer deployed' };
  if (!term) return { ...out, reason: 'its plan has no term' };
  if (ending && r.enabled) {
    out.opens_at = iso(ending - (r.opensDays || 0) * DAY);
    out.closes_at = iso(ending + (r.graceDays || 0) * DAY);
  }
  // early, the new term starts at its end — no day lost; once ended, at the renewal
  out.next_end = termEnd(sub.status === 'expired' || !ending || ending < at ? iso(at) : iso(ending), term);
  const no = (reason) => ({ ...out, reason });
  if (!r.enabled) return no('its plan is not renewable');
  if (!['active', 'expired'].includes(sub.status)) return no(`a ${sub.status.replace('_', ' ')} subscription is not renewed`);
  if (plan.status !== 'published') return no(`its plan is ${plan.status}`);
  if (!ending) return no('it has no end date');
  if (out.max != null && count >= out.max) return no(`renewed ${count} time${count > 1 ? 's' : ''} already, the most its plan allows`);
  if (sub.pending_renewal) return no('a renewal is waiting');
  if (sub.pending_transfer) return no('a move to another plan is waiting');
  if (at < ending - (r.opensDays || 0) * DAY) return no(`renewal opens on ${out.opens_at.slice(0, 10)}`);
  if (at > ending + (r.graceDays || 0) * DAY) return no('too late to renew it: subscribe again');
  return { ...out, can: true };
}

async function planOf(sub) {
  const api = (await db`select * from apis where id = ${sub.api_id}`)[0];
  if (!api) return null;
  return (await findPlan(api, sub.plan_id).catch(() => ({ plan: null }))).plan;
}

export async function renewalState(sub, { at = Date.now() } = {}) {
  return renewalInfo(sub, await planOf(sub), at);
}

// the consumer renews: at once on a plan with automatic approval; reviewed by a producer on a plan
// with manual approval; paid first on a paid plan, through a Checkout
export async function requestRenewal(ctx, sub) {
  requireUnmanaged(ctx, sub, 'subscription');
  const plan = await planOf(sub);
  const info = renewalInfo(sub, plan);
  if (!info.can) throw badRequest(`this subscription cannot be renewed: ${info.reason}`);
  const status = plan.validation === 'manual' ? 'requested' : isPaid(plan) ? 'awaiting_payment' : null;
  if (!status) return applyRenewal(ctx, sub, { via: 'consumer', term: info.term });
  const pending = { status, by: ctx.user?.email || null, at: now(), term: info.term, plan_name: plan.name, paid: isPaid(plan) };
  await db`update subscriptions set pending_renewal = ${pending}, updated_at = now() where id = ${sub.id}`;
  if (status === 'requested') {
    await audit(ctx, { action: 'subscription.renew.request', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `renewal of ${sub.id} asked by the consumer` });
    await notifyProducers(sub, { kind: 'subscription.renew.request', values: { plan: plan.name, date: info.next_end } });
  } else {
    await audit(ctx, { action: 'subscription.renew.payment', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `renewal of ${sub.id} waiting for its payment` });
  }
  return (await db`select * from subscriptions where id = ${sub.id}`)[0];
}

// a producer renews at once, outside the window of the plan and without a payment if need be — as a
// producer moves an end date
export async function renewSubscription(ctx, sub) {
  requireUnmanaged(ctx, sub, 'subscription');
  if (!['active', 'suspended', 'expired'].includes(sub.status)) throw badRequest(`a ${sub.status.replace('_', ' ')} subscription is not renewed`);
  const info = await renewalState(sub);
  if (!info.term) throw badRequest(`this subscription cannot be renewed: ${info.reason}`);
  return applyRenewal(ctx, sub, { via: 'producer', term: info.term });
}

// a producer answers a renewal the consumer asked for; accepted on a paid plan, it waits for its payment
export async function answerRenewal(ctx, sub, { accept, message = '' }) {
  const pending = sub.pending_renewal;
  if (pending?.status !== 'requested') throw badRequest('no renewal waits for a review');
  const review = { decision: accept ? 'accepted' : 'declined', by: ctx.user?.email || null, at: now(), message };
  if (!accept) {
    await db`update subscriptions set pending_renewal = null, updated_at = now() where id = ${sub.id}`;
    await audit(ctx, { action: 'subscription.renew.decline', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `renewal of ${sub.id} declined${message ? `: ${message}` : ''}` });
    await notifyConsumer(sub, { kind: 'subscription.renew.decline', values: { plan: pending.plan_name, message } });
    return (await db`select * from subscriptions where id = ${sub.id}`)[0];
  }
  if (pending.paid) {
    await db`update subscriptions set pending_renewal = ${{ ...pending, status: 'awaiting_payment', review }}, updated_at = now() where id = ${sub.id}`;
    await audit(ctx, { action: 'subscription.renew.payment', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `renewal of ${sub.id} accepted, waiting for its payment` });
    await notifyConsumer(sub, { kind: 'subscription.renew.payment', values: { plan: pending.plan_name, message } });
    return (await db`select * from subscriptions where id = ${sub.id}`)[0];
  }
  return applyRenewal(ctx, sub, { via: 'consumer', term: pending.term, review });
}

// the consumer drops the renewal it asked for, while it waits for a review or a payment
export async function dropRenewal(ctx, sub) {
  const pending = sub.pending_renewal;
  if (!pending) throw badRequest('no renewal is waiting');
  if (pending.payment_status === 'processing') throw conflict('its payment is being processed by the bank');
  await db`update subscriptions set pending_renewal = null, updated_at = now() where id = ${sub.id}`;
  await audit(ctx, { action: 'subscription.renew.drop', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `renewal of ${sub.id} dropped by the consumer` });
  return (await db`select * from subscriptions where id = ${sub.id}`)[0];
}

// the payment of a renewal is done
export async function completeRenewal(ctx, sub, payment) {
  const pending = sub.pending_renewal;
  if (pending?.status !== 'awaiting_payment') throw badRequest('no renewal waits for a payment');
  return applyRenewal(ctx, sub, { via: 'consumer', term: pending.term, review: pending.review || null, payment });
}

// another term, the same keys: from the current end when it is still to come, from now once it has
// passed — an expired subscription active again
async function applyRenewal(ctx, sub, { via, term, review = null, payment = null }) {
  const fresh = (await db`select * from subscriptions where id = ${sub.id}`)[0];
  const at = now();
  const ending = fresh.dates?.ending_at || null;
  const late = fresh.status === 'expired' || !ending || new Date(ending).getTime() < Date.now();
  const to = termEnd(late ? at : ending, term);
  const entry = { at, by: ctx.user?.email || null, via, from: ending, to, late, term: { length: term.length, unit: term.unit }, ...(review ? { review } : {}), ...(payment ? { payment } : {}) };
  const renewals = [...(fresh.renewals || []), entry];
  const request = { ...fresh.request, term };
  await db`update subscriptions set renewals = ${renewals}, pending_renewal = null, request = ${request}, updated_at = now() where id = ${fresh.id}`;
  const datesPatch = { ending_at: to, ending_from: 'term', reminded: remindersFor(to, term.reminders), renewed_at: at };
  const plan = fresh.request?.plan_name || 'Subscription';
  const note = { values: { plan, date: to, late } };
  const summary = `subscription ${fresh.id} renewed until ${to}${late ? '' : `, from its end on ${ending}`} (${via})`;
  if (fresh.status === 'expired') return setStatus(ctx, { ...fresh, renewals, request }, 'active', { datesPatch, action: 'subscription.renew', summary, note });
  await db`update subscriptions set dates = dates || ${datesPatch} where id = ${fresh.id}`;
  await audit(ctx, { action: 'subscription.renew', workspaceId: fresh.workspace_id, entityKind: 'subscription', entityId: fresh.id, summary });
  await notifyConsumer(fresh, { kind: 'subscription.renew', ...note });
  return (await db`select * from subscriptions where id = ${fresh.id}`)[0];
}

export async function closeSubscription(ctx, sub) {
  requireUnmanaged(ctx, sub, 'subscription');
  if (!OPEN_STATUSES.includes(sub.status)) throw badRequest(`a ${sub.status} subscription cannot be closed`);
  const closed = await setStatus(ctx, sub, 'closed', { datesPatch: { closed_at: now() }, action: 'subscription.close', summary: `subscription ${sub.id} closed` });
  // the provider stops charging: asynchronous, replayed until the provider answers
  if (sub.payment?.provider_subscription && sub.payment.status !== 'canceled') await enqueue('payment_cancel', { subscription_id: sub.id }, { dedupeKey: `payment:${sub.id}` });
  return closed;
}

const isPaid = (plan) => plan?.pricing?.kind === 'paid';

// what the payment provider says moves the subscription: paid, unpaid past its grace, cancelled.
// The payment state is merged; a status change goes through the same path as every other
export async function applyPayment(ctx, sub, { status = sub.status, payment = {}, datesPatch = {}, review, action, summary }) {
  const merged = { ...(sub.payment || {}), ...payment };
  if (status === sub.status) {
    await db`update subscriptions set payment = ${merged}, updated_at = now() where id = ${sub.id}`;
    await audit(ctx, { action, workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary });
    return (await db`select * from subscriptions where id = ${sub.id}`)[0];
  }
  return setStatus(ctx, sub, status, { payment: merged, datesPatch, review, action, summary });
}

// transfer to an equivalent plan (same auth mechanism). The key does not change, the
// subscription keeps its identity and its history. Works across versions.
// how the target plan compares to the current one. A transfer that degrades the conditions —
// lower limits, a higher price, other terms, fewer resources — is a change of contract.
export const DEGRADATION_LABELS = {
  rate: 'a lower rate limit',
  daily_quota: 'a lower daily quota',
  monthly_quota: 'a lower monthly quota',
  price: 'a higher price',
  terms: 'different terms of use',
  resources_limited: 'access limited to some resources',
  fewer_resources: 'fewer resources',
  term: 'a shorter term',
};

export function degradationCodes(from, to) {
  const out = [];
  const rate = (p) => (p.rateLimit?.enabled ? (p.rateLimit.calls || 0) / ((p.rateLimit.windowMs || 1000) / 1000) : Infinity);
  if (rate(to) < rate(from)) out.push('rate');
  const q = (v) => v || Infinity;
  if (q(to.quota?.daily) < q(from.quota?.daily)) out.push('daily_quota');
  if (q(to.quota?.monthly) < q(from.quota?.monthly)) out.push('monthly_quota');
  const price = (p) => (p.pricing?.kind === 'paid' ? Number(p.pricing.amount) || 0 : 0);
  if (price(to) > price(from)) out.push('price');
  const terms = (p) => (p.terms?.enabled ? p.terms.url || p.terms.pageSlug || 'terms' : '');
  if (terms(to) && terms(to) !== terms(from)) out.push('terms');
  const all = (p) => p.resourceFilter?.mode !== 'only';
  if (all(from) && !all(to)) out.push('resources_limited');
  else if (!all(from) && !all(to) && to.resourceFilter.resources.length < from.resourceFilter.resources.length) out.push('fewer_resources');
  // a term where there was none, or a shorter one: it starts again at the move
  if (termMs(termOf(to)) < termMs(termOf(from))) out.push('term');
  return out;
}

export function degradations(from, to) {
  return degradationCodes(from, to).map((c) => DEGRADATION_LABELS[c]);
}

async function resolveTransfer(sub, { plan_id, api_id }) {
  // an expired one too: a trial that ended moves to a paid tier, its key kept
  if (!['active', 'suspended', 'expired'].includes(sub.status)) throw badRequest(`a ${sub.status} subscription cannot be transferred`);
  const fromApi = (await db`select * from apis where id = ${sub.api_id}`)[0];
  const toApi = (await db`select * from apis where id = ${api_id || sub.api_id} and workspace_id = ${sub.workspace_id}`)[0];
  if (!toApi) throw notFound('target api not found');
  const { plans: fromPlans } = await subscribablePlans(fromApi);
  const fromPlan = fromPlans.find((p) => p.id === sub.plan_id) || { auth: { kind: sub.auth_kind }, name: sub.plan_id };
  const { plan: toPlan } = await findPlan(toApi, plan_id);
  if (toApi.id === sub.api_id && toPlan.id === sub.plan_id) throw badRequest('the subscription is already on this plan');
  if (!plansAreEquivalent(fromPlan, toPlan))
    throw badRequest(`plans are not equivalent: ${fromPlan.auth.kind} -> ${toPlan.auth.kind}. Changing the auth mechanism changes the credential: that is a new subscription, not a transfer`);
  if (toPlan.status !== 'published') throw badRequest(`target plan is ${toPlan.status}`);
  // the credential of the application names one subscription per api
  if (sub.shares_credential && toApi.id !== sub.api_id && (await sharesOn(sub.application_id, toApi.id, sub.id)))
    throw conflict(`the application already calls ${toApi.name} ${toApi.version} with its key, through another subscription: close that one first`);
  // to a paid plan, the move waits for its payment, through a Checkout, on the plan it leaves — unless
  // the provider already charges a recurring price, which follows: a term is paid once, every time
  const charged = !!sub.payment?.provider_subscription && sub.payment.status !== 'canceled';
  const needsPayment = isPaid(toPlan) && (!!termOf(toPlan) || !charged);
  if (needsPayment && (config.payments.provider === 'off' || !(await db`select payments from workspaces where id = ${sub.workspace_id}`)[0]?.payments?.account?.id))
    throw badRequest(`${toPlan.name} is a paid plan, and this portal does not sell its plans yet: its administrators link a Stripe account first`);
  return { fromApi, toApi, fromPlan, toPlan, needsPayment, reasons: degradations(fromPlan, toPlan), reason_codes: degradationCodes(fromPlan, toPlan) };
}

// what is agreed is applied — but a move to a paid plan waits for the consumer to pay it: the
// subscription stays on its plan meanwhile, its key working
async function proceed(ctx, sub, t, consent = null) {
  if (!t.needsPayment) return applyTransfer(ctx, sub, t);
  const pt = { ...pending(ctx, t, 'awaiting_payment'), consent: consent || sub.pending_transfer?.consent || null };
  await db`update subscriptions set pending_transfer = ${pt}, updated_at = now() where id = ${sub.id}`;
  await audit(ctx, { action: 'subscription.transfer.payment', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `move to ${t.toPlan.name} agreed, waiting for its payment` });
  await notifyConsumer(sub, { kind: 'subscription.transfer.payment', values: { to_plan: t.toPlan.name } });
  return (await db`select * from subscriptions where id = ${sub.id}`)[0];
}

// the payment of a move to a paid plan is done: the move is applied, the provider already charging
// the new price — or, for a term paid once, the payment recorded on the subscription
export async function completePaidTransfer(ctx, sub, { once = null } = {}) {
  const pt = sub.pending_transfer;
  if (pt?.status !== 'awaiting_payment') throw badRequest('no move waits for a payment');
  const t = await resolveTransfer(sub, { plan_id: pt.to.plan_id, api_id: pt.to.api_id });
  return applyTransfer(ctx, sub, t, { followPayment: false, once });
}

async function applyTransfer(ctx, sub, t, { followPayment = true, once = null } = {}) {
  const { fromApi, toApi, fromPlan, toPlan } = t;
  const history = [
    ...(sub.history || []),
    { at: now(), by: ctx.user?.email, from: { api_id: sub.api_id, plan_id: sub.plan_id, plan_name: fromPlan.name }, to: { api_id: toApi.id, plan_id: toPlan.id, plan_name: toPlan.name }, consent: sub.pending_transfer?.consent || null },
  ];
  // the term of the plan it moves to starts at the move; a move to a plan of no term lifts the end the
  // term gave — not one a producer set
  const term = termOf(toPlan);
  const ending = term ? termEnd(now(), term) : null;
  // an expired subscription that moves is active again: the end that expired it goes, whoever set it
  const expired = sub.status === 'expired';
  const dates = term
    ? { ...sub.dates, ending_at: ending, ending_from: 'term', reminded: remindersFor(ending, term.reminders) }
    : sub.dates?.ending_from === 'term' || expired
      ? { ...sub.dates, ending_at: null, ending_from: null, reminded: null }
      : sub.dates;
  if (expired) dates.resumed_at = now();
  // a term paid once replaces what the provider charged: that recurring price stops below
  const previous = sub.payment?.provider_subscription && sub.payment.status !== 'canceled' ? { provider_subscription: sub.payment.provider_subscription, account: sub.payment.account } : null;
  const payment = once ? { ...(sub.payment || {}), ...once, provider_subscription: null } : sub.payment;
  await db`update subscriptions set api_id = ${toApi.id}, plan_id = ${toPlan.id}, history = ${history}, pending_transfer = null, status = ${expired ? 'active' : sub.status},
      request = ${{ ...sub.request, plan_name: toPlan.name, term }}, dates = ${dates}, payment = ${payment}, projection = ${{ ...sub.projection, status: 'pending' }}, updated_at = now() where id = ${sub.id}`;
  await audit(ctx, {
    action: 'subscription.transfer',
    workspaceId: sub.workspace_id,
    entityKind: 'subscription',
    entityId: sub.id,
    summary: `subscription ${sub.id} transferred from ${fromApi.name} ${fromApi.version}/${fromPlan.name} to ${toApi.name} ${toApi.version}/${toPlan.name}`,
  });
  await enqueue('sync_subscription', { subscription_id: sub.id }, { dedupeKey: `sub:${sub.id}` });
  // the provider follows: the price of a paid plan changes, prorated; a free plan, or a term paid
  // once, ends the recurring payment
  if (previous) {
    if (isPaid(toPlan) && !term) {
      if (followPayment) await enqueue('payment_change_price', { subscription_id: sub.id, price_ref: toPlan.pricing.priceRef }, { dedupeKey: `payment:${sub.id}` });
    } else await enqueue('payment_cancel', { subscription_id: sub.id, ...previous }, { dedupeKey: `payment:${sub.id}` });
  }
  await notifyConsumer(sub, { kind: 'subscription.transfer', values: { to_plan: toPlan.name, reasons: t.reasons } });
  return (await db`select * from subscriptions where id = ${sub.id}`)[0];
}

function pending(ctx, t, status, extra = {}) {
  return {
    status, // awaiting_consent | requested
    to: { api_id: t.toApi.id, plan_id: t.toPlan.id, plan_name: t.toPlan.name, api_name: `${t.toApi.name} ${t.toApi.version}` },
    from: { plan_name: t.fromPlan.name },
    reasons: t.reasons,
    reason_codes: t.reason_codes,
    by: ctx.user?.email,
    at: now(),
    ...extra,
  };
}

// A producer transfers: applied at once when nothing degrades, otherwise it waits for the
// consumer's consent. A consumer asks: the producer decides, the request carries the consent.
export async function transferSubscription(ctx, sub, { plan_id, api_id }, { initiator = 'producer' } = {}) {
  requireUnmanaged(ctx, sub, 'subscription');
  const t = await resolveTransfer(sub, { plan_id, api_id });
  if (initiator === 'consumer') {
    const pt = pending(ctx, t, 'requested', { consent: { by: ctx.user?.email, at: now() } });
    await db`update subscriptions set pending_transfer = ${pt}, updated_at = now() where id = ${sub.id}`;
    await audit(ctx, { action: 'subscription.transfer.request', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `move to ${t.toPlan.name} requested by the consumer` });
    await notifyProducers(sub, { kind: 'subscription.transfer.request', values: { from_plan: t.fromPlan.name, to_plan: t.toPlan.name } });
    return (await db`select * from subscriptions where id = ${sub.id}`)[0];
  }
  if (t.reasons.length) {
    const pt = pending(ctx, t, 'awaiting_consent');
    await db`update subscriptions set pending_transfer = ${pt}, updated_at = now() where id = ${sub.id}`;
    await audit(ctx, { action: 'subscription.transfer.propose', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `move to ${t.toPlan.name} proposed, waiting for the consumer's consent (${t.reasons.join(', ')})` });
    await notifyConsumer(sub, { kind: 'subscription.transfer.consent', values: { to_plan: t.toPlan.name, reasons: t.reasons }, data: { reasons: t.reasons } });
    return (await db`select * from subscriptions where id = ${sub.id}`)[0];
  }
  return proceed(ctx, sub, t);
}

// the consumer answers a proposal, or the producer answers a request
export async function answerTransfer(ctx, sub, { accept }, { side }) {
  const pt = sub.pending_transfer;
  if (!pt) throw badRequest('no transfer is waiting');
  // a move waiting for its payment is paid through a Checkout; either side can drop it
  if (pt.status === 'awaiting_payment' && accept) throw badRequest('this move waits for its payment: pay it, or drop it');
  if (side === 'consumer' && !['awaiting_consent', 'awaiting_payment'].includes(pt.status)) throw badRequest('this transfer waits for the producer, not for you');
  if (side === 'producer' && !['requested', 'awaiting_payment'].includes(pt.status)) throw badRequest('this transfer waits for the consumer');
  if (!accept) {
    await db`update subscriptions set pending_transfer = null, updated_at = now() where id = ${sub.id}`;
    await audit(ctx, { action: 'subscription.transfer.decline', workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: `move to ${pt.to.plan_name} declined by the ${side}` });
    if (side === 'consumer') await notifyProducers(sub, { kind: 'subscription.transfer.decline', values: { to_plan: pt.to.plan_name, by: 'consumer' } });
    else await notifyConsumer(sub, { kind: 'subscription.transfer.decline', values: { to_plan: pt.to.plan_name } });
    return (await db`select * from subscriptions where id = ${sub.id}`)[0];
  }
  const t = await resolveTransfer(sub, { plan_id: pt.to.plan_id, api_id: pt.to.api_id });
  const consent = side === 'consumer' ? { by: ctx.user?.email, at: now(), reasons: t.reasons } : pt.consent;
  return proceed(ctx, { ...sub, pending_transfer: { ...pt, consent } }, t, consent);
}

// a new secret for a key of the subscription, or for the credential of its application it shares:
// every api the application calls with it takes the new one
export async function rotateCredential(ctx, sub, credentialId) {
  const cred = (await credentialsOf(sub.id)).find((c) => c.id === credentialId);
  if (!cred) throw notFound('credential not found');
  const key = await oto.getApikey(cred.client_id);
  if (!key) throw badRequest('the key does not exist on the gateway yet');
  const secret = [...crypto.getRandomValues(new Uint8Array(40))].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
  await oto.updateApikey({ ...key, clientSecret: secret });
  await db`update credentials set client_secret = ${seal(secret)}, rotated_at = now() where id = ${cred.id}`;
  await audit(ctx, {
    action: 'credential.rotate',
    workspaceId: sub.workspace_id,
    entityKind: cred.shared ? 'application' : 'subscription',
    entityId: cred.shared ? sub.application_id : sub.id,
    summary: cred.shared ? `secret of ${cred.client_id}, the key of the application, rotated: every api it calls takes the new one` : `secret of ${cred.client_id} rotated`,
  });
  return openCredential((await db`select * from credentials where id = ${cred.id}`)[0]);
}

// ---------------------------------------------------------------- projection (idempotent)

// a subscription that shares a credential is served while the credential is one and its alias
// names it: deleting the credential deletes its aliases
async function sharingServes(existing) {
  const refs = existing.token_refs || [];
  const shared = refs.find((r) => r.shared && r.apikey);
  const alias = refs.find((r) => !r.shared && r.apikey);
  if (!shared || !alias) return false;
  const [credential, key] = [await oto.getApikey(shared.apikey), await oto.getApikey(alias.apikey)];
  return !!credential?.sharedCredential && key?.apiRef?.credential === shared.apikey;
}

// the credential of a deleted application: no subscription takes it with it, not even the last one
registerTaskHandler('delete_shared_credential', async ({ client_id, application_id }) => {
  const key = await oto.getApikey(client_id);
  if (!key) return { deleted: false };
  if (key.sharedCredential?.owner !== application_id) throw new PermanentError(`${client_id} is not the credential of ${application_id} on the gateway: left alone`);
  await oto.deleteApikey(client_id);
  return { deleted: true };
});

// Otoroshi revokes the keys of a subscription with it: deleted on apikey and oauth2-local plans,
// disabled on the others (the plan would mint them again at the next call)
// the AI budget of its own a subscription has, written to the gateway; removed when it has none — or no longer
// a subscription with keys
async function syncOwnBudget(sub, draft, plan, location) {
  const own = draft?.type === 'ai' && PROJECTED_STATUSES.includes(sub.status) ? normalizeOverrides(sub.overrides).aiBudget : null;
  if (!own) return oto.deleteEntity(DERIVED_PATHS.AiBudget, ownBudgetId(sub.id)).catch(() => null);
  const api = (await db`select id, name, version from apis where id = ${sub.api_id}`)[0];
  const metadata = { [META.createdBy]: OWNER_MARKER, [META.subscription]: sub.id, [META.workspace]: sub.workspace_id, apim_derived: 'true' };
  const base = derivedBudget(api, { ...(plan || {}), id: plan?.id || sub.plan_id, name: plan?.name || sub.plan_id, aiBudget: { ...own, mode: 'described' } }, metadata, location);
  return oto.upsertEntity(DERIVED_PATHS.AiBudget, ownBudget(sub, api, base, metadata));
}

async function removeFromGateway(sub, existing) {
  await oto.deleteEntity(DERIVED_PATHS.AiBudget, ownBudgetId(sub.id)).catch(() => null);
  if (existing) await oto.deleteSubscription(sub.id);
  await db`update credentials set status = 'revoked', revoked_at = now() where subscription_id = ${sub.id} and status = 'active'`;
}

// a subscription adopted from the gateway keeps what it had there: its name, its description, its tags,
// its other metadata, its payment, the dates the product does not know
function adoptedSubscription(entity, existing, sub) {
  const known = { processed_at: sub.dates?.processed_at, started_at: sub.dates?.started_at, paused_at: sub.dates?.suspended_at, ending_at: sub.dates?.ending_at, closed_at: sub.dates?.closed_at };
  const dates = { ...entity.dates };
  for (const [k, v] of Object.entries(known)) if (!v && existing.dates?.[k]) dates[k] = existing.dates[k];
  const { updated_at, ...metadata } = existing.metadata || {};
  return { ...entity, name: existing.name, description: existing.description, tags: existing.tags || [], payment_ref: existing.payment_ref || {}, metadata: { ...metadata, ...entity.metadata }, dates };
}

registerTaskHandler('sync_subscription', async ({ subscription_id }) => {
  const sub = (await db`select * from subscriptions where id = ${subscription_id}`)[0];
  // gone from the product — its application deleted, its person deleted — before its closing was
  // projected: gone from the gateway too, or its key would keep calling. Its id is the product's own
  if (!sub) {
    const existing = await oto.getSubscription(subscription_id);
    await oto.deleteEntity(DERIVED_PATHS.AiBudget, ownBudgetId(subscription_id)).catch(() => null);
    if (existing) await oto.deleteSubscription(subscription_id);
    return { removed: !!existing, deleted: true };
  }
  // the client certificates of its application follow the subscriptions to mtls plans
  if (sub.auth_kind === 'mtls')
    await enqueue('sync_application_certificates', { application_id: sub.application_id, workspace_id: sub.workspace_id }, { dedupeKey: `appcerts:${sub.application_id}` });
  const app = (await db`select * from applications where id = ${sub.application_id}`)[0];
  const wanted = PROJECTED_STATUSES.includes(sub.status);
  const setProjection = (p) => db`update subscriptions set projection = ${p}, updated_at = now() where id = ${sub.id}`;
  try {
    const existing = await oto.getSubscription(sub.id);
    if (!wanted) {
      await removeFromGateway(sub, existing);
      await setProjection({ status: existing ? 'removed' : 'none', synced_at: now() });
      return { removed: !!existing };
    }
    const dep = await currentDeployment(sub.api_id);
    if (!dep) {
      await setProjection({ ...sub.projection, status: 'waiting', error: 'the api is not deployed yet: the subscription will be projected at deployment' });
      throw new Error('api not deployed');
    }
    // what it puts on its keys: the metadata of its fields given a name there; its own rate limit and quotas;
    // its own AI budget, written before the keys name it
    const draft = await runningDraft(sub.api_id);
    const plan = (draft?.plans || []).find((p) => p.id === sub.plan_id);
    const location = await workspaceLocation(sub.workspace_id);
    const limits = ownLimits(plan, sub.overrides);
    await syncOwnBudget(sub, draft, plan, location);
    const entity = buildOtoroshiSubscription(sub, { application: app, keyMetadata: await keyMetadataFor(sub), location, limits });
    // a subscription that shares the credential of its application asks for it at its creation: the
    // gateway makes it with the first one, then names it, and mints the alias of the subscription
    const fresh = sub.shares_credential ? [{ shared: true }] : [];
    let written;
    if (!existing) {
      written = await oto.createSubscription({ ...entity, token_refs: fresh });
    } else if ((existing.client_id || null) !== (entity.client_id || null)) {
      // the client id of a subscription never changes on the gateway: it is made again, the key of
      // the previous client id left disabled
      await oto.deleteSubscription(sub.id);
      written = await oto.createSubscription({ ...entity, token_refs: fresh, dates: { ...entity.dates, created_at: existing.dates?.created_at || entity.dates.created_at } });
    } else if (sub.shares_credential && (existing.api_ref !== entity.api_ref || !(await sharingServes(existing)))) {
      // nor does the api of a subscription that shares a credential, moved to another version; an
      // alias gone with its credential is made again the same way: the consumer keeps calling with
      // the credential of its application
      await oto.deleteSubscription(sub.id);
      written = await oto.createSubscription({ ...entity, token_refs: fresh, dates: { ...entity.dates, created_at: existing.dates?.created_at || entity.dates.created_at } });
    } else {
      entity.token_refs = existing.token_refs || [];
      entity.dates.created_at = existing.dates?.created_at || entity.dates.created_at;
      written = await oto.updateSubscription(sub.request?.adopted ? adoptedSubscription(entity, existing, sub) : entity);
    }
    const tokenRefs = written?.token_refs || entity.token_refs || [];
    if (CREDENTIAL_KINDS.includes(sub.auth_kind)) {
      // a subscription made again on the gateway (missing there) has new keys: the previous ones are gone
      const live = tokenRefs.filter((r) => !r.shared).map((r) => r.apikey).filter(Boolean);
      await db`update credentials set status = 'revoked', revoked_at = now()
        where subscription_id = ${sub.id} and status = 'active' and not (client_id = any(${'{' + live.map((x) => `"${x}"`).join(',') + '}'}::text[]))`;
      for (const ref of tokenRefs) {
        if (!ref.apikey) continue;
        const key = await oto.getApikey(ref.apikey);
        if (!key) continue;
        // the credential of the application, the same for each of its subscriptions that share it
        if (ref.shared) {
          // the product never disables it: its aliases follow their subscriptions
          if (key.enabled === false) await oto.updateApikey({ ...key, enabled: true });
          await recordSharedCredential(sub.application_id, { ...key, enabled: true });
          continue;
        }
        // the alias the gateway identifies the calls of the credential as, on this api: no secret of its own
        const alias = !!key.apiRef?.credential;
        const found = (await db`select id from credentials where subscription_id = ${sub.id} and client_id = ${key.clientId}`)[0];
        const otoInfo = { enabled: key.enabled, apiRef: key.apiRef, authorizations: key.authorizations };
        const secret = alias ? null : seal(key.clientSecret);
        if (found) {
          await db`update credentials set client_secret = ${secret}, status = 'active', otoroshi = ${otoInfo}, revoked_at = null where id = ${found.id}`;
        } else {
          await db`insert into credentials (id, subscription_id, application_id, kind, client_id, client_secret, otoroshi)
            values (${newId('cred')}, ${sub.id}, ${sub.application_id}, ${alias ? 'alias' : sub.auth_kind === 'oauth2-local' ? 'client_credentials' : 'apikey'},
              ${key.clientId}, ${secret}, ${otoInfo})`;
        }
      }
    }
    // a gateway that does not keep the rate limit of a subscription applies its plan's to its keys
    const ignored = limits && written && !written.rate_limiting && !written.rateLimiting;
    await setProjection({ status: 'synced', otoroshi_subscription_id: sub.id, token_refs: tokenRefs, synced_at: now(), error: null, ...(ignored ? { warning: 'own_limits_ignored' } : {}) });
    return { synced: true, token_refs: tokenRefs };
  } catch (e) {
    if (e.message !== 'api not deployed') await setProjection({ ...sub.projection, status: 'error', error: e.message, synced_at: now() });
    if (e.status >= 400 && e.status < 500) throw new PermanentError(e.message);
    throw e;
  }
});

// its metadata changed: checked against the fields of its plan; what lands on its keys changed, and
// it has keys, it is synchronised again — Otoroshi rebuilds them, their secrets unchanged. A dry run
// says whether it would be
export async function setSubscriptionMetadata(ctx, sub, values, { dryRun = false } = {}) {
  const fields = await subscriptionFields(sub.workspace_id, sub.api_id, sub.plan_id);
  const checked = validateValues(fields, { ...sub.metadata, ...values });
  if (checked.errors.length) throw badRequest(`invalid metadata: ${checked.errors.map((e) => e.message).join(', ')}`, { errors: checked.errors });
  const metadata = checked.values;
  const before = keyMetadata(fields, sub.metadata || {});
  const after = keyMetadata(fields, metadata);
  const resync = PROJECTED_STATUSES.includes(sub.status) && JSON.stringify(before) !== JSON.stringify(after);
  if (dryRun) return { dry_run: true, key_metadata: { before, after }, resync };
  await db`update subscriptions set metadata = ${metadata}, updated_at = now() where id = ${sub.id}`;
  await audit(ctx, {
    action: 'subscription.metadata',
    workspaceId: sub.workspace_id,
    entityKind: 'subscription',
    entityId: sub.id,
    summary: `metadata of ${sub.id} updated${resync ? ', its keys synchronised again' : ''}`,
    data: resync ? { key_metadata: { before, after } } : undefined,
  });
  if (resync) await enqueue('sync_subscription', { subscription_id: sub.id }, { dedupeKey: `sub:${sub.id}` });
  return { ...(await db`select * from subscriptions where id = ${sub.id}`)[0], resync };
}

// the metadata it is given by hand, outside its fields, on its keys — replaced as a whole: what lands on its
// keys changed, and it has keys, it is synchronised again, its keys rebuilt by the gateway, their secrets
// unchanged. A dry run says what its keys would carry
export async function setOwnMetadata(ctx, sub, input = {}, { dryRun = false } = {}) {
  const fields = await subscriptionFields(sub.workspace_id, sub.api_id, sub.plan_id);
  const { values, errors } = normalizeOwnMetadata(input, new Set(fields.filter((f) => f.key_name).map((f) => f.key_name)));
  if (errors.length) throw badRequest(`invalid metadata: ${errors.join(', ')}`, { errors: errors.map((message) => ({ message })) });
  const before = await keyMetadataFor(sub);
  const after = await keyMetadataFor({ ...sub, own_metadata: values });
  const resync = PROJECTED_STATUSES.includes(sub.status) && JSON.stringify(stable(before)) !== JSON.stringify(stable(after));
  if (dryRun) return { dry_run: true, key_metadata: { before, after }, resync };
  await db`update subscriptions set own_metadata = ${values}, updated_at = now() where id = ${sub.id}`;
  const names = Object.keys(values);
  await audit(ctx, {
    action: 'subscription.own_metadata',
    workspaceId: sub.workspace_id,
    entityKind: 'subscription',
    entityId: sub.id,
    summary: `metadata of ${sub.id} on its keys: ${names.length ? names.join(', ') : 'none'}${resync ? ', its keys synchronised again' : ''}`,
    data: { before: sub.own_metadata || {}, after: values },
  });
  if (resync) await enqueue('sync_subscription', { subscription_id: sub.id }, { dedupeKey: `sub:${sub.id}` });
  return { ...(await db`select * from subscriptions where id = ${sub.id}`)[0], resync };
}

// what it has of its own instead of its plan (subscription-overrides.js), replaced as a whole: what lands on its
// keys changed, and it has keys, it is synchronised again — Otoroshi rebuilds them, their secrets unchanged. A dry
// run says what its keys would carry
export async function setSubscriptionOverrides(ctx, sub, input = {}, { dryRun = false } = {}) {
  const draft = await runningDraft(sub.api_id);
  const overrides = normalizeOverrides(input);
  const problems = overridesProblems(overrides, draft, (draft?.plans || []).find((p) => p.id === sub.plan_id));
  if (problems.length) throw badRequest(`invalid overrides: ${problems.join(', ')}`, { errors: problems.map((message) => ({ message })) });
  const before = await keyMetadataFor(sub);
  const after = await keyMetadataFor({ ...sub, overrides });
  // what lands on its keys, its rate limit and quotas, its AI budget
  const resync = PROJECTED_STATUSES.includes(sub.status) && (JSON.stringify(before) !== JSON.stringify(after) || JSON.stringify(normalizeOverrides(sub.overrides)) !== JSON.stringify(overrides));
  if (dryRun) return { dry_run: true, key_metadata: { before, after }, resync };
  await db`update subscriptions set overrides = ${overrides}, updated_at = now() where id = ${sub.id}`;
  const parts = [...Object.keys(overrides.access || {}), ...Object.keys(overrides).filter((k) => k !== 'access')];
  await audit(ctx, {
    action: 'subscription.overrides',
    workspaceId: sub.workspace_id,
    entityKind: 'subscription',
    entityId: sub.id,
    summary: `${sub.id}: ${parts.length ? `its own ${parts.join(', ')}` : 'all of its plan'}${resync ? ', its keys synchronised again' : ''}`,
    data: { overrides, ...(resync ? { key_metadata: { before, after } } : {}) },
  });
  if (resync) await enqueue('sync_subscription', { subscription_id: sub.id }, { dedupeKey: `sub:${sub.id}` });
  return { ...(await db`select * from subscriptions where id = ${sub.id}`)[0], resync };
}

// what a subscription spent of its AI budget in the current period, back to zero; a top-up given; its
// top-ups taken back — on the gateway, on the counter of this subscription only, audited
const budgetActions = {
  reset: ['resetSubscriptionBudget', 'subscription.budget.reset', (sub, r) => `AI budget ${r.budget}: what subscription ${sub.id} spent in the current period reset`],
  top_up: ['topUpSubscriptionBudget', 'subscription.budget.top_up', (sub, r) => `AI budget ${r.budget}: a top-up given to subscription ${sub.id} for the current period`],
  cancel_top_ups: ['cancelSubscriptionTopUps', 'subscription.budget.top_ups_cancelled', (sub, r) => `AI budget ${r.budget}: the top-ups of subscription ${sub.id} in the current period taken back`],
};
export async function budgetAction(ctx, sub, what) {
  const [fn, action, summary] = budgetActions[what] || [];
  if (!fn) throw badRequest(`unknown budget action ${what}`);
  const result = await (await import('../otoroshi/ai-budgets.js'))[fn](sub);
  await audit(ctx, { action, workspaceId: sub.workspace_id, entityKind: 'subscription', entityId: sub.id, summary: summary(sub, result) });
  return result;
}

export async function resync(ctx, sub) {
  return enqueue('sync_subscription', { subscription_id: sub.id }, { dedupeKey: `sub:${sub.id}` });
}
