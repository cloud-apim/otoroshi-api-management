// What an api of an extension did, as its own figures say it — beside its calls, which every api has:
//  - an AI inference proxy: its completions, their tokens, what they cost as the extension prices them
//    (per completion, per thousand tokens, at this pace for a month; the ones it knows no price of), and
//    their environmental footprint as it estimates it (EcoLogits: greenhouse gases — the part of the
//    hardware apart —, energy, water); by model and by subscription (LLMUsageAudit, in ai_usage and its
//    rollups);
//  - an MCP server: its tool calls, their failures and their time, by tool (McpAudit, the ones that call a
//    tool; the other messages of the protocol counted apart);
//  - an event broker proxy: its events published, refused, consumed and acknowledged, the time the broker
//    took to publish them, by channel, by access mode (EventBrokerTrafficReport, in event_rollups).
// By hour over three days at most, by day beyond; by subscription too. For the console (an api, a
// workspace) and for the portal (the subscriptions of a consumer).

import { adb, db } from '../db/index.js';

const HOUR = 3600e3;
const MONTH = 30 * 24 * HOUR;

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
const round = (v, n = 6) => Math.round(v * 10 ** n) / 10 ** n;

// the AI usage of the filter, the rolled up hours and what is not rolled up yet
async function aiRows({ workspaceId, apiId, subscriptionIds, start, end, type }) {
  const [state] = await adb`select last_id from rollup_state where name = 'ai_usage'`;
  const rolled = Number(state?.last_id || 0);
  const where = (col) => adb`workspace_id = ${workspaceId} and ${col} >= ${start} and ${col} < ${end} and type = ${type}
    and (${apiId || null}::text is null or api_id = ${apiId || null})
    and (${subs(subscriptionIds)}::text[] is null or subscription_id = any(${subs(subscriptionIds)}::text[]))`;
  return adb`select hour as at, nullif(api_id, '') as api_id, nullif(subscription_id, '') as subscription_id, nullif(provider, '') as provider,
        nullif(model, '') as model, nullif(tool, '') as tool, events, input_tokens, output_tokens, cost_micro_usd, priced, failed, duration_sum,
        energy_kwh, gwp_kgco2eq, gwp_embodied_kgco2eq, water_l
      from ai_rollups where ${where(adb`hour`)}
    union all
      select at, api_id, subscription_id, provider, model, tool, 1, coalesce(input_tokens, 0), coalesce(output_tokens, 0), coalesce(cost_micro_usd, 0),
        (cost_micro_usd is not null)::int, coalesce(failed, false)::int, coalesce(duration_ms, 0),
        coalesce(energy_kwh, 0), coalesce(gwp_kgco2eq, 0), coalesce(gwp_embodied_kgco2eq, 0), coalesce(water_l, 0)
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

// the subscriptions named by their application — and by their api, when the figures are of several
async function named(workspaceId, list, withApi = false) {
  const ids = list.map((s) => s.key);
  if (!ids.length) return list;
  const rows = await db`select s.id, a.name as application, x.name as api from subscriptions s join applications a on a.id = s.application_id
    join apis x on x.id = s.api_id where s.workspace_id = ${workspaceId} and s.id = any(${`{${ids.join(',')}}`}::text[])`;
  const names = new Map(rows.map((r) => [r.id, withApi ? `${r.application} — ${r.api}` : r.application]));
  // a subscription deleted since its calls: said, not named
  return list.map((s) => (names.has(s.key) ? { ...s, label: names.get(s.key) } : { ...s, label: s.key, deleted: true }));
}

// the figures of the apis of a type, each one named: the figures of a workspace, not of one api
async function byApi(workspaceId, list) {
  const ids = list.map((s) => s.key);
  if (!ids.length) return list;
  const rows = await db`select id, name, version from apis where workspace_id = ${workspaceId} and id = any(${`{${ids.join(',')}}`}::text[])`;
  const names = new Map(rows.map((r) => [r.id, `${r.name} ${r.version}`]));
  // an api deleted since its calls: said, not named
  return list.map((s) => (names.has(s.key) ? { ...s, label: names.get(s.key) } : { ...s, label: s.key, deleted: true }));
}

// ---------------------------------------------------------------- AI

const AI_SUMS = ['events', 'input_tokens', 'output_tokens', 'cost_micro_usd', 'priced', 'failed', 'duration_sum', 'energy_kwh', 'gwp_kgco2eq', 'gwp_embodied_kgco2eq', 'water_l'];
const addAi = (a, r) => {
  for (const k of AI_SUMS) a[k] = (a[k] || 0) + Number(r[k]);
};

// what a sum says: its spend and its ratios — per completion priced, per thousand tokens —, its footprint
function aiFigures(a) {
  const tokens = (a.input_tokens || 0) + (a.output_tokens || 0);
  const cost = (a.cost_micro_usd || 0) / 1e6;
  return {
    ...(a.key !== undefined ? { key: a.key } : {}),
    calls: a.events || 0,
    failed: a.failed || 0,
    input_tokens: a.input_tokens || 0,
    output_tokens: a.output_tokens || 0,
    tokens,
    cost_usd: round(cost),
    priced: a.priced || 0,
    cost_per_call_usd: a.priced ? round(cost / a.priced, 8) : null,
    cost_per_1k_tokens_usd: tokens && a.priced ? round((cost * 1000) / tokens, 8) : null,
    avg_ms: a.events ? Math.round((a.duration_sum || 0) / a.events) : null,
    energy_kwh: a.energy_kwh || 0,
    gwp_kgco2eq: a.gwp_kgco2eq || 0,
    gwp_embodied_kgco2eq: a.gwp_embodied_kgco2eq || 0,
    water_l: a.water_l || 0,
    gwp_per_1k_tokens_g: tokens ? round(((a.gwp_kgco2eq || 0) * 1e6) / tokens, 6) : null,
  };
}
const bySpend = (a, b) => b.cost_usd - a.cost_usd || b.tokens - a.tokens;

async function aiUsage(input, { start, end, unit, buckets }) {
  const rows = await aiRows({ ...input, start, end, type: 'LLMUsageAudit' });
  const sum = {};
  rows.forEach((r) => addAi(sum, r));
  const totals = aiFigures(sum);
  return {
    totals: {
      ...totals,
      unpriced: totals.calls - totals.priced,
      // the spend at the pace of the range, for 30 days
      projected_month_usd: round((totals.cost_usd * MONTH) / Math.max(1, end - start), 4),
    },
    series: fill(
      by(rows, (r) => trunc(r.at, unit), addAi).map((x) => ({
        t: x.key,
        calls: x.events,
        failed: x.failed,
        input_tokens: x.input_tokens,
        output_tokens: x.output_tokens,
        cost_usd: round(x.cost_micro_usd / 1e6),
        // the emissions of the use of the model, and of the making of its hardware
        gwp_usage_g: round((x.gwp_kgco2eq - x.gwp_embodied_kgco2eq) * 1000),
        gwp_embodied_g: round(x.gwp_embodied_kgco2eq * 1000),
      })),
      buckets,
      { calls: 0, failed: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, gwp_usage_g: 0, gwp_embodied_g: 0 }
    ),
    byModel: by(rows, (r) => `${r.provider || '—'} / ${r.model || '—'}`, addAi)
      .map(aiFigures)
      .sort(bySpend),
    bySubscription: (await named(input.workspaceId, by(rows, (r) => r.subscription_id, addAi).map(aiFigures), !input.apiId)).sort(bySpend),
    ...(input.apiId ? {} : { byApi: (await byApi(input.workspaceId, by(rows, (r) => r.api_id, addAi).map(aiFigures))).sort(bySpend) }),
  };
}

// ---------------------------------------------------------------- MCP

async function mcpUsage(input, { start, end, unit, buckets }) {
  const all = await aiRows({ ...input, start, end, type: 'McpAudit' });
  // an MCP audit that names a tool is a tool call; the others are the rest of the protocol
  const rows = all.filter((r) => r.tool);
  const add = (a, r) => {
    a.tool_calls = (a.tool_calls || 0) + Number(r.events);
    a.failed = (a.failed || 0) + Number(r.failed);
    a.duration_sum = (a.duration_sum || 0) + Number(r.duration_sum);
  };
  const figures = ({ duration_sum = 0, ...a }) => ({ ...a, failure_rate: a.tool_calls ? a.failed / a.tool_calls : 0, avg_ms: a.tool_calls ? Math.round(duration_sum / a.tool_calls) : null });
  const sum = { tool_calls: 0, failed: 0, duration_sum: 0 };
  rows.forEach((r) => add(sum, r));
  return {
    totals: { ...figures(sum), messages: all.reduce((n, r) => n + Number(r.events), 0), tools: new Set(rows.map((r) => r.tool)).size },
    series: fill(
      by(rows, (r) => trunc(r.at, unit), add).map((x) => ({ t: x.key, tool_calls: x.tool_calls, failed: x.failed })),
      buckets,
      { tool_calls: 0, failed: 0 }
    ),
    byTool: by(rows, (r) => r.tool, add)
      .map(figures)
      .sort((a, b) => b.tool_calls - a.tool_calls),
    bySubscription: (await named(input.workspaceId, by(rows, (r) => r.subscription_id, add).map(figures), !input.apiId)).sort((a, b) => b.tool_calls - a.tool_calls),
    ...(input.apiId
      ? {}
      : {
          byApi: (await byApi(input.workspaceId, by(rows, (r) => r.api_id, add).map(figures))).sort((a, b) => b.tool_calls - a.tool_calls),
        }),
  };
}

// ---------------------------------------------------------------- events

const EVENT_SUMS = ['published', 'publish_failed', 'consumed', 'acked', 'bytes_in', 'bytes_out', 'publish_batches', 'publish_ms_sum', 'subscriptions_opened'];

async function eventsUsage({ workspaceId, apiId, subscriptionIds }, { start, end, unit, buckets }) {
  const rows = await adb`select hour as at, nullif(api_id, '') as api_id, nullif(subscription_id, '') as subscription_id, channel, access, published, publish_failed, consumed, acked,
      bytes_in, bytes_out, publish_batches, publish_ms_sum, publish_ms_max, subscriptions_opened
    from event_rollups where workspace_id = ${workspaceId} and hour >= ${new Date(Math.floor(start.getTime() / HOUR) * HOUR)} and hour < ${end}
      and (${apiId || null}::text is null or api_id = ${apiId || null})
      and (${subs(subscriptionIds)}::text[] is null or subscription_id = any(${subs(subscriptionIds)}::text[]))`;
  const add = (a, r) => {
    for (const k of EVENT_SUMS) a[k] = (a[k] || 0) + Number(r[k]);
    a.publish_ms_max = Math.max(a.publish_ms_max || 0, Number(r.publish_ms_max));
  };
  // the failure rate of the publications, the time the broker took for a batch
  const figures = ({ publish_ms_sum, ...a }) => ({
    ...a,
    failure_rate: a.published + a.publish_failed ? a.publish_failed / (a.published + a.publish_failed) : 0,
    publish_avg_ms: a.publish_batches ? Math.round(publish_ms_sum / a.publish_batches) : null,
  });
  const sum = { ...Object.fromEntries(EVENT_SUMS.map((k) => [k, 0])), publish_ms_max: 0 };
  rows.forEach((r) => add(sum, r));
  const rank = (a, b) => b.published + b.consumed - (a.published + a.consumed);
  return {
    totals: figures(sum),
    series: fill(
      by(rows, (r) => trunc(r.at, unit), add).map((x) => ({ t: x.key, published: x.published, publish_failed: x.publish_failed, consumed: x.consumed })),
      buckets,
      { published: 0, publish_failed: 0, consumed: 0 }
    ),
    byChannel: by(rows, (r) => r.channel || '—', add)
      .map(figures)
      .sort(rank),
    byAccess: by(rows, (r) => r.access || '—', add)
      .map(figures)
      .sort(rank),
    bySubscription: (await named(workspaceId, by(rows, (r) => r.subscription_id, add).map(figures), !apiId)).sort(rank),
    ...(apiId ? {} : { byApi: (await byApi(workspaceId, by(rows, (r) => r.api_id, add).map(figures))).sort(rank) }),
  };
}

// the figures of an AI api without what its calls cost: for a portal that does not show the spend to the
// consumers — their tokens and their footprint stay
const SPEND = ['cost_usd', 'priced', 'unpriced', 'cost_per_call_usd', 'cost_per_1k_tokens_usd', 'projected_month_usd'];
export function withoutSpend(d) {
  if (d.type !== 'ai') return d;
  const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !SPEND.includes(k)));
  return { ...d, spend: false, totals: strip(d.totals), series: d.series.map(strip), byModel: d.byModel.map(strip), bySubscription: d.bySubscription.map(strip), ...(d.byApi ? { byApi: d.byApi.map(strip) } : {}) };
}

export async function typedUsage({ workspaceId, apiId = null, type, subscriptionIds = null, from, to }) {
  const { start, end, unit } = rangeOf({ from, to });
  const ctx = { start, end, unit, buckets: bucketsOf(start, end, unit) };
  const range = { from: start.toISOString(), to: end.toISOString(), bucket: unit };
  const input = { workspaceId, apiId, subscriptionIds };
  if (type === 'ai') return { type, range, spend: true, ...(await aiUsage(input, ctx)) };
  if (type === 'mcp') return { type, range, ...(await mcpUsage(input, ctx)) };
  if (type === 'events') return { type, range, ...(await eventsUsage(input, ctx)) };
  return { type, range, totals: {}, series: [] };
}
