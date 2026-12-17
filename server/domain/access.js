// Asking for access. An API or a plan listed on request (`semi_public`, as Otoroshi names it) is seen by anyone
// who sees the catalogue; subscribing to it needs the access, which a team of the portal asks for, with a
// message, and the team of the API grants — or not. The teams that obtained it are kept on the API itself, live
// like its team and its tags: a list for the API, one per plan by its id. The access counts for the
// applications of the team that obtained it; the tags of the API and of the plan give it as before.
//
// A plan out of self-service is asked for too: the request names an application of the team, and the team of
// the API grants it a subscription — or not.
//
// Nothing of this reaches the gateway.

import { db, newId } from '../db/index.js';
import { badRequest, conflict, forbidden, notFound } from '../http/router.js';
import { likePattern } from '../http/paging.js';
import { audit } from './audit.js';
import { notify, notifyApiTeam } from './notifications.js';
import * as identity from './identity.js';

export const KINDS = ['access', 'subscription'];

const teamsOf = (api) => ({ api: [...(api.authorized_teams?.api || [])], plans: { ...(api.authorized_teams?.plans || {}) } });

// whether the application of a team may subscribe to an API, and to one of its plans, as their visibility (of the
// deployed snapshot) says: listed on request, the team obtained the access — or the tags of the reader give it
export function hasAccess({ api, snapshotApi, plan, teamId, userTags = [] }) {
  const t = teamsOf(api);
  const tagged = (acl) => (acl || []).some((x) => userTags.includes(x));
  const apiOk = snapshotApi?.visibility !== 'semi_public' || t.api.includes(teamId) || tagged(snapshotApi.acl);
  const planOk = plan?.visibility !== 'semi_public' || (t.plans[plan.id] || []).includes(teamId) || tagged(plan.acl);
  return { api: apiOk, plan: planOk, ok: apiOk && planOk };
}

// ---------------------------------------------------------------- the requests

const view = (r) => ({
  id: r.id,
  workspace_id: r.workspace_id,
  api_id: r.api_id,
  api_name: r.api_name,
  api_version: r.api_version,
  plan_id: r.plan_id,
  plan_name: r.plan_name || null,
  kind: r.kind,
  team_id: r.team_id,
  team_name: r.team_name,
  application_id: r.application_id,
  application_name: r.application_name || null,
  user_id: r.user_id,
  email: r.email || null,
  name: r.name || null,
  message: r.message,
  status: r.status,
  answer: r.answer,
  decided_by: r.decided_by,
  decided_at: r.decided_at,
  subscription_id: r.subscription_id,
  created_at: r.created_at,
});

const SELECT = (where, { limit = 1000, offset = 0 } = {}) => db`select r.*, a.name as api_name, a.version as api_version, t.name as team_name, app.name as application_name, u.email, u.name,
    (select p->>'name' from jsonb_array_elements(a.draft->'plans') p where p->>'id' = r.plan_id limit 1) as plan_name
  from access_requests r join apis a on a.id = r.api_id join teams t on t.id = r.team_id
  left join applications app on app.id = r.application_id left join users u on u.id = r.user_id where ${where}
  order by r.created_at desc limit ${limit} offset ${offset}`;

export async function getRequest(workspaceId, id) {
  const [r] = await SELECT(db`r.workspace_id = ${workspaceId} and r.id = ${id}`);
  if (!r) throw notFound('request not found');
  return view(r);
}

// the requests of a workspace, the most recent first: by status, of an API, searched (the team, the person, the
// API, the message) and paged on the server
export async function listRequests(workspaceId, { status = null, apiId = null, q = '', limit = 50, offset = 0 } = {}) {
  const pattern = q ? likePattern(q) : null;
  const where = () => db`r.workspace_id = ${workspaceId} and (${status}::text is null or r.status = ${status}) and (${apiId}::text is null or r.api_id = ${apiId})
    and (${pattern}::text is null or t.name ilike ${pattern} or u.email ilike ${pattern} or a.name ilike ${pattern} or r.message ilike ${pattern})`;
  const [items, [{ total }]] = await Promise.all([
    SELECT(where(), { limit, offset }),
    db`select count(*)::int as total from access_requests r join apis a on a.id = r.api_id join teams t on t.id = r.team_id left join users u on u.id = r.user_id where ${where()}`,
  ]);
  return { items: items.map(view), total, limit, offset };
}

// the requests of the teams of a person, for an API: what the portal tells them of where they stand
export async function requestsOfPerson(workspaceId, user, apiId) {
  return (await SELECT(db`r.workspace_id = ${workspaceId} and r.api_id = ${apiId} and r.team_id in (select team_id from team_members where user_id = ${user.id})`)).map(view);
}

