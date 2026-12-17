// The teams of the portal. Its owners manage a team — invite, remove, choose the roles, choose who
// sees the secrets of its applications —, its members use its applications. An invitation names an
// address and is accepted by the person it names; it lets them into a portal that holds its new members for
// approval, the owner vouching for them. A team keeps an owner; left by everyone, it is deleted and its
// applications closed — the gateway revokes their keys.
//
// The personal team of a user holds their own applications: nobody is invited there, nobody leaves it.
// The teams of the console do not change: their members are added by their owners and the administrators.

import { db, newId } from '../db/index.js';
import { badRequest, forbidden, notFound } from '../http/router.js';
import { audit } from './audit.js';
import { notify } from './notifications.js';
import { deliver } from './email.js';
import { portalAccountEmail, portalBase } from './accounts.js';
import * as identity from './identity.js';
import { OPEN_STATUSES, closeSubscription, credentialsOf, rotateCredential } from './subscriptions.js';
import { deleteApplication } from './applications.js';

export const TEAM_ROLES = ['owner', 'member'];
export const INVITE_DAYS = 7;
const EMAIL = /^[^@\s]+@[^@\s]+$/;
const lower = (email) => String(email || '').trim().toLowerCase();
const nameOf = (user) => user?.name || user?.email || 'someone';

// a team of the portal that takes other people: not the personal team of a user
function sharedTeam(team) {
  if (!team || team.side !== 'portal') throw notFound('team not found');
  if (team.personal) throw badRequest('a personal team holds the applications of its user alone: create a team to share them');
  return team;
}

export async function roleIn(teamId, userId) {
  if (!userId) return null;
  return (await db`select role from team_members where team_id = ${teamId} and user_id = ${userId}`)[0]?.role || null;
}

// whether the reader sees the secrets of the applications of a team: every member, unless the team keeps
// them to its owners; the administrators of the workspace always
export async function canSeeSecrets(ctx, team) {
  if (!team || team.side !== 'portal' || (team.secrets || 'members') === 'members') return true;
  if (ctx.user?.is_admin || ctx.role === 'admin') return true;
  return (await roleIn(team.id, ctx.user?.id)) === 'owner';
}

export async function requireSeeSecrets(ctx, team) {
  if (!(await canSeeSecrets(ctx, team))) throw forbidden('only the owners of this team see the secrets of its applications');
}

// the invitations of a team still waiting, the most recent first
export async function listInvitations(teamId) {
  return db`select i.id, i.email, i.role, i.status, i.created_at, i.expires_at, u.email as invited_by_email, u.name as invited_by_name
    from team_invitations i left join users u on u.id = i.invited_by
    where i.team_id = ${teamId} and i.status = 'pending' and i.expires_at > now() order by i.created_at desc`;
}

// a team as its reader sees it: its members and their roles, who sees its secrets, what the reader may do;
// its owners — and the administrators — its invitations waiting
export async function teamView(ctx, team) {
  const members = await identity.teamMembers(team.id);
  const manages = await identity.canManageTeam(ctx, team);
  return {
    ...team,
    secrets: team.secrets || 'members',
    members,
    my_role: members.find((m) => m.id === ctx.user?.id)?.role || null,
    can_manage: manages,
    sees_secrets: await canSeeSecrets(ctx, team),
    ...(manages && team.side === 'portal' && !team.personal ? { invitations: await listInvitations(team.id) } : {}),
  };
}

// ---------------------------------------------------------------- invitations

