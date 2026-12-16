// What a subscription has of its own instead of its plan, part by part — replaced as a whole; a part it does not
// have is its plan's:
//   - its access: the models, the tools and scopes, the channels its keys may use (plan-access.js), on its keys;
//   - its rate limit (`rateLimit`) and its daily and monthly quotas (`quota`): the throttling strategy of its keys,
//     written on the subscription (`rate_limiting`), which a gateway that reads it applies to its keys instead of
//     its plan's;
//   - its AI budget (`aiBudget`, an AI inference API): a budget of its own the product derives
//     (`apim_budget_<subscription>`), named by its keys instead of its plan's;
//   - its quotas of tool calls (`toolsQuota`, an MCP server) and of events (`eventsQuota`, an event broker proxy):
//     on its keys (`mcp_tools_quota`, `event_brokers_quota`), read by the quota plugins of the extensions instead of
//     the limits of the plan — which has some, so that its plugin is there to count.
// Pure.

import { accessProblems, accessSummary, effectiveAccess, normalizeAccess, normalizeAccessOverride } from './plan-access.js';
import { AI_BUDGET_PERIODS, normalizeAiBudget, topUpsProblems } from './ai-budgets.js';
import { normalizeEventsQuota, normalizeToolsQuota } from './typed-quotas.js';

const given = (v) => v !== undefined && v !== null && typeof v === 'object';
const whole = (v) => (v === null || v === undefined || v === '' ? null : Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : NaN);

export function normalizeOverrides(input = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const access = normalizeAccessOverride(o.access);
  return {
    ...(Object.keys(access).length ? { access } : {}),
    ...(given(o.rateLimit) ? { rateLimit: { enabled: o.rateLimit.enabled !== false, calls: whole(o.rateLimit.calls), windowMs: whole(o.rateLimit.windowMs) || 1000 } } : {}),
    ...(given(o.quota) ? { quota: { daily: whole(o.quota.daily), monthly: whole(o.quota.monthly) } } : {}),
    ...(given(o.aiBudget) ? { aiBudget: (({ mode, ref, ...b }) => b)(normalizeAiBudget({ ...o.aiBudget, mode: 'described' })) } : {}),
    ...(given(o.toolsQuota) ? { toolsQuota: normalizeToolsQuota(o.toolsQuota) } : {}),
    ...(given(o.eventsQuota) ? { eventsQuota: normalizeEventsQuota(o.eventsQuota) } : {}),
  };
}

const WINDOWS = ['perMinute', 'perDay', 'perMonth'];
const noLimits = (l) => WINDOWS.every((w) => !l?.[w]);
const badLimits = (l) => WINDOWS.some((w) => Number.isNaN(l?.[w]));

// what is wrong with the overrides of a subscription to a plan of an api (its draft that runs)
export function overridesProblems(overrides, draft, plan) {
  const o = normalizeOverrides(overrides);
  const type = draft?.type;
  const out = o.access ? accessProblems(o.access, type, draft, 'its access', { partial: true }) : [];
  if (o.rateLimit && o.rateLimit.enabled && !(o.rateLimit.calls > 0)) out.push('its rate limit is a number of calls, more than zero, over a window');
  if (o.quota && (Number.isNaN(o.quota.daily) || Number.isNaN(o.quota.monthly))) out.push('its quotas are whole numbers, more than zero — empty for none');
  if (o.aiBudget) {
    if (type !== 'ai') out.push('an AI budget is for a subscription to an AI inference API');
    else if (Number.isNaN(o.aiBudget.tokens) || Number.isNaN(o.aiBudget.usd)) out.push('its AI budget is a number of tokens or of dollars, more than zero');
    else if (o.aiBudget.tokens === null && o.aiBudget.usd === null) out.push('its AI budget says neither tokens nor dollars');
    else out.push(...topUpsProblems(o.aiBudget.topUps));
  }
  if (o.toolsQuota) {
    if (type !== 'mcp') out.push('quotas of tool calls are for a subscription to an MCP server');
    else if (badLimits(o.toolsQuota)) out.push('its quotas of tool calls are whole numbers, more than zero — empty for none');
    else if (noLimits(normalizeToolsQuota(plan?.toolsQuota))) out.push('its plan has no quota of tool calls: give it one, its subscriptions may then have their own');
  }
  if (o.eventsQuota) {
    const plans = normalizeEventsQuota(plan?.eventsQuota);
    if (type !== 'events') out.push('quotas of events are for a subscription to an event broker proxy');
    else if (badLimits(o.eventsQuota.published) || badLimits(o.eventsQuota.consumed)) out.push('its quotas of events are whole numbers, more than zero — empty for none');
    else if (noLimits(plans.published) && noLimits(plans.consumed)) out.push('its plan has no quota of events: give it one, its subscriptions may then have their own');
  }
  return out;
}

