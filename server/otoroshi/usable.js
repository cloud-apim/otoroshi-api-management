// The entities of the gateway a workspace may reference from the plugins of its flows. Many plugins —
// of the core, of the extensions — work with a reference to another entity: the `Authentication` plugin
// an auth module, others a certificate, a workflow, an AI provider… Their form says so: a field with
// `props.optionsFrom`, the admin endpoint that lists the candidates, and `props.optionsTransformer`
// (label `name`, value `id` for every plugin known).
//
// A workspace administrator makes entities usable, kind by kind; an installation administrator for
// every workspace at once. The forms of the plugins offer them; the validation of a draft refuses a
// reference to an entity that is not usable, or that the gateway no longer has. They stay the
// gateway's: read, never written — and the product's own (projected, derived, made by the setup) are
// not among the candidates.
//
// The type of an endpoint: a generic one, `/bo/api/proxy/apis/<group>/<version>/<plural>`, names it by
// its group and its plural, as the gateway declares its kinds (`GET /apis/entities`) — the kinds of
// the extensions alike. The legacy ones need the correspondences below.

import { db } from '../db/index.js';
import { badRequest } from '../http/router.js';
import { audit } from '../domain/audit.js';
import { normalizeDraft } from '../domain/model.js';
import { BACKEND_REFERENCES, backendReferences } from '../domain/typed-backends.js';
import { AI_BUDGETS } from '../domain/ai-budgets.js';
import { registerTaskHandler } from '../domain/tasks.js';
import { gatewayPlugins, oto, OWNER_MARKER, META } from './client.js';

// the legacy endpoints of the forms, and the generic ones that name a kind the gateway does not
// declare: the type they list, and how their query filters within it
export const CORRESPONDENCES = [
  // the auth modules, all of them or of some types: ?types=basic&types=ldap
  { path: '/api/auths', type: 'security.otoroshi.io/auth-modules', filters: { types: 'type' } },
  // the certificates, all of them or the key pairs: ?keypair=true
  { path: '/api/certificates', type: 'pki.otoroshi.io/certificates', filters: { keypair: 'keypair' } },
  // a form of the core names the certificates under security.otoroshi.io; the gateway declares them
  // under pki.otoroshi.io
  { path: '/apis/security.otoroshi.io/v1/certificates', type: 'pki.otoroshi.io/certificates' },
];

// ---------------------------------------------------------------- the types

const typeOf = (r) => `${r.group}/${r.plural_name}`;

// the kinds the gateway declares, by type
let types = { at: 0, map: null };
export async function gatewayTypes() {
  if (types.map && Date.now() - types.at < 60000) return types.map;
  const r = await oto.listEntities('/apis/entities');
  const map = new Map((r?.resources || []).map((x) => [typeOf(x), { type: typeOf(x), group: x.group, plural: x.plural_name, kind: x.kind, version: x.version?.name || 'v1' }]));
  types = { at: Date.now(), map };
  return map;
}

// the type an endpoint of a form lists, and the filter its query sets — or nothing: an endpoint that
// lists no entity (the plugins), or that nothing maps
export function sourceOf(optionsFrom, known) {
  if (!optionsFrom || typeof optionsFrom !== 'string') return null;
  let url;
  try {
    url = new URL(optionsFrom, 'http://gateway');
  } catch {
    return null;
  }
  const path = url.pathname.replace(/^\/bo\/api\/proxy/, '').replace(/\/$/, '');
  const filterOf = (filters = {}) => {
    const out = {};
    for (const [param, field] of Object.entries(filters)) {
      const values = url.searchParams.getAll(param).filter(Boolean);
      if (values.length) out[field] = values;
    }
    return Object.keys(out).length ? out : null;
  };
  const c = CORRESPONDENCES.find((x) => x.path === path);
  if (c) return { type: c.type, filter: filterOf(c.filters) };
  const m = /^\/apis\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path);
  if (m && known?.has(`${m[1]}/${m[3]}`)) return { type: `${m[1]}/${m[3]}`, filter: null };
  return null;
}

