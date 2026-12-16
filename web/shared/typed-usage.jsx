// What an api of an extension did, by its own figures — shared by the console and the portal:
//  - an AI inference api: what it cost (its spend, per completion, per thousand tokens, at this pace for a
//    month), its completions and tokens, its environmental footprint (emissions, energy, water — as the LLM
//    extension estimates them); by model and by subscription;
//  - an MCP server: its tool calls, their failures and their time, by tool and by subscription;
//  - an event broker proxy: its events published, refused, consumed, the time the broker takes to publish,
//    by channel, by access mode and by subscription.
// (GET …/analytics/typed: server/domain/typed-analytics.js)
import React from 'react';
import { BarList, SERIES, StackedColumns, StatTile, TimeSeries } from './charts.jsx';
import { fmtNumber } from './lib.js';
import { tr } from './i18n.jsx';

// amounts as small as an AI call makes them: a few millionths of a dollar, milligrams of CO2
export const fmtUsd = (v) => {
  const n = Number(v) || 0;
  if (!n) return '$0';
  const a = Math.abs(n);
  // cents when they say it all, two significant digits below a dollar otherwise ($0.015, $0.00028)
  const small = Math.abs(Number(n.toFixed(2)) - n) < 1e-9 ? n.toFixed(2) : String(Number(n.toPrecision(2)));
  return `$${a < 1 ? small : a < 1000 ? n.toFixed(2) : fmtNumber(n)}`;
};
const scaled = (v, units) => {
  const n = Number(v) || 0;
  // nothing, in the unit of reference (kg, kWh, L)
  if (!n) return `0 ${units[1][1]}`;
  const [f, u] = units.find(([f]) => Math.abs(n) * f >= 1) || units[units.length - 1];
  return `${fmtNumber(n * f, n * f < 10 ? 2 : 1)} ${u}`;
};
// kg of CO2 equivalent
export const fmtCo2 = (kg) =>
  scaled(kg, [
    [1e-3, 't CO₂e'],
    [1, 'kg CO₂e'],
    [1e3, 'g CO₂e'],
    [1e6, 'mg CO₂e'],
  ]);
// kWh
export const fmtEnergy = (kwh) =>
  scaled(kwh, [
    [1e-3, 'MWh'],
    [1, 'kWh'],
    [1e3, 'Wh'],
    [1e6, 'mWh'],
  ]);
// liters
export const fmtWater = (l) =>
  scaled(l, [
    [1e-3, 'm³'],
    [1, 'L'],
    [1e3, 'mL'],
  ]);
const fmtMs = (v) => (v === null || v === undefined ? '—' : v < 1000 ? `${fmtNumber(v)} ms` : `${fmtNumber(v / 1000, 1)} s`);
const fmtRate = (r) => `${fmtNumber((Number(r) || 0) * 100, 1)} %`;
const bytes = (v) => {
  const n = Number(v) || 0;
  return n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 1e3 ? `${(n / 1e3).toFixed(1)} kB` : `${n} B`;
};

// an api or a subscription deleted since its calls: said, not named
const gone = (text) => (x) => (x.deleted ? { ...x, label: tr(text) } : x);
const apiLabel = gone('a deleted API');
const subLabel = gone('a deleted subscription');

function Panel({ title, hint, children }) {
  return (
    <div className="card">
      <div className="card-head">
        <h3>{title}</h3>
        {hint && <span className="faint small">{hint}</span>}
      </div>
      <div className="card-body">{children}</div>
    </div>
  );
}

