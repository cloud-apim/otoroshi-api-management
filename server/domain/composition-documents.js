// The declarative documents of what a workspace composes its APIs with, beside the Api ones that pin them:
//  - kind PolicyGroup: a shared policy group — its draft (its plugins) and its published versions;
//  - kind SharedResource: a shared resource — an authorization server, or an entity of the gateway — its draft and its
//    published versions;
//  - kind Dictionary: a dictionary — its source and, static, its values. It has no versions.
//
// A document carries the published versions, by number: applied, those the installation lacks are added with their
// number, one it has with another content is refused — a published version does not change —, so that an Api pinning
// v3 finds v3 in any installation. `publish` makes a version of the draft when it differs from the last one, as for an
// Api. The secrets stay out of the documents — the client secret of an authorization server, the fields of a shared
// entity that look like one, the headers of the source of a dictionary —: written { $secret: omitted }, they keep, when
// applied, the value the installation has (none elsewhere); a value given is taken, a vault reference travels as it is.
// The id a document gives is kept when the installation has no object with it: the plugins that name a shared entity
// by its id stay right. Nothing is removed because a document no longer lists it.

import { db, newId } from '../db/index.js';
import { badRequest, conflict } from '../http/router.js';
import { audit } from './audit.js';
import { diff } from './diff.js';
import { exportSealer, isMarked, mapSecretFields } from './export-secrets.js';
import { notifyBehind } from './pins.js';
import * as groups from './policyGroups.js';
import * as resources from './resources.js';
import * as dictionaries from './dictionaries.js';

export const API_VERSION = 'otoroshi-apim.io/v1';
export const POLICY_GROUP_KIND = 'PolicyGroup';
export const SHARED_RESOURCE_KIND = 'SharedResource';
export const DICTIONARY_KIND = 'Dictionary';
// in their order of need: a group may reference a shared entity, an api pins both
export const COMPOSITION_KINDS = [DICTIONARY_KIND, SHARED_RESOURCE_KIND, POLICY_GROUP_KIND];

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// a secret written out of a document
const omit = exportSealer(null).hide;
// a secret a document leaves out: the value the installation has, or none
const keep = (v, kept) => (isMarked(v) ? (typeof kept === 'string' ? kept : '') : v);
// the secrets of the content of a shared resource
function secretsOf(kind, content, fn, kept) {
  if (!isObject(content)) return content;
  if (kind === 'gateway-entity') return mapSecretFields(content, fn, kept);
  return 'clientSecret' in content ? { ...content, clientSecret: fn(content.clientSecret, kept?.clientSecret) } : content;
}
const withComment = (v) => (v.comment ? { comment: v.comment } : {});

// ---------------------------------------------------------------- the documents

export async function policyGroupDocument(g) {
  const versions = await db`select number, plugins, comment from policy_group_versions where group_id = ${g.id} order by number`;
  return {
    apiVersion: API_VERSION,
    kind: POLICY_GROUP_KIND,
    metadata: { name: g.name, id: g.id },
    spec: {
      description: g.description || '',
      plugins: g.draft?.plugins || [],
      versions: versions.map((v) => ({ number: v.number, plugins: v.plugins, ...withComment(v) })),
    },
  };
}

export async function sharedResourceDocument(r) {
  const versions = await db`select number, content, comment from resource_versions where resource_id = ${r.id} order by number`;
  const hide = (c) => secretsOf(r.kind, c, omit);
  return {
    apiVersion: API_VERSION,
    kind: SHARED_RESOURCE_KIND,
    metadata: { name: r.name, id: r.id },
    spec: {
      kind: r.kind,
      ...(r.entity_type ? { type: r.entity_type } : {}),
      description: r.description || '',
      content: hide(r.draft),
      versions: versions.map((v) => ({ number: v.number, content: hide(v.content), ...withComment(v) })),
    },
  };
}

// a dictionary as kept (its headers sealed): its source without its secrets, its values when they are given
export function dictionaryDocument(d) {
  const s = d.source || {};
  const headers = Object.keys(s.headers || {});
  const source =
    s.kind === 'url'
      ? { kind: 'url', url: s.url, everySeconds: s.everySeconds, ...(s.pointer ? { pointer: s.pointer } : {}), ...(headers.length ? { headers: Object.fromEntries(headers.map((k) => [k, omit('x')])) } : {}) }
      : { kind: 'static' };
  return {
    apiVersion: API_VERSION,
    kind: DICTIONARY_KIND,
    metadata: { name: d.name, id: d.id },
    spec: { description: d.description || '', source, ...(source.kind === 'static' ? { entries: d.entries || {} } : {}) },
  };
}