// the reference fields of a form, walked with the configuration they describe: [{ path, optionsFrom, value }]
export function referencesIn(schema, config, prefix = '') {
  const out = [];
  if (!schema || typeof schema !== 'object') return out;
  for (const [key, spec] of Object.entries(schema)) {
    if (!spec || typeof spec !== 'object') continue;
    const value = config?.[key];
    const path = prefix ? `${prefix}.${key}` : key;
    if (spec.props?.optionsFrom) {
      const ids = (Array.isArray(value) ? value : [value]).filter((x) => typeof x === 'string' && x !== '');
      if (ids.length) out.push({ path, optionsFrom: spec.props.optionsFrom, ids });
    } else if (spec.type === 'form' && spec.schema && value && typeof value === 'object' && !Array.isArray(value)) {
      out.push(...referencesIn(spec.schema, value, path));
    } else if (spec.type === 'array' && spec.format === 'form' && spec.schema && Array.isArray(value)) {
      value.forEach((item, i) => out.push(...referencesIn(spec.schema, item, `${path}[${i}]`)));
    }
  }
  return out;
}

// the types the plugins of the gateway reference, with the plugins that do: what a selection offers
export async function referencedTypes() {
  const known = await gatewayTypes();
  const out = new Map();
  const walk = (schema, plugin) => {
    if (!schema || typeof schema !== 'object') return;
    for (const spec of Object.values(schema)) {
      if (!spec || typeof spec !== 'object') continue;
      const source = spec.props?.optionsFrom ? sourceOf(spec.props.optionsFrom, known) : null;
      if (source) {
        const t = out.get(source.type) || { ...known.get(source.type), type: source.type, plugins: [] };
        if (!t.plugins.includes(plugin.name)) t.plugins.push(plugin.name);
        out.set(source.type, t);
      }
      if (spec.schema) walk(spec.schema, plugin);
    }
  };
  for (const p of await gatewayPlugins()) walk(p.config_schema, p);
  // and the kinds the plans reference: their JWT verifiers, auth modules, key pairs and CAs; the
  // routes the apis adopt
  for (const [type, what] of [[JWT_VERIFIERS, 'jwt plans'], [AUTH_MODULES, 'oauth2-remote plans'], [CERTIFICATES, 'oauth2-local and mtls plans'], [ROUTES, 'adopted routes'], [AI_BUDGETS, 'AI budgets of plans']]) {
    if (!known.has(type)) continue;
    const t = out.get(type) || { ...known.get(type), type, plugins: [] };
    t.plugins = [what, ...t.plugins.filter((x) => x !== what)];
    out.set(type, t);
  }
  return [...out.values()].filter((t) => t.kind).sort((a, b) => a.kind.localeCompare(b.kind));
}

// ---------------------------------------------------------------- the entities of a type

const summaryOf = (e) => ({
  id: e.id ?? e.clientId,
  name: e.name ?? e.clientName ?? e.id ?? '',
  description: e.description || e.desc || '',
  // what a form filters on: the type of an auth module (basic, ldap, oauth2…), whether a certificate is a
  // key pair
  attributes: {
    ...(typeof e.type === 'string' ? { type: e.type } : {}),
    ...(typeof e.keypair === 'boolean' ? { keypair: e.keypair } : {}),
    ...(typeof e.ca === 'boolean' ? { ca: e.ca } : {}),
  },
});

// the routes of the gateway: an api adopts the ones their team wrote for the apis only (api_only)
export const ROUTES = 'proxy.otoroshi.io/routes';

let lists = new Map();
// the entities of a type on the gateway, but the product's own; null when the gateway does not answer
export async function candidates(type, { fresh = false } = {}) {
  const t = (await gatewayTypes()).get(type);
  if (!t) throw badRequest(`${type} is not a kind of entity the gateway declares`);
  const cached = lists.get(type);
  if (!fresh && cached && Date.now() - cached.at < 10000) return cached.list;
  const raw = await oto.listEntities(`/apis/${t.group}/${t.version}/${t.plural}`).catch(() => null);
  if (!Array.isArray(raw)) return null;
  const list = raw
    .filter((e) => e?.metadata?.[META.createdBy] !== OWNER_MARKER && (type !== ROUTES || e.api_only === true))
    .map(summaryOf)
    .filter((e) => e.id);
  lists.set(type, { at: Date.now(), list });
  return list;
}

// ---------------------------------------------------------------- the selection

const scopeOf = (row) => (row.workspace_id ? 'workspace' : 'installation');

