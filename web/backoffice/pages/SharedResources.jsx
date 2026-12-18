import React, { useState } from 'react';
import YAML from 'yaml';
import { Link, useRouter } from '../../shared/router.jsx';
import { fmtDate, fmtRelative } from '../../shared/lib.js';
import { Badge, Callout, Empty, Field, Icon, Input, Loader, Modal, Seg, Select, StatusBadge, TextArea, errorMessage, useConfirm, useLoad, useToast } from '../../shared/ui.jsx';
import { CodeEditor } from '../../shared/code-editor.jsx';
import { OtoroshiLink } from '../otoroshi.jsx';
import { api as rootApi, useWs } from '../context.jsx';
import { PageHead } from '../layout.jsx';
import { DocumentModal, ExportButton } from './DocumentExport.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../shared/lists.jsx';
import { ApisTabs, UpgradeModal } from './PolicyGroups.jsx';
import { tr, Tr } from '../../shared/i18n.jsx';

const EMPTY = { issuer: '', jwksUrl: '', discoveryUrl: '', userInfoUrl: '', clientId: '', clientSecret: '', scope: 'openid' };

// the kind of a shared resource, as a list says it
const kindLabel = (r) => (r.kind === 'gateway-entity' ? r.entity_kind || (r.entity_type || '').split('/').pop() : tr('authorization server'));

