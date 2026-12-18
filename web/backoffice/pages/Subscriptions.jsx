import React, { useState } from 'react';
import { useQuery, Link } from '../../shared/router.jsx';
import { InsightLinks } from '../insights.jsx';
import { AUTH_LABELS, fmtDate, fmtNumber, fmtRelative } from '../../shared/lib.js';
import { Badge, Callout, DiffView, Drawer, Empty, Field, Icon, Loader, Secret, Select, StatusBadge, TextArea, errorMessage, useConfirm, useLoad, useToast } from '../../shared/ui.jsx';
import { useWs, useMetadataFields } from '../context.jsx';
import { MetadataForm } from '../../shared/metadata.jsx';
import { PageHead } from '../layout.jsx';
import { ListToolbar, Pager, useLocalPaging, usePaging } from '../../shared/lists.jsx';
import { tr, Tr } from '../../shared/i18n.jsx';
import { GrantDialog } from './Grant.jsx';
import { AccessRequests } from './AccessRequests.jsx';
import { ProcessSteps, stepName } from './ProcessSteps.jsx';
import { termText } from './api/Plans.jsx';
import { OtoroshiLink } from '../otoroshi.jsx';
import { ACCESS_PARTS, SubscriptionAccess } from './api/Access.jsx';
import { SubscriptionLimits } from './api/Limits.jsx';
import { OwnMetadata } from './api/OwnMetadata.jsx';

// a field whose value is written in hard on its definition
const isFixed = (f) => f?.value !== undefined && f?.value !== null && f?.value !== '';

