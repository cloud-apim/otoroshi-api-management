// Leaving a portal — and deleting one's account with it. A person is global: one account, memberships in
// several workspaces. From a portal, a consumer leaves **this portal**: their personal applications of the
// workspace and the subscriptions of those (closed: the gateway revokes their keys, a payment stops), their
// teams of the portal (left; closed when nobody else is in; taken over by their oldest member when they were
// its last owner), their membership, their reviews, their notifications and their sessions there. **The
// account goes with its last membership**: no other portal, no console. A member of a console never deletes
// themselves: they leave the portal, their account stays; a member of the console of this very workspace
// leaves it from the console.
//
// The password is asked again — a recent sign-in for an account of an identity provider. What stays: the
// teams shared with others, the audit trail.

import { db } from '../db/index.js';
import { badRequest, forbidden } from '../http/router.js';
import { audit } from './audit.js';
import { CONSOLE_ROLES } from './identity.js';
import { OPEN_STATUSES, closeSubscription } from './subscriptions.js';
import { deleteApplication } from './applications.js';
import { closeTeam, handOver, notifyOwners, successorsOf } from './teams.js';
import { isBootstrapAdmin } from './people.js';

// how recent a sign-in through an identity provider confirms the deletion
export const FRESH_SIGNIN_MS = 10 * 60 * 1000;

const paidOf = (sub) => !!sub.payment?.provider_subscription && !['canceled', 'cancelled'].includes(sub.payment?.status);

// What leaving this portal does, before it is done: what goes, which teams are closed or taken over, and whether
// the account goes too — or why it stays
export async function leavePlan(ctx) {
  const { user, workspace: ws } = ctx;
  if (!user) throw forbidden('please sign in');
  const memberships = await db`select m.workspace_id, m.role, w.name from workspace_members m join workspaces w on w.id = m.workspace_id where m.user_id = ${user.id}`;
  const here = memberships.find((m) => m.workspace_id === ws.id) || null;
  const others = memberships.filter((m) => m.workspace_id !== ws.id);
  // the account stays for: the installation, a console, another portal
  const keptFor = user.is_admin || isBootstrapAdmin(user) ? 'installation' : others.some((m) => CONSOLE_ROLES.includes(m.role)) ? 'console' : others.length ? 'portals' : null;
  const personal = await db`select t.* from teams t join team_members tm on tm.team_id = t.id where tm.user_id = ${user.id} and t.workspace_id = ${ws.id} and t.personal`;
  const apps = personal.length ? await db`select * from applications where team_id in ${db(personal.map((t) => t.id))} order by name` : [];
  const subs = apps.length ? await db`select * from subscriptions where application_id in ${db(apps.map((a) => a.id))} and status in ${db(OPEN_STATUSES)}` : [];
  const shared = await db`select t.*, tm.role as my_role, (select count(*)::int from team_members o where o.team_id = t.id and o.user_id <> ${user.id}) as others
    from teams t join team_members tm on tm.team_id = t.id where tm.user_id = ${user.id} and t.workspace_id = ${ws.id} and t.side = 'portal' and not t.personal order by t.name`;
  const successors = await successorsOf(user.id, ws.id);
  return {
    // a member of the console of this workspace leaves it from the console
    console_member: !!here && CONSOLE_ROLES.includes(here.role),
    deletes_account: !keptFor,
    kept_for: keptFor,
    other_portals: others.filter((m) => !CONSOLE_ROLES.includes(m.role)).length,
    password: !!user.password_hash,
    applications: apps.map((a) => ({ id: a.id, name: a.name, subscriptions: subs.filter((s) => s.application_id === a.id).length, paid: subs.some((s) => s.application_id === a.id && paidOf(s)), managed_by: a.managed_by || null })),
    subscriptions: subs.length,
    teams: {
      closed: shared.filter((t) => !t.others).map((t) => ({ id: t.id, name: t.name })),
      handed: successors.map(({ team, to }) => ({ id: team.id, name: team.name, to: { id: to.id, name: to.name, email: to.email } })),
      left: shared.filter((t) => t.others && !successors.some((s) => s.team.id === t.id)).map((t) => ({ id: t.id, name: t.name })),
    },
    _apps: apps,
    _subs: subs,
    _shared: shared,
    _successors: successors,
  };
}