// shared resources: a dependency a plan consumes — an authorization server — named once, published
// by versions, pinned by the plans that use it; and the shared entities, any kind of entity of the
// gateway, written to it when published
export function SharedResourcesPage() {
  const { wapi, slug, ws } = useWs();
  // the administrators of the workspace decide whether shared resources are created in it
  const allowed = ws?.allow_shared_resources !== false;
  const { navigate } = useRouter();
  const toast = useToast();
  const state = useLoad(() => wapi.get('/shared-resources'), [slug]);
  const page = useLocalPaging(state.data, {
    size: 25,
    text: (r) => `${r.name} ${r.description || ''} ${r.draft?.issuer || ''} ${r.entity_type || ''} ${kindLabel(r)} ${r.id} ${r.last_version ? `v${r.last_version}` : 'draft'} ${r.usage.map((u) => `${u.name} ${u.version || ''}`).join(' ')}`,
  });
  const [creating, setCreating] = useState(null);
  const [entity, setEntity] = useState(null);
  return (
    <div className="page">
      <PageHead
        title={tr('Shared resources')}
        sub={tr(
          'A dependency the plans consume, described once — an authorization server: its issuer, its keys, its endpoints. A plan pins a published version instead of describing it again; publishing a new version changes nothing until each API is upgraded. And the shared entities of the workspace: any kind of entity of the gateway, written to it when published, that its flows and plans reference.'
        )}
        actions={
          <>
            <button className="btn" disabled={!allowed} onClick={() => setEntity({ name: '', description: '', type: '' })}>
              <Icon name="plus" /> {tr('New shared entity')}
            </button>
            <button className="btn primary" disabled={!allowed} onClick={() => setCreating({ name: '', description: '' })}>
              <Icon name="plus" /> {tr('New authorization server')}
            </button>
          </>
        }
      />
      <ApisTabs current="resources" />
      {!allowed && (
        <Callout kind="info">
          <Tr
            text={'This workspace does not create shared resources: the ones it has keep working. Its administrators allow them in {0}.'}
            args={[<Link to={`/ws/${slug}/settings/general`}>{tr('Workspace settings › General')}</Link>]}
          />
        </Callout>
      )}
      <ListToolbar paging={page} placeholder={tr('search resources, issuers, apis')} onReload={state.reload} loading={state.loading} />
      <Loader state={state}>
        {() =>
          page.items.length ? (
            <div className="card">
              <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{tr('Resource')}</th>
                    <th>{tr('Kind')}</th>
                    <th>{tr('Version')}</th>
                    <th>{tr('Used by')}</th>
                    <th>{tr('Updated')}</th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((r) => (
                    <tr key={r.id} className="clickable" onClick={() => navigate(`/ws/${slug}/shared-resources/${r.id}`)}>
                      <td>
                        <div className="bold">{r.name}</div>
                        <div className="faint tiny">{r.draft?.issuer || r.description}</div>
                      </td>
                      <td className="small">
                        {kindLabel(r)}
                        {r.kind === 'gateway-entity' && <div className="faint tiny mono">{r.entity_type?.split('/')[0]}</div>}
                      </td>
                      <td>
                        {r.last_version ? (
                          <Badge kind="accent">
                            <Tr text={'v{0}'} args={[r.last_version]} />
                          </Badge>
                        ) : (
                          <StatusBadge status="created" label={tr('draft only')} />
                        )}
                      </td>
                      <td className="small">
                        <Tr
                          text={r.kind === 'gateway-entity' ? '{0} API(s) or policy group(s){1}' : '{0} API(s){1}'}
                          args={[
                            r.usage.length,
                            r.usage.some((u) => u.behind) && (
                              <span className="badge warning" style={{ marginLeft: 6 }}>
                                <Tr text={'{0} behind'} args={[r.usage.filter((u) => u.behind).length]} />
                              </span>
                            ),
                          ]}
                        />
                      </td>
                      <td className="muted small">{fmtRelative(r.updated_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              <Pager paging={page} total={page.total} />
            </div>
          ) : (
            <div className="card">
              <Empty title={page.q ? tr('No shared resource matches') : tr('No shared resource')} icon="layers">
                {page.q ? null : tr('For example: the identity provider of the company, that every jwt and oauth2 plan validates its tokens with.')}
              </Empty>
            </div>
          )
        }
      </Loader>
      {entity && <NewEntityModal value={entity} onChange={setEntity} onClose={() => setEntity(null)} />}
      {creating && (
        <Modal
          title={tr('New authorization server')}
          onClose={() => setCreating(null)}
          footer={
            <button
              className="btn primary"
              disabled={!creating.name}
              onClick={async () => {
                try {
                  const r = await wapi.post('/shared-resources', { ...creating, kind: 'authorization-server' });
                  navigate(`/ws/${slug}/shared-resources/${r.id}`);
                } catch (e) {
                  toast(errorMessage(e), 'error');
                }
              }}
            >
              {tr('Create')}
            </button>
          }
        >
          <Field label={tr('Name')}>
            <Input value={creating.name} onChange={(v) => setCreating({ ...creating, name: v })} autoFocus />
          </Field>
          <Field label={tr('Description')}>
            <TextArea value={creating.description} onChange={(v) => setCreating({ ...creating, description: v })} rows={2} />
          </Field>
        </Modal>
      )}
    </div>
  );
}

// a new shared entity: its name, and a kind the workspace may create — the template of the gateway
function NewEntityModal({ value, onChange, onClose }) {
  const { wapi, slug } = useWs();
  const { navigate } = useRouter();
  const toast = useToast();
  const kinds = useLoad(() => wapi.get('/shared-entity-kinds'), [slug]);
  const creatable = (kinds.data || []).filter((k) => !k.excluded);
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={tr('New shared entity')}
      onClose={onClose}
      footer={
        <button
          className="btn primary"
          disabled={!value.name || !value.type || busy}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await wapi.post('/shared-resources', { name: value.name, description: value.description, kind: 'gateway-entity', type: value.type });
              navigate(`/ws/${slug}/shared-resources/${r.id}`);
            } catch (e) {
              toast(errorMessage(e), 'error');
              setBusy(false);
            }
          }}
        >
          {tr('Create')}
        </button>
      }
    >
      <p className="muted small" style={{ marginTop: 0 }}>
        {tr('An entity of the gateway the workspace owns: written as the gateway reads it, from its template, then published — a published version is written to the gateway at once, and the flows and plans of the workspace reference it.')}
      </p>
      <Field label={tr('Kind')} hint={tr('the kinds of entity the gateway declares, its extensions included, but those the product or the administrators of the workspace exclude (Workspace settings › Gateway entities)')}>
        <Loader state={kinds}>
          {() => (
            <Select
              value={value.type}
              onChange={(v) => onChange({ ...value, type: v })}
              aria-label={tr('kind')}
              options={[{ value: '', label: tr('choose…') }, ...creatable.map((k) => ({ value: k.type, label: `${k.kind} — ${k.group}` }))]}
            />
          )}
        </Loader>
      </Field>
      <Field label={tr('Name')}>
        <Input value={value.name} onChange={(v) => onChange({ ...value, name: v })} autoFocus />
      </Field>
      <Field label={tr('Description')}>
        <TextArea value={value.description} onChange={(v) => onChange({ ...value, description: v })} rows={2} />
      </Field>
    </Modal>
  );
}

