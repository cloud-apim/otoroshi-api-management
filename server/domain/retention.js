// What the computed path keeps beyond its calls, and how long each table is kept:
//  - the calls, and the AI usage, are rolled up by the hour, incrementally — by id, so that a late
//    event is counted in its hour — then deleted past their retention, never before they are
//    rolled up; the traffic reports of the events are hourly rollups on arrival;
//  - the rollups are hourly for `hourlyDays`, then compacted into one row per day — their counts and
//    their histograms merged, a day of UTC —, and kept for `rollupsDays`; the raw path for `rawDays`.
// Run by the ingester (one runner at a time: an advisory lock), and on demand.

import { adb, db } from '../db/index.js';
import { policy } from './ingest-policy.js';
import { billedUntil, pushUsage } from '../payments/usage.js';

// the upper bounds of the duration buckets, in ms: bucket 0 is < 5 ms, the last one ≥ 10 s
export const DURATION_BOUNDS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
const BOUNDS = `{${DURATION_BOUNDS.join(',')}}`;
const LOCK = 7311_0008;
// an id is rolled up once its row is at least this old: the insert that holds a smaller id has
// committed by then
const SETTLE_MS = 60000;
const BATCH = 100000;

// the percentile of a histogram { bucket: calls }, interpolated within its bucket
export function percentile(histogram, q) {
  const entries = Object.entries(histogram || {})
    .map(([b, n]) => [parseInt(b, 10), Number(n)])
    .filter(([, n]) => n > 0)
    .sort((a, b) => a[0] - b[0]);
  const total = entries.reduce((s, [, n]) => s + n, 0);
  if (!total) return 0;
  const target = q * total;
  let seen = 0;
  for (const [b, n] of entries) {
    if (seen + n >= target) {
      const lo = b === 0 ? 0 : DURATION_BOUNDS[b - 1];
      const hi = DURATION_BOUNDS[b] ?? DURATION_BOUNDS[DURATION_BOUNDS.length - 1];
      return lo + (hi - lo) * ((target - seen) / n);
    }
    seen += n;
  }
  return DURATION_BOUNDS[DURATION_BOUNDS.length - 1];
}

async function rollCalls(tx, from, to) {
  await tx`insert into call_rollups (hour, workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class,
      calls, errors, rate_limited, duration_sum, overhead_sum, bytes_in, bytes_out, durations)
    select hour, workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class,
      sum(n), sum(e), sum(rl), sum(ds), sum(os), sum(bi), sum(bo), jsonb_object_agg(b::text, n)
    from (
      select date_trunc('hour', at) as hour, coalesce(workspace_id, '') as workspace_id, coalesce(api_id, '') as api_id,
        coalesce(plan_id, '') as plan_id, coalesce(subscription_id, '') as subscription_id, coalesce(application_id, '') as application_id,
        coalesce(method, '') as method, coalesce(path_template, path, '') as path, coalesce(status / 100 * 100, 0) as status_class,
        width_bucket(coalesce(duration_ms, 0), ${BOUNDS}::int[]) as b,
        count(*) as n, count(*) filter (where status >= 400 or err) as e, count(*) filter (where status = 429) as rl,
        coalesce(sum(duration_ms), 0) as ds, coalesce(sum(overhead_ms), 0) as os, coalesce(sum(bytes_in), 0) as bi, coalesce(sum(bytes_out), 0) as bo
      from calls where id > ${from} and id <= ${to}
      group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10
    ) g
    group by 1, 2, 3, 4, 5, 6, 7, 8, 9
    on conflict (hour, workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class) do update set
      calls = call_rollups.calls + excluded.calls,
      errors = call_rollups.errors + excluded.errors,
      rate_limited = call_rollups.rate_limited + excluded.rate_limited,
      duration_sum = call_rollups.duration_sum + excluded.duration_sum,
      overhead_sum = call_rollups.overhead_sum + excluded.overhead_sum,
      bytes_in = call_rollups.bytes_in + excluded.bytes_in,
      bytes_out = call_rollups.bytes_out + excluded.bytes_out,
      durations = (select jsonb_object_agg(k, coalesce((call_rollups.durations ->> k)::bigint, 0) + coalesce((excluded.durations ->> k)::bigint, 0))
        from jsonb_object_keys(call_rollups.durations || excluded.durations) as k)`;
}

