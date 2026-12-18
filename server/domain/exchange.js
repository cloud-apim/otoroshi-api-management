// Full export, re-importable elsewhere. The declarative unit is the API-version
// (a version is an api): one document per api, carrying its plans, with the documentation pages
// beside it and its snapshot history.

import { identityTexts } from './api-identity.js';
import { db, newId, slugify } from '../db/index.js';
import { badRequest, forbidden } from '../http/router.js';
import { isTeamMember } from './identity.js';
import { audit } from './audit.js';
import { normalizeDraft } from './model.js';
import { refsToIds, refsToNames } from './references.js';
export { inlinePageFiles } from './page-files.js';

// the export of a workspace, whole: server/domain/workspace-exchange.js
export { EXPORT_KIND, exportWorkspace, importWorkspace } from './workspace-exchange.js';

// ---------------------------------------------------------------- declarative documents
// The declarative unit is the api-version: one document carries the api and its plans, with its
// documentation pages beside them. `apim get api -o yaml` and `apim apply -f` round-trip it.

export const API_KIND = 'Api';
export const API_VERSION = 'otoroshi-apim.io/v1';

// what identifies a document: its name (the slug) and its version, in `spec.version` — as a resource
// of Kubernetes, whose metadata cannot carry it — or, the first form of the format, `metadata.version`
export function docKey(doc) {
  const slug = doc?.metadata?.name;
  const inSpec = doc?.spec?.version;
  const inMeta = doc?.metadata?.version;
  if (inSpec && inMeta && String(inSpec) !== String(inMeta)) throw badRequest(`${slug}: spec.version (${inSpec}) and metadata.version (${inMeta}) differ`);
  return { slug, version: String(inSpec || inMeta || '1.0.0') };
}

export async function apiDocument(api) {
  const pages = await db`select slug, position, title, content from api_doc_pages where api_id = ${api.id} order by position`;
  const team = api.team_id ? (await db`select id, name from teams where id = ${api.team_id}`)[0] : null;
  return {
    apiVersion: API_VERSION,
    kind: API_KIND,
    metadata: { workspace: (await db`select slug from workspaces where id = ${api.workspace_id}`)[0]?.slug, name: api.slug, id: api.id },
    spec: {
      version: api.version,
      // a text, or a text per language
      ...identityTexts(api),
      // an url, or an image kept by the installation (by its digest: a file beside the document moves it elsewhere)
      ...(api.image ? { image: api.image.url || { hash: api.image.hash, contentType: api.image.contentType } } : {}),
      team: team?.name || null,
      tags: api.tags,
      // where it stands in the catalogue, across its versions — set at once, not published
      ...((api.categories || []).length || api.featured ? { catalogue: { categories: api.categories || [], featured: !!api.featured } } : {}),
      visibility: api.visibility,
      acl: api.acl,
      // the policy groups and the shared resources it pins, by name: the document moves between installations
      draft: await refsToNames(normalizeDraft(api.draft)),
      pages: pages.map((p) => ({ slug: p.slug, position: p.position, title: p.title, content: p.content })),
    },
  };
}

// The same API-version as a resource Api of the Kubernetes controller: the spec of the document, the
// workspace in its annotation, the namespace named after the workspace unless another is given. Its
// name is the slug — with the version when the workspace holds several versions of the API, the slug
// then in its spec. The controller reads it back as this document (server/kube/controller.js).
export async function kubernetesResource(api, { namespace = null } = {}) {
  const doc = await apiDocument(api);
  const { workspace, name: slug } = doc.metadata;
  const versions = (await db`select count(*)::int as n from apis where workspace_id = ${api.workspace_id} and slug = ${api.slug}`)[0].n;
  const name = versions > 1 ? `${slug}-${String(api.version).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}` : slug;
  const group = API_VERSION.split('/')[0];
  return {
    apiVersion: API_VERSION,
    kind: API_KIND,
    metadata: { name, namespace: namespace || workspace, annotations: { [`${group}/workspace`]: workspace } },
    spec: { ...(name !== slug ? { slug } : {}), ...doc.spec },
  };
}

