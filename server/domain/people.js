// Deleting a person — what an installation administrator does on a request to be forgotten, or when
// someone leaves. A person is global: one record, memberships in several workspaces.
//
// What goes with the person: their personal teams and the applications in them — the subscriptions of
// those applications closed first (the gateway revokes their keys, a payment stops), so nothing keeps
// calling in the name of someone who is gone —, their sessions and api tokens, their memberships of
// workspaces and teams, their notifications, their reviews, the links sent for their account; the teams of
// the portal they were the last member of, closed like their own. What stays: the teams they shared with
// others (their other members keep them — the oldest one taking over a team they were the last owner of), and
// the audit trail, the record of what was done.

import { db } from '../db/index.js';
import { config } from '../config.js';
import { audit } from './audit.js';
import { badRequest } from '../http/router.js';
import { OPEN_STATUSES, closeSubscription } from './subscriptions.js';
import { deleteApplication } from './applications.js';
import { closeTeam, handOver, successorsOf, teamsLeftEmpty } from './teams.js';

export const isBootstrapAdmin = (user) => config.bootstrap.admins.some((e) => e.toLowerCase() === String(user.email || '').toLowerCase());

export async function deleteUser(ctx, user) {
  if (user.id === ctx.user?.id) throw badRequest('you cannot delete yourself');
  // made again at the next start: the variable decides
  if (isBootstrapAdmin(user)) throw badRequest(`${user.email} is a bootstrap administrator (APIM_BOOTSTRAP_ADMINS): remove it from there first`);

  const teams = await db`select t.* from teams t join team_members tm on tm.team_id = t.id where tm.user_id = ${user.id} and t.personal = true`;
  const apps = teams.length ? await db`select * from applications where team_id in ${db(teams.map((t) => t.id))}` : [];
  const subs = apps.length ? await db`select * from subscriptions where application_id in ${db(apps.map((a) => a.id))} and status in ${db(OPEN_STATUSES)}` : [];
  // what a source declares (a remote catalog, Kubernetes) is the source's: it would make it again
  const managed = [...apps, ...subs].find((x) => x.managed_by);
  if (managed) throw badRequest(`an application or a subscription of ${user.email} is managed by ${managed.managed_by}: remove it from its source first`);
  // the teams of the portal they are the last member of are left by everyone: closed too
  const emptied = await teamsLeftEmpty(user.id);
  const emptiedManaged = emptied.length ? (await db`select managed_by from applications where team_id in ${db(emptied.map((t) => t.id))} and managed_by is not null limit 1`)[0] : null;
  if (emptiedManaged) throw badRequest(`an application of a team ${user.email} is the last member of is managed by ${emptiedManaged.managed_by}: remove it from its source first`);

  for (const sub of subs) await closeSubscription(ctx, sub);
  for (const app of apps) await deleteApplication(ctx, app);
  if (teams.length) await db`delete from teams where id in ${db(teams.map((t) => t.id))}`;
  for (const t of emptied) await closeTeam(ctx, t);
  await handOver(ctx, user, await successorsOf(user.id));
  // sessions, api tokens, memberships, notifications, reviews and the links of the account go with the
  // record; the sign-ups still waiting under its email, and the failures counted on it, too
  await db`delete from users where id = ${user.id}`;
  await db`delete from account_links where lower(email) = ${String(user.email).toLowerCase()}`;
  await db`delete from signin_failures where key in ${db(['signin', 'reset', 'signup'].map((k) => `${k}:${String(user.email).toLowerCase()}`))}`;

  const summary = `user ${user.email} deleted: ${apps.length} application(s), ${subs.length} subscription(s) closed`;
  await audit(ctx, { action: 'user.delete', entityKind: 'user', entityId: user.id, summary });
  return { id: user.id, email: user.email, applications: apps.length, subscriptions: subs.length };
}
