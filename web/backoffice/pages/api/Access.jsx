// The finer access of a plan of an API of an extension, and of a subscription that has its own (plan-access.js on
// the server): the models the keys of an AI inference API may call, the tools and the scopes of the keys of an
// MCP server, the channels and the operations of the keys of an event broker proxy — what the studios of the
// extensions set on a key, here on the keys of the subscriptions.
import React, { useState } from 'react';
import { Seg, Setting, TagsInput, TextArea, errorMessage, useLoad, useToast } from '../../../shared/ui.jsx';
import { tr } from '../../../shared/i18n.jsx';
import { useWs } from '../../context.jsx';

export const ACCESS_PARTS = { ai: ['models'], mcp: ['tools', 'scopes'], events: ['channels'] };
const OPERATIONS = ['publish', 'subscribe', 'request'];
const defaultNames = () => ({ mode: 'all', selected: [], include: [], exclude: [] });
const DEFAULTS = { models: defaultNames, tools: defaultNames, scopes: () => [], channels: () => ({ mode: 'all', selected: [], rules: [] }) };

// the name of the tab of a plan where its access is set
export const accessTabLabel = (type) => ({ ai: tr('Models'), mcp: tr('Tools'), events: tr('Channels') })[type] || null;

// what the access of an api may name: its models, its tools and scopes, its channels (GET …/access-options)
export function useAccessOptions(apiId) {
  const { wapi, slug } = useWs();
  return useLoad(() => (apiId ? wapi.get(`/apis/${apiId}/access-options`).catch(() => ({})) : Promise.resolve({})), [slug, apiId]);
}

// the channels of the draft being edited, with the operations each one offers
export function channelsOf(draft) {
  const out = new Map();
  for (const b of draft?.backends || [])
    for (const ch of b.kind === 'events' ? b.events?.channels || [] : [])
      if (ch?.name && ch.enabled !== false) out.set(ch.name, [...new Set([...(out.get(ch.name) || []), ...(ch.operations || [])])]);
  return [...out.entries()].map(([name, operations]) => ({ name, operations }));
}

const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);

// models or tools: every one, some of them, or rules
function NamesEditor({ part, value, onChange, known = [], readOnly }) {
  const v = { ...defaultNames(), ...(value || {}) };
  const set = (patch) => !readOnly && onChange({ ...v, ...patch });
  const [include, setInclude] = useState(v.include.join('\n'));
  const [exclude, setExclude] = useState(v.exclude.join('\n'));
  const models = part === 'models';
  const others = v.selected.filter((n) => !known.includes(n));
  return (
    <div className="col gap-8">
      <Seg
        value={v.mode}
        onChange={(mode) => set({ mode })}
        options={[
          { value: 'all', label: models ? tr('All models') : tr('All tools') },
          { value: 'selected', label: models ? tr('Selected models') : tr('Selected tools') },
          { value: 'rules', label: tr('Custom rules') },
        ]}
      />
      {v.mode === 'all' && (
        <div className="hint">{models ? tr('The keys may call every model of the API.') : tr('The keys may call every tool of the API — the ones their scopes give them.')}</div>
      )}
      {v.mode === 'selected' && (
        <>
          {known.length > 0 && (
            <div className="col gap-4">
              {known.map((n) => (
                <label key={n} className="row gap-8 small">
                  <input type="checkbox" checked={v.selected.includes(n)} disabled={readOnly} onChange={(e) => set({ selected: e.target.checked ? [...v.selected, n] : v.selected.filter((x) => x !== n) })} />
                  <span className="mono">{n}</span>
                </label>
              ))}
            </div>
          )}
          <TagsInput
            value={others}
            onChange={(o) => set({ selected: [...v.selected.filter((n) => known.includes(n)), ...o] })}
            placeholder={models ? tr('another model, as a call names it: gpt-4o, or provider/model') : tr('another tool, by its name')}
          />
          <div className="hint">
            {models
              ? tr('The keys may only call these models — the default model of each provider and the models the calls asked are offered; a load balancer or a router may still hand a call to any of its targets.')
              : tr('The keys may only see and call these tools: the others are hidden from tools/list and refused.')}{' '}
            {tr('{0} selected', [v.selected.length])}
          </div>
          {!v.selected.length && <div className="small negative-text">{models ? tr('Select at least one model.') : tr('Select at least one tool.')}</div>}
        </>
      )}
      {v.mode === 'rules' && (
        <div className="grid-2">
          <div className="col gap-4">
            <span className="small bold">{models ? tr('Allowed models') : tr('Allowed tools')}</span>
            <TextArea mono rows={3} value={include} disabled={readOnly} placeholder={models ? 'gpt-4o.*\nopenai/.*' : 'search_.*'} onChange={(t) => (setInclude(t), set({ include: lines(t) }))} />
          </div>
          <div className="col gap-4">
            <span className="small bold">{models ? tr('Blocked models') : tr('Blocked tools')}</span>
            <TextArea mono rows={3} value={exclude} disabled={readOnly} placeholder={models ? '.*-preview' : 'delete_.*'} onChange={(t) => (setExclude(t), set({ exclude: lines(t) }))} />
          </div>
          <div className="hint" style={{ gridColumn: '1 / -1' }}>
            {models
              ? tr('One regular expression per line, on the model a call names: model, provider/model or provider###model. Empty lists allow everything; a blocked one wins.')
              : tr('One regular expression per line, on the name of a tool. Empty lists allow everything; a blocked one wins.')}
          </div>
        </div>
      )}
    </div>
  );
}