// An owner invites an address, with a role. Whoever it names is told: a person of the portal by a
// notification (and an email when the workspace sends them), anyone else by an email — the only way to
// reach them —, with a link to sign in, or to create an account with that address. A member of the console
// is not told: a team of the portal does not take them. The answer is the same for every address
export async function invite(ctx, ws, team, { email, role = 'member', lang = null }) {
  sharedTeam(team);
  await identity.requireManageTeam(ctx, team);
  const address = lower(email);
  if (!EMAIL.test(address)) throw badRequest('a valid email is required');
  if (!TEAM_ROLES.includes(role)) throw badRequest('role: owner or member');
  const existing = await identity.findUserByEmail(address);
  if (existing && (await identity.isTeamMember(team.id, existing.id))) throw badRequest(`${address} is a member of this team already`);
  const expires = new Date(Date.now() + INVITE_DAYS * 86400000);
  // inviting again renews the invitation waiting
  const [inv] = await db`insert into team_invitations (id, team_id, workspace_id, email, role, invited_by, expires_at)
    values (${newId('tinv')}, ${team.id}, ${ws.id}, ${address}, ${role}, ${ctx.user?.id || null}, ${expires})
    on conflict (team_id, lower(email)) where status = 'pending'
    do update set role = excluded.role, invited_by = excluded.invited_by, expires_at = excluded.expires_at, created_at = now()
    returning *`;
  const member = existing ? await identity.membership(ws.id, existing.id) : null;
  const by = nameOf(ctx.user);
  let told = 'nobody';
  if (existing && identity.PORTAL_ROLES.includes(member)) {
    await notify({
      workspaceId: ws.id,
      userId: existing.id,
      face: 'portal',
      kind: 'team.invite',
      values: { by, team: team.name, days: INVITE_DAYS },
      link: '/teams',
      data: { team_id: team.id, invitation_id: inv.id },
    });
    told = 'notified';
  } else if (!member) {
    const base = portalBase(ws);
    // in the layout of the portal, its text the one its design sets; in the language of the person invited —
    // the last one they used —, the one of the person who invites otherwise
    const message = await portalAccountEmail(ws, 'account.invite', existing?.lang || lang, { link: existing ? `${base}/signin?next=/teams` : `${base}/signup?next=/teams`, by, team: team.name, days: INVITE_DAYS }, { signup: !existing });
    const sent = await deliver({ to: address, ...message, kind: 'team.invite', workspaceId: ws.id, userId: existing?.id || null });
    told = `emailed (${sent.status})`;
  }
  await audit(ctx, { action: 'team.invite', workspaceId: ws.id, entityKind: 'team', entityId: team.id, summary: `${address} invited to ${team.name} as ${role}`, data: { invitation_id: inv.id, email: address, role, told } });
  return invitationView(inv);
}

const invitationView = (i) => ({ id: i.id, team_id: i.team_id, email: i.email, role: i.role, status: i.status, created_at: i.created_at, expires_at: i.expires_at });

// the invitations waiting for the person signed in, in a workspace: by their email, verified
export async function myInvitations(ws, user) {
  return db`select i.id, i.team_id, i.role, i.created_at, i.expires_at, t.name as team_name, u.name as invited_by_name, u.email as invited_by_email,
      (select count(*)::int from team_members tm where tm.team_id = t.id) as members_count
    from team_invitations i join teams t on t.id = i.team_id left join users u on u.id = i.invited_by
    where i.workspace_id = ${ws.id} and lower(i.email) = ${lower(user.email)} and i.status = 'pending' and i.expires_at > now()
    order by i.created_at desc`;
}

async function invitationFor(ws, user, id) {
  const [inv] = await db`select * from team_invitations where id = ${id} and workspace_id = ${ws.id} and lower(email) = ${lower(user.email)}`;
  if (!inv || inv.status !== 'pending' || inv.expires_at < new Date()) throw notFound('this invitation is not valid any more: ask for a new one');
  return inv;
}

// the owners of a team told of what changes in it, on the portal
export async function notifyOwners(ws, team, note, except = null) {
  const owners = await db`select user_id from team_members where team_id = ${team.id} and role = 'owner' and user_id <> ${except || ''}`;
  for (const o of owners) await notify({ ...note, workspaceId: ws.id, userId: o.user_id, face: 'portal', link: '/teams', data: { team_id: team.id } });
}

// The person accepts: a member of the team with the role offered. One who is not a member of the portal
// yet is let in by the invitation — never reviewed, the owner vouches; a member of the console is not
// taken by a team of the portal
export async function acceptInvitation(ctx, ws, id, { join }) {
  identity.requireUser(ctx);
  const inv = await invitationFor(ws, ctx.user, id);
  const team = await identity.findTeam(ws.id, inv.team_id);
  if (!team) throw notFound('this invitation is not valid any more: ask for a new one');
  const role = await identity.membership(ws.id, ctx.user.id);
  if (role && !identity.PORTAL_ROLES.includes(role)) throw badRequest('a member of the console does not join a team of the portal');
  if (!role && !ctx.user.is_admin) await join(ctx, ws, ctx.user, { via: 'invitation' }, { checked: true });
  const [taken] = await db`update team_invitations set status = 'accepted', decided_at = now() where id = ${inv.id} and status = 'pending' returning id`;
  if (!taken) throw notFound('this invitation is not valid any more: ask for a new one');
  await db`insert into team_members (team_id, user_id, role) values (${team.id}, ${ctx.user.id}, ${inv.role}) on conflict (team_id, user_id) do update set role = excluded.role`;
  await audit(ctx, { action: 'team.join', workspaceId: ws.id, entityKind: 'team', entityId: team.id, summary: `${ctx.user.email} joined ${team.name} as ${inv.role}, invited`, data: { invitation_id: inv.id, role: inv.role } });
  await notifyOwners(ws, team, { kind: 'team.join', values: { person: nameOf(ctx.user), team: team.name, email: ctx.user.email } }, ctx.user.id);
  return { joined: true, team_id: team.id, role: inv.role };
}

