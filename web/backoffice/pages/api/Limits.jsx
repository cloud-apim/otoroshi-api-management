// The limits a subscription has of its own instead of its plan's (subscription-overrides.js on the server): its
// rate limit and its daily and monthly quotas — applied by the gateway to its keys —, the AI budget of a
// subscription to an AI inference API, its quotas of tool calls (MCP) or of events. Part by part: as its plan,
// or its own, which starts from its plan's.
import React, { useState } from 'react';
import { NumberInput, Seg, Select, Setting, errorMessage, useToast } from '../../../shared/ui.jsx';
import { fmtNumber, fmtWindow } from '../../../shared/lib.js';
import { tr } from '../../../shared/i18n.jsx';
import { useWs } from '../../context.jsx';
import { TopUpsEditor, topUpsLine } from './TopUps.jsx';

const WINDOWS = () => [
  { value: 1000, label: tr('second') },
  { value: 60000, label: tr('minute') },
  { value: 3600000, label: tr('hour') },
  { value: 86400000, label: tr('day') },
];
const PERIODS = () => [
  { value: 'hour', label: tr('an hour') },
  { value: 'day', label: tr('a day') },
  { value: 'week', label: tr('a week') },
  { value: 'month', label: tr('a month') },
  { value: 'year', label: tr('a year') },
];
const windows = (l) => [l?.perMinute ? tr('{0} a minute', [fmtNumber(l.perMinute)]) : null, l?.perDay ? tr('{0} a day', [fmtNumber(l.perDay)]) : null, l?.perMonth ? tr('{0} a month', [fmtNumber(l.perMonth)]) : null].filter(Boolean).join(' · ') || tr('no limit');
const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

// a part, in a line: what its plan says
function planLine(part, v) {
  if (part === 'rateLimit') return v?.enabled ? tr('{0} calls a {1}', [fmtNumber(v.calls), fmtWindow(v.windowMs)]) : tr('no rate limit');
  if (part === 'quota') return [v?.daily ? tr('{0} a day', [fmtNumber(v.daily)]) : null, v?.monthly ? tr('{0} a month', [fmtNumber(v.monthly)]) : null].filter(Boolean).join(' · ') || tr('no quota');
  if (part === 'aiBudget')
    return v?.mode === 'described' ? [[v.tokens ? tr('{0} tokens', [fmtNumber(v.tokens)]) : null, v.usd ? `$${v.usd}` : null].filter(Boolean).join(' · ') + ` ${tr('per {0}', [v.period])}`, topUpsLine(v.topUps)].filter(Boolean).join(' — ') : v?.mode === 'reference' ? tr('a budget of the gateway') : tr('no AI budget');
  if (part === 'toolsQuota') return windows(v);
  if (part === 'eventsQuota') return `${tr('published')}: ${windows(v?.published)} — ${tr('consumed')}: ${windows(v?.consumed)}`;
  return '';
}

// what its own starts from: its plan's
function startFrom(part, plan) {
  if (part === 'rateLimit') return { enabled: true, calls: plan.rateLimit?.calls || 10, windowMs: plan.rateLimit?.windowMs || 1000 };
  if (part === 'quota') return { daily: plan.quota?.daily ?? null, monthly: plan.quota?.monthly ?? null };
  if (part === 'aiBudget') return plan.aiBudget?.mode === 'described' ? { period: plan.aiBudget.period, tokens: plan.aiBudget.tokens, usd: plan.aiBudget.usd, action: plan.aiBudget.action, topUps: plan.aiBudget.topUps } : { period: 'month', tokens: null, usd: null, action: 'block' };
  if (part === 'toolsQuota') return { ...(plan.toolsQuota || {}) };
  if (part === 'eventsQuota') return { published: { ...(plan.eventsQuota?.published || {}) }, consumed: { ...(plan.eventsQuota?.consumed || {}) } };
  return {};
}

function WindowsEditor({ value = {}, onChange, label }) {
  return (
    <div className="row gap-8 wrap">
      {[
        ['perMinute', tr('a minute')],
        ['perDay', tr('a day')],
        ['perMonth', tr('a month')],
      ].map(([k, l]) => (
        <label key={k} className="col gap-4 small" style={{ width: 130 }}>
          <span className="faint">{label ? `${label} — ${l}` : l}</span>
          <NumberInput value={value[k] ?? ''} placeholder={tr('no limit')} onChange={(v) => onChange({ ...value, [k]: num(v) })} />
        </label>
      ))}
    </div>
  );
}

