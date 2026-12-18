// Shared resources (not the resources of an api, its endpoints): a dependency a plan consumes, named once for the workspace and referenced by the plans
// rather than described again on each — an authorization server: its issuer, its keys, its
// endpoints, the client the gateway uses with it. Like a shared policy group, it creates no gateway
// capability: a plan pins a published version, the snapshot freezes it, and the projection derives
// from it the very entities a plan describing its server derives (the JWT verifier of a jwt plan,
// the auth module of an oauth2-remote plan). Publishing a resource never changes what runs until an
// api is upgraded to the new version: its snapshots are immutable.
//
// A shared entity (`gateway-entity`) is any other kind of entity the gateway declares — an auth module,
// a certificate, a WASM plugin, a workflow, an AI provider —, written as the gateway reads it (its
// template to start from), but the kinds the product makes itself or that administer the gateway, and
// those the administrators of the workspace exclude. The workspace has it without going to the
// gateway: a published version is written to the gateway at once, under the id of the resource and
// marked as the product's, and everything that references it sees the change, as it would an edit
// made in Otoroshi; the versions stay, to compare and go back. It is usable by the plugins and the
// plans of its workspace — and of no other —, and deleted from the gateway with it, once nothing
// references it.

import { db, newId } from '../db/index.js';
import { badRequest, conflict, notFound } from '../http/router.js';
import { audit } from './audit.js';
import { diff } from './diff.js';
import { freeId, requireFreeName } from './references.js';
import { notifyBehind, upgradePins } from './pins.js';
import { enqueue, registerTaskHandler, PermanentError } from './tasks.js';
import { oto, OWNER_MARKER, META } from '../otoroshi/client.js';
import { entityKinds, gatewayTypes, referencing } from '../otoroshi/usable.js';
import { normalizeLocation } from './gateway-location.js';

export const RESOURCE_KINDS = ['authorization-server', 'gateway-entity'];
const MAX_ENTITY_BYTES = 512 * 1024;
// the kinds of plan a kind of resource serves
export const SERVES = { 'authorization-server': ['jwt', 'oauth2-remote'] };

// an authorization server: what a jwt plan validates its tokens with (the keys, the issuer), and what
// an oauth2-remote plan reaches it with (its discovery, its user info, the client of the gateway)
export function normalizeContent(kind, c = {}) {
  if (kind === 'gateway-entity') {
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw badRequest('a shared entity is a json object: the entity as the gateway reads it');
    // its id is the product's: the id of the resource
    const { id, ...entity } = c;
    if (Buffer.byteLength(JSON.stringify(entity)) > MAX_ENTITY_BYTES) throw badRequest(`a shared entity holds ${MAX_ENTITY_BYTES / 1024} KB at most`);
    return entity;
  }
  if (kind !== 'authorization-server') throw badRequest(`a resource is one of ${RESOURCE_KINDS.join(', ')}`);
  const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
  return {
    issuer: str(c.issuer),
    jwksUrl: str(c.jwksUrl),
    discoveryUrl: str(c.discoveryUrl),
    userInfoUrl: str(c.userInfoUrl),
    clientId: str(c.clientId),
    clientSecret: str(c.clientSecret),
    scope: str(c.scope) || 'openid',
  };
}

export function checkContent(kind, c) {
  if (kind === 'gateway-entity') return;
  if (!c.jwksUrl) throw badRequest('an authorization server needs the url of its keys (jwks): the tokens are validated with them');
}

export async function listResources(workspaceId) {
  return db`select r.*, (select max(number) from resource_versions v where v.resource_id = r.id) as last_version
    from resources r where r.workspace_id = ${workspaceId} order by r.name`;
}

export async function getResource(workspaceId, id) {
  const rows = await db`select r.*, (select max(number) from resource_versions v where v.resource_id = r.id) as last_version
    from resources r where r.workspace_id = ${workspaceId} and r.id = ${id}`;
  if (!rows[0]) throw notFound('resource not found');
  return rows[0];
}

// ---------------------------------------------------------------- shared entities

const pathOf = (t) => `/apis/${t.group}/${t.version}/${t.plural}`;

