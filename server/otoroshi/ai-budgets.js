// What a subscription spent of its AI budget — its plan's or its own —, as the LLM extension counts it: the
// budget its keys name (`ai_budget_ref`), read on the gateway with the partition of the subscription when
// the budget counts its consumers apart that way; the period it counts in; what the calls of the
// subscription cost in that period, as the product received them. And what can be done to it: its
// consumption reset, a top-up given (an extension of the budget, when it offers some), its top-ups taken
// back — on the counter of this subscription only. Never in the request path of a call.

import { DERIVED_PATHS, oto, otoroshi } from './client.js';
import { adb, db } from '../db/index.js';
import { badRequest, conflict } from '../http/router.js';
import { aiBudgetRef, budgetPeriod, normalizeAiBudget, SUBSCRIPTION_PARTITION } from '../domain/ai-budgets.js';
import { runningDraft } from '../domain/subscription-fields.js';
import { normalizeOverrides, ownBudgetId } from '../domain/subscription-overrides.js';

const BUDGET = (id) => `/api/extensions/cloud-apim/extensions/ai-extension/budgets/${encodeURIComponent(id)}`;
// what the extension counts apart, besides the totals
const KINDS = ['inference', 'embedding', 'image', 'audio', 'video', 'moderation', 'ocr', 'decision'];
const num = (v) => (v === null || v === undefined ? null : Number(v));

// the budget of a subscription: its own, its plan's (described by the plan, or a budget of the gateway it
// references), or none
async function budgetOf(sub) {
  const draft = await runningDraft(sub.api_id);
  const plan = (draft?.plans || []).find((p) => p.id === sub.plan_id);
  const own = draft?.type === 'ai' && normalizeOverrides(sub.overrides).aiBudget;
  if (own) return { ref: ownBudgetId(sub.id), source: 'own', plan };
  const ref = plan ? aiBudgetRef(sub.api_id, plan, draft.type) : null;
  if (!ref) return null;
  return { ref, source: normalizeAiBudget(plan.aiBudget).mode === 'reference' ? 'reference' : 'plan', plan };
}

// a budget of the gateway, as the people it applies to read it
function summaryOf(b, { ref, source, plan }) {
  const top = b.extensions?.enabled ? b.extensions : null;
  return {
    id: b.id,
    name: b.name,
    source,
    plan_id: plan?.id || null,
    plan_name: plan?.name || null,
    period: b.duration || null,
    limits: { tokens: b.limits?.total_tokens ?? null, usd: b.limits?.total_usd ?? null },
    blocking: b.action_on_exceed?.mode === 'block',
    // the share of a limit spent at which the extension alerts, when it does
    alert_at: b.action_on_exceed?.alert_on_almost_exceed ? b.action_on_exceed.alert_on_almost_exceed_percentage ?? 80 : null,
    per_subscription: b.scope?.partition_by === SUBSCRIPTION_PARTITION,
    top_ups: top ? { max: top.max_per_cycle ?? 1, tokens: top.limits?.total_tokens ?? null, usd: top.limits?.total_usd ?? null } : null,
    ...(ref !== b.id ? { ref } : {}),
  };
}

// what the extension says a subscription consumed: the totals against what it may spend (its top-ups in) —
// nothing left once over it, the last call counted whole —,
// the other kinds it spent on, the top-ups it was given
function consumptionOf(c) {
  const line = (k) => ({ used: Number(c[`consumed_total_${k}`] ?? c[`total_${k}`] ?? 0), allowed: num(c[`allowed_total_${k}`]), remaining: num(c[`allowed_total_${k}`]) === null ? null : Math.max(0, Number(c[`remaining_total_${k}`] ?? 0)) });
  const kinds = KINDS.map((k) => ({ kind: k, tokens: Number(c[`consumed_${k}_${k === 'ocr' ? 'pages' : 'tokens'}`] || 0), usd: Number(c[`consumed_${k}_usd`] || 0) })).filter((k) => k.tokens || k.usd);
  return {
    tokens: line('tokens'),
    usd: line('usd'),
    kinds,
    top_ups: { taken: Number(c.extensions_taken || 0), added: { tokens: num(c.extra_total_tokens), usd: num(c.extra_total_usd) } },
  };
}