// A team asks: the access to an API (plan null) or to a plan listed on request, or a plan out of self-service for
// one of its applications. Asked by a member of the team, on the portal; one request waiting at a time
export async function requestAccess(ctx, ws, { api, snapshotApi, plan = null, teamId, applicationId = null, message = '', kind = 'access' }) {
  identity.requireUser(ctx);
  if (!KINDS.includes(kind)) throw badRequest('kind: access or subscription');
  const team = await identity.findTeam(ws.id, teamId || '');
  if (!team || team.side !== 'portal' || !(await identity.isTeamMember(team.id, ctx.user.id))) throw forbidden('ask on behalf of one of your teams of the portal');
  const text = String(message || '').trim().slice(0, 2000);
  let application = null;
  if (kind === 'access') {
    const listed = plan ? plan.visibility === 'semi_public' : snapshotApi?.visibility === 'semi_public';
    if (!listed) throw badRequest(plan ? `plan ${plan.name} is not listed on request` : `${api.name} is not listed on request`);
    const t = teamsOf(api);
    if (plan ? (t.plans[plan.id] || []).includes(team.id) : t.api.includes(team.id)) throw conflict(`${team.name} has the access already`);
  } else {
    if (!plan) throw badRequest('a plan to ask for');
    if (plan.subscribable) throw badRequest(`plan ${plan.name} is open to subscriptions: subscribe to it`);
    application = (await db`select * from applications where id = ${applicationId || ''} and workspace_id = ${ws.id}`)[0];
    if (!application || application.team_id !== team.id) throw badRequest('an application of the team');
    const open = await db`select 1 from subscriptions where application_id = ${application.id} and api_id = ${api.id} and plan_id = ${plan.id} and status in ('pending', 'pending_payment', 'active', 'suspended', 'expired')`;
    if (open.length) throw conflict(`${application.name} has a subscription to ${plan.name} already`);
  }
  const id = newId('areq');
  const [made] = await db`insert into access_requests (id, workspace_id, api_id, plan_id, kind, team_id, application_id, user_id, message)
    values (${id}, ${ws.id}, ${api.id}, ${plan?.id || null}, ${kind}, ${team.id}, ${application?.id || null}, ${ctx.user.id}, ${text})
    on conflict (api_id, coalesce(plan_id, ''), team_id, kind) where status = 'pending' do nothing returning id`;
  if (!made) throw conflict('a request of this team waits already');
  const what = kind === 'subscription' ? `plan ${plan.name} for ${application.name}` : plan ? `the access to plan ${plan.name}` : 'the access';
  await audit(ctx, { action: 'access.request', workspaceId: ws.id, entityKind: 'api', entityId: api.id, summary: `${team.name} asks for ${what} of ${api.name} ${api.version}`, data: { request_id: id, kind, team_id: team.id, plan_id: plan?.id || null, application_id: application?.id || null } });
  await notifyApiTeam(api.team_id, {
    workspaceId: ws.id,
    face: 'console',
    kind: 'access.request',
    values: { person: ctx.user.name || ctx.user.email, team: team.name, api: `${api.name} ${api.version}`, plan: plan?.name || null, application: application?.name || null, kind, message: text },
    link: `/subscriptions?view=access&request=${id}`,
    data: { request_id: id },
  });
  return getRequest(ws.id, id);
}

// the person who asked is told of the answer
async function told(r, kind, answer) {
  if (!r.user_id) return;
  await notify({
    workspaceId: r.workspace_id,
    userId: r.user_id,
    face: 'portal',
    kind,
    values: { api: `${r.api_name} ${r.api_version}`, plan: r.plan_name, team: r.team_name, application: r.application_name, kind: r.kind, answer },
    link: r.kind === 'subscription' && r.application_id ? `/apps/${r.application_id}` : `/apis/${r.api_id}`,
    data: { request_id: r.id },
  });
}