// a kind a workspace may create: one the gateway declares, excluded neither by the product nor by the
// administrators of the workspace
export async function requireCreatable(workspaceId, type) {
  if (!type) throw badRequest('type is required: the kind of entity, group/plural — security.otoroshi.io/auth-modules');
  const ws = (await db`select * from workspaces where id = ${workspaceId}`)[0];
  const kinds = await entityKinds(ws);
  if (!kinds) throw badRequest('the gateway does not answer: its kinds of entity are needed');
  const k = kinds.find((x) => x.type === type);
  if (!k) throw badRequest(`${type} is not a kind of entity the gateway declares`);
  if (k.excluded === 'workspace') throw badRequest(`${k.kind}: the administrators of this workspace exclude this kind (Workspace settings › Gateway entities)`);
  if (k.excluded) throw badRequest(`${k.kind}: a workspace does not create this kind — ${k.excluded === 'product' ? 'the product makes these itself' : 'it administers the gateway itself'}`);
  return k;
}

// what the gateway starts an entity of a kind from: its template, without its id
export async function template(type) {
  const t = (await gatewayTypes()).get(type);
  if (!t) throw badRequest(`${type} is not a kind of entity the gateway declares`);
  const { id, ...entity } = (await oto.listEntities(`${pathOf(t)}/_template`)) || {};
  return entity;
}

// the entity a version writes on the gateway: the id of the resource, marked as the product's, the
// workspace and the version in its metadata
export function entityOf(r, content, number, workspaceSlug, location = null) {
  return {
    ...content,
    // where its workspace projects its entities
    ...(content && typeof content === 'object' && ('_loc' in content || location) ? { _loc: normalizeLocation(location) } : {}),
    id: r.id,
    name: content.name || r.name,
    metadata: {
      ...(content.metadata && typeof content.metadata === 'object' ? content.metadata : {}),
      [META.createdBy]: OWNER_MARKER,
      [META.workspace]: workspaceSlug,
      apim_resource_id: r.id,
      apim_resource_version: String(number),
    },
  };
}

// a shared entity written to the gateway at once, through the queue, at its latest version: what references it sees the change
export async function writeLatest(id, number) {
  await setProjection(id, { status: 'pending', version: number });
  await enqueue('project_shared_entity', { resource_id: id }, { dedupeKey: `project_shared_entity:${id}` });
}

async function setProjection(id, projection) {
  await db`update resources set projection = ${{ ...projection, at: new Date().toISOString() }} where id = ${id}`;
}

registerTaskHandler('project_shared_entity', async ({ resource_id }) => {
  const r = (await db`select r.*, w.slug as workspace_slug, w.gateway_location from resources r join workspaces w on w.id = r.workspace_id where r.id = ${resource_id}`)[0];
  if (!r) return { skipped: 'deleted' };
  const v = (await db`select number, content from resource_versions where resource_id = ${r.id} order by number desc limit 1`)[0];
  if (!v) return { skipped: 'no version' };
  const t = (await gatewayTypes()).get(r.entity_type);
  if (!t) {
    await setProjection(r.id, { status: 'error', version: v.number, error: `${r.entity_type} is no longer a kind of entity the gateway declares` });
    throw new PermanentError(`${r.entity_type} is no longer a kind of entity the gateway declares`);
  }
  try {
    await oto.upsertEntity(pathOf(t), entityOf(r, v.content, v.number, r.workspace_slug, normalizeLocation(r.gateway_location)));
  } catch (e) {
    await setProjection(r.id, { status: 'error', version: v.number, error: e.message });
    // the gateway refuses the entity, or the product: writing it again changes nothing
    if (e.status >= 400 && e.status < 500) throw new PermanentError(`the gateway refuses ${r.name} v${v.number} (${e.status}): ${e.message}`);
    throw e;
  }
  await setProjection(r.id, { status: 'synced', version: v.number });
  return { projected: r.id, version: v.number };
});

registerTaskHandler('unproject_shared_entity', async ({ type, id }) => {
  const t = (await gatewayTypes()).get(type);
  if (!t) return { skipped: 'not a kind the gateway declares' };
  // an entity the gateway no longer has answers nothing: gone either way
  await oto.deleteEntity(pathOf(t), id);
  return { deleted: id };
});

// the published version written to the gateway again: after an error, or an entity changed or deleted there
export async function projectEntity(ctx, r) {
  if (r.kind !== 'gateway-entity') throw badRequest('only a shared entity is written to the gateway: an authorization server is derived by the APIs that pin it');
  if (!r.last_version) throw badRequest('nothing to write: publish a version first');
  await setProjection(r.id, { status: 'pending', version: r.last_version });
  await audit(ctx, { action: 'resource.project', workspaceId: r.workspace_id, entityKind: 'resource', entityId: r.id, summary: `shared entity ${r.name} v${r.last_version} written to the gateway again` });
  await enqueue('project_shared_entity', { resource_id: r.id }, { dedupeKey: `project_shared_entity:${r.id}` });
  return getResource(r.workspace_id, r.id);
}