// what the calls of a subscription cost since a date, as the product received them: by model, the costliest
// first
async function usageSince(subId, since) {
  const rows = await adb`
    select provider, model, count(*)::int as calls, coalesce(sum(input_tokens), 0)::bigint as input_tokens,
           coalesce(sum(output_tokens), 0)::bigint as output_tokens, coalesce(sum(cost_micro_usd), 0)::bigint as cost
    from ai_usage
    where subscription_id = ${subId} and type = 'LLMUsageAudit' and at >= ${since}
    group by provider, model order by cost desc, calls desc`;
  const models = rows.map((r) => ({ provider: r.provider, model: r.model, calls: r.calls, input_tokens: Number(r.input_tokens), output_tokens: Number(r.output_tokens), usd: Number(r.cost) / 1e6 }));
  const sum = (k) => models.reduce((a, m) => a + m[k], 0);
  return { since, calls: sum('calls'), input_tokens: sum('input_tokens'), output_tokens: sum('output_tokens'), usd: sum('usd'), models };
}

const partitionOf = (sub) => String(sub.id).toLowerCase();

// { budget, period, consumption, usage, actions }: all null for a subscription without a budget; the
// consumption null when the gateway cannot say it for this subscription — a budget the gateway no longer
// has, or one counting its consumers otherwise. forConsumer: what the consumer of the subscription reads
export async function subscriptionBudget(sub, { forConsumer = false } = {}) {
  const none = { budget: null, period: null, consumption: null, usage: null };
  const of = await budgetOf(sub);
  if (!of) return none;
  const entity = await oto.getEntity(DERIVED_PATHS.AiBudget, of.ref).catch(() => null);
  if (!entity) return { ...none, budget: { id: of.ref, source: of.source, missing: true } };
  const budget = summaryOf(entity, of);
  const period = budgetPeriod(entity);
  const usage = period ? await usageSince(sub.id, period.start).catch(() => null) : null;
  const partition = entity.scope?.partition_by;
  // a budget counting its consumers otherwise: what this subscription spent is not apart
  const apart = !partition || partition === SUBSCRIPTION_PARTITION;
  const c = apart ? await otoroshi('GET', `${BUDGET(of.ref)}/consumption${partition ? `?partition=${encodeURIComponent(partitionOf(sub))}` : ''}`).catch(() => null) : null;
  const consumption = c ? consumptionOf(c) : null;
  if (forConsumer) return { budget, period, consumption, usage };
  // what the producer can do to it: on a budget counting this subscription apart only — the counter of a
  // budget shared with others is not this subscription's to reset
  const own = !!partition && apart;
  const taken = consumption?.top_ups.taken || 0;
  return {
    budget,
    period,
    consumption,
    usage,
    actions: {
      reset: own && !!consumption,
      top_up: own && !!budget.top_ups && taken < budget.top_ups.max,
      cancel_top_ups: own && taken > 0 && (consumption.top_ups.added.tokens || consumption.top_ups.added.usd) ? true : false,
    },
  };
}

// the budget of a subscription that counts it apart, or why it cannot be acted on
async function actionable(sub, what) {
  const of = await budgetOf(sub);
  if (!of) throw badRequest(`this subscription has no AI budget to ${what}`);
  const entity = await oto.getEntity(DERIVED_PATHS.AiBudget, of.ref).catch(() => null);
  if (!entity) throw conflict(`the gateway no longer has the AI budget ${of.ref}`);
  if (entity.scope?.partition_by !== SUBSCRIPTION_PARTITION) throw conflict(`the AI budget ${of.ref} does not count this subscription apart: its counter is not this subscription's to ${what}`);
  return { of, entity, q: `?partition=${encodeURIComponent(partitionOf(sub))}` };
}

