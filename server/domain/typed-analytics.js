// What an api of an extension did, as its own figures say it — beside its calls, which every api has:
//  - an AI inference proxy: its completions, their tokens and their cost, by model and by provider
//    (LLMUsageAudit, in ai_usage and its rollups);
//  - an MCP server: its tool calls, by tool (McpAudit, the ones that call a tool);
//  - an event broker proxy: its events published and consumed, by channel (EventBrokerTrafficReport, in
//    event_rollups).
// By hour over three days at most, by day beyond; by subscription too. For the console (an api, a
// workspace) and for the portal (the subscriptions of a consumer).

import { adb, db } from '../db/index.js';

const HOUR = 3600e3;

function rangeOf({ from, to }) {
  const end = to ? new Date(to) : new Date();
  const start = from ? new Date(from) : new Date(end.getTime() - 24 * HOUR);
  const unit = end - start > 3 * 24 * HOUR ? 'day' : 'hour';
  return { start, end, unit };
}

// every bucket of the range, empty ones included
function bucketsOf(start, end, unit) {
  const step = unit === 'day' ? 24 * HOUR : HOUR;
  const first = Math.floor(start.getTime() / step) * step;
  const out = [];
  for (let t = first; t <= end.getTime(); t += step) out.push(new Date(t).toISOString());
  return out;
}

const fill = (rows, buckets, zero) => {
  const by = new Map(rows.map((r) => [new Date(r.t).toISOString(), r]));
  return buckets.map((t) => ({ ...zero, ...(by.get(t) || {}), t }));
};

const subs = (ids) => (ids ? `{${ids.join(',')}}` : null);

// the AI usage of the filter, the rolled up hours and what is not rolled up yet
async function aiRows({ workspaceId, apiId, subscriptionIds, start, end, type }) {
  const [state] = await adb`select last_id from rollup_state where name = 'ai_usage'`;
  const rolled = Number(state?.last_id || 0);
  const where = (col) => adb`workspace_id = ${workspaceId} and ${col} >= ${start} and ${col} < ${end} and type = ${type}
    and (${apiId || null}::text is null or api_id = ${apiId || null})
    and (${subs(subscriptionIds)}::text[] is null or subscription_id = any(${subs(subscriptionIds)}::text[]))`;
  return adb`select hour as at, nullif(api_id, '') as api_id, nullif(subscription_id, '') as subscription_id, nullif(provider, '') as provider,
        nullif(model, '') as model, nullif(tool, '') as tool, events, input_tokens, output_tokens, cost_micro_usd
      from ai_rollups where ${where(adb`hour`)}
    union all
      select at, api_id, subscription_id, provider, model, tool, 1, coalesce(input_tokens, 0), coalesce(output_tokens, 0), coalesce(cost_micro_usd, 0)
      from ai_usage where id > ${rolled} and ${where(adb`at`)}`;
}

const trunc = (d, unit) => {
  const step = unit === 'day' ? 24 * HOUR : HOUR;
  return new Date(Math.floor(new Date(d).getTime() / step) * step).toISOString();
};

// sums of rows by a key
function by(rows, key, sum) {
  const out = new Map();
  for (const r of rows) {
    const k = key(r);
    if (k === null || k === undefined) continue;
    const acc = out.get(k) || { key: k };
    sum(acc, r);
    out.set(k, acc);
  }
  return [...out.values()];
}

// the names of the subscriptions: their application and their plan
async function labels(workspaceId, ids) {
  if (!ids.length) return new Map();
  const rows = await db`select s.id, s.plan_id, a.name as application from subscriptions s join applications a on a.id = s.application_id
    where s.workspace_id = ${workspaceId} and s.id = any(${`{${ids.join(',')}}`}::text[])`;
  return new Map(rows.map((r) => [r.id, r.application]));
}