// the shared entities of a workspace with a published version: its own, made by the product on the
// gateway (server/domain/resources.js), usable there without being chosen — and nowhere else
async function sharedOf(workspaceId) {
  const rows = await db`select r.id, r.name, r.entity_type, v.content from resources r
    join lateral (select content from resource_versions where resource_id = r.id order by number desc limit 1) v on true
    where r.workspace_id = ${workspaceId} and r.kind = 'gateway-entity' order by r.entity_type, r.name`;
  return rows.map((r) => ({ type: r.entity_type, id: r.id, name: r.content?.name || r.name, attributes: summaryOf({ ...(r.content || {}), id: r.id }).attributes, scope: 'shared' }));
}

// what a workspace may use — the entities of the gateway chosen for it and for every workspace, its
// shared entities —; null: what the installation chose alone
export async function selection(workspaceId = null) {
  const rows = workspaceId
    ? await db`select * from gateway_entity_refs where workspace_id = ${workspaceId} or workspace_id is null order by type, name`
    : await db`select * from gateway_entity_refs where workspace_id is null order by type, name`;
  const chosen = rows.map((r) => ({ type: r.type, id: r.entity_id, name: r.name, attributes: r.attributes || {}, scope: scopeOf(r) }));
  return workspaceId ? [...chosen, ...(await sharedOf(workspaceId))] : chosen;
}

// the selection of a workspace — or of the installation — replaced: each entity a candidate of a type
// the plugins reference, read from the gateway, which has to answer
export async function setSelection(ctx, workspaceId, items) {
  if (!Array.isArray(items)) throw badRequest('items: a list of { type, id }');
  const offered = new Map((await referencedTypes()).map((t) => [t.type, t]));
  const rows = [];
  for (const item of items) {
    if (!item?.type || !item?.id) throw badRequest('each item has a type and an id');
    if (!offered.has(item.type)) throw badRequest(`${item.type} is not a kind of entity a plugin of the gateway references`);
    const list = await candidates(item.type, { fresh: true });
    if (!list) throw badRequest('the gateway does not answer: entities are made usable once it does');
    const e = list.find((x) => x.id === item.id);
    if (!e) throw badRequest(`the gateway has no ${offered.get(item.type).kind} ${item.id} the product may reference`);
    if (!rows.some((r) => r.type === item.type && r.id === e.id)) rows.push({ type: item.type, id: e.id, name: e.name, attributes: e.attributes });
  }
  await db.begin(async (tx) => {
    if (workspaceId) await tx`delete from gateway_entity_refs where workspace_id = ${workspaceId}`;
    else await tx`delete from gateway_entity_refs where workspace_id is null`;
    for (const r of rows) {
      await tx`insert into gateway_entity_refs (workspace_id, type, entity_id, name, attributes, created_by)
        values (${workspaceId}, ${r.type}, ${r.id}, ${r.name}, ${r.attributes}, ${ctx.user?.email || null})`;
    }
  });
  await audit(ctx, {
    action: 'gateway.entities.update',
    workspaceId: workspaceId || null,
    entityKind: workspaceId ? 'workspace' : 'installation',
    entityId: workspaceId || 'installation',
    summary: `${rows.length} entit${rows.length === 1 ? 'y' : 'ies'} of the gateway usable ${workspaceId ? 'in the workspace' : 'in every workspace'}`,
    data: { items: rows.map((r) => ({ type: r.type, id: r.id })) },
  });
  return selection(workspaceId);
}

// what a field of a form offers: the usable entities of the type its endpoint lists, filtered as its
// query says, their names as the gateway says them now — and whether the gateway still has each
export async function optionsFor(workspaceId, optionsFrom) {
  const known = await gatewayTypes().catch(() => null);
  const source = known ? sourceOf(optionsFrom, known) : null;
  if (!source) return { known: false, options: [] };
  const t = known.get(source.type);
  // read again: a form asks once, and says what the gateway has now
  const live = await candidates(source.type, { fresh: true }).catch(() => null);
  const options = (await selection(workspaceId))
    .filter((s) => s.type === source.type)
    .map((s) => {
      const now = live?.find((e) => e.id === s.id);
      // a shared entity is the product's: it projects it, its page says how that went
      return { id: s.id, name: now?.name || s.name, scope: s.scope, attributes: now?.attributes || s.attributes, present: s.scope === 'shared' ? true : live ? !!now : null };
    })
    .filter((o) => !source.filter || Object.entries(source.filter).every(([field, values]) => values.includes(String(o.attributes?.[field]))));
  return { known: true, type: source.type, kind: t?.kind || source.type, options };
}

