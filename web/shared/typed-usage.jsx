// What an api of an extension did, by its own figures — shared by the console and the portal: the
// completions, tokens and cost of an AI inference api, by model; the tool calls of an MCP server, by tool;
// the events published and consumed of an event broker proxy, by channel; and by subscription.
// (GET …/analytics/typed: server/domain/typed-analytics.js)
import React from 'react';
import { BarList, SERIES, StatTile, TimeSeries } from './charts.jsx';
import { fmtNumber } from './lib.js';
import { tr } from './i18n.jsx';

const usd = (v) => `$${(Number(v) || 0) < 1 ? (Number(v) || 0).toFixed(4) : (Number(v) || 0).toFixed(2)}`;
const bytes = (v) => {
  const n = Number(v) || 0;
  return n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 1e3 ? `${(n / 1e3).toFixed(1)} kB` : `${n} B`;
};

function Panel({ title, children }) {
  return (
    <div className="card">
      <div className="card-head">
        <h3>{title}</h3>
      </div>
      <div className="card-body">{children}</div>
    </div>
  );
}

export function TypedUsage({ d, showSubscriptions = true }) {
  if (!d || !d.type || d.type === 'http') return null;
  const bucket = d.range?.bucket || 'hour';
  if (d.type === 'ai') {
    const t = d.totals;
    return (
      <div className="col gap-16">
        <div className="grid-4">
          <StatTile label={tr('Completions')} value={fmtNumber(t.calls)} />
          <StatTile label={tr('Tokens in')} value={fmtNumber(t.input_tokens)} hint={tr('the prompts')} />
          <StatTile label={tr('Tokens out')} value={fmtNumber(t.output_tokens)} hint={tr('the answers')} />
          <StatTile label={tr('Cost')} value={usd(t.cost_usd)} hint={tr('as the providers price it')} />
        </div>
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
        <div className="grid-2">
          <Panel title={tr('By model')}>
            <BarList items={d.byModel.map((m) => ({ label: m.key, value: m.input_tokens + m.output_tokens, sub: `${fmtNumber(m.calls)} · ${usd(m.cost_usd)}` }))} />
          </Panel>
          {showSubscriptions && (
            <Panel title={tr('By subscription')}>
              <BarList items={d.bySubscription.map((s) => ({ label: s.label, value: s.input_tokens + s.output_tokens, sub: usd(s.cost_usd) }))} />
            </Panel>
          )}
        </div>
      </div>
    );
  }
  if (d.type === 'mcp') {
    return (
      <div className="col gap-16">
        <div className="grid-3">
          <StatTile label={tr('Tool calls')} value={fmtNumber(d.totals.tool_calls)} hint={tr('initialize and tools/list are not tool calls')} />
          <StatTile label={tr('Tools called')} value={fmtNumber(d.totals.tools)} />
        </div>
        <Panel title={tr('Tool calls')}>
          <TimeSeries data={d.series} bucket={bucket} series={[{ key: 'tool_calls', label: tr('Tool calls'), color: SERIES[0] }]} />
        </Panel>
        <div className="grid-2">
          <Panel title={tr('By tool')}>
            <BarList items={d.byTool.map((x) => ({ label: x.key, value: x.tool_calls }))} />
          </Panel>
          {showSubscriptions && (
            <Panel title={tr('By subscription')}>
              <BarList items={d.bySubscription.map((s) => ({ label: s.label, value: s.tool_calls }))} />
            </Panel>
          )}
        </div>
      </div>
    );
  }
  const t = d.totals;
  return (
    <div className="col gap-16">
      <div className="grid-3">
        <StatTile label={tr('Events published')} value={fmtNumber(t.published)} hint={t.publish_failed ? tr('{0} not published', [fmtNumber(t.publish_failed)]) : null} />
        <StatTile label={tr('Events consumed')} value={fmtNumber(t.consumed)} />
        <StatTile label={tr('Data')} value={bytes(t.bytes_in)} hint={tr('in · {0} out', [bytes(t.bytes_out)])} />
      </div>
      <Panel title={tr('Events')}>
        <TimeSeries
          data={d.series}
          bucket={bucket}
          series={[
            { key: 'published', label: tr('Events published'), color: SERIES[0] },
            { key: 'consumed', label: tr('Events consumed'), color: SERIES[1] },
          ]}
        />
      </Panel>
      <div className="grid-2">
        <Panel title={tr('By channel')}>
          <BarList items={d.byChannel.map((c) => ({ label: c.key, value: c.published + c.consumed, sub: tr('{0} published · {1} consumed', [fmtNumber(c.published), fmtNumber(c.consumed)]) }))} />
        </Panel>
        {showSubscriptions && (
          <Panel title={tr('By subscription')}>
            <BarList items={d.bySubscription.map((s) => ({ label: s.label, value: s.published + s.consumed, sub: tr('{0} published · {1} consumed', [fmtNumber(s.published), fmtNumber(s.consumed)]) }))} />
          </Panel>
        )}
      </div>
    </div>
  );
}

// the title of the figures of a type
export const typedUsageTitle = (type) => (type === 'ai' ? tr('AI usage') : type === 'mcp' ? tr('Tool calls') : type === 'events' ? tr('Events') : '');
