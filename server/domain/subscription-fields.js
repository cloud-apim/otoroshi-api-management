// The metadata fields of the subscriptions of a plan: the workspace's (Workspace settings › Metadata),
// the API's and the plan's (in its draft, published and deployed with it), merged by their key — the
// plan's over the API's over the workspace's. What a subscription is asked, what it may hold, and what
// lands on its keys: the fields given a name on the key, with the value given on the subscription or
// written in hard on the field (field-rules.js). The fields of an API and of its plans are the ones
// that run: those of the deployed snapshot, or of the draft of an API not deployed yet.
//
// The keys follow: a subscription whose metadata on the key change is synchronised again — Otoroshi
// rebuilds its keys from its ApiSubscription, their secrets unchanged.

import { db } from '../db/index.js';
import { normalizeDraft } from './model.js';
import { listFields } from './metadata.js';
import { enqueue } from './tasks.js';
import { isComputed, keyComputedPaths, keyDefinitions, keyMetadata, mergeFields } from './field-rules.js';
import { aiBudgetKey, aiBudgetRef } from './ai-budgets.js';
import { accessMetadata, effectiveAccess } from './plan-access.js';
import { limitsMetadata } from './subscription-overrides.js';

// the subscriptions that have keys on the gateway
export const KEYED_STATUSES = ['active', 'suspended', 'expired'];

// the draft that runs: the one of the snapshot deployed — or, nothing deployed, the draft
export async function runningDraft(apiId) {
  const dep = (await db`select d.action, s.content from api_deployments d left join api_snapshots s on s.id = d.snapshot_id
    where d.api_id = ${apiId} and d.status = 'deployed' order by d.finished_at desc limit 1`)[0];
  if (dep?.action === 'deploy' && dep.content?.draft) return normalizeDraft(dep.content.draft);
  const api = (await db`select draft from apis where id = ${apiId}`)[0];
  return api ? normalizeDraft(api.draft) : null;
}

// the fields of the subscriptions of the workspace, as the API and the plans merge them
export async function workspaceFields(workspaceId) {
  return (await listFields(workspaceId, 'subscription')).map(({ workspace_id, id, position, value, key_name, computed, ...f }) => ({
    ...f,
    ...(value !== null && value !== undefined ? { value } : {}),
    ...(computed ? { computed } : {}),
    ...(key_name ? { key_name } : {}),
  }));
}

// the fields of the subscriptions of a plan, given the fields of the workspace and a draft
export function fieldsOf(wsFields, draft, planId) {
  const plan = (draft?.plans || []).find((p) => p.id === planId);
  return mergeFields([
    { origin: 'workspace', fields: wsFields },
    { origin: 'api', fields: draft?.subscriptionFields || [] },
    { origin: 'plan', fields: plan?.subscriptionFields || [] },
  ]);
}

export async function subscriptionFields(workspaceId, apiId, planId) {
  return fieldsOf(await workspaceFields(workspaceId), await runningDraft(apiId), planId);
}

// what a subscription puts on its keys: the metadata it was given by hand, its fields given a name there,
// the AI budget of its plan (`ai_budget_ref`, how the LLM extension binds a budget to the keys), and its
// access — the models, tools, scopes, channels of its plan, or its own (plan-access.js). What the product
// puts there comes last: an entry given by hand never takes its place
export async function keyMetadataFor(sub) {
  const draft = await runningDraft(sub.api_id);
  const fields = fieldsOf(await workspaceFields(sub.workspace_id), draft, sub.plan_id);
  const plan = (draft?.plans || []).find((p) => p.id === sub.plan_id);
  // the fields computed read what the subscription belongs to: read once, when one does
  const context = fields.some(isComputed) ? await contextOf(sub, plan) : null;
  const budget = plan ? aiBudgetRef(sub.api_id, plan, draft.type) : null;
  const access = plan ? accessMetadata(effectiveAccess(plan.access, sub.overrides?.access), draft.type) : {};
  // its own AI budget and quotas of tool calls or events, instead of its plan's
  const own = draft ? limitsMetadata(sub, draft.type) : {};
  return { ...ownKeyMetadata(sub), ...keyMetadata(fields, sub.metadata || {}, context), ...(budget ? { ai_budget_ref: budget } : {}), ...access, ...own };
}

