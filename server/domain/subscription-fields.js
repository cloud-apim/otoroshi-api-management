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
import { keyDefinitions, keyMetadata, mergeFields } from './field-rules.js';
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
  return (await listFields(workspaceId, 'subscription')).map(({ workspace_id, id, position, value, key_name, ...f }) => ({
    ...f,
    ...(value !== null && value !== undefined ? { value } : {}),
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
  const budget = plan ? aiBudgetRef(sub.api_id, plan, draft.type) : null;
  const access = plan ? accessMetadata(effectiveAccess(plan.access, sub.overrides?.access), draft.type) : {};
  // its own AI budget and quotas of tool calls or events, instead of its plan's
  const own = draft ? limitsMetadata(sub, draft.type) : {};
  return { ...ownKeyMetadata(sub), ...keyMetadata(fields, sub.metadata || {}), ...(budget ? { ai_budget_ref: budget } : {}), ...access, ...own };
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
  return [...ids].filter(
    (id) =>
      JSON.stringify(keyDefinitions(fieldsOf(wsBefore, before, id))) !== JSON.stringify(keyDefinitions(fieldsOf(wsAfter, after, id))) ||
      budget(before, id) !== budget(after, id) ||
      access(before, id) !== access(after, id)
  );
}