// the budget of its own a subscription has: its id, named by its keys
export const ownBudgetId = (subId) => `apim_budget_${subId}`;

const windows = (l, prefix = '') => WINDOWS.map((w) => `${prefix}${w.replace('per', 'per_').toLowerCase()}=${l?.[w] || 0}`);

// what its own limits put on its keys: the budget they name, the quotas of the plugins of the extensions
export function limitsMetadata(sub, type) {
  const o = normalizeOverrides(sub?.overrides);
  return {
    ...(o.aiBudget && type === 'ai' ? { ai_budget_ref: ownBudgetId(sub.id) } : {}),
    ...(o.toolsQuota && type === 'mcp' ? { mcp_tools_quota: windows(o.toolsQuota).join(',') } : {}),
    ...(o.eventsQuota && type === 'events' ? { event_brokers_quota: [...windows(o.eventsQuota.published, 'published.'), ...windows(o.eventsQuota.consumed, 'consumed.')].join(',') } : {}),
  };
}

// its rate limit and its quotas — its own, its plan's for the other —: none when it has neither of its own
export function ownLimits(plan, overrides) {
  const o = normalizeOverrides(overrides);
  if (!o.rateLimit && !o.quota) return null;
  return { rateLimit: o.rateLimit || plan?.rateLimit || { enabled: false }, quota: o.quota || plan?.quota || {} };
}

// the AiBudget of its own a subscription has, as the plan's is derived (ai-budgets.js), for it alone
export function ownBudget(sub, api, base, metadata) {
  const b = normalizeOverrides(sub.overrides).aiBudget;
  return {
    ...base,
    id: ownBudgetId(sub.id),
    name: `${api.name} ${api.version} — ${sub.id}`,
    description: `derived by otoroshi-api-management for subscription ${sub.id} of ${api.name} ${api.version}: what it may spend`,
    metadata,
    duration: AI_BUDGET_PERIODS[b.period],
    limits: { ...(b.tokens ? { total_tokens: Math.round(b.tokens) } : {}), ...(b.usd ? { total_usd: b.usd } : {}) },
    action_on_exceed: { ...(base.action_on_exceed || {}), mode: b.action },
  };
}

// the access and the limits of a subscription as the console and the portal show them: its plan's, its own,
// what applies
export function accessView(plan, overrides, type) {
  const o = normalizeOverrides(overrides);
  const own = o.access || {};
  const effective = effectiveAccess(plan?.access, own);
  return { plan: normalizeAccess(plan?.access), own, effective, summary: accessSummary(effective, type) };
}

// the limits of its own, as the portal says those of a plan: only the parts it has
export function ownLimitsSummary(overrides) {
  const o = normalizeOverrides(overrides);
  const pick = (l) => (l && !noLimits(l) ? { per_minute: l.perMinute, per_day: l.perDay, per_month: l.perMonth } : null);
  const out = {};
  if (o.rateLimit) out.rate_limit = o.rateLimit.enabled ? { calls: o.rateLimit.calls, window_ms: o.rateLimit.windowMs } : null;
  if (o.quota) out.quota = { daily: o.quota.daily, monthly: o.quota.monthly };
  if (o.aiBudget) out.ai_budget = { mode: 'described', period: o.aiBudget.period, tokens: o.aiBudget.tokens, usd: o.aiBudget.usd, blocking: o.aiBudget.action === 'block', ...(o.aiBudget.topUps?.max ? { top_ups: o.aiBudget.topUps } : {}) };
  if (o.toolsQuota) out.typed_quota = { tools: pick(o.toolsQuota) };
  if (o.eventsQuota) out.typed_quota = { published: pick(o.eventsQuota.published), consumed: pick(o.eventsQuota.consumed) };
  return Object.keys(out).length ? out : null;
}

// its limits: its plan's, its own parts
export function limitsView(plan, overrides, type) {
  const o = normalizeOverrides(overrides);
  const pick = (k) => (o[k] !== undefined ? o[k] : undefined);
  return {
    plan: {
      rateLimit: plan?.rateLimit || null,
      quota: plan?.quota || null,
      ...(type === 'ai' ? { aiBudget: normalizeAiBudget(plan?.aiBudget) } : {}),
      ...(type === 'mcp' ? { toolsQuota: normalizeToolsQuota(plan?.toolsQuota) } : {}),
      ...(type === 'events' ? { eventsQuota: normalizeEventsQuota(plan?.eventsQuota) } : {}),
    },
    own: Object.fromEntries(['rateLimit', 'quota', 'aiBudget', 'toolsQuota', 'eventsQuota'].filter((k) => pick(k) !== undefined).map((k) => [k, o[k]])),
  };
}