const publicPlan = ({ _apps, _subs, _shared, _successors, ...plan }) => plan;
export const planOf = async (ctx) => publicPlan(await leavePlan(ctx));

// the person is who they say: their password, or a sign-in through their identity provider of a few minutes ago
async function confirmed(ctx, password) {
  if (ctx.user.password_hash) {
    if (!(await Bun.password.verify(String(password || ''), ctx.user.password_hash))) throw forbidden('the password is not the right one');
    return;
  }
  const [s] = ctx.sessionId ? await db`select created_at from sessions where id = ${ctx.sessionId}` : [];
  if (!s || Date.now() - new Date(s.created_at).getTime() > FRESH_SIGNIN_MS) throw forbidden('sign in again, then confirm: your account is one of an identity provider');
}

export async function leavePortal(ctx, { password } = {}) {
  const plan = await leavePlan(ctx);
  const { user, workspace: ws } = ctx;
  if (plan.console_member) throw badRequest(`you are a member of the console of ${ws.name}: leave it from the console`);
  await confirmed(ctx, password);
  // what a source declares (a remote catalog, Kubernetes) is the source's: it would make it again
  const managed = [...plan._apps, ...plan._subs].find((x) => x.managed_by);
  if (managed) throw badRequest(`an application or a subscription of yours is managed by ${managed.managed_by}: ask the team of the workspace`);
  const closing = plan._shared.filter((t) => !t.others);
  if (closing.length) {
    const m = (await db`select managed_by from applications where team_id in ${db(closing.map((t) => t.id))} and managed_by is not null limit 1`)[0];
    if (m) throw badRequest(`an application of a team you are the last member of is managed by ${m.managed_by}: ask the team of the workspace`);
  }

  for (const sub of plan._subs) await closeSubscription(ctx, sub);
  for (const app of plan._apps) await deleteApplication(ctx, app);
  await db`delete from teams where workspace_id = ${ws.id} and personal and id in (select team_id from team_members where user_id = ${user.id})`;
  await handOver(ctx, user, plan._successors);
  for (const t of closing) await closeTeam(ctx, t);
  for (const t of plan._shared.filter((x) => x.others)) {
    await db`delete from team_members where team_id = ${t.id} and user_id = ${user.id}`;
    await notifyOwners(ws, t, { kind: 'team.leave', values: { person: user.name || user.email, team: t.name, email: user.email } });
  }
  await db`delete from api_reviews where workspace_id = ${ws.id} and user_id = ${user.id}`;
  await db`delete from notifications where workspace_id = ${ws.id} and user_id = ${user.id}`;
  await db`delete from membership_requests where workspace_id = ${ws.id} and user_id = ${user.id}`;
  await db`delete from workspace_members where workspace_id = ${ws.id} and user_id = ${user.id}`;
  await db`delete from sessions where user_id = ${user.id} and workspace_id = ${ws.id}`;
  const did = `${plan._apps.length} application(s), ${plan._subs.length} subscription(s) closed`;
  await audit(ctx, { action: 'user.leave', workspaceId: ws.id, entityKind: 'user', entityId: user.id, summary: `${user.email} left the portal: ${did}`, data: { teams: plan.teams } });

  if (plan.deletes_account) {
    // the last membership gone: the account with it — its sessions, tokens, links and the failures counted on it
    await db`delete from users where id = ${user.id}`;
    await db`delete from account_links where lower(email) = ${String(user.email).toLowerCase()}`;
    await db`delete from signin_failures where key in ${db(['signin', 'reset', 'signup'].map((k) => `${k}:${String(user.email).toLowerCase()}`))}`;
    await audit(ctx, { action: 'user.delete', entityKind: 'user', entityId: user.id, summary: `${user.email} deleted their own account, from the portal of ${ws.name}` });
  }
  return { left: true, deleted: plan.deletes_account, applications: plan._apps.length, subscriptions: plan._subs.length, teams: plan.teams };
}
