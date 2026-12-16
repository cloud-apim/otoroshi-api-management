// What a subscription spent of the AI budget of its plan, as the LLM extension counts it: the budget its
// keys name (`ai_budget_ref`), read on the gateway with the partition of the subscription when the budget
// counts its consumers apart that way.

import { DERIVED_PATHS, oto, otoroshi } from './client.js';
import { aiBudgetRef, SUBSCRIPTION_PARTITION } from '../domain/ai-budgets.js';
import { runningDraft } from '../domain/subscription-fields.js';
import { normalizeOverrides, ownBudgetId } from '../domain/subscription-overrides.js';

const CONSUMPTION = (id) => `/api/extensions/cloud-apim/extensions/ai-extension/budgets/${encodeURIComponent(id)}/consumption`;

// a budget of the gateway, as the people it applies to read it
function summaryOf(b) {
  return {
    id: b.id,
    name: b.name,
    period: b.duration || null,
    limits: { tokens: b.limits?.total_tokens ?? null, usd: b.limits?.total_usd ?? null },
    blocking: b.action_on_exceed?.mode === 'block',
    per_subscription: b.scope?.partition_by === SUBSCRIPTION_PARTITION,
  };
}

// { budget, consumption }: none for a plan without one; the consumption null when the gateway cannot say
// it for this subscription — a budget the gateway no longer has, or one counting its consumers otherwise
export async function subscriptionBudget(sub) {
  const draft = await runningDraft(sub.api_id);
  const plan = (draft?.plans || []).find((p) => p.id === sub.plan_id);
  // its own budget, or its plan's
  const own = draft?.type === 'ai' && normalizeOverrides(sub.overrides).aiBudget;
  const ref = own ? ownBudgetId(sub.id) : plan ? aiBudgetRef(sub.api_id, plan, draft.type) : null;
  if (!ref) return { budget: null, consumption: null };
  const budget = await oto.getEntity(DERIVED_PATHS.AiBudget, ref).catch(() => null);
  if (!budget) return { budget: { id: ref, missing: true }, consumption: null };
  const partition = budget.scope?.partition_by;
  if (partition && partition !== SUBSCRIPTION_PARTITION) return { budget: summaryOf(budget), consumption: null };
  const c = await otoroshi('GET', `${CONSUMPTION(ref)}${partition ? `?partition=${encodeURIComponent(String(sub.id).toLowerCase())}` : ''}`).catch(() => null);
  // what was spent of what is allowed, in tokens and in dollars, over the current period
  const consumption = c && {
    tokens: { used: Number(c.consumed_total_tokens ?? c.total_tokens ?? 0), allowed: c.allowed_total_tokens ?? null },
    usd: { used: Number(c.consumed_total_usd ?? c.total_usd ?? 0), allowed: c.allowed_total_usd ?? null },
  };
  return { budget: summaryOf(budget), consumption };
}