export async function declineInvitation(ctx, ws, id) {
  identity.requireUser(ctx);
  const inv = await invitationFor(ws, ctx.user, id);
  await db`update team_invitations set status = 'declined', decided_at = now() where id = ${inv.id}`;
  const team = await identity.findTeam(ws.id, inv.team_id);
  await audit(ctx, { action: 'team.invite.decline', workspaceId: ws.id, entityKind: 'team', entityId: inv.team_id, summary: `${ctx.user.email} declined the invitation to ${team?.name || inv.team_id}`, data: { invitation_id: inv.id } });
  if (team) await notifyOwners(ws, team, { kind: 'team.invite.decline', values: { person: nameOf(ctx.user), team: team.name, email: ctx.user.email } });
  return { declined: true };
}

// an owner — or an administrator — takes an invitation back
export async function cancelInvitation(ctx, team, id) {
  await identity.requireManageTeam(ctx, team);
  const [inv] = await db`update team_invitations set status = 'cancelled', decided_at = now() where id = ${id} and team_id = ${team.id} and status = 'pending' returning *`;
  if (!inv) throw notFound('invitation not found');
  await audit(ctx, { action: 'team.invite.cancel', workspaceId: team.workspace_id, entityKind: 'team', entityId: team.id, summary: `the invitation of ${inv.email} to ${team.name} cancelled`, data: { invitation_id: inv.id } });
  return { cancelled: true };
}

// ---------------------------------------------------------------- roles, members removed, teams left

// a member made owner, or an owner made member — the team keeps an owner
export async function setRole(ctx, team, userId, role) {
  sharedTeam(team);
  await identity.requireManageTeam(ctx, team);
  if (!TEAM_ROLES.includes(role)) throw badRequest('role: owner or member');
  const current = await roleIn(team.id, userId);
  if (!current) throw notFound('this person is not a member of this team');
  if (current === 'owner' && role !== 'owner') {
    const [{ owners }] = await db`select count(*)::int as owners from team_members where team_id = ${team.id} and role = 'owner'`;
    if (owners <= 1) throw badRequest('a team keeps an owner: make another member owner first');
  }
  await identity.setTeamMember(ctx, team, userId, role);
  return identity.teamMembers(team.id);
}

// the secrets of the applications of a team made anew: every active credential of its subscriptions, the
// credential of each application once — what a person who leaves could have kept
export async function rotateTeamSecrets(ctx, team) {
  const subs = await db`select s.* from subscriptions s join applications a on a.id = s.application_id
    where a.team_id = ${team.id} and s.status in ('active', 'suspended', 'expired')`;
  const done = new Set();
  const failed = [];
  for (const sub of subs) {
    for (const c of await credentialsOf(sub.id)) {
      if (c.status !== 'active' || done.has(c.id)) continue;
      done.add(c.id);
      try {
        await rotateCredential(ctx, sub, c.id);
      } catch (e) {
        done.delete(c.id);
        failed.push({ client_id: c.client_id, error: String(e.message || e).slice(0, 200) });
      }
    }
  }
  return { rotated: done.size, failed };
}

// A team left by everyone: its applications closed — their subscriptions first, so that the gateway
// revokes their keys and a payment stops —, then the team. What a source declares is the source's
export async function closeTeam(ctx, team) {
  const apps = await db`select * from applications where team_id = ${team.id}`;
  const subs = apps.length ? await db`select * from subscriptions where application_id in ${db(apps.map((a) => a.id))} and status in ${db(OPEN_STATUSES)}` : [];
  const managed = [...apps, ...subs].find((x) => x.managed_by);
  if (managed) throw badRequest(`an application or a subscription of ${team.name} is managed by ${managed.managed_by}: remove it from its source first`);
  for (const sub of subs) await closeSubscription(ctx, sub);
  for (const app of apps) await deleteApplication(ctx, app);
  await db`delete from teams where id = ${team.id}`;
  await audit(ctx, { action: 'team.delete', workspaceId: team.workspace_id, entityKind: 'team', entityId: team.id, summary: `team ${team.name} left by everyone, deleted: ${apps.length} application(s), ${subs.length} subscription(s) closed` });
  return { applications: apps.length, subscriptions: subs.length };
}