// what it spent in the current period, back to zero — its top-ups with it
export async function resetSubscriptionBudget(sub) {
  const { of, q } = await actionable(sub, 'reset');
  await otoroshi('POST', `${BUDGET(of.ref)}/consumption/_reset${q}`);
  return { budget: of.ref, reset: true };
}

// one more top-up in the current period, as the budget says what it adds
export async function topUpSubscriptionBudget(sub) {
  const { of, entity, q } = await actionable(sub, 'top up');
  if (!entity.extensions?.enabled) throw conflict(`the AI budget ${of.ref} offers no top-up: its plan, or the subscription's own budget, says what one adds`);
  const r = await otoroshi('POST', `${BUDGET(of.ref)}/consumption/_extend${q}`).catch((e) => {
    throw conflict(e.body?.error_description || e.message);
  });
  return { budget: of.ref, consumption: r?.consumption ? consumptionOf(r.consumption) : null };
}

// the top-ups of the current period taken back: what it may spend is its budget's again
export async function cancelSubscriptionTopUps(sub) {
  const { of, q } = await actionable(sub, 'take its top-ups back');
  await otoroshi('DELETE', `${BUDGET(of.ref)}/consumption/_extend${q}`);
  return { budget: of.ref, cancelled: true };
}

// The budgets of the plans of an AI api, each with the subscriptions closest to it (the most spent of what
// they may spend first), as the gateway counts them in its current period: a budget that counts its
// consumers by subscription only. Read for the figures of the api, never in the request path of a call
export async function apiBudgets(apiId, { subscriptionIds = null, limit = 5 } = {}) {
  const draft = await runningDraft(apiId);
  if (draft?.type !== 'ai') return [];
  const out = [];
  for (const plan of draft.plans || []) {
    const ref = aiBudgetRef(apiId, plan, draft.type);
    if (!ref) continue;
    const entity = await oto.getEntity(DERIVED_PATHS.AiBudget, ref).catch(() => null);
    if (!entity || entity.scope?.partition_by !== SUBSCRIPTION_PARTITION) continue;
    const r = await otoroshi('GET', `${BUDGET(ref)}/partitions?limit=1000`).catch(() => null);
    const counted = (r?.items || []).map((x) => ({ subscription: x.partition, ...consumptionOf(x.consumption || {}) }));
    if (!counted.length) {
      out.push({ id: ref, name: entity.name, plan_id: plan.id, plan_name: plan.name, period: budgetPeriod(entity), partitions: [] });
      continue;
    }
    // the subscriptions of this api (a budget a plan references may count others), named by their application
    const ids = `{${counted.map((x) => x.subscription).join(',')}}`;
    const mine = await db`select s.id, a.name from subscriptions s join applications a on a.id = s.application_id
      where s.api_id = ${apiId} and s.id = any(${ids}::text[])`;
    const names = new Map(mine.map((x) => [x.id, x.name]));
    const share = (x) => Math.max(0, ...[x.tokens.allowed ? x.tokens.used / x.tokens.allowed : null, x.usd.allowed ? x.usd.used / x.usd.allowed : null].filter((v) => v !== null));
    const partitions = counted
      .filter((x) => names.has(x.subscription) && (!subscriptionIds || subscriptionIds.includes(x.subscription)))
      .map((x) => ({ subscription: x.subscription, label: names.get(x.subscription), share: share(x), tokens: x.tokens, usd: x.usd, top_ups: x.top_ups }))
      .sort((a, b) => b.share - a.share)
      .slice(0, limit);
    out.push({ id: ref, name: entity.name, plan_id: plan.id, plan_name: plan.name, period: budgetPeriod(entity), partitions });
  }
  return out;
}
