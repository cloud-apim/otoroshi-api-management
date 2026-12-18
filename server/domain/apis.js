// APIs: one per version. Three objects with three lifetimes:
//  - the draft (the api row, its draft document and its documentation pages) — the only editable thing
//  - the snapshots, immutable and append-only — what gets projected
//  - the deployment state, which references a snapshot (see deployments.js)

import { db, newId, slugify } from '../db/index.js';
import { badRequest, conflict, forbidden, notFound } from '../http/router.js';
import { audit } from './audit.js';
import { notifyApiTeam, notifySubscribers } from './notifications.js';
import { diff } from './diff.js';
import { API_TYPES, defaultDraft, defaultPlan, domainAllowed, normalizeDraft, SERVED_STATUSES, suggestDomain, validateDraft, VISIBILITIES } from './model.js';
import { isTeamMember, requireConsoleTeam } from './identity.js';
import { resolveGroups } from './policyGroups.js';
import { resolveResources } from './resources.js';
import { threatWarnings } from '../otoroshi/threats.js';
import { TYPES, typeAvailable, typeWarnings } from '../otoroshi/api-types.js';
import { checkValues, listFields, validateValues } from './metadata.js';
import { hasTranslations, identityTexts, normalizeImage, portalLanguage, splitText } from './api-identity.js';

export function apiSummary(row) {
  if (!row) return null;
  const { draft, ...rest } = row;
  return rest;
}

export async function listApis(workspaceId, { q, teamId, lifecycle, type } = {}) {
  const like = q ? `%${q.toLowerCase()}%` : null;
  return db`select a.id, a.workspace_id, a.team_id, a.slug, a.name, a.version, a.description, a.tags, a.visibility, a.acl,
      a.lifecycle, a.previous_version_id, a.managed_by, a.categories, a.featured, a.created_at, a.updated_at, a.draft_updated_at, a.image, a.translations,
      t.name as team_name,
      (select max(number) from api_snapshots s where s.api_id = a.id) as last_snapshot,
      (select jsonb_build_object('status', d.status, 'snapshot_id', d.snapshot_id, 'action', d.action, 'at', d.finished_at)
         from api_deployments d where d.api_id = a.id order by d.requested_at desc limit 1) as deployment,
      a.draft->'entrypoint' as entrypoint,
      coalesce(a.draft->>'type', 'http') as type,
      jsonb_array_length(a.draft->'plans') as plans_count,
      (select count(*)::int from subscriptions s where s.api_id = a.id and s.status = 'active') as active_subscriptions,
      (select count(*)::int from subscriptions s where s.api_id = a.id and s.status = 'pending') as pending_subscriptions
    from apis a left join teams t on t.id = a.team_id
    where a.workspace_id = ${workspaceId}
      and (${like}::text is null or lower(a.name) like ${like} or lower(a.description) like ${like} or a.tags::text ilike ${like} or a.translations::text ilike ${like})
      and (${teamId || null}::text is null or a.team_id = ${teamId || null})
      and (${lifecycle || null}::text is null or a.lifecycle = ${lifecycle || null})
      and (${type || null}::text is null or coalesce(a.draft->>'type', 'http') = ${type || null})
    order by a.name, a.version`;
}

export async function getApi(workspaceId, idOrSlug) {
  const rows = await db`select * from apis where workspace_id = ${workspaceId} and (id = ${idOrSlug} or slug = ${idOrSlug})
    order by created_at desc limit 1`;
  if (!rows[0]) throw notFound('api not found');
  return rows[0];
}

export async function canManageApi(ctx, api) {
  if (ctx.user?.is_admin || ctx.role === 'admin') return true;
  if (ctx.role !== 'producer') return false;
  if (!api.team_id) return true;
  return isTeamMember(api.team_id, ctx.user.id);
}

export async function requireManageApi(ctx, api) {
  if (!(await canManageApi(ctx, api))) throw forbidden('you cannot manage this api');
}