// Accepted by the team of the API: the team obtains the access — kept on the API —, or its application a
// subscription to the plan, granted (`grant`: whether it is reviewed, who pays)
export async function acceptRequest(ctx, r, { message = '', grant = {} } = {}, { requestSubscription } = {}) {
  if (r.status !== 'pending') throw badRequest(`a request ${r.status} cannot be accepted`);
  const answer = String(message || '').trim().slice(0, 2000);
  let subscriptionId = null;
  if (r.kind === 'access') {
    const [api] = await db`select * from apis where id = ${r.api_id}`;
    if (api.managed_by && ctx.managedBy !== api.managed_by) throw conflict(`this api is managed by ${api.managed_by}: its access is given at its source`);
    const t = teamsOf(api);
    if (r.plan_id) t.plans[r.plan_id] = [...new Set([...(t.plans[r.plan_id] || []), r.team_id])];
    else t.api = [...new Set([...t.api, r.team_id])];
    await db`update apis set authorized_teams = ${t}, updated_at = now() where id = ${api.id}`;
  } else {
    const sub = await requestSubscription(ctx, r.workspace_id, {
      api_id: r.api_id,
      plan_id: r.plan_id,
      application_id: r.application_id,
      grant: { skip_validation: grant.skip_validation !== false, payment: grant.payment === 'consumer' ? 'consumer' : 'offered', note: answer || r.message },
    });
    subscriptionId = sub.id;
  }
  await db`update access_requests set status = 'accepted', answer = ${answer}, decided_by = ${ctx.user?.email || null}, decided_at = now(), subscription_id = ${subscriptionId} where id = ${r.id}`;
  await audit(ctx, {
    action: 'access.accept',
    workspaceId: r.workspace_id,
    entityKind: 'api',
    entityId: r.api_id,
    summary: r.kind === 'subscription' ? `${r.team_name} granted plan ${r.plan_name} for ${r.application_name}` : `${r.team_name} has the access to ${r.plan_id ? `plan ${r.plan_name} of ` : ''}${r.api_name} ${r.api_version}`,
    data: { request_id: r.id, team_id: r.team_id, plan_id: r.plan_id, subscription_id: subscriptionId },
  });
  const done = await getRequest(r.workspace_id, r.id);
  await told(done, 'access.accept', answer);
  return done;
}

export async function rejectRequest(ctx, r, { message = '' } = {}) {
  if (r.status !== 'pending') throw badRequest(`a request ${r.status} cannot be rejected`);
  const answer = String(message || '').trim().slice(0, 2000);
  await db`update access_requests set status = 'rejected', answer = ${answer}, decided_by = ${ctx.user?.email || null}, decided_at = now() where id = ${r.id}`;
  await audit(ctx, { action: 'access.reject', workspaceId: r.workspace_id, entityKind: 'api', entityId: r.api_id, summary: `the request of ${r.team_name} for ${r.plan_id ? `plan ${r.plan_name} of ` : ''}${r.api_name} ${r.api_version} rejected`, data: { request_id: r.id, team_id: r.team_id } });
  const done = await getRequest(r.workspace_id, r.id);
  await told(done, 'access.reject', answer);
  return done;
}

// ---------------------------------------------------------------- the teams with the access

// the teams that have the access to an API and to its plans, by name
export async function accessOf(api) {
  const t = teamsOf(api);
  const ids = [...new Set([...t.api, ...Object.values(t.plans).flat()])];
  const names = ids.length ? new Map((await db`select id, name from teams where id in ${db(ids)}`).map((x) => [x.id, x.name])) : new Map();
  const named = (list) => list.map((id) => ({ id, name: names.get(id) || null })).filter((x) => x.name);
  return { api: named(t.api), plans: Object.fromEntries(Object.entries(t.plans).map(([p, list]) => [p, named(list)]).filter(([, l]) => l.length)) };
}

// the access given to a team by the team of the API, without a request: a partner known already
export async function grantAccess(ctx, api, { teamId, planId = null }) {
  if (api.managed_by && ctx.managedBy !== api.managed_by) throw conflict(`this api is managed by ${api.managed_by}: its access is given at its source`);
  const team = await identity.findTeam(api.workspace_id, teamId || '');
  if (!team || team.side !== 'portal') throw badRequest('a team of the portal');
  const t = teamsOf(api);
  if (planId) t.plans[planId] = [...new Set([...(t.plans[planId] || []), team.id])];
  else t.api = [...new Set([...t.api, team.id])];
  await db`update apis set authorized_teams = ${t}, updated_at = now() where id = ${api.id}`;
  await audit(ctx, { action: 'access.grant', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `${team.name} given the access to ${planId ? `plan ${planId} of ` : ''}${api.name} ${api.version}`, data: { team_id: team.id, plan_id: planId } });
  return accessOf({ ...api, authorized_teams: t });
}

// the access of a team taken back: its applications no longer subscribe; their subscriptions stay — a producer
// closes them if they should
export async function revokeAccess(ctx, api, { teamId, planId = null }) {
  if (api.managed_by && ctx.managedBy !== api.managed_by) throw conflict(`this api is managed by ${api.managed_by}: its access is given at its source`);
  const t = teamsOf(api);
  const before = planId ? t.plans[planId] || [] : t.api;
  if (!before.includes(teamId)) throw notFound('this team has no access here');
  if (planId) {
    t.plans[planId] = before.filter((x) => x !== teamId);
    if (!t.plans[planId].length) delete t.plans[planId];
  } else t.api = before.filter((x) => x !== teamId);
  await db`update apis set authorized_teams = ${t}, updated_at = now() where id = ${api.id}`;
  const team = await identity.findTeam(api.workspace_id, teamId);
  await audit(ctx, { action: 'access.revoke', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `${team?.name || teamId} no longer has the access to ${planId ? `plan ${planId} of ` : ''}${api.name} ${api.version}`, data: { team_id: teamId, plan_id: planId } });
  return accessOf({ ...api, authorized_teams: t });
}
