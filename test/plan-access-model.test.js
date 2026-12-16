// The finer access of the plans of the APIs of the extensions, and of a subscription that has its own, without the
// gateway: what is valid, the metadata of the keys it writes, what a subscription's own parts change.

import { describe, expect, test } from 'bun:test';
import { defaultDraft, defaultPlan, normalizeDraft, validateDraft } from '../server/domain/model.js';
import { accessMetadata, accessProblems, accessSummary, effectiveAccess, exactPattern, normalizeAccess } from '../server/domain/plan-access.js';
import { accessView, normalizeOverrides, overridesProblems } from '../server/domain/subscription-overrides.js';
import { reservedKeyName } from '../server/domain/field-rules.js';

const eventsDraft = () => {
  const d = defaultDraft({ type: 'events', domain: 'e.oto.tools' });
  d.backends[0].events.channels = [
    { name: 'orders', connection: 'c', operations: ['publish', 'subscribe'] },
    { name: 'refunds', connection: 'c', operations: ['subscribe'] },
  ];
  d.plans = [defaultPlan({ name: 'Default', status: 'published' })];
  return normalizeDraft(d);
};
const errorsOf = (d) => validateDraft(d).errors.map((e) => e.message).join(' | ');

describe('the access of a plan', () => {
  test('every model, tool and channel by default: nothing on the keys', () => {
    const plan = normalizeDraft({ ...defaultDraft({ type: 'ai' }), plans: [defaultPlan()] }).plans[0];
    expect(plan.access).toEqual(normalizeAccess({}));
    for (const type of ['ai', 'mcp', 'events', 'http']) expect(accessMetadata(plan.access, type)).toEqual({});
  });

  test('the models of an AI inference API: selected, matched exactly; or rules, allowed and blocked', () => {
    expect(accessMetadata({ models: { mode: 'selected', selected: ['gpt-4o', 'openai/gpt-4o-mini'] } }, 'ai')).toEqual({ ai_models_include: 'gpt-4o,openai/gpt-4o-mini' });
    expect(exactPattern('a.b*c')).toBe('a\\.b\\*c');
    expect(accessMetadata({ models: { mode: 'rules', include: ['gpt-4o.*'], exclude: ['.*-preview'] } }, 'ai')).toEqual({ ai_models_include: 'gpt-4o.*', ai_models_exclude: '.*-preview' });
    // a part of another type writes nothing
    expect(accessMetadata({ models: { mode: 'selected', selected: ['x'] } }, 'events')).toEqual({});
  });

  test('the tools and scopes of an MCP server', () => {
    expect(accessMetadata({ tools: { mode: 'selected', selected: ['search', 'get.item'] }, scopes: ['bookings', 'read'] }, 'mcp')).toEqual({ mcp_tools_include: 'search,get\\.item', mcp_scopes: 'bookings,read' });
    expect(accessMetadata({ tools: { mode: 'rules', exclude: ['delete_.*'] } }, 'mcp')).toEqual({ mcp_tools_exclude: 'delete_.*' });
  });

  test('the channels of an event broker proxy: operations, or rules', () => {
    expect(accessMetadata({ channels: { mode: 'selected', selected: ['orders:publish', 'refunds:subscribe'] } }, 'events')).toEqual({ event_brokers_scopes: 'orders:publish,refunds:subscribe' });
    expect(accessMetadata({ channels: { mode: 'rules', rules: ['eu-*:subscribe', 'orders'] } }, 'events')).toEqual({ event_brokers_scopes: 'eu-*:subscribe,orders' });
  });

  test('what is wrong: an empty selection, a bad rule, a channel or an operation the API does not have, a part of another type', () => {
    const d = eventsDraft();
    d.plans[0].access = { channels: { mode: 'selected', selected: ['orders:request', 'nope:publish', 'refunds:publish'] }, models: { mode: 'selected', selected: ['x'] } };
    const errors = errorsOf(d);
    expect(errors).toContain('orders:request: the channel orders does not offer request');
    expect(errors).toContain('nope:publish: not a channel and an operation of this API');
    expect(errors).toContain('refunds:publish: the channel refunds does not offer publish');
    expect(errors).toContain('models are chosen for an AI inference API only');
    expect(accessProblems({ models: { mode: 'selected', selected: [] } }, 'ai', null, 'p')).toEqual(['p: choose at least one model, or every model']);
    expect(accessProblems({ models: { mode: 'rules', include: ['(unclosed', 'a,b'] } }, 'ai', null, 'p')).toEqual(['p: (unclosed: not a regular expression', 'p: a,b: no comma in a rule']);
    expect(accessProblems({ channels: { mode: 'rules', rules: ['orders:delete', 'a b'] } }, 'events', d, 'p')).toHaveLength(2);
    expect(accessProblems({ scopes: ['ok', 'not ok'] }, 'mcp', null, 'p')).toEqual(['p: not ok: a scope has no space nor comma']);
    const ok = eventsDraft();
    ok.plans[0].access = { channels: { mode: 'selected', selected: ['orders:publish'] } };
    expect(validateDraft(ok).errors).toEqual([]);
  });

  test('what the portal says: only what it restricts', () => {
    expect(accessSummary({}, 'ai')).toEqual({});
    expect(accessSummary({ models: { mode: 'selected', selected: ['m'] } }, 'ai')).toEqual({ models: { selected: ['m'] } });
    expect(accessSummary({ tools: { mode: 'rules', include: ['a'] }, scopes: ['s'] }, 'mcp')).toEqual({ tools: { include: ['a'], exclude: [] }, scopes: ['s'] });
  });

  test('the names of the keys the product writes are no field of a workspace', () => {
    for (const n of ['ai_models_include', 'mcp_scopes', 'event_brokers_scopes', 'mcp_tools_quota', 'ai_budget_ref']) expect(reservedKeyName(n)).toBe(true);
  });
});

