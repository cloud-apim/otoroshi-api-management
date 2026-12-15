// The routes of the gateway an api adopts (`adoptedRoutes` of its draft, `external_routes` of its Api).
// Another team, a gitops source or a studio writes them for the apis only (`api_only`): they keep their
// frontend, their backend and their plugins, the api serves them with its plans — a route written for
// the apis only is never served on its own. The product never writes them: it names them, a workspace
// adopts the ones made usable in it (usable.js), and says what the gateway would make of them.
//
// Adopting routes and stripping the context path came with Otoroshi 18.3: an older gateway ignores
// them, and a draft that uses them there is warned.

import { oto, OWNER_MARKER, META } from './client.js';
import { normalizeDraft } from '../domain/model.js';
import { ROUTES, selection } from './usable.js';
import { workspaceLocation } from '../domain/gateway-location.js';

export const ADOPTION_SINCE = { major: 18, minor: 3 };

let infos = { at: 0, value: null };
// the version of the gateway, read once a minute; null when it does not answer
export async function gatewayVersion() {
  if (infos.value && Date.now() - infos.at < 60000) return infos.value;
  const r = await oto.infos().catch(() => null);
  if (!r?.otoroshi_version) return null;
  const sem = r.otoroshi_version_sem || {};
  infos = { at: Date.now(), value: { version: r.otoroshi_version, major: Number(sem.major) || 0, minor: Number(sem.minor) || 0 } };
  return infos.value;
}

const atLeast = (v, min) => v.major > min.major || (v.major === min.major && v.minor >= min.minor);

// whether the gateway adopts routes and strips a context path: null when it does not answer
export async function adoptionSupported() {
  const v = await gatewayVersion();
  return v ? atLeast(v, ADOPTION_SINCE) : null;
}

// the routes of the gateway and the Apis that adopt them, read once every ten seconds
let read = { at: 0, value: null };
async function gatewayState({ fresh = false } = {}) {
  if (!fresh && read.value && Date.now() - read.at < 10000) return read.value;
  const [routes, apis] = await Promise.all([oto.listEntities('/apis/proxy.otoroshi.io/v1/routes').catch(() => null), oto.listApis().catch(() => null)]);
  if (!Array.isArray(routes) || !Array.isArray(apis)) return null;
  read = { at: Date.now(), value: { routes, apis } };
  return read.value;
}

const pathsOf = (route) => (route.frontend?.domains || []).map((d) => String(d));

// what a route says of itself, for the console
function summaryOf(route, adopter) {
  return {
    id: route.id,
    name: route.name || route.id,
    description: route.description || '',
    enabled: route.enabled !== false,
    api_only: route.api_only === true,
    tenant: route._loc?.tenant || 'default',
    domains: pathsOf(route),
    methods: route.frontend?.methods || [],
    exact: !!route.frontend?.exact,
    targets: (route.backend?.targets || []).map((t) => `${t.tls ? 'https' : 'http'}://${t.hostname}${t.port ? `:${t.port}` : ''}`),
    root: route.backend?.root || '/',
    tags: route.tags || [],
    adopted_by: adopter ? { id: adopter.id, name: adopter.name, product: adopter.metadata?.[META.createdBy] === OWNER_MARKER } : null,
  };
}

// the Api that names a route by its id, but `apiId`'s own
function adopterOf(state, routeId, apiId) {
  return state.apis.find((a) => a.id !== apiId && (a.external_routes?.ids || []).includes(routeId)) || null;
}

// The routes an api may adopt: the ones made usable in its workspace, as the gateway has them now, and
// the ones it already names. { supported, gateway, routes: [...] }
export async function adoptableRoutes(workspaceId, apiId, draft = null) {
  const supported = await adoptionSupported();
  const state = await gatewayState({ fresh: true });
  const usable = (await selection(workspaceId)).filter((s) => s.type === ROUTES);
  const named = draft ? normalizeDraft(draft).adoptedRoutes.ids : [];
  const ids = [...new Set([...usable.map((u) => u.id), ...named])];
  const routes = ids.map((id) => {
    const u = usable.find((x) => x.id === id);
    const route = state?.routes.find((r) => r.id === id);
    if (!route) return { id, name: u?.name || id, present: state ? false : null, usable: !!u };
    return { ...summaryOf(route, adopterOf(state, id, apiId)), present: true, usable: !!u };
  });
  return { supported, gateway: !!state, routes };
}