// every document of these kinds in a workspace, in their order of need — or of one kind
export async function compositionDocuments(ws, kind = null) {
  const out = [];
  if (!kind || kind === DICTIONARY_KIND) for (const d of await db`select * from dictionaries where workspace_id = ${ws.id} order by name`) out.push(dictionaryDocument(d));
  if (!kind || kind === SHARED_RESOURCE_KIND) for (const r of await db`select * from resources where workspace_id = ${ws.id} order by name`) out.push(await sharedResourceDocument(r));
  if (!kind || kind === POLICY_GROUP_KIND) for (const g of await db`select * from policy_groups where workspace_id = ${ws.id} order by name`) out.push(await policyGroupDocument(g));
  return out;
}

// ---------------------------------------------------------------- applying

function checkDoc(kind, doc) {
  if (doc?.kind !== kind) throw badRequest(`expected kind ${kind}`);
  const name = typeof doc.metadata?.name === 'string' ? doc.metadata.name.trim() : '';
  if (!name) throw badRequest(`a ${kind} document is named: metadata.name`);
  const spec = isObject(doc.spec) ? doc.spec : {};
  if (spec.versions !== undefined && !Array.isArray(spec.versions)) throw badRequest(`${kind} ${name}: spec.versions is the list of its published versions`);
  const versions = spec.versions || [];
  for (const v of versions) if (!Number.isInteger(v?.number) || v.number < 1) throw badRequest(`${kind} ${name}: a version has a number, 1 or more`);
  const numbers = versions.map((v) => v.number);
  const twice = numbers.find((n, i) => numbers.indexOf(n) !== i);
  if (twice) throw badRequest(`${kind} ${name}: version ${twice} is given twice`);
  return { name, spec, versions: [...versions].sort((a, b) => a.number - b.number) };
}

// the object a document is: by the id it gives, in this workspace, else by its name
async function found(table, workspaceId, doc, name) {
  const id = doc.metadata?.id;
  if (typeof id === 'string' && id) {
    const byId = (await db`select * from ${db(table)} where workspace_id = ${workspaceId} and id = ${id}`)[0];
    if (byId) return byId;
  }
  return (await db`select * from ${db(table)} where workspace_id = ${workspaceId} and name = ${name}`)[0] || null;
}

// the versions a document gives that the installation lacks; one it has with another content refused
function missingVersions(label, existing, wanted, same) {
  const missing = [];
  for (const v of wanted) {
    const had = existing.find((e) => e.number === v.number);
    if (!had) missing.push(v);
    else if (!same(had, v)) throw conflict(`version ${v.number} of ${label} differs from the document: a published version does not change — give the change a new version`);
  }
  return missing;
}

const actionOf = (made, changes) => (made ? 'create' : changes.length ? 'update' : 'unchanged');
const done = { create: 'created', update: 'updated', unchanged: 'unchanged' };

export async function applyPolicyGroupDocument(ctx, ws, doc, { publish = false, comment = 'apply', dryRun = false } = {}) {
  const { name, spec, versions } = checkDoc(POLICY_GROUP_KIND, doc);
  if (spec.plugins !== undefined && !Array.isArray(spec.plugins)) throw badRequest(`policy group ${name}: spec.plugins is the list of its plugins`);
  const plugins = spec.plugins === undefined ? undefined : groups.normalizePlugins(spec.plugins);
  const row = await found('policy_groups', ws.id, doc, name);
  const existing = row ? (await db`select number, plugins from policy_group_versions where group_id = ${row.id}`).map((v) => ({ number: v.number, content: v.plugins })) : [];
  const wanted = versions.map((v) => ({ number: v.number, content: groups.normalizePlugins(v.plugins), comment: String(v.comment || '') }));
  const label = `policy group ${name}`;
  const added = missingVersions(label, existing, wanted, (a, b) => diff(a.content, b.content).length === 0);

  const changes = [];
  if (row && row.name !== name) changes.push('name');
  if (row && spec.description !== undefined && String(spec.description) !== (row.description || '')) changes.push('description');
  if (row && plugins && diff(row.draft?.plugins || [], plugins).length) changes.push('plugins');
  for (const v of added) changes.push(`versions[${v.number}]: added`);
  const all = [...existing, ...added].sort((a, b) => a.number - b.number);
  const draft = plugins ?? row?.draft?.plugins ?? [];
  const publishing = publish && draft.length > 0 && (!all.length || diff(all.at(-1).content, draft).length > 0);
  if (publishing) changes.push(`versions[${(all.at(-1)?.number || 0) + 1}]: published from the draft`);
  const action = actionOf(!row, changes);
  if (dryRun) return { kind: POLICY_GROUP_KIND, name, action, changes };

  // the versions a document adds reference what the workspace may use, as a version published in the console does
  const { referenceProblems } = await import('../otoroshi/usable.js');
  for (const v of added) {
    const problems = await referenceProblems(ws.id, v.content, { label: `${label} v${v.number}` });
    if (problems.length) throw badRequest(problems.map((p) => p.message).join('; '), { errors: problems });
  }
  let g = row;
  if (!g) g = await groups.createGroup(ctx, ws.id, { name, description: String(spec.description || ''), plugins: plugins || [], id: doc.metadata?.id });
  else if (changes.some((c) => ['name', 'description', 'plugins'].includes(c))) g = await groups.updateGroup(ctx, g, { name, ...(spec.description !== undefined ? { description: String(spec.description) } : {}), ...(plugins ? { plugins } : {}) });
  const before = Math.max(0, ...existing.map((v) => v.number));
  for (const v of added) {
    await db`insert into policy_group_versions (id, group_id, number, plugins, comment, published_by)
      values (${newId('pgv')}, ${g.id}, ${v.number}, ${v.content}, ${v.comment}, ${ctx.user?.id || null})`;
    await audit(ctx, { action: 'policy_group.publish', workspaceId: ws.id, entityKind: 'policy_group', entityId: g.id, summary: `policy group ${name} v${v.number} published from a document` });
  }
  const latest = Math.max(before, ...added.map((v) => v.number));
  if (latest > before) await notifyBehind({ workspaceId: ws.id, label: 'policy group', name, number: latest, usage: await groups.groupUsage(ws.id, g.id), link: `/policy-groups/${g.id}` });
  let published = null;
  if (publishing) published = (await groups.publishGroup(ctx, await groups.getGroup(ws.id, g.id), { comment })).number;
  return { kind: POLICY_GROUP_KIND, name, id: g.id, action: done[action], ...(added.length ? { versions: added.map((v) => v.number) } : {}), ...(published ? { published } : {}) };
}