// the domains the APIs of a workspace may be served on (Workspace settings › General); none, any
async function apiDomainsOf(workspaceId) {
  return (await db`select api_domains from workspaces where id = ${workspaceId}`)[0]?.api_domains || [];
}

const notAllowed = (domain, patterns) => `${domain} is not a domain of this workspace: its APIs are served on ${patterns.join(', ')}`;

async function requireAllowedDomain(workspaceId, domain) {
  const patterns = await apiDomainsOf(workspaceId);
  if (!domainAllowed(patterns, domain)) throw badRequest(notAllowed(domain, patterns), { path: 'entrypoint.domain', allowed: patterns });
}

// the name and the description given — a text, or a text per language — to the reference and the translations
async function identityOf(workspaceId, input, current = {}) {
  const lang = await portalLanguage(workspaceId);
  const translations = { ...(current.translations || {}) };
  const out = {};
  for (const k of ['name', 'description']) {
    if (input[k] === undefined) continue;
    const { text, byLang } = splitText(input[k], lang, `the ${k} of the api`);
    out[k] = text;
    if (Object.keys(byLang).length) translations[k] = byLang;
    else delete translations[k];
  }
  return { ...out, translations };
}

export async function createApi(ctx, workspaceId, input) {
  const texts = await identityOf(workspaceId, { name: input.name ?? '', description: input.description ?? '' });
  const name = texts.name;
  if (!name) throw badRequest('name is required');
  const image = (await normalizeImage(workspaceId, input.image)) ?? null;
  const version = (input.version || '1.0.0').trim();
  const slug = slugify(input.slug || name);
  const exists = await db`select 1 from apis where workspace_id = ${workspaceId} and slug = ${slug} and version = ${version}`;
  if (exists.length) throw conflict(`api ${slug} ${version} already exists`);
  // the versions of an api keep one team: a new one takes theirs
  const siblings = await versionsTeam(workspaceId, slug);
  let teamId = input.team_id || null;
  if (siblings.exists) {
    if (input.team_id && input.team_id !== siblings.team_id) {
      const owner = siblings.team_id ? (await db`select name from teams where id = ${siblings.team_id}`)[0]?.name : null;
      throw badRequest(`the versions of an API keep one team: ${slug} is ${owner ? `owned by ${owner}` : 'of no team'} — create the version for it, then give the API, every version with it, to another team`, { path: 'team_id' });
    }
    teamId = siblings.team_id;
  }
  await requireConsoleTeam(workspaceId, teamId);
  // its type, chosen now: one the gateway serves — a draft given (a document, an adoption) is only
  // warned, the extension may come after it
  const type = input.draft ? normalizeDraft(input.draft).type : input.type || 'http';
  if (!API_TYPES.includes(type)) throw badRequest(`unknown type of api ${type}: ${API_TYPES.join(', ')}`, { path: 'type' });
  if (!input.draft && (await typeAvailable(type)) === false) throw badRequest(`the gateway has no ${TYPES[type].extension}: it cannot serve an api of the type ${TYPES[type].label}`, { path: 'type' });
  const draft = normalizeDraft(
    input.draft ||
      defaultDraft({
        type,
        domain: input.domain || suggestDomain(await apiDomainsOf(workspaceId), slug),
        contextPath: input.contextPath ?? `/`,
      })
  );
  await requireAllowedDomain(workspaceId, draft.entrypoint.domain);
  if (!input.draft && input.withDefaultPlan !== false) {
    draft.plans.push(defaultPlan({ name: 'Default', status: 'published', auth: { kind: 'apikey' } }));
  }
  if (input.visibility && !VISIBILITIES.includes(input.visibility)) throw badRequest('invalid visibility');
  const id = input.id || newId('api');
  const rows = await db`insert into apis (id, workspace_id, team_id, slug, name, version, description, tags, visibility, acl,
      previous_version_id, draft, draft_updated_by, managed_by, metadata, image, translations)
    values (${id}, ${workspaceId}, ${teamId}, ${slug}, ${name}, ${version}, ${texts.description},
      ${input.tags || []}, ${input.visibility || 'public'}, ${input.acl || []}, ${input.previous_version_id || null},
      ${draft}, ${ctx.user?.id || null}, ${input.managed_by || null}, ${input.metadata || {}}, ${image}, ${texts.translations}) returning *`;
  await audit(ctx, { action: 'api.create', workspaceId, entityKind: 'api', entityId: id, summary: `api ${name} ${version} created` });
  if (input.pages?.length) {
    for (const p of input.pages) await createPage(ctx, rows[0], p, { silent: true });
  } else if (!input.draft) {
    await createPage(ctx, rows[0], {
      slug: 'getting-started',
      title: { en: 'Getting started', fr: 'Démarrage' },
      content: {
        en: `# ${name}\n\nWelcome to the ${name} API.\n\n## Authentication\n\nSubscribe to a plan from an application to get your credentials, then call the API with them.\n`,
        fr: `# ${name}\n\nBienvenue sur l'API ${name}.\n\n## Authentification\n\nSouscrivez à un plan depuis une application pour obtenir vos identifiants, puis appelez l'API avec.\n`,
      },
    }, { silent: true });
  }
  return rows[0];
}