async function rollAi(tx, from, to) {
  await tx`insert into ai_rollups (hour, workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint,
      events, input_tokens, output_tokens, cost_micro_usd, priced, failed, duration_sum, energy_kwh, gwp_kgco2eq, gwp_embodied_kgco2eq, water_l,
      cached_tokens, reasoning_tokens, filtered, truncated, protocol_errors, durations)
    select hour, workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint,
      sum(n), sum(it), sum(ot), sum(c), sum(pr), sum(f), sum(ds), sum(en), sum(g), sum(ge), sum(w), sum(ct), sum(rt), sum(fi), sum(tr), sum(pe),
      jsonb_object_agg(b::text, n)
    from (
      select date_trunc('hour', at) as hour, coalesce(workspace_id, '') as workspace_id, coalesce(api_id, '') as api_id, coalesce(subscription_id, '') as subscription_id,
        coalesce(type, '') as type, coalesce(provider, '') as provider, coalesce(model, '') as model, coalesce(tool, '') as tool,
        coalesce(method, '') as method, coalesce(client, '') as client, coalesce(endpoint, '') as endpoint,
        width_bucket(coalesce(duration_ms, 0), ${BOUNDS}::int[]) as b,
        count(*) as n, coalesce(sum(input_tokens), 0) as it, coalesce(sum(output_tokens), 0) as ot, coalesce(sum(cost_micro_usd), 0) as c,
        count(cost_micro_usd) as pr, count(*) filter (where failed) as f, coalesce(sum(duration_ms), 0) as ds,
        coalesce(sum(energy_kwh), 0) as en, coalesce(sum(gwp_kgco2eq), 0) as g, coalesce(sum(gwp_embodied_kgco2eq), 0) as ge, coalesce(sum(water_l), 0) as w,
        coalesce(sum(cached_tokens), 0) as ct, coalesce(sum(reasoning_tokens), 0) as rt,
        count(*) filter (where finish_reason = 'content_filter') as fi, count(*) filter (where finish_reason = 'length') as tr,
        count(*) filter (where error_kind = 'protocol') as pe
      from ai_usage where id > ${from} and id <= ${to}
      group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12
    ) g
    group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11
    on conflict (hour, workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint) do update set
      events = ai_rollups.events + excluded.events,
      input_tokens = ai_rollups.input_tokens + excluded.input_tokens,
      output_tokens = ai_rollups.output_tokens + excluded.output_tokens,
      cost_micro_usd = ai_rollups.cost_micro_usd + excluded.cost_micro_usd,
      priced = ai_rollups.priced + excluded.priced,
      failed = ai_rollups.failed + excluded.failed,
      duration_sum = ai_rollups.duration_sum + excluded.duration_sum,
      energy_kwh = ai_rollups.energy_kwh + excluded.energy_kwh,
      gwp_kgco2eq = ai_rollups.gwp_kgco2eq + excluded.gwp_kgco2eq,
      gwp_embodied_kgco2eq = ai_rollups.gwp_embodied_kgco2eq + excluded.gwp_embodied_kgco2eq,
      water_l = ai_rollups.water_l + excluded.water_l,
      cached_tokens = ai_rollups.cached_tokens + excluded.cached_tokens,
      reasoning_tokens = ai_rollups.reasoning_tokens + excluded.reasoning_tokens,
      filtered = ai_rollups.filtered + excluded.filtered,
      truncated = ai_rollups.truncated + excluded.truncated,
      protocol_errors = ai_rollups.protocol_errors + excluded.protocol_errors,
      durations = (select jsonb_object_agg(k, coalesce((ai_rollups.durations ->> k)::bigint, 0) + coalesce((excluded.durations ->> k)::bigint, 0))
        from jsonb_object_keys(ai_rollups.durations || excluded.durations) as k)`;
}

// one batch of a table rolled up, in one transaction with the move of its state: exactly once.
// Returns how many rows were rolled up, or null when another runner holds the lock
async function rollBatch(name, table, roll, settleMs) {
  const settle = `${Math.max(0, Math.round(settleMs))} milliseconds`;
  return adb.begin(async (tx) => {
    const [{ locked }] = await tx`select pg_try_advisory_xact_lock(${LOCK}) as locked`;
    if (!locked) return null;
    await tx`insert into rollup_state (name) values (${name}) on conflict (name) do nothing`;
    const [state] = await tx`select last_id from rollup_state where name = ${name} for update`;
    const from = Number(state.last_id);
    const [{ to, n }] =
      table === 'calls'
        ? await tx`select coalesce(max(id), 0)::bigint as to, count(*)::int as n from (select id from calls where id > ${from} and received_at < now() - ${settle}::interval order by id limit ${BATCH}) x`
        : await tx`select coalesce(max(id), 0)::bigint as to, count(*)::int as n from (select id from ai_usage where id > ${from} and received_at < now() - ${settle}::interval order by id limit ${BATCH}) x`;
    if (!n) return 0;
    await roll(tx, from, Number(to));
    await tx`update rollup_state set last_id = ${Number(to)}, updated_at = now() where name = ${name}`;
    return n;
  });
}