export function SharedResourcePage({ id }) {
  const { wapi } = useWs();
  const state = useLoad(() => wapi.get(`/shared-resources/${id}`), [id]);
  return (
    <Loader state={state}>
      {(r) =>
        r.kind === 'gateway-entity' ? (
          <EntityEditor key={r.updated_at + (r.versions[0]?.number || 0)} r={r} reload={state.reload} />
        ) : (
          <ResourceEditor key={r.updated_at + (r.versions[0]?.number || 0)} r={r} reload={state.reload} />
        )
      }
    </Loader>
  );
}

// the text of an entity in the editor, and back
const textOf = (value, format) => (format === 'yaml' ? YAML.stringify(value) : JSON.stringify(value, null, 2));
export function parse(text, format) {
  try {
    const v = format === 'yaml' ? YAML.parse(text) : JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: tr('the entity is an object') };
    return { value: v };
  } catch (e) {
    return { error: e.message };
  }
}
// fields that look like a secret, written in clear
const SECRET = /secret|password|private_?key|token|apikey/i;
export function clearSecrets(value, path = '') {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const at = path ? `${path}.${k}` : k;
    if (typeof v === 'string' && v && SECRET.test(k) && !v.startsWith('${vault://')) return [at];
    return typeof v === 'object' ? clearSecrets(v, at) : [];
  });
}
// where the backoffice of Otoroshi edits a kind, when it is known
const BACKOFFICE = { 'security.otoroshi.io/auth-modules': 'authModule', 'pki.otoroshi.io/certificates': 'certificate', 'security.otoroshi.io/jwt-verifiers': 'jwtVerifier' };

