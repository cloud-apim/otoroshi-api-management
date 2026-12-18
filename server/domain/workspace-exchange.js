// The export of a workspace: everything it is made of, re-importable elsewhere — its settings and its
// portal, its people and their roles, its teams, its typed metadata, the entities of the gateway it may
// reference, its policy groups, shared resources and dictionaries with their versions, its APIs with
// their documentation, snapshots, announcements and reviews, its applications with their credentials,
// its subscriptions, its conversations and the requests to join it, its webhooks, catalogs and audit
// exporters.
//
// What the product records about what happened stays in the installation: the audit trail, the
// deliveries of emails and webhooks, the notifications, the drift reports, the history of the
// deployments, the payment events and usage reports, the analytics of the calls.
//
// People are named by their email: an account the installation has gets its membership, another one is
// made, without a password — it signs in through an identity provider, or an administrator gives it
// one. A password never leaves the installation. The secrets travel sealed with a passphrase, or not at
// all (export-secrets.js).
//
// The import is idempotent — every object upserted by its id, the versions and snapshots append-only —
// and deploys nothing: APIs are deployed, shared entities and dictionaries written to the gateway, and
// catalogs enabled, by an explicit act after it. Objects of another workspace of this installation are
// never taken over.

import { db, newId } from '../db/index.js';
import { badRequest } from '../http/router.js';
import { audit } from './audit.js';
import { normalizeDraft } from './model.js';
import { open, openValues, seal, sealValues } from './secrets.js';
import { exportSealer, importOpener, mapSecretFields, mapValues } from './export-secrets.js';

export const EXPORT_KIND = 'otoroshi-apim.io/WorkspaceExport';
export const EXPORT_VERSION = 2;

// ---------------------------------------------------------------- the secrets a document holds

// the secrets of the plans of a draft: the HMAC secret a jwt plan derives its verifier from, the client
// secret of the authorization server an oauth2-remote plan describes
function draftSecrets(draft, fn, kept) {
  if (!draft?.plans) return draft;
  return {
    ...draft,
    plans: draft.plans.map((p) => {
      const derive = p?.auth?.config?.derive;
      if (!derive) return p;
      const was = (kept?.plans || []).find((x) => x.id === p.id)?.auth?.config?.derive || {};
      const next = { ...derive };
      for (const k of ['secret', 'clientSecret']) if (k in derive) next[k] = fn(derive[k], was[k]);
      return { ...p, auth: { ...p.auth, config: { ...p.auth.config, derive: next } } };
    }),
  };
}

// a snapshot: its draft, and the shared resources it froze
function snapshotSecrets(content, fn) {
  if (!content || typeof content !== 'object') return content;
  const frozen = Object.fromEntries(Object.entries(content.sharedResources || {}).map(([k, r]) => [k, { ...r, content: resourceSecrets(r.kind, r.content, fn) }]));
  return { ...content, ...(content.draft ? { draft: draftSecrets(content.draft, fn) } : {}), ...(content.sharedResources ? { sharedResources: frozen } : {}) };
}

// a shared resource: the client secret of an authorization server; the fields of a shared entity that
// look like a secret
export function resourceSecrets(kind, content, fn, kept) {
  if (!content || typeof content !== 'object') return content;
  if (kind === 'gateway-entity') return mapSecretFields(content, fn, kept);
  return 'clientSecret' in content ? { ...content, clientSecret: fn(content.clientSecret, kept?.clientSecret) } : content;
}

// ---------------------------------------------------------------- export

const iso = (d) => (d instanceof Date ? d.toISOString() : d ?? null);

