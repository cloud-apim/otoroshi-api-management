// What an api of an extension did, as its own figures say it — beside its calls, which every api has:
//  - an AI inference proxy: its completions, their tokens — in, out, reasoning, read from the cache of the
//    provider —, what they cost as the extension prices them (per completion, per thousand tokens, at this
//    pace for a month; the ones it knows no price of), their time (percentiles), their failures and why their
//    answers ended (cut by a content filter, by the length), and their environmental footprint as it
//    estimates it (EcoLogits: greenhouse gases — the part of the hardware apart —, energy, water); by model,
//    by what was called (chat, embeddings…), by subscription, by api (LLMUsageAudit, in ai_usage and its
//    rollups);
//  - an MCP server: its messages — the methods of the protocol —, its tool calls, their failures (the
//    protocol's or the tool's) and their time (percentiles), by tool, by client (Claude, ChatGPT, Cursor…),
//    by subscription, by api (McpAudit);
//  - an event broker proxy: its events published, refused, consumed and acknowledged, the time the broker
//    took to publish them, the subscriptions open, by channel, access mode, broker, topic, type and content
//    type of event, node, subscription, api (EventBrokerTrafficReport, in event_rollups); the changes of state
//    of its brokers (EventBrokerConnectionEvent, in broker_states).
// Each with its totals of the period before, of the same length, and what moved most since. By hour over
// three days at most, by day beyond. For the console (an api, a workspace) and for the portal (the
// subscriptions of a consumer).

import { adb, db } from '../db/index.js';
import { DURATION_BOUNDS, percentile } from './retention.js';

const HOUR = 3600e3;
const MONTH = 30 * 24 * HOUR;
const BOUNDS = `{${DURATION_BOUNDS.join(',')}}`;
// the series of a dimension over time: its most important values, the others together
const TOP_SERIES = 6;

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
const ratio = (a, b) => (b ? a / b : 0);

// a histogram of durations { bucket: count } added to another
const mergeHist = (into, h) => {
  for (const [b, n] of Object.entries(h || {})) into[b] = (into[b] || 0) + Number(n);
  return into;
};
// its percentiles, none without a call counted in it (the hours rolled up before the histograms have none)
const pcts = (h) => (Object.values(h || {}).some((n) => Number(n) > 0) ? { p50: Math.round(percentile(h, 0.5)), p95: Math.round(percentile(h, 0.95)), p99: Math.round(percentile(h, 0.99)) } : { p50: null, p95: null, p99: null });

// the AI usage of the filter, the rolled up hours and what is not rolled up yet
async function aiRows({ workspaceId, apiId, subscriptionIds, start, end, type }) {
  const [state] = await adb`select last_id from rollup_state where name = 'ai_usage'`;
  const rolled = Number(state?.last_id || 0);
  const where = (col) => adb`workspace_id = ${workspaceId} and ${col} >= ${start} and ${col} < ${end} and type = ${type}
    and (${apiId || null}::text is null or api_id = ${apiId || null})
    and (${subs(subscriptionIds)}::text[] is null or subscription_id = any(${subs(subscriptionIds)}::text[]))`;
  return adb`select hour as at, nullif(api_id, '') as api_id, nullif(subscription_id, '') as subscription_id, nullif(provider, '') as provider,
        nullif(model, '') as model, nullif(tool, '') as tool, nullif(method, '') as method, nullif(client, '') as client, nullif(endpoint, '') as endpoint,
        events, input_tokens, output_tokens, cost_micro_usd, priced, failed, duration_sum,
        energy_kwh, gwp_kgco2eq, gwp_embodied_kgco2eq, water_l, cached_tokens, reasoning_tokens, filtered, truncated, protocol_errors, durations
      from ai_rollups where ${where(adb`hour`)}
    union all
      select at, api_id, subscription_id, provider, model, tool, method, client, endpoint, 1, coalesce(input_tokens, 0), coalesce(output_tokens, 0), coalesce(cost_micro_usd, 0),
        (cost_micro_usd is not null)::int, coalesce(failed, false)::int, coalesce(duration_ms, 0),
        coalesce(energy_kwh, 0), coalesce(gwp_kgco2eq, 0), coalesce(gwp_embodied_kgco2eq, 0), coalesce(water_l, 0),
        coalesce(cached_tokens, 0), coalesce(reasoning_tokens, 0), (finish_reason = 'content_filter')::int, (finish_reason = 'length')::int,
        (error_kind = 'protocol')::int, jsonb_build_object(width_bucket(coalesce(duration_ms, 0), ${BOUNDS}::int[])::text, 1)
      from ai_usage where id > ${rolled} and ${where(adb`at`)}`;
}