const IDENTITY_FIELDS = ['tags', 'visibility', 'acl', 'team_id', 'metadata'];

export async function updateApi(ctx, api, patch) {
  if (api.managed_by && !patch.force) throw conflict(`this api is managed by ${api.managed_by}: edit it at its source of truth`, { managed_by: api.managed_by });
  const next = { ...api };
  IDENTITY_FIELDS.forEach((k) => {
    if (patch[k] !== undefined) next[k] = patch[k];
  });
  // its name and its description, a text or a text per language; its image
  Object.assign(next, await identityOf(api.workspace_id, patch, api));
  if (!String(next.name || '').trim()) throw badRequest('name is required', { path: 'name' });
  if (patch.image !== undefined) next.image = await normalizeImage(api.workspace_id, patch.image);
  if (!VISIBILITIES.includes(next.visibility)) throw badRequest('invalid visibility');
  next.team_id = next.team_id || null;
  const moved = next.team_id !== (api.team_id || null);
  if (moved) await requireTeamChange(ctx, api, next.team_id);
  if (patch.metadata !== undefined) next.metadata = await checkValues(api.workspace_id, 'api', patch.metadata);
  if (patch.draft) next.draft = normalizeDraft(patch.draft);
  // the type of an api is chosen at its creation: another one is another api
  if (patch.draft && next.draft.type !== normalizeDraft(api.draft).type)
    throw badRequest(`the type of an api is chosen at its creation: ${api.name} ${api.version} is ${normalizeDraft(api.draft).type}, create another api for ${next.draft.type}`, { path: 'type' });
  // a domain changed is one of the workspace's; the one it had before the list was set is kept as is
  if (patch.draft && next.draft.entrypoint.domain !== normalizeDraft(api.draft).entrypoint.domain) await requireAllowedDomain(api.workspace_id, next.draft.entrypoint.domain);
  const rows = await db`update apis set name = ${next.name}, description = ${next.description}, tags = ${next.tags},
      image = ${next.image || null}, translations = ${next.translations || {}},
      visibility = ${next.visibility}, acl = ${next.acl}, team_id = ${next.team_id}, metadata = ${next.metadata},
      draft = ${next.draft}, draft_updated_at = now(), draft_updated_by = ${ctx.user?.id || null}, updated_at = now()
    where id = ${api.id} returning *`;
  await audit(ctx, {
    action: patch.draft ? 'api.draft.update' : 'api.update',
    workspaceId: api.workspace_id,
    entityKind: 'api',
    entityId: api.id,
    summary: patch.draft ? `draft of ${next.name} ${next.version} updated` : `api ${next.name} ${next.version} updated`,
    data: { changes: diff(draftView(api), draftView(rows[0])).slice(0, 50) },
  });
  if (moved) await apiMoved(ctx, rows[0], api.team_id || null, next.team_id);
  return rows[0];
}