// what the gateway holds of a shared entity: whether it has it, at which version of the product
export async function gatewayStateOf(r) {
  if (r.kind !== 'gateway-entity' || !r.last_version) return null;
  const t = (await gatewayTypes().catch(() => null))?.get(r.entity_type);
  if (!t) return { reachable: false };
  try {
    // the client answers nothing for an entity the gateway does not have
    const e = await oto.getEntity(pathOf(t), r.id);
    if (!e) return { reachable: true, present: false };
    return { reachable: true, present: true, version: Number(e.metadata?.apim_resource_version) || null, name: e.name || null };
  } catch (e) {
    return { reachable: false };
  }
}

// a resource as the api answers it: a shared entity with the name of its kind, as the gateway declares it
export async function withKind(r) {
  if (r.kind !== 'gateway-entity') return r;
  const t = (await gatewayTypes().catch(() => null))?.get(r.entity_type);
  return { ...r, entity_kind: t?.kind || (r.entity_type || '').split('/').pop() };
}

// what uses a resource: the APIs that pin an authorization server; the APIs and the policy groups that
// reference a shared entity
export async function usageOf(r) {
  return r.kind === 'gateway-entity' ? referencing(r.workspace_id, r.entity_type, r.id) : resourceUsage(r.workspace_id, r.id);
}

// `id`: the one a declarative document gives, when the installation has none such — the plugins and plans that name it stay right
export async function createResource(ctx, workspaceId, { name, description = '', kind = 'authorization-server', content = {}, type = null, id: given = null }) {
  // the administrators of the workspace decide whether shared resources are created in it
  const ws = (await db`select allow_shared_resources from workspaces where id = ${workspaceId}`)[0];
  if (ws && ws.allow_shared_resources === false) throw badRequest('this workspace does not allow creating shared resources — its administrators allow it in Workspace settings › General');
  if (!name) throw badRequest('name is required');
  if (!RESOURCE_KINDS.includes(kind)) throw badRequest(`a resource is one of ${RESOURCE_KINDS.join(', ')}`);
  await requireFreeName('resource', workspaceId, name);
  let entityType = null;
  let draft;
  if (kind === 'gateway-entity') {
    const k = await requireCreatable(workspaceId, type);
    entityType = k.type;
    // nothing given: the template of the gateway, named after the resource
    const given = content && typeof content === 'object' && !Array.isArray(content) && Object.keys(content).length ? content : { ...(await template(k.type)), name };
    draft = normalizeContent(kind, given);
  } else draft = normalizeContent(kind, content);
  const id = (await freeId('resources', given, 'res')) || newId('res');
  const rows = await db`insert into resources (id, workspace_id, name, description, kind, entity_type, draft)
    values (${id}, ${workspaceId}, ${name}, ${description}, ${kind}, ${entityType}, ${draft}) returning *`;
  await audit(ctx, { action: 'resource.create', workspaceId, entityKind: 'resource', entityId: id, summary: `${kind === 'gateway-entity' ? 'shared entity' : 'resource'} ${name} created` });
  return rows[0];
}

export async function updateResource(ctx, r, patch = {}) {
  if (patch.name && patch.name !== r.name) await requireFreeName('resource', r.workspace_id, patch.name, r.id);
  const draft = patch.content ? normalizeContent(r.kind, patch.content) : r.draft;
  const rows = await db`update resources set name = ${patch.name ?? r.name}, description = ${patch.description ?? r.description},
    draft = ${draft}, updated_at = now() where id = ${r.id} returning *`;
  await audit(ctx, { action: 'resource.update', workspaceId: r.workspace_id, entityKind: 'resource', entityId: r.id, summary: `draft of resource ${rows[0].name} updated` });
  return rows[0];
}

export async function publishResource(ctx, r, { comment = '' } = {}) {
  checkContent(r.kind, r.draft);
  // a kind excluded since: what is on the gateway stays, nothing more is written
  if (r.kind === 'gateway-entity') await requireCreatable(r.workspace_id, r.entity_type);
  const last = (await db`select * from resource_versions where resource_id = ${r.id} order by number desc limit 1`)[0];
  if (last && diff(last.content, r.draft).length === 0) throw conflict('nothing to publish: the draft is identical to the last version');
  const number = (last?.number || 0) + 1;
  const rows = await db`insert into resource_versions (id, resource_id, number, content, comment, published_by)
    values (${newId('resv')}, ${r.id}, ${number}, ${r.draft}, ${comment}, ${ctx.user?.id || null}) returning *`;
  await audit(ctx, { action: 'resource.publish', workspaceId: r.workspace_id, entityKind: 'resource', entityId: r.id, summary: `${r.kind === 'gateway-entity' ? 'shared entity' : 'resource'} ${r.name} v${number} published` });
  if (r.kind === 'gateway-entity') {
    await writeLatest(r.id, number);
    return rows[0];
  }
  // nothing runs differently: the teams of the apis behind are told, the upgrade is theirs
  await notifyBehind({ workspaceId: r.workspace_id, label: 'shared resource', name: r.name, number, usage: await resourceUsage(r.workspace_id, r.id), link: `/shared-resources/${r.id}` });
  return rows[0];
}