describe('a subscription with its own access', () => {
  const plan = { access: { channels: { mode: 'selected', selected: ['orders:subscribe'] } } };

  test('its own parts, its plan’s for the others', () => {
    expect(effectiveAccess(plan.access, {}).channels.selected).toEqual(['orders:subscribe']);
    expect(effectiveAccess(plan.access, { channels: { mode: 'all' } }).channels.mode).toBe('all');
    const view = accessView(plan, { access: { channels: { mode: 'selected', selected: ['orders:publish'] } } }, 'events');
    expect(view.summary).toEqual({ channels: { selected: ['orders:publish'] } });
    expect(Object.keys(view.own)).toEqual(['channels']);
  });

  test('only the parts given are its own; checked against its API', () => {
    expect(normalizeOverrides({})).toEqual({});
    expect(normalizeOverrides({ access: { scopes: ['a'] } })).toEqual({ access: { scopes: ['a'] } });
    expect(overridesProblems({ access: { channels: { mode: 'selected', selected: ['nope:publish'] } } }, eventsDraft())).toEqual(['its access: nope:publish: not a channel and an operation of this API']);
    expect(overridesProblems({ access: { channels: { mode: 'all' } } }, eventsDraft())).toEqual([]);
  });
});

describe('a subscription with its own limits', () => {
  const plan = { rateLimit: { enabled: true, calls: 10, windowMs: 1000 }, quota: { daily: 100, monthly: null }, toolsQuota: { perDay: 50 }, eventsQuota: { published: { perDay: 10 } } };

  test('its rate limit and quotas: its own, its plan’s for the other, on the subscription', async () => {
    const { ownLimits } = await import('../server/domain/subscription-overrides.js');
    const { rateLimitingFor } = await import('../server/otoroshi/projection.js');
    expect(ownLimits(plan, {})).toBeNull();
    expect(ownLimits(plan, { rateLimit: { calls: 2, windowMs: 60000 } })).toEqual({ rateLimit: { enabled: true, calls: 2, windowMs: 60000 }, quota: plan.quota });
    expect(rateLimitingFor(ownLimits(plan, { quota: { daily: 5 } })).strategy).toMatchObject({ windowDurationMs: 1000, quota: { window: 10, daily: 5 } });
  });

  test('its quotas of tool calls and of events, and its AI budget, on its keys', async () => {
    const { limitsMetadata, ownBudgetId } = await import('../server/domain/subscription-overrides.js');
    expect(limitsMetadata({ id: 'sub_1', overrides: { toolsQuota: { perMinute: 5 } } }, 'mcp')).toEqual({ mcp_tools_quota: 'per_minute=5,per_day=0,per_month=0' });
    expect(limitsMetadata({ id: 'sub_1', overrides: { eventsQuota: { published: { perDay: 3 }, consumed: { perMonth: 9 } } } }, 'events')).toEqual({
      event_brokers_quota: 'published.per_minute=0,published.per_day=3,published.per_month=0,consumed.per_minute=0,consumed.per_day=0,consumed.per_month=9',
    });
    expect(limitsMetadata({ id: 'sub_1', overrides: { aiBudget: { usd: 5, period: 'day' } } }, 'ai')).toEqual({ ai_budget_ref: ownBudgetId('sub_1') });
    // a part of another type writes nothing
    expect(limitsMetadata({ id: 'sub_1', overrides: { aiBudget: { usd: 5 } } }, 'events')).toEqual({});
  });

  test('what is wrong: a part of another type, a plan without the quota its plugin counts, bad numbers', () => {
    const ai = normalizeDraft({ ...defaultDraft({ type: 'ai' }), plans: [defaultPlan()] });
    expect(overridesProblems({ toolsQuota: { perDay: 5 } }, ai, ai.plans[0])).toEqual(['quotas of tool calls are for a subscription to an MCP server']);
    expect(overridesProblems({ aiBudget: {} }, ai, ai.plans[0])).toEqual(['its AI budget says neither tokens nor dollars']);
    expect(overridesProblems({ rateLimit: { calls: 0 } }, ai, ai.plans[0])).toEqual(['its rate limit is a number of calls, more than zero, over a window']);
    const mcp = normalizeDraft({ ...defaultDraft({ type: 'mcp' }), plans: [defaultPlan()] });
    expect(overridesProblems({ toolsQuota: { perDay: 5 } }, mcp, mcp.plans[0])).toEqual(['its plan has no quota of tool calls: give it one, its subscriptions may then have their own']);
    expect(overridesProblems({ toolsQuota: { perDay: 5 } }, mcp, { ...mcp.plans[0], toolsQuota: { perDay: 50 } })).toEqual([]);
  });

  test('its own AI budget: derived for it alone; what the portal says of its limits', async () => {
    const { ownBudget, ownLimitsSummary } = await import('../server/domain/subscription-overrides.js');
    const { derivedBudget } = await import('../server/domain/ai-budgets.js');
    const sub = { id: 'sub_1', overrides: { aiBudget: { usd: 5, period: 'week', action: 'soft' } } };
    const api = { id: 'api_1', name: 'A', version: '1.0.0' };
    const b = ownBudget(sub, api, derivedBudget(api, { id: 'p', name: 'P', aiBudget: { mode: 'described', usd: 5 } }, {}), { apim_subscription_id: 'sub_1' });
    expect(b).toMatchObject({ id: 'apim_budget_sub_1', limits: { total_usd: 5 }, duration: { value: 7, unit: 'day' }, action_on_exceed: { mode: 'soft' }, metadata: { apim_subscription_id: 'sub_1' } });
    expect(ownLimitsSummary({})).toBeNull();
    expect(ownLimitsSummary({ rateLimit: { calls: 2, windowMs: 60000 }, aiBudget: { tokens: 10 } })).toEqual({
      rate_limit: { calls: 2, window_ms: 60000 },
      ai_budget: { mode: 'described', period: 'month', tokens: 10, usd: null, blocking: true },
    });
  });
});
