// What of an api is called without a credential: its public resources, and the endpoints of the plugins
// of its typed resources it opens (GET /models, a channel…). The product derives a keyless plan for them,
// kept to their paths and limited per caller (server/otoroshi/projection.js, publicPlanJson). And the
// endpoints of those plugins a plan may give access to.
import React from 'react';
import { Badge, Field, NumberInput, Select, Setting, Switch, useLoad } from '../../../shared/ui.jsx';
import { tr } from '../../../shared/i18n.jsx';
import { useWs } from '../../context.jsx';

// the endpoints of the plugins of the typed backends of a draft, by backend: { [backendId]: [{ key, method, path, title, group, served }] }
export function usePluginEndpoints(draft) {
  const { wapi, slug } = useWs();
  const typed = draft.type && draft.type !== 'http';
  const key = typed ? JSON.stringify(draft.backends) : '';
  const state = useLoad(() => (typed ? wapi.post('/plugin-endpoints', { draft }) : Promise.resolve({})), [slug, key]);
  return state.data || {};
}

// the endpoints of a plugin, grouped as it groups them, checked or not
export function EndpointChecklist({ endpoints, value, onChange, disabled }) {
  const groups = [];
  for (const e of endpoints) {
    const g = groups.find(([name]) => name === e.group);
    if (g) g[1].push(e);
    else groups.push([e.group, [e]]);
  }
  return (
    <div className="col gap-8">
      {groups.map(([group, list]) => (
        <div key={group} className="col gap-4">
          <div className="faint tiny">{group}</div>
          <div className="row wrap" style={{ gap: '4px 16px' }}>
            {list.map((e) => (
              <label key={e.key} className="checkbox small" title={e.title}>
                <input type="checkbox" checked={value.includes(e.key)} disabled={disabled} onChange={(ev) => onChange(ev.target.checked ? [...value, e.key] : value.filter((x) => x !== e.key))} />
                <span className="mono">{e.key}</span>
                {!e.served && <span className="faint tiny">{tr('no model yet')}</span>}
              </label>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// what of a resource is public, in the list of the resources
export function PublicBadge({ resource }) {
  if (resource.public) return <Badge kind="info">{tr('public')}</Badge>;
  if (resource.publicEndpoints?.length) return <Badge kind="info">{tr('{0} public', [resource.publicEndpoints.length])}</Badge>;
  return null;
}

// the setting of a resource: public, or some endpoints of its plugin
export function ResourcePublic({ r, endpoints, set }) {
  return (
    <Field
      label={tr('Public')}
      hint={
        r.public
          ? tr('called without a credential, through a plan of its own the product derives — limited per caller (Design › Resources › Public endpoints)')
          : endpoints?.length
            ? tr('the whole resource, or the endpoints of its backend checked below: called without a credential')
            : tr('called without a credential, the other resources keeping their plans')
      }
    >
      <Switch checked={!!r.public} onChange={set('public')} label={tr('Called without a credential')} />
      {!r.public && endpoints?.length > 0 && <EndpointChecklist endpoints={endpoints} value={r.publicEndpoints || []} onChange={set('publicEndpoints')} />}
    </Field>
  );
}

const WINDOWS = () => [
  { value: 1000, label: tr('second') },
  { value: 60000, label: tr('minute') },
  { value: 3600000, label: tr('hour') },
  { value: 86400000, label: tr('day') },
];

// the public endpoints of an api, and the limits of their callers: shown once something is public
export function PublicAccessCard({ draft, setDraft, readOnly }) {
  const resources = draft.resources.filter((r) => r.enabled !== false && r.public);
  const endpoints = draft.resources.filter((r) => r.enabled !== false && !r.public && r.publicEndpoints?.length).flatMap((r) => r.publicEndpoints.map((e) => ({ r, e })));
  if (!resources.length && !endpoints.length) return null;
  const pa = draft.publicAccess || { rateLimit: { enabled: true, calls: 10, windowMs: 1000 }, quota: {} };
  const setIn = (key, patch) => setDraft((d) => ({ ...d, publicAccess: { ...pa, ...(d.publicAccess || {}), [key]: { ...(d.publicAccess?.[key] || pa[key] || {}), ...patch } } }));
  const cp = draft.entrypoint.contextPath === '/' ? '' : draft.entrypoint.contextPath.replace(/\/$/, '');
  return (
    <div className="card">
      <div className="card-head">
        <h3 className="grow">{tr('Public endpoints')}</h3>
        <span className="faint small">{tr('a keyless plan the product derives, kept to these paths')}</span>
      </div>
      <div className="card-body col gap-12">
        <div className="row wrap gap-8">
          {resources.map((r) => (
            <code key={r.id} className="small">
              {(r.methods.length ? r.methods : ['*']).join(' ')} {cp}
              {r.path === '/' ? '/' : r.path}
              {r.exact ? '' : '*'}
            </code>
          ))}
          {endpoints.map(({ r, e }) => (
            <code key={`${r.id}${e}`} className="small">
              {e.split(' ')[0]} {cp}
              {r.path === '/' ? '' : r.path.replace(/\/$/, '')}
              {e.split(' ')[1]}
            </code>
          ))}
        </div>
        <p className="muted small">
          {tr('Called without a credential: the gateway identifies the caller by its address. A call elsewhere without a credential is refused as before (401); a credential reaches its own plan.')}
        </p>
        <Setting label={tr('Rate limit')} help={tr('per caller — its address')}>
          <Switch checked={pa.rateLimit.enabled} disabled={readOnly} onChange={(v) => setIn('rateLimit', { enabled: v })} label={tr('Limit the rate')} />
          {pa.rateLimit.enabled && (
            <div className="row">
              <NumberInput value={pa.rateLimit.calls} disabled={readOnly} onChange={(v) => setIn('rateLimit', { calls: v })} style={{ width: 140 }} />
              <span className="muted">{tr('calls per')}</span>
              <Select value={pa.rateLimit.windowMs} disabled={readOnly} onChange={(v) => setIn('rateLimit', { windowMs: Number(v) })} options={WINDOWS()} style={{ width: 140 }} />
            </div>
          )}
        </Setting>
        <Setting label={tr('Quotas')} help={tr('per caller; empty = unlimited')}>
          <div className="row">
            <Field label={tr('Daily')}>
              <NumberInput value={pa.quota?.daily} disabled={readOnly} onChange={(v) => setIn('quota', { daily: v })} placeholder={tr('unlimited')} />
            </Field>
            <Field label={tr('Monthly')}>
              <NumberInput value={pa.quota?.monthly} disabled={readOnly} onChange={(v) => setIn('quota', { monthly: v })} placeholder={tr('unlimited')} />
            </Field>
          </div>
        </Setting>
      </div>
    </div>
  );
}