// the operations of each channel, or rules
function ChannelsEditor({ value, onChange, channels = [], readOnly }) {
  const v = { ...DEFAULTS.channels(), ...(value || {}) };
  const set = (patch) => !readOnly && onChange({ ...v, ...patch });
  const [rules, setRules] = useState(v.rules.join('\n'));
  const has = (s) => v.selected.includes(s);
  const toggle = (s, on) => set({ selected: on ? [...v.selected, s] : v.selected.filter((x) => x !== s) });
  return (
    <div className="col gap-8">
      <Seg
        value={v.mode}
        onChange={(mode) => set({ mode })}
        options={[
          { value: 'all', label: tr('All channels') },
          { value: 'selected', label: tr('Selected channels') },
          { value: 'rules', label: tr('Custom rules') },
        ]}
      />
      {v.mode === 'all' && <div className="hint">{tr('The keys may do everything the channels of the API offer.')}</div>}
      {v.mode === 'selected' && (
        <>
          {channels.length ? (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{tr('Channel')}</th>
                    {OPERATIONS.map((o) => (
                      <th key={o}>{tr(o)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {channels.map((c) => (
                    <tr key={c.name}>
                      <td className="mono">{c.name}</td>
                      {OPERATIONS.map((o) => (
                        <td key={o}>
                          {c.operations.includes(o) ? (
                            <input type="checkbox" aria-label={`${c.name} ${o}`} checked={has(`${c.name}:${o}`)} disabled={readOnly} onChange={(e) => toggle(`${c.name}:${o}`, e.target.checked)} />
                          ) : (
                            <span className="faint">—</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="faint small">{tr('The API has no channel yet.')}</div>
          )}
          <div className="hint">{tr('The keys may only do these operations on these channels. The others do not exist for them.')}</div>
          {!v.selected.length && <div className="small negative-text">{tr('Select at least one operation of a channel.')}</div>}
        </>
      )}
      {v.mode === 'rules' && (
        <>
          <TextArea mono rows={3} value={rules} disabled={readOnly} placeholder={'orders:*\neu-*:subscribe'} onChange={(t) => (setRules(t), set({ rules: lines(t) }))} />
          <div className="hint">{tr('One rule per line: <channel>:<operation>, * standing for anything (orders:*, eu-*:subscribe, *:publish). A channel alone is all its operations.')}</div>
        </>
      )}
    </div>
  );
}

function ScopesEditor({ value = [], onChange, known = [], readOnly }) {
  return (
    <div className="col gap-4">
      <TagsInput value={value} onChange={(v) => !readOnly && onChange(v)} placeholder={tr('a scope, then enter')} />
      {known.length > 0 && (
        <div className="row gap-6 wrap small">
          <span className="faint">{tr('the scopes its tools ask:')}</span>
          {known.map((s) => (
            <button key={s} type="button" className="btn xs" disabled={readOnly || value.includes(s)} onClick={() => onChange([...value, s])}>
              {s}
            </button>
          ))}
        </div>
      )}
      <div className="hint">{tr('The scopes the keys carry: a tool the virtual server reserves to some scopes is offered to the keys that carry them. None: the tools reserved to a scope are hidden.')}</div>
    </div>
  );
}

const PART_LABEL = () => ({ models: tr('Models'), tools: tr('Tools'), scopes: tr('Scopes'), channels: tr('Channels') });

// one part of the access
function PartEditor({ part, value, onChange, options, readOnly }) {
  if (part === 'models') return <NamesEditor part="models" value={value} onChange={onChange} known={options.models || []} readOnly={readOnly} />;
  if (part === 'tools') return <NamesEditor part="tools" value={value} onChange={onChange} known={options.tools || []} readOnly={readOnly} />;
  if (part === 'scopes') return <ScopesEditor value={value || []} onChange={onChange} known={options.scopes || []} readOnly={readOnly} />;
  return <ChannelsEditor value={value} onChange={onChange} channels={options.channels || []} readOnly={readOnly} />;
}

// the access of a plan, every part of its type
export function AccessEditor({ type, value = {}, onChange, options = {}, readOnly }) {
  const parts = ACCESS_PARTS[type] || [];
  return (
    <div className="col gap-8">
      {parts.map((part) => (
        <Setting key={part} label={PART_LABEL()[part]}>
          <PartEditor part={part} value={value[part] ?? DEFAULTS[part]()} onChange={(v) => onChange({ ...value, [part]: v })} options={options} readOnly={readOnly} />
        </Setting>
      ))}
      {type === 'mcp' && options.connectors > 0 && (
        <div className="hint">{tr('The tools of its MCP connectors are those of remote servers: name them, or write rules.')}</div>
      )}
    </div>
  );
}

// a part, in a line
export function accessLine(part, v) {
  if (part === 'scopes') return v?.length ? v.join(', ') : tr('none');
  if (!v || v.mode === 'all') return { models: tr('all models'), tools: tr('all tools'), channels: tr('all channels') }[part];
  if (v.mode === 'selected') return v.selected.join(', ');
  if (part === 'channels') return v.rules.join(', ');
  return [v.include.length ? tr('allowed: {0}', [v.include.join(', ')]) : null, v.exclude.length ? tr('blocked: {0}', [v.exclude.join(', ')]) : null].filter(Boolean).join(' · ') || tr('all');
}

// the access of a subscription: its plan's, or its own, part by part — saved as a whole (PUT …/overrides)
export function SubscriptionAccess({ sub, view, type, canManage, onSaved }) {
  const { wapi } = useWs();
  const toast = useToast();
  const options = useAccessOptions(sub.api_id);
  const parts = ACCESS_PARTS[type] || [];
  const [own, setOwn] = useState(() => ({ ...(view?.own || {}) }));
  const [busy, setBusy] = useState(false);
  if (!parts.length) return null;
  const save = async () => {
    setBusy(true);
    try {
      const r = await wapi.put(`/subscriptions/${sub.id}/overrides`, { ...(sub.overrides || {}), access: own });
      toast(r.resync ? tr('Access saved — its keys synchronised again') : tr('Access saved'));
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
          <Setting key={part} label={PART_LABEL()[part]} help={mine ? null : tr('as its plan: {0}', [accessLine(part, view?.plan?.[part])])}>
            <div className="col gap-8">
              {canManage && (
                <Seg
                  value={mine ? 'own' : 'plan'}
                  onChange={(m) => setOwn((o) => (m === 'own' ? { ...o, [part]: view?.plan?.[part] ?? DEFAULTS[part]() } : Object.fromEntries(Object.entries(o).filter(([k]) => k !== part))))}
                  options={[
                    { value: 'plan', label: tr('As its plan') },
                    { value: 'own', label: tr('Its own') },
                  ]}
                />
              )}
              {mine ? (
                <PartEditor part={part} value={own[part]} onChange={(v) => setOwn((o) => ({ ...o, [part]: v }))} options={options.data || {}} readOnly={!canManage} />
              ) : (
                !canManage && <span className="small">{accessLine(part, view?.plan?.[part])}</span>
              )}
            </div>
          </Setting>
        );
      })}
      {canManage && (
        <button className="btn sm primary" style={{ alignSelf: 'flex-start' }} disabled={!changed || busy} onClick={save}>
          {tr('Save its access')}
        </button>
      )}
    </div>
  );
}
