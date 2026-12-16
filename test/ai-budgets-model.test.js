// The AI budget of a plan, without the gateway: what it says, what is wrong with it, the budget the
// product derives from it, the budget its keys name.

import { describe, expect, test } from 'bun:test';
import { aiBudgetKey, aiBudgetProblems, aiBudgetRef, budgetPeriod, budgetSummary, comparableBudget, derivedBudget, normalizeAiBudget, SUBSCRIPTION_PARTITION } from '../server/domain/ai-budgets.js';
import { defaultDraft, defaultPlan, validateDraft } from '../server/domain/model.js';
import { derivedEntities } from '../server/otoroshi/projection.js';
import { plansWithOtherKeys } from '../server/domain/subscription-fields.js';

const api = { id: 'api_1', name: 'Inference', version: '1.0.0', workspace_id: 'ws' };
const plan = (aiBudget) => defaultPlan({ id: 'plan_1', name: 'Gold', status: 'published', auth: { kind: 'apikey' }, aiBudget });

describe('the AI budget of a plan', () => {
  test('none by default; a period, an action, amounts more than zero', () => {
    expect(normalizeAiBudget()).toEqual({ mode: 'none', ref: '', period: 'month', tokens: null, usd: null, action: 'block', topUps: { max: 0, tokens: null, usd: null } });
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
    expect(comparableBudget(b)).toEqual({ enabled: true, duration: { value: 7, unit: 'day' }, limits: { total_tokens: 5000, total_usd: 3 }, partition_by: SUBSCRIPTION_PARTITION, from_key: true, action: 'soft', top_ups: null });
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

  test('its top-ups: none by default, how many a period and what each adds, checked, derived as the extensions of the budget', () => {
    expect(normalizeAiBudget({ mode: 'described', tokens: 10, topUps: { max: 0, tokens: 5 } }).topUps).toEqual({ max: 0, tokens: null, usd: null });
    expect(normalizeAiBudget({ mode: 'described', tokens: 10, topUps: { max: '2.7', tokens: '500' } }).topUps).toEqual({ max: 2, tokens: 500, usd: null });
    expect(aiBudgetProblems(plan({ mode: 'described', tokens: 10, topUps: { max: 1 } }), 'ai')[0]).toContain('adds neither tokens nor dollars');
    expect(aiBudgetProblems(plan({ mode: 'described', tokens: 10, topUps: { max: 1, usd: -2 } }), 'ai')[0]).toContain('more than zero');
    expect(aiBudgetProblems(plan({ mode: 'described', tokens: 10, topUps: { max: 1, usd: 2 } }), 'ai')).toEqual([]);
    const b = derivedBudget(api, plan({ mode: 'described', tokens: 1000, topUps: { max: 2, tokens: 500, usd: 1.5 } }), {});
    expect(b.extensions).toEqual({ enabled: true, max_per_cycle: 2, limits: { total_tokens: 500, total_usd: 1.5 } });
    expect(comparableBudget(b).top_ups).toEqual({ max: 2, tokens: 500, usd: 1.5 });
    expect(derivedBudget(api, plan({ mode: 'described', tokens: 1000 }), {}).extensions).toBeUndefined();
    expect(budgetSummary(plan({ mode: 'described', tokens: 1000, topUps: { max: 1, usd: 2 } })).top_ups).toEqual({ max: 1, tokens: null, usd: 2 });
  });

  test('the period it counts in now: from its start, one duration after the other', () => {
    const day = { start_at: '2020-01-01T00:00:00.000Z', duration: { value: 1, unit: 'day' } };
    expect(budgetPeriod(day, Date.parse('2026-12-16T13:45:00Z'))).toEqual({ start: '2026-12-16T00:00:00.000Z', end: '2026-12-17T00:00:00.000Z' });
    const month = { start_at: '2020-01-01T00:00:00.000Z', duration: { value: 30, unit: 'day' } };
    const p = budgetPeriod(month, Date.parse('2026-12-16T13:45:00Z'));
    expect(Date.parse(p.end) - Date.parse(p.start)).toBe(30 * 86400000);
    expect(Date.parse(p.start) <= Date.parse('2026-12-16T13:45:00Z') && Date.parse('2026-12-16T13:45:00Z') < Date.parse(p.end)).toBe(true);
    expect(budgetPeriod(day, Date.parse('2019-06-01T00:00:00Z'))).toEqual({ start: '2020-01-01T00:00:00.000Z', end: '2020-01-02T00:00:00.000Z' });
    expect(budgetPeriod({ start_at: '2020-01-01T00:00:00.000Z' })).toBe(null);
  });

  test('projected: the budget of a plan that describes one, beside the others derived', () => {
    const d = defaultDraft({ type: 'ai' });
    d.backends[0].ai.providers = ['p'];
    d.plans = [plan({ mode: 'described', tokens: 10 }), { ...plan({ mode: 'reference', ref: 'team' }), id: 'plan_2' }];
    expect(derivedEntities({ api, draft: d }).map((x) => [x.kind, x.id])).toEqual([['AiBudget', 'apim_budget_api_1_plan_1']]);
  });
});
