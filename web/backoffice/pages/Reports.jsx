import React, { useState } from 'react';
import { Link, useQuery } from '../../shared/router.jsx';
import { Badge, Callout, Empty, Field, Icon, Input, Loader, Modal, Seg, Select, Switch, TagsInput, errorMessage, useConfirm, useLoad, useToast } from '../../shared/ui.jsx';
import { StatTile } from '../../shared/charts.jsx';
import { fmtCo2, fmtEnergy, fmtUsd, fmtWater } from '../../shared/typed-usage.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../shared/lists.jsx';
import { fmtDate, locale } from '../../shared/lib.js';
import { useWs } from '../context.jsx';
import { PageHead } from '../layout.jsx';
import { dashboardsPath } from '../insights.jsx';
import { tr, Tr } from '../../shared/i18n.jsx';

// Usage reports, for the business: the calls of a period, grouped, split, compared with the period
// before, counted as the usage billing counts them, with the prices of the plans — to read here, or
// to download as a spreadsheet or CSV. Everything it shows is in the url: a report is a link.

const PERIODS = [
  { value: 'last-month', label: tr('Last month') },
  { value: 'this-month', label: tr('This month') },
  { value: 'last-quarter', label: tr('Last quarter') },
  { value: 'this-quarter', label: tr('This quarter') },
  { value: 'last-year', label: tr('Last year') },
  { value: 'this-year', label: tr('This year') },
  { value: 'last-30-days', label: tr('Last 30 days') },
  { value: 'custom', label: tr('From… to…') },
];
const GROUPS = [
  { value: 'api', label: tr('By API') },
  { value: 'plan', label: tr('By plan') },
  { value: 'application', label: tr('By application') },
  { value: 'team', label: tr('By team') },
  { value: 'subscription', label: tr('By subscription') },
];
const SPLITS = [
  { value: 'none', label: tr('Whole period') },
  { value: 'month', label: tr('Month by month') },
  { value: 'week', label: tr('Week by week') },
  { value: 'day', label: tr('Day by day') },
];
// the columns of the buckets shown here; more, in the spreadsheet
const MAX_BUCKETS = 12;
const DIMS = { api: ['api'], plan: ['api', 'plan'], application: ['application', 'team'], team: ['team'], subscription: ['application', 'api', 'plan'] };
const DIM_LABELS = { api: tr('API'), plan: tr('Plan'), application: tr('Application'), team: tr('Team') };

const count = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString(locale(), { maximumFractionDigits: 0 }));
const money = (n, currency) => Number(n || 0).toLocaleString(locale(), { style: 'currency', currency, maximumFractionDigits: 2 });
const percent = (v, signed = false) =>
  v === null || v === undefined ? '—' : `${signed && v > 0 ? '+' : ''}${(v * 100).toLocaleString(locale(), { maximumFractionDigits: 1 })} %`;
// a day as the time zone of the report reads it
const day = (iso, tz = 'UTC') => new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
// the last day of a period, its end being the first instant after it
const lastDay = (iso, tz) => day(new Date(new Date(iso).getTime() - 1).toISOString(), tz);
// the time zones the browser knows, for the list of the field
export const TIME_ZONES = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC'];