// an administrator of the workspace — or the product itself, a catalog, the controller: no person
export const isWorkspaceAdmin = (ctx) => !ctx?.user || !!ctx.user.is_admin || ctx.role === 'admin';

// The versions of an api keep one team: the team of its most recent version, when it has one
export async function versionsTeam(workspaceId, slug) {
  const [v] = await db`select team_id from apis where workspace_id = ${workspaceId} and slug = ${slug} order by created_at desc limit 1`;
  return v ? { exists: true, team_id: v.team_id || null } : { exists: false, team_id: null };
}

// Changing the team of an api: a producer to one of their teams of the console — to another, they hand it over
// and its owners accept it (api-transfers.js) —; an administrator to any; to none, an administrator only: every
// producer of the workspace edits an api of no team
async function requireTeamChange(ctx, api, teamId) {
  if (!teamId) {
    if (!isWorkspaceAdmin(ctx)) throw forbidden('only an administrator of the workspace takes its team from an API: every producer of the workspace edits an API of no team');
    return null;
  }
  const team = await requireConsoleTeam(api.workspace_id, teamId);
  if (!isWorkspaceAdmin(ctx) && !(await isTeamMember(team.id, ctx.user.id)))
    throw forbidden(`you are not a member of ${team.name}: hand the API over to it instead, its owners accept it`);
  return team;
}

// what the person may do with the team of an api, for the console: the teams it may give it to at once, whether
// it may take its team away, the teams it may hand it over to
export async function teamChoices(ctx, api) {
  if (!(await canManageApi(ctx, api)) || api.managed_by) return { change: [], none: false, hand_over: [] };
  const teams = await db`select id, name from teams where workspace_id = ${api.workspace_id} and side = 'console' and id is distinct from ${api.team_id || null} order by lower(name)`;
  const admin = isWorkspaceAdmin(ctx);
  const mine = admin ? null : new Set((await db`select team_id from team_members where user_id = ${ctx.user.id}`).map((m) => m.team_id));
  return { change: admin ? teams : teams.filter((t) => mine.has(t.id)), none: admin && !!api.team_id, hand_over: teams };
}