export async function rollUp({ settleMs = SETTLE_MS } = {}) {
  const out = { calls: 0, ai: 0 };
  for (const [name, table, roll] of [
    ['calls', 'calls', rollCalls],
    ['ai_usage', 'ai_usage', rollAi],
  ]) {
    for (;;) {
      const n = await rollBatch(name, table, roll, settleMs);
      if (n === null) return null;
      out[name === 'calls' ? 'calls' : 'ai'] += n;
      if (n < BATCH) break;
    }
  }
  return out;
}

// the rows past their retention, deleted by batches; a call or an AI usage only once rolled up
async function purge(query) {
  let total = 0;
  for (;;) {
    const rows = await query();
    total += rows.count ?? rows.length ?? 0;
    if ((rows.count ?? rows.length ?? 0) < 20000) return total;
  }
}

export async function sweep(p, now = new Date()) {
  const before = (days) => new Date(now.getTime() - days * 86400e3);
  const rolled = Object.fromEntries((await adb`select name, last_id from rollup_state`).map((r) => [r.name, Number(r.last_id)]));
  const calls = before(p.retention.callsDays);
  const ai = before(p.retention.aiDays);
  const rollups = before(p.retention.rollupsDays);
  const raw = before(p.retention.rawDays);
  // a call is deleted once rolled up, and once billed when a usage price bills the calls
  const billed = await billedUntil();
  const keep = Math.min(rolled.calls || 0, billed ?? Infinity);
  const deletedCalls = await purge(() => adb`delete from calls where id in (select id from calls where at < ${calls} and id <= ${keep} limit 20000)`);
  // before this date, calls may be missing: the dashboards read the rollups there
  if (deletedCalls)
    await db`insert into settings (key, value) values ('ingest.purged_before', ${{ at: calls.toISOString() }})
      on conflict (key) do update set value = case when (settings.value ->> 'at') > excluded.value ->> 'at' then settings.value else excluded.value end, updated_at = now()`;
  return {
    calls: deletedCalls,
    ai: await purge(() => adb`delete from ai_usage where id in (select id from ai_usage where at < ${ai} and id <= ${rolled.ai_usage || 0} limit 20000)`),
    rollups:
      (await purge(() => adb`delete from call_rollups where ctid in (select ctid from call_rollups where hour < ${rollups} limit 20000)`)) +
      (await purge(() => adb`delete from ai_rollups where ctid in (select ctid from ai_rollups where hour < ${rollups} limit 20000)`)) +
      (await purge(() => adb`delete from event_rollups where ctid in (select ctid from event_rollups where hour < ${rollups} limit 20000)`)) +
      // the changes of state of the brokers, as long as the traffic beside them
      (await purge(() => adb`delete from broker_states where id in (select id from broker_states where at < ${rollups} limit 20000)`)),
    raw: await purge(() => adb`delete from raw_events where id in (select id from raw_events where at < ${raw} limit 20000)`),
    // the security events are kept as long as the calls they judged
    security: await purge(() => adb`delete from security_events where id in (select id from security_events where at < ${calls} limit 20000)`),
  };
}

// ---------------------------------------------------------------- compaction

const DAY = 86400e3;
const startOfDay = (d) => new Date(Math.floor(new Date(d).getTime() / DAY) * DAY);
// days compacted at most by a run: a first run on a long history catches up over a few runs
const DAYS_PER_RUN = 31;

// the start of the daily rollups: the days before it are compacted (the next runs catch up a late
// event, or a long history). Null while the rollups stay hourly as long as they are kept
export function dailyHorizon(p, now = new Date()) {
  if (p.retention.hourlyDays >= p.retention.rollupsDays) return null;
  return startOfDay(now.getTime() - p.retention.hourlyDays * DAY);
}