// What the gateway would make of the routes a draft adopts. Errors block a publication: a route the
// workspace may not adopt, a route another api already names (the gateway refuses the write). Warnings
// say what it would not serve.
export async function adoptionProblems(workspaceId, draft, { apiId = null } = {}) {
  const d = normalizeDraft(draft);
  const { ids, mount } = d.adoptedRoutes;
  const errors = [];
  const warnings = [];
  if (!ids.length) return { errors, warnings };
  const usable = (await selection(workspaceId)).filter((s) => s.type === ROUTES);
  ids.forEach((id) => {
    if (!usable.some((u) => u.id === id))
      errors.push({ path: 'adoptedRoutes.ids', message: `route ${id} may not be adopted in this workspace — make it usable in Workspace settings › Gateway entities` });
  });
  const state = await gatewayState();
  if (!state) return { errors, warnings };
  // an api adopts the routes of its own tenant: the one its workspace projects to
  const tenant = (await workspaceLocation(workspaceId)).tenant;
  const adopted = [];
  for (const id of ids) {
    const route = state.routes.find((r) => r.id === id);
    if (!route) {
      warnings.push({ path: 'adoptedRoutes.ids', code: 'adopted_route_missing', message: `the gateway has no route ${id}: nothing is served for it` });
      continue;
    }
    const adopter = adopterOf(state, id, apiId);
    if (adopter) {
      errors.push({ path: 'adoptedRoutes.ids', message: `route "${route.name || id}" is already adopted by the api "${adopter.name || adopter.id}" of the gateway: a route is adopted by one api` });
      continue;
    }
    if (route.api_only !== true)
      warnings.push({ path: 'adoptedRoutes.ids', code: 'adopted_route_not_api_only', message: `route "${route.name || id}" is not written for the apis only: the gateway serves it on its own, without the plans of the api` });
    else if ((route._loc?.tenant || 'default') !== tenant)
      warnings.push({ path: 'adoptedRoutes.ids', code: 'adopted_route_other_tenant', message: `route "${route.name || id}" is in the tenant ${route._loc?.tenant || 'default'}: the apis of this workspace are in the tenant ${tenant}, it is not adopted` });
    else adopted.push(route);
  }
  if (mount) {
    // under the base url of the api, two routes with the same path answer on the same url
    const seen = new Map();
    for (const route of adopted) {
      for (const p of new Set(pathsOf(route).map((x) => x.replace(/^[^/]*/, '') || '/'))) {
        const other = seen.get(p);
        if (other && other !== route.id)
          warnings.push({ path: 'adoptedRoutes', code: 'adopted_routes_same_path', message: `routes "${state.routes.find((r) => r.id === other)?.name || other}" and "${route.name || route.id}" both answer on ${p} under the base url of the api: one of them never does` });
        else seen.set(p, route.id);
      }
    }
  } else if (adopted.length) {
    warnings.push({ path: 'adoptedRoutes.mount', code: 'adopted_routes_own_urls', message: 'the adopted routes answer on their own domains and paths, not under the base url of the api: the portal, the tests of the console and the documentation of the api give that base url only' });
  }
  return { errors, warnings };
}

// a draft that adopts routes or strips its context path, on a gateway older than 18.3
export async function featureWarnings(draft) {
  const d = normalizeDraft(draft);
  const uses = [...(d.entrypoint.stripContextPath ? ['stripping the context path'] : []), ...(d.adoptedRoutes.ids.length ? ['adopting routes'] : [])];
  if (!uses.length) return [];
  const v = await gatewayVersion();
  if (!v || atLeast(v, ADOPTION_SINCE)) return [];
  return [
    {
      path: d.entrypoint.stripContextPath ? 'entrypoint.stripContextPath' : 'adoptedRoutes',
      code: 'gateway_too_old',
      message: `the gateway runs Otoroshi ${v.version}: ${uses.join(' and ')} needs Otoroshi ${ADOPTION_SINCE.major}.${ADOPTION_SINCE.minor} — the gateway ignores it`,
    },
  ];
}
