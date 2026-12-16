// What an api of an extension did, by its own figures — shared by the console and the portal — in views a
// row of buttons switches (in the url, ?tv=), each figure beside what it was the period before:
//  - an AI inference api: an overview (what it cost, its completions, its tokens — in, out, reasoning, read
//    from the cache —, their time and failures, its models over time, the budgets of its subscriptions),
//    its models and consumers (by model, by what was called, by subscription, by API, what moved most), its
//    performance (the percentiles of its time, its failures, why its answers ended, its errors), its
//    environmental footprint (emissions, energy, water — as the LLM extension estimates them);
//  - an MCP server: an overview (its messages, its tool calls, their failures and time, its tools over time),
//    its tools (their errors — the protocol's or the tool's —, their percentiles, what moved), its clients and
//    the methods of the protocol;
//  - an event broker proxy: an overview (its events, the time the broker takes to publish, the subscriptions
//    open), its channels and access modes, its brokers (their outages, their changes of state, the nodes),
//    its events (by type, content type, topic).
// (GET …/analytics/typed: server/domain/typed-analytics.js)
import React from 'react';
import { BarList, Delta, SERIES, StackedColumns, StatTile, TimeSeries } from './charts.jsx';
import { fmtDate, fmtNumber } from './lib.js';
import { tr } from './i18n.jsx';
import { useQuery } from './router.jsx';
import { ListToolbar, Pager, useLocalPaging } from './lists.jsx';
import { Seg } from './ui.jsx';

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

// an api or a subscription deleted since its calls: said, not named; a value the calls did not say (they
// were kept before it was), said so
const gone = (text) => (x) => (x.deleted ? { ...x, label: tr(text) } : x);
const apiLabel = gone('a deleted API');
const subLabel = gone('a deleted subscription');
const said = (x) => ({ ...x, label: x.key === '—' ? tr('not said') : x.label || x.key });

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

// the views of a type, in the url
function useView(views) {
  const [params, setParams] = useQuery();
  const asked = params.get('tv');
  const view = views.some((v) => v.value === asked) ? asked : views[0].value;
  return [view, (v) => setParams({ tv: v === views[0].value ? null : v })];
}

function Views({ views, view, onChange }) {
  return (
    <div className="row wrap">
      <Seg value={view} onChange={onChange} options={views} />
    </div>
  );
}