// An api given to another team, or to none — changed, or handed over and accepted —, every version of it: the
// conversations about it and about its subscriptions go to the team that answers for it now — the
// administrators of the workspace when none does —, and the application of its test key with it; the requests
// to review follow by themselves, being the api's; a hand-over still waiting is void. Both sides are told
export async function apiMoved(ctx, api, fromId, toId, { accepted = false } = {}) {
  await db`update apis set team_id = ${toId}, updated_at = now() where workspace_id = ${api.workspace_id} and slug = ${api.slug} and team_id is distinct from ${toId}`;
  const versions = await db`select id, name, version, testers from apis where workspace_id = ${api.workspace_id} and slug = ${api.slug} order by created_at`;
  const ids = versions.map((v) => v.id);
  const teams = await db`select id, name from teams where id in ${db([fromId, toId].filter(Boolean).concat(['-']))}`;
  const from = teams.find((t) => t.id === fromId) || null;
  const to = teams.find((t) => t.id === toId) || null;
  const moved = await db`update conversations c set team_id = ${toId}, updated_at = now()
    from (select 'api' as kind, a.id, a.id as api_id from apis a where a.id in ${db(ids)}
          union all select 'subscription', s.id, s.api_id from subscriptions s where s.api_id in ${db(ids)}) subject
    where c.workspace_id = ${api.workspace_id} and c.subject_kind = subject.kind and c.subject_id = subject.id
    returning subject.api_id`;
  // the application of its test key is one of its team (a team takes no application of a name it has)
  const keyApps = versions.map((v) => v.testers?.key_application).filter(Boolean);
  const apps = toId && keyApps.length
    ? await db`update applications a set team_id = ${toId}, updated_at = now() where a.id in ${db(keyApps)} and a.team_id <> ${toId}
        and not exists (select 1 from applications b where b.team_id = ${toId} and lower(b.name) = lower(a.name)) returning a.id, a.name`
    : [];
  await db`update api_transfers set status = 'cancelled', decided_at = now() where workspace_id = ${api.workspace_id} and slug = ${api.slug} and status = 'pending'`;
  const count = (id) => moved.filter((m) => m.api_id === id).length;
  for (const v of versions)
    await audit(ctx, {
      action: 'api.move',
      workspaceId: api.workspace_id,
      entityKind: 'api',
      entityId: v.id,
      summary: `api ${v.name} ${v.version} ${accepted ? 'handed over' : 'moved'} from ${from?.name || 'no team'} to ${to?.name || 'no team'}${count(v.id) ? `, with ${count(v.id)} conversation(s)` : ''}`,
      data: { from: from && { id: from.id, name: from.name }, to: to && { id: to.id, name: to.name }, accepted, conversations: count(v.id), applications: apps.filter((a) => a.id === v.testers?.key_application).map((a) => ({ id: a.id, name: a.name })) },
    });
  const by = ctx.user?.name || ctx.user?.email || 'an administrator';
  for (const [teamId, here] of [
    [fromId, false],
    [toId, true],
  ])
    await notifyApiTeam(teamId, { workspaceId: api.workspace_id, face: 'console', kind: 'api.move', values: { api: api.name, versions: versions.length, from: from?.name || null, to: to?.name || null, here, by, accepted }, link: `/apis/${api.id}`, data: { api_id: api.id, from: fromId, to: toId } });
}

const LIFECYCLE_NOTES = {
  deprecated: 'It is still served, and closed to new subscriptions: move to a newer version.',
  archived: 'It is no longer served: its calls are refused.',
};

export async function setLifecycle(ctx, api, lifecycle) {
  if (!['published', 'deprecated', 'archived'].includes(lifecycle)) throw badRequest('invalid lifecycle');
  if (api.lifecycle === 'created') throw badRequest('publish the api first');
  const rows = await db`update apis set lifecycle = ${lifecycle}, updated_at = now() where id = ${api.id} returning *`;
  await audit(ctx, { action: `api.lifecycle.${lifecycle}`, workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `${api.name} ${api.version} is now ${lifecycle}` });
  // its subscribers told what changes for them: still served but closed (deprecated), no longer served
  const told = LIFECYCLE_NOTES[lifecycle];
  if (told && api.lifecycle !== lifecycle)
    await notifySubscribers([api.id], { workspaceId: api.workspace_id, kind: `api.${lifecycle}`, values: { api: `${api.name} ${api.version}` }, link: `/apis/${api.id}`, data: { api_id: api.id } });
  return rows[0];
}

export async function deleteApiRow(ctx, api) {
  await db`delete from apis where id = ${api.id}`;
  await audit(ctx, { action: 'api.delete', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `api ${api.name} ${api.version} deleted` });
}

// ---------------------------------------------------------------- documentation pages

export async function listPages(apiId, { withContent = false } = {}) {
  if (withContent) return db`select * from api_doc_pages where api_id = ${apiId} order by position, created_at`;
  return db`select id, api_id, parent_id, slug, position, title, created_at, updated_at from api_doc_pages where api_id = ${apiId} order by position, created_at`;
}

export async function getPage(apiId, idOrSlug) {
  const rows = await db`select * from api_doc_pages where api_id = ${apiId} and (id = ${idOrSlug} or slug = ${idOrSlug})`;
  if (!rows[0]) throw notFound('page not found');
  return rows[0];
}