// what the calls still kept say of their errors (and of why their answers ended): the most frequent first
async function rawCounts({ workspaceId, apiId, subscriptionIds, start, end, type }, column) {
  const col = column === 'finish_reason' ? adb`finish_reason` : adb`error`;
  const rows = await adb`select ${col} as key, count(*)::int as n from ai_usage
    where workspace_id = ${workspaceId} and at >= ${start} and at < ${end} and type = ${type} and ${col} is not null
      and (${apiId || null}::text is null or api_id = ${apiId || null})
      and (${subs(subscriptionIds)}::text[] is null or subscription_id = any(${subs(subscriptionIds)}::text[]))
    group by 1 order by 2 desc limit 10`;
  return rows.map((r) => ({ key: r.key, count: r.n }));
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

// The values of a dimension over time: its TOP_SERIES most important ones (by `rank`) each a series, the
// others together. { keys: [{ key, label }], data: [{ t, s0, s1…, other }] }
function topSeries(rows, { dim, value, rank, unit, buckets, label = (k) => k }) {
  const totals = new Map();
  for (const r of rows) {
    const k = dim(r);
    if (k === null || k === undefined) continue;
    totals.set(k, (totals.get(k) || 0) + rank(r));
  }
  const top = [...totals.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const kept = top.slice(0, TOP_SERIES).map(([k]) => k);
  const slot = new Map(kept.map((k, i) => [k, `s${i}`]));
  const zero = Object.fromEntries([...kept.map((_, i) => [`s${i}`, 0]), ['other', 0]]);
  const byT = new Map();
  for (const r of rows) {
    const k = dim(r);
    if (k === null || k === undefined) continue;
    const t = trunc(r.at, unit);
    const acc = byT.get(t) || { ...zero };
    const s = slot.get(k) || 'other';
    acc[s] = round(acc[s] + value(r));
    byT.set(t, acc);
  }
  return {
    keys: [...kept.map((k, i) => ({ key: `s${i}`, label: label(k) })), ...(top.length > kept.length ? [{ key: 'other', label: null, other: true }] : [])],
    data: buckets.map((t) => ({ ...zero, ...(byT.get(t) || {}), t })),
  };
}

// What moved most against the period before: the values of a dimension, the ones whose measure changed
// most first — new ones (none before) and gone ones (none now) said so
function trending(now, before, measure, { limit = 6 } = {}) {
  const prev = new Map(before.map((x) => [x.key, measure(x)]));
  const seen = new Set();
  const out = now.map((x) => {
    seen.add(x.key);
    const v = measure(x);
    const p = prev.get(x.key) || 0;
    return { key: x.key, label: x.label || x.key, deleted: x.deleted, value: v, previous: p, change: p ? (v - p) / p : null, new: !p && v > 0 };
  });
  for (const x of before) if (!seen.has(x.key) && measure(x) > 0) out.push({ key: x.key, label: x.label || x.key, deleted: x.deleted, value: 0, previous: measure(x), change: -1, gone: true });
  return out
    .filter((x) => x.value !== x.previous)
    .sort((a, b) => Math.abs(b.value - b.previous) - Math.abs(a.value - a.previous))
    .slice(0, limit);
}

// ---------------------------------------------------------------- AI

const AI_SUMS = ['events', 'input_tokens', 'output_tokens', 'cost_micro_usd', 'priced', 'failed', 'duration_sum', 'energy_kwh', 'gwp_kgco2eq', 'gwp_embodied_kgco2eq', 'water_l', 'cached_tokens', 'reasoning_tokens', 'filtered', 'truncated', 'protocol_errors'];
const addAi = (a, r) => {
  for (const k of AI_SUMS) a[k] = (a[k] || 0) + Number(r[k] || 0);
  a.hist = mergeHist(a.hist || {}, r.durations);
};

// what a sum says: its spend and its ratios — per completion priced, per thousand tokens —, its tokens read
// from the cache, its time, its failures, its footprint
function aiFigures(a) {
  const tokens = (a.input_tokens || 0) + (a.output_tokens || 0);
  const cost = (a.cost_micro_usd || 0) / 1e6;
  return {
    ...(a.key !== undefined ? { key: a.key } : {}),
    calls: a.events || 0,
    failed: a.failed || 0,
    failure_rate: ratio(a.failed || 0, a.events || 0),
    input_tokens: a.input_tokens || 0,
    output_tokens: a.output_tokens || 0,
    tokens,
    cached_tokens: a.cached_tokens || 0,
    reasoning_tokens: a.reasoning_tokens || 0,
    // the share of the tokens of the prompts the provider read from its cache
    cache_rate: ratio(a.cached_tokens || 0, a.input_tokens || 0),
    // the answers a content filter of the provider cut, the ones the length cut
    filtered: a.filtered || 0,
    truncated: a.truncated || 0,
    cost_usd: round(cost),
    priced: a.priced || 0,
    cost_per_call_usd: a.priced ? round(cost / a.priced, 8) : null,
    cost_per_1k_tokens_usd: tokens && a.priced ? round((cost * 1000) / tokens, 8) : null,
    avg_ms: a.events ? Math.round((a.duration_sum || 0) / a.events) : null,
    ...pcts(a.hist),
    energy_kwh: a.energy_kwh || 0,
    gwp_kgco2eq: a.gwp_kgco2eq || 0,
    gwp_embodied_kgco2eq: a.gwp_embodied_kgco2eq || 0,
    water_l: a.water_l || 0,
    gwp_per_1k_tokens_g: tokens ? round(((a.gwp_kgco2eq || 0) * 1e6) / tokens, 6) : null,
  };
}
const bySpend = (a, b) => b.cost_usd - a.cost_usd || b.tokens - a.tokens;
const modelOf = (r) => `${r.provider || '—'} / ${r.model || '—'}`;

async function aiUsage(input, { start, end, unit, buckets, previous }) {
  const type = 'LLMUsageAudit';
  const [rows, before] = await Promise.all([aiRows({ ...input, start, end, type }), aiRows({ ...input, ...previous, type })]);
  const sumOf = (list) => {
    const s = {};
    list.forEach((r) => addAi(s, r));
    return aiFigures(s);
  };
  const totals = sumOf(rows);
  const prior = sumOf(before);
  // by their spend when the range has a price, by their tokens always (a portal may not show the spend)
  const priced = totals.cost_usd > 0;
  const moves = (now, before) => ({ tokens: trending(now, before, (x) => x.tokens), ...(priced ? { spend: trending(now, before, (x) => x.cost_usd) } : {}) });
  const withApi = !input.apiId;
  const subsNow = await named(input.workspaceId, by(rows, (r) => r.subscription_id, addAi).map(aiFigures), withApi);
  const subsBefore = await named(input.workspaceId, by(before, (r) => r.subscription_id, addAi).map(aiFigures), withApi);
  const apisNow = withApi ? await byApi(input.workspaceId, by(rows, (r) => r.api_id, addAi).map(aiFigures)) : null;
  const apisBefore = withApi ? await byApi(input.workspaceId, by(before, (r) => r.api_id, addAi).map(aiFigures)) : null;
  const modelsNow = by(rows, modelOf, addAi).map(aiFigures);
  const modelsBefore = by(before, modelOf, addAi).map(aiFigures);
  const raw = { ...input, start, end, type };
  return {
    totals: {
      ...totals,
      unpriced: totals.calls - totals.priced,
      // the spend at the pace of the range, for 30 days
      projected_month_usd: round((totals.cost_usd * MONTH) / Math.max(1, end - start), 4),
    },
    previous: prior,
    series: fill(
      by(rows, (r) => trunc(r.at, unit), addAi).map((x) => {
        const f = aiFigures(x);
        return {
          t: x.key,
          calls: f.calls,
          failed: f.failed,
          input_tokens: f.input_tokens,
          output_tokens: f.output_tokens,
          // the tokens of the prompts read from the cache, apart from the others in; the reasoning ones, apart
          // from the others out
          uncached_tokens: Math.max(0, f.input_tokens - f.cached_tokens),
          cached_tokens: f.cached_tokens,
          answer_tokens: Math.max(0, f.output_tokens - f.reasoning_tokens),
          reasoning_tokens: f.reasoning_tokens,
          cost_usd: f.cost_usd,
          p50: f.p50,
          p95: f.p95,
          p99: f.p99,
          // the emissions of the use of the model, and of the making of its hardware
          gwp_usage_g: round((x.gwp_kgco2eq - x.gwp_embodied_kgco2eq) * 1000),
          gwp_embodied_g: round(x.gwp_embodied_kgco2eq * 1000),
        };
      }),
      buckets,
      { calls: 0, failed: 0, input_tokens: 0, output_tokens: 0, uncached_tokens: 0, cached_tokens: 0, answer_tokens: 0, reasoning_tokens: 0, cost_usd: 0, p50: null, p95: null, p99: null, gwp_usage_g: 0, gwp_embodied_g: 0 }
    ),
    // the tokens of the most used models over time, and their spend
    modelSeries: {
      tokens: topSeries(rows, { dim: modelOf, unit, buckets, rank: (r) => Number(r.input_tokens) + Number(r.output_tokens), value: (r) => Number(r.input_tokens) + Number(r.output_tokens) }),
      ...(priced ? { spend: topSeries(rows, { dim: modelOf, unit, buckets, rank: (r) => Number(r.cost_micro_usd), value: (r) => Number(r.cost_micro_usd) / 1e6 }) } : {}),
    },
    byModel: modelsNow.sort(bySpend),
    // what was called: the chat, blocking or streamed, the embeddings, the images…
    byEndpoint: by(rows, (r) => r.endpoint || '—', addAi)
      .map(aiFigures)
      .sort(bySpend),
    bySubscription: subsNow.sort(bySpend),
    ...(withApi ? { byApi: apisNow.sort(bySpend) } : {}),
    // what moved most against the period before: models, subscriptions, apis
    trending: {
      models: moves(modelsNow, modelsBefore),
      subscriptions: moves(subsNow, subsBefore),
      ...(withApi ? { apis: moves(apisNow, apisBefore) } : {}),
    },
    // the calls still kept say their errors and why their answers ended
    errors: await rawCounts(raw, 'error'),
    finishReasons: await rawCounts(raw, 'finish_reason'),
  };
}

// ---------------------------------------------------------------- MCP

const addMcp = (a, r) => {
  const n = Number(r.events);
  a.messages = (a.messages || 0) + n;
  a.messages_failed = (a.messages_failed || 0) + Number(r.failed);
  // an MCP audit that names a tool is a tool call; the others are the rest of the protocol
  if (r.tool) {
    a.tool_calls = (a.tool_calls || 0) + n;
    a.failed = (a.failed || 0) + Number(r.failed);
    a.protocol_errors = (a.protocol_errors || 0) + Number(r.protocol_errors || 0);
    a.duration_sum = (a.duration_sum || 0) + Number(r.duration_sum);
    a.hist = mergeHist(a.hist || {}, r.durations);
  }
};
const mcpFigures = ({ duration_sum = 0, hist, ...a }) => {
  const tool_calls = a.tool_calls || 0;
  const failed = a.failed || 0;
  const protocol = Math.min(a.protocol_errors || 0, failed);
  return {
    ...a,
    messages: a.messages || 0,
    messages_failed: a.messages_failed || 0,
    tool_calls,
    failed,
    // a tool call refused by the protocol (an unknown tool, a JSON-RPC error), or answered in error by its tool
    protocol_errors: protocol,
    tool_errors: failed - protocol,
    failure_rate: ratio(failed, tool_calls),
    avg_ms: tool_calls ? Math.round(duration_sum / tool_calls) : null,
    ...pcts(hist),
  };
};

async function mcpUsage(input, { start, end, unit, buckets, previous }) {
  const type = 'McpAudit';
  const [rows, before] = await Promise.all([aiRows({ ...input, start, end, type }), aiRows({ ...input, ...previous, type })]);
  const sumOf = (list) => {
    const s = {};
    list.forEach((r) => addMcp(s, r));
    return mcpFigures(s);
  };
  const withApi = !input.apiId;
  const rank = (a, b) => b.tool_calls - a.tool_calls || b.messages - a.messages;
  const totals = sumOf(rows);
  const toolsNow = by(rows.filter((r) => r.tool), (r) => r.tool, addMcp).map(mcpFigures);
  const toolsBefore = by(before.filter((r) => r.tool), (r) => r.tool, addMcp).map(mcpFigures);
  const clients = by(rows, (r) => r.client || '—', addMcp).map(mcpFigures);
  const raw = { ...input, start, end, type };
  return {
    totals: { ...totals, tools: toolsNow.length, clients: clients.filter((c) => c.key !== '—').length },
    previous: { ...sumOf(before), tools: toolsBefore.length, clients: new Set(before.map((r) => r.client).filter(Boolean)).size },
    series: fill(
      by(rows, (r) => trunc(r.at, unit), addMcp).map((x) => {
        const f = mcpFigures(x);
        return { t: x.key, messages: f.messages, messages_ok: f.messages - f.messages_failed, messages_failed: f.messages_failed, tool_calls: f.tool_calls, failed: f.failed, failure_rate: round(f.failure_rate * 100, 2), p50: f.p50, p95: f.p95, p99: f.p99 };
      }),
      buckets,
      { messages: 0, messages_ok: 0, messages_failed: 0, tool_calls: 0, failed: 0, failure_rate: 0, p50: null, p95: null, p99: null }
    ),
    // the calls of the most called tools, over time
    toolSeries: topSeries(
      rows.filter((r) => r.tool),
      { dim: (r) => r.tool, unit, buckets, rank: (r) => Number(r.events), value: (r) => Number(r.events) }
    ),
    byTool: toolsNow.sort(rank),
    // the methods of the protocol: initialize, tools/list, tools/call…
    byMethod: by(rows, (r) => r.method || '—', addMcp)
      .map(mcpFigures)
      .sort((a, b) => b.messages - a.messages),
    // the clients, as their clientInfo names them
    byClient: clients.sort((a, b) => b.messages - a.messages),
    bySubscription: (await named(input.workspaceId, by(rows, (r) => r.subscription_id, addMcp).map(mcpFigures), withApi)).sort(rank),
    ...(withApi ? { byApi: (await byApi(input.workspaceId, by(rows, (r) => r.api_id, addMcp).map(mcpFigures))).sort(rank) } : {}),
    trending: { measure: 'tool_calls', tools: trending(toolsNow, toolsBefore, (x) => x.tool_calls) },
    errors: await rawCounts(raw, 'error'),
  };
}

// ---------------------------------------------------------------- events

const EVENT_SUMS = ['published', 'publish_failed', 'consumed', 'acked', 'bytes_in', 'bytes_out', 'publish_batches', 'publish_ms_sum', 'subscriptions_opened'];

async function eventRows({ workspaceId, apiId, subscriptionIds }, start, end) {
  return adb`select hour as at, nullif(api_id, '') as api_id, nullif(subscription_id, '') as subscription_id, channel, access, connection, broker, topic,
      event_type, content_type, node, published, publish_failed, consumed, acked, bytes_in, bytes_out, publish_batches, publish_ms_sum, publish_ms_max,
      subscriptions_opened, subscriptions_open_max
    from event_rollups where workspace_id = ${workspaceId} and hour >= ${new Date(Math.floor(start.getTime() / HOUR) * HOUR)} and hour < ${end}
      and (${apiId || null}::text is null or api_id = ${apiId || null})
      and (${subs(subscriptionIds)}::text[] is null or subscription_id = any(${subs(subscriptionIds)}::text[]))`;
}

const addEvents = (a, r) => {
  for (const k of EVENT_SUMS) a[k] = (a[k] || 0) + Number(r[k] || 0);
  a.publish_ms_max = Math.max(a.publish_ms_max || 0, Number(r.publish_ms_max || 0));
  a.subscriptions_open_max = Math.max(a.subscriptions_open_max || 0, Number(r.subscriptions_open_max || 0));
};
// the failure rate of the publications, the time the broker took for a batch
const eventFigures = ({ publish_ms_sum = 0, ...a }) => ({
  ...a,
  ...Object.fromEntries(EVENT_SUMS.filter((k) => k !== 'publish_ms_sum').map((k) => [k, a[k] || 0])),
  publish_ms_max: a.publish_ms_max || 0,
  subscriptions_open_max: a.subscriptions_open_max || 0,
  failure_rate: ratio(a.publish_failed || 0, (a.published || 0) + (a.publish_failed || 0)),
  publish_avg_ms: a.publish_batches ? Math.round(publish_ms_sum / a.publish_batches) : null,
});

// the changes of state of the brokers an event api goes through: the connections its traffic named
async function brokerStates({ workspaceId, apiId }, start, end) {
  const conns = (
    await adb`select distinct connection from event_rollups where workspace_id = ${workspaceId} and connection <> ''
      and (${apiId || null}::text is null or api_id = ${apiId || null})`
  ).map((r) => r.connection);
  if (!conns.length) return { changes: [], outages: 0, names: {} };
  const list = `{${conns.join(',')}}`;
  const changes = await adb`select at, connection, name, broker, node, state, previous, error from broker_states
    where connection = any(${list}::text[]) and at >= ${start} and at < ${end} order by at desc limit 200`;
  const [{ outages }] = await adb`select count(*)::int as outages from broker_states
    where connection = any(${list}::text[]) and at >= ${start} and at < ${end} and state = 'unavailable'`;
  // the names of the connections, as they last said them
  const names = Object.fromEntries(
    (await adb`select distinct on (connection) connection, name from broker_states where connection = any(${list}::text[]) and name is not null order by connection, at desc`).map((r) => [r.connection, r.name])
  );
  return { changes, outages, names };
}

async function eventsUsage(input, { start, end, unit, buckets, previous, forConsumer }) {
  const { workspaceId, apiId } = input;
  const [rows, before] = await Promise.all([eventRows(input, start, end), eventRows(input, previous.start, previous.end)]);
  const sumOf = (list) => {
    const s = {};
    list.forEach((r) => addEvents(s, r));
    return eventFigures(s);
  };
  const rank = (a, b) => b.published + b.consumed - (a.published + a.consumed);
  const dim = (key) =>
    by(rows, (r) => r[key] || '—', addEvents)
      .map(eventFigures)
      .sort(rank);
  const withApi = !apiId;
  const subsNow = await named(workspaceId, by(rows, (r) => r.subscription_id, addEvents).map(eventFigures), withApi);
  const subsBefore = await named(workspaceId, by(before, (r) => r.subscription_id, addEvents).map(eventFigures), withApi);
  const channelsNow = by(rows, (r) => r.channel || '—', addEvents).map(eventFigures);
  const channelsBefore = by(before, (r) => r.channel || '—', addEvents).map(eventFigures);
  // its brokers, their outages: the gateway's, not a consumer's
  const states = forConsumer ? null : await brokerStates(input, start, end);
  const brokerLabel = (x) => ({ ...x, label: states?.names?.[x.key] || x.key });
  const moved = (x) => x.published + x.consumed;
  return {
    totals: { ...sumOf(rows), ...(states ? { outages: states.outages } : {}) },
    previous: sumOf(before),
    series: fill(
      by(rows, (r) => trunc(r.at, unit), addEvents).map((x) => {
        const f = eventFigures(x);
        return { t: x.key, published: f.published, publish_failed: f.publish_failed, consumed: f.consumed, publish_avg_ms: f.publish_avg_ms || 0, publish_ms_max: f.publish_ms_max, subscriptions_open: f.subscriptions_open_max, subscriptions_opened: f.subscriptions_opened };
      }),
      buckets,
      { published: 0, publish_failed: 0, consumed: 0, publish_avg_ms: 0, publish_ms_max: 0, subscriptions_open: 0, subscriptions_opened: 0 }
    ),
    byChannel: channelsNow.sort(rank),
    byAccess: dim('access'),
    byTopic: dim('topic'),
    byEventType: dim('event_type'),
    byContentType: dim('content_type'),
    ...(forConsumer ? {} : { byBroker: dim('connection').map(brokerLabel), byBrokerKind: dim('broker'), byNode: dim('node') }),
    bySubscription: subsNow.sort(rank),
    ...(withApi ? { byApi: (await byApi(workspaceId, by(rows, (r) => r.api_id, addEvents).map(eventFigures))).sort(rank) } : {}),
    trending: { measure: 'events', channels: trending(channelsNow, channelsBefore, moved), subscriptions: trending(subsNow, subsBefore, moved) },
    ...(states ? { brokerStates: states.changes.map((c) => ({ ...c, label: c.name || states.names[c.connection] || c.connection })) } : {}),
  };
}

// the figures of an AI api without what its calls cost: for a portal that does not show the spend to the
// consumers — their tokens and their footprint stay
const SPEND = ['cost_usd', 'priced', 'unpriced', 'cost_per_call_usd', 'cost_per_1k_tokens_usd', 'projected_month_usd'];
export function withoutSpend(d) {
  if (d.type !== 'ai') return d;
  const strip = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !SPEND.includes(k)));
  // what moved, by its tokens only
  const tokensOnly = (t) => (t ? { tokens: t.tokens } : t);
  return {
    ...d,
    spend: false,
    totals: strip(d.totals),
    previous: strip(d.previous || {}),
    series: d.series.map(strip),
    byModel: d.byModel.map(strip),
    byEndpoint: (d.byEndpoint || []).map(strip),
    bySubscription: d.bySubscription.map(strip),
    // the models over time and what moved: by their tokens only
    modelSeries: d.modelSeries ? { tokens: d.modelSeries.tokens } : d.modelSeries,
    trending: d.trending ? { models: tokensOnly(d.trending.models), subscriptions: tokensOnly(d.trending.subscriptions) } : d.trending,
    ...(d.byApi ? { byApi: d.byApi.map(strip) } : {}),
  };
}

export async function typedUsage({ workspaceId, apiId = null, type, subscriptionIds = null, from, to, forConsumer = false }) {
  const { start, end, unit } = rangeOf({ from, to });
  // the period before, of the same length
  const previous = { start: new Date(start.getTime() - (end - start)), end: start };
  const ctx = { start, end, unit, buckets: bucketsOf(start, end, unit), previous, forConsumer };
  const range = { from: start.toISOString(), to: end.toISOString(), bucket: unit, previous: { from: previous.start.toISOString(), to: previous.end.toISOString() } };
  const input = { workspaceId, apiId, subscriptionIds };
  if (type === 'ai') return { type, range, spend: true, ...(await aiUsage(input, ctx)) };
  if (type === 'mcp') return { type, range, ...(await mcpUsage(input, ctx)) };
  if (type === 'events') return { type, range, ...(await eventsUsage(input, ctx)) };
  return { type, range, totals: {}, series: [] };
}