// A member removed by an owner — or an administrator —, or leaving themselves. The team keeps an owner;
// left by everyone, it is closed. An owner who removes someone who saw the secrets may rotate them
// (`rotate`): what they kept stops working, and so does every call made with the old secrets
export async function removeMember(ctx, team, userId, { rotate = false } = {}) {
  sharedTeam(team);
  const self = userId === ctx.user?.id;
  if (!self) await identity.requireManageTeam(ctx, team);
  const role = await roleIn(team.id, userId);
  if (!role) throw notFound('this person is not a member of this team');
  const members = await db`select user_id, role from team_members where team_id = ${team.id}`;
  const last = members.length === 1;
  if (role === 'owner' && !last && members.filter((m) => m.role === 'owner').length === 1)
    throw badRequest(self ? 'you are the last owner of this team: make another member owner before you leave' : 'a team keeps an owner: make another member owner first');
  // a team about to be closed is checked before anyone leaves it
  if (last) {
    const apps = await db`select id from applications where team_id = ${team.id} and managed_by is not null`;
    if (apps.length) throw badRequest(`an application of ${team.name} is managed by its source: remove it from there first`);
  }
  const person = await identity.findUser(userId);
  const sawSecrets = (team.secrets || 'members') === 'members' || role === 'owner';
  await db`delete from team_members where team_id = ${team.id} and user_id = ${userId}`;
  await audit(ctx, {
    action: self ? 'team.leave' : 'team.member.remove',
    workspaceId: team.workspace_id,
    entityKind: 'team',
    entityId: team.id,
    summary: self ? `${person?.email || userId} left ${team.name}` : `${person?.email || userId} removed from ${team.name}`,
    data: { user_id: userId, role },
  });
  const out = { removed: true, closed: null, rotated: 0, failed: [] };
  if (last) {
    out.closed = await closeTeam(ctx, team);
    return out;
  }
  if (rotate && sawSecrets && !self) Object.assign(out, await rotateTeamSecrets(ctx, team));
  if (!self) await notify({ workspaceId: team.workspace_id, userId, face: 'portal', kind: 'team.member.remove', values: { team: team.name }, link: '/teams', data: { team_id: team.id } });
  else {
    const ws = { id: team.workspace_id };
    await notifyOwners(ws, team, { kind: 'team.leave', values: { person: nameOf(person), team: team.name, email: person?.email || '' } });
  }
  return out;
}

// the shared teams of the portal a person is the last member of: closed when the person is deleted
// The teams of the portal a person is the last owner of, with other members: the oldest of them — the first to
// have joined, the oldest account between those who joined together — takes them over, and is told. A person
// who leaves, or is deleted, is never held back by a team (of one workspace, or of all)
export async function successorsOf(userId, workspaceId = null) {
  const teams = await db`select t.* from teams t join team_members tm on tm.team_id = t.id
    where tm.user_id = ${userId} and tm.role = 'owner' and t.side = 'portal' and not t.personal and (${workspaceId}::text is null or t.workspace_id = ${workspaceId})
      and not exists (select 1 from team_members o where o.team_id = t.id and o.user_id <> ${userId} and o.role = 'owner')
      and exists (select 1 from team_members o where o.team_id = t.id and o.user_id <> ${userId})`;
  const out = [];
  for (const team of teams) {
    const [next] = await db`select u.id, u.email, u.name from team_members tm join users u on u.id = tm.user_id
      where tm.team_id = ${team.id} and tm.user_id <> ${userId} order by tm.joined_at, u.created_at, u.email limit 1`;
    out.push({ team, to: next });
  }
  return out;
}
export async function handOver(ctx, person, successors) {
  for (const { team, to } of successors) {
    await db`update team_members set role = 'owner' where team_id = ${team.id} and user_id = ${to.id}`;
    await audit(ctx, { action: 'team.member.role', workspaceId: team.workspace_id, entityKind: 'team', entityId: team.id, summary: `${to.email} owner of ${team.name}: ${person.email}, its last owner, left`, data: { user_id: to.id, role: 'owner' } });
    await notify({ workspaceId: team.workspace_id, userId: to.id, face: 'portal', kind: 'team.owner', values: { team: team.name, person: nameOf(person) }, link: '/teams', data: { team_id: team.id } });
  }
}

export async function teamsLeftEmpty(userId) {
  return db`select t.* from teams t join team_members tm on tm.team_id = t.id
    where tm.user_id = ${userId} and t.side = 'portal' and not t.personal
      and not exists (select 1 from team_members o where o.team_id = t.id and o.user_id <> ${userId})`;
}