export async function createPage(ctx, api, input, { silent = false } = {}) {
  const slug = slugify(input.slug || input.title?.en || Object.values(input.title || {})[0] || 'page');
  const pos = input.position ?? (await db`select coalesce(max(position), -1) + 1 as p from api_doc_pages where api_id = ${api.id}`)[0].p;
  const rows = await db`insert into api_doc_pages (id, api_id, parent_id, slug, position, title, content)
    values (${newId('page')}, ${api.id}, ${input.parent_id || null}, ${slug}, ${pos}, ${input.title || {}}, ${input.content || {}}) returning *`;
  await touchDraft(ctx, api);
  if (!silent) await audit(ctx, { action: 'api.page.create', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `page ${slug} created` });
  return rows[0];
}

export async function updatePage(ctx, api, page, patch) {
  const rows = await db`update api_doc_pages set slug = ${patch.slug ? slugify(patch.slug) : page.slug}, position = ${patch.position ?? page.position},
      parent_id = ${patch.parent_id !== undefined ? patch.parent_id : page.parent_id}, title = ${patch.title ?? page.title},
      content = ${patch.content ?? page.content}, updated_at = now()
    where id = ${page.id} returning *`;
  await touchDraft(ctx, api);
  await audit(ctx, { action: 'api.page.update', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `page ${rows[0].slug} updated` });
  return rows[0];
}

export async function deletePage(ctx, api, page) {
  await db`delete from api_doc_pages where id = ${page.id}`;
  await touchDraft(ctx, api);
  await audit(ctx, { action: 'api.page.delete', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `page ${page.slug} deleted` });
}

async function touchDraft(ctx, api) {
  await db`update apis set draft_updated_at = now(), draft_updated_by = ${ctx.user?.id || null} where id = ${api.id}`;
}

// ---------------------------------------------------------------- snapshots

function draftView(row) {
  return {
    api: {
      id: row.id,
      workspace_id: row.workspace_id,
      team_id: row.team_id,
      slug: row.slug,
      name: row.name,
      version: row.version,
      description: row.description,
      tags: row.tags,
      visibility: row.visibility,
      acl: row.acl,
      previous_version_id: row.previous_version_id,
      // what the portal shows beside its name, when it has them: older snapshots lack them, and are no different
      ...(row.image ? { image: row.image } : {}),
      ...(hasTranslations(row.translations) ? { translations: row.translations } : {}),
    },
    draft: normalizeDraft(row.draft),
  };
}

export async function composeDraft(api, { strict = false } = {}) {
  const pages = await listPages(api.id, { withContent: true });
  const view = draftView(api);
  // the pinned versions of the shared policy groups are frozen into the snapshot
  let policyGroups = {};
  let sharedResources = {};
  try {
    policyGroups = await resolveGroups(view.draft);
    // and so are the pinned versions of the shared resources its plans reference
    sharedResources = await resolveResources(view.draft);
  } catch (e) {
    if (strict) throw e;
  }
  return {
    ...view,
    policyGroups,
    sharedResources,
    docs: {
      pages: pages.map((p) => ({ id: p.id, parent_id: p.parent_id, slug: p.slug, position: p.position, title: p.title, content: p.content })),
    },
  };
}