// upsert by (workspace, slug, version). Writes the draft: publishing and deploying stay explicit
// acts, unless the caller asks for them (the GitOps gesture). A document that lists its pages is
// their truth: a page it no longer lists is deleted; a document without pages leaves them alone.
export async function applyApiDocument(ctx, ws, doc, { managedBy = null, checkManage = false } = {}) {
  if (doc?.kind !== API_KIND) throw badRequest(`expected kind ${API_KIND}`);
  const { slug, version } = docKey(doc);
  if (!slug) throw badRequest('metadata.name is required');
  const spec = doc.spec || {};
  for (const page of spec.pages || [])
    for (const [lang, c] of Object.entries(page.content || {}))
      if (c && typeof c === 'object') throw badRequest(`page ${page.slug}: its content in ${lang} is a file — the client that holds the file inlines it (apim apply, a remote catalog do)`);
  if (spec.image?.file) throw badRequest(`its image is a file (${spec.image.file}) — the client that holds the file inlines it (apim apply, a remote catalog do)`);
  let teamId = null;
  if (spec.team) {
    const t = (await db`select id from teams where workspace_id = ${ws.id} and (id = ${spec.team} or name = ${spec.team})`)[0];
    if (!t) throw badRequest(`unknown team ${spec.team}`);
    teamId = t.id;
  }
  const draft = spec.draft ? normalizeDraft(await refsToIds(ws.id, spec.draft)) : null;
  const { createApi, updateApi, createPage, updatePage, deletePage, requireManageApi } = await import('./apis.js');
  const existing = (await db`select * from apis where workspace_id = ${ws.id} and slug = ${slug} and version = ${version}`)[0];
  let api;
  let action;
  if (!existing) {
    // as from the console: a producer creates apis for the teams it belongs to
    if (checkManage && teamId && ctx.role === 'producer' && !(await isTeamMember(teamId, ctx.user.id))) throw forbidden(`you are not a member of the team ${spec.team}`);
    api = await createApi(ctx, ws.id, {
      name: spec.name || slug,
      slug,
      version,
      description: spec.description || '',
      image: spec.image,
      team_id: teamId,
      tags: spec.tags || [],
      visibility: spec.visibility || 'public',
      acl: spec.acl || [],
      draft: draft || normalizeDraft({}),
      managed_by: managedBy,
      pages: [],
    });
    action = 'created';
  } else {
    if (checkManage) await requireManageApi(ctx, existing);
    if (existing.managed_by && managedBy && existing.managed_by !== managedBy)
      throw badRequest(`this api is managed by ${existing.managed_by}, not ${managedBy}`);
    api = await updateApi(ctx, existing, {
      // what the document does not say is kept: the texts by language with the name
      name: spec.name,
      description: spec.description,
      image: spec.image === undefined ? undefined : spec.image,
      tags: spec.tags ?? existing.tags,
      visibility: spec.visibility ?? existing.visibility,
      acl: spec.acl ?? existing.acl,
      team_id: spec.team !== undefined ? teamId : existing.team_id,
      draft: draft || existing.draft,
      force: true,
    });
    if (managedBy !== existing.managed_by) await db`update apis set managed_by = ${managedBy} where id = ${api.id}`;
    action = 'updated';
  }
  // where it stands in the catalogue: live, as from the console — its categories declared by the workspace first
  if (spec.catalogue !== undefined) {
    if (!spec.catalogue || typeof spec.catalogue !== 'object' || Array.isArray(spec.catalogue)) throw badRequest(`${slug}: spec.catalogue is { categories, featured }`);
    const { setPlacement } = await import('./discovery.js');
    const now = (await db`select categories, featured from apis where id = ${api.id}`)[0];
    const wanted = { categories: spec.catalogue.categories ?? now.categories ?? [], featured: spec.catalogue.featured ?? !!now.featured };
    if (JSON.stringify([...wanted.categories].sort()) !== JSON.stringify([...(now.categories || [])].sort()) || !!wanted.featured !== !!now.featured)
      await setPlacement(ctx, { ...api, categories: now.categories, featured: now.featured }, wanted);
  }
  if (Array.isArray(spec.pages)) {
    const listed = new Set();
    for (const p of spec.pages) {
      const pageSlug = slugify(p.slug || p.title?.en || Object.values(p.title || {})[0] || 'page');
      listed.add(pageSlug);
      const cur = (await db`select * from api_doc_pages where api_id = ${api.id} and slug = ${pageSlug}`)[0];
      if (cur) await updatePage(ctx, api, cur, { ...p, slug: pageSlug });
      else await createPage(ctx, api, { ...p, slug: pageSlug }, { silent: true });
    }
    for (const gone of await db`select * from api_doc_pages where api_id = ${api.id}`) if (!listed.has(gone.slug)) await deletePage(ctx, api, gone);
  }
  return { action, api: { id: api.id, slug: api.slug, version: api.version } };
}