// `grant`: what a subscription granted from here is for (an api, an application), shown to the producers
// and the administrators
export function SubscriptionsTable({ query = '', showApi = true, showApp = true, onChanged, grant = null }) {
  const { wapi, role, session } = useWs();
  const canGrant = !!grant && (role === 'admin' || role === 'producer' || session.user?.is_admin);
  const [granting, setGranting] = useState(false);
  const [params, setParams] = useQuery();
  const status = params.get('status') || '';
  const open = params.get('open');
  const state = useLoad(() => wapi.get(`/subscriptions?${query}${status ? `&status=${status}` : ''}`), [query, status]);
  const page = useLocalPaging(state.data, {
    prefix: 'subs',
    size: 25,
    text: (x) => `${x.application_name} ${x.team_name} ${x.api_name} ${x.api_version} ${x.request?.plan_name || x.plan_id} ${x.name || ''} ${x.status} ${x.requested_by_email} ${x.id}`,
  });
  return (
    <div className="col gap-16">
      <ListToolbar paging={page} placeholder={tr('search applications, teams, apis, plans, people')} onReload={state.reload} loading={state.loading}>
        <Select
          value={status}
          onChange={(v) => setParams({ status: v, subs_page: null })}
          options={[
            { value: '', label: tr('All statuses') },
            ...['pending', 'pending_payment', 'active', 'suspended', 'expired', 'rejected', 'closed'].map((s) => ({ value: s, label: tr(s.replace('_', ' ')) })),
          ]}
          aria-label={tr('filter by status')}
          style={{ width: 200 }}
        />
        {canGrant && (
          <button className="btn sm" onClick={() => setGranting(true)}>
            <Icon name="plus" /> {tr('Subscribe an application')}
          </button>
        )}
      </ListToolbar>
      {granting && (
        <GrantDialog
          apiId={grant.apiId || null}
          application={grant.application || null}
          onClose={() => setGranting(false)}
          onDone={() => {
            state.reload();
            onChanged?.();
          }}
        />
      )}
      <Loader state={state}>
        {() =>
          page.items.length ? (
            <div className="card">
              <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    {showApp && <th>{tr('Application')}</th>}
                    {showApi && <th>{tr('API')}</th>}
                    <th>{tr('Plan')}</th>
                    <th>{tr('Status')}</th>
                    <th>{tr('Gateway')}</th>
                    <th>{tr('Requested')}</th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((s) => (
                    <tr key={s.id} className="clickable" onClick={() => setParams({ open: s.id })}>
                      {showApp && (
                        <td>
                          <div className="bold">{s.application_name}</div>
                          <div className="faint tiny">{s.team_name}</div>
                        </td>
                      )}
                      {showApi && (
                        <td>
                          {s.api_name} <span className="faint">{s.api_version}</span>
                        </td>
                      )}
                      <td>
                        <div>{s.request?.plan_name || s.plan_id}</div>
                        <div className="faint tiny">
                          {tr(AUTH_LABELS[s.auth_kind])}
                          {s.name && <> · <span title={tr('the name its consumer gives it')}>{s.name}</span></>}
                        </div>
                      </td>
                      <td>
                        <StatusBadge status={s.status} />
                      </td>
                      <td>
                        <StatusBadge status={s.projection?.status || 'none'} />
                      </td>
                      <td className="muted small">
                        <div>{fmtRelative(s.created_at)}</div>
                        <div className="faint tiny">{s.requested_by_email}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              <Pager paging={page} total={page.total} />
            </div>
          ) : (
            <div className="card">
              <Empty title={page.q ? tr('No subscription matches') : tr('No subscription')} icon="inbox">
                {page.q ? null : tr('Consumers subscribe to the published plans from the developer portal.')}
              </Empty>
            </div>
          )
        }
      </Loader>
      {open && (
        <SubscriptionDrawer
          id={open}
          onClose={() => setParams({ open: null })}
          onChanged={() => {
            state.reload();
            onChanged?.();
          }}
        />
      )}
    </div>
  );
}

// the end of a subscription: past it, its keys are disabled on the gateway; a later date, or none,
// renews it with the same keys. A paid subscription ends with its subscription at the provider — one
// paid once for its term has none: its end is the producer's.
function EndDate({ s, busy, act }) {
  const [at, setAt] = useState(s.dates?.ending_at ? s.dates.ending_at.slice(0, 10) : '');
  const followed = !!s.payment?.provider && !s.request?.term;
  const editable = s.can_manage && !s.managed_by && !followed && !s.payment?.provider_subscription && ['pending', 'active', 'suspended', 'expired'].includes(s.status);
  if (!editable && !s.dates?.ending_at) return null;
  return (
    <div className="col gap-6">
      <div className="label">{tr('End date')}</div>
      {s.status === 'expired' && <Callout kind="warning">{tr('Expired: its keys are disabled on the gateway. A later end date, or none, renews it with the same keys.')}</Callout>}
      {editable && (
        <div className="row">
          <input type="date" className="input" value={at} onChange={(e) => setAt(e.target.value)} aria-label={tr('end date')} style={{ width: 180 }} />
          <button className="btn sm" disabled={busy || !at} onClick={() => act('ending', { at: new Date(`${at}T00:00:00`).toISOString() }, tr('End date set'))}>
            {tr('Set')}
          </button>
          {s.dates?.ending_at && (
            <button className="btn sm ghost" disabled={busy} onClick={() => act('ending', { at: null }, tr('End date removed'))}>
              {tr('No end date')}
            </button>
          )}
        </div>
      )}
      {s.request?.term && (
        <p className="hint">
          {s.dates?.ending_from === 'term'
            ? tr('The term of its plan: {0} from its start.', [termText(s.request.term)])
            : tr('Its plan gives it a term of {0} from its start.', [termText(s.request.term)])}
        </p>
      )}
      <p className="hint">{tr('From that day on, the subscription expires: its keys are disabled on the gateway.')}</p>
    </div>
  );
}

// how long until a date, in the largest unit that says it
function untilText(d) {
  const s = (new Date(d).getTime() - Date.now()) / 1000;
  if (s <= 0) return tr('now');
  if (s < 3600) return tr('in {0} min', [Math.max(1, Math.round(s / 60))]);
  if (s < 86400 * 2) return tr('in {0} h', [Math.round(s / 3600)]);
  return tr('in {0} days', [Math.round(s / 86400)]);
}
// dollars to the cent — a call to a model often costs less: four decimals then
const money = (v) => {
  const n = Number(v || 0);
  return n > 0 && n < 0.01 ? `$${n.toFixed(4)}` : `$${(Math.round(n * 100) / 100).toLocaleString()}`;
};
const PERIOD_LABELS = () => ({ '1 hour': tr('an hour'), '1 day': tr('a day'), '7 day': tr('a week'), '30 day': tr('a month'), '1 year': tr('a year') });

// The AI budget of a subscription to an AI inference API — its plan's or its own: what it spent in the
// current period against what it may spend, as the gateway counts it; when the period ends; what its calls
// cost, model by model, as the product received them; where the budget is described; and, for who manages
// the API, its consumption reset, a top-up given, its top-ups taken back — on its counter only
function SubscriptionBudget({ sub }) {
  const { wapi, slug } = useWs();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const state = useLoad(() => wapi.get(`/subscriptions/${sub.id}/budget`).catch(() => null), [sub.id]);
  const b = state.data;
  if (!b?.budget) return null;
  const { budget, consumption: c, period, usage, actions = {} } = b;
  const line = (label, v, isMoney) => {
    const pct = v.allowed ? Math.min(100, (100 * v.used) / v.allowed) : 0;
    const f = isMoney ? money : fmtNumber;
    return (
      <div key={label}>
        <div className="row small">
          <span className="grow">{label}</span>
          <span className="muted">
            {tr('{0} of {1}', [f(v.used), f(v.allowed)])} · {v.remaining > 0 ? tr('{0} left', [f(v.remaining)]) : tr('none left')}
          </span>
        </div>
        <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={v.allowed} aria-valuenow={v.used} aria-label={label}>
          <div style={{ width: `${pct}%`, background: pct >= 100 ? 'var(--negative)' : budget.alert_at && pct >= budget.alert_at ? 'var(--warning)' : 'var(--accent)' }} />
        </div>
      </div>
    );
  };
  const act = async (what, method, path, done, ask) => {
    if (ask && !(await confirm(ask))) return;
    setBusy(true);
    try {
      await wapi[method](`/subscriptions/${sub.id}/budget/${path}`);
      toast(done);
      state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const periodLabel = budget.period ? PERIOD_LABELS()[`${budget.period.value} ${budget.period.unit}`] || `${budget.period.value} ${budget.period.unit}` : null;
  const source = { own: tr('its own'), plan: tr('its plan’s'), reference: tr('a budget of the gateway, its plan’s') }[budget.source];
  const added = c?.top_ups?.added || {};
  return (
    <div className="panel col gap-8">
      <div className="row wrap gap-6">
        <div className="label grow">{tr('AI budget')}</div>
        <button className="btn sm ghost" onClick={state.reload} disabled={state.loading} title={tr('read it again from the gateway')}>
          <Icon name="refresh" size={14} />
        </button>
      </div>
      <div className="row wrap gap-6 small">
        <span className="bold">{budget.name || budget.id}</span>
        {source && <Badge>{source}</Badge>}
        {!budget.missing && <Badge kind={budget.blocking ? 'warning' : 'info'}>{budget.blocking ? tr('refused over it') : tr('counted, served over it')}</Badge>}
      </div>
      <div className="row wrap gap-12 small">
        {budget.source === 'own' && <span className="muted">{tr('Edit it in its Limits, above.')}</span>}
        {budget.source === 'plan' && (
          <Link className="link" to={`/ws/${slug}/apis/${sub.api_id}/plans?plan=${encodeURIComponent(sub.plan_id)}&section=limits`}>
            {tr('Edit it in plan {0}', [budget.plan_name || sub.plan_id])}
          </Link>
        )}
        {budget.source === 'reference' && <span className="muted">{tr('Shared by its plan with the subscriptions of other plans or APIs: edited on the gateway.')}</span>}
        <OtoroshiLink kind="aiBudget" args={[budget.id]} />
      </div>
      {budget.missing && <p className="negative-text small">{tr('The gateway no longer has this budget.')}</p>}
      {period && (
        <p className="small muted" style={{ margin: 0 }}>
          {periodLabel ? tr('Counted over {0}.', [periodLabel]) + ' ' : ''}
          {tr('This period: since {0}, until {1} — reset {2}.', [fmtDate(period.start), fmtDate(period.end), untilText(period.end)])}
        </p>
      )}
      {!budget.missing && !c && <p className="faint small">{tr('The gateway does not say what this subscription spent: the budget counts its consumers otherwise.')}</p>}
      {c?.tokens.allowed ? line(tr('Tokens'), c.tokens, false) : null}
      {c?.usd.allowed ? line(tr('Dollars'), c.usd, true) : null}
      {c && !c.tokens.allowed && !c.usd.allowed && <p className="small muted">{tr('{0} tokens and {1} spent, no limit.', [fmtNumber(c.tokens.used), money(c.usd.used)])}</p>}
      {(budget.top_ups || c?.top_ups?.taken > 0) && (
        <p className="small muted" style={{ margin: 0 }}>
          {budget.top_ups ? tr('Top-ups: {0} of {1} given this period.', [c?.top_ups?.taken || 0, budget.top_ups.max]) : tr('Top-ups: {0} given this period.', [c.top_ups.taken])}{' '}
          {added.tokens || added.usd ? tr('They add {0}.', [[added.tokens ? tr('{0} tokens', [fmtNumber(added.tokens)]) : null, added.usd ? money(added.usd) : null].filter(Boolean).join(' · ')]) : ''}
        </p>
      )}
      {budget.alert_at && <p className="faint tiny" style={{ margin: 0 }}>{tr('The gateway raises an alert at {0}% of a limit, and once it is spent.', [budget.alert_at])}</p>}
      {c?.kinds?.length > 1 && (
        <div className="table-wrap">
          <table className="table small">
            <thead>
              <tr>
                <th>{tr('Spent on')}</th>
                <th className="num">{tr('Tokens')}</th>
                <th className="num">{tr('Dollars')}</th>
              </tr>
            </thead>
            <tbody>
              {c.kinds.map((k) => (
                <tr key={k.kind}>
                  <td>{tr(k.kind)}</td>
                  <td className="num">{fmtNumber(k.tokens)}</td>
                  <td className="num">{money(k.usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {usage && (
        <div className="col gap-4">
          <div className="small">
            {tr('Its calls this period, as the product received them: {0} calls, {1} tokens in, {2} out, {3}.', [fmtNumber(usage.calls), fmtNumber(usage.input_tokens), fmtNumber(usage.output_tokens), money(usage.usd)])}
          </div>
          {usage.models.length > 0 && (
            <div className="table-wrap">
              <table className="table small">
                <thead>
                  <tr>
                    <th>{tr('Model')}</th>
                    <th className="num">{tr('Calls')}</th>
                    <th className="num">{tr('Tokens')}</th>
                    <th className="num">{tr('Dollars')}</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.models.slice(0, 5).map((m) => (
                    <tr key={`${m.provider}/${m.model}`}>
                      <td className="mono small">{m.model || '—'}</td>
                      <td className="num">{fmtNumber(m.calls)}</td>
                      <td className="num">{fmtNumber(m.input_tokens + m.output_tokens)}</td>
                      <td className="num">{money(m.usd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {usage.models.length > 5 && <p className="faint tiny">{tr('and {0} more models', [usage.models.length - 5])}</p>}
            </div>
          )}
        </div>
      )}
      {(actions.reset || actions.top_up || actions.cancel_top_ups) && (
        <div className="row wrap gap-8">
          {actions.reset && (
            <button
              className="btn sm"
              disabled={busy}
              onClick={() =>
                act('reset', 'post', 'reset', tr('Its consumption is reset'), {
                  title: tr('Reset what it spent?'),
                  message: tr('What this subscription spent of its AI budget in the current period goes back to zero, its top-ups with it: blocked, it may call again at once. The other subscriptions are not affected. It cannot be undone.'),
                  confirmLabel: tr('Reset'),
                })
              }
            >
              <Icon name="refresh" size={14} /> {tr('Reset its consumption')}
            </button>
          )}
          {actions.top_up && (
            <button
              className="btn sm"
              disabled={busy}
              onClick={() =>
                act('top_up', 'post', 'top-ups', tr('Top-up given'), {
                  title: tr('Give it a top-up?'),
                  message: tr('It may spend {0} more until the period ends ({1}).', [[budget.top_ups.tokens ? tr('{0} tokens', [fmtNumber(budget.top_ups.tokens)]) : null, budget.top_ups.usd ? money(budget.top_ups.usd) : null].filter(Boolean).join(' · '), period ? fmtDate(period.end) : '—']),
                  confirmLabel: tr('Give it'),
                })
              }
            >
              <Icon name="plus" size={14} /> {tr('Give a top-up')}
            </button>
          )}
          {actions.cancel_top_ups && (
            <button
              className="btn sm danger"
              disabled={busy}
              onClick={() =>
                act('cancel', 'del', 'top-ups', tr('Its top-ups are taken back'), {
                  title: tr('Take its top-ups back?'),
                  message: tr('What its top-ups of this period added is taken back: it may spend its budget only. They still count against the top-ups of the period.'),
                  confirmLabel: tr('Take them back'),
                })
              }
            >
              {tr('Take its top-ups back')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// the usage of a subscription to a plan with a usage price, pushed to the meter of Stripe batch by batch
function UsageReports({ id }) {
  const { wapi } = useWs();
  // searched and paged on the server: the batches of a long subscription are many
  const page = usePaging({ local: true, size: 10 });
  const state = useLoad(() => wapi.get(`/subscriptions/${id}/usage?${page.query}`), [id, page.key]);
  if (!state.data || (!state.data.total && !page.q)) return null;
  const u = state.data;
  return (
    <div className="col gap-6">
      <div className="label">{tr('Usage billed')}</div>
      <div className="small muted">{tr('{0} calls sent to the meter of Stripe · {1} waiting · {2} refused', [fmtNumber(u.sent), fmtNumber(u.pending), fmtNumber(u.failed)])}</div>
      <ListToolbar paging={page} placeholder={tr('search batches, statuses, errors')} onReload={state.reload} loading={state.loading} />
      {u.reports.length ? (
      <div className="table-wrap">
        <table className="table small" style={{ fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr>
              <th>{tr('Batch')}</th>
              <th className="right">{tr('Calls')}</th>
              <th>{tr('Status')}</th>
            </tr>
          </thead>
          <tbody>
            {u.reports.map((r) => (
              <tr key={r.id} title={r.error || r.id}>
                <td className="nowrap muted">{fmtDate(r.created_at)}</td>
                <td className="right">{fmtNumber(r.value)}</td>
                <td>
                  <StatusBadge status={r.status === 'sent' ? 'active' : r.status === 'failed' ? 'error' : 'pending'} label={tr(r.status)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      ) : (
        <p className="faint small">{tr('No batch matches.')}</p>
      )}
      <Pager paging={page} total={u.total} />
    </div>
  );
}

export function SubscriptionDrawer({ id, onClose, onChanged }) {
  const { wapi, slug } = useWs();
  const toast = useToast();
  const confirm = useConfirm();
  const state = useLoad(() => wapi.get(`/subscriptions/${id}`), [id]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [transfer, setTransfer] = useState(null);
  const [meta, setMeta] = useState(null);
  const credsPage = useLocalPaging(state.data?.credentials, { local: true, size: 10, text: (c) => `${c.kind} ${c.status} ${c.client_id} ${c.id}` });
  const historyPage = useLocalPaging(state.data?.history, { local: true, size: 10, text: (h) => `${fmtDate(h.at)} ${h.from.plan_name} ${h.to.plan_name} ${h.by}` });
  const renewalsPage = useLocalPaging(state.data?.renewals ? [...state.data.renewals].reverse() : [], { local: true, size: 10, text: (r) => `${fmtDate(r.at)} ${fmtDate(r.to)} ${r.by || ''} ${r.via}` });

  const act = async (action, body = {}, label) => {
    setBusy(true);
    try {
      await wapi.post(`/subscriptions/${id}/${action}`, body);
      toast(label || tr('Subscription updated'));
      setMessage('');
      state.reload();
      onChanged?.();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer title={tr('Subscription')} subtitle={id} onClose={onClose}>
      <Loader state={state}>
        {(s) => (
          <>
            <div className="row wrap">
              <StatusBadge status={s.status} />
              <Badge>{tr(AUTH_LABELS[s.auth_kind])}</Badge>
              <span className="muted small">{tr('gateway:')} </span>
              <StatusBadge status={s.projection?.status || 'none'} />
              {/* on the gateway while it holds a key: running, suspended, expired */}
              {['active', 'suspended', 'expired'].includes(s.status) && <OtoroshiLink kind="subscription" args={[s.api_id, s.id]} label={tr('its ApiSubscription in Otoroshi')} />}
            </div>
            {s.projection?.error && <Callout kind="warning" title={tr('Projection')}>{s.projection.error}</Callout>}
            <div className="row wrap">
              <InsightLinks slug={slug} context={{ api: s.api_id, plan: s.plan_id, application: s.application_id, subscription: s.id }} />
            </div>
            <dl className="kv">
              <dt>{tr('Application')}</dt>
              <dd>
                <Link to={`/ws/${slug}/applications/${s.application_id}`} className="link">
                  {s.application_name}
                </Link>
              </dd>
              <dt>{tr('API')}</dt>
              <dd>
                <Link to={`/ws/${slug}/apis/${s.api_id}/subscriptions`} className="link">
                  {s.api_name} {s.api_version}
                </Link>
              </dd>
              <dt>{tr('Plan')}</dt>
              <dd>
                {s.request?.plan_name} <span className="faint mono">{s.plan_id}</span>
              </dd>
              {s.name && (
                <>
                  <dt>{tr('Name')}</dt>
                  <dd>{s.name}</dd>
                </>
              )}
              {s.status === 'suspended' && s.review?.suspended_by && (
                <>
                  <dt>{tr('Suspended by')}</dt>
                  <dd>{s.review.suspended_by_consumer ? tr('{0}, its consumer: they resume it', [s.review.suspended_by]) : s.review.suspended_by}</dd>
                </>
              )}
              <dt>{tr('Requested')}</dt>
              <dd>{fmtDate(s.created_at)}</dd>
              {s.dates?.processed_at && (
                <>
                  <dt>{tr('Processed')}</dt>
                  <dd>{fmtDate(s.dates.processed_at)}</dd>
                </>
              )}
              {s.dates?.suspended_at && (
                <>
                  <dt>{tr('Suspended')}</dt>
                  <dd>{fmtDate(s.dates.suspended_at)}</dd>
                </>
              )}
              {s.dates?.ending_at && (
                <>
                  <dt>{s.status === 'expired' ? tr('Expired') : tr('Ends')}</dt>
                  <dd>
                    {fmtDate(s.dates.ending_at)}
                    {s.dates.ending_from === 'term' && s.request?.term && <span className="faint small"> · {tr('a term of {0}', [termText(s.request.term)])}</span>}
                  </dd>
                </>
              )}
              {s.request?.granted && (
                <>
                  <dt>{tr('Granted')}</dt>
                  <dd>
                    {tr('by {0}, {1}', [s.request.granted.by || '—', fmtDate(s.request.granted.at)])}
                    <span className="faint small">
                      {[s.request.granted.skip_validation === false ? tr('validation not skipped') : null, s.request.granted.payment === 'offered' ? tr('offered') : s.request.granted.payment === 'consumer' ? tr('paid by the consumer') : null]
                        .filter(Boolean)
                        .map((x) => ` · ${x}`)
                        .join('')}
                    </span>
                    {s.request.granted.note && <div className="faint small">“{s.request.granted.note}”</div>}
                  </dd>
                </>
              )}
              {s.review?.decision && (
                <>
                  <dt>{tr('Review')}</dt>
                  <dd>
                    <Tr text={'{0} by {1} {2}'} args={[s.review.decision, s.review.by, s.review.message ? `— “${s.review.message}”` : '']} />
                  </dd>
                </>
              )}
              {(s.payment?.provider || s.payment?.status === 'offered') && (
                <>
                  <dt>{tr('Payment')}</dt>
                  <dd>
                    <div className="row gap-6 wrap">
                      <StatusBadge status={['paid', 'offered'].includes(s.payment.status) ? 'active' : s.payment.status === 'past_due' ? 'drifted' : s.payment.status === 'canceled' ? 'closed' : 'pending'} label={tr(s.payment.status || 'awaiting_payment')} />
                      {s.payment.stripe_status && <span className="faint small">{tr('Stripe: {0}', [s.payment.stripe_status])}</span>}
                      {s.payment.current_period_end && <span className="faint small">{tr('paid until {0}', [fmtDate(s.payment.current_period_end)])}</span>}
                      {s.payment.mode === 'payment' && s.payment.status === 'paid' && <span className="faint small">{tr('paid once for its term, {0}', [fmtDate(s.payment.paid_at)])}</span>}
                      {s.payment.past_due_since && (
                        <span className="warning-text small">{tr('past due since {0}, grace of {1} days', [fmtDate(s.payment.past_due_since), s.payment.grace_days ?? 7])}</span>
                      )}
                    </div>
                    <div className="faint tiny mono">
                      {[s.payment.account, s.payment.customer, s.payment.provider_subscription].filter(Boolean).join(' · ')}
                    </div>
                  </dd>
                </>
              )}
            </dl>
            {/* portal-only information, never projected */}
            <div className="panel col gap-6">
              <div className="label">{tr('Request')}</div>
              {s.request?.usage ? <p style={{ whiteSpace: 'pre-wrap' }}>{s.request.usage}</p> : <p className="faint small">{tr('No usage statement.')}</p>}
              {s.request?.terms_accepted && (
                <p className="small positive-text">
                  <Icon name="check" size={13} /> <Tr text={'Terms accepted {0} on {1}'} args={[s.request.terms_url ? `(${s.request.terms_url})` : '', fmtDate(s.request.accepted_at)]} />
                </p>
              )}
            </div>

            {!s.can_manage && <Callout kind="info">{tr('Read only: the team of the API decides on its subscriptions.')}</Callout>}
            <fieldset disabled={!s.can_manage} className="ro-fieldset col gap-16">
            {/* its metadata: its fields, the ones given by hand on its keys, what its keys carry */}
            <div className="panel col gap-6">
              <div className="label">{tr('Metadata')}</div>
              {(s.metadata_fields || []).length > 0 && (
                <>
                  <p className="faint small">{tr('The fields of the subscriptions of its plan — the workspace’s, the API’s, the plan’s. The ones asked form the request form; the others are filled here; the ones written in hard are the plan’s.')}</p>
                  <MetadataForm fields={s.metadata_fields.filter((f) => !isFixed(f) && !f.computed)} values={meta || s.metadata} onChange={setMeta} />
                  {s.metadata_fields.filter((f) => f.computed).length > 0 && (
                    <dl className="kv">
                      {s.metadata_fields
                        .filter((f) => f.computed)
                        .map((f) => (
                          <React.Fragment key={f.key}>
                            <dt>{f.label}</dt>
                            <dd>
                              {s.computed_values?.[f.key] || <span className="faint">{tr('none')}</span>} <span className="faint small mono">{f.computed}</span>
                            </dd>
                          </React.Fragment>
                        ))}
                    </dl>
                  )}
                  {s.metadata_fields.filter(isFixed).length > 0 && (
                    <dl className="kv">
                      {s.metadata_fields.filter(isFixed).map((f) => (
                        <React.Fragment key={f.key}>
                          <dt>{f.label}</dt>
                          <dd>
                            {String(f.value)} <span className="faint small">{tr('written in hard')}</span>
                          </dd>
                        </React.Fragment>
                      ))}
                    </dl>
                  )}
                  {meta && (
                    <button
                      className="btn sm primary"
                      style={{ alignSelf: 'flex-start' }}
                      onClick={async () => {
                        try {
                          // what lands on its keys changes, and it has keys: said before they are rebuilt
                          const dry = await wapi.put(`/subscriptions/${id}/metadata?dry_run=true`, meta);
                          if (dry.resync) {
                            const changed = Object.keys({ ...dry.key_metadata.before, ...dry.key_metadata.after }).filter((k) => dry.key_metadata.before[k] !== dry.key_metadata.after[k]);
                            const ok = await confirm({
                              title: tr('Synchronise its keys again?'),
                              message: tr('{0} on its keys changes. Saving synchronises this subscription again: Otoroshi rebuilds its keys with their new metadata. The application keeps calling with the same client id and secret, and reads the new value in the metadata of its key.', [changed.join(', ')]),
                              confirmLabel: tr('Save and synchronise its keys'),
                            });
                            if (!ok) return;
                          }
                          const res = await wapi.put(`/subscriptions/${id}/metadata`, meta);
                          setMeta(null);
                          toast(res.resync ? tr('Metadata saved — its keys are synchronised again') : tr('Metadata saved'));
                          state.reload();
                        } catch (e) {
                          toast(errorMessage(e), 'error');
                        }
                      }}
                    >
                      {tr('Save metadata')}
                    </button>
                  )}
                </>
              )}
              <OwnMetadata key={JSON.stringify(s.own_metadata || {})} sub={s} canManage={s.can_manage} onSaved={state.reload} />
              {Object.keys(s.key_metadata || {}).length > 0 && (
                <div className="small">
                  <Icon name="key" size={12} /> {tr('On its keys:')}{' '}
                  <span className="mono" style={{ overflowWrap: 'anywhere' }}>
                    {Object.entries(s.key_metadata)
                      .map(([k, v]) => `${k}=${v}`)
                      .join(' · ')}
                  </span>
                </div>
              )}
            </div>

            {/* what its keys may use: its plan's models, tools and scopes, channels — or its own */}
            {ACCESS_PARTS[s.api_type] && s.access && (
              <div className="panel col gap-6">
                <div className="label">{tr('Access')}</div>
                <p className="faint small" style={{ margin: 0 }}>
                  {tr('What its keys may use: as its plan, or its own — written on its keys and enforced by the gateway.')}
                </p>
                <SubscriptionAccess key={JSON.stringify(s.overrides || {})} sub={s} view={s.access} type={s.api_type} canManage={s.can_manage} onSaved={state.reload} />
              </div>
            )}

            {/* its limits: its plan's, or its own — rate limit and quotas, AI budget, tool calls, events */}
            {s.limits && (
              <div className="panel col gap-6">
                <div className="label">{tr('Limits')}</div>
                <p className="faint small" style={{ margin: 0 }}>
                  {tr('Its rate limit and quotas, and those of its type: as its plan, or its own — the partner whose contract says more.')}
                </p>
                {s.projection?.warning === 'own_limits_ignored' && (
                  <Callout kind="warning">{tr('The gateway does not keep the rate limit and quotas of a subscription: its keys have its plan’s. It needs an Otoroshi that reads them (known limitations).')}</Callout>
                )}
                <SubscriptionLimits key={JSON.stringify(s.overrides || {})} sub={s} view={s.limits} type={s.api_type} canManage={s.can_manage} onSaved={state.reload} />
              </div>
            )}

            {s.process && <ProcessSteps sub={s} busy={busy} onRetry={() => act('step/retry', {}, tr('Step run again'))} />}
            {s.status === 'pending' && (
              <div className="card flat">
                <div className="card-body col">
                  {s.process && s.process.steps[s.process.at]?.kind !== 'review' && (
                    <div className="faint small">{tr('Deciding here decides the step {0} in its place: it is recorded as yours.', [stepName(s.process.steps[s.process.at])])}</div>
                  )}
                  <Field label={tr('Message to the requester')} hint={tr('optional, sent with the decision')}>
                    <TextArea value={message} onChange={setMessage} rows={2} />
                  </Field>
                  <div className="row">
                    <button className="btn primary" disabled={busy} onClick={() => act('accept', { message }, tr('Subscription accepted'))}>
                      <Icon name="check" /> {tr('Accept')}
                    </button>
                    <button className="btn danger" disabled={busy} onClick={() => act('reject', { message }, tr('Subscription rejected'))}>
                      <Icon name="x" /> {tr('Reject')}
                    </button>
                  </div>
                </div>
              </div>
            )}
            </fieldset>

            {s.payment?.provider_subscription && <UsageReports id={s.id} />}
            {s.api_type === 'ai' && <SubscriptionBudget sub={s} />}

            <div className="col gap-6">
              <div className="label">{tr('Credentials')}</div>
              {s.credentials.length > 0 && <ListToolbar paging={credsPage} placeholder={tr('search client ids, kinds, statuses')} />}
              {s.credentials.length > 0 && !credsPage.items.length && <p className="faint small">{tr('No credential matches.')}</p>}
              {s.credentials.length ? (
                credsPage.items.map((c) => (
                  <div key={c.id} className="panel col gap-6">
                    <div className="row">
                      <Badge kind="accent">{c.kind}</Badge>
                      <StatusBadge status={c.status} />
                      {c.shared && <Badge>{tr('key of the application')}</Badge>}
                      <span className="spacer" />
                      {c.status === 'active' && s.can_see_credentials && (
                        <button
                          className="btn xs"
                          onClick={async () => {
                            const message = c.shared
                              ? tr('The key of the application: the current secret, and the API key made of it, stop working immediately on every API it calls ({0} subscriptions).', [c.shared_with])
                              : c.bearer
                                ? tr('The current secret, and the API key made of it, stop working immediately on the gateway.')
                                : tr('The current secret stops working immediately on the gateway.');
                            if (!(await confirm({ title: tr('Rotate the secret?'), message, confirmLabel: tr('Rotate') }))) return;
                            try {
                              await wapi.post(`/subscriptions/${id}/credentials/${c.id}/rotate`);
                              toast(tr('Secret rotated'));
                              state.reload();
                            } catch (e) {
                              toast(errorMessage(e), 'error');
                            }
                          }}
                        >
                          <Icon name="refresh" /> {tr('Rotate secret')}
                        </button>
                      )}
                    </div>
                    <dl className="kv">
                      <dt>{tr('Client id')}</dt>
                      <dd className="mono">
                        {c.client_id} {c.status === 'active' && ['active', 'suspended', 'expired'].includes(s.status) && <OtoroshiLink kind="apikey" args={[c.client_id]} label={tr('its key')} />}
                      </dd>
                      <dt>{tr('Client secret')}</dt>
                      <dd>
                        <Secret value={c.client_secret} />
                      </dd>
                      {c.bearer && (
                        <>
                          <dt>{tr('API key')}</dt>
                          <dd>
                            <Secret value={c.bearer} />
                          </dd>
                        </>
                      )}
                      {c.next_secret && (
                        <>
                          <dt>{tr('Next secret')}</dt>
                          <dd>
                            <Secret value={c.next_bearer || c.next_secret} />
                            <div className="faint small">
                              {c.rotation_ends_at ? tr('The secret rotates: the current one works until around {0}.', [fmtDate(c.rotation_ends_at)]) : tr('The secret rotates soon.')}
                            </div>
                          </dd>
                        </>
                      )}
                    </dl>
                    {c.bearer && <p className="faint small">{tr('The consumer calls with the API key alone, in the Authorization header: Bearer <API key>. It is made of the client id and the secret: a new secret makes a new key.')}</p>}
                    {c.shared && (
                      <p className="faint small">
                        {tr('The application calls every API with this key, {0} subscriptions in all: the gateway counts the calls of each one on its own plan.', [c.shared_with])}
                      </p>
                    )}
                  </div>
                ))
              ) : (
                <p className="faint small">
                  {['apikey', 'oauth2-local'].includes(s.auth_kind)
                    ? tr('The key is minted on the gateway when the subscription becomes active.')
                    : tr('On this plan the consumer calls with its own token or certificate; the gateway identifies it by the client_id declared on the application.')}
                </p>
              )}
              {s.credentials.length > 0 && <Pager paging={credsPage} total={credsPage.total} />}
            </div>

            {s.pending_transfer && (
              <Callout
                kind={s.pending_transfer.status === 'requested' ? 'info' : 'warning'}
                title={tr('Move to {0} — {1}', [
                  s.pending_transfer.to.plan_name,
                  s.pending_transfer.status === 'requested' ? tr('asked by the consumer') : s.pending_transfer.status === 'awaiting_payment' ? tr("waiting for the consumer's payment") : tr("waiting for the consumer's consent"),
                ])}
              >
                {s.pending_transfer.reasons?.length > 0 && <div><Tr text={"The target plan brings {0} (a change of contract needs the consumer's agreement)."} args={[s.pending_transfer.reasons.join(', ')]} /></div>}
                {s.pending_transfer.status === 'awaiting_payment' && s.can_manage && (
                  <div className="row mt-8">
                    <button className="btn sm" disabled={busy} onClick={() => act('transfer/decision', { accept: false }, tr('Move dropped'))}>
                      {tr('Drop the move')}
                    </button>
                  </div>
                )}
                {s.pending_transfer.status === 'requested' && s.can_manage && (
                  <div className="row mt-8">
                    <button className="btn sm primary" disabled={busy} onClick={() => act('transfer/decision', { accept: true }, tr('Subscription transferred — the key does not change'))}>
                      {tr('Apply the move')}
                    </button>
                    <button className="btn sm" disabled={busy} onClick={() => act('transfer/decision', { accept: false }, tr('Request declined'))}>
                      {tr('Decline')}
                    </button>
                  </div>
                )}
              </Callout>
            )}

            {s.pending_renewal && (
              <Callout
                kind={s.pending_renewal.status === 'requested' ? 'info' : 'warning'}
                title={tr('Renewal — {0}', [
                  s.pending_renewal.status === 'requested'
                    ? tr('asked by the consumer')
                    : s.pending_renewal.payment_status === 'processing'
                      ? tr('its payment being processed by the bank')
                      : s.pending_renewal.payment_status === 'failed'
                        ? tr('its payment refused, to pay again')
                        : tr("waiting for the consumer's payment"),
                ])}
              >
                <div>{tr('Asked by {0} on {1}, for {2}.', [s.pending_renewal.by || '—', fmtDate(s.pending_renewal.at), termText(s.pending_renewal.term)])}</div>
                {s.pending_renewal.status === 'requested' && s.can_manage && (
                  <div className="col gap-6 mt-8">
                    <TextArea value={message} onChange={setMessage} rows={2} placeholder={tr('A message to the consumer (optional)')} />
                    <div className="row">
                      <button className="btn sm primary" disabled={busy} onClick={() => act('renewal/decision', { accept: true, message }, s.pending_renewal.paid ? tr('Renewal accepted: it waits for its payment') : tr('Subscription renewed'))}>
                        {tr('Accept the renewal')}
                      </button>
                      <button className="btn sm" disabled={busy} onClick={() => act('renewal/decision', { accept: false, message }, tr('Renewal declined'))}>
                        {tr('Decline')}
                      </button>
                    </div>
                  </div>
                )}
              </Callout>
            )}

            {s.renewals?.length > 0 && (
              <div className="col gap-6">
                <div className="label">{tr('Renewals')}</div>
                <ListToolbar paging={renewalsPage} placeholder={tr('search dates, people')} />
                {!renewalsPage.items.length && <p className="faint small">{tr('No renewal matches.')}</p>}
                {renewalsPage.items.map((r, i) => (
                  <div key={`${r.at}-${i}`} className="small muted">
                    {tr('{0} — until {1}, by {2}', [fmtDate(r.at), fmtDate(r.to), r.by || (r.via === 'consumer' ? tr('the consumer') : tr('a producer'))])}
                    {r.late ? ` · ${tr('after its end')}` : ''}
                    {r.payment ? ` · ${tr('paid')}` : ''}
                  </div>
                ))}
                <Pager paging={renewalsPage} total={renewalsPage.total} />
              </div>
            )}

            {s.history?.length > 0 && (
              <div className="col gap-6">
                <div className="label">{tr('Transfers')}</div>
                <ListToolbar paging={historyPage} placeholder={tr('search plans, people')} />
                {!historyPage.items.length && <p className="faint small">{tr('No transfer matches.')}</p>}
                {historyPage.items.map((h, i) => (
                  <div key={`${h.at}-${i}`} className="small muted">
                    <Tr text={'{0} — {1} → {2} by {3}'} args={[fmtDate(h.at), h.from.plan_name, h.to.plan_name, h.by]} />
                  </div>
                ))}
                <Pager paging={historyPage} total={historyPage.total} />
              </div>
            )}

            {s.drift && s.drift.status !== 'in_sync' && (
              <Callout kind="warning" title={tr('Gateway drift: {0}', [s.drift.status])}>
                <DiffView changes={s.drift.diff} />
              </Callout>
            )}

            <EndDate s={s} busy={busy} act={act} />
            <Renewal s={s} busy={busy} act={act} confirm={confirm} />

            <hr />
            <fieldset disabled={!s.can_manage} className="ro-fieldset row wrap">
              {s.status === 'active' && (
                <button className="btn" disabled={busy} onClick={() => act('suspend', {}, tr('Subscription suspended'))}>
                  <Icon name="pause" /> {tr('Suspend')}
                </button>
              )}
              {s.status === 'suspended' && (
                <button className="btn" disabled={busy} onClick={() => act('resume', {}, tr('Subscription resumed'))}>
                  <Icon name="play" /> {tr('Resume')}
                </button>
              )}
              {['active', 'suspended', 'expired'].includes(s.status) && !s.managed_by && (
                <button className="btn" disabled={busy} onClick={() => setTransfer(true)}>
                  <Icon name="swap" /> {tr('Transfer to another plan')}
                </button>
              )}
              <button className="btn ghost" disabled={busy} onClick={() => act('resync', {}, tr('Projection replayed'))}>
                <Icon name="refresh" /> {tr('Replay projection')}
              </button>
              <span className="spacer" />
              {s.managed_by && <span className="faint small">{tr('Its plan and its closing belong to {0}.', [s.managed_by])}</span>}
              {['pending', 'pending_payment', 'active', 'suspended', 'expired'].includes(s.status) && !s.managed_by && (
                <button
                  className="btn danger"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: tr('Close this subscription?'),
                        message: tr('Its keys are deleted from the gateway: the consumer gets 401 from now on.'),
                        danger: true,
                        confirmLabel: tr('Close subscription'),
                      })
                    )
                      act('close', {}, tr('Subscription closed'));
                  }}
                >
                  {tr('Close')}
                </button>
              )}
            </fieldset>
            {transfer && <TransferPanel sub={s} onDone={() => { setTransfer(null); state.reload(); onChanged?.(); }} onCancel={() => setTransfer(null)} />}
          </>
        )}
      </Loader>
    </Drawer>
  );
}

// another term for a subscription with one: what its plan opens to the consumer, and a producer's
// renewal, at once, whatever the window
function Renewal({ s, busy, act, confirm }) {
  const r = s.renewal;
  if (!r?.term || !['active', 'suspended', 'expired'].includes(s.status)) return null;
  const editable = s.can_manage && !s.managed_by;
  return (
    <div className="col gap-6">
      <div className="label">{tr('Renewal')}</div>
      <p className="hint">
        {r.renewable
          ? r.opens_at
            ? tr('The consumer may renew it from the portal from {0} to {1}{2}.', [fmtDate(r.opens_at), fmtDate(r.closes_at), r.max != null ? tr(', {0} of {1} renewals used', [r.count, r.max]) : ''])
            : tr('Its plan is renewable from the portal.')
          : tr('Its plan is not renewable from the portal: a producer may still renew it.')}
        {!r.can && r.renewable && r.reason ? ` ${tr('Now: {0}.', [r.reason])}` : ''}
      </p>
      {editable && (
        <div>
          <button
            className="btn sm"
            disabled={busy || !!s.pending_transfer}
            onClick={async () => {
              if (await confirm({ title: tr('Renew this subscription?'), message: tr('Another term of {0}, the same keys: it ends on {1}. No payment is asked.', [termText(r.term), fmtDate(r.next_end)]), confirmLabel: tr('Renew') }))
                act('renew', {}, tr('Subscription renewed'));
            }}
          >
            <Icon name="refresh" /> {tr('Renew for {0}', [termText(r.term)])}
          </button>
        </div>
      )}
    </div>
  );
}

// only towards an equivalent plan (same auth mechanism), on this api or another version
function TransferPanel({ sub, onDone, onCancel }) {
  const { wapi } = useWs();
  const toast = useToast();
  const [target, setTarget] = useState('');
  const state = useLoad(async () => {
    const apis = await wapi.get('/apis');
    const current = apis.find((a) => a.id === sub.api_id);
    const versions = apis.filter((a) => a.slug === current?.slug);
    const out = [];
    for (const a of versions) {
      const { plans } = await wapi.get(`/apis/${a.id}/plans`);
      plans.forEach((p) => out.push({ api: a, plan: p }));
    }
    return out;
  }, [sub.id]);
  return (
    <div className="card flat">
      <div className="card-body col">
        <h3>{tr('Transfer')}</h3>
        <p className="muted small">
          <Tr text={"The key does not change; the subscription keeps its identity and history. Only plans with the same auth mechanism ({0}) are eligible. A move that degrades the conditions — lower limits, a higher price, other terms, fewer resources — waits for the consumer's consent."} args={[tr(AUTH_LABELS[sub.auth_kind])]} />
        </p>
        <Loader state={state}>
          {(options) => {
            const eligible = options.filter((o) => o.plan.auth.kind === sub.auth_kind && o.plan.status === 'published' && !(o.api.id === sub.api_id && o.plan.id === sub.plan_id));
            return eligible.length ? (
              <>
                <Select
                  value={target}
                  onChange={setTarget}
                  options={[{ value: '', label: tr('Choose a target plan…') }, ...eligible.map((o) => ({ value: `${o.api.id}|${o.plan.id}`, label: `${o.api.name} ${o.api.version} — ${o.plan.name}` }))]}
                />
                <div className="row">
                  <button
                    className="btn primary"
                    disabled={!target}
                    onClick={async () => {
                      const [api_id, plan_id] = target.split('|');
                      try {
                        const r = await wapi.post(`/subscriptions/${sub.id}/transfer`, { api_id, plan_id });
                        toast(r.pending_transfer ? tr("Proposed: it degrades the conditions ({0}), so it waits for the consumer's consent", [r.pending_transfer.reasons.join(', ')]) : tr('Subscription transferred — the key does not change'));
                        onDone();
                      } catch (e) {
                        toast(errorMessage(e), 'error');
                      }
                    }}
                  >
                    {tr('Transfer')}
                  </button>
                  <button className="btn" onClick={onCancel}>
                    {tr('Cancel')}
                  </button>
                </div>
              </>
            ) : (
              <p className="faint small">{tr('No equivalent published plan is deployed.')}</p>
            );
          }}
        </Loader>
      </div>
    </div>
  );
}

export function SubscriptionsPage() {
  const { wapi, slug } = useWs();
  const [params, setParams] = useQuery();
  const view = params.get('view') === 'access' ? 'access' : 'subscriptions';
  // the requests for access waiting, counted beside the subscriptions
  const waiting = useLoad(() => wapi.get('/access-requests?status=pending&limit=1').catch(() => ({ total: 0 })), [slug, view]);
  return (
    <div className="page">
      <PageHead title={tr('Subscriptions')} sub={tr('Every request on the plans of this workspace. The approval workflow belongs to the product: Otoroshi only enforces what is accepted.')} />
      <div className="tabs mb-16">
        <button className={view === 'subscriptions' ? 'on' : ''} onClick={() => setParams({ view: null, request: null, status: null })}>
          {tr('Subscriptions')}
        </button>
        <button className={view === 'access' ? 'on' : ''} onClick={() => setParams({ view: 'access', status: null })}>
          {tr('Requests for access')}
          {waiting.data?.total > 0 && <span className="count">{waiting.data.total}</span>}
        </button>
      </div>
      {view === 'access' ? <AccessRequests /> : <SubscriptionsTable grant={{}} />}
    </div>
  );
}