// the references of plugins to entities of a kind the gateway declares: the plugin, the field, the
// type, the ids
function* referencesOf(plugins, catalog, known) {
  for (const p of plugins || []) {
    if (!p?.plugin || !p.config || typeof p.config !== 'object') continue;
    const meta = catalog.find((x) => x.id === p.plugin);
    if (!meta?.config_schema) continue;
    for (const ref of referencesIn(meta.config_schema, p.config)) {
      const source = sourceOf(ref.optionsFrom, known);
      if (source) yield { meta, ref, type: source.type };
    }
  }
}

// the references of the plugins of a flow, or of a policy group, that a workspace may not make: an
// entity that is not usable in it, or one the gateway no longer has. [{ path, message }]
export async function referenceProblems(workspaceId, plugins, { path = '', label = '' } = {}) {
  if (!(plugins || []).some((p) => p?.plugin && p.config && typeof p.config === 'object')) return [];
  const catalog = await gatewayPlugins().catch(() => []);
  const known = await gatewayTypes().catch(() => null);
  if (!catalog.length || !known) return [];
  const usable = await selection(workspaceId);
  const problems = [];
  for (const { meta, ref, type } of referencesOf(plugins, catalog, known)) {
    const kind = known.get(type)?.kind || type;
    const live = await candidates(type).catch(() => null);
    for (const id of ref.ids) {
      const at = `${path}${path ? '.' : ''}${meta.name}.${ref.path}`;
      const who = `${label ? `${label}: ` : ''}${meta.name}`;
      const u = usable.find((x) => x.type === type && x.id === id);
      if (!u) {
        problems.push({ path: at, message: `${who} references the ${kind} ${id}, which this workspace may not use — make it usable in Workspace settings › Gateway entities` });
      } else if (u.scope !== 'shared' && live && !live.some((e) => e.id === id)) {
        problems.push({ path: at, message: `${who} references the ${kind} ${id}, which the gateway no longer has` });
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------- the references of the plans

export const JWT_VERIFIERS = 'security.otoroshi.io/jwt-verifiers';
export const AUTH_MODULES = 'security.otoroshi.io/auth-modules';
export const CERTIFICATES = 'pki.otoroshi.io/certificates';
// the key pair of the gateway every installation has, which an oauth2-local plan signs with by default
export const DEFAULT_KEY_PAIR = 'otoroshi-jwt-signing';

// what the auth of a plan references on the gateway: the JWT verifier of a jwt plan, the auth module
// of an oauth2-remote plan — unless the plan describes them, or pins a shared authorization server —,
// the key pair of an oauth2-local plan, the CAs of an mtls plan. [{ path, type, ids }]
export function planReferences(p) {
  const c = p?.auth?.config || {};
  const kind = p?.auth?.kind;
  const described = c.derive?.enabled || c.sharedResource?.id;
  const out = [];
  if (kind === 'jwt' && !described && c.verifier) out.push({ path: 'auth.config.verifier', type: JWT_VERIFIERS, ids: [c.verifier] });
  if (kind === 'oauth2-remote' && !described && c.verifier) out.push({ path: 'auth.config.verifier', type: AUTH_MODULES, ids: [c.verifier] });
  if (kind === 'oauth2-local' && c.defaultKeyPair && c.defaultKeyPair !== DEFAULT_KEY_PAIR) out.push({ path: 'auth.config.defaultKeyPair', type: CERTIFICATES, ids: [c.defaultKeyPair] });
  if (kind === 'mtls' && (c.trustedCaRefs || []).filter(Boolean).length) out.push({ path: 'auth.config.trustedCaRefs', type: CERTIFICATES, ids: c.trustedCaRefs.filter(Boolean) });
  // the AI budget of the gateway a plan of an AI inference api references
  if (p?.aiBudget?.mode === 'reference' && p.aiBudget.ref) out.push({ path: 'aiBudget.ref', type: AI_BUDGETS, ids: [p.aiBudget.ref] });
  return out;
}

// the references of the plans of a draft that a workspace may not make, as for the plugins
export async function planReferenceProblems(workspaceId, plans) {
  const refs = (plans || []).flatMap((p, i) => planReferences(p).map((r) => ({ ...r, plan: p, i })));
  if (!refs.length) return [];
  const known = await gatewayTypes().catch(() => null);
  if (!known) return [];
  const usable = await selection(workspaceId);
  const problems = [];
  for (const r of refs) {
    const kind = known.get(r.type)?.kind || r.type;
    const live = await candidates(r.type).catch(() => null);
    for (const id of r.ids) {
      const u = usable.find((x) => x.type === r.type && x.id === id);
      const at = `plans[${r.i}].${r.path}`;
      if (!u) problems.push({ path: at, message: `plan "${r.plan.name}" references the ${kind} ${id}, which this workspace may not use — make it usable in Workspace settings › Gateway entities` });
      else if (u.scope !== 'shared' && live && !live.some((e) => e.id === id)) problems.push({ path: at, message: `plan "${r.plan.name}" references the ${kind} ${id}, which the gateway no longer has` });
    }
  }
  return problems;
}

// the references of the backends of a draft that are plugins of an extension — providers, models, tools,
// MCP connectors, broker connections — that a workspace may not make, as for the plugins
export async function backendReferenceProblems(workspaceId, backends) {
  const refs = (backends || []).flatMap((b, i) => backendReferences(b).map((r) => ({ ...r, backend: b, i })));
  if (!refs.length) return [];
  const usable = await selection(workspaceId);
  const problems = [];
  for (const r of refs) {
    const live = await candidates(r.type).catch(() => null);
    for (const id of r.ids) {
      const u = usable.find((x) => x.type === r.type && x.id === id);
      const at = `backends[${r.i}].${r.backend.kind}.${r.path}`;
      if (!u) problems.push({ path: at, message: `backend "${r.backend.name}" references the ${r.label} ${id}, which this workspace may not use — make it usable in Workspace settings › Gateway entities` });
      else if (u.scope !== 'shared' && live && !live.some((e) => e.id === id)) problems.push({ path: at, message: `backend "${r.backend.name}" references the ${r.label} ${id}, which the gateway no longer has` });
    }
  }
  return problems;
}

// what the backends of a kind may reference, field by field: the usable entities of each type
export async function backendOptions(workspaceId, kind) {
  const refs = BACKEND_REFERENCES[kind];
  if (!refs) throw badRequest(`no backend of the kind ${kind}: ${Object.keys(BACKEND_REFERENCES).join(', ')}`);
  return Promise.all(refs.map(async (r) => ({ field: r.field, type: r.type, label: r.label, single: !!r.single, options: await usableOf(workspaceId, r.type).catch(() => []) })));
}

// the usable entities of a type, as a plan picks them: their names as the gateway says them now
export async function usableOf(workspaceId, type) {
  const live = await candidates(type, { fresh: true }).catch(() => null);
  return (await selection(workspaceId))
    .filter((s) => s.type === type)
    .map((s) => {
      const now = live?.find((e) => e.id === s.id);
      return { id: s.id, name: now?.name || s.name, scope: s.scope, attributes: now?.attributes || s.attributes, present: s.scope === 'shared' ? true : live ? !!now : null };
    });
}

// ---------------------------------------------------------------- what references an entity

// the references of a list of plugins, of plans and of adopted routes, by type: [{ type, ids }]
function referencesOfAll({ plugins = [], plans = [], routes = [], backends = [] }, catalog, known) {
  return [
    ...(known ? [...referencesOf(plugins, catalog, known)].map((r) => ({ type: r.type, ids: r.ref.ids })) : []),
    ...plans.flatMap(planReferences),
    ...(routes.length ? [{ type: ROUTES, ids: routes }] : []),
    ...backends.flatMap((b) => backendReferences(b).map((r) => ({ type: r.type, ids: r.ids }))),
  ];
}

const draftPlugins = (draft) => normalizeDraft(draft).flows.flatMap((f) => f.plugins || []);

// the APIs and the policy groups of a workspace whose draft, or whose deployed snapshot, references an
// entity: a shared entity is not deleted while one does
export async function referencing(workspaceId, type, id) {
  const catalog = await gatewayPlugins().catch(() => []);
  const known = await gatewayTypes().catch(() => null);
  const hits = (refs) => refs.some((r) => r.type === type && r.ids.includes(id));
  const out = [];
  const apis = await db`select a.id, a.name, a.version, a.draft, s.content as deployed from apis a
    left join lateral (select s.content from api_deployments d join api_snapshots s on s.id = d.snapshot_id
      where d.api_id = a.id and d.status = 'deployed' order by d.finished_at desc limit 1) s on true
    where a.workspace_id = ${workspaceId} order by a.name, a.version`;
  for (const a of apis) {
    const draft = normalizeDraft(a.draft);
    const inDraft = hits(referencesOfAll({ plugins: draftPlugins(a.draft), plans: draft.plans, routes: draft.adoptedRoutes.ids, backends: draft.backends }, catalog, known));
    const d = a.deployed;
    const deployedPlugins = d ? [...draftPlugins(d.draft || {}), ...Object.values(d.policyGroups || {}).flatMap((g) => g.plugins || [])] : [];
    const deployedDraft = normalizeDraft(d?.draft || {});
    const inDeployed = !!d && hits(referencesOfAll({ plugins: deployedPlugins, plans: deployedDraft.plans, routes: deployedDraft.adoptedRoutes.ids, backends: deployedDraft.backends }, catalog, known));
    if (inDraft || inDeployed) out.push({ kind: 'api', id: a.id, name: a.name, version: a.version, draft: inDraft, deployed: inDeployed });
  }
  for (const g of await db`select id, name, draft from policy_groups where workspace_id = ${workspaceId} order by name`) {
    if (hits(referencesOfAll({ plugins: g.draft?.plugins || [] }, catalog, known))) out.push({ kind: 'policy-group', id: g.id, name: g.name, draft: true, deployed: false });
  }
  return out;
}

// ---------------------------------------------------------------- the kinds a workspace may create

// the kinds a workspace never creates as a shared entity: the product makes them itself — from its
// own model, or its own remote catalogs, which write APIs as the product's ('product') —, or they
// administer the gateway itself — what such an entity does reaches every route, every tenant
// ('gateway')
export const EXCLUDED_KINDS = {
  'apis.otoroshi.io/apis': 'product',
  'apis.otoroshi.io/apisubscriptions': 'product',
  'apim.otoroshi.io/apikeys': 'product',
  'proxy.otoroshi.io/routes': 'product',
  'proxy.otoroshi.io/route-compositions': 'product',
  'proxy.otoroshi.io/drafts': 'product',
  'proxy.otoroshi.io/backends': 'product',
  'catalogs.otoroshi.io/remote-catalogs': 'product',
  'config.otoroshi.io/global-configs': 'gateway',
  'security.otoroshi.io/admins': 'gateway',
  'security.otoroshi.io/admin-sessions': 'gateway',
  'security.otoroshi.io/user-rights-policies': 'gateway',
  'security.otoroshi.io/auth-module-users': 'gateway',
  'organize.otoroshi.io/organizations': 'gateway',
  'organize.otoroshi.io/tenants': 'gateway',
  'organize.otoroshi.io/teams': 'gateway',
  'organize.otoroshi.io/service-groups': 'gateway',
  'events.otoroshi.io/data-exporters': 'gateway',
  'analytics.otoroshi.io/user-alerts': 'gateway',
  'analytics.otoroshi.io/user-dashboards': 'gateway',
  'http-listeners.proxy.otoroshi.io/http-listeners': 'gateway',
  'proxy.otoroshi.io/tcp-services': 'gateway',
  'proxy.otoroshi.io/route-templates': 'gateway',
  'proxy.otoroshi.io/error-templates': 'gateway',
  'plugins.otoroshi.io/scripts': 'gateway',
};

// every kind the gateway declares, and whether a workspace may create it: excluded by the product, or
// by the administrators of the workspace. null when the gateway does not answer
export async function entityKinds(workspace) {
  const known = await gatewayTypes().catch(() => null);
  if (!known) return null;
  const mine = new Set(workspace?.excluded_entity_types || []);
  return [...known.values()]
    .map((t) => ({ type: t.type, kind: t.kind, group: t.group, version: t.version, excluded: EXCLUDED_KINDS[t.type] || (mine.has(t.type) ? 'workspace' : null) }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.group.localeCompare(b.group));
}

// the kinds the administrators of a workspace exclude besides the product's: kinds the gateway
// declares, never the product's own list
export async function setExcludedKinds(ctx, workspace, types) {
  if (!Array.isArray(types)) throw badRequest('excluded: a list of types, group/plural');
  const known = await gatewayTypes().catch(() => null);
  if (!known) throw badRequest('the gateway does not answer: its kinds are needed');
  const list = [...new Set(types.map(String))].filter((t) => !EXCLUDED_KINDS[t]);
  const unknown = list.filter((t) => !known.has(t));
  if (unknown.length) throw badRequest(`not a kind the gateway declares: ${unknown.join(', ')}`);
  list.sort();
  await db`update workspaces set excluded_entity_types = ${list} where id = ${workspace.id}`;
  await audit(ctx, {
    action: 'workspace.entity-kinds.update',
    workspaceId: workspace.id,
    entityKind: 'workspace',
    entityId: workspace.id,
    summary: `${list.length} kind${list.length === 1 ? '' : 's'} of shared entity excluded besides the product's`,
    data: { excluded: list },
  });
  return entityKinds({ ...workspace, excluded_entity_types: list });
}

// ---------------------------------------------------------------- what already runs

// The entities that plugins and plans reference, made usable in a workspace — those the gateway has:
// what already runs on the gateway, an API adopted from it, the drafts of an installation that
// upgrades. Idempotent. [{ type, id, name }] made usable now
export async function makeUsable(workspaceId, { plugins = [], plans = [], routes = [], backends = [] }, { by = null } = {}) {
  if (!plugins.some((p) => p?.plugin && p.config && typeof p.config === 'object' && Object.keys(p.config).length) && !plans.some((p) => planReferences(p).length) && !routes.length && !backends.some((b) => backendReferences(b).length)) return [];
  const catalog = await gatewayPlugins();
  const known = await gatewayTypes();
  if (!catalog.length || !known?.size) throw new Error('the gateway does not answer: its plugins and its kinds are needed');
  const made = [];
  for (const { type, ids } of referencesOfAll({ plugins, plans, routes, backends }, catalog, known)) {
    if (!known.has(type)) continue;
    const live = await candidates(type);
    if (!live) throw new Error('the gateway does not answer: its entities are needed');
    for (const id of ids) {
      const e = live.find((x) => x.id === id);
      if (!e) continue;
      const rows = await db`insert into gateway_entity_refs (workspace_id, type, entity_id, name, attributes, created_by)
        values (${workspaceId}, ${type}, ${id}, ${e.name || ''}, ${e.attributes || {}}, ${by})
        on conflict ((coalesce(workspace_id, '')), type, entity_id) do nothing returning entity_id`;
      if (rows.length) made.push({ type, id, name: e.name || '' });
    }
  }
  return made;
}

// An installation that upgrades to the selection: the entities the drafts of a workspace — the
// plugins and the plans of its APIs, its policy groups — already reference are made usable there,
// those the gateway has, so that they go on being published. Once (a migration queues it), when the
// gateway answers; idempotent.
export async function adoptReferenced() {
  const configured = (plugins) => plugins.filter((p) => p?.plugin && p.config && typeof p.config === 'object' && Object.keys(p.config).length);
  const drafts = [
    ...(await db`select workspace_id, draft from apis`).map((r) => ({ ws: r.workspace_id, plugins: configured(draftPlugins(r.draft)), plans: normalizeDraft(r.draft).plans })),
    ...(await db`select workspace_id, draft from policy_groups`).map((r) => ({ ws: r.workspace_id, plugins: configured(r.draft?.plugins || []), plans: [] })),
  ].filter((d) => d.plugins.length || d.plans.some((p) => planReferences(p).length));
  let made = 0;
  for (const { ws, plugins, plans } of drafts) made += (await makeUsable(ws, { plugins, plans }, { by: 'upgrade' })).length;
  return { made };
}

registerTaskHandler('adopt_gateway_entity_refs', () => adoptReferenced());