export async function exportWorkspace(workspace, { passphrase = null } = {}) {
  const { envelope, hide } = exportSealer(passphrase);
  const reveal = (v) => hide(open(v));
  const ws = (await db`select * from workspaces where id = ${workspace.id}`)[0];
  const W = ws.id;

  const fields = await db`select * from metadata_fields where workspace_id = ${W} order by scope, position, key`;
  const members = await db`select m.role, m.metadata, m.created_at, u.email, u.name from workspace_members m join users u on u.id = m.user_id
    where m.workspace_id = ${W} order by u.email`;
  const teams = await db`select * from teams where workspace_id = ${W} order by created_at`;
  const teamMembers = await db`select tm.team_id, tm.role, u.email from team_members tm join users u on u.id = tm.user_id
    join teams t on t.id = tm.team_id where t.workspace_id = ${W} order by u.email`;
  const groups = await db`select * from policy_groups where workspace_id = ${W} order by name`;
  const groupVersions = await db`select v.*, u.email as published_by_email from policy_group_versions v join policy_groups g on g.id = v.group_id
    left join users u on u.id = v.published_by where g.workspace_id = ${W} order by v.number`;
  const resources = await db`select * from resources where workspace_id = ${W} order by name`;
  const resourceVersions = await db`select v.*, u.email as published_by_email from resource_versions v join resources r on r.id = v.resource_id
    left join users u on u.id = v.published_by where r.workspace_id = ${W} order by v.number`;
  const dictionaries = await db`select d.*, u.email as created_by_email from dictionaries d left join users u on u.id = d.created_by where d.workspace_id = ${W} order by d.name`;
  const apiRows = await db`select a.*, u.email as draft_updated_by_email from apis a left join users u on u.id = a.draft_updated_by where a.workspace_id = ${W} order by a.created_at`;
  const announcements = await db`select n.*, u.email as created_by_email from api_announcements n left join users u on u.id = n.created_by where n.workspace_id = ${W} order by n.created_at`;
  const reviews = await db`select r.*, u.email as user_email, h.email as hidden_by_email from api_reviews r join users u on u.id = r.user_id
    left join users h on h.id = r.hidden_by where r.workspace_id = ${W} order by r.created_at`;
  const applications = await db`select a.*, u.email as created_by_email from applications a left join users u on u.id = a.created_by where a.workspace_id = ${W} order by a.created_at`;
  const credentials = await db`select c.* from credentials c join applications a on a.id = c.application_id where a.workspace_id = ${W} order by c.created_at`;
  const subscriptions = await db`select s.*, u.email as requested_by_email from subscriptions s left join users u on u.id = s.requested_by where s.workspace_id = ${W} order by s.created_at`;
  const conversations = await db`select c.*, u.email as user_email from conversations c join users u on u.id = c.user_id where c.workspace_id = ${W} order by c.created_at`;
  const messages = await db`select m.*, u.email as author_email from conversation_messages m join conversations c on c.id = m.conversation_id
    left join users u on u.id = m.author_id where c.workspace_id = ${W} order by m.created_at`;
  const requests = await db`select r.*, u.email as user_email, d.email as decided_by_email from membership_requests r join users u on u.id = r.user_id
    left join users d on d.id = r.decided_by where r.workspace_id = ${W} order by r.created_at`;
  const webhooks = await db`select * from webhook_endpoints where workspace_id = ${W} order by created_at`;
  const decisionEndpoints = await db`select * from decision_endpoints where workspace_id = ${W} order by created_at`;
  const reportSchedules = await db`select * from report_schedules where workspace_id = ${W} order by created_at`;
  const catalogs = await db`select * from remote_catalogs where workspace_id = ${W} order by created_at`;
  const exporters = await db`select * from audit_exporters where workspace_id = ${W} and managed_by is null order by created_at`;
  const portalVersions = await db`select v.*, u.email as published_by_email from portal_versions v left join users u on u.id = v.published_by where v.workspace_id = ${W} order by v.number`;
  const assets = await db`select hash, content_type, size, data from portal_assets where workspace_id = ${W} order by hash`;

  const apis = [];
  for (const a of apiRows) {
    const pages = await db`select id, parent_id, slug, position, title, content from api_doc_pages where api_id = ${a.id} order by position`;
    const snapshots = await db`select s.id, s.number, s.content, s.comment, s.published_at, s.origin, u.email as published_by_email
      from api_snapshots s left join users u on u.id = s.published_by where s.api_id = ${a.id} order by s.number`;
    apis.push({
      kind: 'otoroshi-apim.io/Api',
      id: a.id,
      slug: a.slug,
      name: a.name,
      version: a.version,
      description: a.description,
      team_id: a.team_id,
      tags: a.tags,
      visibility: a.visibility,
      acl: a.acl,
      // its name and its description by language, its image (an url, or a file of the portal, exported with them)
      ...(Object.keys(a.translations || {}).length ? { translations: a.translations } : {}),
      ...(a.image ? { image: a.image } : {}),
      // listed on request: the teams that obtained the access, to the API and to its plans
      ...(a.authorized_teams?.api?.length || Object.keys(a.authorized_teams?.plans || {}).length ? { authorized_teams: a.authorized_teams } : {}),
      // its testers on the portal: the LLM of its chat, its test key — their secrets sealed with the passphrase
      // of the export
      ...(a.testers?.chat || a.testers?.test_key
        ? {
            testers: {
              ...a.testers,
              ...(a.testers.chat ? { chat: { ...a.testers.chat, apiKey: reveal(a.testers.chat.apiKey) } } : {}),
              ...(a.testers.test_key?.client_secret ? { test_key: { ...a.testers.test_key, client_secret: reveal(a.testers.test_key.client_secret) } } : {}),
            },
          }
        : {}),
      lifecycle: a.lifecycle,
      previous_version_id: a.previous_version_id,
      managed_by: a.managed_by,
      metadata: a.metadata,
      categories: a.categories || [],
      featured: !!a.featured,
      created_at: iso(a.created_at),
      draft_updated_at: iso(a.draft_updated_at),
      draft_updated_by: a.draft_updated_by_email || null,
      draft: draftSecrets(normalizeDraft(a.draft), hide),
      pages,
      snapshots: snapshots.map((s) => ({ id: s.id, number: s.number, content: snapshotSecrets(s.content, hide), comment: s.comment, published_at: iso(s.published_at), published_by: s.published_by_email || null, origin: s.origin })),
    });
  }

  const portal = ws.portal || {};
  return {
    kind: EXPORT_KIND,
    version: EXPORT_VERSION,
    exported_at: new Date().toISOString(),
    // the passphrase that opens its secrets, or none: they were left out
    secrets: envelope,
    workspace: {
      slug: ws.slug,
      name: ws.name,
      description: ws.description,
      metadata: ws.metadata || {},
      portal: portal.oidc ? { ...portal, oidc: { ...portal.oidc, clientSecret: reveal(portal.oidc.clientSecret) } } : portal,
      portal_design: ws.portal_design,
      payments: ws.payments || {},
      email: ws.email || {},
      api_domains: ws.api_domains || [],
      excluded_entity_types: ws.excluded_entity_types || [],
      allow_shared_resources: ws.allow_shared_resources !== false,
      // the time zone of its reports
      timezone: ws.timezone || null,
    },
    metadata_fields: fields.map(({ workspace_id, ...f }) => f),
    members: members.map((m) => ({ email: m.email, name: m.name, role: m.role, metadata: m.metadata || {}, since: iso(m.created_at) })),
    teams: teams.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      personal: !!t.personal,
      side: t.side,
      // who sees the secrets of its applications, for a team of the portal
      ...(t.side === 'portal' ? { secrets: t.secrets || 'members' } : {}),
      metadata: t.metadata || {},
      created_at: iso(t.created_at),
      members: teamMembers.filter((m) => m.team_id === t.id).map((m) => ({ email: m.email, role: m.role })),
    })),
    // the entities of the gateway its flows and plans may reference: their type and id, the gateway's
    gateway_entities: await db`select type, entity_id as id, name, attributes from gateway_entity_refs where workspace_id = ${W} order by type, name`,
    policy_groups: groups.map((g) => ({
      id: g.id,
      name: g.name,
      description: g.description,
      draft: g.draft,
      created_at: iso(g.created_at),
      versions: groupVersions.filter((v) => v.group_id === g.id).map((v) => ({ id: v.id, number: v.number, plugins: v.plugins, comment: v.comment, published_by: v.published_by_email || null, published_at: iso(v.published_at) })),
    })),
    shared_resources: resources.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      kind: r.kind,
      entity_type: r.entity_type,
      draft: resourceSecrets(r.kind, r.draft, hide),
      created_at: iso(r.created_at),
      versions: resourceVersions
        .filter((v) => v.resource_id === r.id)
        .map((v) => ({ id: v.id, number: v.number, content: resourceSecrets(r.kind, v.content, hide), comment: v.comment, published_by: v.published_by_email || null, published_at: iso(v.published_at) })),
    })),
    dictionaries: dictionaries.map((d) => ({
      id: d.id,
      name: d.name,
      description: d.description,
      source: d.source?.headers ? { ...d.source, headers: mapValues(d.source.headers, reveal) } : d.source,
      entries: d.entries,
      refreshed: d.refreshed,
      created_by: d.created_by_email || null,
      created_at: iso(d.created_at),
    })),
    apis,
    announcements: announcements.map((n) => ({ id: n.id, api_slug: n.api_slug, ...(n.name ? { name: n.name } : {}), title: n.title, body: n.body, created_by: n.created_by_email || null, created_at: iso(n.created_at), updated_at: iso(n.updated_at) })),
    reviews: reviews.map((r) => ({ id: r.id, api_slug: r.api_slug, user: r.user_email, rating: r.rating, comment: r.comment, hidden: !!r.hidden, hidden_by: r.hidden_by_email || null, created_at: iso(r.created_at), updated_at: iso(r.updated_at) })),
    applications: applications.map((a) => ({
      id: a.id,
      team_id: a.team_id,
      name: a.name,
      description: a.description,
      client_id: a.client_id,
      certificates: a.certificates || [],
      metadata: a.metadata || {},
      shared_credential: !!a.shared_credential,
      managed_by: a.managed_by,
      created_by: a.created_by_email || null,
      created_at: iso(a.created_at),
      credentials: credentials
        .filter((c) => c.application_id === a.id)
        .map((c) => ({ id: c.id, subscription_id: c.subscription_id, kind: c.kind, client_id: c.client_id, client_secret: reveal(c.client_secret), status: c.status, shared: !!c.shared, created_at: iso(c.created_at), rotated_at: iso(c.rotated_at), revoked_at: iso(c.revoked_at) })),
    })),
    subscriptions: subscriptions.map(({ workspace_id, projection, requested_by, requested_by_email, created_at, updated_at, ...s }) => ({ ...s, requested_by: requested_by_email || null, created_at: iso(created_at) })),
    conversations: conversations.map((c) => ({
      id: c.id,
      user: c.user_email,
      title: c.title,
      subject_kind: c.subject_kind,
      subject_id: c.subject_id,
      subject_label: c.subject_label,
      team_id: c.team_id,
      status: c.status,
      last_message_at: iso(c.last_message_at),
      last_from: c.last_from,
      created_at: iso(c.created_at),
      messages: messages.filter((m) => m.conversation_id === c.id).map((m) => ({ id: m.id, author: m.author_email || null, side: m.side, body: m.body, created_at: iso(m.created_at) })),
    })),
    membership_requests: requests.map((r) => ({
      id: r.id,
      user: r.user_email,
      status: r.status,
      via: r.via,
      answers: r.answers,
      motivation: r.motivation,
      // the steps of its review, where it stands
      ...(r.process ? { process: r.process } : {}),
      decided_by: r.decided_by_email || null,
      decided_at: iso(r.decided_at),
      message: r.message,
      retry_at: iso(r.retry_at),
      blocked: !!r.blocked,
      created_at: iso(r.created_at),
    })),
    webhooks: webhooks.map((e) => ({ id: e.id, name: e.name, url: e.url, secret: reveal(e.secret), types: e.types || [], enabled: !!e.enabled, created_at: iso(e.created_at) })),
    // the third-party systems the validation of its plans asks, their secrets sealed with the passphrase
    decision_endpoints: decisionEndpoints.map((e) => ({ id: e.id, name: e.name, url: e.url, secret: reveal(e.secret), created_at: iso(e.created_at) })),
    // the reports it sends by email each month, and the last month each sent
    report_schedules: reportSchedules.map((r) => ({ id: r.id, name: r.name, params: r.params, recipients: r.recipients, lang: r.lang, enabled: r.enabled, last_month: r.last_month })),
    catalogs: catalogs.map((c) => ({ id: c.id, name: c.name, kind: c.kind, url: c.url, ref: c.ref, path: c.path, headers: mapValues(c.headers, reveal), mode: c.mode, prune: !!c.prune, interval_seconds: c.interval_seconds, enabled: !!c.enabled, options: c.options || {} })),
    audit_exporters: exporters.map((e) => ({ id: e.id, name: e.name, kind: e.kind, url: e.url, headers: mapValues(e.headers, reveal), actions: e.actions || [], enabled: !!e.enabled, batch_size: e.batch_size })),
    portal_versions: portalVersions.map((v) => ({ id: v.id, number: v.number, design: v.design, comment: v.comment, published_by: v.published_by_email || null, published_at: iso(v.published_at) })),
    portal_assets: assets.map((a) => ({ hash: a.hash, content_type: a.content_type, size: a.size, data: Buffer.from(a.data).toString('base64') })),
  };
}

