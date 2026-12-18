// The declarative documents of a workspace, beside the Api and the Portal ones:
//  - kind Workspace: its name, its description, the domains of its APIs, the settings of its portal — its categories,
//    their truth — and its teams of the console (their name and their description: their members stay a gesture of
//    the console, a document gives no rights), and the permission of scripts on its portal: allowed only with the
//    warning acknowledged, by an administrator — a remote catalog may only take it back;
//  - kind Announcement: an announcement of an API, by its name, its subscribers told only when it asks (notify),
//    once, when it appears.
// Nothing is removed because a document no longer lists it: a team, an announcement stay.

import { db } from '../db/index.js';
import { badRequest, forbidden } from '../http/router.js';
import { diff } from './diff.js';
import * as identity from './identity.js';
import { checkJoiningEndpoints, normalizeJoining } from './joining.js';
import { scriptsOf, setScripts } from './portal-design.js';
import { createAnnouncement, updateAnnouncement } from './announcements.js';
import { checkValues } from './metadata.js';

export const API_VERSION = 'otoroshi-apim.io/v1';
export const WORKSPACE_KIND = 'Workspace';
export const ANNOUNCEMENT_KIND = 'Announcement';

// the settings of the portal a document holds; its identity provider (a secret), its design and the legacy texts not
export const PORTAL_KEYS = ['languages', 'defaultLanguage', 'selfSignup', 'joining', 'discovery', 'categories', 'usageHistoryDays', 'aiSpend', 'maintenance'];
const NAME = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/;
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));

// ---------------------------------------------------------------- Workspace

const consoleTeams = (workspaceId) => identity.listTeams(workspaceId, null, { side: 'console' });

export async function workspaceDocument(ws) {
  const teams = (await consoleTeams(ws.id)).filter((t) => !t.personal);
  return {
    apiVersion: API_VERSION,
    kind: WORKSPACE_KIND,
    metadata: { name: ws.slug },
    spec: {
      name: ws.name,
      description: ws.description || '',
      ...(ws.api_domains?.length ? { apiDomains: ws.api_domains } : {}),
      // the time zone of its reports
      ...(ws.timezone ? { timezone: ws.timezone } : {}),
      ...(Object.keys(ws.metadata || {}).length ? { metadata: ws.metadata } : {}),
      teams: teams.map((t) => ({ name: t.name, ...(t.description ? { description: t.description } : {}) })),
      portal: { ...pick(ws.portal, PORTAL_KEYS), scripts: { allowed: scriptsOf(ws).enabled } },
    },
  };
}

function checkWorkspaceDoc(doc, slug) {
  if (doc?.kind !== WORKSPACE_KIND) throw badRequest(`expected kind ${WORKSPACE_KIND}`);
  if (!doc.metadata?.name) throw badRequest('a Workspace document names its workspace: metadata.name, its slug');
  if (slug && doc.metadata.name !== slug) throw badRequest(`this document is the workspace ${doc.metadata.name}, not ${slug}`);
  const spec = isObject(doc.spec) ? doc.spec : {};
  if (spec.teams !== undefined && !Array.isArray(spec.teams)) throw badRequest('spec.teams is a list of teams: { name, description }');
  for (const [i, t] of (spec.teams || []).entries()) if (!String(t?.name || '').trim()) throw badRequest(`team #${i + 1}: give it a name`);
  const names = (spec.teams || []).map((t) => String(t.name).trim().toLowerCase());
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw badRequest(`two teams of the document are named ${twice}`);
  if (spec.portal !== undefined && !isObject(spec.portal)) throw badRequest('spec.portal is the settings of its portal');
  const unknown = Object.keys(spec.portal || {}).filter((k) => ![...PORTAL_KEYS, 'scripts'].includes(k));
  if (unknown.length) throw badRequest(`spec.portal: ${unknown.join(', ')} — not a setting a document holds (${[...PORTAL_KEYS, 'scripts'].join(', ')})`);
  return spec;
}

// a Workspace document whose workspace does not exist yet: made by an administrator of the installation
export async function createFromDocument(ctx, doc) {
  const spec = checkWorkspaceDoc(doc);
  identity.requireAdmin(ctx);
  // what would refuse it once made, refused before
  const scripts = spec.portal?.scripts;
  if ((scripts === true || scripts?.allowed === true) && scripts?.acknowledge !== true)
    throw badRequest('spec.portal.scripts: a script runs in the session of every consumer — allow it with acknowledge: true', { path: 'spec.portal.scripts' });
  return identity.createWorkspace(ctx, { name: spec.name || doc.metadata.name, slug: doc.metadata.name, description: spec.description || '' });
}

