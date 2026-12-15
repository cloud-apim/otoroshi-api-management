// The backends of an api whose type is not http: each one a plugin of an extension of the gateway — the
// providers and the models of an AI inference proxy, the tools of an MCP server, the channels of an
// event broker proxy. What they reference are the entities of the gateway usable in the workspace and
// its shared entities (GET …/backend-references/<kind>).
import React, { useState } from 'react';
import { Link } from '../../../shared/router.jsx';
import { Badge, Callout, Empty, Field, Icon, Input, Loader, Modal, Select, Switch, TagsInput, TextArea, useLoad } from '../../../shared/ui.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../../shared/lists.jsx';
import { tr } from '../../../shared/i18n.jsx';
import { useWs } from '../../context.jsx';
import { API_TYPE_META } from '../../../shared/api-types.js';

const rid = (p) => `${p}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
const OPERATIONS = ['publish', 'subscribe', 'request'];

export function newTypedBackend(kind) {
  const base = { id: rid('backend'), name: 'backend', kind };
  if (kind === 'ai') return { ...base, ai: { providers: [], embeddingModels: [], imageModels: [], audioModels: [], moderationModels: [], ocrModels: [], decisionModels: [], contexts: [], mcpServer: null, responseHeaders: false } };
  if (kind === 'mcp') return { ...base, mcp: { server: null } };
  return { ...base, events: { channels: [newChannel()] } };
}

const newChannel = () => ({ name: 'events', description: '', enabled: true, operations: ['publish', 'subscribe'], connection: '', options: { topic: '' }, allowedTopics: [] });

// where the entities a backend picks are made usable
function NothingUsable({ label }) {
  const { slug, isAdmin } = useWs();
  return (
    <div className="faint small">
      {tr('No {0} usable in the workspace: its administrators make the ones of the gateway usable, or create shared entities —', [tr(label)])}{' '}
      {isAdmin ? (
        <Link className="link" to={`/ws/${slug}/settings/entities`}>
          {tr('Workspace settings › Gateway entities')}
        </Link>
      ) : (
        tr('Workspace settings › Gateway entities')
      )}
    </div>
  );
}

// the entities of a field, checked; an id the workspace may no longer use stays, said
function RefChecklist({ refField, value = [], onChange, disabled }) {
  const options = refField?.options || [];
  const unknown = value.filter((id) => !options.some((o) => o.id === id));
  if (!options.length && !unknown.length) return <NothingUsable label={refField?.label || 'entity'} />;
  const toggle = (id, on) => onChange(on ? [...value, id] : value.filter((x) => x !== id));
  return (
    <div className="col gap-4">
      {options.map((o) => (
        <label key={o.id} className="row gap-8 small">
          <input type="checkbox" checked={value.includes(o.id)} disabled={disabled} onChange={(e) => toggle(o.id, e.target.checked)} />
          <span>{o.name}</span>
          <span className="faint tiny mono">{o.id}</span>
          {o.scope === 'shared' && <Badge>{tr('shared')}</Badge>}
          {o.present === false && <Badge kind="negative">{tr('not on the gateway')}</Badge>}
        </label>
      ))}
      {unknown.map((id) => (
        <label key={id} className="row gap-8 small">
          <input type="checkbox" checked disabled={disabled} onChange={() => toggle(id, false)} />
          <span className="mono">{id}</span>
          <Badge kind="negative">{tr('not usable in the workspace')}</Badge>
        </label>
      ))}
    </div>
  );
}

function RefSelect({ refField, value, onChange, disabled, optional = false }) {
  const options = refField?.options || [];
  if (!options.length && !value) return <NothingUsable label={refField?.label || 'entity'} />;
  const known = options.some((o) => o.id === value);
  return (
    <Select
      value={value || ''}
      disabled={disabled}
      onChange={(v) => onChange(v || null)}
      options={[
        ...(optional || !value ? [{ value: '', label: optional ? tr('none') : tr('choose…') }] : []),
        ...options.map((o) => ({ value: o.id, label: `${o.name}${o.scope === 'shared' ? ` (${tr('shared')})` : ''}` })),
        ...(value && !known ? [{ value, label: `${value} — ${tr('not usable in the workspace')}` }] : []),
      ]}
    />
  );
}

function AiForm({ b, set, refs, readOnly }) {
  const c = b.ai;
  const field = (f) => refs.find((r) => r.field === f);
  return (
    <>
      <Field label={tr('Providers')} hint={tr('the chat, completions, responses and models endpoints; a call picks one with the model "<provider>/<model>", the first one otherwise')}>
        <RefChecklist refField={field('providers')} value={c.providers} disabled={readOnly} onChange={(v) => set({ providers: v })} />
      </Field>
      <details>
        <summary className="small">{tr('Other models: embeddings, images, audio, moderation, OCR, decisions')}</summary>
        <div className="col gap-12 mt-8">
          {['embeddingModels', 'imageModels', 'audioModels', 'moderationModels', 'ocrModels', 'decisionModels'].map((f) => (
            <Field key={f} label={tr(field(f)?.label || f)}>
              <RefChecklist refField={field(f)} value={c[f]} disabled={readOnly} onChange={(v) => set({ [f]: v })} />
            </Field>
          ))}
        </div>
      </details>
      <Field label={tr('Presets')} hint={tr('a request applies one with its "context" field; GET …/contexts lists them')}>
        <RefChecklist refField={field('contexts')} value={c.contexts || []} disabled={readOnly} onChange={(v) => set({ contexts: v })} />
      </Field>
      <Field label={tr('Tools on …/mcp')} hint={tr('an MCP virtual server of the gateway, served beside the models with the same API keys')}>
        <RefSelect refField={field('mcpServer')} value={c.mcpServer} optional disabled={readOnly} onChange={(v) => set({ mcpServer: v })} />
      </Field>
      <Switch checked={c.responseHeaders} disabled={readOnly} onChange={(v) => set({ responseHeaders: v })} label={tr('The model, provider, tokens and cost of each call in headers of its response')} />
    </>
  );
}

function McpForm({ b, set, refs, readOnly }) {
  const field = (f) => refs.find((r) => r.field === f);
  return (
    <Field
      label={tr('MCP virtual server')}
      hint={tr('the server of the gateway the API exposes: its tools, its MCP connectors, its resources and prompts, its scopes and whether its calls are audited are its own')}
    >
      <RefSelect refField={field('server')} value={b.mcp.server} disabled={readOnly} onChange={(v) => set({ server: v })} />
    </Field>
  );
}

// the options of a channel, as key=value lines: the topic, the group of the consumers…
const optionsText = (o) => Object.entries(o || {}).map(([k, v]) => `${k}=${v}`).join('\n');
const optionsOf = (s) =>
  Object.fromEntries(
    String(s || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const i = l.indexOf('=');
        return i < 0 ? [l, ''] : [l.slice(0, i).trim(), l.slice(i + 1).trim()];
      })
  );

function ChannelForm({ ch, onChange, onRemove, connection, readOnly }) {
  const set = (patch) => onChange({ ...ch, ...patch });
  const [options, setOptions] = useState(optionsText(ch.options));
  return (
    <div className="panel col gap-8">
      <div className="row gap-8">
        <Icon name="stream" />
        <span className="bold grow">{ch.name || tr('channel')}</span>
        <Switch checked={ch.enabled} disabled={readOnly} onChange={(v) => set({ enabled: v })} label={tr('Enabled')} />
        {!readOnly && (
          <button className="btn ghost sm icon" onClick={onRemove} aria-label={tr('remove channel')}>
            <Icon name="trash" />
          </button>
        )}
      </div>
      <div className="grid-2">
        <Field label={tr('Name')} hint={tr('in its url: …/channels/<name>/events')}>
          <Input value={ch.name} mono disabled={readOnly} onChange={(v) => set({ name: v })} />
        </Field>
        <Field label={tr('Broker connection')}>
          <RefSelect refField={connection} value={ch.connection} disabled={readOnly} onChange={(v) => set({ connection: v || '' })} />
        </Field>
      </div>
      <Field label={tr('Description')}>
        <Input value={ch.description} disabled={readOnly} onChange={(v) => set({ description: v })} />
      </Field>
      <Field label={tr('Operations')}>
        <div className="row gap-16">
          {OPERATIONS.map((o) => (
            <label key={o} className="row gap-6 small">
              <input
                type="checkbox"
                checked={ch.operations.includes(o)}
                disabled={readOnly}
                onChange={(e) => set({ operations: e.target.checked ? OPERATIONS.filter((x) => x === o || ch.operations.includes(x)) : ch.operations.filter((x) => x !== o) })}
              />
              {tr(o)}
            </label>
          ))}
        </div>
      </Field>
      <Field label={tr('Options')} hint={tr('one per line, key=value: the topic, the queue or the stream, the group of the consumers… — an expression of the gateway reads the call (${apikey.clientId})')}>
        <TextArea
          value={options}
          mono
          rows={3}
          disabled={readOnly}
          onChange={(v) => {
            setOptions(v);
            set({ options: optionsOf(v) });
          }}
        />
      </Field>
      <Field label={tr('Topics a caller may name')} hint={tr('glob patterns; none: the options above only')}>
        <TagsInput value={ch.allowedTopics} onChange={(v) => set({ allowedTopics: v })} />
      </Field>
    </div>
  );
}

function EventsForm({ b, set, refs, readOnly }) {
  const channels = b.events.channels;
  const connection = refs.find((r) => r.field === 'connection');
  const setChannel = (i, ch) => set({ channels: channels.map((x, j) => (j === i ? ch : x)) });
  return (
    <>
      <div className="muted small">{tr('Each channel publishes to and consumes from a broker connection, over HTTP, Server-Sent Events and websockets.')}</div>
      {channels.map((ch, i) => (
        <ChannelForm key={i} ch={ch} connection={connection} readOnly={readOnly} onChange={(x) => setChannel(i, x)} onRemove={() => set({ channels: channels.filter((_, j) => j !== i) })} />
      ))}
      {!readOnly && (
        <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => set({ channels: [...channels, { ...newChannel(), name: `channel-${channels.length + 1}` }] })}>
          <Icon name="plus" /> {tr('Add channel')}
        </button>
      )}
    </>
  );
}

const FORMS = { ai: AiForm, mcp: McpForm, events: EventsForm };

function TypedBackendModal({ value, refs, onSave, onClose, readOnly }) {
  const [b, setB] = useState(value);
  const Form = FORMS[b.kind];
  const set = (patch) => setB((x) => ({ ...x, [x.kind]: { ...x[x.kind], ...patch } }));
  return (
    <Modal
      title={tr('Backend — {0}', [tr(API_TYPE_META[b.kind].label)])}
      onClose={onClose}
      size="wide"
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {tr('Cancel')}
          </button>
          {!readOnly && (
            <button className="btn primary" onClick={() => onSave(b)} disabled={!b.name}>
              {tr('Save')}
            </button>
          )}
        </>
      }
    >
      <Field label={tr('Name')}>
        <Input value={b.name} disabled={readOnly} onChange={(v) => setB((x) => ({ ...x, name: v }))} />
      </Field>
      <Form b={b} set={set} refs={refs} readOnly={readOnly} />
    </Modal>
  );
}

// what a backend serves, in a line
function summaryOf(b, refs) {
  const name = (field, id) => refs.find((r) => r.field === field)?.options.find((o) => o.id === id)?.name || id;
  const c = b[b.kind] || {};
  if (b.kind === 'ai')
    return [
      c.providers.map((id) => name('providers', id)).join(', ') || tr('no provider'),
      ...['embeddingModels', 'imageModels', 'audioModels', 'moderationModels', 'ocrModels', 'decisionModels', 'contexts'].filter((f) => (c[f] || []).length).map((f) => `${c[f].length} ${tr(refs.find((r) => r.field === f)?.label || f)}`),
      ...(c.mcpServer ? [`${tr('tools on …/mcp')}: ${name('mcpServer', c.mcpServer)}`] : []),
    ];
  if (b.kind === 'mcp') return [c.server ? name('server', c.server) : tr('no MCP virtual server')];
  return c.channels.map((ch) => `${ch.name} (${ch.operations.map(tr).join(', ')})`);
}

export function TypedBackendsTab({ draft, setDraft, readOnly }) {
  const kind = draft.type;
  const { wapi } = useWs();
  const refs = useLoad(() => wapi.get(`/backend-references/${kind}`), [kind]);
  const [editing, setEditing] = useState(null);
  const page = useLocalPaging(draft.backends, { prefix: 'backends', size: 25, text: (b) => `${b.name} ${b.id} ${JSON.stringify(b[b.kind] || {})}` });
  const save = (b) => {
    setDraft((d) => ({ ...d, backends: d.backends.some((x) => x.id === b.id) ? d.backends.map((x) => (x.id === b.id ? b : x)) : [...d.backends, b] }));
    setEditing(null);
  };
  const used = (b) => draft.resources.filter((r) => r.backendId === b.id);
  return (
    <div className="col gap-16">
      <p className="muted small">
        {kind === 'ai'
          ? tr('The gateway answers the calls itself: an OpenAI-compatible API — chat, completions, responses, models, embeddings… — in front of the providers and the models of each backend.')
          : kind === 'mcp'
            ? tr('The gateway answers the calls itself: each backend is an MCP virtual server of the gateway, exposed over streamable HTTP.')
            : tr('The gateway answers the calls itself: the channels of each backend, published and consumed over HTTP.')}
      </p>
      <Loader state={refs}>
        {(r) => (
          <div>
            <ListToolbar paging={page} placeholder={tr('search backends')} />
            {page.items.length ? (
              <div className="grid-2">
                {page.items.map((b) => (
                  <div key={b.id} className="card">
                    <div className="card-head">
                      <Icon name={API_TYPE_META[kind]?.icon || 'box'} />
                      <h3 className="grow">{b.name}</h3>
                      <button className="btn ghost sm icon" onClick={() => setEditing(b)} aria-label={readOnly ? tr('view') : tr('edit')}>
                        <Icon name={readOnly ? 'eye' : 'edit'} />
                      </button>
                      {!readOnly && (
                        <button
                          className="btn ghost sm icon"
                          disabled={used(b).length > 0}
                          title={used(b).length ? tr('used by a resource') : tr('delete')}
                          aria-label={tr('delete')}
                          onClick={() => setDraft((d) => ({ ...d, backends: d.backends.filter((x) => x.id !== b.id) }))}
                        >
                          <Icon name="trash" />
                        </button>
                      )}
                    </div>
                    <div className="card-body col gap-6">
                      {summaryOf(b, r).map((line, i) => (
                        <div key={i} className="small">
                          {line}
                        </div>
                      ))}
                      <div className="faint tiny">{tr('used by {0} resource(s)', [used(b).length])}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="card">
                <Empty title={page.q ? tr('No backend matches') : tr('No backend')} icon="box" />
              </div>
            )}
            {page.items.length > 0 && (
              <div className="mt-16">
                <Pager paging={page} total={page.total} />
              </div>
            )}
          </div>
        )}
      </Loader>
      {!readOnly && (
        <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setEditing(newTypedBackend(kind))}>
          <Icon name="plus" /> {tr('Add backend')}
        </button>
      )}
      {refs.data && !refs.data.some((x) => x.options.length) && (
        <Callout kind="info">{tr('Nothing of the gateway is usable by these backends in the workspace yet.')}</Callout>
      )}
      {editing && <TypedBackendModal value={editing} refs={refs.data || []} readOnly={readOnly} onSave={save} onClose={() => setEditing(null)} />}
    </div>
  );
}