// the hourly rollups of a day merged into one row per key, at the start of the day, in one
// transaction under the lock of the rollups: the counts summed, the histograms of the durations
// merged bucket by bucket. Nothing is lost: a daily row says what its hours said
async function compactDay(day) {
  const next = new Date(day.getTime() + DAY);
  return adb.begin(async (tx) => {
    const [{ locked }] = await tx`select pg_try_advisory_xact_lock(${LOCK}) as locked`;
    if (!locked) return null;
    const [{ calls }] = await tx`select count(*)::int as calls from call_rollups where hour > ${day} and hour < ${next}`;
    const [{ ai }] = await tx`select count(*)::int as ai from ai_rollups where hour > ${day} and hour < ${next}`;
    const [{ events }] = await tx`select count(*)::int as events from event_rollups where hour > ${day} and hour < ${next}`;
    const out = { before: 0, after: 0 };
    if (calls) {
      await tx`create temp table compacted_calls on commit drop as
        select s.*, coalesce(h.durations, '{}'::jsonb) as durations from (
          select workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class,
            sum(calls) as calls, sum(errors) as errors, sum(rate_limited) as rate_limited, sum(duration_sum) as duration_sum, sum(overhead_sum) as overhead_sum,
            sum(bytes_in) as bytes_in, sum(bytes_out) as bytes_out
          from call_rollups where hour >= ${day} and hour < ${next}
          group by workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class
        ) s left join (
          select workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class, jsonb_object_agg(b, n) as durations from (
            select workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class, e.key as b, sum(e.value::bigint) as n
            from call_rollups, jsonb_each_text(durations) e where hour >= ${day} and hour < ${next}
            group by workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class, e.key
          ) x group by workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class
        ) h using (workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class)`;
      const gone = await tx`delete from call_rollups where hour >= ${day} and hour < ${next}`;
      const [{ n }] = await tx`with ins as (
          insert into call_rollups (hour, workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class,
            calls, errors, rate_limited, duration_sum, overhead_sum, bytes_in, bytes_out, durations)
          select ${day}, workspace_id, api_id, plan_id, subscription_id, application_id, method, path, status_class,
            calls, errors, rate_limited, duration_sum, overhead_sum, bytes_in, bytes_out, durations from compacted_calls returning 1
        ) select count(*)::int as n from ins`;
      out.before += gone.count;
      out.after += n;
    }
    if (ai) {
      await tx`create temp table compacted_ai on commit drop as
        select s.*, coalesce(h.durations, '{}'::jsonb) as durations from (
          select workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint,
            sum(events) as events, sum(input_tokens) as input_tokens, sum(output_tokens) as output_tokens, sum(cost_micro_usd) as cost_micro_usd,
            sum(priced) as priced, sum(failed) as failed, sum(duration_sum) as duration_sum, sum(energy_kwh) as energy_kwh, sum(gwp_kgco2eq) as gwp_kgco2eq,
            sum(gwp_embodied_kgco2eq) as gwp_embodied_kgco2eq, sum(water_l) as water_l, sum(cached_tokens) as cached_tokens, sum(reasoning_tokens) as reasoning_tokens,
            sum(filtered) as filtered, sum(truncated) as truncated, sum(protocol_errors) as protocol_errors
          from ai_rollups where hour >= ${day} and hour < ${next} group by workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint
        ) s left join (
          select workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint, jsonb_object_agg(b, n) as durations from (
            select workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint, e.key as b, sum(e.value::bigint) as n
            from ai_rollups, jsonb_each_text(durations) e where hour >= ${day} and hour < ${next}
            group by workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint, e.key
          ) x group by workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint
        ) h using (workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint)`;
      const gone = await tx`delete from ai_rollups where hour >= ${day} and hour < ${next}`;
      const [{ n }] = await tx`with ins as (
          insert into ai_rollups (hour, workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint, events, input_tokens, output_tokens, cost_micro_usd,
            priced, failed, duration_sum, energy_kwh, gwp_kgco2eq, gwp_embodied_kgco2eq, water_l, cached_tokens, reasoning_tokens, filtered, truncated, protocol_errors, durations)
          select ${day}, workspace_id, api_id, subscription_id, type, provider, model, tool, method, client, endpoint, events, input_tokens, output_tokens, cost_micro_usd,
            priced, failed, duration_sum, energy_kwh, gwp_kgco2eq, gwp_embodied_kgco2eq, water_l, cached_tokens, reasoning_tokens, filtered, truncated, protocol_errors, durations
          from compacted_ai returning 1
        ) select count(*)::int as n from ins`;
      out.before += gone.count;
      out.after += n;
    }
    if (events) {
      await tx`create temp table compacted_events on commit drop as
        select workspace_id, api_id, plan_id, subscription_id, application_id, channel, access, connection, broker, topic, event_type, content_type, node,
          sum(published) as published, sum(publish_failed) as publish_failed, sum(consumed) as consumed, sum(bytes_in) as bytes_in, sum(bytes_out) as bytes_out,
          sum(acked) as acked, sum(publish_batches) as publish_batches, sum(publish_ms_sum) as publish_ms_sum, max(publish_ms_max) as publish_ms_max,
          sum(subscriptions_opened) as subscriptions_opened, max(subscriptions_open_max) as subscriptions_open_max
        from event_rollups where hour >= ${day} and hour < ${next}
        group by workspace_id, api_id, plan_id, subscription_id, application_id, channel, access, connection, broker, topic, event_type, content_type, node`;
      const gone = await tx`delete from event_rollups where hour >= ${day} and hour < ${next}`;
      const [{ n }] = await tx`with ins as (
          insert into event_rollups (hour, workspace_id, api_id, plan_id, subscription_id, application_id, channel, access, connection, broker, topic, event_type, content_type, node,
            published, publish_failed, consumed, bytes_in, bytes_out, acked, publish_batches, publish_ms_sum, publish_ms_max, subscriptions_opened, subscriptions_open_max)
          select ${day}, workspace_id, api_id, plan_id, subscription_id, application_id, channel, access, connection, broker, topic, event_type, content_type, node,
            published, publish_failed, consumed, bytes_in, bytes_out, acked, publish_batches, publish_ms_sum, publish_ms_max, subscriptions_opened, subscriptions_open_max
          from compacted_events returning 1
        ) select count(*)::int as n from ins`;
      out.before += gone.count;
      out.after += n;
    }
    return out;
  });
}

