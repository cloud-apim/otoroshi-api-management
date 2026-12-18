// An API handed over to another team of the console: its producers ask, the owners of the team that takes it —
// or an administrator of the workspace — accept or decline; the API stays where it is meanwhile. Every version
// of the API goes (they keep one team), with what its team answers for (apis.js, apiMoved). One waits at most
// per API; cancelled by its producers; void when the API changes team meanwhile. The team that takes it gives
// it later to one of its own teams, as it likes.

import { db, newId } from '../db/index.js';
import { badRequest, conflict, forbidden, notFound } from '../http/router.js';
import { audit } from './audit.js';
import { notify, notifyApiTeam } from './notifications.js';
import { requireConsoleTeam } from './identity.js';
import { apiMoved, canManageApi, isWorkspaceAdmin } from './apis.js';

const who = (ctx) => ctx.user?.name || ctx.user?.email || 'an administrator';

async function pendingOf(api) {
  const [t] = await db`select x.*, f.name as from_name, d.name as to_name, u.name as requester_name, u.email as requester_email
    from api_transfers x left join teams f on f.id = x.from_team_id join teams d on d.id = x.to_team_id left join users u on u.id = x.requested_by
    where x.workspace_id = ${api.workspace_id} and x.slug = ${api.slug} and x.status = 'pending'`;
  return t || null;
}

// the owners of the team that takes it, or an administrator of the workspace
async function canDecide(ctx, t) {
  if (isWorkspaceAdmin(ctx)) return true;
  return (await db`select 1 from team_members where team_id = ${t.to_team_id} and user_id = ${ctx.user.id} and role = 'owner'`).length > 0;
}

// the hand-over waiting for an api, as the person reading it sees it
export async function transferView(ctx, api) {
  const t = await pendingOf(api);
  if (!t) return null;
  return {
    id: t.id,
    from: t.from_team_id ? { id: t.from_team_id, name: t.from_name } : null,
    to: { id: t.to_team_id, name: t.to_name },
    requested_by: t.requested_by ? { id: t.requested_by, name: t.requester_name, email: t.requester_email } : null,
    message: t.message,
    created_at: t.created_at,
    can_decide: await canDecide(ctx, t),
    can_cancel: await canManageApi(ctx, api),
  };
}

export async function askTransfer(ctx, api, { team_id, message = '' } = {}) {
  if (api.managed_by) throw conflict(`this api is managed by ${api.managed_by}: its team is set at its source of truth`, { managed_by: api.managed_by });
  if (!team_id) throw badRequest('team_id is required: the team of the console it is handed over to', { path: 'team_id' });
  const team = await requireConsoleTeam(api.workspace_id, team_id);
  if (team.id === api.team_id) throw badRequest(`${api.name} is owned by ${team.name} already`);
  const waiting = await pendingOf(api);
  if (waiting) throw conflict(`${api.name} is handed over to ${waiting.to_name} already: cancel that first`);
  const id = newId('xfer');
  const text = String(message || '').trim().slice(0, 2000);
  await db`insert into api_transfers (id, workspace_id, api_id, slug, from_team_id, to_team_id, requested_by, message)
    values (${id}, ${api.workspace_id}, ${api.id}, ${api.slug}, ${api.team_id || null}, ${team.id}, ${ctx.user?.id || null}, ${text})`;
  const from = api.team_id ? (await db`select name from teams where id = ${api.team_id}`)[0]?.name : null;
  await audit(ctx, { action: 'api.transfer.request', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `${api.name} handed over to ${team.name} by ${who(ctx)}, waiting for its owners`, data: { transfer_id: id, from: api.team_id || null, to: team.id } });
  await notify({ workspaceId: api.workspace_id, teamId: team.id, face: 'console', kind: 'api.transfer.request', values: { api: api.name, from, to: team.name, by: who(ctx), message: text }, link: `/apis/${api.id}`, data: { api_id: api.id, transfer_id: id } });
  return transferView(ctx, api);
}

async function decided(ctx, api, status, message) {
  const t = await pendingOf(api);
  if (!t) throw notFound(`no hand-over of ${api.name} waits`);
  if (!(await canDecide(ctx, t))) throw forbidden(`only the owners of ${t.to_name}, or an administrator of the workspace, answer the hand-over of ${api.name}`);
  // the api changed team meanwhile: what was asked no longer holds
  const [latest] = await db`select team_id from apis where workspace_id = ${api.workspace_id} and slug = ${api.slug} order by created_at desc limit 1`;
  if ((latest?.team_id || null) !== (t.from_team_id || null)) {
    await db`update api_transfers set status = 'cancelled', decided_at = now() where id = ${t.id}`;
    throw conflict(`${api.name} changed team since it was handed over: the hand-over is void`);
  }
  const [row] = await db`update api_transfers set status = ${status}, decided_by = ${ctx.user?.id || null}, answer = ${String(message || '').trim().slice(0, 2000)}, decided_at = now()
    where id = ${t.id} and status = 'pending' returning *`;
  if (!row) throw conflict(`the hand-over of ${api.name} was answered already`);
  return t;
}

export async function acceptTransfer(ctx, api, { message = '' } = {}) {
  const t = await decided(ctx, api, 'accepted', message);
  await audit(ctx, { action: 'api.transfer.accept', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `${t.to_name} accepted ${api.name}, handed over by ${t.from_name || 'no team'}`, data: { transfer_id: t.id, from: t.from_team_id, to: t.to_team_id } });
  await apiMoved(ctx, api, t.from_team_id || null, t.to_team_id, { accepted: true });
  return { accepted: true, team: { id: t.to_team_id, name: t.to_name } };
}

export async function declineTransfer(ctx, api, { message = '' } = {}) {
  const t = await decided(ctx, api, 'declined', message);
  const text = String(message || '').trim().slice(0, 2000);
  await audit(ctx, { action: 'api.transfer.decline', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `${t.to_name} declined ${api.name}, handed over by ${t.from_name || 'no team'}`, data: { transfer_id: t.id, from: t.from_team_id, to: t.to_team_id } });
  await notifyApiTeam(t.from_team_id, { workspaceId: api.workspace_id, face: 'console', kind: 'api.transfer.decline', values: { api: api.name, to: t.to_name, by: who(ctx), message: text }, link: `/apis/${api.id}`, data: { api_id: api.id, transfer_id: t.id } });
  return { declined: true };
}

// by its producers, who asked
export async function cancelTransfer(ctx, api) {
  const t = await pendingOf(api);
  if (!t) throw notFound(`no hand-over of ${api.name} waits`);
  await db`update api_transfers set status = 'cancelled', decided_by = ${ctx.user?.id || null}, decided_at = now() where id = ${t.id}`;
  await audit(ctx, { action: 'api.transfer.cancel', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `the hand-over of ${api.name} to ${t.to_name} cancelled`, data: { transfer_id: t.id, to: t.to_team_id } });
  return { cancelled: true };
}