export async function applySharedResourceDocument(ctx, ws, doc, { publish = false, comment = 'apply', dryRun = false } = {}) {
  const { name, spec, versions } = checkDoc(SHARED_RESOURCE_KIND, doc);
  const row = await found('resources', ws.id, doc, name);
  const kind = spec.kind ?? row?.kind ?? 'authorization-server';
  if (!resources.RESOURCE_KINDS.includes(kind)) throw badRequest(`shared resource ${name}: spec.kind is one of ${resources.RESOURCE_KINDS.join(', ')}`);
  if (row && row.kind !== kind) throw badRequest(`shared resource ${name} is a ${row.kind}: a resource does not change kind`);
  const type = spec.type ?? row?.entity_type ?? null;
  if (kind === 'gateway-entity' && !type) throw badRequest(`shared entity ${name}: spec.type is its kind of entity, group/plural — security.otoroshi.io/auth-modules`);
  if (row && kind === 'gateway-entity' && row.entity_type !== type) throw badRequest(`shared entity ${name} is a ${row.entity_type}: it does not change kind`);
  if (spec.content !== undefined && !isObject(spec.content)) throw badRequest(`shared resource ${name}: spec.content is an object`);
  const label = `shared resource ${name}`;

  const existing = row ? (await db`select number, content from resource_versions where resource_id = ${row.id} order by number`) : [];
  // a secret left out takes the value of the version it is, else of the latest the installation has
  const latestKept = existing.at(-1)?.content ?? row?.draft;
  const wanted = versions.map((v) => {
    const had = existing.find((e) => e.number === v.number)?.content;
    return { number: v.number, content: resources.normalizeContent(kind, secretsOf(kind, isObject(v.content) ? v.content : {}, keep, had ?? latestKept)), comment: String(v.comment || '') };
  });
  const added = missingVersions(label, existing, wanted, (a, b) => diff(a.content, b.content).length === 0);
  const content = spec.content === undefined ? undefined : resources.normalizeContent(kind, secretsOf(kind, spec.content, keep, row?.draft ?? latestKept));

  const changes = [];
  if (row && row.name !== name) changes.push('name');
  if (row && spec.description !== undefined && String(spec.description) !== (row.description || '')) changes.push('description');
  if (row && content && diff(row.draft || {}, content).length) changes.push('content');
  for (const v of added) changes.push(`versions[${v.number}]: added`);
  const all = [...existing, ...added].sort((a, b) => a.number - b.number);
  const draft = content ?? row?.draft;
  const publishing = publish && !!draft && (!all.length || diff(all.at(-1).content, draft).length > 0);
  if (publishing) changes.push(`versions[${(all.at(-1)?.number || 0) + 1}]: published from the draft`);
  const action = actionOf(!row, changes);
  if (dryRun) return { kind: SHARED_RESOURCE_KIND, name, action, changes };

  if (kind === 'gateway-entity' && (added.length || !row)) await resources.requireCreatable(ws.id, type);
  for (const v of added) resources.checkContent(kind, v.content);
  let r = row;
  if (!r) r = await resources.createResource(ctx, ws.id, { name, description: String(spec.description || ''), kind, type, content: content || {}, id: doc.metadata?.id });
  else if (changes.some((c) => ['name', 'description', 'content'].includes(c))) r = await resources.updateResource(ctx, r, { name, ...(spec.description !== undefined ? { description: String(spec.description) } : {}), ...(content ? { content } : {}) });
  const before = Math.max(0, ...existing.map((v) => v.number));
  for (const v of added) {
    await db`insert into resource_versions (id, resource_id, number, content, comment, published_by)
      values (${newId('resv')}, ${r.id}, ${v.number}, ${v.content}, ${v.comment}, ${ctx.user?.id || null})`;
    await audit(ctx, { action: 'resource.publish', workspaceId: ws.id, entityKind: 'resource', entityId: r.id, summary: `${kind === 'gateway-entity' ? 'shared entity' : 'resource'} ${name} v${v.number} published from a document` });
  }
  const latest = Math.max(before, ...added.map((v) => v.number));
  if (latest > before) {
    // a shared entity is on the gateway at its latest version; the apis behind an authorization server are told
    if (kind === 'gateway-entity') await resources.writeLatest(r.id, latest);
    else await notifyBehind({ workspaceId: ws.id, label: 'shared resource', name, number: latest, usage: await resources.resourceUsage(ws.id, r.id), link: `/shared-resources/${r.id}` });
  }
  let published = null;
  if (publishing) published = (await resources.publishResource(ctx, await resources.getResource(ws.id, r.id), { comment })).number;
  return { kind: SHARED_RESOURCE_KIND, name, id: r.id, action: done[action], ...(added.length ? { versions: added.map((v) => v.number) } : {}), ...(published ? { published } : {}) };
}

