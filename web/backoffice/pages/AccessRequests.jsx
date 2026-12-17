// Asking for access, from the console. The requests of the teams of the portal — the access to an API or a plan
// listed on request (semi_public), a plan out of self-service for one of their applications —, beside the
// subscriptions to review: accepted — the team obtains the access, or its application a subscription to the
// plan, granted — or rejected, with a message. And, on an API, the teams that have its access: given directly,
// taken back.
import React, { useState } from 'react';
import { useQuery } from '../../shared/router.jsx';
import { fmtDate, fmtRelative } from '../../shared/lib.js';
import { Callout, Drawer, Empty, Field, Loader, Select, StatusBadge, Switch, TextArea, errorMessage, useConfirm, useLoad, useToast } from '../../shared/ui.jsx';
import { useWs } from '../context.jsx';
import { ListToolbar, Pager, useLocalPaging, usePaging } from '../../shared/lists.jsx';
import { tr } from '../../shared/i18n.jsx';

const what = (r) => (r.kind === 'subscription' ? tr('plan {0} for {1}', [r.plan_name || r.plan_id, r.application_name || '—']) : r.plan_id ? tr('the access to plan {0}', [r.plan_name || r.plan_id]) : tr('the access to the API'));

function RequestDrawer({ id, onClose, onDone }) {
  const { wapi } = useWs();
  const toast = useToast();
  const state = useLoad(() => wapi.get(`/access-requests/${id}`), [id]);
  const [message, setMessage] = useState('');
  const [skip, setSkip] = useState(true);
  const [payment, setPayment] = useState('offered');
  const [busy, setBusy] = useState(false);
  const decide = async (accept) => {
    setBusy(true);
    try {
      await wapi.post(`/access-requests/${id}/${accept ? 'accept' : 'reject'}`, accept ? { message, skip_validation: skip, payment } : { message });
      toast(accept ? tr('Accepted: the team is told') : tr('Rejected: the team is told'));
      onDone();
    } catch (e) {
      toast(errorMessage(e), 'error');
      setBusy(false);
    }
  };
  return (
    <Drawer title={tr('A request')} onClose={onClose}>
      <Loader state={state}>
        {(r) => (
          <div className="col gap-16">
            <dl className="kv">
              <dt>{tr('Team')}</dt>
              <dd>{r.team_name}</dd>
              <dt>{tr('Asked by')}</dt>
              <dd>
                {r.name} <span className="faint small">{r.email}</span>
              </dd>
              <dt>{tr('API')}</dt>
              <dd>
                {r.api_name} <span className="faint">{r.api_version}</span>
              </dd>
              <dt>{tr('Asks for')}</dt>
              <dd>{what(r)}</dd>
              <dt>{tr('Asked')}</dt>
              <dd>{fmtDate(r.created_at)}</dd>
              <dt>{tr('Status')}</dt>
              <dd>
                <StatusBadge status={r.status} />
                {r.decided_by && <span className="faint small"> {tr('by {0}, {1}', [r.decided_by, fmtRelative(r.decided_at)])}</span>}
              </dd>
            </dl>
            {r.message && (
              <div className="panel">
                <div className="label mb-8">{tr('Their message')}</div>
                <p className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
                  {r.message}
                </p>
              </div>
            )}
            {r.answer && (
              <div className="panel">
                <div className="label mb-8">{tr('The answer')}</div>
                <p className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
                  {r.answer}
                </p>
              </div>
            )}
            {r.status === 'pending' && (
              <div className="col gap-12">
                <Callout kind="info">
                  {r.kind === 'subscription'
                    ? tr('Accepted, the application {0} gets a subscription to plan {1}, granted.', [r.application_name, r.plan_name || r.plan_id])
                    : tr('Accepted, the team {0} obtains the access: its applications subscribe. It is kept on the API, and taken back from its settings.', [r.team_name])}
                </Callout>
                {r.kind === 'subscription' && (
                  <div className="col gap-8">
                    <Switch checked={skip} onChange={setSkip} label={tr('Skip the validation of the plan')} />
                    <Field label={tr('Payment')}>
                      <Select value={payment} onChange={setPayment} options={[{ value: 'offered', label: tr('Offered') }, { value: 'consumer', label: tr('Paid by the consumer, as the plan says') }]} />
                    </Field>
                  </div>
                )}
                <Field label={tr('A message to the team')}>
                  <TextArea value={message} onChange={setMessage} rows={3} aria-label={tr('a message to the team')} />
                </Field>
                <div className="row">
                  <button className="btn primary" disabled={busy} onClick={() => decide(true)}>
                    {tr('Accept')}
                  </button>
                  <button className="btn danger" disabled={busy} onClick={() => decide(false)}>
                    {tr('Reject')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </Loader>
    </Drawer>
  );
}

// the requests of the workspace: waiting first, the others on demand
export function AccessRequests({ api = null }) {
  const { wapi, slug } = useWs();
  const [params, setParams] = useQuery();
  const status = params.get('status') ?? 'pending';
  const paging = usePaging({ prefix: 'requests', size: 25 });
  const state = useLoad(() => wapi.get(`/access-requests?${paging.query}${status ? `&status=${status}` : ''}${api ? `&api=${api}` : ''}`), [slug, status, api, paging.key]);
  const open = params.get('request');
  return (
    <div className="col gap-12">
      <p className="muted small" style={{ margin: 0 }}>
        {tr('The teams of the portal ask for the access to an API or a plan listed on request, or for a plan out of self-service. Accepted, the team obtains the access, or its application a subscription.')}
      </p>
      <ListToolbar paging={paging} placeholder={tr('search teams, people, APIs, messages')} onReload={state.reload} loading={state.loading}>
        <Select
          value={status}
          onChange={(v) => setParams({ status: v, requests_page: null })}
          options={[
            { value: 'pending', label: tr('Waiting') },
            { value: 'accepted', label: tr('Accepted') },
            { value: 'rejected', label: tr('Rejected') },
            { value: '', label: tr('All') },
          ]}
          style={{ width: 160 }}
          aria-label={tr('status')}
        />
      </ListToolbar>
      <Loader state={state}>
        {(page) =>
          page.items.length ? (
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{tr('Team')}</th>
                      <th>{tr('Asks for')}</th>
                      {!api && <th>{tr('API')}</th>}
                      <th>{tr('Message')}</th>
                      <th>{tr('Status')}</th>
                      <th>{tr('Asked')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((r) => (
                      <tr key={r.id} className="clickable" onClick={() => setParams({ request: r.id })}>
                        <td>
                          <div>{r.team_name}</div>
                          <div className="faint tiny">{r.email}</div>
                        </td>
                        <td className="small">{what(r)}</td>
                        {!api && (
                          <td className="small">
                            {r.api_name} <span className="faint">{r.api_version}</span>
                          </td>
                        )}
                        <td className="small ellipsis" style={{ maxWidth: 260 }}>
                          {r.message}
                        </td>
                        <td>
                          <StatusBadge status={r.status} />
                        </td>
                        <td className="muted small nowrap">{fmtRelative(r.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager paging={paging} total={page.total} />
            </div>
          ) : (
            <div className="card">
              <Empty title={paging.q || status !== 'pending' ? tr('No request matches') : tr('No request waits')} icon="inbox" />
            </div>
          )
        }
      </Loader>
      {open && (
        <RequestDrawer
          id={open}
          onClose={() => setParams({ request: null })}
          onDone={() => {
            setParams({ request: null });
            state.reload();
          }}
        />
      )}
    </div>
  );
}

// the teams that have the access to an API listed on request, and to its plans: given directly, taken back
export function ApiAccess({ api, plans = [], readOnly }) {
  const { wapi } = useWs();
  const toast = useToast();
  const confirm = useConfirm();
  const state = useLoad(() => wapi.get(`/apis/${api.id}/access`), [api.id]);
  const teams = useLoad(() => wapi.get('/teams?side=portal'), []);
  const [team, setTeam] = useState('');
  const [plan, setPlan] = useState('');
  const rows = state.data ? [...state.data.api.map((t) => ({ ...t, plan: null })), ...Object.entries(state.data.plans).flatMap(([p, list]) => list.map((t) => ({ ...t, plan: p })))] : [];
  const page = useLocalPaging(rows, { local: true, size: 10, text: (x) => `${x.name} ${x.plan || ''}` });
  const planName = (id) => plans.find((p) => p.id === id)?.name || id;
  const act = async (fn, said) => {
    try {
      await fn();
      toast(said);
      state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  return (
    <div className="col gap-8">
      <ListToolbar paging={page} placeholder={tr('search teams')} />
      <Loader state={state}>
        {() =>
          page.items.length ? (
            <div>
              {page.items.map((x) => (
                <div key={`${x.id}-${x.plan}`} className="list-item" style={{ paddingLeft: 0, paddingRight: 0 }}>
                  <span className="grow">
                    {x.name} <span className="faint small">{x.plan ? tr('plan {0}', [planName(x.plan)]) : tr('the API')}</span>
                  </span>
                  {!readOnly && (
                    <button
                      className="btn ghost sm"
                      onClick={async () =>
                        (await confirm({ title: tr('Take back the access of {0}?', [x.name]), message: tr('Its applications no longer subscribe; their subscriptions stay.'), confirmLabel: tr('Take it back') })) &&
                        act(() => wapi.del(`/apis/${api.id}/access/${x.id}${x.plan ? `?plan=${encodeURIComponent(x.plan)}` : ''}`), tr('Access taken back'))
                      }
                    >
                      {tr('Take back')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="faint small">{page.q ? tr('No team matches.') : tr('No team has the access yet: the teams of the portal ask for it from the page of the API.')}</p>
          )
        }
      </Loader>
      <Pager paging={page} total={page.total} />
      {!readOnly && (
        <div className="row">
          <Select value={team} onChange={setTeam} options={[{ value: '', label: tr('a team of the portal…') }, ...(teams.data || []).map((t) => ({ value: t.id, label: t.personal ? tr('{0} (personal)', [t.name]) : t.name }))]} aria-label={tr('team')} />
          <Select value={plan} onChange={setPlan} options={[{ value: '', label: tr('the API') }, ...plans.map((p) => ({ value: p.id, label: tr('plan {0}', [p.name]) }))]} style={{ width: 180 }} aria-label={tr('plan')} />
          <button className="btn" disabled={!team} onClick={() => act(() => wapi.post(`/apis/${api.id}/access`, { team_id: team, plan_id: plan || null }), tr('Access given'))}>
            {tr('Give the access')}
          </button>
        </div>
      )}
    </div>
  );
}