// the values its computed fields take for a subscription, by their key: what its keys carry of them
export async function computedValuesFor(sub) {
  const draft = await runningDraft(sub.api_id);
  const fields = fieldsOf(await workspaceFields(sub.workspace_id), draft, sub.plan_id).filter(isComputed);
  if (!fields.length) return {};
  const context = await contextOf(sub, (draft?.plans || []).find((p) => p.id === sub.plan_id));
  const { renderComputed } = await import('./field-rules.js');
  return Object.fromEntries(fields.map((f) => [f.key, renderComputed(f.computed, context)]));
}

// what the fields computed of a subscription read: its application, the team of the application, the person who
// asked for it and the metadata of their membership, its API, its plan, itself
export async function contextOf(sub, plan = null) {
  const [application] = await db`select id, name, client_id, metadata, team_id from applications where id = ${sub.application_id}`;
  const [team] = application ? await db`select id, name, metadata from teams where id = ${application.team_id}` : [];
  const [user] = sub.requested_by
    ? await db`select u.id, u.email, u.name, coalesce(m.metadata, '{}'::jsonb) as metadata from users u
        left join workspace_members m on m.user_id = u.id and m.workspace_id = ${sub.workspace_id} where u.id = ${sub.requested_by}`
    : [];
  const [api] = await db`select id, name, version, slug, metadata from apis where id = ${sub.api_id}`;
  return {
    application: application || null,
    team: team || null,
    user: user || null,
    api: api || null,
    plan: plan ? { id: plan.id, name: plan.name, metadata: plan.metadata || {} } : null,
    subscription: { id: sub.id, name: sub.name || null },
  };
}

// The subscriptions with keys whose fields on the key compute from what changed: an application, a team, a
// person, an API — `paths`, application.name, team.metadata.region… —, the ones of these objects. Their keys
// follow: synchronised again, their secrets unchanged
export async function subscriptionsReading(workspaceId, kind, ids, paths) {
  if (!ids.length || !paths.length) return [];
  const keyed = db(KEYED_STATUSES);
  const rows =
    kind === 'application'
      ? await db`select id, api_id, plan_id from subscriptions where workspace_id = ${workspaceId} and status in ${keyed} and application_id in ${db(ids)}`
      : kind === 'team'
        ? await db`select s.id, s.api_id, s.plan_id from subscriptions s join applications a on a.id = s.application_id where s.workspace_id = ${workspaceId} and s.status in ${keyed} and a.team_id in ${db(ids)}`
        : kind === 'user'
          ? await db`select id, api_id, plan_id from subscriptions where workspace_id = ${workspaceId} and status in ${keyed} and requested_by in ${db(ids)}`
          : await db`select id, api_id, plan_id from subscriptions where workspace_id = ${workspaceId} and status in ${keyed} and api_id in ${db(ids)}`;
  if (!rows.length) return [];
  const ws = await workspaceFields(workspaceId);
  const drafts = new Map();
  const reads = new Map();
  const out = [];
  for (const r of rows) {
    const at = `${r.api_id}|${r.plan_id}`;
    if (!reads.has(at)) {
      if (!drafts.has(r.api_id)) drafts.set(r.api_id, await runningDraft(r.api_id));
      reads.set(at, keyComputedPaths(fieldsOf(ws, drafts.get(r.api_id), r.plan_id)));
    }
    if (reads.get(at).some((p) => paths.includes(p))) out.push(r);
  }
  return out;
}