// the source of a dictionary as a document says it: a header left out given masked, which keeps the value the
// installation has
function sourceOf(source) {
  if (!isObject(source)) return source;
  if (!isObject(source.headers)) return source;
  return { ...source, headers: Object.fromEntries(Object.entries(source.headers).map(([k, v]) => [k, isMarked(v) ? '••••••' : v])) };
}
// what a source is, its secrets aside
const comparableSource = (s) => (s?.kind === 'url' ? { kind: 'url', url: s.url, everySeconds: s.everySeconds ?? 300, pointer: s.pointer || '', headers: Object.keys(s.headers || {}).sort() } : { kind: 'static' });

export async function applyDictionaryDocument(ctx, ws, doc, { dryRun = false } = {}) {
  const { name, spec } = checkDoc(DICTIONARY_KIND, doc);
  if (spec.versions !== undefined) throw badRequest(`dictionary ${name}: a dictionary has no versions`);
  const row = await found('dictionaries', ws.id, doc, name);
  if (row && row.name !== name) throw badRequest(`dictionary ${row.name}: a dictionary is not renamed — the expressions read it by its name`);
  const source = spec.source === undefined ? undefined : sourceOf(spec.source);
  const staticSource = (source ?? row?.source ?? { kind: 'static' }).kind !== 'url';
  const entries = spec.entries === undefined || !staticSource ? undefined : dictionaries.normalizeEntries(spec.entries);
  const changes = [];
  if (row && spec.description !== undefined && String(spec.description) !== (row.description || '')) changes.push('description');
  if (row && source !== undefined) {
    if (diff(comparableSource(row.source), comparableSource({ everySeconds: 300, ...source })).length) changes.push('source');
    else if (Object.values(source.headers || {}).some((v) => !String(v).includes('••'))) changes.push('source.headers');
  }
  if (row && entries && diff(row.entries || {}, entries).length) changes.push('entries');
  const action = actionOf(!row, changes);
  if (dryRun) return { kind: DICTIONARY_KIND, name, action, changes };
  let d = row;
  if (!d) d = await dictionaries.createDictionary(ctx, ws.id, { id: doc.metadata?.id, name, description: String(spec.description || ''), source: source || { kind: 'static' }, entries: entries || {} });
  else if (changes.length)
    d = await dictionaries.updateDictionary(ctx, d, { ...(spec.description !== undefined ? { description: String(spec.description) } : {}), ...(source !== undefined ? { source } : {}), ...(entries ? { entries } : {}) });
  return { kind: DICTIONARY_KIND, name, id: d.id, action: done[action] };
}

// one document of these kinds, by its kind
export function applyCompositionDocument(ctx, ws, doc, opts = {}) {
  if (doc?.kind === POLICY_GROUP_KIND) return applyPolicyGroupDocument(ctx, ws, doc, opts);
  if (doc?.kind === SHARED_RESOURCE_KIND) return applySharedResourceDocument(ctx, ws, doc, opts);
  if (doc?.kind === DICTIONARY_KIND) return applyDictionaryDocument(ctx, ws, doc, opts);
  throw badRequest(`not a kind of composition: ${doc?.kind}`);
}