// ---------------------------------------------------------------- import

// the objects of a document that another workspace of this installation already has: taken over, they
// would leave it
const OWNED = [
  ['teams', 'teams'],
  ['apis', 'apis'],
  ['applications', 'applications'],
  ['subscriptions', 'subscriptions'],
  ['policy_groups', 'policy_groups'],
  ['shared_resources', 'resources'],
  ['dictionaries', 'dictionaries'],
  ['metadata_fields', 'metadata_fields'],
  ['announcements', 'api_announcements'],
  ['reviews', 'api_reviews'],
  ['conversations', 'conversations'],
  ['membership_requests', 'membership_requests'],
  ['webhooks', 'webhook_endpoints'],
  ['decision_endpoints', 'decision_endpoints'],
  ['report_schedules', 'report_schedules'],
  ['catalogs', 'remote_catalogs'],
  ['audit_exporters', 'audit_exporters'],
  ['portal_versions', 'portal_versions'],
];

async function requireNotElsewhere(ws, doc) {
  for (const [section, table] of OWNED) {
    const ids = (doc[section] || []).map((x) => x?.id).filter(Boolean);
    if (!ids.length) continue;
    const found = await db`select id, workspace_id from ${db(table)} where id in ${db(ids)} and workspace_id is distinct from ${ws.id} limit 1`;
    if (found[0]) {
      const other = (await db`select slug from workspaces where id = ${found[0].workspace_id}`)[0]?.slug || found[0].workspace_id;
      throw badRequest(`${section}: ${found[0].id} belongs to the workspace ${other} of this installation — an export is imported into another installation, or into the workspace it came from`);
    }
  }
}