// the apis behind moved to the latest version of the resource, each by its own draft — and, when
// asked, its own snapshot and deployment
export async function upgradeResource(ctx, r, { publish = false, deploy = false, apis = null } = {}) {
  if (r.kind === 'gateway-entity') throw badRequest('a shared entity is not pinned: its published version is the one on the gateway');
  const latest = (await db`select max(number) as n from resource_versions where resource_id = ${r.id}`)[0]?.n || 0;
  const rewrite = (draft) => ({
    ...draft,
    plans: draft.plans.map((p) => {
      const pin = p.auth?.config?.sharedResource;
      return pin?.id === r.id && pin.version < latest ? { ...p, auth: { ...p.auth, config: { ...p.auth.config, sharedResource: { ...pin, version: latest } } } } : p;
    }),
  });
  return upgradePins(ctx, { workspaceId: r.workspace_id, kind: 'resource', label: 'shared resource', name: r.name, entityId: r.id, latest, usage: await resourceUsage(r.workspace_id, r.id), rewrite, publish, deploy, apiIds: apis });
}

export async function listVersions(resourceId) {
  return db`select v.id, v.number, v.content, v.comment, v.published_at, u.email as published_by_email
    from resource_versions v left join users u on u.id = v.published_by where v.resource_id = ${resourceId} order by v.number desc`;
}

export async function deleteResource(ctx, r) {
  const usage = await usageOf(r);
  if (usage.length) throw badRequest(`still used by ${usage.map((u) => (u.kind === 'policy-group' ? `the policy group ${u.name}` : `${u.name} ${u.version}`)).join(', ')}`);
  await db`delete from resources where id = ${r.id}`;
  // gone from the gateway with it
  if (r.kind === 'gateway-entity' && r.last_version) await enqueue('unproject_shared_entity', { type: r.entity_type, id: r.id }, { dedupeKey: `unproject_shared_entity:${r.id}` });
  await audit(ctx, { action: 'resource.delete', workspaceId: r.workspace_id, entityKind: 'resource', entityId: r.id, summary: `resource ${r.name} deleted` });
}

// the shared resource references of a draft: plans whose auth config is { sharedResource: { id, version } }
export function resourceRefs(draft) {
  return (draft?.plans || []).filter((p) => p.auth?.config?.sharedResource?.id).map((p) => ({ plan: p.id, planName: p.name, kind: p.auth.kind, id: p.auth.config.sharedResource.id, version: p.auth.config.sharedResource.version }));
}

export async function resourceUsage(workspaceId, resourceId) {
  const apis = await db`select id, name, version, draft from apis where workspace_id = ${workspaceId}`;
  const last = (await db`select max(number) as n from resource_versions where resource_id = ${resourceId}`)[0]?.n || 0;
  return apis
    .map((a) => ({ id: a.id, name: a.name, version: a.version, pinned: resourceRefs(a.draft).filter((r) => r.id === resourceId).map((r) => r.version) }))
    .filter((a) => a.pinned.length)
    .map((a) => ({ ...a, latest: last, behind: a.pinned.some((v) => v < last) }));
}

// freezes the pinned versions a draft references, for its snapshot: the projection never reads a
// resource again, it reads what the snapshot froze
export async function resolveResources(draft) {
  const out = {};
  for (const r of resourceRefs(draft)) {
    if (!r.version) throw badRequest(`plan ${r.planName} references resource ${r.id} without a version: pin one`);
    const key = `${r.id}@${r.version}`;
    if (out[key]) continue;
    const v = (await db`select v.content, r.name, r.kind from resource_versions v join resources r on r.id = v.resource_id
      where v.resource_id = ${r.id} and v.number = ${r.version}`)[0];
    if (!v) throw badRequest(`resource ${r.id} has no version ${r.version}`);
    if (!(SERVES[v.kind] || []).includes(r.kind)) throw badRequest(`plan ${r.planName} (${r.kind}) cannot use resource ${v.name}, a ${v.kind}`);
    out[key] = { name: v.name, kind: v.kind, content: v.content };
  }
  return out;
}