// the typed metadata of the plans is checked with the rest of the draft; given the api, so are the
// plan ids it shares with the other apis of the installation
export async function validateWithMetadata(workspaceId, draft, { apiId = null } = {}) {
  const v = validateDraft(draft);
  // the entities of the gateway its plugins reference: usable in the workspace, and still there
  const { referenceProblems, planReferenceProblems } = await import('../otoroshi/usable.js');
  const normalized = normalizeDraft(draft);
  for (const f of normalized.flows) v.errors.push(...(await referenceProblems(workspaceId, f.plugins, { path: `flows[${f.name}]`, label: `flow "${f.name}"` })));
  // and what its plans reference: their verifier, auth module, key pair, CAs
  v.errors.push(...(await planReferenceProblems(workspaceId, normalized.plans)));
  // and what its backends that are plugins of an extension reference: providers, tools, connections
  const { backendReferenceProblems } = await import('../otoroshi/usable.js');
  v.errors.push(...(await backendReferenceProblems(workspaceId, normalized.backends.filter((b) => b.kind !== 'http'))));
  // served on a domain of the workspace, or not published
  const patterns = await apiDomainsOf(workspaceId);
  const domain = normalizeDraft(draft).entrypoint.domain;
  if (domain && !domainAllowed(patterns, domain)) v.errors.push({ path: 'entrypoint.domain', message: notAllowed(domain, patterns) });
  const fields = await listFields(workspaceId, 'plan');
  for (const p of normalizeDraft(draft).plans) {
    const { errors } = validateValues(fields, p.metadata);
    errors.forEach((e) => v.errors.push({ path: `plans[${p.name}].metadata.${e.key}`, message: `plan "${p.name}": ${e.message}` }));
  }
  v.warnings.push(...(await threatWarnings(draft).catch(() => [])));
  // a type the gateway does not serve
  v.warnings.push(...(await typeWarnings(draft).catch(() => [])));
  // the routes of the gateway it adopts, and what an older gateway ignores
  const { adoptionProblems, featureWarnings } = await import('../otoroshi/adopted-routes.js');
  const adoption = await adoptionProblems(workspaceId, draft, { apiId }).catch(() => ({ errors: [], warnings: [] }));
  v.errors.push(...adoption.errors);
  v.warnings.push(...adoption.warnings, ...(await featureWarnings(draft).catch(() => [])));
  // a usage price needs a payment provider that meters (loaded late: the payments read the apis)
  const metered = normalizeDraft(draft).plans.filter((p) => p.pricing.kind === 'paid' && p.pricing.usage.enabled);
  if (metered.length && !(await import('../payments/usage.js')).meteringAvailable())
    metered.forEach((p) => v.errors.push({ path: `plans[${p.name}].pricing.usage`, message: `plan "${p.name}": the payment provider of the installation cannot meter a usage` }));
  // a paid plan offered to consumers needs the means to sell it: refused here, not found out at the
  // first Pay of a consumer
  const sold = normalizeDraft(draft).plans.filter((p) => p.pricing.kind === 'paid' && SERVED_STATUSES.includes(p.status));
  if (sold.length) {
    const { paymentProvider } = await import('../payments/billing.js');
    const ws = (await db`select payments from workspaces where id = ${workspaceId}`)[0];
    const reason = !paymentProvider()
      ? 'payments are off on this installation (APIM_PAYMENTS_PROVIDER)'
      : !ws?.payments?.account?.id
        ? 'the workspace sells its paid plans through its Stripe account — link one (Workspace settings › Payments)'
        : null;
    if (reason) sold.forEach((p) => v.errors.push({ path: `plans[${p.name}].pricing`, message: `plan "${p.name}" is paid: ${reason}` }));
  }
  v.ok = v.errors.length === 0;
  return v;
}

export async function lastSnapshot(apiId) {
  const rows = await db`select * from api_snapshots where api_id = ${apiId} order by number desc limit 1`;
  return rows[0] || null;
}

export async function listSnapshots(apiId) {
  return db`select s.id, s.api_id, s.number, s.comment, s.published_by, s.published_at, s.origin, u.email as published_by_email
    from api_snapshots s left join users u on u.id = s.published_by where s.api_id = ${apiId} order by number desc`;
}

export async function getSnapshot(apiId, idOrNumber) {
  const n = /^\d+$/.test(String(idOrNumber)) ? parseInt(idOrNumber, 10) : -1;
  const rows = await db`select * from api_snapshots where api_id = ${apiId} and (id = ${String(idOrNumber)} or number = ${n})`;
  if (!rows[0]) throw notFound('snapshot not found');
  return rows[0];
}

// a snapshot compared with the draft through the model of today, as the draft is read: a field the
// model no longer has, or a new one at its default, is not a change — nor what an older snapshot
// lacks and composeDraft always gives (no shared resource, no policy group)
const comparableSnapshot = (content) => ({ ...content, policyGroups: content?.policyGroups || {}, sharedResources: content?.sharedResources || {}, draft: normalizeDraft(content?.draft || {}) });

