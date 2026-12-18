// The validation of a request in ordered steps — of a plan, between its form and its payment; of the joining of a
// portal, after its questions (scope="joining") —: the review of the team of the API (of the administrators), an
// external validator by email, a third-party system over HTTP (a decision endpoint of the workspace). A request keeps
// the steps it was made on.
import React from 'react';
import { Icon, Input, NumberInput, Select, TagsInput, useLoad } from '../../../shared/ui.jsx';
import { useWs } from '../../context.jsx';
import { tr } from '../../../shared/i18n.jsx';

const KINDS = (scope) => [
  { value: 'review', label: scope === 'joining' ? tr('The review of the administrators') : tr('The review of the team of the API') },
  { value: 'email', label: tr('An external validator, by email') },
  { value: 'http', label: tr('A third-party system, over HTTP') },
];
let seq = 0;
const newStep = (kind) => ({ id: `step_${Date.now().toString(36)}${(seq++).toString(36)}`, kind, name: '', ...(kind === 'email' ? { emails: [], mode: 'any', linkDays: 7 } : kind === 'http' ? { endpointId: '', deadlineHours: 72 } : {}) });

export function StepsEditor({ steps = [], onChange, scope = 'plan' }) {
  const { wapi } = useWs();
  const endpoints = useLoad(() => wapi.get('/decision-endpoints').catch(() => []), []);
  const set = (i, patch) => onChange(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i, by) => {
    const next = [...steps];
    const [s] = next.splice(i, 1);
    next.splice(i + by, 0, s);
    onChange(next);
  };
  return (
    <div className="col gap-8">
      <div className="faint small">{scope === 'joining' ? tr('1. the questions of the portal, when joining; then these steps, in order. None: the review of the administrators.') : tr('1. its form — the request form, the usage statement, the terms — when subscribing; then these steps, in order; the payment last.')}</div>
      {steps.map((s, i) => (
        <div key={s.id} className="panel col gap-8" style={{ minWidth: 0 }}>
          <div className="row gap-8 wrap">
            <span className="badge">{i + 2}</span>
            <Select value={s.kind} onChange={(kind) => set(i, { ...newStep(kind), id: s.id, name: s.name })} options={KINDS(scope)} aria-label={tr('kind of step')} style={{ width: 'auto' }} />
            <div style={{ flex: '1 1 160px', minWidth: 0 }}>
              <Input value={s.name} onChange={(v) => set(i, { name: v })} placeholder={scope === 'joining' ? tr('its name, as the person reads it: Partners, Directory…') : tr('its name, as the consumer reads it: Legal, CRM…')} aria-label={tr('name of the step')} />
            </div>
            <button className="btn ghost sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label={tr('move up')}>
              <Icon name="chevronUp" size={13} />
            </button>
            <button className="btn ghost sm" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label={tr('move down')}>
              <Icon name="chevronDown" size={13} />
            </button>
            <button className="btn ghost sm" onClick={() => onChange(steps.filter((_, j) => j !== i))} aria-label={tr('remove the step')}>
              <Icon name="trash" size={13} />
            </button>
          </div>
          {s.kind === 'review' && <div className="faint small">{scope === 'joining' ? tr('the administrators of the workspace are told, and accept or reject, in the console') : tr('its producers are told, and accept — with limits of its own, metadata on its keys — or reject, in the console')}</div>}
          {s.kind === 'email' && (
            <>
              <TagsInput value={s.emails || []} onChange={(v) => set(i, { emails: v })} placeholder={tr('legal@acme.com, and others: Enter after each')} />
              <div className="row gap-8 wrap">
                <Select
                  value={s.mode || 'any'}
                  onChange={(v) => set(i, { mode: v })}
                  options={[
                    { value: 'any', label: tr('One of them decides') },
                    { value: 'all', label: tr('All of them must accept') },
                  ]}
                  aria-label={tr('who decides')}
                  style={{ width: 'auto' }}
                />
                <NumberInput value={s.linkDays} onChange={(v) => set(i, { linkDays: v })} min={1} max={60} style={{ width: 90 }} aria-label={tr('days of the links')} />
                <span className="faint small">{tr('days: a signed link to each address, once, to a page of the portal — no account needed')}</span>
              </div>
            </>
          )}
          {s.kind === 'http' && (
            <div className="row gap-8 wrap">
              <Select
                value={s.endpointId || ''}
                onChange={(v) => set(i, { endpointId: v })}
                options={[{ value: '', label: endpoints.data?.length ? tr('a decision endpoint…') : tr('no decision endpoint: Workspace settings › Webhooks') }, ...(endpoints.data || []).map((e) => ({ value: e.id, label: `${e.name} — ${e.url}` }))]}
                aria-label={tr('decision endpoint')}
                style={{ width: 'auto', maxWidth: '100%' }}
              />
              <NumberInput value={s.deadlineHours} onChange={(v) => set(i, { deadlineHours: v })} min={1} max={1440} style={{ width: 90 }} aria-label={tr('hours before its deadline')} />
              <span className="faint small">{scope === 'joining' ? tr('hours: called, signed as the webhooks, again while it does not answer; it answers accept — with the metadata of the member —, reject or pending, then calls back') : tr('hours: called, signed as the webhooks, again while it does not answer; it answers accept, reject or pending — then calls back')}</span>
            </div>
          )}
        </div>
      ))}
      <div className="row gap-8 wrap">
        {KINDS(scope).map((k) => (
          <button key={k.value} className="btn sm" onClick={() => onChange([...steps, newStep(k.value)])}>
            <Icon name="plus" size={13} /> {k.label}
          </button>
        ))}
      </div>
    </div>
  );
}