// a table of figures by a value of a dimension, searched and paged
function FigureTable({ rows, columns, label, placeholder }) {
  const page = useLocalPaging(rows, { local: true, size: 10, text: (x) => `${x.label || x.key}` });
  if (!rows?.length) return <p className="muted small">{tr('Nothing in this range.')}</p>;
  return (
    <div className="col gap-6">
      {rows.length > 10 && <ListToolbar paging={page} placeholder={placeholder || tr('search')} />}
      <div className="table-wrap">
        <table className="table small">
          <thead>
            <tr>
              <th>{label}</th>
              {columns.map((c) => (
                <th key={c.key} className="num">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {page.items.map((x) => (
              <tr key={x.key}>
                <td className={x.mono ? 'mono' : ''} style={{ overflowWrap: 'break-word', minWidth: 120 }}>
                  {x.label || x.key}
                </td>
                {columns.map((c) => (
                  <td key={c.key} className="num">
                    {(c.format || fmtNumber)(c.value ? c.value(x) : x[c.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 10 && <Pager paging={page} total={page.total} />}
    </div>
  );
}

// what moved most against the period before
function Trending({ items, format }) {
  if (!items?.length) return <p className="muted small">{tr('Nothing moved against the period before.')}</p>;
  return (
    <div className="col gap-6">
      {items.map((x) => (
        <div key={x.key} className="row small">
          <span className="grow" style={{ overflowWrap: 'anywhere' }}>
            {x.deleted ? tr('a deleted one') : x.label}
            <span className="faint"> · {format(x.value)}</span>
          </span>
          {x.new ? (
            <span className="tiny muted">{tr('new')}</span>
          ) : x.gone ? (
            <span className="tiny muted">{tr('none any more')}</span>
          ) : (
            <span className="tiny muted">
              {x.change > 0 ? '↑' : '↓'} {fmtNumber(Math.abs(x.change) * 100, Math.abs(x.change) < 0.1 ? 1 : 0)} %
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

// the series of the values of a dimension: its most important ones, the others together in gray
const dimSeries = (s) => (s?.keys || []).map((k, i) => ({ key: k.key, label: k.other ? tr('the others') : k.label, color: k.other ? 'var(--chart-other)' : SERIES[i % SERIES.length] }));

// ---------------------------------------------------------------- AI

function AiUsage({ d, showSubscriptions, budgets }) {
  const t = d.totals;
  const p = d.previous || {};
  const bucket = d.range?.bucket || 'hour';
  // the spend, unless the portal does not give it to its consumers (spend: false); a range without a
  // known price is ranked by its tokens
  const showSpend = d.spend !== false;
  const priced = showSpend && t.cost_usd > 0;
  const views = [
    { value: 'overview', label: tr('Overview') },
    { value: 'models', label: tr('Models and consumers') },
    { value: 'performance', label: tr('Performance and errors') },
    { value: 'footprint', label: tr('Footprint') },
  ];
  const [view, setView] = useView(views);
  const rank = (x) => ({
    label: x.label || x.key,
    value: priced ? x.cost_usd : x.tokens,
    sub: [tr('{0} tokens', [fmtNumber(x.tokens)]), priced && x.cost_per_1k_tokens_usd != null ? tr('{0} / 1k tokens', [fmtUsd(x.cost_per_1k_tokens_usd)]) : null, x.gwp_kgco2eq ? fmtCo2(x.gwp_kgco2eq) : null].filter(Boolean).join(' · '),
  });
  const moves = (m) => (priced && m?.spend ? { items: m.spend, format: fmtUsd } : { items: m?.tokens, format: (v) => tr('{0} tokens', [fmtNumber(v)]) });
  const modelSeries = priced && d.modelSeries?.spend ? d.modelSeries.spend : d.modelSeries?.tokens;
  const columns = [
    { key: 'calls', label: tr('Calls') },
    { key: 'tokens', label: tr('Tokens') },
    ...(showSpend ? [{ key: 'cost_usd', label: tr('Spend'), format: fmtUsd }, { key: 'cost_per_1k_tokens_usd', label: tr('$ / 1k tokens'), format: (v) => (v == null ? '—' : fmtUsd(v)) }] : []),
    { key: 'cache_rate', label: tr('From the cache'), format: fmtRate },
    { key: 'p95', label: tr('p95'), format: fmtMs },
    { key: 'failure_rate', label: tr('Failure rate'), format: fmtRate },
  ];
  return (
    <div className="col gap-16">
      <Views views={views} view={view} onChange={setView} />

      {view === 'overview' && (
        <>
          <div className="grid-4">
            {showSpend && (
              <StatTile
                label={tr('Spend')}
                value={fmtUsd(t.cost_usd)}
                delta={<Delta now={t.cost_usd} before={p.cost_usd} better="none" />}
                hint={t.priced ? tr('{0} a completion · {1} / 1k tokens · {2} a month at this pace', [fmtUsd(t.cost_per_call_usd), fmtUsd(t.cost_per_1k_tokens_usd), fmtUsd(t.projected_month_usd)]) : tr('as the LLM extension prices the models')}
              />
            )}
            <StatTile label={tr('Completions')} value={fmtNumber(t.calls)} delta={<Delta now={t.calls} before={p.calls} />} hint={tr('{0} failed · {1} on average', [fmtNumber(t.failed), fmtMs(t.avg_ms)])} />
            <StatTile label={tr('Tokens')} value={fmtNumber(t.tokens)} delta={<Delta now={t.tokens} before={p.tokens} better="none" />} hint={tr('{0} in · {1} out · {2} reasoning', [fmtNumber(t.input_tokens), fmtNumber(t.output_tokens), fmtNumber(t.reasoning_tokens)])} />
            <StatTile label={tr('Read from the cache')} value={fmtRate(t.cache_rate)} delta={<Delta now={t.cache_rate} before={p.cache_rate} />} hint={tr('of the tokens of the prompts: {0}', [fmtNumber(t.cached_tokens)])} />
            <StatTile label={tr('p95 latency')} value={fmtMs(t.p95)} delta={<Delta now={t.p95} before={p.p95} better="down" />} hint={tr('p50 {0} · p99 {1}', [fmtMs(t.p50), fmtMs(t.p99)])} />
            <StatTile label={tr('Failure rate')} value={fmtRate(t.failure_rate)} delta={<Delta now={t.failure_rate} before={p.failure_rate} better="down" />} hint={tr('{0} failed', [fmtNumber(t.failed)])} />
            {!showSpend && <StatTile label={tr('Emissions')} value={fmtCo2(t.gwp_kgco2eq)} delta={<Delta now={t.gwp_kgco2eq} before={p.gwp_kgco2eq} better="down" />} />}
            {showSpend && t.unpriced > 0 && <StatTile label={tr('Without a price')} value={fmtNumber(t.unpriced)} hint={tr('completions of a model without a known price')} />}
          </div>
          <div className={priced ? 'grid-2' : 'col'}>
            {priced && (
              <Panel title={tr('Spend')}>
                <TimeSeries data={d.series} bucket={bucket} minMax={0} formatValue={fmtUsd} series={[{ key: 'cost_usd', label: tr('Spend'), color: SERIES[0] }]} />
              </Panel>
            )}
            <Panel title={tr('Tokens')} hint={tr('in and out; read from the cache, and of reasoning, apart')}>
              <StackedColumns
                data={d.series}
                bucket={bucket}
                series={[
                  { key: 'uncached_tokens', label: tr('In'), color: SERIES[0] },
                  { key: 'cached_tokens', label: tr('In, from the cache'), color: SERIES[2] },
                  { key: 'answer_tokens', label: tr('Out'), color: SERIES[1] },
                  { key: 'reasoning_tokens', label: tr('Reasoning'), color: SERIES[3] },
                ]}
              />
            </Panel>
          </div>
          {modelSeries?.keys?.length > 0 && (
            <Panel title={priced ? tr('Spend by model') : tr('Tokens by model')}>
              <StackedColumns data={modelSeries.data} bucket={bucket} minMax={0} formatValue={priced ? fmtUsd : (v) => fmtNumber(v)} series={dimSeries(modelSeries)} />
            </Panel>
          )}
          {budgets?.length > 0 && <Budgets budgets={budgets} />}
        </>
      )}

      {view === 'models' && (
        <>
          <Panel title={tr('Models')}>
            <FigureTable rows={d.byModel} columns={columns} label={tr('Model')} placeholder={tr('search models')} />
          </Panel>
          <div className={d.byApi ? 'grid-3' : 'grid-2'}>
            {d.byApi && (
              <Panel title={priced ? tr('Spend by API') : tr('Tokens by API')}>
                <BarList items={d.byApi.map(apiLabel).map(rank)} formatValue={priced ? fmtUsd : (v) => fmtNumber(v)} />
              </Panel>
            )}
            <Panel title={tr('By what was called')} hint={tr('the chat, blocking or streamed, the embeddings…')}>
              <BarList items={(d.byEndpoint || []).map(said).map(rank)} formatValue={priced ? fmtUsd : (v) => fmtNumber(v)} />
            </Panel>
            {showSubscriptions && (
              <Panel title={priced ? tr('Spend by subscription') : tr('Tokens by subscription')}>
                <BarList items={d.bySubscription.map(subLabel).map(rank)} formatValue={priced ? fmtUsd : (v) => fmtNumber(v)} />
              </Panel>
            )}
          </div>
          <h3 className="mt-8">{tr('What moved most')}</h3>
          <div className={d.trending?.apis ? 'grid-3' : 'grid-2'}>
            <Panel title={tr('Models')} hint={tr('against the period before')}>
              <Trending {...moves(d.trending?.models)} />
            </Panel>
            {showSubscriptions && (
              <Panel title={tr('Subscriptions')} hint={tr('against the period before')}>
                <Trending {...moves(d.trending?.subscriptions)} />
              </Panel>
            )}
            {d.trending?.apis && (
              <Panel title={tr('APIs')} hint={tr('against the period before')}>
                <Trending {...moves(d.trending.apis)} />
              </Panel>
            )}
          </div>
        </>
      )}

      {view === 'performance' && (
        <>
          <div className="grid-4">
            <StatTile label={tr('p50 latency')} value={fmtMs(t.p50)} delta={<Delta now={t.p50} before={p.p50} better="down" />} />
            <StatTile label={tr('p95 latency')} value={fmtMs(t.p95)} delta={<Delta now={t.p95} before={p.p95} better="down" />} />
            <StatTile label={tr('Cut by a content filter')} value={fmtNumber(t.filtered)} delta={<Delta now={t.filtered} before={p.filtered} better="down" />} hint={tr('answers the provider ended by a filter')} />
            <StatTile label={tr('Cut by the length')} value={fmtNumber(t.truncated)} delta={<Delta now={t.truncated} before={p.truncated} better="down" />} hint={tr('answers that reached their maximum of tokens')} />
          </div>
          <div className="grid-2">
            <Panel title={tr('Latency')} hint={tr('percentiles of the time of a completion')}>
              <TimeSeries
                data={d.series}
                bucket={bucket}
                minMax={0}
                formatValue={fmtMs}
                series={[
                  { key: 'p50', label: 'p50', color: SERIES[0] },
                  { key: 'p95', label: 'p95', color: SERIES[1] },
                  { key: 'p99', label: 'p99', color: SERIES[2] },
                ]}
              />
            </Panel>
            <Panel title={tr('Completions')}>
              <TimeSeries
                data={d.series}
                bucket={bucket}
                series={[
                  { key: 'calls', label: tr('Completions'), color: SERIES[0] },
                  { key: 'failed', label: tr('Failed'), color: SERIES[1] },
                ]}
              />
            </Panel>
          </div>
          <div className="grid-2">
            <Panel title={tr('Most frequent errors')} hint={tr('of the calls still kept')}>
              <BarList items={(d.errors || []).map((e) => ({ label: e.key, value: e.count }))} empty={tr('No error')} />
            </Panel>
            <Panel title={tr('Why the answers ended')} hint={tr('of the calls still kept: stop, length, content_filter…')}>
              <BarList items={(d.finishReasons || []).map((e) => ({ label: e.key, value: e.count }))} />
            </Panel>
          </div>
        </>
      )}

      {view === 'footprint' && <Footprint d={d} showSpend={showSpend} />}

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

function Footprint({ d }) {
  const t = d.totals;
  const p = d.previous || {};
  const bucket = d.range?.bucket || 'hour';
  if (!(t.gwp_kgco2eq > 0 || t.energy_kwh > 0)) return <p className="muted small">{tr('No estimate in this range: the LLM extension has no data on these models, or did not estimate them.')}</p>;
  return (
    <>
      <div className="grid-4">
        <StatTile label={tr('Emissions')} value={fmtCo2(t.gwp_kgco2eq)} delta={<Delta now={t.gwp_kgco2eq} before={p.gwp_kgco2eq} better="down" />} hint={tr('{0} from making the hardware', [fmtCo2(t.gwp_embodied_kgco2eq)])} />
        <StatTile label={tr('Energy')} value={fmtEnergy(t.energy_kwh)} delta={<Delta now={t.energy_kwh} before={p.energy_kwh} better="down" />} hint={tr('the electricity the models drew')} />
        <StatTile label={tr('Water')} value={fmtWater(t.water_l)} delta={<Delta now={t.water_l} before={p.water_l} better="down" />} hint={tr('to cool the hardware and make its electricity')} />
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
      <Panel title={tr('Emissions by model')}>
        <BarList items={[...(d.byModel || [])].sort((a, b) => b.gwp_kgco2eq - a.gwp_kgco2eq).filter((m) => m.gwp_kgco2eq > 0).map((m) => ({ label: m.key, value: m.gwp_kgco2eq, sub: m.gwp_per_1k_tokens_g == null ? null : tr('{0} per 1k tokens', [fmtCo2(m.gwp_per_1k_tokens_g / 1000)]) }))} formatValue={fmtCo2} />
      </Panel>
    </>
  );
}

// the budgets of the plans of an AI api: the subscriptions closest to theirs, as the gateway counts them
function Budgets({ budgets }) {
  return (
    <Panel title={tr('Budgets')} hint={tr('the subscriptions closest to the budget of their plan, in its current period')}>
      <div className="col gap-12">
        {budgets.map((b) => (
          <div key={b.id} className="col gap-6">
            <div className="small bold">
              {b.plan_name} <span className="faint">· {b.name || b.id}</span>
            </div>
            {!b.partitions.length && <p className="faint small">{tr('Nothing spent in this period.')}</p>}
            {b.partitions.map((x) => {
              const pct = Math.min(100, x.share * 100);
              return (
                <div key={x.subscription}>
                  <div className="row small">
                    <span className="grow">{x.label}</span>
                    <span className="muted">
                      {[x.tokens?.allowed ? tr('{0} of {1} tokens', [fmtNumber(x.tokens.used), fmtNumber(x.tokens.allowed)]) : null, x.usd?.allowed ? tr('{0} of {1}', [fmtUsd(x.usd.used), fmtUsd(x.usd.allowed)]) : null].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                  <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={x.label}>
                    <div style={{ width: `${pct}%`, background: pct >= 100 ? 'var(--negative)' : pct >= 80 ? 'var(--warning)' : 'var(--accent)' }} />
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- MCP

function McpUsage({ d, showSubscriptions }) {
  const t = d.totals;
  const p = d.previous || {};
  const bucket = d.range?.bucket || 'hour';
  const views = [
    { value: 'overview', label: tr('Overview') },
    { value: 'tools', label: tr('Tools') },
    { value: 'clients', label: tr('Clients and methods') },
  ];
  const [view, setView] = useView(views);
  const toolLine = (x) => ({ label: x.label || x.key, value: x.tool_calls, sub: tr('{0} failed · {1}', [fmtNumber(x.failed), fmtMs(x.avg_ms)]) });
  return (
    <div className="col gap-16">
      <Views views={views} view={view} onChange={setView} />

      {view === 'overview' && (
        <>
          <div className="grid-4">
            <StatTile label={tr('MCP messages')} value={fmtNumber(t.messages)} delta={<Delta now={t.messages} before={p.messages} />} hint={tr('every method: initialize, tools/list, tools/call…')} />
            <StatTile label={tr('Tool calls')} value={fmtNumber(t.tool_calls)} delta={<Delta now={t.tool_calls} before={p.tool_calls} />} hint={tr('{0} tools called', [fmtNumber(t.tools)])} />
            <StatTile label={tr('Failure rate')} value={fmtRate(t.failure_rate)} delta={<Delta now={t.failure_rate} before={p.failure_rate} better="down" />} hint={tr('{0} refused by the protocol · {1} in error from their tool', [fmtNumber(t.protocol_errors), fmtNumber(t.tool_errors)])} />
            <StatTile label={tr('p95 latency')} value={fmtMs(t.p95)} delta={<Delta now={t.p95} before={p.p95} better="down" />} hint={tr('of a tool call · p50 {0}', [fmtMs(t.p50)])} />
            <StatTile label={tr('MCP clients')} value={fmtNumber(t.clients)} delta={<Delta now={t.clients} before={p.clients} />} hint={tr('as they name themselves: Claude, ChatGPT, Cursor…')} />
          </div>
          <Panel title={tr('MCP messages')}>
            <StackedColumns
              data={d.series}
              bucket={bucket}
              series={[
                { key: 'messages_ok', label: tr('Answered'), color: SERIES[0] },
                { key: 'messages_failed', label: tr('Failed'), color: SERIES[1] },
              ]}
            />
          </Panel>
          {d.toolSeries?.keys?.length > 0 && (
            <Panel title={tr('Tool calls by tool')}>
              <TimeSeries data={d.toolSeries.data} bucket={bucket} series={dimSeries(d.toolSeries)} />
            </Panel>
          )}
          <div className="grid-3">
            <Panel title={tr('Most called tools')}>
              <BarList items={d.byTool.map(toolLine)} />
            </Panel>
            <Panel title={tr('Failing tools')}>
              <BarList items={[...d.byTool].filter((x) => x.failed).sort((a, b) => b.failed - a.failed).map((x) => ({ label: x.key, value: x.failed, sub: tr('{0} of its calls', [fmtRate(x.failure_rate)]) }))} empty={tr('No failure')} />
            </Panel>
            <Panel title={tr('Slowest tools')} hint={tr('their p95')}>
              <BarList items={[...d.byTool].filter((x) => x.p95 != null).sort((a, b) => b.p95 - a.p95).map((x) => ({ label: x.key, value: x.p95, sub: tr('p50 {0}', [fmtMs(x.p50)]) }))} formatValue={fmtMs} />
            </Panel>
          </div>
        </>
      )}

      {view === 'tools' && (
        <>
          <Panel title={tr('Tools')}>
            <FigureTable
              rows={d.byTool.map((x) => ({ ...x, mono: true }))}
              label={tr('Tool')}
              placeholder={tr('search tools')}
              columns={[
                { key: 'tool_calls', label: tr('Calls') },
                { key: 'protocol_errors', label: tr('Protocol errors') },
                { key: 'tool_errors', label: tr('Tool errors') },
                { key: 'failure_rate', label: tr('Failure rate'), format: fmtRate },
                { key: 'p50', label: 'p50', format: fmtMs },
                { key: 'p95', label: 'p95', format: fmtMs },
                { key: 'p99', label: 'p99', format: fmtMs },
              ]}
            />
          </Panel>
          <div className="grid-2">
            <Panel title={tr('Latency')} hint={tr('percentiles of the time of a tool call')}>
              <TimeSeries
                data={d.series}
                bucket={bucket}
                minMax={0}
                formatValue={fmtMs}
                series={[
                  { key: 'p50', label: 'p50', color: SERIES[0] },
                  { key: 'p95', label: 'p95', color: SERIES[1] },
                  { key: 'p99', label: 'p99', color: SERIES[2] },
                ]}
              />
            </Panel>
            <Panel title={tr('Failure rate')} hint={tr('of the tool calls, in %')}>
              <TimeSeries data={d.series} bucket={bucket} minMax={0} formatValue={(v) => `${fmtNumber(v, 1)} %`} series={[{ key: 'failure_rate', label: tr('Failure rate'), color: SERIES[1] }]} />
            </Panel>
          </div>
          <div className="grid-2">
            <Panel title={tr('Most frequent errors')} hint={tr('of the calls still kept')}>
              <BarList items={(d.errors || []).map((e) => ({ label: e.key, value: e.count }))} empty={tr('No error')} />
            </Panel>
            <Panel title={tr('What moved most')} hint={tr('the tool calls, against the period before')}>
              <Trending items={d.trending?.tools} format={(v) => tr('{0} calls', [fmtNumber(v)])} />
            </Panel>
          </div>
        </>
      )}

      {view === 'clients' && (
        <>
          <Panel title={tr('MCP clients')} hint={tr('as their clientInfo names them')}>
            <FigureTable
              rows={(d.byClient || []).map(said)}
              label={tr('Client')}
              placeholder={tr('search clients')}
              columns={[
                { key: 'messages', label: tr('Messages') },
                { key: 'tool_calls', label: tr('Tool calls') },
                { key: 'failed', label: tr('Failures') },
                { key: 'avg_ms', label: tr('Average'), format: fmtMs },
              ]}
            />
          </Panel>
          <div className={d.byApi ? 'grid-3' : showSubscriptions ? 'grid-2' : 'col'}>
            <Panel title={tr('Methods')} hint={tr('the messages of the protocol')}>
              <BarList items={(d.byMethod || []).map(said).map((x) => ({ label: x.label, value: x.messages, sub: x.messages_failed ? tr('{0} failed', [fmtNumber(x.messages_failed)]) : null }))} />
            </Panel>
            {d.byApi && (
              <Panel title={tr('By API')}>
                <BarList items={d.byApi.map(apiLabel).map(toolLine)} />
              </Panel>
            )}
            {showSubscriptions && (
              <Panel title={tr('By subscription')}>
                <BarList items={d.bySubscription.map(subLabel).map(toolLine)} />
              </Panel>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- events

function EventsUsage({ d, showSubscriptions }) {
  const t = d.totals;
  const p = d.previous || {};
  const bucket = d.range?.bucket || 'hour';
  const views = [
    { value: 'overview', label: tr('Overview') },
    { value: 'channels', label: tr('Channels and access') },
    ...(d.byBroker ? [{ value: 'brokers', label: tr('Brokers') }] : []),
    { value: 'events', label: tr('Events and topics') },
  ];
  const [view, setView] = useView(views);
  const moved = (x) => ({ label: x.label || x.key, value: x.published + x.consumed, sub: tr('{0} published · {1} consumed', [fmtNumber(x.published), fmtNumber(x.consumed)]) + (x.publish_failed ? ` · ${tr('{0} refused', [fmtNumber(x.publish_failed)])}` : '') });
  const columns = [
    { key: 'published', label: tr('Published') },
    { key: 'consumed', label: tr('Consumed') },
    { key: 'publish_failed', label: tr('Refused') },
    { key: 'failure_rate', label: tr('Failure rate'), format: fmtRate },
    { key: 'publish_avg_ms', label: tr('Latency'), format: fmtMs },
    { key: 'subscriptions_opened', label: tr('Subscriptions') },
    { key: 'bytes_in', label: tr('Bytes in'), format: bytes },
    { key: 'bytes_out', label: tr('Bytes out'), format: bytes },
  ];
  // a narrow panel: what moved, and how it went
  const narrow = columns.filter((c) => ['published', 'consumed', 'publish_failed', 'publish_avg_ms'].includes(c.key));
  const table = (rows, label, placeholder, cols = columns) => <FigureTable rows={(rows || []).map(said).map((x) => ({ ...x, mono: true }))} columns={cols} label={label} placeholder={placeholder} />;
  return (
    <div className="col gap-16">
      <Views views={views} view={view} onChange={setView} />

      {view === 'overview' && (
        <>
          <div className="grid-4">
            <StatTile label={tr('Events published')} value={fmtNumber(t.published)} delta={<Delta now={t.published} before={p.published} />} hint={tr('{0} refused · {1} of the publications', [fmtNumber(t.publish_failed), fmtRate(t.failure_rate)])} />
            <StatTile label={tr('Events consumed')} value={fmtNumber(t.consumed)} delta={<Delta now={t.consumed} before={p.consumed} />} hint={tr('{0} acknowledged to the broker', [fmtNumber(t.acked)])} />
            <StatTile label={tr('Publish latency')} value={fmtMs(t.publish_avg_ms)} delta={<Delta now={t.publish_avg_ms} before={p.publish_avg_ms} better="down" />} hint={tr('a batch, on average · the slowest {0}', [fmtMs(t.publish_ms_max)])} />
            <StatTile label={tr('Subscriptions open')} value={fmtNumber(t.subscriptions_open_max)} delta={<Delta now={t.subscriptions_opened} before={p.subscriptions_opened} better="none" />} hint={tr('at most at once · {0} opened', [fmtNumber(t.subscriptions_opened)])} />
            <StatTile label={tr('Data')} value={bytes(t.bytes_in)} hint={tr('in · {0} out', [bytes(t.bytes_out)])} />
            {t.outages !== undefined && <StatTile label={tr('Broker outages')} value={fmtNumber(t.outages)} hint={tr('a connection to a broker lost')} />}
          </div>
          <Panel title={tr('Events')}>
            <TimeSeries
              data={d.series}
              bucket={bucket}
              series={[
                { key: 'published', label: tr('Events published'), color: SERIES[0] },
                { key: 'consumed', label: tr('Events consumed'), color: SERIES[1] },
                { key: 'publish_failed', label: tr('Events refused'), color: SERIES[2] },
              ]}
            />
          </Panel>
          <div className="grid-2">
            <Panel title={tr('Publish latency')} hint={tr('the time the broker takes for a batch')}>
              <TimeSeries
                data={d.series}
                bucket={bucket}
                minMax={0}
                formatValue={fmtMs}
                series={[
                  { key: 'publish_avg_ms', label: tr('On average'), color: SERIES[0] },
                  { key: 'publish_ms_max', label: tr('The slowest'), color: SERIES[1] },
                ]}
              />
            </Panel>
            <Panel title={tr('Subscriptions open')} hint={tr('the streams of the consumers, at most at once')}>
              <TimeSeries data={d.series} bucket={bucket} series={[{ key: 'subscriptions_open', label: tr('Subscriptions open'), color: SERIES[0] }]} />
            </Panel>
          </div>
          <div className={showSubscriptions ? 'grid-3' : 'grid-2'}>
            <Panel title={tr('Busiest channels')}>
              <BarList items={d.byChannel.map(moved)} />
            </Panel>
            <Panel title={tr('Busiest topics')}>
              <BarList items={(d.byTopic || []).map(said).map(moved)} />
            </Panel>
            {showSubscriptions && (
              <Panel title={tr('Busiest subscriptions')}>
                <BarList items={d.bySubscription.map(subLabel).map(moved)} />
              </Panel>
            )}
          </div>
          <div className="grid-2">
            <Panel title={tr('What moved most')} hint={tr('the channels, against the period before')}>
              <Trending items={d.trending?.channels} format={(v) => tr('{0} events', [fmtNumber(v)])} />
            </Panel>
            {showSubscriptions && (
              <Panel title={tr('What moved most')} hint={tr('the subscriptions, against the period before')}>
                <Trending items={d.trending?.subscriptions} format={(v) => tr('{0} events', [fmtNumber(v)])} />
              </Panel>
            )}
          </div>
        </>
      )}

      {view === 'channels' && (
        <>
          <Panel title={tr('Channels')}>{table(d.byChannel, tr('Channel'), tr('search channels'))}</Panel>
          <Panel title={tr('Access modes')} hint={tr('how the events were published and read: http, ndjson, sse, websocket…')}>
            {table(d.byAccess, tr('Access'))}
          </Panel>
          <div className={d.byApi && showSubscriptions ? 'grid-2' : 'col'}>
            {d.byApi && (
              <Panel title={tr('By API')}>
                <BarList items={d.byApi.map(apiLabel).map(moved)} />
              </Panel>
            )}
            {showSubscriptions && (
              <Panel title={tr('By subscription')}>
                <BarList items={d.bySubscription.map(subLabel).map(moved)} />
              </Panel>
            )}
          </div>
        </>
      )}

      {view === 'brokers' && (
        <>
          <Panel title={tr('Brokers')} hint={tr('what went through each connection')}>
            {table(d.byBroker, tr('Broker'), tr('search brokers'))}
          </Panel>
          <div className="grid-2">
            <Panel title={tr('Kinds of broker')}>{table(d.byBrokerKind, tr('Kind'), null, narrow)}</Panel>
            <Panel title={tr('Gateway nodes')}>{table(d.byNode, tr('Node'), null, narrow)}</Panel>
          </div>
          <Panel title={tr('Changes of state')} hint={tr('of the connections to the brokers: connected, unavailable, closed')}>
            <BrokerStates changes={d.brokerStates || []} />
          </Panel>
        </>
      )}

      {view === 'events' && (
        <>
          <Panel title={tr('Types of event')} hint={tr('the type of the CloudEvents')}>
            {table(d.byEventType, tr('Type'), tr('search types'))}
          </Panel>
          <Panel title={tr('Content types')} hint={tr('the media type of the data of the events')}>
            {table(d.byContentType, tr('Content type'))}
          </Panel>
          <Panel title={tr('Topics')} hint={tr('topics, queues, streams, addresses')}>
            {table(d.byTopic, tr('Topic'), tr('search topics'))}
          </Panel>
        </>
      )}
    </div>
  );
}

function BrokerStates({ changes }) {
  const page = useLocalPaging(changes, { local: true, size: 10, text: (c) => `${c.label} ${c.state} ${c.previous || ''} ${c.node || ''} ${c.error || ''}` });
  if (!changes.length) return <p className="muted small">{tr('No change of state in this range.')}</p>;
  return (
    <div className="col gap-6">
      <ListToolbar paging={page} placeholder={tr('search brokers, states, errors')} />
      <div className="table-wrap">
        <table className="table small">
          <thead>
            <tr>
              <th>{tr('When')}</th>
              <th>{tr('Broker')}</th>
              <th>{tr('State')}</th>
              <th>{tr('Was')}</th>
              <th>{tr('Node')}</th>
              <th>{tr('Error')}</th>
            </tr>
          </thead>
          <tbody>
            {page.items.map((c, i) => (
              <tr key={`${c.at}-${c.connection}-${i}`}>
                <td>{fmtDate(c.at)}</td>
                <td>{c.label}</td>
                <td>
                  <span className={c.state === 'connected' ? 'positive-text' : c.state === 'unavailable' ? 'negative-text' : 'muted'}>
                    {c.state === 'connected' ? '● ' : c.state === 'unavailable' ? '▲ ' : '○ '}
                    {c.state}
                  </span>
                </td>
                <td className="muted">{c.previous || '—'}</td>
                <td className="mono">{c.node || '—'}</td>
                <td className="small" style={{ overflowWrap: 'anywhere' }}>
                  {c.error || ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager paging={page} total={page.total} />
    </div>
  );
}

export function TypedUsage({ d, showSubscriptions = true, budgets = null }) {
  if (!d || !d.type || d.type === 'http' || !d.totals) return null;
  if (d.type === 'ai') return <AiUsage d={d} showSubscriptions={showSubscriptions} budgets={budgets || d.budgets} />;
  if (d.type === 'mcp') return <McpUsage d={d} showSubscriptions={showSubscriptions} />;
  if (d.type === 'events') return <EventsUsage d={d} showSubscriptions={showSubscriptions} />;
  return null;
}

// the title of the figures of a type
export const typedUsageTitle = (type) => (type === 'ai' ? tr('AI usage') : type === 'mcp' ? tr('Tool calls') : type === 'events' ? tr('Events') : '');