// applied: what it says written, the rest kept. `fromCatalog`: a remote catalog applies it — it may not allow scripts
export async function applyWorkspaceDocument(ctx, ws, doc, { fromCatalog = false, dryRun = false } = {}) {
  const spec = checkWorkspaceDoc(doc, ws.slug);
  const before = await workspaceDocument(ws);
  const warnings = [];
  const scripts = spec.portal?.scripts;
  if (scripts !== undefined && !isObject(scripts) && typeof scripts !== 'boolean') throw badRequest('spec.portal.scripts is { allowed, acknowledge }');
  const allowed = isObject(scripts) ? scripts.allowed : scripts;
  const allowing = allowed === true && !scriptsOf(ws).enabled;
  if (allowing && fromCatalog) warnings.push('a remote catalog does not allow scripts on the portal: an administrator does, from the console or the command line — left as it is');
  else if (allowing && !(isObject(scripts) && scripts.acknowledge === true))
    throw badRequest('spec.portal.scripts: a script runs in the session of every consumer — allow it with acknowledge: true', { path: 'spec.portal.scripts' });
  if (dryRun) return { before, warnings };

  // its identity and the settings of its portal
  const patch = {};
  if (spec.name !== undefined) patch.name = String(spec.name);
  if (spec.description !== undefined) patch.description = String(spec.description);
  if (spec.apiDomains !== undefined) patch.api_domains = spec.apiDomains;
  if (spec.timezone !== undefined) patch.timezone = spec.timezone;
  if (spec.metadata !== undefined) patch.metadata = await checkValues(ws.id, 'workspace', spec.metadata);
  const portal = pick(spec.portal, PORTAL_KEYS);
  if (portal.joining !== undefined) {
    portal.joining = normalizeJoining(portal.joining);
    await checkJoiningEndpoints(ws.id, portal.joining);
  }
  if (Object.keys(portal).length) patch.portal = portal;
  let current = ws;
  if (Object.keys(patch).length) current = await identity.updateWorkspace(ctx, ws, patch);

  // its teams of the console, by name: made, or their description written; never removed
  const teams = { created: [], updated: [] };
  const existing = await consoleTeams(ws.id);
  for (const t of spec.teams || []) {
    const name = String(t.name).trim();
    const found = existing.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!found) {
      await identity.createTeam(ctx, ws.id, { name, description: String(t.description || ''), ownerId: ctx.user?.id || null, side: 'console' });
      teams.created.push(name);
    } else if (t.description !== undefined && String(t.description) !== (found.description || '')) {
      await identity.updateTeam(ctx, found, { description: String(t.description) });
      teams.updated.push(name);
    }
  }

  // scripts: allowed by an administrator, the warning acknowledged; taken back by anyone who applies it
  if (allowing && !fromCatalog) {
    if (ctx.role !== 'admin' && !ctx.user?.is_admin) throw forbidden('the administrators of the workspace allow scripts on its portal');
    current = { ...current, portal: { ...current.portal, scripts: await setScripts(ctx, current, { enabled: true, acknowledge: true }) } };
  } else if (allowed === false && scriptsOf(current).enabled) {
    current = { ...current, portal: { ...current.portal, scripts: await setScripts({ ...ctx, role: 'admin' }, current, { enabled: false }) } };
  }
  const after = await workspaceDocument((await db`select * from workspaces where id = ${ws.id}`)[0]);
  return { action: diff(before, after).length ? 'updated' : 'unchanged', teams, warnings };
}

// ---------------------------------------------------------------- Announcement

export async function announcementDocuments(ws, apiSlug = null) {
  const rows = await db`select id, api_slug, name, title, body from api_announcements
    where workspace_id = ${ws.id} and (${apiSlug}::text is null or api_slug = ${apiSlug}) order by created_at, id`;
  return rows.map((r) => ({
    apiVersion: API_VERSION,
    kind: ANNOUNCEMENT_KIND,
    // one written in the console has no name: its id names it, found again by it
    metadata: { name: r.name || r.id },
    spec: { api: r.api_slug, title: r.title, body: r.body },
  }));
}