function AiUsage({ d, showSubscriptions }) {
  const t = d.totals;
  const bucket = d.range?.bucket || 'hour';
  // the spend, unless the portal does not give it to its consumers (spend: false); a range without a
  // known price is ranked by its tokens
  const showSpend = d.spend !== false;
  const priced = showSpend && t.cost_usd > 0;
  const rank = (x) => ({
    label: x.label || x.key,
    value: priced ? x.cost_usd : x.tokens,
    sub: [tr('{0} tokens', [fmtNumber(x.tokens)]), priced && x.cost_per_1k_tokens_usd != null ? tr('{0} / 1k tokens', [fmtUsd(x.cost_per_1k_tokens_usd)]) : null, x.gwp_kgco2eq ? fmtCo2(x.gwp_kgco2eq) : null].filter(Boolean).join(' · '),
  });
  return (
    <div className="col gap-16">
      {showSpend ? (
        <div className="grid-4">
          <StatTile
            label={tr('Spend')}
            value={fmtUsd(t.cost_usd)}
            hint={t.priced ? tr('{0} a completion · {1} / 1k tokens', [fmtUsd(t.cost_per_call_usd), fmtUsd(t.cost_per_1k_tokens_usd)]) : tr('as the LLM extension prices the models')}
          />
          <StatTile
            label={tr('Spend a month, at this pace')}
            value={fmtUsd(t.projected_month_usd)}
            hint={t.unpriced ? tr('{0} completions of a model without a known price', [fmtNumber(t.unpriced)]) : tr('the spend of the range, over 30 days')}
          />
          <StatTile label={tr('Completions')} value={fmtNumber(t.calls)} hint={tr('{0} failed · {1} on average', [fmtNumber(t.failed), fmtMs(t.avg_ms)])} />
          <StatTile label={tr('Tokens')} value={fmtNumber(t.tokens)} hint={tr('{0} in · {1} out', [fmtNumber(t.input_tokens), fmtNumber(t.output_tokens)])} />
        </div>
      ) : (
        <div className="grid-2">
          <StatTile label={tr('Completions')} value={fmtNumber(t.calls)} hint={tr('{0} failed · {1} on average', [fmtNumber(t.failed), fmtMs(t.avg_ms)])} />
          <StatTile label={tr('Tokens')} value={fmtNumber(t.tokens)} hint={tr('{0} in · {1} out', [fmtNumber(t.input_tokens), fmtNumber(t.output_tokens)])} />
        </div>
      )}
      <div className={priced ? 'grid-2' : 'col'}>
        {priced && (
          <Panel title={tr('Spend')}>
            <TimeSeries data={d.series} bucket={bucket} minMax={0} formatValue={fmtUsd} series={[{ key: 'cost_usd', label: tr('Spend'), color: SERIES[0] }]} />
          </Panel>
        )}
        <Panel title={tr('Tokens')}>
          <TimeSeries
            data={d.series}
            bucket={bucket}
            series={[
              { key: 'input_tokens', label: tr('Tokens in'), color: SERIES[0] },
              { key: 'output_tokens', label: tr('Tokens out'), color: SERIES[1] },
            ]}
          />
        </Panel>
      </div>
      <div className={d.byApi ? 'grid-3' : 'grid-2'}>
        {d.byApi && (
          <Panel title={priced ? tr('Spend by API') : tr('Tokens by API')}>
            <BarList items={d.byApi.map(apiLabel).map(rank)} formatValue={priced ? fmtUsd : (v) => fmtNumber(v)} />
          </Panel>
        )}
        <Panel title={priced ? tr('Spend by model') : tr('Tokens by model')}>
          <BarList items={d.byModel.map(rank)} formatValue={priced ? fmtUsd : (v) => fmtNumber(v)} />
        </Panel>
        {showSubscriptions && (
          <Panel title={priced ? tr('Spend by subscription') : tr('Tokens by subscription')}>
            <BarList items={d.bySubscription.map(subLabel).map(rank)} formatValue={priced ? fmtUsd : (v) => fmtNumber(v)} />
          </Panel>
        )}
      </div>

      <h3 className="mt-8">{tr('Environmental footprint')}</h3>
      {!(t.gwp_kgco2eq > 0 || t.energy_kwh > 0) ? (
        <p className="muted small">{tr('No estimate in this range: the LLM extension has no data on these models, or did not estimate them.')}</p>
      ) : (
      <>
      <div className="grid-4">
        <StatTile label={tr('Emissions')} value={fmtCo2(t.gwp_kgco2eq)} hint={tr('{0} from making the hardware', [fmtCo2(t.gwp_embodied_kgco2eq)])} />
        <StatTile label={tr('Energy')} value={fmtEnergy(t.energy_kwh)} hint={tr('the electricity the models drew')} />
        <StatTile label={tr('Water')} value={fmtWater(t.water_l)} hint={tr('to cool the hardware and make its electricity')} />
        <StatTile label={tr('Emissions per 1k tokens')} value={t.gwp_per_1k_tokens_g === null ? '—' : fmtCo2(t.gwp_per_1k_tokens_g / 1000)} hint={tr('in and out')} />
      </div>
      <Panel title={tr('Emissions (CO₂e)')} hint={tr('as the LLM extension estimates them')}>
        <StackedColumns
          data={d.series}
          bucket={bucket}
          minMax={0}
          formatValue={(g) => fmtCo2(g / 1000)}
          formatTick={(g) => (g ? fmtCo2(g / 1000).replace(' CO₂e', '') : '0')}
          series={[
            { key: 'gwp_usage_g', label: tr('Running the models'), color: SERIES[0] },
            { key: 'gwp_embodied_g', label: tr('Making the hardware'), color: SERIES[1] },
          ]}
        />
      </Panel>
      </>
      )}
      <p className="faint small">
        {showSpend
          ? tr(
              'The spend is what the LLM extension counts for each call: the price of its model, or the cost its provider reports. The footprint is its estimate, with the EcoLogits methodology — the middle of its range: a model it has no data on weighs nothing here.'
            )
          : tr('The footprint is the estimate of the LLM extension, with the EcoLogits methodology — the middle of its range: a model it has no data on weighs nothing here.')}
      </p>
    </div>
  );
}