// a document as the import reads it: the export itself, or { document, passphrase }
function readInput(input) {
  if (input?.kind) return { doc: input, passphrase: null };
  return { doc: input?.document, passphrase: input?.passphrase || null };
}

export async function importWorkspace(ctx, ws, input) {
  const { doc, passphrase } = readInput(input);
  if (doc?.kind !== EXPORT_KIND) throw badRequest(`expected a document of kind ${EXPORT_KIND}`);
  if ((doc.version || 1) > EXPORT_VERSION) throw badRequest(`an export of version ${doc.version}: this installation reads up to version ${EXPORT_VERSION}`);
  const reveal = importOpener(doc.secrets, passphrase);
  await requireNotElsewhere(ws, doc);
  const stats = {};
  const count = (k, n = 1) => (stats[k] = (stats[k] || 0) + n);
  const accounts = [];
  const toWrite = { shared_entities: [], dictionaries: [] };
  const lastEvent = (await db`select coalesce(max(id), 0) as id from audit_events`)[0].id;

  await db.begin(async (tx) => {
    // ------------------------------------------------ people, by their email
    const people = new Map();
    const personOf = async (email, { name = '', make = false } = {}) => {
      if (!email) return null;
      const key = String(email).toLowerCase();
      if (people.has(key)) return people.get(key);
      let id = (await tx`select id from users where lower(email) = ${key}`)[0]?.id || null;
      if (!id && make) {
        id = newId('usr');
        await tx`insert into users (id, email, name, password_hash, is_admin, tags) values (${id}, ${key}, ${name || key.split('@')[0]}, ${null}, ${false}, ${[`user:${key}`]})`;
        accounts.push(key);
      }
      people.set(key, id);
      return id;
    };

    // ------------------------------------------------ the workspace
    const w = doc.workspace || {};
    if (doc.version >= 2 && w) {
      const was = (await tx`select * from workspaces where id = ${ws.id}`)[0];
      let portal = w.portal || was.portal || {};
      if (portal.oidc) portal = { ...portal, oidc: { ...portal.oidc, clientSecret: seal(reveal(portal.oidc.clientSecret, was.portal?.oidc ? open(was.portal.oidc.clientSecret) : '')) } };
      await tx`update workspaces set name = ${w.name || was.name}, description = ${w.description ?? was.description}, metadata = ${w.metadata || {}}, portal = ${portal},
        portal_design = ${w.portal_design ?? null}, payments = ${w.payments || {}}, email = ${w.email || {}}, api_domains = ${w.api_domains || []},
        excluded_entity_types = ${w.excluded_entity_types || []}, allow_shared_resources = ${w.allow_shared_resources !== false}, timezone = ${w.timezone || null}, updated_at = now() where id = ${ws.id}`;
      count('workspace');
    }
    for (const f of doc.metadata_fields || []) {
      await tx`insert into metadata_fields (id, workspace_id, scope, key, label, type, options, required, portal, help, position, translations, value, key_name)
        values (${f.id}, ${ws.id}, ${f.scope}, ${f.key}, ${f.label || f.key}, ${f.type || 'string'}, ${f.options || []}, ${!!f.required}, ${!!f.portal}, ${f.help || ''}, ${f.position || 0}, ${f.translations || {}},
          ${f.value ?? null}, ${f.key_name || null})
        on conflict (id) do update set label = excluded.label, type = excluded.type, options = excluded.options, required = excluded.required,
          portal = excluded.portal, help = excluded.help, position = excluded.position, translations = excluded.translations, value = excluded.value, key_name = excluded.key_name`;
      count('metadata_fields');
    }
    for (const m of doc.members || []) {
      const id = await personOf(m.email, { name: m.name, make: true });
      await tx`insert into workspace_members (workspace_id, user_id, role, metadata) values (${ws.id}, ${id}, ${m.role}, ${m.metadata || {}})
        on conflict (workspace_id, user_id) do update set role = excluded.role, metadata = excluded.metadata`;
      count('members');
    }
    for (const t of doc.teams || []) {
      // an export made before the sides: a personal team is the portal's, any other the console's
      const side = t.side === 'portal' || t.side === 'console' ? t.side : t.personal ? 'portal' : 'console';
      const secrets = side === 'portal' && t.secrets === 'owners' ? 'owners' : 'members';
      await tx`insert into teams (id, workspace_id, name, description, personal, side, metadata, secrets) values (${t.id}, ${ws.id}, ${t.name}, ${t.description || ''}, ${!!t.personal}, ${side}, ${t.metadata || {}}, ${secrets})
        on conflict (id) do update set name = excluded.name, description = excluded.description, metadata = excluded.metadata, secrets = excluded.secrets`;
      for (const m of t.members || []) {
        const id = await personOf(m.email);
        if (!id) continue;
        await tx`insert into team_members (team_id, user_id, role) values (${t.id}, ${id}, ${m.role || 'member'}) on conflict (team_id, user_id) do update set role = excluded.role`;
      }
      count('teams');
    }
    // the entities of the gateway its flows may reference, as exported: the gateway is not asked —
    // a reference it no longer has is reported by the validation of a draft
    for (const g of doc.gateway_entities || []) {
      if (!g?.type || !g?.id) continue;
      await tx`insert into gateway_entity_refs (workspace_id, type, entity_id, name, attributes, created_by)
        values (${ws.id}, ${g.type}, ${g.id}, ${g.name || ''}, ${g.attributes || {}}, ${ctx.user?.email || null})
        on conflict ((coalesce(workspace_id, '')), type, entity_id) do nothing`;
      count('gateway_entities');
    }

    // ------------------------------------------------ compositions
    for (const g of doc.policy_groups || []) {
      await tx`insert into policy_groups (id, workspace_id, name, description, draft) values (${g.id}, ${ws.id}, ${g.name}, ${g.description || ''}, ${g.draft || { plugins: [] }})
        on conflict (id) do update set name = excluded.name, description = excluded.description, draft = excluded.draft, updated_at = now()`;
      for (const v of g.versions || []) {
        await tx`insert into policy_group_versions (id, group_id, number, plugins, comment, published_by, published_at)
          values (${v.id}, ${g.id}, ${v.number}, ${v.plugins || []}, ${v.comment || ''}, ${await personOf(v.published_by)}, ${v.published_at || new Date()}) on conflict do nothing`;
      }
      count('policy_groups');
    }
    for (const r of doc.shared_resources || []) {
      const was = (await tx`select draft from resources where id = ${r.id}`)[0];
      const draft = resourceSecrets(r.kind, r.draft || {}, reveal, was?.draft);
      const versions = r.versions || [];
      // a shared entity is written to the gateway by an explicit act: its page says it is not yet
      const projection = r.kind === 'gateway-entity' && versions.length ? { status: 'imported', version: Math.max(...versions.map((v) => v.number)), at: new Date().toISOString() } : {};
      await tx`insert into resources (id, workspace_id, name, description, kind, entity_type, draft, projection) values (${r.id}, ${ws.id}, ${r.name}, ${r.description || ''}, ${r.kind}, ${r.entity_type || null}, ${draft}, ${projection})
        on conflict (id) do update set name = excluded.name, description = excluded.description, draft = excluded.draft, updated_at = now()`;
      for (const v of versions) {
        const kept = (await tx`select content from resource_versions where id = ${v.id}`)[0];
        if (kept) continue;
        await tx`insert into resource_versions (id, resource_id, number, content, comment, published_by, published_at)
          values (${v.id}, ${r.id}, ${v.number}, ${resourceSecrets(r.kind, v.content || {}, reveal)}, ${v.comment || ''}, ${await personOf(v.published_by)}, ${v.published_at || new Date()}) on conflict do nothing`;
      }
      if (r.kind === 'gateway-entity' && versions.length) toWrite.shared_entities.push(r.name);
      count('shared_resources');
    }
    for (const d of doc.dictionaries || []) {
      const was = (await tx`select source from dictionaries where id = ${d.id}`)[0];
      const keptHeaders = openValues(was?.source?.headers || {});
      const source = d.source?.headers ? { ...d.source, headers: sealValues(mapValues(d.source.headers, (v, k) => reveal(v, keptHeaders[k]))) } : d.source || { kind: 'static' };
      await tx`insert into dictionaries (id, workspace_id, name, description, source, entries, refreshed, projection, created_by)
        values (${d.id}, ${ws.id}, ${d.name}, ${d.description || ''}, ${source}, ${d.entries || {}}, ${d.refreshed || {}}, ${{ status: 'imported', at: new Date().toISOString() }}, ${await personOf(d.created_by)})
        on conflict (id) do update set description = excluded.description, source = excluded.source, entries = excluded.entries, updated_at = now()`;
      toWrite.dictionaries.push(d.name);
      count('dictionaries');
    }

    // ------------------------------------------------ apis
    for (const a of doc.apis || []) {
      const was = (await tx`select draft from apis where id = ${a.id}`)[0];
      const draft = draftSecrets(normalizeDraft(a.draft), reveal, was?.draft);
      const wasTesters = (await tx`select testers from apis where id = ${a.id}`)[0]?.testers || {};
      const sealedAgain = (v, was) => {
        const plain = reveal(v, was ? open(was) : '');
        return plain ? seal(plain) : '';
      };
      const testers = { ...(a.testers || {}) };
      if (testers.chat) testers.chat = { ...testers.chat, apiKey: sealedAgain(testers.chat.apiKey, wasTesters.chat?.apiKey) };
      if (testers.test_key?.client_secret) testers.test_key = { ...testers.test_key, client_secret: sealedAgain(testers.test_key.client_secret, wasTesters.test_key?.client_secret) };
      await tx`insert into apis (id, workspace_id, team_id, slug, name, version, description, tags, visibility, acl, lifecycle, previous_version_id, draft, metadata, categories, featured, managed_by, draft_updated_by, authorized_teams, testers, image, translations)
        values (${a.id}, ${ws.id}, ${a.team_id || null}, ${a.slug}, ${a.name}, ${a.version}, ${a.description || ''}, ${a.tags || []}, ${a.visibility || 'public'},
          ${a.acl || []}, ${a.lifecycle || 'created'}, ${a.previous_version_id || null}, ${draft}, ${a.metadata || {}}, ${a.categories || []}, ${!!a.featured},
          ${a.managed_by || null}, ${await personOf(a.draft_updated_by)}, ${a.authorized_teams || {}}, ${testers}, ${a.image || null}, ${a.translations || {}})
        on conflict (id) do update set name = excluded.name, description = excluded.description, image = excluded.image, translations = excluded.translations, tags = excluded.tags, visibility = excluded.visibility,
          acl = excluded.acl, draft = excluded.draft, team_id = excluded.team_id, categories = excluded.categories, featured = excluded.featured,
          lifecycle = excluded.lifecycle, metadata = excluded.metadata, authorized_teams = excluded.authorized_teams, testers = excluded.testers, draft_updated_at = now()`;
      count('apis');
      for (const p of a.pages || []) {
        await tx`insert into api_doc_pages (id, api_id, parent_id, slug, position, title, content)
          values (${p.id || newId('page')}, ${a.id}, ${p.parent_id || null}, ${p.slug}, ${p.position || 0}, ${p.title || {}}, ${p.content || {}})
          on conflict (id) do update set slug = excluded.slug, position = excluded.position, title = excluded.title, content = excluded.content`;
        count('pages');
      }
      for (const s of a.snapshots || []) {
        if ((await tx`select 1 from api_snapshots where id = ${s.id}`).length) continue;
        const r = await tx`insert into api_snapshots (id, api_id, number, content, comment, published_by, published_at, origin)
          values (${s.id}, ${a.id}, ${s.number}, ${snapshotSecrets(s.content, reveal)}, ${s.comment || ''}, ${await personOf(s.published_by)}, ${s.published_at || new Date()}, ${s.origin || null})
          on conflict do nothing returning id`;
        count('snapshots', r.length);
      }
    }
    for (const n of doc.announcements || []) {
      await tx`insert into api_announcements (id, workspace_id, api_slug, name, title, body, created_by, created_at)
        values (${n.id}, ${ws.id}, ${n.api_slug}, ${n.name || null}, ${n.title || ''}, ${n.body || ''}, ${await personOf(n.created_by)}, ${n.created_at || new Date()})
        on conflict (id) do update set name = excluded.name, title = excluded.title, body = excluded.body`;
      count('announcements');
    }
    for (const r of doc.reviews || []) {
      const user = await personOf(r.user);
      if (!user) continue;
      await tx`insert into api_reviews (id, workspace_id, api_slug, user_id, rating, comment, hidden, hidden_by, created_at)
        values (${r.id}, ${ws.id}, ${r.api_slug}, ${user}, ${r.rating}, ${r.comment || ''}, ${!!r.hidden}, ${await personOf(r.hidden_by)}, ${r.created_at || new Date()})
        on conflict do nothing`;
      count('reviews');
    }

    // ------------------------------------------------ consumers
    for (const app of doc.applications || []) {
      await tx`insert into applications (id, workspace_id, team_id, name, description, client_id, certificates, metadata, shared_credential, managed_by, created_by)
        values (${app.id}, ${ws.id}, ${app.team_id}, ${app.name}, ${app.description || ''}, ${app.client_id || null}, ${app.certificates || []}, ${app.metadata || {}},
          ${!!app.shared_credential}, ${app.managed_by || null}, ${await personOf(app.created_by)})
        on conflict (id) do update set name = excluded.name, description = excluded.description, client_id = excluded.client_id,
          certificates = excluded.certificates, metadata = excluded.metadata, shared_credential = excluded.shared_credential`;
      count('applications');
    }
    for (const s of doc.subscriptions || []) {
      await tx`insert into subscriptions (id, workspace_id, api_id, plan_id, application_id, auth_kind, status, request, review, payment, dates, history, metadata,
          projection, shares_credential, requested_by, pending_transfer, managed_by, renewals, pending_renewal, process)
        values (${s.id}, ${ws.id}, ${s.api_id}, ${s.plan_id}, ${s.application_id}, ${s.auth_kind}, ${s.status}, ${s.request || {}}, ${s.review || {}},
          ${s.payment || {}}, ${s.dates || {}}, ${s.history || []}, ${s.metadata || {}}, ${{ status: 'none' }}, ${!!s.shares_credential}, ${await personOf(s.requested_by)},
          ${s.pending_transfer || null}, ${s.managed_by || null}, ${s.renewals || []}, ${s.pending_renewal || null}, ${s.process || null})
        on conflict (id) do nothing`;
      count('subscriptions');
    }
    // the credentials after the subscriptions they serve: the keys the consumers call with
    for (const app of doc.applications || []) {
      for (const c of app.credentials || []) {
        const was = (await tx`select client_secret from credentials where id = ${c.id}`)[0];
        const secret = reveal(c.client_secret, was ? open(was.client_secret) : '');
        await tx`insert into credentials (id, subscription_id, application_id, kind, client_id, client_secret, status, shared, created_at, rotated_at, revoked_at)
          values (${c.id}, ${c.subscription_id || null}, ${app.id}, ${c.kind}, ${c.client_id}, ${seal(secret)}, ${c.status}, ${!!c.shared}, ${c.created_at || new Date()}, ${c.rotated_at || null}, ${c.revoked_at || null})
          on conflict (id) do update set client_secret = excluded.client_secret, status = excluded.status`;
        count('credentials');
      }
    }
    for (const c of doc.conversations || []) {
      const user = await personOf(c.user);
      if (!user) continue;
      await tx`insert into conversations (id, workspace_id, user_id, title, subject_kind, subject_id, subject_label, team_id, status, last_message_at, last_from, created_at)
        values (${c.id}, ${ws.id}, ${user}, ${c.title || ''}, ${c.subject_kind || null}, ${c.subject_id || null}, ${c.subject_label || null}, ${c.team_id || null},
          ${c.status || 'open'}, ${c.last_message_at || new Date()}, ${c.last_from || null}, ${c.created_at || new Date()})
        on conflict (id) do update set status = excluded.status, last_message_at = excluded.last_message_at, last_from = excluded.last_from`;
      for (const m of c.messages || []) {
        await tx`insert into conversation_messages (id, conversation_id, author_id, side, body, created_at)
          values (${m.id}, ${c.id}, ${await personOf(m.author)}, ${m.side}, ${m.body || ''}, ${m.created_at || new Date()}) on conflict do nothing`;
      }
      count('conversations');
    }
    for (const r of doc.membership_requests || []) {
      const user = await personOf(r.user);
      if (!user) continue;
      await tx`insert into membership_requests (id, workspace_id, user_id, status, via, answers, motivation, decided_by, decided_at, message, retry_at, blocked, created_at, process)
        values (${r.id}, ${ws.id}, ${user}, ${r.status}, ${r.via || null}, ${r.answers || {}}, ${r.motivation || ''}, ${await personOf(r.decided_by)}, ${r.decided_at || null},
          ${r.message || null}, ${r.retry_at || null}, ${!!r.blocked}, ${r.created_at || new Date()}, ${r.process || null})
        on conflict do nothing`;
      count('membership_requests');
    }

    // ------------------------------------------------ what it sends out: from the events after the import
    for (const e of doc.webhooks || []) {
      const was = (await tx`select secret from webhook_endpoints where id = ${e.id}`)[0];
      const secret = reveal(e.secret, was ? open(was.secret) : '');
      const types = `{${(e.types || []).map((t) => `"${t}"`).join(',')}}`;
      await tx`insert into webhook_endpoints (id, workspace_id, name, url, secret, types, enabled, cursor)
        values (${e.id}, ${ws.id}, ${e.name}, ${e.url}, ${seal(secret)}, ${types}::text[], ${e.enabled !== false}, ${lastEvent})
        on conflict (id) do update set name = excluded.name, url = excluded.url, secret = excluded.secret, types = excluded.types, enabled = excluded.enabled`;
      count('webhooks');
    }
    for (const e of doc.decision_endpoints || []) {
      const was = (await tx`select secret from decision_endpoints where id = ${e.id}`)[0];
      const secret = reveal(e.secret, was ? open(was.secret) : '');
      await tx`insert into decision_endpoints (id, workspace_id, name, url, secret) values (${e.id}, ${ws.id}, ${e.name}, ${e.url}, ${seal(secret)})
        on conflict (id) do update set name = excluded.name, url = excluded.url, secret = excluded.secret`;
      count('decision_endpoints');
    }
    for (const r of doc.report_schedules || []) {
      await tx`insert into report_schedules (id, workspace_id, name, params, recipients, lang, enabled, last_month)
        values (${r.id}, ${ws.id}, ${r.name}, ${r.params || {}}, ${r.recipients || []}, ${r.lang || 'en'}, ${r.enabled !== false}, ${r.last_month || null})
        on conflict (id) do update set name = excluded.name, params = excluded.params, recipients = excluded.recipients, lang = excluded.lang, enabled = excluded.enabled, last_month = excluded.last_month`;
      count('report_schedules');
    }
    for (const c of doc.catalogs || []) {
      const was = (await tx`select headers, enabled from remote_catalogs where id = ${c.id}`)[0];
      const kept = openValues(was?.headers || {});
      const headers = sealValues(mapValues(c.headers, (v, k) => reveal(v, kept[k])));
      // a catalog writes APIs, and may deploy them: enabled by an explicit act after the import
      await tx`insert into remote_catalogs (id, workspace_id, name, kind, url, ref, path, headers, mode, prune, interval_seconds, enabled, options)
        values (${c.id}, ${ws.id}, ${c.name}, ${c.kind}, ${c.url}, ${c.ref || null}, ${c.path || null}, ${headers}, ${c.mode || 'draft'}, ${!!c.prune}, ${c.interval_seconds || 300}, ${false}, ${c.options || {}})
        on conflict (id) do update set name = excluded.name, kind = excluded.kind, url = excluded.url, ref = excluded.ref, path = excluded.path, headers = excluded.headers,
          mode = excluded.mode, prune = excluded.prune, interval_seconds = excluded.interval_seconds, options = excluded.options`;
      count('catalogs');
    }
    for (const e of doc.audit_exporters || []) {
      const was = (await tx`select headers from audit_exporters where id = ${e.id}`)[0];
      const kept = openValues(was?.headers || {});
      const headers = sealValues(mapValues(e.headers, (v, k) => reveal(v, kept[k])));
      await tx`insert into audit_exporters (id, name, workspace_id, kind, url, headers, actions, enabled, batch_size, cursor)
        values (${e.id}, ${e.name}, ${ws.id}, ${e.kind || 'http'}, ${e.url}, ${headers}, ${e.actions || []}, ${e.enabled !== false}, ${e.batch_size || 100}, ${lastEvent})
        on conflict (id) do update set name = excluded.name, url = excluded.url, headers = excluded.headers, actions = excluded.actions, enabled = excluded.enabled, batch_size = excluded.batch_size`;
      count('audit_exporters');
    }

    // ------------------------------------------------ its portal
    for (const a of doc.portal_assets || []) {
      const bytes = Buffer.from(a.data || '', 'base64');
      await tx`insert into portal_assets (workspace_id, hash, content_type, size, data) values (${ws.id}, ${a.hash}, ${a.content_type}, ${bytes.length}, ${bytes}) on conflict do nothing`;
      count('portal_assets');
    }
    for (const v of doc.portal_versions || []) {
      await tx`insert into portal_versions (id, workspace_id, number, design, comment, published_by, published_at)
        values (${v.id}, ${ws.id}, ${v.number}, ${v.design || {}}, ${v.comment || ''}, ${await personOf(v.published_by)}, ${v.published_at || new Date()}) on conflict do nothing`;
      count('portal_versions');
    }
  });

  const result = { imported: stats, accounts_created: accounts, to_write_to_the_gateway: toWrite, catalogs_disabled: (doc.catalogs || []).map((c) => c.name) };
  await audit(ctx, {
    action: 'workspace.import',
    workspaceId: ws.id,
    entityKind: 'workspace',
    entityId: ws.id,
    summary: `import: ${Object.entries(stats).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`).join(', ')}${accounts.length ? `; ${accounts.length} account(s) made, without a password` : ''}`,
    data: { accounts_created: accounts, secrets: doc.secrets ? 'opened with the passphrase' : 'left out of the export' },
  });
  return result;
}