function checkAnnouncementDoc(doc) {
  if (doc?.kind !== ANNOUNCEMENT_KIND) throw badRequest(`expected kind ${ANNOUNCEMENT_KIND}`);
  const name = String(doc.metadata?.name || '');
  if (!NAME.test(name) && !/^ann_[0-9a-z-]+$/i.test(name)) throw badRequest(`an announcement is named by lowercase letters, digits and dashes (metadata.name) — not ${name || 'nothing'}`);
  const spec = isObject(doc.spec) ? doc.spec : {};
  if (!spec.api) throw badRequest(`announcement ${name}: spec.api is the slug of its api`);
  if (isObject(spec.body)) throw badRequest(`announcement ${name}: its body is a file — the client that holds the file inlines it (apim apply, a remote catalog do)`);
  return { name, spec };
}

// by its name — or its id, or the title of one written in the console —, for its api: made (its subscribers told when
// it says notify), or corrected in place, nobody told again
export async function applyAnnouncementDocument(ctx, ws, doc, { checkManage = false, dryRun = false } = {}) {
  const { name, spec } = checkAnnouncementDoc(doc);
  const { getApi, requireManageApi } = await import('./apis.js');
  const api = await getApi(ws.id, String(spec.api));
  if (checkManage) await requireManageApi(ctx, api);
  // by its name, or its id; else one written in the console with its title, which it takes over — not made twice
  const found = (
    await db`select * from api_announcements where workspace_id = ${ws.id} and api_slug = ${api.slug}
      and (name = ${name} or id = ${name} or (name is null and title = ${String(spec.title ?? '')}))
      order by (name = ${name} or id = ${name}) desc nulls last limit 1`
  )[0];
  const title = String(spec.title ?? found?.title ?? '');
  const body = String(spec.body ?? found?.body ?? '');
  if (!found) {
    if (dryRun) return { action: 'create', name, api: api.slug };
    const made = await createAnnouncement(ctx, api, { title, body, notify: spec.notify === true });
    await db`update api_announcements set name = ${NAME.test(name) ? name : null} where id = ${made.id}`;
    return { action: 'created', name, api: api.slug, id: made.id, told: made.told || 0 };
  }
  const changed = found.title !== title || found.body !== body;
  if (dryRun) return { action: changed ? 'update' : 'unchanged', name, api: api.slug, id: found.id };
  if (changed) await updateAnnouncement(ctx, api, found, { title, body });
  if (!found.name && NAME.test(name)) await db`update api_announcements set name = ${name} where id = ${found.id}`;
  return { action: changed ? 'updated' : 'unchanged', name, api: api.slug, id: found.id };
}

// what applying a Workspace document would change, said by the paths it states (a remote catalog previews it)
export async function workspaceChanges(ws, doc, { fromCatalog = false } = {}) {
  const spec = checkWorkspaceDoc(doc, ws.slug);
  const { normalizeCategories } = await import('./discovery.js');
  const now = (await workspaceDocument(ws)).spec;
  const changes = [];
  const differs = (a, b) => diff(a ?? null, b ?? null).length > 0;
  for (const [k, empty] of [['name', ''], ['description', ''], ['apiDomains', []], ['metadata', {}], ['timezone', null]]) if (spec[k] !== undefined && differs(spec[k], now[k] ?? empty)) changes.push(k);
  for (const t of spec.teams || []) {
    const found = now.teams.find((x) => x.name.toLowerCase() === String(t.name).trim().toLowerCase());
    if (!found) changes.push(`teams[${t.name}]: created`);
    else if (t.description !== undefined && String(t.description) !== (found.description || '')) changes.push(`teams[${t.name}].description`);
  }
  for (const k of PORTAL_KEYS) {
    if (spec.portal?.[k] === undefined) continue;
    const wanted = k === 'categories' ? normalizeCategories(spec.portal[k]) : k === 'joining' ? normalizeJoining(spec.portal[k]) : spec.portal[k];
    if (differs(wanted, now.portal[k])) changes.push(`portal.${k}`);
  }
  const scripts = spec.portal?.scripts;
  const allowed = scripts && typeof scripts === 'object' ? scripts.allowed : scripts;
  const warnings = [];
  if (allowed === false && now.portal.scripts.allowed) changes.push('portal.scripts: forbidden');
  if (allowed === true && !now.portal.scripts.allowed) {
    if (fromCatalog) warnings.push('a remote catalog does not allow scripts on the portal: an administrator does');
    else changes.push('portal.scripts: allowed');
  }
  return { changes, warnings };
}
