// The design of an API from its OpenAPI specification: read it (an url the product fetches, a local
// file, or the specification of the draft), say where the API is exposed and the backend it calls,
// choose its resources — one per path, or one for the whole API —, see what the backend will receive;
// then the draft of the console is changed, to review and save like any change. Every preview is a dry
// run of the admin API, on the draft of the console.
import React, { useEffect, useRef, useState } from 'react';
import { Badge, Callout, Field, FileButton, Icon, Input, Modal, Seg, errorMessage } from '../../../shared/ui.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../../shared/lists.jsx';
import { useWs } from '../../context.jsx';
import { tr, Tr } from '../../../shared/i18n.jsx';

const pathOf = (url) => {
  try {
    const p = new URL(url).pathname.replace(/\/+$/, '');
    return p || '/';
  } catch {
    return '/';
  }
};

export function OpenapiWizard({ api, draft, onApply, onClose }) {
  const { wapi } = useWs();
  const [source, setSource] = useState({ url: '', content: draft.openapi?.content?.trim() ? draft.openapi.content : null, name: draft.openapi?.content?.trim() ? tr('the specification of the draft') : '' });
  const [read, setRead] = useState(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState(null);
  const [form, setForm] = useState({ domain: draft.entrypoint.domain, contextPath: draft.entrypoint.contextPath, backend: '', mode: 'paths', resources: 'replace' });
  const [only, setOnly] = useState(null);
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const seq = useRef(0);

  const body = (extra = {}) => ({ ...(source.content ? { content: source.content } : { url: source.url.trim() }), draft, ...extra });

  // the specification read: what it says of itself, and the design it proposes
  const readIt = async () => {
    setReading(true);
    setError(null);
    try {
      const r = await wapi.post(`/apis/${api.id}/design/openapi?dry_run=true`, body());
      const server = r.summary.server || '';
      // the context path the backend expects, when the draft has none of its own
      const contextPath = draft.entrypoint.contextPath && draft.entrypoint.contextPath !== '/' ? draft.entrypoint.contextPath : pathOf(server);
      setRead(r);
      setSource((s) => ({ ...s, content: r.content }));
      setForm((f) => ({ ...f, backend: f.backend || server, contextPath }));
      setOnly(r.summary.operations.map((o) => o.path));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setReading(false);
    }
  };

  // the preview, again at each change of the design
  useEffect(() => {
    if (!read) return;
    const n = ++seq.current;
    setPreviewing(true);
    const t = setTimeout(async () => {
      try {
        const r = await wapi.post(`/apis/${api.id}/design/openapi?dry_run=true`, body({ ...form, only }));
        if (n === seq.current) setPreview(r);
      } catch (e) {
        if (n === seq.current) setPreview({ error: errorMessage(e) });
      } finally {
        if (n === seq.current) setPreviewing(false);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [read, form, only]);

  const ops = read?.summary.operations || [];
  const page = useLocalPaging(ops, { local: true, size: 10, text: (o) => `${o.path} ${o.methods.join(' ')} ${o.name} ${(o.tags || []).join(' ')}` });
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const chosen = new Set(only || []);
  const toggle = (p, on) => setOnly((list) => (on ? [...new Set([...(list || []), p])] : (list || []).filter((x) => x !== p)));
  const report = preview?.report;
  const canApply = read && preview?.draft && !preview.error && !previewing && (form.mode === 'whole' || chosen.size > 0);

  return (
    <Modal
      title={tr('Design from an OpenAPI specification')}
      size="wide"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {tr('Cancel')}
          </button>
          <button className="btn primary" disabled={!canApply} onClick={() => onApply(preview.draft, report)}>
            {tr('Apply to the draft')}
          </button>
        </>
      }
    >
      <div className="col gap-16">
        <p className="muted small" style={{ margin: 0 }}>
          {tr('The exposure of the API, its backend, its resources and its documentation, from its specification. The draft is changed in the console: review it, then save it.')}
        </p>

        <section className="col gap-8">
          <h3>{tr('1. The specification')}</h3>
          <div className="row gap-8 wrap">
            <input
              className="input grow"
              style={{ minWidth: 280 }}
              value={source.url}
              onChange={(e) => setSource({ url: e.target.value, content: null, name: '' })}
              placeholder={tr('https://…/openapi.json — fetched by the product')}
              aria-label={tr('url of the specification')}
            />
            <FileButton accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml" onFile={(text, file) => setSource({ url: '', content: text, name: file.name })}>
              {tr('From a local file…')}
            </FileButton>
            <button className="btn primary" disabled={reading || (!source.url.trim() && !source.content)} onClick={readIt}>
              {reading ? <span className="spinner" /> : <Icon name="download" />} {tr('Read it')}
            </button>
          </div>
          {source.content && !source.url && source.name && (
            <div className="faint small">
              <Tr text={'From {0}.'} args={[source.name]} />
            </div>
          )}
          {error && <Callout kind="negative">{error}</Callout>}
          {read && (
            <div className="panel row gap-8 wrap">
              <span className="bold">{read.summary.title || tr('(no title)')}</span>
              {read.summary.version && <Badge>{read.summary.version}</Badge>}
              <Badge kind="info">{read.summary.format}</Badge>
              <span className="muted small">{tr('{0} path(s)', [ops.length])}</span>
              {read.summary.server && <span className="mono small faint">{read.summary.server}</span>}
            </div>
          )}
        </section>

        {read && (
          <>
            <section className="col gap-8">
              <h3>{tr('2. Exposure and backend')}</h3>
              <div className="grid-2">
                <Field label={tr('Domain')} hint={tr('the hostname the gateway serves the API on')}>
                  <Input value={form.domain} onChange={set('domain')} mono />
                </Field>
                <Field label={tr('Context path')} hint={tr('the prefix of every resource on the gateway')}>
                  <Input value={form.contextPath} onChange={set('contextPath')} mono />
                </Field>
              </div>
              <Field label={tr('Backend address')} hint={tr('where the gateway sends the calls: the first server of the specification by default')}>
                <Input value={form.backend} onChange={set('backend')} mono placeholder={tr('https://backend.internal:8443/api')} />
              </Field>
            </section>

            <section className="col gap-8">
              <h3>{tr('3. Resources')}</h3>
              <div className="row gap-16 wrap">
                <Seg
                  value={form.mode}
                  onChange={set('mode')}
                  options={[
                    { value: 'paths', label: tr('A resource per path') },
                    { value: 'whole', label: tr('One resource for the whole API') },
                  ]}
                />
                <Seg
                  value={form.resources}
                  onChange={set('resources')}
                  options={[
                    { value: 'replace', label: tr('In place of the resources of the draft ({0})', [draft.resources.length]) },
                    { value: 'add', label: tr('Added to them') },
                  ]}
                />
              </div>
              <p className="faint small" style={{ margin: 0 }}>
                {form.mode === 'paths'
                  ? tr('Each path its resource: its methods, matched exactly, its parameters named segments; any other path is refused by the gateway, and a plan may give access to some of them only.')
                  : tr('One resource answers every path under the context path, which the gateway takes off before calling the backend.')}
              </p>
              {form.mode === 'paths' && (
                <>
                  <ListToolbar paging={page} placeholder={tr('search paths, methods, names, tags')} />
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th style={{ width: 32 }}>
                            <input
                              type="checkbox"
                              aria-label={tr('every path')}
                              checked={chosen.size === ops.length && ops.length > 0}
                              onChange={(e) => setOnly(e.target.checked ? ops.map((o) => o.path) : [])}
                            />
                          </th>
                          <th>{tr('Path')}</th>
                          <th>{tr('Methods')}</th>
                          <th>{tr('Name')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {page.items.map((o) => (
                          <tr key={o.path}>
                            <td>
                              <input type="checkbox" aria-label={o.path} checked={chosen.has(o.path)} onChange={(e) => toggle(o.path, e.target.checked)} />
                            </td>
                            <td className="mono small">{o.path}</td>
                            <td className="small">{o.methods.join(' ')}</td>
                            <td className="small">{o.name}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pager paging={page} total={page.total} />
                </>
              )}
            </section>

            <section className="col gap-8">
              <h3>{tr('4. What the draft becomes')}</h3>
              {previewing && !report && <span className="spinner" />}
              {preview?.error && <Callout kind="negative">{preview.error}</Callout>}
              {report && (
                <div className="col gap-8" style={{ opacity: previewing ? 0.6 : 1 }}>
                  <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                    <li>
                      <Tr text={'Exposed on {0}'} args={[<code key="e">{`${report.entrypoint.domain}${report.entrypoint.contextPath === '/' ? '' : report.entrypoint.contextPath}`}</code>]} />
                      {report.entrypoint.contextPath !== '/' && report.mode === 'paths' && (
                        <span className="muted"> — {report.entrypoint.stripContextPath ? tr('the context path stripped before the backend') : tr('the context path forwarded to the backend')}</span>
                      )}
                    </li>
                    <li>
                      {report.backend.created ? (
                        <Tr text={'A new backend {0}: {1}, root {2}'} args={[<b key="n">{report.backend.name}</b>, <code key="t">{`${report.backend.target.hostname}:${report.backend.target.port}${report.backend.target.tls ? ' (TLS)' : ''}`}</code>, <code key="r">{report.backend.root}</code>]} />
                      ) : (
                        <Tr text={'The backend {0} of the draft'} args={[<b key="n">{report.backend.name}</b>]} />
                      )}
                    </li>
                    <li>
                      {report.resources_mode === 'replace' ? tr('{0} resource(s), in place of the {1} of the draft', [report.resources, report.replaced]) : tr('{0} resource(s) added', [report.resources])}
                    </li>
                    {report.removed_backends.length > 0 && <li>{tr('Backends no resource calls any more, removed: {0}', [report.removed_backends.join(', ')])}</li>}
                    <li>{tr('The specification becomes the OpenAPI of the API, shown on the portal')}</li>
                  </ul>
                  {report.example && (
                    <div className="panel col gap-4">
                      <div className="label">{tr('A call, and what the backend receives')}</div>
                      <div className="mono small">
                        {report.example.method} {report.example.gateway}
                      </div>
                      <div className="mono small">→ {report.example.backend}</div>
                    </div>
                  )}
                  {report.warnings.map((w) => (
                    <Callout key={w.code} kind="warning">
                      {w.message}
                    </Callout>
                  ))}
                  {preview.validation?.errors?.length > 0 && (
                    <Callout kind="warning" title={tr('The draft will still need')}>
                      {preview.validation.errors.slice(0, 5).map((e) => (
                        <div key={e.path} className="small">
                          {e.message}
                        </div>
                      ))}
                    </Callout>
                  )}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </Modal>
  );
}