// what changed on an object, its subscriptions computing from it: synchronised again — or, dry, counted
export async function followComputed(ctx, workspaceId, kind, ids, paths, { dryRun = false, what = '' } = {}) {
  const subs = await subscriptionsReading(workspaceId, kind, ids, paths);
  if (dryRun || !subs.length) return subs.length;
  await resyncKeys(subs);
  const { audit } = await import('./audit.js');
  await audit(ctx, { action: 'subscription.keys.resync', workspaceId, entityKind: kind, entityId: ids[0], summary: `the keys of ${subs.length} subscription(s) synchronised again: ${what || `what their computed fields read of ${kind} changed`}`, data: { paths } });
  return subs.length;
}

// the metadata it was given by hand, as stored: names a field took since are its field's
const ownKeyMetadata = (sub) => Object.fromEntries(Object.entries(sub.own_metadata || {}).filter(([k, v]) => typeof v === 'string' && v !== ''));

// the subscriptions with keys on the gateway — of a workspace, of an API, of some of its plans
export async function keyedSubscriptions(workspaceId, { apiId = null, planIds = null } = {}) {
  const rows = await db`select id, api_id, plan_id from subscriptions where workspace_id = ${workspaceId} and status in ${db(KEYED_STATUSES)}
    and (${apiId}::text is null or api_id = ${apiId})`;
  return planIds ? rows.filter((r) => planIds.includes(r.plan_id)) : rows;
}

// their keys rebuilt by the gateway: the subscriptions synchronised again, through the queue
export async function resyncKeys(subs) {
  for (const s of subs) await enqueue('sync_subscription', { subscription_id: s.id }, { dedupeKey: `sub:${s.id}`, runNow: false });
  return subs.length;
}

// what deploying the draft of an api would do to the keys of its subscriptions: the plans whose metadata
// on the key differ from the ones running, and the subscriptions with keys on them
export async function draftKeysImpact(api) {
  const ws = await workspaceFields(api.workspace_id);
  const running = await runningDraft(api.id);
  const deployed = (await db`select d.action from api_deployments d where d.api_id = ${api.id} and d.status = 'deployed' order by d.finished_at desc limit 1`)[0]?.action === 'deploy';
  if (!deployed) return { plans: [], subscriptions: 0 };
  const plans = plansWithOtherKeys(ws, running, ws, normalizeDraft(api.draft));
  return { plans, subscriptions: plans.length ? (await keyedSubscriptions(api.workspace_id, { apiId: api.id, planIds: plans })).length : 0 };
}

// the plans of a draft whose keys another draft would change: what their metadata on the key depend on
export function plansWithOtherKeys(wsBefore, before, wsAfter, after) {
  const ids = new Set([...(before?.plans || []), ...(after?.plans || [])].map((p) => p.id));
  const budget = (draft, id) => aiBudgetKey((draft?.plans || []).find((p) => p.id === id), draft?.type);
  // what the access of the plan writes on the keys (a subscription with its own keeps it)
  const access = (draft, id) => JSON.stringify(accessMetadata((draft?.plans || []).find((p) => p.id === id)?.access, draft?.type));
  // what the fields computed read of the plan: its name and its metadata
  const planReads = (draft, id) => {
    const paths = keyComputedPaths(fieldsOf(wsAfter, after, id)).filter((p) => p.startsWith('plan.'));
    const plan = (draft?.plans || []).find((p) => p.id === id);
    return JSON.stringify(paths.map((p) => [p, p === 'plan.name' ? plan?.name : p === 'plan.id' ? plan?.id : plan?.metadata?.[p.slice('plan.metadata.'.length)] ?? null]));
  };
  return [...ids].filter(
    (id) =>
      JSON.stringify(keyDefinitions(fieldsOf(wsBefore, before, id))) !== JSON.stringify(keyDefinitions(fieldsOf(wsAfter, after, id))) ||
      budget(before, id) !== budget(after, id) ||
      access(before, id) !== access(after, id) ||
      planReads(before, id) !== planReads(after, id)
  );
}