export function ReportsPage() {
  const { wapi, slug, ws, isAdmin } = useWs();
  const [params, setParams] = useQuery();
  const scope = useLoad(() => wapi.get('/analytics/scope'), [slug]);
  const period = params.get('period') || (params.get('from') ? 'custom' : 'last-month');
  const by = params.get('by') || 'api';
  const split = params.get('split') || 'none';
  const compare = params.get('compare') === 'true';
  // the time zone asked for; none, the workspace's
  const timezone = params.get('timezone') || '';
  const [zone, setZone] = useState(timezone);
  const f = Object.fromEntries(['api', 'plan', 'application', 'team', 'subscription'].map((k) => [k, params.get(k) || '']));
  const [from, setFrom] = useState(params.get('from') || '');
  const [to, setTo] = useState(params.get('to') || '');
  const q = new URLSearchParams({ by, split, ...(compare ? { compare: 'true' } : {}), ...(timezone ? { timezone } : {}) });
  if (period === 'custom') {
    if (params.get('from')) q.set('from', params.get('from'));
    if (params.get('to')) q.set('to', params.get('to'));
  } else q.set('period', period);
  for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
  const ready = period !== 'custom' || (params.get('from') && params.get('to'));
  const state = useLoad(() => (ready ? wapi.get(`/reports/usage?${q}`) : Promise.resolve(null)), [slug, q.toString()]);
  const reset = { rep_page: null };
  const set = (patch) => setParams({ ...patch, ...reset });
  const apis = scope.data?.apis || [];
  const plans = apis.find((a) => a.id === f.api)?.plans || [];
  const download = (format) => `/backoffice/api/workspaces/${slug}/reports/usage?${new URLSearchParams({ ...Object.fromEntries(q), format })}`;
  return (
    <div className="page">
      <PageHead
        title={tr('Reports')}
        sub={tr('The usage of the APIs over a period, for the business: grouped, compared with the period before, counted as the usage billing counts it — to analyse it, or to prepare the invoices.')}
        actions={
          ready && (
            <>
              <a className="btn" href={download('csv')} download>
                <Icon name="download" /> {tr('CSV')}
              </a>
              <a className="btn primary" href={download('xlsx')} download>
                <Icon name="download" /> {tr('Spreadsheet (.xlsx)')}
              </a>
            </>
          )
        }
      />
      <div className="col gap-16">
        <div className="row wrap">
          <Select value={period} onChange={(v) => set({ period: v === 'custom' ? 'custom' : v, from: null, to: null })} options={PERIODS} style={{ width: 170 }} aria-label={tr('period')} />
          {period === 'custom' && (
            <span className="row gap-6">
              <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={tr('from')} style={{ width: 160 }} />
              <span className="muted">→</span>
              <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label={tr('to, included')} style={{ width: 160 }} />
              <button className="btn sm" disabled={!from || !to} onClick={() => set({ period: 'custom', from, to })}>
                {tr('Apply')}
              </button>
            </span>
          )}
          <Select value={by} onChange={(v) => set({ by: v })} options={GROUPS} style={{ width: 180 }} aria-label={tr('group by')} />
          <Select value={split} onChange={(v) => set({ split: v === 'none' ? null : v })} options={SPLITS} style={{ width: 170 }} aria-label={tr('split by')} />
          <Switch checked={compare} onChange={(v) => set({ compare: v ? 'true' : null })} label={tr('Compare with the period before')} />
          <span className="row gap-6">
            <Input value={zone} onChange={setZone} list="report-zones" placeholder={ws.timezone || 'UTC'} aria-label={tr('time zone')} style={{ width: 190 }} />
            <datalist id="report-zones">
              {TIME_ZONES.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
            {zone !== timezone && (
              <button className="btn sm" onClick={() => set({ timezone: zone || null })}>
                {tr('Apply')}
              </button>
            )}
          </span>
        </div>
        <div className="row wrap">
          <Select
            value={f.api}
            onChange={(v) => set({ api: v, plan: null, subscription: null })}
            options={[{ value: '', label: tr('All APIs') }, ...apis.map((a) => ({ value: a.id, label: `${a.name} ${a.version}` }))]}
            style={{ width: 220 }}
            aria-label={tr('only the API')}
          />
          {f.api && (
            <Select value={f.plan} onChange={(v) => set({ plan: v })} options={[{ value: '', label: tr('All plans') }, ...plans.map((p) => ({ value: p.id, label: p.name }))]} style={{ width: 180 }} aria-label={tr('only the plan')} />
          )}
          <Select
            value={f.application}
            onChange={(v) => set({ application: v })}
            options={[{ value: '', label: tr('All applications') }, ...(scope.data?.applications || []).map((a) => ({ value: a.id, label: a.name }))]}
            style={{ width: 200 }}
            aria-label={tr('only the application')}
          />
          <Select
            value={f.team}
            onChange={(v) => set({ team: v })}
            options={[{ value: '', label: tr('All teams') }, ...(scope.data?.teams || []).filter((t) => !t.personal).map((t) => ({ value: t.id, label: t.name }))]}
            style={{ width: 180 }}
            aria-label={tr('only the team')}
          />
          {f.subscription && (
            <Badge kind="info">
              <Tr text={'subscription {0}'} args={[f.subscription]} />{' '}
              <button className="btn xs ghost icon" onClick={() => set({ subscription: null })} aria-label={tr('every subscription')}>
                <Icon name="x" size={12} />
              </button>
            </Badge>
          )}
        </div>
        {!ready ? (
          <div className="card">
            <Empty title={tr('Choose the first and the last day')} icon="chart" />
          </div>
        ) : (
          <Loader state={state}>{(r) => <Report r={r} slug={slug} />}</Loader>
        )}
        {isAdmin && <MonthlyEmails current={{ by, split, compare, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) }} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- monthly emails

const FORMATS = [
  { value: 'xlsx', label: tr('Spreadsheet (.xlsx)') },
  { value: 'csv', label: tr('CSV') },
];

// a report sent each month, for the month before, in the time zone of the workspace: what it asks, to whom
function ScheduleModal({ value, onClose, onSaved }) {
  const { wapi } = useWs();
  const toast = useToast();
  const [v, setV] = useState({ name: '', recipients: [], lang: 'en', enabled: true, ...value, params: { format: 'xlsx', ...(value.params || {}) } });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      if (v.id) await wapi.put(`/report-schedules/${v.id}`, { name: v.name, recipients: v.recipients, lang: v.lang, enabled: v.enabled, params: v.params });
      else await wapi.post('/report-schedules', v);
      toast(tr('Monthly email saved'));
      onSaved();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const p = v.params;
  return (
    <Modal
      title={v.id ? tr('A monthly email') : tr('Send this report each month')}
      onClose={onClose}
      size="wide"
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {tr('Cancel')}
          </button>
          <button className="btn primary" disabled={busy || !v.name.trim() || !v.recipients.length} onClick={save}>
            {tr('Save')}
          </button>
        </>
      }
    >
      <p className="muted small" style={{ margin: 0 }}>
        {tr('Sent at the start of each month for the month before, in the time zone of the workspace: a summary in the body, the whole report attached. The first one goes when the next month starts; Send now tries it at once.')}
      </p>
      <Field label={tr('Name')}>
        <Input value={v.name} onChange={(name) => setV({ ...v, name })} placeholder={tr('e.g. Finance, the usage by plan')} autoFocus />
      </Field>
      <Field label={tr('To')} hint={tr('any address — 20 at most; an address without an account in the console receives it too')}>
        <TagsInput value={v.recipients} onChange={(recipients) => setV({ ...v, recipients })} placeholder={tr('finance@acme.com, and others: Enter after each')} />
      </Field>
      <Field label={tr('The report')}>
        <div className="muted small">
          {tr('grouped by {0}', [p.by || 'api'])}
          {p.split && p.split !== 'none' ? ` · ${tr('split by {0}', [p.split])}` : ''}
          {p.compare ? ` · ${tr('compared with the month before')}` : ''}
          {FILTER_KEYS.filter((k) => p[k]).map((k) => ` · ${k} ${p[k]}`)}
        </div>
      </Field>
      <div className="row wrap gap-16">
        <Field label={tr('Attached')}>
          <Seg value={p.format || 'xlsx'} onChange={(format) => setV({ ...v, params: { ...p, format } })} options={FORMATS} />
        </Field>
        <Field label={tr('Language of the email')}>
          <Seg
            value={v.lang}
            onChange={(lang) => setV({ ...v, lang })}
            options={[
              { value: 'en', label: 'English' },
              { value: 'fr', label: 'Français' },
            ]}
          />
        </Field>
      </div>
      <Switch checked={v.enabled} onChange={(enabled) => setV({ ...v, enabled })} label={v.enabled ? tr('Sent each month') : tr('Paused')} />
    </Modal>
  );
}

const FILTER_KEYS = ['api', 'plan', 'application', 'team', 'subscription'];

// the reports the workspace sends each month — its administrators set them
function MonthlyEmails({ current }) {
  const { wapi, slug, ws } = useWs();
  const toast = useToast();
  const confirm = useConfirm();
  const state = useLoad(() => wapi.get('/report-schedules'), [slug]);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(null);
  const page = useLocalPaging(state.data, { prefix: 'rsched', size: 10, text: (s) => `${s.name} ${s.recipients.join(' ')} ${s.params.by} ${s.params.format}` });
  const send = async (s) => {
    setBusy(s.id);
    try {
      const r = await wapi.post(`/report-schedules/${s.id}/send`);
      const sent = r.results.filter((x) => x.status === 'sent').length;
      toast(r.results.some((x) => x.status === 'kept') ? tr('No email transport: the emails are kept in Global settings › Email') : tr('The report of {0} sent to {1} of {2}', [r.month, sent, r.results.length]), sent || r.results.some((x) => x.status === 'kept') ? 'info' : 'error');
      state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };
  const remove = async (s) => {
    if (!(await confirm({ title: tr('Delete the monthly email {0}?', [s.name]), message: tr('Nothing more is sent to {0}.', [s.recipients.join(', ')]), danger: true, confirmLabel: tr('Delete') }))) return;
    await wapi.del(`/report-schedules/${s.id}`);
    state.reload();
  };
  return (
    <div className="card">
      <div className="card-head">
        <Icon name="inbox" />
        <h3 className="grow">{tr('Monthly emails')}</h3>
        <button className="btn sm" onClick={() => setEditing({ params: current })}>
          <Icon name="plus" /> {tr('Send this report each month')}
        </button>
      </div>
      <div className="card-body col gap-8">
        <p className="muted small" style={{ margin: 0 }}>
          <Tr text={'At the start of each month, the report of the month before — in {0} — to the addresses given: a summary, the file attached.'} args={[ws.timezone || 'UTC']} />
        </p>
        <Loader state={state}>
          {(list) =>
            list.length ? (
              <>
                {list.length > 10 && <ListToolbar paging={page} placeholder={tr('search names, addresses')} />}
                {page.items.map((s) => (
                  <div key={s.id} className="panel row wrap gap-8">
                    <div className="grow col gap-4" style={{ minWidth: 0 }}>
                      <div className="row gap-6">
                        <span className="bold">{s.name}</span>
                        {!s.enabled && <Badge>{tr('paused')}</Badge>}
                        <span className="faint small">
                          {tr('by {0}', [s.params.by])} · {s.params.format}
                        </span>
                      </div>
                      <div className="muted small ellipsis">{s.recipients.join(', ')}</div>
                      <div className="faint small">
                        {s.last_sent_at ? tr('last sent {0}', [fmtDate(s.last_sent_at)]) : tr('not sent yet')}
                        {s.last_month ? ` · ${tr('done up to {0}', [s.last_month])}` : ''}
                      </div>
                      {s.last_error && <div className="small" style={{ color: 'var(--negative-text)' }}>{s.last_error}</div>}
                    </div>
                    <button className="btn sm" disabled={busy === s.id} onClick={() => send(s)}>
                      <Icon name="play" /> {tr('Send now')}
                    </button>
                    <button className="btn sm ghost" onClick={() => setEditing(s)}>
                      {tr('Edit')}
                    </button>
                    <button className="btn sm ghost icon" onClick={() => remove(s)} aria-label={tr('delete')}>
                      <Icon name="trash" />
                    </button>
                  </div>
                ))}
                {list.length > 10 && <Pager paging={page} total={page.total} />}
              </>
            ) : (
              <p className="faint small" style={{ margin: 0 }}>
                {tr('None yet: set the report above, then Send this report each month.')}
              </p>
            )
          }
        </Loader>
      </div>
      {editing && (
        <ScheduleModal
          value={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            state.reload();
          }}
        />
      )}
    </div>
  );
}

function Report({ r, slug }) {
  const page = useLocalPaging(r.rows, { prefix: 'rep', size: 25, text: (x) => Object.values(x.names).join(' ') });
  const t = r.totals;
  const buckets = r.split !== 'none' && r.buckets.length <= MAX_BUCKETS ? r.buckets : [];
  const dims = DIMS[r.by];
  const change = t.previous_calls ? (t.calls - t.previous_calls) / t.previous_calls : null;
  // a row in the dashboards: its filters, the period of the report
  const toDashboards = (x) => {
    const ids = x.ids || {};
    const base = dashboardsPath(slug, { api: ids.api, plan: ids.plan, application: ids.application, subscription: ids.subscription });
    return `${base}${base.includes('?') ? '&' : '?'}range=custom&from=${encodeURIComponent(r.period.from)}&to=${encodeURIComponent(r.period.to)}`;
  };
  return (
    <div className="col gap-16">
      <div className="muted small">
        <Tr text={'From {0} to {1}, {2}'} args={[day(r.period.from, r.timezone), lastDay(r.period.to, r.timezone), r.timezone || 'UTC']} />
        {r.previous && (
          <>
            {' · '}
            <Tr text={'compared with {0} to {1}'} args={[day(r.previous.from, r.timezone), lastDay(r.previous.to, r.timezone)]} />
          </>
        )}
      </div>
      {/* read in a zone that is not UTC, from days the retention compacted: said */}
      {!r.exact && (r.notes || []).length > 0 && (
        <Callout kind="warning" title={tr('Approximate in this time zone')}>
          {r.notes.map((n) => (
            <div key={n} className="small">
              {n}
            </div>
          ))}
        </Callout>
      )}
      <div className="grid-4">
        <StatTile
          label={tr('Calls')}
          value={count(t.calls)}
          hint={r.previous ? (t.previous_calls ? tr('{0} against the period before', [percent(change, true)]) : tr('none the period before')) : tr('{0} successful', [count(t.success)])}
        />
        <StatTile label={tr('Errors')} value={count(t.errors)} hint={tr('{0} of the calls', [percent(t.calls ? t.errors / t.calls : 0)])} />
        <StatTile label={tr('Billed calls')} value={count(t.billed)} hint={tr('what the usage prices of the plans count')} />
        <StatTile
          label={tr('Usage amount')}
          value={r.currencies.length ? r.currencies.map((c) => money(t.amounts[c], c)).join(' · ') : '—'}
          hint={r.currencies.length ? tr('at the price per call of the plans') : tr('no plan of this report has a usage price')}
        />
      </div>
      {/* what the apis of the extensions did, by their own figures */}
      {(r.ai || r.mcp || r.events) && (
        <div className="grid-4">
          {r.ai && <StatTile label={tr('AI spend')} value={fmtUsd(t.cost_usd)} hint={tr('{0} completions · {1} tokens', [count(t.ai_events), count(t.input_tokens + t.output_tokens)])} />}
          {r.ai && <StatTile label={tr('AI emissions')} value={fmtCo2(t.gwp_kgco2eq)} hint={tr('{0} · {1} of water', [fmtEnergy(t.energy_kwh), fmtWater(t.water_l)])} />}
          {r.mcp && <StatTile label={tr('Tool calls')} value={count(t.tool_calls)} hint={tr('of the MCP servers')} />}
          {r.events && <StatTile label={tr('Events published')} value={count(t.events_published)} hint={tr('{0} consumed', [count(t.events_consumed)])} />}
        </div>
      )}
      <div className="card">
        <ListToolbar paging={page} placeholder={tr('search the rows')} />
        {page.items.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  {dims.map((d) => (
                    <th key={d}>{DIM_LABELS[d]}</th>
                  ))}
                  <th className="num">{tr('Calls')}</th>
                  {r.previous && <th className="num">{tr('Change')}</th>}
                  <th className="num">{tr('Errors')}</th>
                  <th className="num">{tr('Billed calls')}</th>
                  {r.ai && <th className="num">{tr('AI tokens')}</th>}
                  {r.ai && <th className="num">{tr('AI spend')}</th>}
                  {r.ai && <th className="num">{tr('AI emissions')}</th>}
                  {r.mcp && <th className="num">{tr('Tool calls')}</th>}
                  {r.events && <th className="num">{tr('Events')}</th>}
                  {r.currencies.map((c) => (
                    <th key={c} className="num">
                      {c}
                    </th>
                  ))}
                  {buckets.map((b) => (
                    <th key={b} className="num">
                      {b}
                    </th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {page.items.map((x) => (
                  <tr key={JSON.stringify(x.ids)}>
                    {dims.map((d) => (
                      <td key={d}>{x.names[d]}</td>
                    ))}
                    <td className="num">{count(x.calls)}</td>
                    {r.previous && <td className="num">{percent(x.change, true)}</td>}
                    <td className="num">
                      {count(x.errors)} <span className="faint tiny">{percent(x.error_rate)}</span>
                    </td>
                    <td className="num">{count(x.billed)}</td>
                    {r.ai && <td className="num">{count(x.input_tokens + x.output_tokens)}</td>}
                    {r.ai && <td className="num">{x.ai_events ? fmtUsd(x.cost_usd) : '—'}</td>}
                    {r.ai && <td className="num">{x.ai_events ? fmtCo2(x.gwp_kgco2eq) : '—'}</td>}
                    {r.mcp && <td className="num">{count(x.tool_calls)}</td>}
                    {r.events && (
                      <td className="num" title={tr('{0} published · {1} consumed', [count(x.events_published), count(x.events_consumed)])}>
                        {count(x.events_published + x.events_consumed)}
                      </td>
                    )}
                    {r.currencies.map((c) => (
                      <td key={c} className="num">
                        {money(x.amounts[c], c)}
                      </td>
                    ))}
                    {buckets.map((b) => (
                      <td key={b} className="num">
                        {count(x.buckets[b].calls)}
                      </td>
                    ))}
                    <td>
                      <Link className="btn xs ghost icon" to={toDashboards(x)} title={tr('its dashboards, over the period of the report')} aria-label={tr('its dashboards')}>
                        <Icon name="chart" size={14} />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={page.q ? tr('No row matches') : tr('No call in this period')} icon="chart" />
        )}
        <Pager paging={page} total={page.total} />
      </div>
      {r.split !== 'none' && r.buckets.length > MAX_BUCKETS && (
        <Callout kind="info">{tr('{0} columns: the spreadsheet has them all, one sheet for the calls, one for the billed calls and one per currency.', [r.buckets.length])}</Callout>
      )}
      <p className="faint small">
        {tr('Counted from every call the gateway exported, as the usage billing counts them. Billed calls: what the usage price of a paid plan counts — its successful calls, or the ones it served. A usage amount is not an invoice: subscription prices, taxes and invoices are the payment provider’s.')}
      </p>
    </div>
  );
}
