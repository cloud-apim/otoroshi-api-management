// The AI budget of a plan, without the gateway: what it says, what is wrong with it, the budget the
// product derives from it, the budget its keys name.

import { describe, expect, test } from 'bun:test';
import { aiBudgetKey, aiBudgetProblems, aiBudgetRef, budgetSummary, comparableBudget, derivedBudget, normalizeAiBudget, SUBSCRIPTION_PARTITION } from '../server/domain/ai-budgets.js';
import { defaultDraft, defaultPlan, validateDraft } from '../server/domain/model.js';
import { derivedEntities } from '../server/otoroshi/projection.js';
import { plansWithOtherKeys } from '../server/domain/subscription-fields.js';

const api = { id: 'api_1', name: 'Inference', version: '1.0.0', workspace_id: 'ws' };
const plan = (aiBudget) => defaultPlan({ id: 'plan_1', name: 'Gold', status: 'published', auth: { kind: 'apikey' }, aiBudget });

describe('the AI budget of a plan', () => {
  test('none by default; a period, an action, amounts more than zero', () => {
    expect(normalizeAiBudget()).toEqual({ mode: 'none', ref: '', period: 'month', tokens: null, usd: null, action: 'block' });
    expect(normalizeAiBudget({ mode: 'described', period: 'fortnight', tokens: '1000', usd: 0, action: 'soft' })).toMatchObject({ period: 'month', tokens: 1000, action: 'soft' });
    expect(Number.isNaN(normalizeAiBudget({ usd: -1 }).usd)).toBe(true);
  });

  test('what is wrong: an api that is not AI, no amount, no reference', () => {
    expect(aiBudgetProblems(plan({ mode: 'described', tokens: 10 }), 'http')[0]).toContain('only the plans of an AI inference api');
    expect(aiBudgetProblems(plan({ mode: 'described' }), 'ai')[0]).toContain('neither tokens nor dollars');
    expect(aiBudgetProblems(plan({ mode: 'reference' }), 'ai')[0]).toContain('choose the AI budget');
    expect(aiBudgetProblems(plan({ mode: 'described', usd: 2.5 }), 'ai')).toEqual([]);
    const d = defaultDraft({ type: 'ai' });
    d.backends[0].ai.providers = ['p'];
    d.plans = [plan({ mode: 'described' })];
    expect(validateDraft(d).errors.map((e) => e.path)).toContain('plans[0].aiBudget');
  });

  test('derived: counted per subscription, read from the keys that name it, over its period', () => {
    const b = derivedBudget(api, plan({ mode: 'described', tokens: 5000, usd: 3, period: 'week', action: 'soft' }), { owner: 'x' });
    expect(b).toMatchObject({ id: 'apim_budget_api_1_plan_1', enabled: true, duration: { value: 7, unit: 'day' }, limits: { total_tokens: 5000, total_usd: 3 }, action_on_exceed: { mode: 'soft' }, metadata: { owner: 'x' } });
    expect(b.scope).toMatchObject({ extract_from_apikey_meta: true, partition_by: SUBSCRIPTION_PARTITION });
    expect(comparableBudget(b)).toEqual({ enabled: true, duration: { value: 7, unit: 'day' }, limits: { total_tokens: 5000, total_usd: 3 }, partition_by: SUBSCRIPTION_PARTITION, from_key: true, action: 'soft' });
    expect(budgetSummary(plan({ mode: 'described', tokens: 5000, period: 'week' }))).toEqual({ mode: 'described', period: 'week', tokens: 5000, usd: null, blocking: true });
  });

  test('the budget the keys name, and what changes them', () => {
    expect(aiBudgetRef('api_1', plan({ mode: 'described', tokens: 1 }), 'ai')).toBe('apim_budget_api_1_plan_1');
    expect(aiBudgetRef('api_1', plan({ mode: 'reference', ref: 'team_budget' }), 'ai')).toBe('team_budget');
    expect(aiBudgetRef('api_1', plan({ mode: 'described', tokens: 1 }), 'http')).toBe(null);
    expect(aiBudgetKey(plan({ mode: 'described', tokens: 1 }), 'ai')).toBe(aiBudgetKey(plan({ mode: 'described', tokens: 99 }), 'ai'));
    const before = { type: 'ai', plans: [plan({ mode: 'none' })] };
    const after = { type: 'ai', plans: [plan({ mode: 'described', tokens: 1 })] };
    expect(plansWithOtherKeys([], before, [], after)).toEqual(['plan_1']);
    expect(plansWithOtherKeys([], after, [], { type: 'ai', plans: [plan({ mode: 'described', tokens: 2 })] })).toEqual([]);
  });

  test('projected: the budget of a plan that describes one, beside the others derived', () => {
    const d = defaultDraft({ type: 'ai' });
    d.backends[0].ai.providers = ['p'];
    d.plans = [plan({ mode: 'described', tokens: 10 }), { ...plan({ mode: 'reference', ref: 'team' }), id: 'plan_2' }];
    expect(derivedEntities({ api, draft: d }).map((x) => [x.kind, x.id])).toEqual([['AiBudget', 'apim_budget_api_1_plan_1']]);
  });
});
