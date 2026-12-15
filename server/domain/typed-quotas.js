// The quotas a plan of an MCP server or of an event broker proxy grants each of its subscriptions, beside its
// quotas of calls. A call of an MCP server is one message of its protocol — initialize, tools/list and
// tools/call alike —, a call of an event broker proxy one publication of a batch or one stream however long
// it lasts: the quotas of calls cannot say how many tools were called nor how many events went through.
//
// The plugins of the extensions count them: `McpToolsQuota` (the LLM extension) the tool calls, which the
// MCP endpoint counts whatever its transport; `EventBrokersQuota` (the Event Brokers extension) the events
// published and consumed, which the plugins of the channels count. A plan projects them among its plugins,
// each subscription counting apart. The windows are a minute, the current day and the current month, in UTC.
// Pure.

import { SUBSCRIPTION_PARTITION } from './ai-budgets.js';

export const TOOLS_QUOTA_PLUGIN = 'cp:otoroshi_plugins.com.cloud.apim.otoroshi.extensions.aigateway.plugins.McpToolsQuota';
export const EVENTS_QUOTA_PLUGIN = 'cp:otoroshi_plugins.com.cloud.apim.otoroshi.extensions.eventbrokers.plugins.EventBrokersQuota';
const WINDOWS = ['perMinute', 'perDay', 'perMonth'];

const count = (v) => (v === null || v === undefined || v === '' ? null : Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : NaN);
const limits = (l = {}) => Object.fromEntries(WINDOWS.map((w) => [w, count(l?.[w])]));
const none = (l) => WINDOWS.every((w) => l[w] === null);
const bad = (l) => WINDOWS.some((w) => Number.isNaN(l[w]));
const json = (l) => ({ per_minute: l.perMinute || 0, per_day: l.perDay || 0, per_month: l.perMonth || 0 });

export const defaultToolsQuota = () => ({ perMinute: null, perDay: null, perMonth: null });
export const defaultEventsQuota = () => ({ published: defaultToolsQuota(), consumed: defaultToolsQuota() });
export const normalizeToolsQuota = (q) => limits(q);
export const normalizeEventsQuota = (q) => ({ published: limits(q?.published), consumed: limits(q?.consumed) });

// what is wrong with the quotas of a plan of an api of a type
export function typedQuotaProblems(plan, type) {
  const at = `plan "${plan.name}"`;
  const tools = normalizeToolsQuota(plan.toolsQuota);
  const events = normalizeEventsQuota(plan.eventsQuota);
  const out = [];
  if (!none(tools) && type !== 'mcp') out.push(`${at}: only the plans of an MCP server have quotas of tool calls`);
  if ((!none(events.published) || !none(events.consumed)) && type !== 'events') out.push(`${at}: only the plans of an event broker proxy have quotas of events`);
  if (bad(tools) || bad(events.published) || bad(events.consumed)) out.push(`${at}: a quota is a whole number, more than zero — empty for none`);
  return out;
}

// the plugin a plan projects for its quotas, each subscription counting apart: none without one
export function typedQuotaPlugin(plan, type) {
  const slot = (plugin, config) => ({ plugin, enabled: true, debug: false, include: [], exclude: [], config, bound_listeners: [] });
  if (type === 'mcp') {
    const q = normalizeToolsQuota(plan.toolsQuota);
    return none(q) || bad(q) ? null : slot(TOOLS_QUOTA_PLUGIN, { partition_by: SUBSCRIPTION_PARTITION, ...json(q) });
  }
  if (type === 'events') {
    const q = normalizeEventsQuota(plan.eventsQuota);
    if ((none(q.published) && none(q.consumed)) || bad(q.published) || bad(q.consumed)) return null;
    return slot(EVENTS_QUOTA_PLUGIN, { partition_by: SUBSCRIPTION_PARTITION, published: json(q.published), consumed: json(q.consumed) });
  }
  return null;
}

// what the portal says of them
export function typedQuotaSummary(plan, type) {
  const pick = (l) => (none(l) ? null : { per_minute: l.perMinute, per_day: l.perDay, per_month: l.perMonth });
  if (type === 'mcp') return pick(normalizeToolsQuota(plan.toolsQuota)) && { tools: pick(normalizeToolsQuota(plan.toolsQuota)) };
  if (type === 'events') {
    const q = normalizeEventsQuota(plan.eventsQuota);
    return pick(q.published) || pick(q.consumed) ? { published: pick(q.published), consumed: pick(q.consumed) } : null;
  }
  return null;
}