export async function typedUsage({ workspaceId, apiId = null, type, subscriptionIds = null, from, to }) {
  const { start, end, unit } = rangeOf({ from, to });
  const buckets = bucketsOf(start, end, unit);
  const range = { from: start.toISOString(), to: end.toISOString(), bucket: unit };
  if (type === 'ai') {
    const rows = await aiRows({ workspaceId, apiId, subscriptionIds, start, end, type: 'LLMUsageAudit' });
    const add = (a, r) => {
      a.calls = (a.calls || 0) + Number(r.events);
      a.input_tokens = (a.input_tokens || 0) + Number(r.input_tokens);
      a.output_tokens = (a.output_tokens || 0) + Number(r.output_tokens);
      a.cost_usd = (a.cost_usd || 0) + Number(r.cost_micro_usd) / 1e6;
    };
    const totals = {};
    rows.forEach((r) => add(totals, r));
    const bySub = by(rows, (r) => r.subscription_id, add);
    const names = await labels(workspaceId, bySub.map((s) => s.key));
    return {
      type,
      range,
      totals: { calls: totals.calls || 0, input_tokens: totals.input_tokens || 0, output_tokens: totals.output_tokens || 0, cost_usd: totals.cost_usd || 0 },
      series: fill(by(rows, (r) => trunc(r.at, unit), add).map((x) => ({ ...x, t: x.key })), buckets, { calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0 }),
      byModel: by(rows, (r) => `${r.provider || '—'} / ${r.model || '—'}`, add).sort((a, b) => b.input_tokens + b.output_tokens - (a.input_tokens + a.output_tokens)),
      bySubscription: bySub.map((s) => ({ ...s, label: names.get(s.key) || s.key })).sort((a, b) => b.input_tokens + b.output_tokens - (a.input_tokens + a.output_tokens)),
    };
  }
  if (type === 'mcp') {
    // an MCP audit that names a tool is a tool call; the others are the rest of the protocol
    const rows = (await aiRows({ workspaceId, apiId, subscriptionIds, start, end, type: 'McpAudit' })).filter((r) => r.tool);
    const add = (a, r) => (a.tool_calls = (a.tool_calls || 0) + Number(r.events));
    const bySub = by(rows, (r) => r.subscription_id, add);
    const names = await labels(workspaceId, bySub.map((s) => s.key));
    return {
      type,
      range,
      totals: { tool_calls: rows.reduce((n, r) => n + Number(r.events), 0), tools: new Set(rows.map((r) => r.tool)).size },
      series: fill(by(rows, (r) => trunc(r.at, unit), add).map((x) => ({ ...x, t: x.key })), buckets, { tool_calls: 0 }),
      byTool: by(rows, (r) => r.tool, add).sort((a, b) => b.tool_calls - a.tool_calls),
      bySubscription: bySub.map((s) => ({ ...s, label: names.get(s.key) || s.key })).sort((a, b) => b.tool_calls - a.tool_calls),
    };
  }
  if (type === 'events') {
    const rows = await adb`select hour as at, nullif(subscription_id, '') as subscription_id, channel, published, publish_failed, consumed, bytes_in, bytes_out
      from event_rollups where workspace_id = ${workspaceId} and hour >= ${new Date(Math.floor(start.getTime() / HOUR) * HOUR)} and hour < ${end}
        and (${apiId || null}::text is null or api_id = ${apiId || null})
        and (${subs(subscriptionIds)}::text[] is null or subscription_id = any(${subs(subscriptionIds)}::text[]))`;
    const add = (a, r) => {
      a.published = (a.published || 0) + Number(r.published);
      a.publish_failed = (a.publish_failed || 0) + Number(r.publish_failed);
      a.consumed = (a.consumed || 0) + Number(r.consumed);
      a.bytes_in = (a.bytes_in || 0) + Number(r.bytes_in);
      a.bytes_out = (a.bytes_out || 0) + Number(r.bytes_out);
    };
    const totals = {};
    rows.forEach((r) => add(totals, r));
    const bySub = by(rows, (r) => r.subscription_id, add);
    const names = await labels(workspaceId, bySub.map((s) => s.key));
    return {
      type,
      range,
      totals: { published: totals.published || 0, publish_failed: totals.publish_failed || 0, consumed: totals.consumed || 0, bytes_in: totals.bytes_in || 0, bytes_out: totals.bytes_out || 0 },
      series: fill(by(rows, (r) => trunc(r.at, unit), add).map((x) => ({ ...x, t: x.key })), buckets, { published: 0, publish_failed: 0, consumed: 0 }),
      byChannel: by(rows, (r) => r.channel || '—', add).sort((a, b) => b.published + b.consumed - (a.published + a.consumed)),
      bySubscription: bySub.map((s) => ({ ...s, label: names.get(s.key) || s.key })).sort((a, b) => b.published + b.consumed - (a.published + a.consumed)),
    };
  }
  return { type, range, totals: {}, series: [] };
}