function PartEditor({ part, value, onChange }) {
  const set = (patch) => onChange({ ...value, ...patch });
  if (part === 'rateLimit')
    return (
      <div className="row gap-8">
        <NumberInput value={value.calls ?? ''} onChange={(v) => set({ calls: num(v) })} style={{ width: 120 }} />
        <span className="small">{tr('calls a')}</span>
        <Select value={value.windowMs} onChange={(v) => set({ windowMs: Number(v) })} options={WINDOWS()} style={{ width: 130 }} />
      </div>
    );
  if (part === 'quota')
    return (
      <div className="row gap-8 wrap">
        <label className="col gap-4 small" style={{ width: 160 }}>
          <span className="faint">{tr('a day')}</span>
          <NumberInput value={value.daily ?? ''} placeholder={tr('no quota')} onChange={(v) => set({ daily: num(v) })} />
        </label>
        <label className="col gap-4 small" style={{ width: 160 }}>
          <span className="faint">{tr('a month')}</span>
          <NumberInput value={value.monthly ?? ''} placeholder={tr('no quota')} onChange={(v) => set({ monthly: num(v) })} />
        </label>
      </div>
    );
  if (part === 'aiBudget')
    return (
      <div className="row gap-8 wrap">
        <label className="col gap-4 small" style={{ width: 140 }}>
          <span className="faint">{tr('Tokens')}</span>
          <NumberInput value={value.tokens ?? ''} onChange={(v) => set({ tokens: num(v) })} />
        </label>
        <label className="col gap-4 small" style={{ width: 120 }}>
          <span className="faint">{tr('Dollars')}</span>
          <NumberInput value={value.usd ?? ''} onChange={(v) => set({ usd: num(v) })} />
        </label>
        <label className="col gap-4 small" style={{ width: 130 }}>
          <span className="faint">{tr('Every')}</span>
          <Select value={value.period} onChange={(v) => set({ period: v })} options={PERIODS()} />
        </label>
        <label className="col gap-4 small" style={{ width: 170 }}>
          <span className="faint">{tr('Over it')}</span>
          <Select
            value={value.action}
            onChange={(v) => set({ action: v })}
            options={[
              { value: 'block', label: tr('refused') },
              { value: 'soft', label: tr('counted, served') },
            ]}
          />
        </label>
        <TopUpsEditor value={value.topUps} onChange={(v) => set({ topUps: v })} />
      </div>
    );
  if (part === 'toolsQuota') return <WindowsEditor value={value} onChange={onChange} />;
  return (
    <div className="col gap-8">
      <WindowsEditor value={value.published} onChange={(v) => set({ published: v })} label={tr('published')} />
      <WindowsEditor value={value.consumed} onChange={(v) => set({ consumed: v })} label={tr('consumed')} />
    </div>
  );
}

const LABELS = () => ({ rateLimit: tr('Rate limit'), quota: tr('Quotas'), aiBudget: tr('AI budget'), toolsQuota: tr('Tool calls'), eventsQuota: tr('Events') });
const PARTS = { ai: ['aiBudget'], mcp: ['toolsQuota'], events: ['eventsQuota'] };

export function SubscriptionLimits({ sub, view, type, canManage, onSaved }) {
  const { wapi } = useWs();
  const toast = useToast();
  const parts = ['rateLimit', 'quota', ...(PARTS[type] || [])];
  const [own, setOwn] = useState(() => ({ ...(view?.own || {}) }));
  const [busy, setBusy] = useState(false);
  const plan = view?.plan || {};
  // a quota of tool calls or of events of its own needs its plan to have one: its plugin counts it
  const plugin = (part) => (part === 'toolsQuota' ? Object.values(plan.toolsQuota || {}).some(Boolean) : part === 'eventsQuota' ? [plan.eventsQuota?.published, plan.eventsQuota?.consumed].some((l) => Object.values(l || {}).some(Boolean)) : true);
  const save = async () => {
    setBusy(true);
    try {
      const { access } = sub.overrides || {};
      const r = await wapi.put(`/subscriptions/${sub.id}/overrides`, { ...(access ? { access } : {}), ...own });
      toast(r.resync ? tr('Limits saved — its keys synchronised again') : tr('Limits saved'));
      onSaved?.();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
    setBusy(false);
  };
  const changed = JSON.stringify(own) !== JSON.stringify(view?.own || {});
  return (
    <div className="col gap-8">
      {parts.map((part) => {
        const mine = own[part] !== undefined;
        return (
          <Setting key={part} label={LABELS()[part]} help={tr('its plan: {0}', [planLine(part, plan[part])])}>
            <div className="col gap-8">
              {canManage && plugin(part) && (
                <Seg
                  value={mine ? 'own' : 'plan'}
                  onChange={(m) => setOwn((o) => (m === 'own' ? { ...o, [part]: startFrom(part, plan) } : Object.fromEntries(Object.entries(o).filter(([k]) => k !== part))))}
                  options={[
                    { value: 'plan', label: tr('As its plan') },
                    { value: 'own', label: tr('Its own') },
                  ]}
                />
              )}
              {!plugin(part) && <span className="faint small">{tr('its plan has none: give it one, its subscriptions may then have their own')}</span>}
              {mine && <PartEditor part={part} value={own[part]} onChange={(v) => setOwn((o) => ({ ...o, [part]: v }))} />}
            </div>
          </Setting>
        );
      })}
      {canManage && (
        <button className="btn sm primary" style={{ alignSelf: 'flex-start' }} disabled={!changed || busy} onClick={save}>
          {tr('Save its limits')}
        </button>
      )}
    </div>
  );
}
