// The entities of the gateway a workspace may reference from the plugins of its flows — or, in the global
// settings, that every workspace may (server/otoroshi/usable.js). Kind by kind: the kinds the plugins
// of the gateway reference, the entities of a kind on the gateway — but the product's own —, each made
// usable or not. They stay the gateway's: read, never written.
import React, { useState } from 'react';
import { Badge, Callout, Empty, Loader, Select, Switch, errorMessage, useLoad, useToast } from '../../shared/ui.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../shared/lists.jsx';
import { Link, useQuery } from '../../shared/router.jsx';
import { useWs } from '../context.jsx';
import { tr, Tr } from '../../shared/i18n.jsx';
import { OtoroshiLink } from '../otoroshi.jsx';

// scope: 'workspace' (its api: wapi, the admins of the workspace) or 'installation' (api)
export function GatewayEntities({ client, scope, canEdit }) {
  const base = scope === 'workspace' ? '/gateway-entities' : '/gateway/entities';
  const toast = useToast();
  const [params, setParams] = useQuery();
  const view = useLoad(() => client.get(base), [scope]);
  const type = params.get('type') || '';
  const usablePage = useLocalPaging(view.data?.usable, { prefix: 'usable', size: 10, text: (u) => `${u.name} ${u.id} ${u.type} ${u.scope}` });
  const write = async (items) => {
    try {
      await client.put(base, { items });
      toast(tr('Usable entities saved'));
      view.reload();
      return true;
    } catch (e) {
      toast(errorMessage(e), 'error');
      return false;
    }
  };
  // the selection of this scope: the installation's shows in a workspace, and is not changed there
  const mine = () => (view.data?.usable || []).filter((u) => u.scope === scope).map((u) => ({ type: u.type, id: u.id }));
  const kindOf = (t) => view.data?.types.find((x) => x.type === t)?.kind || t;
  return (
    <div className="col gap-16">
      <p className="muted small" style={{ margin: 0 }}>
        {scope === 'workspace'
          ? tr('Many plugins work with another entity of the gateway — an auth module, a certificate, a workflow, an AI provider… — and so do the plans: a JWT verifier, an auth module, a key pair, a CA. The ones made usable here, and the shared entities of the workspace, are offered by name in the forms of its plugins and its plans; a flow or a plan that references another one is not published. They stay the gateway’s: the product reads them, and never changes them.')
          : tr('The entities of the gateway every workspace may reference from the plugins of its flows and from its plans, beside the ones each workspace makes usable. They stay the gateway’s: the product reads them, and never changes them.')}
      </p>
      <Loader state={view}>
        {(d) => (
          <>
            {!d.gateway && <Callout kind="warning">{tr('The gateway does not answer: its kinds of entities are read from it.')}</Callout>}
            <div className="card">
              <div className="card-head">
                <h3 className="grow">{tr('Usable now')}</h3>
              </div>
              <div className="card-body col gap-8">
                <ListToolbar paging={usablePage} placeholder={tr('search the usable entities')} onReload={view.reload} loading={view.loading} />
                {usablePage.items.length ? (
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>{tr('Entity')}</th>
                          <th>{tr('Kind')}</th>
                          <th>{tr('Usable')}</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {usablePage.items.map((u) => (
                          <tr key={`${u.scope}-${u.type}-${u.id}`}>
                            <td>
                              {u.scope === 'shared' ? (
                                <SharedLink id={u.id} name={u.name} />
                              ) : (
                                <div className="bold">{u.name || u.id}</div>
                              )}
                              <div className="faint tiny mono">{u.id}</div>
                            </td>
                            <td className="small">
                              {kindOf(u.type)} <span className="faint mono tiny">{u.type}</span>
                            </td>
                            <td>
                              {u.scope === 'installation' ? (
                                <Badge kind="info">{tr('in every workspace')}</Badge>
                              ) : u.scope === 'shared' ? (
                                <Badge kind="accent">{tr('shared entity of this workspace')}</Badge>
                              ) : (
                                <Badge>{tr('in this workspace')}</Badge>
                              )}
                            </td>
                            <td className="actions">
                              {canEdit && u.scope === scope && (
                                <button className="btn ghost sm" onClick={() => write(mine().filter((x) => !(x.type === u.type && x.id === u.id)))}>
                                  {tr('Remove')}
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty title={usablePage.q ? tr('No usable entity matches') : tr('No entity of the gateway is usable yet')} icon="box" />
                )}
                <Pager paging={usablePage} total={usablePage.total} />
              </div>
            </div>
            {canEdit && d.gateway && (
              <div className="card">
                <div className="card-head">
                  <h3 className="grow">{tr('Make entities usable')}</h3>
                </div>
                <div className="card-body col gap-12">
                  <Select
                    value={type}
                    onChange={(v) => setParams({ type: v || null, candidates_page: null, candidates_q: null })}
                    options={[{ value: '', label: tr('a kind of entity…') }, ...d.types.map((t) => ({ value: t.type, label: `${t.kind} — ${t.group}` }))]}
                    aria-label={tr('kind of entity')}
                  />
                  {type && <Candidates client={client} base={base} type={type} kind={kindOf(type)} plugins={d.types.find((t) => t.type === type)?.plugins || []} scope={scope} mine={mine} write={write} />}
                  {!type && <p className="faint small" style={{ margin: 0 }}><Tr text={'{0} kinds of entity are referenced by the plugins of the gateway.'} args={[d.types.length]} /></p>}
                </div>
              </div>
            )}
          </>
        )}
      </Loader>
    </div>
  );
}

// the kinds the backoffice of Otoroshi has a page for, by type
// a shared entity of the workspace: made by the product, its page under APIs › Shared resources
function SharedLink({ id, name }) {
  const { slug } = useWs();
  return (
    <Link className="bold" to={`/ws/${slug}/shared-resources/${id}`}>
      {name || id}
    </Link>
  );
}

// the kinds of entity of the gateway a workspace may create as shared entities: those the product
// excludes — it makes them itself, or they administer the gateway —, and those its administrators
// exclude besides
const EXCLUDED_BY = {
  product: () => tr('the product makes these itself'),
  gateway: () => tr('they administer the gateway itself'),
};

export function SharedEntityKinds({ canEdit }) {
  const { wapi, slug } = useWs();
  const toast = useToast();
  const state = useLoad(() => wapi.get('/shared-entity-kinds'), [slug]);
  const page = useLocalPaging(state.data, { prefix: 'kinds', size: 10, text: (k) => `${k.kind} ${k.type} ${k.excluded || 'creatable'}` });
  const [busy, setBusy] = useState(false);
  const toggle = async (k, allowed) => {
    const mine = (state.data || []).filter((x) => x.excluded === 'workspace').map((x) => x.type);
    setBusy(true);
    try {
      await wapi.put('/shared-entity-kinds', { excluded: allowed ? mine.filter((t) => t !== k.type) : [...mine, k.type] });
      state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <div className="card-head">
        <h3>{tr('Kinds of shared entities')}</h3>
      </div>
      <div className="card-body col gap-8">
        <p className="muted small" style={{ margin: 0 }}>
          <Tr
            text={'The kinds of entity of the gateway its producers may create as shared entities ({0}), written to the gateway when published. The product excludes the kinds it makes itself and those that administer the gateway; {1}.'}
            args={[<Link to={`/ws/${slug}/shared-resources`}>{tr('APIs › Shared resources')}</Link>, canEdit ? tr('exclude others here') : tr('the administrators of the workspace exclude others')]}
          />
        </p>
        <ListToolbar paging={page} placeholder={tr('search kinds')} onReload={state.reload} loading={state.loading} />
        <Loader state={state}>
          {() => (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{tr('Kind')}</th>
                    <th>{tr('Created in this workspace')}</th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((k) => (
                    <tr key={k.type}>
                      <td className="small">
                        <span className="bold">{k.kind}</span> <span className="faint mono tiny">{k.type}</span>
                      </td>
                      <td>
                        {EXCLUDED_BY[k.excluded] ? (
                          <span className="faint small">{EXCLUDED_BY[k.excluded]()}</span>
                        ) : canEdit ? (
                          <Switch checked={!k.excluded} disabled={busy} onChange={(on) => toggle(k, on)} label={k.excluded ? tr('excluded') : tr('allowed')} />
                        ) : (
                          <span className="small">{k.excluded ? tr('excluded') : tr('allowed')}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Loader>
        <Pager paging={page} total={page.total} />
      </div>
    </div>
  );
}

const BACKOFFICE = { 'security.otoroshi.io/auth-modules': 'authModule', 'pki.otoroshi.io/certificates': 'certificate', 'security.otoroshi.io/jwt-verifiers': 'jwtVerifier' };

function Candidates({ client, base, type, kind, plugins, scope, mine, write }) {
  const state = useLoad(() => client.get(`${base}/candidates?type=${encodeURIComponent(type)}`), [type]);
  const page = useLocalPaging(state.data, { prefix: 'candidates', size: 10, text: (e) => `${e.name} ${e.id} ${e.description || ''}` });
  const [busy, setBusy] = useState(false);
  const toggle = async (e, on) => {
    setBusy(true);
    const rest = mine().filter((x) => !(x.type === type && x.id === e.id));
    const ok = await write(on ? [...rest, { type, id: e.id }] : rest);
    setBusy(false);
    if (ok) state.reload();
  };
  return (
    <div className="col gap-8">
      <p className="faint small" style={{ margin: 0 }}>
        <Tr text={'Referenced by {0}.'} args={[plugins.slice(0, 6).join(', ') + (plugins.length > 6 ? ` ${tr('and {0} more', [plugins.length - 6])}` : '')]} />
      </p>
      <ListToolbar paging={page} placeholder={tr('search the entities of the gateway')} onReload={state.reload} loading={state.loading} />
      <Loader state={state}>
        {() =>
          page.items.length ? (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{kind}</th>
                    <th>{tr('Usable')}</th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((e) => (
                    <tr key={e.id}>
                      <td>
                        <div className="bold">{e.name}</div>
                        <div className="faint tiny mono">
                          {e.id} {e.attributes?.type && <span className="tag">{e.attributes.type}</span>} {BACKOFFICE[type] && <OtoroshiLink kind={BACKOFFICE[type]} args={[e.id]} />}
                        </div>
                        {e.description && <div className="faint small">{e.description}</div>}
                      </td>
                      <td>
                        {e.usable && e.usable !== scope ? (
                          <Badge kind="info">{tr('in every workspace')}</Badge>
                        ) : (
                          <Switch checked={e.usable === scope} disabled={busy} onChange={(on) => toggle(e, on)} label={e.usable === scope ? tr('usable') : tr('not usable')} />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={page.q ? tr('No entity matches') : tr('The gateway has no {0} the product may reference', [kind])} icon="box" />
          )
        }
      </Loader>
      <Pager paging={page} total={page.total} />
    </div>
  );
}