// the days before the daily horizon whose rollups are still hourly, compacted from the oldest: the
// partial indexes of the hourly rows find it without reading the days already daily
export async function compactRollups(p, now = new Date()) {
  const horizon = dailyHorizon(p, now);
  const out = { days: 0, before: 0, after: 0 };
  if (!horizon) return out;
  for (let i = 0; i < DAYS_PER_RUN; i++) {
    const [{ hour }] = await adb`select least(
        (select min(hour) from call_rollups where date_trunc('day', hour at time zone 'UTC') <> (hour at time zone 'UTC') and hour < ${horizon}),
        (select min(hour) from ai_rollups where date_trunc('day', hour at time zone 'UTC') <> (hour at time zone 'UTC') and hour < ${horizon}),
        (select min(hour) from event_rollups where date_trunc('day', hour at time zone 'UTC') <> (hour at time zone 'UTC') and hour < ${horizon})) as hour`;
    if (!hour) break;
    const r = await compactDay(startOfDay(hour));
    if (r === null) break;
    out.days++;
    out.before += r.before;
    out.after += r.after;
  }
  return out;
}

// where the rollups become daily: before it, a dashboard reads whole days
export async function dailyBefore() {
  return dailyHorizon(await policy());
}

// a run: rolled up, then swept; its outcome kept for the console
export async function runRetention({ now = new Date(), settleMs } = {}) {
  const p = await policy();
  const started = Date.now();
  const rolled = await rollUp({ settleMs });
  if (rolled === null) return { skipped: 'another runner holds the lock' };
  // the usage of the subscriptions with a usage price, pushed to the payment provider
  const usage = await pushUsage(settleMs === undefined ? {} : { settleMs }).catch((e) => ({ error: e.message }));
  const deleted = await sweep(p, now);
  const compacted = await compactRollups(p, now).catch((e) => ({ error: e.message }));
  const run = { at: new Date().toISOString(), ms: Date.now() - started, rolled, usage, deleted, compacted };
  await db`insert into settings (key, value) values ('ingest.last_run', ${run}) on conflict (key) do update set value = excluded.value, updated_at = now()`;
  return run;
}

// how far back the calls are complete: from the last date before which some were deleted (a
// retention made longer does not bring them back). The rollups before
export async function horizon() {
  const purged = (await db`select value from settings where key = 'ingest.purged_before'`)[0]?.value?.at;
  return new Date(purged || 0);
}

export async function rolledUntil() {
  const [row] = await adb`select last_id from rollup_state where name = 'calls'`;
  return Number(row?.last_id || 0);
}