function EntityEditor({ r, reload }) {
  const [exporting, setExporting] = useState(false);
  const { wapi, slug } = useWs();
  const { navigate } = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [format, setFormat] = useState('yaml');
  const [text, setText] = useState(() => textOf(r.draft || {}, 'yaml'));
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const parsed = parse(text, format);
  const last = r.versions[0];
  const dirty = !parsed.error && JSON.stringify(parsed.value) !== JSON.stringify(r.draft || {});
  const changed = !last || JSON.stringify(last.content) !== JSON.stringify(r.draft);
  const secrets = parsed.value ? clearSecrets(parsed.value) : [];
  const kind = kindLabel(r);
  const usedPage = useLocalPaging(r.usage, { prefix: 'used', size: 10, text: (u) => `${u.name} ${u.version || ''} ${u.kind}` });
  const versionsPage = useLocalPaging(r.versions, { prefix: 'versions', size: 10, text: (v) => `v${v.number} ${v.comment || ''} ${v.published_by_email || ''}` });
  const switchFormat = (f) => {
    if (f === format) return;
    if (parsed.error) return toast(tr('fix the {0} first: {1}', [format.toUpperCase(), parsed.error]), 'error');
    setText(textOf(parsed.value, f));
    setFormat(f);
  };
  const save = async () => {
    try {
      await wapi.put(`/shared-resources/${r.id}`, { content: parsed.value });
      toast(tr('Draft saved'));
      reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const projection = r.projection || {};
  const gateway = r.gateway;
  return (
    <div className="page">
      <PageHead
        crumbs={[{ label: tr('Shared resources'), to: `/ws/${slug}/shared-resources` }, { label: r.name }]}
        title={r.name}
        sub={
          <>
            <Badge kind="accent">{kind}</Badge> <span className="faint mono small">{r.entity_type}</span> <span className="faint mono small">· {r.id}</span>
            {r.description ? <div>{r.description}</div> : null}
          </>
        }
        actions={
          <>
            <ExportButton onClick={() => setExporting(true)} />
            <button
              className="btn danger"
              onClick={async () => {
                if (!(await confirm({ title: tr('Delete {0}?', [r.name]), danger: true, confirmLabel: tr('Delete'), message: tr('Only possible once nothing references it: it is deleted from the gateway too.') }))) return;
                try {
                  await wapi.del(`/shared-resources/${r.id}`);
                  navigate(`/ws/${slug}/shared-resources`);
                } catch (e) {
                  toast(errorMessage(e), 'error');
                }
              }}
            >
              <Icon name="trash" /> {tr('Delete')}
            </button>
            <button className="btn primary" disabled={!dirty} onClick={save}>
              {tr('Save draft')}
            </button>
          </>
        }
      />
      {exporting && <DocumentModal path={`/shared-resources/${r.id}/document`} name={r.name} onClose={() => setExporting(false)} />}
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <div className="col gap-16">
          <div className="card">
            <div className="card-head">
              <h3 className="grow">{tr('Draft')}</h3>
              <Seg
                value={format}
                onChange={switchFormat}
                options={[
                  { value: 'yaml', label: tr('YAML') },
                  { value: 'json', label: tr('JSON') },
                ]}
              />
            </div>
            <div className="card-body col gap-8">
              <CodeEditor value={text} onChange={setText} language={format} minHeight={320} maxHeight={640} ariaLabel={tr('the entity')} />
              {parsed.error ? (
                <Callout kind="negative">{parsed.error}</Callout>
              ) : (
                <div className="hint">{tr('The entity as the gateway reads it. Its id is the id of this resource, and the product adds its marks to its metadata.')}</div>
              )}
              {secrets.length > 0 && (
                <Callout kind="warning">{tr('{0}: kept in clear in the versions — prefer a vault reference (${vault://…}).', [secrets.slice(0, 4).join(', ')])}</Callout>
              )}
            </div>
          </div>
          <div className="card">
            <div className="card-head">
              <h3>{tr('Publish a version')}</h3>
            </div>
            <div className="card-body col">
              {!changed ? (
                <p className="muted small">
                  <Tr text={'The draft is identical to v{0}.'} args={[last?.number]} />
                </p>
              ) : (
                <>
                  <Input value={comment} onChange={setComment} placeholder={tr('what changes')} />
                  <div className="hint">{tr('Written to the gateway at once: the flows and the plans that reference it see the change.')}</div>
                  <button
                    className="btn primary"
                    style={{ alignSelf: 'flex-start' }}
                    disabled={dirty}
                    title={dirty ? tr('save the draft first') : ''}
                    onClick={async () => {
                      try {
                        const v = await wapi.post(`/shared-resources/${r.id}/publish`, { comment });
                        toast(tr('v{0} published — written to the gateway', [v.number]));
                        setComment('');
                        reload();
                      } catch (e) {
                        toast(errorMessage(e), 'error');
                      }
                    }}
                  >
                    <Tr text={'Publish v{0}'} args={[(last?.number || 0) + 1]} />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="col gap-16">
          <div className="card">
            <div className="card-head">
              <h3 className="grow">{tr('On the gateway')}</h3>
              {BACKOFFICE[r.entity_type] && <OtoroshiLink kind={BACKOFFICE[r.entity_type]} args={[r.id]} />}
            </div>
            <div className="card-body col gap-8">
              {!last ? (
                <p className="muted small" style={{ margin: 0 }}>
                  {tr('Not yet: publish a version, and it is written to the gateway.')}
                </p>
              ) : (
                <>
                  <div className="row">
                    {projection.status === 'synced' ? (
                      <StatusBadge status="synced" label={tr('written')} />
                    ) : projection.status === 'imported' ? (
                      <StatusBadge status="created" label={tr('imported, not written yet')} />
                    ) : projection.status === 'error' ? (
                      <StatusBadge status="error" label={tr('refused')} />
                    ) : (
                      <StatusBadge status="pending" label={tr('waiting for the gateway')} />
                    )}
                    {projection.version && (
                      <span className="small muted">
                        <Tr text={'v{0}, {1}'} args={[projection.version, fmtRelative(projection.at)]} />
                      </span>
                    )}
                  </div>
                  {projection.status === 'error' && projection.error && <Callout kind="negative">{projection.error}</Callout>}
                  {gateway?.reachable && !gateway.present && <Callout kind="warning">{tr('The gateway no longer has it: write it again.')}</Callout>}
                  {gateway?.reachable && gateway.present && gateway.version && gateway.version !== last.number && (
                    <Callout kind="warning">{tr('The gateway holds v{0}, not v{1}: write it again.', [gateway.version, last.number])}</Callout>
                  )}
                  {gateway && !gateway.reachable && <div className="hint">{tr('The gateway does not answer: what it holds is not known.')}</div>}
                  <button
                    className="btn sm"
                    style={{ alignSelf: 'flex-start' }}
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await wapi.post(`/shared-resources/${r.id}/project`);
                        reload();
                      } catch (e) {
                        toast(errorMessage(e), 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Icon name="refresh" /> <Tr text={'Write v{0} again'} args={[last.number]} />
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="card">
            <div className="card-head">
              <h3>{tr('Used by')}</h3>
            </div>
            {r.usage.length ? (
              <>
                <div className="card-body" style={{ paddingBottom: 0 }}>
                  <ListToolbar paging={usedPage} placeholder={tr('search apis, policy groups')} />
                </div>
                <div>
                  {usedPage.items.map((u) => (
                    <Link key={`${u.kind}-${u.id}`} to={u.kind === 'policy-group' ? `/ws/${slug}/policy-groups/${u.id}` : `/ws/${slug}/apis/${u.id}`} className="list-item" style={{ display: 'flex' }}>
                      <span className="grow">{u.kind === 'policy-group' ? tr('policy group {0}', [u.name]) : `${u.name} ${u.version}`}</span>
                      <span className="small muted">{u.draft && u.deployed ? tr('draft and deployed') : u.deployed ? tr('deployed') : tr('draft')}</span>
                    </Link>
                  ))}
                </div>
                {!usedPage.items.length && <div className="card-body muted small">{tr('Nothing matches')}</div>}
                <Pager paging={usedPage} total={usedPage.total} />
              </>
            ) : (
              <div className="card-body muted small">{tr('Nothing references it yet: the forms of the plugins and the plans of the workspace offer it.')}</div>
            )}
          </div>
          <div className="card">
            <div className="card-head">
              <h3>{tr('Versions')}</h3>
            </div>
            {r.versions.length ? (
              <>
                <div className="card-body" style={{ paddingBottom: 0 }}>
                  <ListToolbar paging={versionsPage} placeholder={tr('search numbers, comments, people')} />
                </div>
                <div>
                  {versionsPage.items.map((v) => (
                    <div key={v.id} className="list-item" style={{ display: 'flex', alignItems: 'center' }}>
                      <Badge kind="accent">
                        <Tr text={'v{0}'} args={[v.number]} />
                      </Badge>
                      <span className="grow small" style={{ marginLeft: 8 }}>
                        {v.comment || '—'}
                        <div className="faint tiny">
                          {fmtDate(v.published_at)}
                          {v.published_by_email ? ` · ${v.published_by_email}` : ''}
                        </div>
                      </span>
                      <button className="btn xs ghost" title={tr('its content in the editor: save, then publish it to go back to it')} onClick={() => setText(textOf(v.content, format))}>
                        {tr('Load')}
                      </button>
                    </div>
                  ))}
                </div>
                {!versionsPage.items.length && <div className="card-body muted small">{tr('No version matches.')}</div>}
                <Pager paging={versionsPage} total={versionsPage.total} />
              </>
            ) : (
              <div className="card-body muted small">{tr('No version yet: publish one, and it is written to the gateway.')}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ResourceEditor({ r, reload }) {
  const [exporting, setExporting] = useState(false);
  const { wapi, slug } = useWs();
  const { navigate } = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [c, setC] = useState({ ...EMPTY, ...(r.draft || {}) });
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const set = (patch) => setC((x) => ({ ...x, ...patch }));
  const usedPage = useLocalPaging(r.usage, { prefix: 'used', size: 10, text: (u) => `${u.name} ${u.version} ${u.id} v${u.pinned.join(' v')} ${u.behind ? 'behind' : ''}` });
  const versionsPage = useLocalPaging(r.versions, { prefix: 'versions', size: 10, text: (v) => `v${v.number} ${v.comment || ''} ${v.published_by_email || ''}` });
  const last = r.versions[0];
  const dirty = JSON.stringify({ ...EMPTY, ...(r.draft || {}) }) !== JSON.stringify(c);
  const changed = !last || JSON.stringify(last.content) !== JSON.stringify(r.draft);
  const save = async () => {
    try {
      await wapi.put(`/shared-resources/${r.id}`, { content: c });
      toast(tr('Draft saved'));
      reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const discover = async () => {
    setBusy(true);
    try {
      const d = await rootApi.post('/oidc/discovery', { url: c.discoveryUrl });
      set({ discoveryUrl: d.discoveryUrl, jwksUrl: d.jwksUrl || c.jwksUrl, userInfoUrl: d.userInfoUrl || c.userInfoUrl, issuer: d.issuer || c.issuer });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="page">
      <PageHead
        crumbs={[{ label: tr('Shared resources'), to: `/ws/${slug}/shared-resources` }, { label: r.name }]}
        title={r.name}
        sub={r.description}
        actions={
          <>
            <ExportButton onClick={() => setExporting(true)} />
            <button
              className="btn danger"
              onClick={async () => {
                if (!(await confirm({ title: tr('Delete {0}?', [r.name]), danger: true, confirmLabel: tr('Delete'), message: tr('Only possible once no plan pins it.') }))) return;
                try {
                  await wapi.del(`/shared-resources/${r.id}`);
                  navigate(`/ws/${slug}/shared-resources`);
                } catch (e) {
                  toast(errorMessage(e), 'error');
                }
              }}
            >
              <Icon name="trash" /> {tr('Delete')}
            </button>
            <button className="btn primary" disabled={!dirty} onClick={save}>
              {tr('Save draft')}
            </button>
          </>
        }
      />
      {exporting && <DocumentModal path={`/shared-resources/${r.id}/document`} name={r.name} onClose={() => setExporting(false)} />}
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <div className="col gap-16">
          <div className="card">
            <div className="card-head">
              <h3>{tr('Draft')}</h3>
            </div>
            <div className="card-body col gap-12">
              <Field label={tr('Discovery')} hint={tr('the server, or its .well-known/openid-configuration: fills the fields below')}>
                <div className="row" style={{ width: '100%' }}>
                  <div className="grow">
                    <Input value={c.discoveryUrl} onChange={(v) => set({ discoveryUrl: v })} mono placeholder={tr('https://idp.example/realms/partners')} />
                  </div>
                  <button className="btn" disabled={!c.discoveryUrl || busy} onClick={discover}>
                    <Icon name="search" /> {tr('Discover')}
                  </button>
                </div>
              </Field>
              <Field label={tr('Issuer')} hint={tr('the iss its tokens carry: the plans check it')}>
                <Input value={c.issuer} onChange={(v) => set({ issuer: v })} mono />
              </Field>
              <Field label={tr('JWKS url')} hint={tr('the keys the tokens are signed with')}>
                <Input value={c.jwksUrl} onChange={(v) => set({ jwksUrl: v })} mono />
              </Field>
              <Field label={tr('Userinfo url')} hint={tr('where an oauth2-remote plan fetches the user profile, when it asks for it')}>
                <Input value={c.userInfoUrl} onChange={(v) => set({ userInfoUrl: v })} mono />
              </Field>
              <div className="grid-2">
                <Field label={tr('Client id')} hint={tr('of the gateway at the server, if it needs one')}>
                  <Input value={c.clientId} onChange={(v) => set({ clientId: v })} mono />
                </Field>
                <Field label={tr('Client secret')}>
                  <Input value={c.clientSecret} onChange={(v) => set({ clientSecret: v })} mono type="password" placeholder={tr('secret, or a vault reference ${vault://…}')} />
                </Field>
              </div>
              <Field label={tr('Scope')}>
                <Input value={c.scope} onChange={(v) => set({ scope: v })} mono />
              </Field>
              {c.clientSecret && !c.clientSecret.startsWith('${vault://') && (
                <Callout kind="warning">{tr('The client secret is kept in clear in the versions and the snapshots: prefer a vault reference.')}</Callout>
              )}
            </div>
          </div>
          <div className="card">
            <div className="card-head">
              <h3>{tr('Publish a version')}</h3>
            </div>
            <div className="card-body col">
              {!changed ? (
                <p className="muted small">
                  <Tr text={'The draft is identical to v{0}.'} args={[last?.number]} />
                </p>
              ) : (
                <>
                  <Input value={comment} onChange={setComment} placeholder={tr('what changes')} />
                  <button
                    className="btn primary"
                    style={{ alignSelf: 'flex-start' }}
                    disabled={dirty}
                    title={dirty ? tr('save the draft first') : ''}
                    onClick={async () => {
                      try {
                        const v = await wapi.post(`/shared-resources/${r.id}/publish`, { comment });
                        toast(tr('v{0} published — the plans using it stay on their pinned version', [v.number]));
                        setComment('');
                        reload();
                      } catch (e) {
                        toast(errorMessage(e), 'error');
                      }
                    }}
                  >
                    <Tr text={'Publish v{0}'} args={[(last?.number || 0) + 1]} />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="col gap-16">
          <div className="card">
            <div className="card-head">
              <h3 className="grow">{tr('Used by')}</h3>
              {r.usage.some((u) => u.behind) && (
                <button className="btn sm" onClick={() => setUpgrading(true)}>
                  <Icon name="refresh" /> <Tr text={'Upgrade the {0} behind'} args={[r.usage.filter((u) => u.behind).length]} />
                </button>
              )}
            </div>
            {r.usage.length ? (
              <>
                <div className="card-body" style={{ paddingBottom: 0 }}>
                  <ListToolbar paging={usedPage} placeholder={tr('search apis, versions')} />
                </div>
                <div>
                  {usedPage.items.map((u) => (
                    <Link key={u.id} to={`/ws/${slug}/apis/${u.id}/plans`} className="list-item" style={{ display: 'flex' }}>
                      <span className="grow">
                        {u.name} {u.version}
                      </span>
                      <span className="small muted">
                        <Tr text={'pins v{0}'} args={[u.pinned.join(', v')]} />
                      </span>
                      {u.behind && (
                        <span className="badge warning" style={{ marginLeft: 6 }}>
                          {tr('behind')}
                        </span>
                      )}
                    </Link>
                  ))}
                </div>
                {!usedPage.items.length && <div className="card-body muted small">{tr('No matching API')}</div>}
                <Pager paging={usedPage} total={usedPage.total} />
              </>
            ) : (
              <div className="card-body muted small">{tr('No plan pins it yet: a jwt or oauth2-remote plan chooses it in its Access tab.')}</div>
            )}
          </div>
          <div className="card">
            <div className="card-head">
              <h3>{tr('Versions')}</h3>
            </div>
            {r.versions.length ? (
              <>
                <div className="card-body" style={{ paddingBottom: 0 }}>
                  <ListToolbar paging={versionsPage} placeholder={tr('search numbers, comments, people')} />
                </div>
                <div>
                  {versionsPage.items.map((v) => (
                    <div key={v.id} className="list-item" style={{ display: 'flex' }}>
                      <Badge kind="accent">
                        <Tr text={'v{0}'} args={[v.number]} />
                      </Badge>
                      <span className="grow small" style={{ marginLeft: 8 }}>
                        {v.comment || '—'}
                      </span>
                      <span className="faint tiny">
                        {fmtDate(v.published_at)}
                        {v.published_by_email ? ` · ${v.published_by_email}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
                {!versionsPage.items.length && <div className="card-body muted small">{tr('No version matches.')}</div>}
                <Pager paging={versionsPage} total={versionsPage.total} />
              </>
            ) : (
              <div className="card-body muted small">{tr('No version yet: publish one, and the plans can pin it.')}</div>
            )}
          </div>
        </div>
      </div>
      {upgrading && (
        <UpgradeModal
          path={`/shared-resources/${r.id}`}
          name={r.name}
          latest={r.versions[0]?.number}
          behind={r.usage.filter((u) => u.behind)}
          onClose={() => setUpgrading(false)}
          onDone={reload}
        />
      )}
    </div>
  );
}