function McpUsage({ d, showSubscriptions }) {
  const t = d.totals;
  return (
    <div className="col gap-16">
      <div className="grid-4">
        <StatTile label={tr('Tool calls')} value={fmtNumber(t.tool_calls)} hint={tr('of {0} MCP messages: initialize and tools/list are not tool calls', [fmtNumber(t.messages)])} />
        <StatTile label={tr('Failure rate')} value={fmtRate(t.failure_rate)} hint={tr('{0} failed: an error of the protocol or of the tool', [fmtNumber(t.failed)])} />
        <StatTile label={tr('Average time')} value={fmtMs(t.avg_ms)} hint={tr('of a tool call')} />
        <StatTile label={tr('Tools called')} value={fmtNumber(t.tools)} />
      </div>
      <Panel title={tr('Tool calls')}>
        <TimeSeries
          data={d.series}
          bucket={d.range?.bucket || 'hour'}
          series={[
            { key: 'tool_calls', label: tr('Tool calls'), color: SERIES[0] },
            { key: 'failed', label: tr('Failed'), color: SERIES[1] },
          ]}
        />
      </Panel>
      <div className={d.byApi ? 'grid-3' : 'grid-2'}>
        {d.byApi && (
          <Panel title={tr('By API')}>
            <BarList items={d.byApi.map(apiLabel).map((x) => ({ label: x.label, value: x.tool_calls, sub: tr('{0} failed · {1}', [fmtNumber(x.failed), fmtMs(x.avg_ms)]) }))} />
          </Panel>
        )}
        <Panel title={tr('By tool')}>
          <BarList items={d.byTool.map((x) => ({ label: x.key, value: x.tool_calls, sub: tr('{0} failed · {1}', [fmtNumber(x.failed), fmtMs(x.avg_ms)]) }))} />
        </Panel>
        {showSubscriptions && (
          <Panel title={tr('By subscription')}>
            <BarList items={d.bySubscription.map(subLabel).map((s) => ({ label: s.label, value: s.tool_calls, sub: tr('{0} failed', [fmtNumber(s.failed)]) }))} />
          </Panel>
        )}
      </div>
    </div>
  );
}

function EventsUsage({ d, showSubscriptions }) {
  const t = d.totals;
  const moved = (x) => ({ label: x.label || x.key, value: x.published + x.consumed, sub: tr('{0} published · {1} consumed', [fmtNumber(x.published), fmtNumber(x.consumed)]) + (x.publish_failed ? ` · ${tr('{0} refused', [fmtNumber(x.publish_failed)])}` : '') });
  return (
    <div className="col gap-16">
      <div className="grid-4">
        <StatTile label={tr('Events published')} value={fmtNumber(t.published)} hint={tr('{0} refused · {1} of the publications', [fmtNumber(t.publish_failed), fmtRate(t.failure_rate)])} />
        <StatTile label={tr('Events consumed')} value={fmtNumber(t.consumed)} hint={tr('{0} acknowledged to the broker', [fmtNumber(t.acked)])} />
        <StatTile label={tr('Publish latency')} value={fmtMs(t.publish_avg_ms)} hint={tr('a batch, on average · the slowest {0}', [fmtMs(t.publish_ms_max)])} />
        <StatTile label={tr('Data')} value={bytes(t.bytes_in)} hint={tr('in · {0} out', [bytes(t.bytes_out)])} />
      </div>
      <Panel title={tr('Events')}>
        <TimeSeries
          data={d.series}
          bucket={d.range?.bucket || 'hour'}
          series={[
            { key: 'published', label: tr('Events published'), color: SERIES[0] },
            { key: 'consumed', label: tr('Events consumed'), color: SERIES[1] },
            { key: 'publish_failed', label: tr('Events refused'), color: SERIES[2] },
          ]}
        />
      </Panel>
      <div className={d.byApi ? 'grid-2' : showSubscriptions ? 'grid-3' : 'grid-2'}>
        {d.byApi && (
          <Panel title={tr('By API')}>
            <BarList items={d.byApi.map(apiLabel).map(moved)} />
          </Panel>
        )}
        <Panel title={tr('By channel')}>
          <BarList items={d.byChannel.map(moved)} />
        </Panel>
        <Panel title={tr('By access mode')}>
          <BarList items={d.byAccess.map(moved)} />
        </Panel>
        {showSubscriptions && (
          <Panel title={tr('By subscription')}>
            <BarList items={d.bySubscription.map(subLabel).map(moved)} />
          </Panel>
        )}
      </div>
    </div>
  );
}

export function TypedUsage({ d, showSubscriptions = true }) {
  if (!d || !d.type || d.type === 'http' || !d.totals) return null;
  if (d.type === 'ai') return <AiUsage d={d} showSubscriptions={showSubscriptions} />;
  if (d.type === 'mcp') return <McpUsage d={d} showSubscriptions={showSubscriptions} />;
  if (d.type === 'events') return <EventsUsage d={d} showSubscriptions={showSubscriptions} />;
  return null;
}

// the title of the figures of a type
export const typedUsageTitle = (type) => (type === 'ai' ? tr('AI usage') : type === 'mcp' ? tr('Tool calls') : type === 'events' ? tr('Events') : '');
