// The routes of the gateway an api adopts: written by another team, a gitops source or a studio for the
// apis only, they keep their frontend, their backend and their plugins, and the api serves them with its
// plans. The workspace adopts the ones its administrators made usable (Workspace settings › Gateway
// entities); the gateway says how each one is now.
import React, { useMemo } from 'react';
import { Link } from '../../../shared/router.jsx';
import { Badge, Callout, Empty, Icon, Loader, Setting, Switch, useLoad } from '../../../shared/ui.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../../shared/lists.jsx';
import { tr } from '../../../shared/i18n.jsx';
import { useWs } from '../../context.jsx';
import { OtoroshiLink } from '../../otoroshi.jsx';

const pathOf = (domain) => String(domain).replace(/^[^/]*/, '') || '/';

// where a route answers: its own domains and paths, or under the base url of the api
export function answersOn(route, draft) {
  if (draft.adoptedRoutes?.mount === false) return route.domains || [];
  const cp = draft.entrypoint.contextPath === '/' ? '' : draft.entrypoint.contextPath.replace(/\/$/, '');
  return [...new Set((route.domains || []).map(pathOf).map((p) => `${draft.entrypoint.domain}${cp}${p === '/' && cp ? '' : p}`))];
}

function StateOf({ route, adopted }) {
  if (route.present === false) return <Badge kind="negative">{tr('not on the gateway')}</Badge>;
  if (route.present == null) return <Badge>{tr('unknown')}</Badge>;
  if (route.adopted_by) return <Badge kind="warning" title={route.adopted_by.id}>{tr('adopted by {0}', [route.adopted_by.name])}</Badge>;
  if (!route.api_only) return <Badge kind="warning">{tr('not for the APIs only')}</Badge>;
  if (!route.usable) return <Badge kind="negative">{tr('not usable in the workspace')}</Badge>;
  if (!route.enabled) return <Badge>{tr('disabled')}</Badge>;
  return adopted ? <Badge kind="positive">{tr('adopted')}</Badge> : <Badge>{tr('available')}</Badge>;
}

export function AdoptedRoutesTab({ api, draft, setDraft, readOnly }) {
  const { wapi, slug, isAdmin } = useWs();
  const state = useLoad(() => wapi.get(`/apis/${api.id}/adoptable-routes`), [api.id]);
  const ids = draft.adoptedRoutes?.ids || [];
  const mount = draft.adoptedRoutes?.mount !== false;
  const set = (patch) => setDraft((d) => ({ ...d, adoptedRoutes: { ids: d.adoptedRoutes?.ids || [], mount: d.adoptedRoutes?.mount !== false, ...patch } }));
  const toggle = (id, on) => set({ ids: on ? [...new Set([...ids, id])] : ids.filter((x) => x !== id) });
  // the adopted ones first, then the others by name
  const routes = useMemo(() => {
    const list = state.data?.routes || [];
    return [...list].sort((a, b) => Number(ids.includes(b.id)) - Number(ids.includes(a.id)) || String(a.name).localeCompare(String(b.name)));
  }, [state.data, ids.join(',')]);
  const page = useLocalPaging(routes, {
    prefix: 'adopted',
    size: 25,
    text: (r) => `${r.name} ${r.id} ${r.description || ''} ${(r.domains || []).join(' ')} ${(r.targets || []).join(' ')} ${(r.tags || []).join(' ')}`,
  });
  const cp = draft.entrypoint.contextPath === '/' ? '' : draft.entrypoint.contextPath.replace(/\/$/, '');
  return (
    <div className="col gap-16">
      <div className="card">
        <div className="card-head">
          <h3 className="grow">{tr('Adopted routes')}</h3>
        </div>
        <div className="card-body col gap-12">
          <div className="muted small">
            {tr(
              'Routes of the gateway that another team, a gitops source or a studio wrote for the APIs only: they keep their frontend, their backend and their plugins, and this API serves them with its plans — its consumers, its subscriptions and its quotas. A route written for the APIs only is not served until an API adopts it, and one API adopts it.'
            )}
          </div>
          {state.data?.supported === false && (
            <Callout kind="warning" title={tr('The gateway does not adopt routes')}>
              {tr('Adopting routes needs Otoroshi 18.3: the gateway ignores what this draft adopts until it is upgraded.')}
            </Callout>
          )}
          <Setting
            label={tr('Under the base URL of the API')}
            help={
              mount
                ? tr('they answer on {0}, followed by their own paths; their own domains are left out', [`${draft.entrypoint.domain}${cp}`])
                : tr('they answer on their own domains and paths, the ones their clients already call: the portal and the tests of the console give the base URL of the API only')
            }
          >
            <Switch checked={mount} disabled={readOnly} onChange={(v) => set({ mount: v })} />
          </Setting>
        </div>
      </div>
      <div className="card">
        <div className="card-head">
          <h3 className="grow">
            {tr('Routes')} {ids.length ? <Badge>{tr('{0} adopted', [ids.length])}</Badge> : null}
          </h3>
          <button className="btn ghost sm" onClick={state.reload}>
            <Icon name="refresh" /> {tr('Refresh')}
          </button>
        </div>
        <Loader state={state}>
          {() =>
            routes.length ? (
              <>
                <div className="card-body" style={{ paddingBottom: 0 }}>
                  <ListToolbar paging={page} placeholder={tr('search names, ids, domains, targets, tags')} />
                </div>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th style={{ width: 40 }} />
                        <th>{tr('Route')}</th>
                        <th>{tr('Answers on')}</th>
                        <th>{tr('Backend')}</th>
                        <th>{tr('State')}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {page.items.map((r) => {
                        const adopted = ids.includes(r.id);
                        // a route another api names cannot be taken; one already named can be let go
                        const blocked = !adopted && (!!r.adopted_by || r.present === false || !r.usable);
                        return (
                          <tr key={r.id}>
                            <td>
                              <input
                                type="checkbox"
                                aria-label={tr('adopt {0}', [r.name])}
                                checked={adopted}
                                disabled={readOnly || blocked}
                                onChange={(e) => toggle(r.id, e.target.checked)}
                              />
                            </td>
                            <td>
                              <div className="bold">{r.name}</div>
                              <div className="faint tiny mono">{r.id}</div>
                              {r.description && <div className="faint tiny">{r.description}</div>}
                            </td>
                            <td className="mono small">
                              {answersOn(r, draft).map((d) => (
                                <div key={d}>
                                  {r.methods?.length ? `${r.methods.join(' ')} ` : ''}
                                  {d}
                                  {r.exact ? '' : '*'}
                                </div>
                              ))}
                            </td>
                            <td className="mono small">
                              {(r.targets || []).map((t) => (
                                <div key={t}>{t}</div>
                              ))}
                              {r.root && r.root !== '/' && <div className="faint">{r.root}</div>}
                            </td>
                            <td>
                              <StateOf route={r} adopted={adopted} />
                            </td>
                            <td className="actions">
                              <OtoroshiLink kind="route" args={[r.id]} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <Pager paging={page} total={page.total} />
              </>
            ) : (
              <Empty title={tr('No route to adopt')} icon="api">
                {tr('A workspace adopts the routes its administrators make usable — the ones their team wrote for the APIs only (api_only):')}{' '}
                {isAdmin ? (
                  <Link className="link" to={`/ws/${slug}/settings/entities`}>
                    {tr('Workspace settings › Gateway entities')}
                  </Link>
                ) : (
                  tr('Workspace settings › Gateway entities')
                )}
              </Empty>
            )
          }
        </Loader>
      </div>
    </div>
  );
}