export async function pendingChanges(api) {
  const last = await lastSnapshot(api.id);
  const current = await composeDraft(api);
  if (!last) return { snapshot: null, changes: null, hasChanges: true };
  const changes = diff(comparableSnapshot(last.content), current);
  return { snapshot: { id: last.id, number: last.number }, changes, hasChanges: changes.length > 0 };
}

export async function publish(ctx, api, { comment = '' } = {}) {
  const content = await composeDraft(api, { strict: true });
  const validation = await validateWithMetadata(api.workspace_id, content.draft, { apiId: api.id });
  if (!validation.ok) throw badRequest('the draft has errors, it cannot be published', validation);
  const last = await lastSnapshot(api.id);
  if (last && diff(comparableSnapshot(last.content), content).length === 0) throw conflict('nothing to publish: the draft is identical to the last snapshot');
  const number = (last?.number || 0) + 1;
  const id = newId('snap');
  const rows = await db`insert into api_snapshots (id, api_id, number, content, comment, published_by)
    values (${id}, ${api.id}, ${number}, ${content}, ${comment}, ${ctx.user?.id || null}) returning *`;
  if (api.lifecycle === 'created') await db`update apis set lifecycle = 'published', updated_at = now() where id = ${api.id}`;
  await audit(ctx, {
    action: 'api.publish',
    workspaceId: api.workspace_id,
    entityKind: 'api',
    entityId: api.id,
    summary: `${api.name} ${api.version}: snapshot #${number} published${comment ? ` (${comment})` : ''}`,
    data: { snapshot_id: id, number, warnings: validation.warnings },
  });
  return { snapshot: rows[0], warnings: validation.warnings };
}

// a new version is a new api, pre-filled from the previous one. Subscriptions do not follow:
// that is what transfer pays back.
export async function newVersion(ctx, api, { version }) {
  if (!version) throw badRequest('version is required');
  const draft = normalizeDraft(api.draft);
  // fresh plan ids: two versions share nothing
  const renamed = {};
  draft.plans = draft.plans.map((p) => ({ ...p, id: (renamed[p.id] = newId('plan')), status: p.status === 'closed' ? 'closed' : 'staging' }));
  const pages = await listPages(api.id, { withContent: true });
  const created = await createApi(ctx, api.workspace_id, {
    ...identityTexts(api),
    image: api.image,
    slug: api.slug,
    version,
    team_id: api.team_id,
    tags: api.tags,
    visibility: api.visibility,
    acl: api.acl,
    previous_version_id: api.id,
    draft,
    pages: pages.map((p) => ({ slug: p.slug, title: p.title, content: p.content, position: p.position })),
  });
  // the LLM of the chat of an MCP server stays with its new version
  if (api.testers?.chat) {
    created.testers = { chat: api.testers.chat };
    await db`update apis set testers = ${created.testers} where id = ${created.id}`;
  }
  // the teams that obtained the access to the API listed on request keep it on its new version — to its plans too
  const was = api.authorized_teams || {};
  const plans = Object.fromEntries(Object.entries(was.plans || {}).filter(([p]) => renamed[p]).map(([p, list]) => [renamed[p], list]));
  if ((was.api || []).length || Object.keys(plans).length) {
    created.authorized_teams = { api: was.api || [], plans };
    await db`update apis set authorized_teams = ${created.authorized_teams} where id = ${created.id}`;
  }
  await audit(ctx, { action: 'api.version.create', workspaceId: api.workspace_id, entityKind: 'api', entityId: created.id, summary: `${api.name} ${version} created from ${api.version}` });
  return created;
}

export async function versionsOf(workspaceId, slug) {
  return db`select id, version, lifecycle, previous_version_id, created_at from apis where workspace_id = ${workspaceId} and slug = ${slug} order by created_at`;
}
