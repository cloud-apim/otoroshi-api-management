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
