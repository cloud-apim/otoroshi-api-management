// The product's admin API. It is the only way to do anything in the product: the
// same router is served on /api (bearer token, CLI, CI) and on /backoffice/api (console session),
// so every action of the console replays from the CLI by construction.

import { Router, HttpError, badRequest, conflict, notFound, forbidden } from '../http/router.js';
import { db } from '../db/index.js';
import { config } from '../config.js';
import * as identity from '../domain/identity.js';
import * as teams from '../domain/teams.js';
import * as access from '../domain/access.js';
import * as testers from '../domain/testers.js';
import * as decisionEndpoints from '../domain/decision-endpoints.js';
import * as workflow from '../domain/workflow.js';
import * as portalDesign from '../domain/portal-design.js';
import * as apis from '../domain/apis.js';
import { portalLanguage, splitText } from '../domain/api-identity.js';
import * as workspaceDocs from '../domain/workspace-document.js';
import * as compositionDocs from '../domain/composition-documents.js';
import * as apiTransfers from '../domain/api-transfers.js';
import * as deployments from '../domain/deployments.js';
import * as applications from '../domain/applications.js';
import * as subscriptions from '../domain/subscriptions.js';
import * as subscriptionFields from '../domain/subscription-fields.js';
import { lastPushes } from '../domain/ingest-pushes.js';
import { changedPaths, keyDefinitions } from '../domain/field-rules.js';
import * as analytics from '../domain/analytics.js';
import { invalidatePolicy as invalidateIngestPolicy, normalize as normalizeIngest, policy as ingestPolicy, publicPolicy } from '../domain/ingest-policy.js';
import { sealSettings } from '../domain/secrets-store.js';
import { EXPORTER_ID, forgetReadiness, readiness, runSetup, setupState } from '../domain/setup.js';
import { runRetention } from '../domain/retention.js';
import { listAudit, searchAudit, exportAudit, auditTable, audit } from '../domain/audit.js';
import { csv } from '../http/csv.js';
import { xlsx } from '../http/xlsx.js';
import { likePattern, pageParams } from '../http/paging.js';
import { validateDraft, resolutionOrder, normalizeDraft, AUTH_KINDS } from '../domain/model.js';
import { MAX_SPEC_BYTES, designFromOpenapi, parseOpenapi, summaryOf } from '../domain/openapi-design.js';
import { describeServer } from '../domain/mcp-descriptors.js';
import { mcpDescriptorSummary, parseMcpDescriptor } from '../../web/shared/mcp-descriptor.js';
import { searchTasks, queueStats, enqueue, dismissTask } from '../domain/tasks.js';
import { oto, gatewaySettings, gatewayPlugins, invalidateGatewaySettings, META } from '../otoroshi/client.js';
import { threatProtectionCatalog } from '../otoroshi/threats.js';
import { metricsResponse } from '../metrics/index.js';
import { runDriftDetection, driftReports, unmanagedApis, adoptedName, draftFromOtoroshi, adoptSubscriptions, trustedChains } from '../otoroshi/drift.js';
import { buildOtoroshiApi, derivedEntities } from '../otoroshi/projection.js';
import { exportWorkspace, importWorkspace, apiDocument, applyApiDocument, kubernetesResource } from '../domain/exchange.js';
import { MANAGED_MESSAGE, declaredState, managed as managedSection } from '../domain/declared.js';
import * as usable from '../otoroshi/usable.js';
import { AI_BUDGETS, aiBudgetRef, normalizeAiBudget, SUBSCRIPTION_PARTITION } from '../domain/ai-budgets.js';
import { gatewayBaseUrl } from './portal-api.js';
import { consoleAuth, invalidateAuthSettings } from '../auth/settings.js';
import * as email from '../domain/email.js';
import * as webhooks from '../domain/webhooks.js';
import * as messages from '../domain/messages.js';
import * as policyGroups from '../domain/policyGroups.js';
import * as metadata from '../domain/metadata.js';
import { readCertificate, issuerPatterns } from '../domain/pki.js';
import * as catalogs from '../domain/catalogs.js';
import * as auditExport from '../domain/auditExport.js';
import * as notifications from '../domain/notifications.js';
import { currentForm, portalBase, portalHistory, portalUrl } from '../portal-exposure.js';
import * as promotion from '../domain/promotion.js';
import * as billing from '../payments/billing.js';
import * as discovery from '../domain/discovery.js';
import * as announcements from '../domain/announcements.js';
import * as dictionaries from '../domain/dictionaries.js';
import * as sharedResources from '../domain/resources.js';
import { deleteUser, isBootstrapAdmin } from '../domain/people.js';
import { usageOf } from '../payments/usage.js';
import * as reports from '../domain/reports.js';
import { normalizeTimezone } from '../domain/timezone.js';
import * as reportSchedules from '../domain/report-schedules.js';
import * as joining from '../domain/joining.js';
import { locationOf } from '../domain/gateway-location.js';
import { accessView, limitsView } from '../domain/subscription-overrides.js';

const r = new Router();

// the workspaces whose operations someone may follow on the gateway pages (null: all, for an
// installation administrator)
async function visibleWorkspaces(ctx) {
  if (ctx.user?.is_admin) return null;
  return (await identity.listWorkspacesFor(ctx.user)).filter((w) => ['admin', 'producer'].includes(w.role)).map((w) => w.id);
}

// a viewer reads the dashboards and the reports of a workspace, and nothing else: the routes it may
// call name it, every other one refuses it
const VIEW = ['admin', 'producer', 'viewer'];

async function ws(ctx, params, roles = ['admin', 'producer']) {
  const c = await identity.workspaceContext(ctx, params.ws);
  identity.requireRole(c, roles);
  return c;
}

// the administrators of a workspace — and the administrators of the installation
const requireWorkspaceAdmin = (c) => identity.requireRole(c, ['admin']);

async function apiOf(c, params, { manage = false } = {}) {
  const api = await apis.getApi(c.workspace.id, params.api);
  if (manage) await apis.requireManageApi(c, api);
  return api;
}

function mask(secret) {
  if (!secret) return secret;
  return secret.slice(0, 4) + '••••••••' + secret.slice(-4);
}

// ---------------------------------------------------------------- me & tokens

// a workspace as the api answers it: with the public url of its portal
const withPortal = (w) => ({ ...identity.maskWorkspace(w), portal_url: portalUrl(w.slug) });

r.get('/me', async ({ ctx }) => {
  identity.requireUser(ctx);
  const workspaces = (await identity.listWorkspacesFor(ctx.user)).map(withPortal);
  // the backoffice of the gateway, when it is known: the console links the entities it projects there
  const backoffice = (await gatewaySettings()).backofficeUrl || null;
  return { user: identity.publicUser(ctx.user), workspaces, installation: { tenancy: config.tenancy, portal: currentForm(), otoroshi_backoffice: backoffice ? backoffice.replace(/\/$/, '') : null } };
});

r.get('/me/tokens', async ({ ctx }) => {
  identity.requireUser(ctx);
  return identity.listApiTokens(ctx.user.id);
});

r.post('/me/tokens', async ({ ctx, body }) => {
  identity.requireUser(ctx);
  const t = await identity.createApiToken(ctx.user.id, body.name);
  await audit(ctx, { action: 'token.create', entityKind: 'token', entityId: t.id, summary: `api token ${t.name} created` });
  return t;
});

r.delete('/me/tokens/:id', async ({ ctx, params }) => {
  identity.requireUser(ctx);
  await identity.deleteApiToken(ctx.user.id, params.id);
  return { deleted: true };
});

// ---------------------------------------------------------------- installation settings

r.get('/settings', async ({ ctx }) => {
  identity.requireAdmin(ctx);
  const rows = await db`select key, value, updated_at from settings`;
  const gw = await gatewaySettings();
  return {
    gateway: { ...gw, clientSecret: mask(gw.clientSecret) },
    portal: { tenancy: config.tenancy, exposure: config.portal.exposure, domain: config.portal.domain, url: portalBase(), form: currentForm(), history: portalHistory() },
    // the policy of the ingester, but never the key of its hashes
    ingest: { ...publicPolicy(await ingestPolicy()), url: config.ingest.url || `${config.publicUrl}/ingest` },
    drift: rows.find((x) => x.key === 'drift.last_run')?.value || null,
    auth: await consoleAuth().then((a) => ({
      ...a,
      oidc: { ...a.oidc, clientSecret: mask(a.oidc.clientSecret) },
      otoroshi: { ...a.otoroshi, secret: mask(a.otoroshi.secret) },
      callback: `${config.publicUrl}/backoffice/api/auth/oidc/callback`,
    })),
    email: await emailView(),
    // what the installation declares: the sections it owns, read only here, and its first values
    declared: declaredState(),
  };
});

// the email transport of the installation, its secrets masked, and what it lacks
async function emailView() {
  const e = await email.emailSettings();
  return { ...e, apiKey: mask(e.apiKey), apiSecret: mask(e.apiSecret), smtp: { ...e.smtp, password: mask(e.smtp.password) }, problems: email.emailProblems(e), ready: email.emailReady(e) };
}

r.put('/settings/:key', async ({ ctx, params, body }) => {
  identity.requireAdmin(ctx);
  // the exposure of the portals is not among them: it is set at installation (APIM_TENANCY,
  // APIM_PORTAL_EXPOSURE), since it changes the form of every public url
  if (!['gateway', 'ingest', 'auth', 'email'].includes(params.key)) throw badRequest('unknown settings key');
  // a section the installation declares changes where it is declared; a new key of the hashes of the
  // ingester stays the product's to make
  const onlyRotation = params.key === 'ingest' && Object.keys(body || {}).every((k) => k === 'rotateKey');
  if (managedSection(params.key) && !onlyRotation) throw conflict(`the ${params.key} settings are ${MANAGED_MESSAGE}`, { declared: params.key });
  const current = (await db`select value from settings where key = ${params.key}`)[0]?.value || {};
  const value = { ...current, ...body };
  if (params.key === 'auth') {
    const effective = await consoleAuth();
    const keep = (v, old) => (!v || String(v).includes('••') ? old : v);
    if (body.oidc) value.oidc = { ...current.oidc, ...body.oidc, clientSecret: keep(body.oidc.clientSecret, effective.oidc.clientSecret) };
    if (body.otoroshi) value.otoroshi = { ...current.otoroshi, ...body.otoroshi, secret: keep(body.otoroshi.secret, effective.otoroshi.secret) };
    if (value.mode === 'otoroshi' && !value.otoroshi?.secret && !effective.otoroshi.secret)
      throw badRequest('the otoroshi mode needs the secret shared with the route that exposes the console');
  }
  if (params.key === 'gateway' && (!body.clientSecret || body.clientSecret.includes('••'))) value.clientSecret = current.clientSecret || config.otoroshi.clientSecret;
  if (params.key === 'email') {
    // a masked secret sent back keeps the one there is; the transport complete, or refused
    const effective = await email.emailSettings();
    const keep = (v, old) => (v === undefined || String(v).includes('••') ? old : v);
    value.apiKey = keep(body.apiKey, effective.apiKey);
    value.apiSecret = keep(body.apiSecret, effective.apiSecret);
    value.smtp = { ...current.smtp, ...body.smtp, password: keep(body.smtp?.password, effective.smtp.password) };
    if (value.smtp.port !== undefined && value.smtp.port !== '') value.smtp.port = Number(value.smtp.port);
    const problems = email.emailProblems({ ...effective, ...value, smtp: { ...effective.smtp, ...value.smtp } });
    if (problems.length) throw badRequest(problems.join('; '));
  }
  // the policy of the ingester: checked, completed, its key kept unless rotated
  const stored = params.key === 'ingest' ? normalizeIngest(body, { ...current, key: (await ingestPolicy()).key }) : value;
  await db`insert into settings (key, value) values (${params.key}, ${sealSettings(params.key, stored)}) on conflict (key) do update set value = excluded.value, updated_at = now()`;
  invalidateGatewaySettings();
  invalidateAuthSettings();
  invalidateIngestPolicy();
  email.invalidateEmailSettings();
  // what an ingestion policy changes is a processing of personal data: the audit keeps its old and new values
  const data = params.key === 'ingest' ? { before: publicPolicy(normalizeIngest({}, current)), after: publicPolicy(stored), rotatedKey: !!body.rotateKey } : undefined;
  await audit(ctx, { action: `settings.${params.key}.update`, entityKind: 'settings', entityId: params.key, summary: `${params.key} settings updated`, data });
  return params.key === 'ingest' ? { updated: params.key, ingest: publicPolicy(stored) } : { updated: params.key };
});

// an email to an address, through the transport of the installation: what it answers
r.post('/settings/email/test', async ({ ctx, body }) => {
  identity.requireAdmin(ctx);
  const to = String(body?.to || ctx.user?.email || '').trim();
  if (!email.parseAddress(to)) throw badRequest('to: an email address');
  const out = await email.sendTestEmail(to);
  await audit(ctx, { action: 'settings.email.test', entityKind: 'settings', entityId: 'email', summary: `test email to ${to}: ${out.sent ? 'sent' : out.kept ? 'kept, no transport' : `not sent, ${out.error}`}` });
  return out;
});

// the emails sent, the ones that failed, the ones kept without a transport: searched, paged
r.get('/settings/email/deliveries', async ({ ctx, query }) => {
  identity.requireAdmin(ctx);
  return email.listDeliveries({ ...pageParams(query, { defaultLimit: 50, max: 200 }), status: query.get('status') || null });
});

// what an email says, while it is kept: a link in it may sign someone in or reset a password — read by
// an installation administrator only, and written in the audit trail
r.get('/settings/email/deliveries/:id', async ({ ctx, params }) => {
  identity.requireAdmin(ctx);
  const d = await email.readDelivery(params.id);
  if (!d) throw notFound('no such email');
  if (d.text !== null || d.html !== null)
    await audit(ctx, { action: 'email.read', entityKind: 'email', entityId: d.id, summary: `email to ${d.address} read: ${d.subject}`, data: { kind: d.kind, status: d.status } });
  return d;
});

// rolls the computed path up and applies the retention now, instead of at the next run
r.post('/settings/ingest/run', async ({ ctx }) => {
  identity.requireAdmin(ctx);
  const run = await runRetention();
  await audit(ctx, { action: 'settings.ingest.run', entityKind: 'settings', entityId: 'ingest', summary: 'ingestion rollups and retention run', data: run });
  return run;
});

// ---------------------------------------------------------------- gateway (the single cluster)

r.get('/gateway/status', async ({ ctx }) => {
  identity.requireUser(ctx);
  const [health, queue, lastDrift] = await Promise.all([
    oto.health(),
    queueStats({ workspaceIds: await visibleWorkspaces(ctx) }),
    db`select value from settings where key = 'drift.last_run'`.then((x) => x[0]?.value || null),
  ]);
  // the last push of events of the gateway: when, for anyone — its outcomes and their errors, for the
  // administrators of the installation
  const pushes = await lastPushes().catch(() => ({ last: null }));
  if (ctx.user.is_admin) {
    const ingest = await analytics.ingestStats().catch(() => null);
    return { health, queue, drift: lastDrift, ingest, pushes };
  }
  // anyone else sees the state of the gateway for its own workspaces: whether it answers, its
  // projections, its drift — not the settings of the gateway (its url, its errors) nor the volumes of
  // the installation
  const mine = (await identity.listWorkspacesFor(ctx.user)).map((w) => w.id);
  const reports = lastDrift ? (await driftReports(null)).filter((r) => r.workspace_id && mine.includes(r.workspace_id)) : [];
  const count = (status) => reports.filter((r) => r.status === status).length;
  return {
    health: { ok: health.ok, latencyMs: health.latencyMs },
    queue,
    drift: lastDrift && { at: lastDrift.at, drifted: count('drifted'), missing: count('missing') },
    pushes: { stored: pushes.stored ? { at: pushes.stored.at } : null },
  };
});

// the metrics of this instance and the state of the installation, in the text format of Prometheus
r.get('/metrics', async ({ ctx }) => {
  identity.requireAdmin(ctx);
  return metricsResponse();
});

r.get('/gateway/tasks', async ({ ctx, query }) => {
  identity.requireUser(ctx);
  return searchTasks({ status: query.get('status'), ...pageParams(query), workspaceIds: await visibleWorkspaces(ctx) });
});

r.post('/gateway/tasks/:id/retry', async ({ ctx, params }) => {
  identity.requireAdmin(ctx);
  await db`update tasks set status = 'pending', run_after = now(), attempts = 0 where id = ${params.id}`;
  await audit(ctx, { action: 'gateway.task.retry', entityKind: 'task', entityId: params.id, summary: `task ${params.id} queued again` });
  return { retried: params.id };
});

// a failed task given up: it no longer counts as waiting for someone
r.post('/gateway/tasks/:id/dismiss', async ({ ctx, params, body }) => {
  identity.requireAdmin(ctx);
  const task = await dismissTask(params.id, body.reason || `dismissed by ${ctx.user.email}`);
  if (!task) throw badRequest('only a failed task can be dismissed');
  await audit(ctx, { action: 'gateway.task.dismiss', entityKind: 'task', entityId: params.id, summary: `failed task ${task.kind} dismissed` });
  return task;
});

// infrastructure the product references but does not own
r.get('/gateway/references', async ({ ctx }) => {
  identity.requireUser(ctx);
  const [verifiers, auths, certs] = await Promise.all([
    oto.listJwtVerifiers().catch(() => []),
    oto.listAuthModules().catch(() => []),
    oto.listCertificates().catch(() => []),
  ]);
  return {
    jwtVerifiers: (verifiers || []).map((v) => ({ id: v.id, name: v.name })),
    authModules: (auths || []).map((a) => ({ id: a.id, name: a.name, type: a.type })),
    keyPairs: (certs || []).filter((c) => c.keypair).map((c) => ({ id: c.id, name: c.name })),
  };
});

// ---------------------------------------------------------------- the entities of the gateway a workspace may reference

// the kinds the plugins of the gateway reference, and what is usable; the gateway down, none of the kinds
async function entitiesView(workspaceId) {
  const types = await usable.referencedTypes().catch(() => null);
  return { gateway: !!types, types: (types || []).map((t) => ({ type: t.type, kind: t.kind, group: t.group, plugins: t.plugins })), usable: await usable.selection(workspaceId) };
}

// the entities of a kind on the gateway, but the product's own; each one usable here or not
async function candidatesView(workspaceId, type) {
  if (!type) throw badRequest('type is required: group/plural, e.g. security.otoroshi.io/auth-modules');
  const list = await usable.candidates(type, { fresh: true });
  if (!list) throw badRequest('the gateway does not answer');
  const chosen = (await usable.selection(workspaceId)).filter((s) => s.type === type);
  return list.map((e) => ({ ...e, usable: chosen.find((s) => s.id === e.id)?.scope || null }));
}

// the kinds of entity a workspace may create as shared entities: excluded by the product, or by its
// administrators
r.get('/workspaces/:ws/shared-entity-kinds', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const kinds = await usable.entityKinds(c.workspace);
  if (!kinds) throw badRequest('the gateway does not answer: its kinds of entity are needed');
  return kinds;
});
r.put('/workspaces/:ws/shared-entity-kinds', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return usable.setExcludedKinds(c, c.workspace, body?.excluded);
});

// what the backends of an api of a type may reference, field by field: the usable providers and
// models of an AI backend, the virtual servers, tool functions and connectors of an MCP one, the broker
// connections of the channels of an event one
r.get('/workspaces/:ws/backend-references/:kind', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return usable.backendOptions(c.workspace.id, params.kind);
});

// what the plans of a workspace may reference on the gateway, by what they pick: its usable JWT
// verifiers, auth modules, key pairs and CAs
r.get('/workspaces/:ws/gateway-references', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const [jwtVerifiers, authModules, certificates, aiBudgets] = await Promise.all([
    usable.usableOf(c.workspace.id, usable.JWT_VERIFIERS),
    usable.usableOf(c.workspace.id, usable.AUTH_MODULES),
    usable.usableOf(c.workspace.id, usable.CERTIFICATES),
    usable.usableOf(c.workspace.id, AI_BUDGETS).catch(() => []),
  ]);
  return {
    aiBudgets,
    jwtVerifiers,
    authModules,
    keyPairs: certificates.filter((x) => x.attributes?.keypair),
    cas: certificates.filter((x) => x.attributes?.ca),
    defaultKeyPair: usable.DEFAULT_KEY_PAIR,
  };
});

r.get('/gateway/entities', async ({ ctx }) => {
  identity.requireAdmin(ctx);
  return entitiesView(null);
});
r.get('/gateway/entities/candidates', async ({ ctx, query }) => {
  identity.requireAdmin(ctx);
  return candidatesView(null, query.get('type'));
});
// what every workspace may reference: the installation's selection, replaced
r.put('/gateway/entities', async ({ ctx, body }) => {
  identity.requireAdmin(ctx);
  return usable.setSelection(ctx, null, body?.items);
});

const pluginSummary = (p) => ({
  id: p.id,
  name: p.name,
  description: p.description,
  steps: p.plugin_steps || p.steps || [],
  categories: p.plugin_categories || [],
  defaultConfig: p.default_config ?? null,
});

// what the Threat Protection Suite of the gateway offers a plan: whether it is installed, and the
// policies a plan references (entities of the extension: consumed, never written by the product)
r.get('/gateway/threat-protection', async ({ ctx }) => {
  identity.requireUser(ctx);
  return threatProtectionCatalog();
});

r.get('/gateway/plugins', async ({ ctx }) => {
  identity.requireUser(ctx);
  return (await gatewayPlugins()).map(pluginSummary);
});

// the types of api the gateway serves: http always, the others with the extension that carries them
r.get('/gateway/api-types', async ({ ctx }) => {
  identity.requireUser(ctx);
  const { apiTypes } = await import('../otoroshi/api-types.js');
  return apiTypes();
});

// one plugin with the description of its configuration form (`config_schema` / `config_flow`,
// the description Otoroshi's own ui renders)
r.get('/gateway/plugins/:plugin', async ({ ctx, params }) => {
  identity.requireUser(ctx);
  const p = (await gatewayPlugins()).find((x) => x.id === params.plugin);
  if (!p) throw notFound(`plugin ${params.plugin} is not in the gateway's catalog`);
  return { ...pluginSummary(p), configSchema: p.config_schema || null, configFlow: p.config_flow || [] };
});

// reads a certificate pasted in the console: what it is, and how Otoroshi will see its subject
// when it signs the client certificates of an mtls plan
r.post('/certificates/inspect', async ({ ctx, body }) => {
  identity.requireUser(ctx);
  try {
    const c = readCertificate(body.pem);
    return { ...c, issuerPattern: issuerPatterns([body.pem])?.[0] || null };
  } catch (e) {
    throw badRequest(`not a readable PEM certificate: ${e.message}`);
  }
});

// reads the discovery document of an authorization server, to describe it in an oauth2-remote
// plan. Fetched by the product (an IdP inside the network is reachable), http(s) only, short.
r.post('/oidc/discovery', async ({ ctx, body }) => {
  identity.requireUser(ctx);
  let url;
  try {
    url = new URL(String(body.url || '').trim());
  } catch (e) {
    throw badRequest('give the url of the authorization server or of its discovery document');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw badRequest('an http or https url');
  if (!url.pathname.includes('.well-known')) url = new URL(`${url.href.replace(/\/$/, '')}/.well-known/openid-configuration`);
  let doc;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    doc = await res.json();
  } catch (e) {
    throw badRequest(`cannot read ${url.href}: ${e.message}`);
  }
  return {
    discoveryUrl: url.href,
    issuer: doc.issuer || null,
    jwksUrl: doc.jwks_uri || null,
    userInfoUrl: doc.userinfo_endpoint || null,
    scopes: doc.scopes_supported || [],
  };
});

// installs the data exporter that feeds the ingester: the exporter part of the setup
r.post('/gateway/exporter', async ({ ctx, body }) => {
  identity.requireAdmin(ctx);
  const report = await runSetup({ only: ['exporter'], options: body.url ? { exporterUrl: body.url } : {}, actor: ctx.user?.email });
  const part = report.parts[0];
  if (part.status === 'error') throw badRequest(part.notes.join('; '));
  await audit(ctx, { action: 'gateway.exporter.install', entityKind: 'gateway', entityId: EXPORTER_ID, summary: `data exporter ${part.actions[0]?.op}`, data: { url: report.options.exporterUrl } });
  return { id: EXPORTER_ID, url: report.options.exporterUrl, op: part.actions[0]?.op };
});

// the setup of the gateway: what the product needs there, its parts, what the last run did
r.get('/gateway/setup', async ({ ctx }) => {
  identity.requireAdmin(ctx);
  return setupState();
});

// what the gateway still lacks, for the banner of the installation administrators
r.get('/gateway/readiness', async ({ ctx }) => {
  identity.requireAdmin(ctx);
  return readiness();
});

// a run, all of it or some parts, a dry run first if asked. `otoroshi` is an Otoroshi admin key
// for this run only: never stored, never audited
// the tenants of the gateway and their teams: where the installation administrators may have a
// workspace project its entities
r.get('/gateway/locations', async ({ ctx }) => {
  identity.requireAdmin(ctx);
  const [tenants, teams] = await Promise.all([oto.listTenants().catch(() => null), oto.listTeams().catch(() => null)]);
  if (!tenants) throw new HttpError(502, 'the gateway cannot be reached');
  return {
    tenants: (tenants || []).map((t) => ({ id: t.id, name: t.name || t.id })),
    teams: (teams || []).map((t) => ({ id: t.id, name: t.name || t.id, tenant: t.tenant || t._loc?.tenant || 'default' })),
  };
});

r.post('/gateway/setup', async ({ ctx, body }) => {
  identity.requireAdmin(ctx);
  const only = Array.isArray(body.only) ? body.only : body.only ? String(body.only).split(',').map((x) => x.trim()).filter(Boolean) : null;
  const report = await runSetup({ only, dryRun: !!body.dryRun, creds: body.otoroshi || null, options: body.options || {}, actor: ctx.user?.email || 'api' });
  if (!body.dryRun) forgetReadiness();
  if (!body.dryRun)
    await audit(ctx, {
      action: 'gateway.setup',
      entityKind: 'gateway',
      entityId: 'setup',
      summary: `gateway setup: ${report.parts.map((p) => `${p.part} ${p.status}`).join(', ')}`,
      data: { only, withAdminKey: !!body.otoroshi?.clientId, options: report.options, parts: report.parts.map((p) => ({ part: p.part, status: p.status, actions: p.actions.map((a) => ({ op: a.op, kind: a.kind, id: a.id })) })) },
    });
  return report;
});

r.post('/gateway/drift', async ({ ctx }) => {
  identity.requireUser(ctx);
  return runDriftDetection();
});

// every report of the installation: the gateway is one cluster for all the workspaces
// the drift of the workspaces one administers or produces in, and the apis of the gateway no workspace
// manages: what a producer may adopt. Not for a consumer, nor a viewer
async function requireGatewayReader(ctx) {
  identity.requireUser(ctx);
  const mine = await visibleWorkspaces(ctx);
  if (mine && !mine.length) throw forbidden('the administrators and the producers of a workspace only');
  return mine;
}

r.get('/gateway/drift-reports', async ({ ctx }) => {
  const mine = await requireGatewayReader(ctx);
  const reports = await driftReports(null);
  return mine ? reports.filter((r) => !r.workspace_id || mine.includes(r.workspace_id)) : reports;
});

r.get('/gateway/unmanaged-apis', async ({ ctx }) => {
  await requireGatewayReader(ctx);
  return unmanagedApis();
});

// ---------------------------------------------------------------- users (an admin only sees members of its workspaces)

// the accounts of the installation (an installation admin) or of the workspaces the caller administers,
// searched (email, name, tags) and paged on the server; each with its memberships in those workspaces —
// the console's, the portal's. ?access=console: the installation administrators and the members of a
// console; ?access=portal: the users of a portal — a person may be both
r.get('/users', async ({ ctx, query }) => {
  identity.requireUser(ctx);
  const { limit, offset, q } = pageParams(query, { defaultLimit: 50 });
  const access = query.get('access') || null;
  if (access && !identity.SIDES[access]) throw badRequest('access must be console or portal');
  const pattern = q ? likePattern(q.toLowerCase()) : null;
  const mine = ctx.user.is_admin ? db`true` : db`m.workspace_id in (select workspace_id from workspace_members where user_id = ${ctx.user.id} and role = 'admin')`;
  const visible = ctx.user.is_admin ? db`true` : db`u.id in (select m.user_id from workspace_members m where ${mine})`;
  const matches = db`(${pattern}::text is null or lower(u.email) like ${pattern} or lower(u.name) like ${pattern} or lower(u.tags::text) like ${pattern})`;
  const member = (roles) => db`exists (select 1 from workspace_members m where m.user_id = u.id and m.role = any(${identity.rolesArray(roles)}::text[]) and ${mine})`;
  const side = access === 'console' ? db`(u.is_admin or ${member(identity.CONSOLE_ROLES)})` : access === 'portal' ? member(identity.PORTAL_ROLES) : db`true`;
  const [items, [{ total }]] = await Promise.all([
    db`select u.id, u.email, u.name, u.tags, u.is_admin, u.created_at,
        coalesce((select json_agg(json_build_object('workspace', w.slug, 'name', w.name, 'role', m.role) order by w.name)
          from workspace_members m join workspaces w on w.id = m.workspace_id where m.user_id = u.id and ${mine}), '[]') as memberships
      from users u where ${visible} and ${matches} and ${side} order by u.email limit ${limit} offset ${offset}`,
    db`select count(*)::int as total from users u where ${visible} and ${matches} and ${side}`,
  ]);
  // a bootstrap administrator is made again at start: it is not deleted from here
  return { items: items.map((u) => ({ ...u, bootstrap: isBootstrapAdmin(u) })), total, limit, offset };
});

r.post('/users', async ({ ctx, body }) => {
  identity.requireAdmin(ctx);
  const u = await identity.createUser({ email: body.email, name: body.name, password: body.password, isAdmin: !!body.is_admin, tags: body.tags || [] });
  await audit(ctx, { action: 'user.create', entityKind: 'user', entityId: u.id, summary: `user ${u.email} created` });
  return identity.publicUser(u);
});

r.put('/users/:id', async ({ ctx, params, body }) => {
  identity.requireAdmin(ctx);
  const u = await identity.findUser(params.id);
  if (!u) throw notFound('user not found');
  const hash = body.password ? await Bun.password.hash(body.password) : u.password_hash;
  const rows = await db`update users set name = ${body.name ?? u.name}, tags = ${body.tags ?? u.tags}, is_admin = ${body.is_admin ?? u.is_admin},
    password_hash = ${hash}, updated_at = now() where id = ${u.id} returning *`;
  await audit(ctx, { action: 'user.update', entityKind: 'user', entityId: u.id, summary: `user ${u.email} updated` });
  // the keys whose fields compute from the person follow, in each of their workspaces
  const paths = changedPaths('user', u, rows[0]);
  if (paths.length) for (const m of await db`select workspace_id from workspace_members where user_id = ${u.id}`) await subscriptionFields.followComputed(ctx, m.workspace_id, 'user', [u.id], paths, { what: `${u.email} changed` });
  return identity.publicUser(rows[0]);
});

// the sessions of a person — the console, the portals —, where they were opened from, with what, since when,
// last used: an installation administrator reads them, a processing of personal data traced as such, and ends
// one, or all of them (the person is signed out there at once)
const someone = async (id) => {
  const u = (await identity.findUser(id)) || (await identity.findUserByEmail(id));
  if (!u) throw notFound('user not found');
  return u;
};
r.get('/users/:id/sessions', async ({ ctx, params }) => {
  identity.requireAdmin(ctx);
  const u = await someone(params.id);
  const list = await identity.listSessions(u.id);
  await audit(ctx, { action: 'user.sessions.read', entityKind: 'user', entityId: u.id, summary: `the sessions of ${u.email} read` });
  return list;
});
r.delete('/users/:id/sessions', async ({ ctx, params }) => {
  identity.requireAdmin(ctx);
  return identity.endSessions(ctx, await someone(params.id));
});
r.delete('/users/:id/sessions/:handle', async ({ ctx, params }) => {
  identity.requireAdmin(ctx);
  return identity.endSessions(ctx, await someone(params.id), params.handle);
});

// a person deleted: their personal applications closed and deleted, their access gone (server/domain/people.js)
r.delete('/users/:id', async ({ ctx, params }) => {
  identity.requireAdmin(ctx);
  const u = (await identity.findUser(params.id)) || (await identity.findUserByEmail(params.id));
  if (!u) throw notFound('user not found');
  return deleteUser(ctx, u);
});

// ---------------------------------------------------------------- workspaces

r.get('/workspaces', async ({ ctx }) => {
  identity.requireUser(ctx);
  return (await identity.listWorkspacesFor(ctx.user)).map(withPortal);
});

r.post('/workspaces', async ({ ctx, body }) => {
  identity.requireAdmin(ctx);
  return withPortal(await identity.createWorkspace(ctx, body));
});

r.get('/workspaces/:ws', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return { ...withPortal(c.workspace), role: c.role };
});

// the maintenance of the portal of a workspace: { "enabled": true, "message": { "en": "…", "fr": "…" } } — a
// message shown to its visitors, its administrators alone signing in meanwhile
r.put('/workspaces/:ws/portal/maintenance', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  const updated = await identity.updateWorkspace(c, c.workspace, { portal: { maintenance: body } });
  return updated.portal.maintenance;
});

r.put('/workspaces/:ws', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  if (body.metadata !== undefined) body.metadata = await metadata.checkValues(c.workspace.id, 'workspace', body.metadata);
  if (body.portal?.joining !== undefined) {
    body.portal.joining = joining.normalizeJoining(body.portal.joining);
    await joining.checkJoiningEndpoints(c.workspace.id, body.portal.joining);
  }
  return withPortal(await identity.updateWorkspace(c, c.workspace, body));
});

// ---------------------------------------------------------------- the design of the portal

// the draft, the published version and what differs; the producers read it, the administrators edit
r.get('/workspaces/:ws/portal/design', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return portalDesign.designState(c.workspace);
});
r.put('/workspaces/:ws/portal/design', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return portalDesign.saveDraft(c, c.workspace, body);
});
r.post('/workspaces/:ws/portal/publish', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return portalDesign.publishDesign(c, c.workspace, body);
});
r.get('/workspaces/:ws/portal/versions', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return portalDesign.listVersions(c.workspace.id, pageParams(query, { defaultLimit: 50 }));
});
r.get('/workspaces/:ws/portal/versions/:n', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return portalDesign.getVersion(c.workspace.id, params.n);
});
r.post('/workspaces/:ws/portal/versions/:n/restore', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return portalDesign.restoreVersion(c, c.workspace, params.n);
});
// the files of the design: uploaded as base64, read back by their digest
r.post('/workspaces/:ws/portal/assets', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return portalDesign.storeAsset(c, c.workspace, body);
});
r.get('/workspaces/:ws/portal/assets/:hash', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  const a = await portalDesign.getAsset(c.workspace.id, params.hash);
  return { hash: params.hash, contentType: a.content_type, size: a.size, data: Buffer.from(a.data).toString('base64') };
});
// the declarative document of the design (the draft), and its apply — the cli and the catalogs
r.get('/workspaces/:ws/portal/document', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return portalDesign.portalDocument(c.workspace);
});
r.post('/workspaces/:ws/portal/apply', async ({ ctx, params, body, query }) => {
  const c = await ws(ctx, params, ['admin']);
  return portalDesign.applyPortalDocument(c, c.workspace, body, { managedBy: query.get('managed_by') || null, publish: query.get('publish') === 'true', comment: query.get('comment') || '', force: query.get('force') === 'true' });
});
// scripts on the portal: off by default; allowing them acknowledges what they can do
r.get('/workspaces/:ws/portal/scripts', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return { ...portalDesign.scriptsOf(c.workspace), warning: portalDesign.SCRIPTS_WARNING };
});
r.put('/workspaces/:ws/portal/scripts', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return portalDesign.setScripts(c, c.workspace, body);
});
// a link to the portal showing the draft, for an hour
// the emails of the portal its design sets: each kind with its variables, the product's text in each language
// of the portal — what a text starts from —, and the languages the draft sets it in
r.get('/workspaces/:ws/portal/emails', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const draft = await portalDesign.draftOf(c.workspace);
  const languages = [...new Set([...(c.workspace.portal?.languages || []), 'en'])];
  const { PORTAL_EMAIL_KINDS, defaultText, samplesOf, variablesOf } = await import('../domain/portal-emails.js');
  const { accountTemplate } = await import('../domain/accounts.js');
  const { EMAIL_WORDS, langOf } = await import('../domain/notification-texts.js');
  return {
    languages,
    footer: Object.fromEntries(languages.map((l) => [l, EMAIL_WORDS[langOf(l)].because(EMAIL_WORDS[langOf(l)].portal('{% $portal %}'))])),
    kinds: PORTAL_EMAIL_KINDS().map((kind) => ({
      kind,
      variables: variablesOf(kind),
      samples: samplesOf(kind),
      defaults: Object.fromEntries(languages.map((l) => [l, defaultText(kind, l, (lang, k) => accountTemplate(lang, k, { signup: true }))])),
      set: Object.keys(draft.emails?.kinds?.[kind] || {}),
    })),
  };
});

// an email of the portal as its consumers would read it: the draft of the design, a text being written in place
// of its own — or none, the product's —, sample values
r.post('/workspaces/:ws/portal/emails/preview', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const { PORTAL_EMAIL_KINDS, defaultText, samplesOf, writePortalEmail, normalizeEmails } = await import('../domain/portal-emails.js');
  const { accountTemplate } = await import('../domain/accounts.js');
  const { EMAIL_WORDS, langOf } = await import('../domain/notification-texts.js');
  const kind = String(body?.kind || '');
  if (!PORTAL_EMAIL_KINDS().includes(kind)) throw badRequest(`kind: one of ${PORTAL_EMAIL_KINDS().join(', ')}`);
  const lang = langOf(body?.lang);
  const draft = await portalDesign.draftOf(c.workspace);
  const emails = normalizeEmails({
    layout: { footer: { ...(draft.emails?.layout?.footer || {}), ...(typeof body?.footer === 'string' ? { [lang]: body.footer } : {}) } },
    kinds: { ...(draft.emails?.kinds || {}), ...(body?.subject !== undefined || body?.body !== undefined ? { [kind]: { ...(draft.emails?.kinds?.[kind] || {}), [lang]: { subject: body.subject || '', body: body.body || '' } } } : {}) },
  });
  const base = String(portalUrl(c.workspace.slug) || `${config.publicUrl}/${c.workspace.slug}/`).replace(/\/$/, '');
  const name = draft.texts?.title?.[lang] || draft.texts?.title?.en || c.workspace.name;
  const words = EMAIL_WORDS[lang];
  // the preview: the name the draft gives the portal
  const fallback = defaultText(kind, lang, (l, k) => accountTemplate(l, k, { signup: true }));
  return writePortalEmail({ design: { ...draft, emails }, base, portalName: name, kind, lang, values: samplesOf(kind), fallback, footer: words.because(words.portal(name)) });
});

r.post('/workspaces/:ws/portal/preview', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  const token = portalDesign.previewToken(c.workspace);
  const base = withPortal(c.workspace).portal_url;
  return { token, url: `${String(base).replace(/\/$/, '')}/?preview=${encodeURIComponent(token)}`, expires_in: 3600 };
});

// what the workspace sends by email: to the people of its portal, to its producers, kind by kind; and
// whether the installation has a transport to send it with
r.get('/workspaces/:ws/email', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  const t = await email.emailSettings();
  return { ...email.normalizeWorkspaceEmail(c.workspace.email), kinds: email.EMAIL_KINDS, transport: { transport: t.transport, ready: email.emailReady(t) } };
});

r.put('/workspaces/:ws/email', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  const before = email.normalizeWorkspaceEmail(c.workspace.email);
  const next = email.normalizeWorkspaceEmail({ ...before, ...(body || {}) });
  await db`update workspaces set email = ${next}, updated_at = now() where id = ${c.workspace.id}`;
  const said = (f) => (next[f].enabled ? `on${Object.keys(next[f].kinds).length ? `, ${Object.keys(next[f].kinds).length} kind(s) off` : ''}` : 'off');
  await audit(c, { action: 'workspace.email.update', workspaceId: c.workspace.id, entityKind: 'workspace', entityId: c.workspace.id, summary: `email to the people of the portal ${said('portal')}, to the producers ${said('console')}`, data: { before, after: next } });
  return next;
});

// the conversations of the people of the portal with the workspace: the ones one answers — all of them
// for its administrators, the ones routed to their teams for its producers
const conversationOf = async (c, params) => {
  const conv = await messages.getConversation(c.workspace.id, params.conversation);
  if (!(await messages.canAnswer(c, conv))) throw forbidden('this conversation is routed to another team');
  return conv;
};

r.get('/workspaces/:ws/conversations', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return messages.listForWorkspace(c, { ...pageParams(query, { defaultLimit: 25, max: 100 }), status: query.get('status') || null });
});

r.get('/workspaces/:ws/conversations/unread', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return { count: await messages.unreadForWorkspace(c) };
});

r.get('/workspaces/:ws/conversations/:conversation', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return messages.thread(await conversationOf(c, params), c.user);
});

r.post('/workspaces/:ws/conversations/:conversation/messages', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return messages.addMessage(c, await conversationOf(c, params), 'workspace', body?.body);
});

r.post('/workspaces/:ws/conversations/:conversation/close', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return messages.setStatus(c, await conversationOf(c, params), 'closed');
});

r.post('/workspaces/:ws/conversations/:conversation/reopen', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return messages.setStatus(c, await conversationOf(c, params), 'open');
});

// the decision endpoints of a workspace: the third-party systems the validation of a plan asks over HTTP, their
// requests signed as the webhooks — read by its producers (to name one in a step), managed by its administrators
const decisionOf = async (c, params) => decisionEndpoints.getEndpoint(c.workspace.id, params.endpoint);
r.get('/workspaces/:ws/decision-endpoints', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return decisionEndpoints.listEndpoints(c.workspace.id);
});
r.post('/workspaces/:ws/decision-endpoints', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return decisionEndpoints.createEndpoint(c, c.workspace.id, body || {});
});
r.get('/workspaces/:ws/decision-endpoints/:endpoint', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return decisionEndpoints.showEndpoint(await decisionOf(c, params));
});
r.put('/workspaces/:ws/decision-endpoints/:endpoint', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return decisionEndpoints.updateEndpoint(c, await decisionOf(c, params), body || {});
});
r.delete('/workspaces/:ws/decision-endpoints/:endpoint', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  await decisionEndpoints.deleteEndpoint(c, await decisionOf(c, params));
  return { deleted: true };
});
r.post('/workspaces/:ws/decision-endpoints/:endpoint/secret', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return decisionEndpoints.revealSecret(c, await decisionOf(c, params));
});
r.post('/workspaces/:ws/decision-endpoints/:endpoint/rotate', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return decisionEndpoints.rotateSecret(c, await decisionOf(c, params));
});

// the outgoing webhooks of a workspace: its events sent to endpoints, signed, retried, replayed — an
// administrator's
const hookOf = async (c, params) => webhooks.getEndpoint(c.workspace.id, params.webhook);

r.get('/workspaces/:ws/webhooks', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.listEndpoints(c.workspace.id);
});

// the types an endpoint may take: the actions the trail of the workspace has recorded
r.get('/workspaces/:ws/webhook-types', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.eventTypes(c.workspace.id);
});

r.post('/workspaces/:ws/webhooks', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.createEndpoint(c, c.workspace.id, body || {});
});

r.get('/workspaces/:ws/webhooks/:webhook', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.showEndpoint(await hookOf(c, params));
});

r.put('/workspaces/:ws/webhooks/:webhook', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.updateEndpoint(c, await hookOf(c, params), body || {});
});

r.delete('/workspaces/:ws/webhooks/:webhook', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  await webhooks.deleteEndpoint(c, await hookOf(c, params));
  return { deleted: true };
});

r.post('/workspaces/:ws/webhooks/:webhook/secret', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.revealSecret(c, await hookOf(c, params));
});

r.post('/workspaces/:ws/webhooks/:webhook/rotate', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.rotateSecret(c, await hookOf(c, params));
});

r.post('/workspaces/:ws/webhooks/:webhook/test', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.sendTest(c, await hookOf(c, params));
});

r.get('/workspaces/:ws/webhooks/:webhook/deliveries', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.listDeliveries(await hookOf(c, params), { ...pageParams(query, { defaultLimit: 50, max: 200 }), status: query.get('status') || null });
});

r.get('/workspaces/:ws/webhooks/:webhook/deliveries/:delivery', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.delivery(await hookOf(c, params), params.delivery);
});

r.post('/workspaces/:ws/webhooks/:webhook/deliveries/:delivery/redeliver', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.redeliver(c, await hookOf(c, params), params.delivery);
});

r.post('/workspaces/:ws/webhooks/:webhook/recover', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return webhooks.recover(c, await hookOf(c, params), body?.since);
});

r.delete('/workspaces/:ws', async ({ ctx, params }) => {
  identity.requireAdmin(ctx);
  const c = await ws(ctx, params, ['admin']);
  const n = (await db`select count(*)::int as c from apis where workspace_id = ${c.workspace.id}`)[0].c;
  if (n > 0) throw badRequest('delete the apis of this workspace first');
  await identity.deleteWorkspace(c, c.workspace);
  return { deleted: true };
});

// ?side=console: its admins, producers and viewers; ?side=portal: the consumers of its portal
r.get('/workspaces/:ws/members', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  const members = await identity.listMembers(c.workspace.id, { side: query.get('side') || null });
  // the answers given on the way in, and what the administrators fill, are theirs to read
  if (ctx.user?.is_admin || c.role === 'admin') return members;
  return members.map(({ metadata, ...m }) => m);
});

r.post('/workspaces/:ws/members', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  let user = body.user_id ? await identity.findUser(body.user_id) : await identity.findUserByEmail(body.email || '');
  if (!user) {
    if (!body.email) throw badRequest('email is required');
    user = await identity.createUser({ email: body.email, name: body.name, password: body.password || crypto.randomUUID() });
  }
  await identity.addMember(c.workspace.id, user.id, body.role || 'consumer', { by: ctx.user?.email || null });
  await audit(c, { action: 'workspace.member.set', entityKind: 'user', entityId: user.id, summary: `${user.email} is ${body.role || 'consumer'}` });
  return { user_id: user.id, role: body.role || 'consumer' };
});

// the metadata of a membership: the answers given on the way in, and the member fields the
// administrators fill
r.put('/workspaces/:ws/members/:user/metadata', async ({ ctx, params, body, query }) => {
  const c = await ws(ctx, params, ['admin']);
  const values = await metadata.checkValues(c.workspace.id, 'member', body || {}, { requireAll: false });
  const before = (await db`select metadata from workspace_members where workspace_id = ${c.workspace.id} and user_id = ${params.user}`)[0]?.metadata || {};
  const paths = changedPaths('user', { metadata: before }, { metadata: values });
  // the keys whose fields compute from the metadata of the person follow — ?dry_run=true says how many, before
  if (query.get('dry_run') === 'true') return { dry_run: true, keys: await subscriptionFields.followComputed(c, c.workspace.id, 'user', [params.user], paths, { dryRun: true }) };
  const saved = await identity.setMemberMetadata(c.workspace.id, params.user, values);
  await audit(c, { action: 'workspace.member.metadata', entityKind: 'user', entityId: params.user, summary: 'member metadata updated' });
  await subscriptionFields.followComputed(c, c.workspace.id, 'user', [params.user], paths, { what: 'the metadata of the person who asked for them changed' });
  return saved;
});

// ---------------------------------------------------------------- the entities of the gateway it may reference

r.get('/workspaces/:ws/gateway-entities', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return entitiesView(c.workspace.id);
});
r.get('/workspaces/:ws/gateway-entities/candidates', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, ['admin']);
  return candidatesView(c.workspace.id, query.get('type'));
});
// what the workspace may reference — its own selection, replaced; the installation's stays
r.put('/workspaces/:ws/gateway-entities', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return usable.setSelection(c, c.workspace.id, body?.items);
});
// what a field of a plugin form offers: ?from=<its optionsFrom>
r.get('/workspaces/:ws/gateway-entities/options', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  return usable.optionsFor(c.workspace.id, query.get('from'));
});

// ---------------------------------------------------------------- the people who ask to join the portal

// the requests, for the administrators of the workspace: who asks, their answers, the decisions
r.get('/workspaces/:ws/membership-requests', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, ['admin']);
  return joining.listRequests(c.workspace.id, { ...pageParams(query, { defaultLimit: 50, max: 200 }), status: query.get('status') || null });
});

r.get('/workspaces/:ws/membership-requests/:request', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return joining.requestDetail(c.workspace.id, params.request);
});

// a request waiting at a step: its administrators decide that step — the review, or another in its place —, the next
// one starting when there is one; a request rejected is accepted afterwards, at once
r.post('/workspaces/:ws/membership-requests/:request/accept', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  const req = await joining.getRequest(c.workspace.id, params.request);
  if (req.status === 'pending' && req.process) {
    await workflow.decideStep(c, await workflow.loadRequest('membership', req.id), { accept: true, message: body?.message || '', given: body?.metadata ? { metadata: body.metadata } : {} });
    return joining.requestDetail(c.workspace.id, req.id);
  }
  return joining.acceptRequest(c, req, { message: body?.message || '' });
});

r.post('/workspaces/:ws/membership-requests/:request/reject', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  const req = await joining.getRequest(c.workspace.id, params.request);
  const retry = body?.retry || 'delay';
  if (!joining.RETRY.includes(retry)) throw badRequest(`retry is one of ${joining.RETRY.join(', ')}`);
  if (req.status === 'pending' && req.process) {
    // never again: the administrators say so, whatever step they decide
    await workflow.decideStep(c, await workflow.loadRequest('membership', req.id), { accept: false, message: body?.message || '', closing: { retry } });
    return joining.requestDetail(c.workspace.id, req.id);
  }
  return joining.rejectRequest(c, req, { message: body?.message || '', retry });
});

// a step that failed, or links nobody answered: run again
r.post('/workspaces/:ws/membership-requests/:request/step/retry', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  const req = await joining.getRequest(c.workspace.id, params.request);
  await workflow.retryStep(c, await workflow.loadRequest('membership', req.id));
  return joining.requestDetail(c.workspace.id, req.id);
});

r.delete('/workspaces/:ws/members/:user', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  await identity.removeMember(c.workspace.id, params.user);
  await audit(c, { action: 'workspace.member.remove', entityKind: 'user', entityId: params.user, summary: `member removed` });
  return { deleted: true };
});

// ---------------------------------------------------------------- teams

// ?side=console: the teams of the console; ?side=portal: the personal teams of the users of the portal,
// and the teams they make there
r.get('/workspaces/:ws/teams', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  // ?user=: the teams of a user — where an application is made for them
  return identity.listTeams(c.workspace.id, query.get('user') || null, { side: query.get('side') || null });
});

// a team made here is a team of the console; the portal's are made on the portal
r.post('/workspaces/:ws/teams', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  if (body.owner_id && !identity.CONSOLE_ROLES.includes(await identity.membership(c.workspace.id, body.owner_id))) throw badRequest('the owner of a team of the console is a member of the console');
  return identity.createTeam(c, c.workspace.id, { name: body.name, description: body.description, ownerId: body.owner_id || ctx.user.id, side: 'console' });
});

// a team, its members; a team of the portal, who sees its secrets and — for whoever manages it — its
// invitations waiting
r.get('/workspaces/:ws/teams/:team', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const t = await identity.findTeam(c.workspace.id, params.team);
  if (!t) throw notFound('team not found');
  return teams.teamView(c, t);
});

r.put('/workspaces/:ws/teams/:team', async ({ ctx, params, body, query }) => {
  const c = await ws(ctx, params);
  const t = await identity.findTeam(c.workspace.id, params.team);
  if (!t) throw notFound('team not found');
  await identity.requireManageTeam(c, t);
  // the keys whose fields compute from the team follow — ?dry_run=true says how many, before
  if (query.get('dry_run') === 'true') return { dry_run: true, keys: await subscriptionFields.followComputed(c, c.workspace.id, 'team', [t.id], changedPaths('team', t, { ...t, name: body.name ?? t.name }), { dryRun: true }) };
  const updated = await identity.updateTeam(c, t, body);
  await subscriptionFields.followComputed(c, c.workspace.id, 'team', [t.id], changedPaths('team', t, updated), { what: `team ${updated.name} changed` });
  return updated;
});

r.delete('/workspaces/:ws/teams/:team', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  const t = await identity.findTeam(c.workspace.id, params.team);
  if (!t) throw notFound('team not found');
  await identity.deleteTeam(c, t);
  return { deleted: true };
});

r.post('/workspaces/:ws/teams/:team/members', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const t = await identity.findTeam(c.workspace.id, params.team);
  if (!t) throw notFound('team not found');
  await identity.requireManageTeam(c, t);
  let userId = body.user_id;
  if (!userId && body.email) {
    const u = await identity.findUserByEmail(body.email);
    if (!u) throw notFound('no user with this email');
    userId = u.id;
  }
  // a member of a team of the portal changes role there, the team keeping an owner; an administrator adds a
  // user of the portal at once — they never wait
  if (t.side === 'portal' && (await teams.roleIn(t.id, userId))) return teams.setRole(c, t, userId, body.role || 'member');
  await identity.setTeamMember(c, t, userId, body.role || 'member');
  return identity.teamMembers(t.id);
});

// a member removed. From a team of the portal as its owners would: the team keeps an owner, is closed when
// left by everyone, and ?rotate=true makes the secrets the member could see anew
r.delete('/workspaces/:ws/teams/:team/members/:user', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  const t = await identity.findTeam(c.workspace.id, params.team);
  if (!t) throw notFound('team not found');
  await identity.requireManageTeam(c, t);
  if (t.side === 'portal' && !t.personal) {
    const out = await teams.removeMember(c, t, params.user, { rotate: ['true', '1'].includes(query.get('rotate')) });
    return { ...out, members: out.closed ? [] : await identity.teamMembers(t.id) };
  }
  await identity.removeTeamMember(c, t, params.user);
  return identity.teamMembers(t.id);
});

// the invitations of a team of the portal: its owners invite there, an administrator too, and takes one back
r.get('/workspaces/:ws/teams/:team/invitations', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const t = await identity.findTeam(c.workspace.id, params.team);
  if (!t || t.side !== 'portal') throw notFound('team not found');
  await identity.requireManageTeam(c, t);
  return teams.listInvitations(t.id);
});

r.post('/workspaces/:ws/teams/:team/invitations', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const t = await identity.findTeam(c.workspace.id, params.team);
  if (!t) throw notFound('team not found');
  return teams.invite(c, c.workspace, t, { email: body.email, role: body.role || 'member', lang: body.lang });
});

r.delete('/workspaces/:ws/teams/:team/invitations/:id', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const t = await identity.findTeam(c.workspace.id, params.team);
  if (!t) throw notFound('team not found');
  return teams.cancelInvitation(c, t, params.id);
});

// ---------------------------------------------------------------- access on request

// the requests of the teams of the portal — the access to an API or a plan listed on request, a plan out of
// self-service —, beside the subscriptions to review: by status, of an API, searched and paged
r.get('/workspaces/:ws/access-requests', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  const status = ['pending', 'accepted', 'rejected'].includes(query.get('status')) ? query.get('status') : null;
  return access.listRequests(c.workspace.id, { ...pageParams(query), status, apiId: query.get('api') || null });
});
r.get('/workspaces/:ws/access-requests/:id', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return access.getRequest(c.workspace.id, params.id);
});
// decided by who manages the API: the team obtains the access, or its application a subscription to the plan —
// granted: { "skip_validation": true, "payment": "offered|consumer" }
const accessDecision = (fn) => async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  const req = await access.getRequest(c.workspace.id, params.id);
  await apis.requireManageApi(c, await apis.getApi(c.workspace.id, req.api_id));
  return fn(c, req, body || {});
};
r.post('/workspaces/:ws/access-requests/:id/accept', accessDecision((c, req, b) => access.acceptRequest(c, req, { message: b.message, grant: { skip_validation: b.skip_validation, payment: b.payment } }, { requestSubscription: subscriptions.requestSubscription })));
r.post('/workspaces/:ws/access-requests/:id/reject', accessDecision((c, req, b) => access.rejectRequest(c, req, { message: b.message })));

// the teams that have the access to an API and to its plans; given to a team directly, or taken back
r.get('/workspaces/:ws/apis/:api/access', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return access.accessOf(await apiOf(c, params));
});
r.post('/workspaces/:ws/apis/:api/access', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  return access.grantAccess(c, await apiOf(c, params, { manage: true }), { teamId: body.team_id, planId: body.plan_id || null });
});
r.delete('/workspaces/:ws/apis/:api/access/:team', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  return access.revokeAccess(c, await apiOf(c, params, { manage: true }), { teamId: params.team, planId: query.get('plan') || null });
});

// ---------------------------------------------------------------- apis

r.get('/workspaces/:ws/apis', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  return apis.listApis(c.workspace.id, { q: query.get('q'), teamId: query.get('team'), lifecycle: query.get('lifecycle'), type: query.get('type') });
});

// a producer makes an api for one of its own teams only — created or adopted from the gateway
async function requireOwnTeam(c, ctx, teamId) {
  if (teamId && c.role === 'producer' && !(await identity.isTeamMember(teamId, ctx.user.id))) throw forbidden('you are not a member of this team');
}

r.post('/workspaces/:ws/apis', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  await requireOwnTeam(c, ctx, body.team_id);
  return apis.createApi(c, c.workspace.id, body);
});

r.get('/workspaces/:ws/apis/:api', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  const [status, pending, versions, traffic] = await Promise.all([
    deployments.deploymentStatus(api),
    apis.pendingChanges(api),
    apis.versionsOf(c.workspace.id, api.slug),
    // a call of it seen by the analytics, and an event of the gateway at all: what the page of the api says
    analytics.trafficOf(api.id).catch(() => null),
  ]);
  const draft = normalizeDraft(api.draft);
  return {
    ...api,
    draft,
    base_url: await gatewayBaseUrl(draft),
    deployment: status,
    traffic,
    pending_changes: { hasChanges: pending.hasChanges, count: pending.changes?.length ?? null, base: pending.snapshot },
    validation: await apis.validateWithMetadata(c.workspace.id, draft, { apiId: api.id }),
    resolution_order: resolutionOrder(draft),
    versions,
    can_manage: await apis.canManageApi(c, api),
    // its team: who it may go to, and the hand-over waiting, if any
    team_name: api.team_id ? (await db`select name from teams where id = ${api.team_id}`)[0]?.name || null : null,
    team_choices: await apis.teamChoices(c, api),
    transfer: await apiTransfers.transferView(c, api),
    // what waits for its producers: the requests to review
    pending_subscriptions: (await db`select count(*)::int as c from subscriptions where api_id = ${api.id} and status = 'pending'`)[0].c,
  };
});

// the identity of an API: the keys whose fields compute from its name or its metadata follow — ?dry_run=true says
// how many, before
r.put('/workspaces/:ws/apis/:api', async ({ ctx, params, body, query }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  if (query.get('dry_run') === 'true') {
    const after = { ...api, ...(body.name !== undefined ? { name: splitText(body.name, await portalLanguage(c.workspace.id)).text } : {}), metadata: body.metadata !== undefined ? body.metadata : api.metadata };
    return { dry_run: true, keys: await subscriptionFields.followComputed(c, c.workspace.id, 'api', [api.id], changedPaths('api', api, after), { dryRun: true }) };
  }
  const updated = await apis.updateApi(c, api, body);
  await subscriptionFields.followComputed(c, c.workspace.id, 'api', [api.id], changedPaths('api', api, updated), { what: `API ${updated.name} changed` });
  return updated;
});

// an API handed over to a team of the console its producers are not in: asked by them, accepted or declined by
// the owners of that team or an administrator; every version goes
r.post('/workspaces/:ws/apis/:api/transfer', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return apiTransfers.askTransfer(c, await apiOf(c, params, { manage: true }), body || {});
});
r.delete('/workspaces/:ws/apis/:api/transfer', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return apiTransfers.cancelTransfer(c, await apiOf(c, params, { manage: true }));
});
r.post('/workspaces/:ws/apis/:api/transfer/accept', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return apiTransfers.acceptTransfer(c, await apiOf(c, params), body || {});
});
r.post('/workspaces/:ws/apis/:api/transfer/decline', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return apiTransfers.declineTransfer(c, await apiOf(c, params), body || {});
});

r.put('/workspaces/:ws/apis/:api/draft', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  const updated = await apis.updateApi(c, api, { draft: body.draft || body, force: body.force });
  return { draft: normalizeDraft(updated.draft), validation: await apis.validateWithMetadata(c.workspace.id, updated.draft, { apiId: api.id }), resolution_order: resolutionOrder(updated.draft) };
});

// a specification at an url, fetched by the product for a producer who designs an api: http or https,
// within 15 seconds and 5 MB
async function fetchSpecification(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    throw badRequest(`not an url: ${url}`);
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw badRequest('the specification is fetched over http or https');
  let res;
  try {
    res = await fetch(u, { headers: { accept: 'application/json, application/yaml, text/yaml, */*' }, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    throw badRequest(`cannot fetch ${u.href}: ${e.message}`);
  }
  if (!res.ok) throw badRequest(`cannot fetch ${u.href}: ${res.status}`);
  if (Number(res.headers.get('content-length') || 0) > MAX_SPEC_BYTES) throw badRequest('the specification is larger than 5 MB');
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_SPEC_BYTES) throw badRequest('the specification is larger than 5 MB');
  return new TextDecoder().decode(buf);
}

// the routes of the gateway the api may adopt: the ones made usable in the workspace, as the gateway
// has them now — whether written for the apis only, which api adopts them already —, and the ones its
// draft names; whether the gateway adopts routes at all (Otoroshi 18.3)
r.get('/workspaces/:ws/apis/:api/adoptable-routes', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  const { adoptableRoutes } = await import('../otoroshi/adopted-routes.js');
  return adoptableRoutes(c.workspace.id, api.id, api.draft);
});

// the draft designed from an OpenAPI specification — given, or at an url: its exposure, its backend,
// its resources, the specification as its documentation. A dry run says what it would be, and what the
// backend would receive, without writing it — from the draft given (the console's, not saved yet), or
// the api's; what the specification says of itself even when the design misses something (`error`)
r.post('/workspaces/:ws/apis/:api/design/openapi', async ({ ctx, params, body, query }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  if (normalizeDraft(api.draft).type !== 'http') throw badRequest('an OpenAPI specification designs the resources of an http api: the backends of this one are plugins of the gateway');
  const dryRun = query.get('dry_run') === 'true';
  const url = body.url ? String(body.url).trim() : null;
  const content = body.content ?? (url ? await fetchSpecification(url) : null);
  if (!content) throw badRequest('give the specification: its url, or its content');
  let spec;
  try {
    spec = parseOpenapi(content);
  } catch (e) {
    throw badRequest(e.message);
  }
  const summary = summaryOf(spec, url || undefined);
  // a gateway older than 18.3 does not strip a context path: the backend is designed to receive it
  const { adoptionSupported } = await import('../otoroshi/adopted-routes.js');
  const stripContextPath = typeof body.stripContextPath === 'boolean' ? body.stripContextPath : (await adoptionSupported()) === false ? false : undefined;
  let designed;
  try {
    designed = designFromOpenapi(dryRun && body.draft ? body.draft : api.draft, spec, { ...body, stripContextPath, from: url || undefined, content });
  } catch (e) {
    if (e.status) throw e;
    if (dryRun) return { dry_run: true, summary, content, error: e.message };
    throw badRequest(e.message);
  }
  const validation = await apis.validateWithMetadata(c.workspace.id, designed.draft, { apiId: api.id });
  if (dryRun) return { dry_run: true, summary, content, draft: designed.draft, report: designed.report, validation };
  const updated = await apis.updateApi(c, api, { draft: designed.draft, force: body.force });
  await audit(c, {
    action: 'api.draft.design',
    workspaceId: api.workspace_id,
    entityKind: 'api',
    entityId: api.id,
    summary: `draft of ${api.name} ${api.version} designed from its OpenAPI${url ? ` (${url})` : ''}: ${designed.report.resources} resource(s), the backend ${designed.report.backend.name}`,
  });
  return { draft: normalizeDraft(updated.draft), summary, report: designed.report, validation: await apis.validateWithMetadata(c.workspace.id, updated.draft, { apiId: api.id }) };
});

// the MCP descriptor of an MCP api, in its draft: listed by its deployed server (through the gateway, with a
// subscription the caller sees, or without a credential when a plan lets it), or given; dry_run: what it would be,
// nothing saved
r.post('/workspaces/:ws/apis/:api/design/mcp-descriptor', async ({ ctx, params, body, query }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  if (normalizeDraft(api.draft).type !== 'mcp') throw badRequest('an MCP descriptor describes an MCP server: this api is not one');
  const dryRun = query.get('dry_run') === 'true';
  let content;
  let server = null;
  if (body.from_server) {
    const snap = await deployments.deployedSnapshot(api.id);
    if (!snap) throw badRequest('this api is not deployed: there is no server to list yet');
    let authorization;
    if (body.subscription_id) {
      // only the credentials the caller can see: the subscriptions of its own applications
      const sub = await subscriptions.getSubscription(c.workspace.id, body.subscription_id);
      if (sub.api_id !== api.id) throw badRequest('this subscription is not to this api');
      await applications.requireSeeApplication(c, await applications.getApplication(c.workspace.id, sub.application_id));
      const cred = (await subscriptions.credentialsOf(sub.id)).find((x) => x.status === 'active');
      if (!cred) throw badRequest('this subscription has no active credential');
      authorization = 'Basic ' + Buffer.from(`${cred.client_id}:${cred.client_secret}`).toString('base64');
    }
    let described;
    try {
      described = await describeServer(normalizeDraft(snap.content.draft), { authorization });
    } catch (e) {
      if (e.status) throw e;
      throw badRequest(`the server could not be listed: ${e.message}`);
    }
    content = JSON.stringify(described.descriptor, null, 2);
    server = described.server;
  } else {
    if (typeof body.content !== 'string') throw badRequest('give the descriptor: its content, or from_server');
    content = body.content;
  }
  const parsed = parseMcpDescriptor(content);
  if (parsed.error) throw badRequest(`the MCP descriptor cannot be read: ${parsed.error}`);
  const summary = parsed.descriptor ? mcpDescriptorSummary(parsed.descriptor) : null;
  if (dryRun) return { dry_run: true, content, summary, server };
  const updated = await apis.updateApi(c, api, { draft: { ...api.draft, mcpDescriptor: { content } }, force: body.force });
  await audit(c, {
    action: 'api.draft.mcp-descriptor',
    workspaceId: api.workspace_id,
    entityKind: 'api',
    entityId: api.id,
    summary: summary
      ? `MCP descriptor of ${api.name} ${api.version}${body.from_server ? ' listed by its server' : ''}: ${summary.tools} tool(s), ${summary.prompts} prompt(s), ${summary.resources} resource(s)`
      : `MCP descriptor of ${api.name} ${api.version} removed`,
  });
  return { draft: normalizeDraft(updated.draft), content, summary, server, validation: await apis.validateWithMetadata(c.workspace.id, updated.draft, { apiId: api.id }) };
});

r.post('/workspaces/:ws/apis/:api/validate', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  return apis.validateWithMetadata(c.workspace.id, body.draft || body, { apiId: api.id });
});

// the endpoints the plugins of the typed backends of a draft serve under the path of their resources —
// what a resource may open to the public, what a plan may give access to: by backend ("GET /models", a
// channel…)
r.post('/workspaces/:ws/plugin-endpoints', async ({ ctx, params, body }) => {
  await ws(ctx, params, VIEW);
  const { pluginEndpoints, endpointKey } = await import('../domain/typed-docs.js');
  const d = normalizeDraft(body.draft || body);
  return Object.fromEntries(d.backends.map((b) => [b.id, pluginEndpoints(b).map((e) => ({ ...e, key: endpointKey(e) }))]).filter(([, list]) => list.length));
});

r.delete('/workspaces/:ws/apis/:api', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  const status = await deployments.deploymentStatus(api);
  let task = null;
  if (status.on_gateway) task = await deployments.purgeFromGateway(api);
  await apis.deleteApiRow(c, api);
  return { deleted: true, gateway: task ? { task: task.id, status: task.status, error: task.last_error } : null };
});

r.post('/workspaces/:ws/apis/:api/lifecycle', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  const updated = await apis.setLifecycle(c, api, body.lifecycle);
  // a lifecycle change changes the state of the projected Api: redeploy the running snapshot
  const current = await deployments.currentDeployment(api.id);
  if (current && ['published', 'deprecated'].includes(updated.lifecycle)) await deployments.deploy(c, updated, { snapshot: current.snapshot_id });
  if (updated.lifecycle === 'archived' && current) await deployments.undeploy(c, updated);
  return updated;
});

// the testers of an api on the portal: the LLM of the chat of an MCP server — its key masked
r.get('/workspaces/:ws/apis/:api/testers', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return testers.testersOf(await apiOf(c, params));
});
r.put('/workspaces/:ws/apis/:api/testers', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  return testers.setTesters(c, await apiOf(c, params, { manage: true }), body || {});
});
// the test key made by the product: the application of the API kept for it subscribed to the plan chosen, its
// request form filled — `{"plan_id": …, "metadata": {…}, "audience": "everyone|signed_in"}`; the testers reference it
r.post('/workspaces/:ws/apis/:api/testers/test-key', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  return testers.makeTestKey(c, await apiOf(c, params, { manage: true }), body || {});
});

// the catalogue as a discovery system: where an api stands (categories, featured), its reviews
r.put('/workspaces/:ws/apis/:api/placement', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  return discovery.setPlacement(c, api, body);
});

r.get('/workspaces/:ws/apis/:api/reviews', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  const list = await discovery.listReviews(c.workspace.id, api.slug, { includeHidden: true });
  const shown = list.filter((r) => !r.hidden);
  return {
    rating: shown.length ? { average: Math.round((shown.reduce((s, r) => s + r.rating, 0) / shown.length) * 10) / 10, count: shown.length } : null,
    reviews: list,
  };
});

r.post('/workspaces/:ws/apis/:api/reviews/:review/hide', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  await apiOf(c, params, { manage: true });
  return discovery.hideReview(c, c.workspace.id, params.review, body?.hidden !== false);
});

// the announcements of an api, across its versions: published at once, its subscribers told
// whether the announcements of the workspace go by email — the console says it before one is published
r.get('/workspaces/:ws/announcements/delivery', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return email.emailDelivery(c.workspace, 'portal', 'api.announcement');
});

r.get('/workspaces/:ws/apis/:api/announcements', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  return announcements.listAnnouncements(c.workspace.id, api.slug);
});

r.post('/workspaces/:ws/apis/:api/announcements', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  return announcements.createAnnouncement(c, api, body || {});
});

r.get('/workspaces/:ws/apis/:api/announcements/:announcement', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  return announcements.showAnnouncement(c.workspace.id, api.slug, params.announcement);
});

r.put('/workspaces/:ws/apis/:api/announcements/:announcement', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  const current = await announcements.getAnnouncement(c.workspace.id, api.slug, params.announcement);
  return announcements.updateAnnouncement(c, api, current, body || {});
});

r.delete('/workspaces/:ws/apis/:api/announcements/:announcement', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  const current = await announcements.getAnnouncement(c.workspace.id, api.slug, params.announcement);
  await announcements.deleteAnnouncement(c, api, current);
  return { deleted: true };
});

r.post('/workspaces/:ws/apis/:api/versions', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  return apis.newVersion(c, api, body);
});

// documentation pages
r.get('/workspaces/:ws/apis/:api/pages', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  return apis.listPages(api.id);
});
r.post('/workspaces/:ws/apis/:api/pages', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  return apis.createPage(c, api, body);
});
r.get('/workspaces/:ws/apis/:api/pages/:page', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  return apis.getPage(api.id, params.page);
});
r.put('/workspaces/:ws/apis/:api/pages/:page', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  return apis.updatePage(c, api, await apis.getPage(api.id, params.page), body);
});
r.delete('/workspaces/:ws/apis/:api/pages/:page', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  await apis.deletePage(c, api, await apis.getPage(api.id, params.page));
  return { deleted: true };
});

// snapshots & publication
r.get('/workspaces/:ws/apis/:api/changes', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return apis.pendingChanges(await apiOf(c, params));
});
r.post('/workspaces/:ws/apis/:api/publish', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  const res = await apis.publish(c, api, body);
  if (body.deploy) {
    const dep = await deployments.deploy(c, (await apis.getApi(c.workspace.id, api.id)), { snapshot: res.snapshot.id });
    return { ...res, deployment: dep };
  }
  return res;
});
r.get('/workspaces/:ws/apis/:api/snapshots', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return apis.listSnapshots((await apiOf(c, params)).id);
});
r.get('/workspaces/:ws/apis/:api/snapshots/:snap', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const snap = await apis.getSnapshot((await apiOf(c, params)).id, params.snap);
  const by = snap.published_by ? (await db`select email from users where id = ${snap.published_by}`)[0] : null;
  return { ...snap, published_by_email: by?.email || null };
});

// payments: the Stripe account a workspace sells its paid plans with (Stripe Connect), its events
r.get('/workspaces/:ws/payments', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return billing.status(c.workspace);
});
r.post('/workspaces/:ws/payments/connect', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return { url: billing.connectUrl(c, c.workspace) };
});
r.delete('/workspaces/:ws/payments', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return billing.disconnect(c, c.workspace);
});
r.get('/workspaces/:ws/payments/events', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, ['admin']);
  return billing.events(c.workspace, pageParams(query, { defaultLimit: 50 }));
});
r.post('/workspaces/:ws/payments/reconcile', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  const res = await billing.reconcile({ workspaceId: c.workspace.id });
  await audit(c, { action: 'payments.reconcile', workspaceId: c.workspace.id, entityKind: 'workspace', entityId: c.workspace.id, summary: `payments reconciled: ${res.checked} checked, ${res.changed.length} changed` });
  return res;
});

// promotion: the same snapshot on the next installation. It carries the secrets of the plans: its
// export is written in the audit trail
r.get('/workspaces/:ws/apis/:api/snapshots/:snap/promotion', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  // `deployed`: the snapshot that runs here, what a promotion usually sends on
  const snapshot = params.snap === 'deployed' ? await deployments.deployedSnapshot(api.id) : await apis.getSnapshot(api.id, params.snap);
  if (!snapshot) throw badRequest('this api is not deployed: name the snapshot to promote');
  return promotion.exportSnapshot(c, c.workspace, api, snapshot);
});
r.post('/workspaces/:ws/promotions', async ({ ctx, params, body, query }) => {
  const c = await ws(ctx, params);
  const doc = body.document || body;
  const flag = (k) => body[k] === true || query.get(k) === 'true';
  return promotion.promote(c, c.workspace, doc, { dryRun: flag('dry_run'), deploy: flag('deploy'), replaceDraft: flag('replace_draft') });
});

// deployments: the described state is not the deployed state, and the diff comes first
r.get('/workspaces/:ws/apis/:api/deployments', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  const history = await deployments.listDeployments(api.id, pageParams(query, { defaultLimit: 50 }));
  return { status: await deployments.deploymentStatus(api), history: history.items, total: history.total, limit: history.limit, offset: history.offset };
});
r.post('/workspaces/:ws/apis/:api/deploy', async ({ ctx, params, body, query }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  return deployments.deploy(c, api, { snapshot: body.snapshot, dryRun: body.dry_run || query.get('dry_run') === 'true' });
});
r.post('/workspaces/:ws/apis/:api/undeploy', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params, { manage: true });
  return deployments.undeploy(c, api);
});

// the escape hatch: the projected entity, as computed and as the gateway holds it
r.get('/workspaces/:ws/apis/:api/projection', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  const snap = await deployments.deployedSnapshot(api.id);
  const location = locationOf(c.workspace);
  const expected = snap ? buildOtoroshiApi(snap.content, { snapshotId: snap.id, snapshotNumber: snap.number, lifecycle: api.lifecycle, location }) : null;
  let actual = null;
  let error = null;
  try {
    actual = await oto.getApi(api.id);
  } catch (e) {
    error = e.message;
  }
  const gw = await gatewaySettings();
  const report = (await db`select * from drift_reports where entity_kind = 'api' and entity_id = ${api.id}`)[0] || null;
  // objects derived from the description of the api, and whether the gateway holds them
  const derived = [];
  for (const d of snap ? derivedEntities(snap.content, { location }) : []) {
    const got = await oto.getEntity(d.path, d.id).catch(() => null);
    derived.push({ kind: d.kind, id: d.id, name: d.entity.name, present: !!got });
  }
  // the deployment history of the gateway, each deployment tied to the snapshot it put live (its ref)
  const numbers = new Map((await db`select id, number from api_snapshots where api_id = ${api.id}`).map((s) => [s.id, s.number]));
  const gatewayDeployments = (actual?.deployments || []).map((d) => ({ id: d.id, at: d.at, owner: d.owner, ref: d.ref || null, snapshot_number: numbers.get(d.ref) ?? null }));
  return {
    derived,
    gateway_deployments: gatewayDeployments,
    otoroshi: { kind: 'apis.otoroshi.io/Api', id: api.id, backoffice_url: gw.backofficeUrl ? `${gw.backofficeUrl.replace(/\/$/, '')}/bo/dashboard/apis/${api.id}` : null },
    expected,
    actual,
    error,
    drift: report,
  };
});

// the execution report of a trial, as the console shows it: the steps that ran plugins, each plugin
// with its outcome, and the consumer the access validators identified. Never the raw report: it
// holds the headers of the request, credentials included.
function traceOf(report) {
  if (!report?.steps) return null;
  const outcome = (p) => p.execution_debug?.out?.result || {};
  const steps = report.steps
    .filter((s) => s.ctx?.plugins?.length)
    .map((s) => ({
      step: s.task,
      durationMs: s.duration,
      plugins: s.ctx.plugins.map((p) => ({ plugin: p.plugin, name: p.name || p.plugin.split('.').pop(), result: outcome(p).kind || null, status: outcome(p).status || null, durationMs: p.duration })),
    }));
  const validators = report.steps.find((s) => s.task === 'call-access-validator-plugins')?.ctx?.plugins || [];
  const key = validators.map((p) => p.execution_debug?.out?.ctx?.apikey || p.execution_debug?.in?.ctx?.apikey).filter(Boolean).pop();
  return {
    durationMs: report.duration,
    overheadMs: report.overhead,
    steps,
    consumer: key ? { client_id: key.clientId, plan_id: key.metadata?.plan_id || null, subscription_id: key.metadata?.apim_subscription_id || null } : null,
    last_step: report.steps[report.steps.length - 1]?.task || null,
  };
}

// the route a path goes to: the resource whose path is the longest prefix of it
function routeFor(draft, path, method) {
  const cp = draft.entrypoint.contextPath === '/' ? '' : draft.entrypoint.contextPath.replace(/\/$/, '');
  const rel = path.startsWith(cp) ? path.slice(cp.length) || '/' : path;
  const fits = (r) => (r.exact ? rel === r.path : rel === r.path || rel.startsWith(r.path === '/' ? '/' : `${r.path}/`) || r.path === '/') && (!r.methods?.length || r.methods.includes(method));
  return [...draft.resources].filter(fits).sort((a, b) => b.path.length - a.path.length)[0] || draft.resources[0];
}

// console side: replay a request through the api on the gateway — real routing, real plans, real
// keys — with Otoroshi's request tester, which answers the execution report of the call: which
// plan identified the caller, what refused it, which plugins ran
r.post('/workspaces/:ws/apis/:api/test', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  const snap = await deployments.deployedSnapshot(api.id);
  if (!snap) throw badRequest('this api is not deployed');
  const draft = normalizeDraft(snap.content.draft);
  const cp = draft.entrypoint.contextPath === '/' ? '' : draft.entrypoint.contextPath.replace(/\/$/, '');
  const path = `${cp}${(body.path || '/').startsWith('/') ? body.path || '/' : `/${body.path}`}`;
  const headers = { ...(body.headers || {}) };
  for (const k of Object.keys(headers)) if (k.toLowerCase() === 'host') delete headers[k];
  let credential = null;
  if (body.subscription_id) {
    // only the credentials the caller can see: the subscriptions of its own applications
    const sub = await subscriptions.getSubscription(c.workspace.id, body.subscription_id);
    const app = await applications.getApplication(c.workspace.id, sub.application_id);
    await applications.requireSeeApplication(c, app);
    const cred = (await subscriptions.credentialsOf(sub.id)).find((x) => x.status === 'active');
    if (!cred) throw badRequest('this subscription has no active credential');
    headers.Authorization = 'Basic ' + Buffer.from(`${cred.client_id}:${cred.client_secret}`).toString('base64');
    credential = { subscription_id: sub.id, client_id: cred.client_id, plan_id: sub.plan_id };
  }
  const method = (body.method || 'GET').toUpperCase();
  const query = body.query ? `?${body.query.replace(/^\?/, '')}` : '';
  const route = routeFor(draft, path, method);
  const started = performance.now();
  let trial;
  try {
    trial = await oto.tryRoute(api.id, route.id, {
      method,
      path: `${path}${query}`,
      headers,
      ...(['GET', 'HEAD'].includes(method) || !body.body ? {} : { body: body.body }),
    });
  } catch (e) {
    throw badRequest(e.status === 0 ? `gateway unreachable: ${e.message}` : `the gateway could not try the request: ${e.message}`);
  }
  if (!trial) throw badRequest('the gateway does not serve this api yet: a deployment takes a few seconds to reach it');
  const durationMs = Math.round(performance.now() - started);
  const buf = Buffer.from(trial.body_base_64 || '', 'base64');
  const text = buf.subarray(0, 256 * 1024).toString('utf8');
  const trace = traceOf(trial.report);
  await audit(c, { action: 'api.test', entityKind: 'api', entityId: api.id, summary: `${method} ${path} tried on the gateway: ${trial.status}`, data: { credential, consumer: trace?.consumer || null } });
  return {
    request: { method, url: `${draft.entrypoint.domain}${path}${query}`, credential },
    status: trial.status,
    durationMs,
    headers: Object.fromEntries(Object.entries(trial.headers || {}).map(([k, v]) => [k.toLowerCase(), v])),
    body: text,
    truncated: buf.length > 256 * 1024,
    size: buf.length,
    trace,
  };
});

// the fields of the subscriptions of a plan — the workspace's, the api's, the plan's —: what a request
// asks, what a producer who grants it fills
// what the access of its plans and of their subscriptions may name: its models, its tools and scopes, its channels
r.get('/workspaces/:ws/apis/:api/access-options', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const { accessOptions } = await import('../otoroshi/access-options.js');
  return accessOptions(await apiOf(c, params));
});

r.get('/workspaces/:ws/apis/:api/plans/:plan/subscription-fields', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  return subscriptionFields.subscriptionFields(c.workspace.id, api.id, params.plan);
});

r.get('/workspaces/:ws/apis/:api/plans', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  const { plans, snapshot } = await subscriptions.subscribablePlans(api);
  return { snapshot: snapshot ? { id: snapshot.id, number: snapshot.number } : null, plans };
});

// adopt mode: take over an Otoroshi Api without overwriting it
r.post('/workspaces/:ws/adopt', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  await requireOwnTeam(c, ctx, body.team_id);
  const entity = await oto.getApi(body.otoroshi_api_id);
  if (!entity) throw notFound('no such api on the gateway');
  if ((await db`select 1 from apis where id = ${entity.id}`).length) throw badRequest('this api is already managed');
  const name = body.name || adoptedName(entity);
  const created = await apis.createApi(c, c.workspace.id, {
    id: entity.id,
    name,
    version: entity.version || '1.0.0',
    description: entity.description || '',
    team_id: body.team_id || null,
    tags: entity.tags || [],
    draft: draftFromOtoroshi(entity, await trustedChains(entity), { name }),
    metadata: { adopted_from: { otoroshi_api_id: entity.id, at: new Date().toISOString(), created_by: entity.metadata?.created_by || null } },
  });
  // what it references on the gateway already runs: usable in the workspace, so that it is published again
  const madeUsable = await usable
    .makeUsable(
      c.workspace.id,
      { plugins: normalizeDraft(created.draft).flows.flatMap((f) => f.plugins || []), plans: normalizeDraft(created.draft).plans, routes: normalizeDraft(created.draft).adoptedRoutes.ids, backends: normalizeDraft(created.draft).backends },
      { by: ctx.user?.email || 'adoption' }
    )
    .catch(() => []);
  // deprecated on the gateway, deprecated in the product: its first deployment does not put it back
  if (entity.state === 'deprecated') created.lifecycle = (await db`update apis set lifecycle = 'deprecated' where id = ${created.id} returning lifecycle`)[0].lifecycle;
  // its subscriptions and their keys too, unless asked otherwise: the consumers keep calling with them
  let adopted = null;
  if (body.subscriptions !== false) {
    // the applications of the consumers belong to a team: the one asked, the team of the api, or one made for them
    const teamId =
      body.application_team_id ||
      created.team_id ||
      (await db`select id from teams where workspace_id = ${c.workspace.id} and side = 'console' order by created_at limit 1`)[0]?.id ||
      (await identity.createTeam(c, c.workspace.id, { name: 'Consumers adopted from the gateway' })).id;
    adopted = await adoptSubscriptions(c, c.workspace.id, entity, { teamId });
  }
  await audit(c, {
    action: 'api.adopt',
    entityKind: 'api',
    entityId: created.id,
    summary: `otoroshi api ${entity.id} adopted as a draft${adopted ? `, with ${adopted.subscriptions} subscription(s) and ${adopted.credentials} key(s)` : ''}${madeUsable.length ? `, ${madeUsable.length} entit${madeUsable.length === 1 ? 'y' : 'ies'} of the gateway it references made usable` : ''} (nothing written to the gateway)`,
    data: madeUsable.length ? { usable: madeUsable } : undefined,
  });
  return { ...created, adopted, usable: madeUsable };
});

// ---------------------------------------------------------------- applications

r.get('/workspaces/:ws/applications', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  // ?user=: the applications of the teams of a user — to subscribe them on their behalf; ?side=console|portal
  const side = query.get('side');
  if (side && !['console', 'portal'].includes(side)) throw badRequest('side is console or portal');
  return applications.listApplications(c.workspace.id, { teamId: query.get('team'), userId: query.get('user'), side });
});
r.post('/workspaces/:ws/applications', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  return applications.createApplication(c, c.workspace.id, body);
});
r.get('/workspaces/:ws/applications/:app', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const app = await applications.getApplication(c.workspace.id, params.app);
  const subs = await subscriptions.listSubscriptions(c.workspace.id, { applicationId: app.id });
  // its certificates are on the gateway while it has an active subscription to an mtls plan
  const certificatesOnGateway = (app.certificates || []).length > 0 && subs.some((s) => s.status === 'active' && s.auth_kind === 'mtls');
  return {
    ...app,
    subscriptions: subs,
    can_see_credentials: await applications.canSeeApplication(c, app),
    certificates_on_gateway: certificatesOnGateway,
    shared_key: await applications.sharedCredentialOf(app.id),
  };
});
// an application changed: the keys of its subscriptions whose fields compute from it follow — ?dry_run=true
// says how many, before
r.put('/workspaces/:ws/applications/:app', async ({ ctx, params, body, query }) => {
  const c = await ws(ctx, params);
  const app = await applications.getApplication(c.workspace.id, params.app);
  await applications.requireSeeApplication(c, app);
  if (query.get('dry_run') === 'true') {
    const after = { ...app, ...(body.name !== undefined ? { name: body.name } : {}), ...(body.client_id !== undefined ? { client_id: body.client_id || null } : {}), metadata: body.metadata !== undefined ? { ...app.metadata, ...body.metadata } : app.metadata };
    return { dry_run: true, keys: await subscriptionFields.followComputed(c, c.workspace.id, 'application', [app.id], changedPaths('application', app, after), { dryRun: true }) };
  }
  const updated = await applications.updateApplication(c, app, body);
  await subscriptionFields.followComputed(c, c.workspace.id, 'application', [app.id], changedPaths('application', app, updated), { what: `application ${updated.name} changed` });
  return updated;
});
r.delete('/workspaces/:ws/applications/:app', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const app = await applications.getApplication(c.workspace.id, params.app);
  await applications.requireSeeApplication(c, app);
  await applications.deleteApplication(c, app);
  return { deleted: true };
});

// an application moved to another team of its side, with its keys: an administrator, or a producer member of
// both teams; never with a payment under way
r.post('/workspaces/:ws/applications/:app/move', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  const app = await applications.getApplication(c.workspace.id, params.app);
  await applications.requireSeeApplication(c, app);
  const team = await identity.findTeam(c.workspace.id, body.team_id || '');
  if (!team) throw notFound('team not found');
  if (c.role !== 'admin' && !ctx.user?.is_admin && !(await identity.isTeamMember(team.id, ctx.user.id))) throw forbidden('you are not a member of the team it would move to');
  return applications.moveApplication(c, app, team);
});

// ---------------------------------------------------------------- subscriptions

r.get('/workspaces/:ws/subscriptions', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  return subscriptions.listSubscriptions(c.workspace.id, {
    apiId: query.get('api'),
    applicationId: query.get('application'),
    status: query.get('status'),
    planId: query.get('plan'),
  });
});

r.post('/workspaces/:ws/subscriptions', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  return subscriptions.requestSubscription(c, c.workspace.id, body);
});

r.get('/workspaces/:ws/subscriptions/:sub', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const sub = await subscriptions.getSubscription(c.workspace.id, params.sub);
  const app = await applications.getApplication(c.workspace.id, sub.application_id);
  const canSee = await applications.canSeeApplication(c, app);
  const creds = await subscriptions.credentialsOf(sub.id);
  const drift = (await db`select * from drift_reports where entity_kind = 'subscription' and entity_id = ${sub.id}`)[0] || null;
  if (canSee) await audit(c, { action: 'credential.read', entityKind: 'subscription', entityId: sub.id, summary: `credentials of ${sub.id} read` });
  const api = await apis.getApi(c.workspace.id, sub.api_id).catch(() => null);
  return {
    ...sub,
    credentials: creds.map((cr) => ({ ...cr, client_secret: canSee ? cr.client_secret : mask(cr.client_secret), bearer: canSee ? cr.bearer : mask(cr.bearer) })),
    // what the reader may do: decide (who manages the api), see and rotate the secret (its application's team)
    can_manage: api ? await apis.canManageApi(c, api) : false,
    can_see_credentials: canSee,
    drift,
    // another term: the window its plan opens to the consumer, its count, the end it would get now
    renewal: await subscriptions.renewalState(sub),
    // the fields of its metadata — the workspace's, the api's, the plan's —, and what lands on its keys
    metadata_fields: await subscriptionFields.subscriptionFields(sub.workspace_id, sub.api_id, sub.plan_id),
    key_metadata: await subscriptionFields.keyMetadataFor(sub),
    // the values of its computed fields, read from what it belongs to
    computed_values: await subscriptionFields.computedValuesFor(sub),
    // the type of its api, and the access of its plan, its own parts, what applies to its keys
    ...(await (async () => {
      const draft = await subscriptionFields.runningDraft(sub.api_id);
      const plan = (draft?.plans || []).find((p) => p.id === sub.plan_id);
      return { api_type: draft?.type || 'http', access: accessView(plan, sub.overrides, draft?.type), limits: limitsView(plan, sub.overrides, draft?.type) };
    })()),
  };
});

// the usage of a subscription pushed to the meter of the payment provider, batch by batch
r.get('/workspaces/:ws/subscriptions/:sub/usage', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  const sub = await subscriptions.getSubscription(c.workspace.id, params.sub);
  return usageOf(sub.id, pageParams(query, { defaultLimit: 200 }));
});

// what the subscription spent of its AI budget — its plan's or its own — in the current period, as the gateway
// counts it, what its calls cost as the product received them, and what can be done to it
r.get('/workspaces/:ws/subscriptions/:sub/budget', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const sub = await subscriptions.getSubscription(c.workspace.id, params.sub);
  const api = await apis.getApi(c.workspace.id, sub.api_id);
  const { subscriptionBudget } = await import('../otoroshi/ai-budgets.js');
  const b = await subscriptionBudget(sub);
  // the actions, for who may manage the api
  const manage = await apis.requireManageApi(c, api).then(() => true, () => false);
  return b.actions && !manage ? { ...b, actions: { reset: false, top_up: false, cancel_top_ups: false } } : b;
});

const subAction = (fn) => async ({ ctx, params, body, query }) => {
  const c = await ws(ctx, params);
  const sub = await subscriptions.getSubscription(c.workspace.id, params.sub);
  const api = await apis.getApi(c.workspace.id, sub.api_id);
  await apis.requireManageApi(c, api);
  return fn(c, sub, body, query);
};

r.post('/workspaces/:ws/subscriptions/:sub/accept', subAction((c, s, b) => subscriptions.acceptSubscription(c, s, b)));
r.post('/workspaces/:ws/subscriptions/:sub/reject', subAction((c, s, b) => subscriptions.rejectSubscription(c, s, b)));
// the step a request waits at run again: a third-party system called again, the links of the validators sent anew
r.post('/workspaces/:ws/subscriptions/:sub/step/retry', subAction((c, s) => workflow.retryStep(c, s)));
r.post('/workspaces/:ws/subscriptions/:sub/suspend', subAction((c, s, b) => subscriptions.suspendSubscription(c, s, { message: b?.message || '' })));
// the name of a subscription, its consumer's — Production key, CI —: the team of its application, or an
// administrator; { "name": null } for none
r.put('/workspaces/:ws/subscriptions/:sub/name', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  const sub = await subscriptions.getSubscription(c.workspace.id, params.sub);
  await applications.requireSeeApplication(c, await applications.getApplication(c.workspace.id, sub.application_id));
  return subscriptions.nameSubscription(c, sub, body?.name ?? null);
});
// the end date of a subscription: { "at": "2027-01-31T00:00:00Z" }, or { "at": null } for none
r.post('/workspaces/:ws/subscriptions/:sub/ending', subAction((c, s, b) => subscriptions.setEnding(c, s, b)));
r.post('/workspaces/:ws/subscriptions/:sub/resume', subAction((c, s) => subscriptions.resumeSubscription(c, s)));
r.post('/workspaces/:ws/subscriptions/:sub/close', subAction((c, s) => subscriptions.closeSubscription(c, s)));
r.post('/workspaces/:ws/subscriptions/:sub/transfer', subAction((c, s, b) => subscriptions.transferSubscription(c, s, b, { initiator: 'producer' })));
r.post('/workspaces/:ws/subscriptions/:sub/transfer/decision', subAction((c, s, b) => subscriptions.answerTransfer(c, s, b, { side: 'producer' })));
// another term for a subscription with one, at once; the review of a renewal the consumer asked for
r.post('/workspaces/:ws/subscriptions/:sub/renew', subAction((c, s) => subscriptions.renewSubscription(c, s)));
r.post('/workspaces/:ws/subscriptions/:sub/renewal/decision', subAction((c, s, b) => subscriptions.answerRenewal(c, s, { accept: !!b.accept, message: b.message || '' })));
r.post('/workspaces/:ws/subscriptions/:sub/resync', subAction((c, s) => subscriptions.resync(c, s)));
// its AI budget, on the counter of this subscription: what it spent in the current period back to zero; a top-up
// (as the budget says what one adds); its top-ups of the period taken back
r.post('/workspaces/:ws/subscriptions/:sub/budget/reset', subAction((c, s) => subscriptions.budgetAction(c, s, 'reset')));
r.post('/workspaces/:ws/subscriptions/:sub/budget/top-ups', subAction((c, s) => subscriptions.budgetAction(c, s, 'top_up')));
r.delete('/workspaces/:ws/subscriptions/:sub/budget/top-ups', subAction((c, s) => subscriptions.budgetAction(c, s, 'cancel_top_ups')));
// what deploying the draft of an api would do to the keys of its subscriptions
r.get('/workspaces/:ws/apis/:api/keys-impact', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return subscriptionFields.draftKeysImpact(await apiOf(c, params));
});

// ?dry_run=true: whether its keys would be synchronised again
r.put('/workspaces/:ws/subscriptions/:sub/metadata', subAction((c, s, b, q) => subscriptions.setSubscriptionMetadata(c, s, b, { dryRun: q?.get('dry_run') === 'true' })));
// the metadata it is given by hand, outside its fields, on its keys: { "tenant": "acme" }, replaced as a whole; ?dry_run=true
r.put('/workspaces/:ws/subscriptions/:sub/own-metadata', subAction((c, s, b, q) => subscriptions.setOwnMetadata(c, s, b, { dryRun: q?.get('dry_run') === 'true' })));
// what it has of its own instead of its plan — its access: { access: { models, tools, scopes, channels } } —, replaced as a whole
r.put('/workspaces/:ws/subscriptions/:sub/overrides', subAction((c, s, b, q) => subscriptions.setSubscriptionOverrides(c, s, b, { dryRun: q?.get('dry_run') === 'true' })));
r.post('/workspaces/:ws/subscriptions/:sub/credentials/:cred/rotate', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const sub = await subscriptions.getSubscription(c.workspace.id, params.sub);
  const app = await applications.getApplication(c.workspace.id, sub.application_id);
  await applications.requireSeeApplication(c, app);
  return subscriptions.rotateCredential(c, sub, params.cred);
});

// ---------------------------------------------------------------- observability, audit, drift, search

r.get('/workspaces/:ws/analytics', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, VIEW);
  return analytics.overview({
    workspaceId: c.workspace.id,
    apiId: query.get('api'),
    planId: query.get('plan'),
    applicationId: query.get('application'),
    subscriptionId: query.get('subscription'),
    status: query.get('status'),
    endpoint: query.get('endpoint'),
    from: query.get('from'),
    to: query.get('to'),
  });
});

// what an api of an extension did, by its own figures: the tokens and the cost of an AI api, the tool
// calls of an MCP server, the events of an event broker proxy — of an api (its type), or of a type
r.get('/workspaces/:ws/analytics/typed', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, VIEW);
  // an api by its id or its slug
  const a = query.get('api') ? await apiOf(c, { ...params, api: query.get('api') }) : null;
  const type = a ? normalizeDraft(a.draft).type : query.get('type');
  // a subscription, or the subscriptions of an application, of a plan: the figures are kept by subscription
  const [subscription, application, plan] = ['subscription', 'application', 'plan'].map((k) => query.get(k) || null);
  const subscriptionIds =
    application || plan
      ? (
          await db`select id from subscriptions where workspace_id = ${c.workspace.id}
            and (${application}::text is null or application_id = ${application}) and (${plan}::text is null or plan_id = ${plan})
            and (${a?.id || null}::text is null or api_id = ${a?.id || null}) and (${subscription}::text is null or id = ${subscription})`
        ).map((r) => r.id)
      : subscription
        ? [subscription]
        : null;
  const { typedUsage } = await import('../domain/typed-analytics.js');
  const d = await typedUsage({ workspaceId: c.workspace.id, apiId: a?.id || null, type, subscriptionIds, from: query.get('from'), to: query.get('to') });
  // an AI api: the subscriptions closest to the budget of their plan, as the gateway counts them now
  if (a && type === 'ai') {
    const { apiBudgets } = await import('../otoroshi/ai-budgets.js');
    d.budgets = await apiBudgets(a.id, { subscriptionIds }).catch(() => []);
  }
  return d;
});

// the endpoints called in a range, what the dashboards are filtered on: a method and a templated path
r.get('/workspaces/:ws/analytics/endpoints', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, VIEW);
  return analytics.endpoints({
    workspaceId: c.workspace.id,
    apiId: query.get('api'),
    planId: query.get('plan'),
    applicationId: query.get('application'),
    subscriptionId: query.get('subscription'),
    status: query.get('status'),
    from: query.get('from'),
    to: query.get('to'),
  });
});

// what the dashboards and the reports are filtered on: the apis and their plans, the applications,
// the teams — names only, what a viewer may read
r.get('/workspaces/:ws/analytics/scope', async ({ ctx, params }) => {
  const c = await ws(ctx, params, VIEW);
  return analytics.scope(c.workspace.id);
});

// a usage report: the calls of a period grouped, split, compared, with what the usage pricing counts;
// as json, or as a spreadsheet (format=xlsx) or csv (format=csv) to download
r.get('/workspaces/:ws/reports/usage', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, VIEW);
  const flag = (k) => ['true', '1', 'yes'].includes(String(query.get(k) || '').toLowerCase());
  // the time zone asked for, or the workspace's, or UTC
  const timezone = normalizeTimezone(query.get('timezone'), 'timezone') || c.workspace.timezone || 'UTC';
  const report = await reports.usageReport({
    workspaceId: c.workspace.id,
    timezone,
    range: reports.reportRange({ period: query.get('period'), from: query.get('from'), to: query.get('to') }, new Date(), timezone),
    by: query.get('by') || 'api',
    split: query.get('split') || 'none',
    compare: flag('compare'),
    apiId: query.get('api'),
    planId: query.get('plan'),
    applicationId: query.get('application'),
    teamId: query.get('team'),
    subscriptionId: query.get('subscription'),
  });
  const format = query.get('format') || 'json';
  if (format === 'json') return report;
  if (!['xlsx', 'csv'].includes(format)) throw badRequest('format: json, xlsx or csv');
  const name = `usage-${c.workspace.slug}-by-${report.by}-${report.period.from.slice(0, 10)}-${report.period.to.slice(0, 10)}.${format}`;
  const body = format === 'csv' ? '\uFEFF' + reports.csv(report) : reports.spreadsheet(report, { workspace: c.workspace.name, by: ctx.user?.email });
  return new Response(body, {
    headers: {
      'content-type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    },
  });
});

// the reports sent by email each month: the administrators set them, to any address; a send tried at once
r.get('/workspaces/:ws/report-schedules', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return reportSchedules.listSchedules(c.workspace.id);
});
r.post('/workspaces/:ws/report-schedules', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return reportSchedules.createSchedule(c, c.workspace, body || {});
});
r.get('/workspaces/:ws/report-schedules/:id', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return reportSchedules.getSchedule(c.workspace.id, params.id);
});
r.put('/workspaces/:ws/report-schedules/:id', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return reportSchedules.updateSchedule(c, c.workspace, params.id, body || {});
});
r.delete('/workspaces/:ws/report-schedules/:id', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  await reportSchedules.deleteSchedule(c, c.workspace, params.id);
  return { deleted: true };
});
r.post('/workspaces/:ws/report-schedules/:id/send', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  const row = (await db`select * from report_schedules where workspace_id = ${c.workspace.id} and id = ${params.id}`)[0];
  if (!row) throw notFound('monthly email not found');
  return reportSchedules.sendSchedule(c, c.workspace, row);
});

// the filters of a request log, from its url
const callFilter = (c, query) => ({
  workspaceId: c.workspace.id,
  apiId: query.get('api'),
  planId: query.get('plan'),
  applicationId: query.get('application'),
  subscriptionId: query.get('subscription'),
  status: query.get('status'),
  endpoint: query.get('endpoint'),
  method: query.get('method'),
  path: query.get('path'),
  clientId: query.get('client'),
  from: query.get('from'),
  to: query.get('to'),
});

r.get('/workspaces/:ws/analytics/calls', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  const rows = await analytics.searchCalls(callFilter(c, query), pageParams(query));
  // reading request logs is a processing of personal data: it is traced
  await audit(c, { action: 'analytics.calls.read', entityKind: 'workspace', entityId: c.workspace.id, summary: 'request log consulted', data: { filter: Object.fromEntries(query) } });
  return rows;
});

// the filtered calls as CSV, the most recent first: an export of personal data, traced as such
r.get('/workspaces/:ws/analytics/calls/export', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  const out = await analytics.exportCalls(callFilter(c, query), { q: (query.get('q') || '').trim() });
  await audit(c, {
    action: 'analytics.calls.export',
    entityKind: 'workspace',
    entityId: c.workspace.id,
    summary: `request log exported: ${out.count} calls${out.truncated ? ' (truncated)' : ''}`,
    data: { filter: Object.fromEntries(query), count: out.count },
  });
  return new Response(out.csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="calls-${c.workspace.slug}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv"`,
      'x-apim-exported': String(out.count),
      'x-apim-truncated': String(out.truncated),
      'cache-control': 'no-store',
    },
  });
});

// the security events of the Threat Protection Suite, attributed to the catalogue; they carry the
// address of the caller: reading them is traced like the request log
r.get('/workspaces/:ws/analytics/security', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  const rows = await analytics.securityEvents(
    {
      workspaceId: c.workspace.id,
      apiId: query.get('api'),
      planId: query.get('plan'),
      applicationId: query.get('application'),
      category: query.get('category'),
      action: query.get('action'),
      from: query.get('from'),
      to: query.get('to'),
    },
    pageParams(query)
  );
  await audit(c, { action: 'analytics.security.read', entityKind: 'workspace', entityId: c.workspace.id, summary: 'security events consulted', data: { filter: Object.fromEntries(query) } });
  return rows;
});

// the filter of a list of the audit trail, from its url: an entity, an action prefix, a period — from and to,
// included, dates or instants (ISO 8601); a date alone as `to` is the whole of that day, in UTC
const auditFilter = (query) => {
  const when = (k) => {
    const v = (query.get(k) || '').trim();
    if (!v) return null;
    const d = new Date(k === 'to' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T23:59:59.999Z` : v);
    if (Number.isNaN(d.getTime())) throw badRequest(`${k}: a date or an instant (ISO 8601)`);
    return d.toISOString();
  };
  return { entityId: query.get('entity'), action: query.get('action'), from: when('from'), to: when('to') };
};

// the events a list of the audit trail shows, to download — csv, a spreadsheet or json —, up to 50 000: an
// export of personal data (who did what, from where), traced as such
async function auditDownload(c, workspaceId, query, { name, workspace }) {
  const format = query.get('format') || 'csv';
  if (!['csv', 'xlsx', 'json'].includes(format)) throw badRequest('format: csv, xlsx or json');
  const filter = { ...auditFilter(query), q: (query.get('q') || '').trim() };
  const out = await exportAudit(workspaceId, filter);
  await audit(c, {
    action: 'audit.export',
    workspaceId,
    entityKind: workspaceId ? 'workspace' : 'installation',
    entityId: workspaceId,
    summary: `audit trail exported: ${out.count} events${out.truncated ? ' (truncated)' : ''}`,
    data: { filter: Object.fromEntries(query), format, count: out.count },
  });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const table = auditTable(out.items, { workspaces: !workspaceId });
  const body =
    format === 'json'
      ? JSON.stringify(out.items.map(({ workspace_slug, ...e }) => (workspaceId ? e : { ...e, workspace: workspace_slug })), null, 2)
      : format === 'csv'
        ? '\uFEFF' + csv(table)
        : xlsx([
            { name: 'Audit', ...table },
            {
              name: 'About',
              columns: [{ header: 'What', width: 24 }, { header: 'Value', width: 60 }],
              rows: [
                ['Workspace', workspace || 'every workspace'],
                ['From (UTC)', filter.from ? new Date(filter.from) : 'the beginning'],
                ['To (UTC, included)', filter.to ? new Date(filter.to) : 'now'],
                ...(filter.action ? [['Actions starting with', filter.action]] : []),
                ...(filter.entityId ? [['Entity', filter.entityId]] : []),
                ...(filter.q ? [['Search', filter.q]] : []),
                ['Events', out.count],
                ...(out.truncated ? [['Truncated', 'the most recent 50 000 events: narrow the period to have the others']] : []),
                ['Made', new Date()],
                ...(c.user?.email ? [['By', c.user.email]] : []),
              ],
            },
          ]);
  return new Response(body, {
    headers: {
      'content-type': { csv: 'text/csv; charset=utf-8', json: 'application/json; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[format],
      'content-disposition': `attachment; filename="${name}-${stamp}.${format}"`,
      'x-apim-exported': String(out.count),
      'x-apim-truncated': String(out.truncated),
      'cache-control': 'no-store',
    },
  });
}

r.get('/workspaces/:ws/audit', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return searchAudit(c.workspace.id, { ...pageParams(query), ...auditFilter(query) });
});

r.get('/workspaces/:ws/audit/export', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return auditDownload(c, c.workspace.id, query, { name: `audit-${c.workspace.slug}`, workspace: c.workspace.name });
});

r.get('/audit', async ({ ctx, query }) => {
  identity.requireAdmin(ctx);
  return searchAudit(null, { ...pageParams(query), ...auditFilter(query) });
});

r.get('/audit/export', async ({ ctx, query }) => {
  identity.requireAdmin(ctx);
  return auditDownload(ctx, null, query, { name: 'audit' });
});

// audit trail exporters (installation level)
const hideAuth = (e) => ({ ...e, headers: Object.fromEntries(Object.entries(e.headers || {}).map(([k, v]) => [k, /auth|token|key/i.test(k) ? '••••••' : v])) });
r.get('/audit/exporters', async ({ ctx }) => {
  identity.requireAdmin(ctx);
  return (await auditExport.listExporters()).map(hideAuth);
});
r.post('/audit/exporters', async ({ ctx, body }) => {
  identity.requireAdmin(ctx);
  return hideAuth(await auditExport.saveExporter(ctx, body));
});
r.get('/audit/exporters/:id', async ({ ctx, params }) => {
  identity.requireAdmin(ctx);
  return hideAuth(await auditExport.showExporter(params.id));
});
r.put('/audit/exporters/:id', async ({ ctx, params, body }) => {
  identity.requireAdmin(ctx);
  const ex = await auditExport.getExporter(params.id);
  const headers = body.headers ? Object.fromEntries(Object.entries(body.headers).map(([k, v]) => [k, v === '••••••' ? ex.headers?.[k] : v])) : ex.headers;
  return hideAuth(await auditExport.saveExporter(ctx, { ...body, headers }, ex));
});
r.delete('/audit/exporters/:id', async ({ ctx, params }) => {
  identity.requireAdmin(ctx);
  await auditExport.deleteExporter(ctx, await auditExport.getExporter(params.id));
  return { deleted: true };
});
r.post('/audit/exporters/:id/test', async ({ ctx, params }) => {
  identity.requireAdmin(ctx);
  return auditExport.testExporter(await auditExport.getExporter(params.id));
});

// the language the person uses in the console: what their notifications and their emails are written in
r.put('/me/lang', async ({ ctx, body }) => {
  identity.requireUser(ctx);
  return identity.setLanguage(ctx.user, body?.lang);
});

// the notifications of the person signed in: each reads them, and marks them done, on their own.
// filter: open (not done, the default) | unread | done | all
r.get('/workspaces/:ws/notifications', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, VIEW);
  const filter = ['open', 'unread', 'done', 'all'].includes(query.get('filter')) ? query.get('filter') : 'open';
  const page = await notifications.searchFor(ctx.user, c.workspace.id, 'console', { filter, ...pageParams(query, { defaultLimit: 50 }), lang: query.get('lang') || ctx.user.lang || 'en' });
  return { unread: await notifications.unreadCount(ctx.user, c.workspace.id, 'console'), ...page };
});
const noteIds = (body) => (Array.isArray(body?.ids) ? body.ids.map(String) : null);
// all of them, or the `ids` given
r.post('/workspaces/:ws/notifications/read', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, VIEW);
  await notifications.markRead(ctx.user, c.workspace.id, 'console', noteIds(body));
  return { unread: await notifications.unreadCount(ctx.user, c.workspace.id, 'console') };
});
r.post('/workspaces/:ws/notifications/done', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, VIEW);
  if (!noteIds(body)) throw badRequest('ids: the notifications to mark done');
  await notifications.markDone(ctx.user, c.workspace.id, 'console', noteIds(body), body.done !== false);
  return { unread: await notifications.unreadCount(ctx.user, c.workspace.id, 'console') };
});

r.get('/workspaces/:ws/drift', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return driftReports(c.workspace.id);
});

r.post('/workspaces/:ws/drift', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return runDriftDetection({ workspaceId: c.workspace.id });
});

r.get('/workspaces/:ws/search', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, VIEW);
  const q = `%${(query.get('q') || '').toLowerCase()}%`;
  const wsId = c.workspace.id;
  // a viewer finds the apis, their plans, the applications and the teams by name — what its dashboards
  // and its reports are filtered on —, not the subscriptions nor the client ids
  if (c.role === 'viewer' && !ctx.user?.is_admin) {
    const scope = await analytics.scope(wsId);
    const has = (name) => String(name || '').toLowerCase().includes((query.get('q') || '').toLowerCase());
    return [
      ...scope.apis.filter((a) => has(a.name)).slice(0, 8).map((a) => ({ id: a.id, name: a.name, version: a.version, kind: 'api' })),
      ...scope.apis.flatMap((a) => a.plans.filter((p) => has(p.name)).map((p) => ({ id: p.id, name: p.name, api_id: a.id, api_name: a.name, version: a.version, kind: 'plan' }))).slice(0, 8),
      ...scope.applications.filter((a) => has(a.name)).slice(0, 8).map((a) => ({ id: a.id, name: a.name, kind: 'application' })),
      ...scope.teams.filter((t) => !t.personal && has(t.name)).slice(0, 5).map((t) => ({ id: t.id, name: t.name, kind: 'team' })),
    ];
  }
  const [a, apps, subs, teams] = await Promise.all([
    db`select id, name, version, 'api' as kind from apis where workspace_id = ${wsId} and (lower(name) like ${q} or lower(slug) like ${q} or tags::text ilike ${q}) limit 8`,
    db`select id, name, 'application' as kind from applications where workspace_id = ${wsId} and (lower(name) like ${q} or lower(coalesce(client_id, '')) like ${q}) limit 8`,
    db`select s.id, s.status, s.api_id, a.name as api_name, app.name as app_name, 'subscription' as kind from subscriptions s
       join apis a on a.id = s.api_id join applications app on app.id = s.application_id
       where s.workspace_id = ${wsId} and (lower(s.id) like ${q} or lower(app.name) like ${q}) limit 8`,
    db`select id, name, side, 'team' as kind from teams where workspace_id = ${wsId} and lower(name) like ${q} limit 5`,
  ]);
  const plans = await db`select a.id as api_id, a.name as api_name, a.version, p->>'id' as id, p->>'name' as name, 'plan' as kind
    from apis a, jsonb_array_elements(a.draft->'plans') p where a.workspace_id = ${wsId} and lower(p->>'name') like ${q} limit 8`;
  // a credential found by its client id
  const creds = await db`select c.client_id, c.subscription_id as id, 'credential' as kind from credentials c
    join subscriptions s on s.id = c.subscription_id where s.workspace_id = ${wsId} and c.kind <> 'alias' and lower(c.client_id) like ${q} limit 5`;
  // the credential of an application, which every api of the application is called with
  const shared = await db`select app.id, app.name, 'application' as kind from credentials c join applications app on app.id = c.application_id
    where app.workspace_id = ${wsId} and c.shared and c.status = 'active' and lower(c.client_id) like ${q} limit 5`;
  return [...a, ...plans, ...apps, ...subs, ...teams, ...creds, ...shared.filter((x) => !apps.some((y) => y.id === x.id))];
});

r.get('/workspaces/:ws/home', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const wsId = c.workspace.id;
  const [counts] = await db`select
      (select count(*)::int from apis where workspace_id = ${wsId}) as apis,
      (select count(*)::int from apis where workspace_id = ${wsId} and lifecycle = 'published') as published_apis,
      (select count(*)::int from applications where workspace_id = ${wsId}) as applications,
      (select count(*)::int from subscriptions where workspace_id = ${wsId} and status = 'active') as active_subscriptions,
      (select count(*)::int from subscriptions where workspace_id = ${wsId} and status = 'pending') as pending_subscriptions,
      (select count(*)::int from drift_reports where workspace_id = ${wsId} and status in ('drifted', 'missing')) as drifted`;
  const pending = await subscriptions.listSubscriptions(wsId, { status: 'pending' });
  const recent = await listAudit(wsId, { limit: 12 });
  const outOfSync = await db`select a.id, a.name, a.version from apis a where a.workspace_id = ${wsId}
    and exists (select 1 from api_snapshots s where s.api_id = a.id)
    and coalesce((select d.snapshot_id from api_deployments d where d.api_id = a.id and d.status = 'deployed' order by d.finished_at desc limit 1), '')
      <> (select s.id from api_snapshots s where s.api_id = a.id order by s.number desc limit 1)`;
  return { counts, pending: pending.slice(0, 10), recent, out_of_sync: outOfSync };
});

// ---------------------------------------------------------------- export / import

// the workspace, whole: its secrets left out — or, given a passphrase, sealed with it
r.get('/workspaces/:ws/export', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  await audit(c, { action: 'workspace.export', entityKind: 'workspace', entityId: c.workspace.id, summary: 'workspace exported, its secrets left out' });
  return exportWorkspace(c.workspace);
});
r.post('/workspaces/:ws/export', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  const doc = await exportWorkspace(c.workspace, { passphrase: body?.passphrase || null });
  await audit(c, { action: 'workspace.export', entityKind: 'workspace', entityId: c.workspace.id, summary: `workspace exported, ${doc.secrets ? 'its secrets sealed with a passphrase' : 'its secrets left out'}` });
  return doc;
});

r.post('/workspaces/:ws/import', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return importWorkspace(c, c.workspace, body);
});

// ---------------------------------------------------------------- remote catalogs

const hideHeaders = (c) => ({ ...c, headers: Object.fromEntries(Object.entries(c.headers || {}).map(([k, v]) => [k, /auth|token|key/i.test(k) ? '••••••' : v])) });

r.get('/workspaces/:ws/catalogs', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return (await catalogs.listCatalogs(c.workspace.id)).map(hideHeaders);
});
r.post('/workspaces/:ws/catalogs', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  return hideHeaders(await catalogs.createCatalog(c, c.workspace.id, body));
});
r.get('/workspaces/:ws/catalogs/:cat', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return hideHeaders(await catalogs.getCatalog(c.workspace.id, params.cat));
});
r.put('/workspaces/:ws/catalogs/:cat', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin']);
  const cat = await catalogs.getCatalog(c.workspace.id, params.cat);
  const headers = body.headers ? Object.fromEntries(Object.entries(body.headers).map(([k, v]) => [k, v === '••••••' ? cat.headers?.[k] : v])) : cat.headers;
  return hideHeaders(await catalogs.updateCatalog(c, cat, { ...body, headers }));
});
r.delete('/workspaces/:ws/catalogs/:cat', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  await catalogs.deleteCatalog(c, await catalogs.getCatalog(c.workspace.id, params.cat));
  return { deleted: true };
});
// the dry run of a sync: what it would create, update, orphan or delete
r.post('/workspaces/:ws/catalogs/:cat/preview', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  const { docs, ...plan } = await catalogs.preview(await catalogs.getCatalog(c.workspace.id, params.cat));
  return plan;
});
r.post('/workspaces/:ws/catalogs/:cat/sync', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return catalogs.sync(c, await catalogs.getCatalog(c.workspace.id, params.cat), { apis, deployments });
});

// ---------------------------------------------------------------- typed metadata

r.get('/workspaces/:ws/metadata-fields', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  return metadata.listFields(c.workspace.id, query.get('scope'));
});
// the fields of the subscriptions given a name on the key, or what they write in hard, changed: the
// subscriptions with keys are synchronised again. ?dry_run=true says how many would be
r.put('/workspaces/:ws/metadata-fields', async ({ ctx, params, body, query }) => {
  const c = await ws(ctx, params, ['admin']);
  const fields = body.fields || body;
  const before = keyDefinitions(await subscriptionFields.workspaceFields(c.workspace.id));
  const after = keyDefinitions((Array.isArray(fields) ? fields : []).filter((f) => f.scope === 'subscription'));
  const keysChange = JSON.stringify(before) !== JSON.stringify(after);
  const keyed = keysChange ? await subscriptionFields.keyedSubscriptions(c.workspace.id) : [];
  if (query.get('dry_run') === 'true') return { dry_run: true, keys_change: keysChange, subscriptions: keyed.length };
  const saved = await metadata.saveFields(c, c.workspace.id, fields);
  if (keyed.length) {
    await subscriptionFields.resyncKeys(keyed);
    await audit(c, { action: 'subscription.keys.resync', entityKind: 'workspace', entityId: c.workspace.id, summary: `the keys of ${keyed.length} subscription(s) synchronised again: the metadata fields on the keys changed` });
  }
  return saved;
});

// ---------------------------------------------------------------- shared policy groups

r.get('/workspaces/:ws/policy-groups', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const groups = await policyGroups.listGroups(c.workspace.id);
  return Promise.all(groups.map(async (g) => ({ ...g, usage: await policyGroups.groupUsage(c.workspace.id, g.id) })));
});
r.post('/workspaces/:ws/policy-groups', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  return policyGroups.createGroup(c, c.workspace.id, body);
});
r.get('/workspaces/:ws/policy-groups/:pg', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const g = await policyGroups.getGroup(c.workspace.id, params.pg);
  return { ...g, versions: await policyGroups.listVersions(g.id), usage: await policyGroups.groupUsage(c.workspace.id, g.id) };
});
// the group as a declarative document: its draft, its published versions
r.get('/workspaces/:ws/policy-groups/:pg/document', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return compositionDocs.policyGroupDocument(await policyGroups.getGroup(c.workspace.id, params.pg));
});
r.put('/workspaces/:ws/policy-groups/:pg', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  return policyGroups.updateGroup(c, await policyGroups.getGroup(c.workspace.id, params.pg), body);
});
r.post('/workspaces/:ws/policy-groups/:pg/publish', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params);
  return policyGroups.publishGroup(c, await policyGroups.getGroup(c.workspace.id, params.pg), body);
});
// the apis behind upgraded to the latest version: their drafts, and on demand their snapshots and
// deployments; each api the caller manages, the others reported
r.post('/workspaces/:ws/policy-groups/:pg/upgrade', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return policyGroups.upgradeGroup(c, await policyGroups.getGroup(c.workspace.id, params.pg), { publish: !!body.publish, deploy: !!body.deploy, apis: Array.isArray(body.apis) ? body.apis : null });
});
r.delete('/workspaces/:ws/policy-groups/:pg', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  await policyGroups.deleteGroup(c, await policyGroups.getGroup(c.workspace.id, params.pg));
  return { deleted: true };
});

// ---------------------------------------------------------------- shared resources

r.get('/workspaces/:ws/shared-resources', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const list = await sharedResources.listResources(c.workspace.id);
  return Promise.all(list.map(async (x) => ({ ...(await sharedResources.withKind(x)), usage: await sharedResources.usageOf(x), versions: (await sharedResources.listVersions(x.id)).map((v) => v.number) })));
});
r.post('/workspaces/:ws/shared-resources', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return sharedResources.createResource(c, c.workspace.id, body);
});
// what a new shared entity of a kind starts from: the template of the gateway
r.get('/workspaces/:ws/shared-resources/template', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  const k = await sharedResources.requireCreatable(c.workspace.id, query.get('type'));
  return sharedResources.template(k.type);
});
r.get('/workspaces/:ws/shared-resources/:res', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const x = await sharedResources.getResource(c.workspace.id, params.res);
  return { ...(await sharedResources.withKind(x)), versions: await sharedResources.listVersions(x.id), usage: await sharedResources.usageOf(x), gateway: await sharedResources.gatewayStateOf(x) };
});
// the resource as a declarative document: its draft, its published versions, its secrets left out
r.get('/workspaces/:ws/shared-resources/:res/document', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  return compositionDocs.sharedResourceDocument(await sharedResources.getResource(c.workspace.id, params.res));
});
// a shared entity written to the gateway again: its published version
r.post('/workspaces/:ws/shared-resources/:res/project', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return sharedResources.projectEntity(c, await sharedResources.getResource(c.workspace.id, params.res));
});
r.put('/workspaces/:ws/shared-resources/:res', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return sharedResources.updateResource(c, await sharedResources.getResource(c.workspace.id, params.res), body);
});
r.post('/workspaces/:ws/shared-resources/:res/publish', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return sharedResources.publishResource(c, await sharedResources.getResource(c.workspace.id, params.res), body);
});
r.post('/workspaces/:ws/shared-resources/:res/upgrade', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return sharedResources.upgradeResource(c, await sharedResources.getResource(c.workspace.id, params.res), { publish: !!body.publish, deploy: !!body.deploy, apis: Array.isArray(body.apis) ? body.apis : null });
});
r.delete('/workspaces/:ws/shared-resources/:res', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  await sharedResources.deleteResource(c, await sharedResources.getResource(c.workspace.id, params.res));
  return { deleted: true };
});

// ---------------------------------------------------------------- dictionaries

// a dictionary as the console shows it: what the gateway holds of it, and how a plugin reads it
const dictionaryView = (c, d, state) => ({ ...d, gateway: state?.[d.id] || 'unknown', expression: dictionaries.expressionOf(c.workspace.slug, d.name) });

r.get('/workspaces/:ws/dictionaries', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const list = await dictionaries.listDictionaries(c.workspace.id);
  const state = await dictionaries.gatewayState(c.workspace.slug, list);
  return list.map((d) => dictionaryView(c, d, state));
});
r.post('/workspaces/:ws/dictionaries', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return dictionaries.createDictionary(c, c.workspace.id, body);
});
r.get('/workspaces/:ws/dictionaries/:d', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const d = await dictionaries.getDictionary(c.workspace.id, params.d);
  return dictionaryView(c, d, await dictionaries.gatewayState(c.workspace.slug, [d]));
});
// the dictionary as a declarative document: its source (its headers left out), its values when given
r.get('/workspaces/:ws/dictionaries/:d/document', async ({ ctx, params }) => {
  const c = await ws(ctx, params);
  const d = await dictionaries.getDictionary(c.workspace.id, params.d);
  return compositionDocs.dictionaryDocument((await db`select * from dictionaries where id = ${d.id}`)[0]);
});
r.put('/workspaces/:ws/dictionaries/:d', async ({ ctx, params, body }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  return dictionaries.updateDictionary(c, await dictionaries.getDictionary(c.workspace.id, params.d), body);
});
r.post('/workspaces/:ws/dictionaries/:d/project', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  const d = await dictionaries.getDictionary(c.workspace.id, params.d);
  await dictionaries.projectDictionary(c, d);
  return dictionaries.getDictionary(c.workspace.id, d.id);
});
r.post('/workspaces/:ws/dictionaries/:d/refresh', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  const d = await dictionaries.getDictionary(c.workspace.id, params.d);
  if (d.source?.kind !== 'url') throw badRequest('a static dictionary is not refreshed: its values are the ones given');
  await dictionaries.refresh(await db`select * from dictionaries where id = ${d.id}`.then((r) => r[0]));
  await audit(c, { action: 'dictionary.refresh', entityKind: 'dictionary', entityId: d.id, summary: `dictionary ${d.name} refreshed from its source` });
  return dictionaries.getDictionary(c.workspace.id, d.id);
});
r.delete('/workspaces/:ws/dictionaries/:d', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin', 'producer']);
  await dictionaries.deleteDictionary(c, await dictionaries.getDictionary(c.workspace.id, params.d));
  return { deleted: true };
});

// declarative api documents: the unit is the api-version — as a file of a remote catalog, or
// ?format=kubernetes as a resource Api of the Kubernetes controller (?namespace=, the workspace's name
// by default)
r.get('/workspaces/:ws/apis/:api/document', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params);
  const api = await apiOf(c, params);
  const format = query.get('format') || 'document';
  if (format === 'kubernetes') return kubernetesResource(api, { namespace: query.get('namespace') || null });
  if (format !== 'document') throw badRequest('format is document or kubernetes');
  return apiDocument(api);
});

// the workspace as a document (kind Workspace): its settings, its categories, its teams of the console
r.get('/workspaces/:ws/document', async ({ ctx, params }) => {
  const c = await ws(ctx, params, ['admin']);
  return workspaceDocs.workspaceDocument(c.workspace);
});

// every declarative document of a workspace, as apply takes them back: the workspace, its dictionaries, shared
// resources and policy groups (their versions, their secrets left out), its apis (each version), the announcements of
// its apis (?kind= one kind). Its portal is a folder of its own: portal pull
const DOCUMENT_KINDS = ['Workspace', ...compositionDocs.COMPOSITION_KINDS, 'Api', 'Announcement'];
r.get('/workspaces/:ws/documents', async ({ ctx, params, query }) => {
  const c = await ws(ctx, params, ['admin']);
  const kind = query.get('kind');
  if (kind && !DOCUMENT_KINDS.includes(kind)) throw badRequest(`kind is one of ${DOCUMENT_KINDS.join(', ')}`);
  const out = [];
  if (!kind || kind === 'Workspace') out.push(await workspaceDocs.workspaceDocument(c.workspace));
  if (!kind || compositionDocs.COMPOSITION_KINDS.includes(kind)) out.push(...(await compositionDocs.compositionDocuments(c.workspace, kind)));
  if (!kind || kind === 'Api') for (const a of await db`select * from apis where workspace_id = ${c.workspace.id} order by slug, created_at`) out.push(await apiDocument(a));
  if (!kind || kind === 'Announcement') out.push(...(await workspaceDocs.announcementDocuments(c.workspace)));
  return out;
});

// the declarative documents of a workspace, applied in their order of need: the workspace (its categories, its teams),
// its dictionaries, shared resources and policy groups, its apis, the announcements of its apis, its portal. A Workspace
// document of a workspace that does not exist yet makes it — an administrator of the installation
const KIND_ORDER = { Workspace: 0, Dictionary: 1, SharedResource: 2, PolicyGroup: 3, Api: 4, Announcement: 5, Portal: 6 };
r.post('/workspaces/:ws/apply', async ({ ctx, params, body, query }) => {
  const docs = (Array.isArray(body) ? body : body.items || [body]).map((d, i) => [d, i]);
  const unknown = docs.find(([d]) => !(d?.kind in KIND_ORDER));
  if (unknown) throw badRequest(`document #${unknown[1] + 1}: its kind is one of ${Object.keys(KIND_ORDER).join(', ')} — not ${unknown[0]?.kind || 'none'}`);
  docs.sort(([a, i], [b, j]) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || i - j);
  const results = [];
  const wsDoc = docs.find(([d]) => d.kind === 'Workspace')?.[0];
  if (wsDoc && !(await db`select 1 from workspaces where slug = ${params.ws}`).length) {
    if (wsDoc.metadata?.name !== params.ws) throw badRequest(`this document is the workspace ${wsDoc.metadata?.name}, not ${params.ws}`);
    await workspaceDocs.createFromDocument(ctx, wsDoc);
    results.push({ kind: 'Workspace', slug: params.ws, action: 'created' });
  }
  let c = await ws(ctx, params);
  for (const [doc] of docs) {
    if (doc.kind === 'Workspace') {
      requireWorkspaceAdmin(c);
      const res = await workspaceDocs.applyWorkspaceDocument(c, c.workspace, doc);
      const made = results.find((r) => r.kind === 'Workspace');
      if (made) Object.assign(made, { teams: res.teams, warnings: res.warnings });
      else results.push({ kind: 'Workspace', slug: c.workspace.slug, ...res });
      // what follows reads the workspace as it now is
      c = await ws(ctx, params);
      continue;
    }
    if (doc.kind === 'Announcement') {
      results.push({ kind: 'Announcement', ...(await workspaceDocs.applyAnnouncementDocument(c, c.workspace, doc, { checkManage: true })) });
      continue;
    }
    // a group, a resource: their versions added, the draft published when asked — as for an api
    if (compositionDocs.COMPOSITION_KINDS.includes(doc.kind)) {
      results.push(await compositionDocs.applyCompositionDocument(c, c.workspace, doc, { publish: query.get('publish') === 'true', comment: query.get('comment') || 'apply' }));
      continue;
    }
    if (doc.kind === 'Portal') {
      requireWorkspaceAdmin(c);
      const res = await portalDesign.applyPortalDocument(c, c.workspace, doc, { managedBy: query.get('managed_by') || null, publish: query.get('publish') === 'true', comment: query.get('comment') || 'apply', force: query.get('force') === 'true' });
      results.push({ kind: 'Portal', slug: c.workspace.slug, ...res });
      continue;
    }
    // an api that exists is changed by who can manage it, as from the console
    const res = await applyApiDocument(c, c.workspace, doc, { managedBy: query.get('managed_by') || null, checkManage: true });
    res.kind = 'Api';
    const api = await apis.getApi(c.workspace.id, res.api.id);
    if (query.get('publish') === 'true' || query.get('deploy') === 'true') await apis.requireManageApi(c, api);
    if (query.get('publish') === 'true') {
      const pending = await apis.pendingChanges(api);
      if (pending.hasChanges) {
        const pub = await apis.publish(c, api, { comment: query.get('comment') || 'apply' });
        res.snapshot = pub.snapshot.number;
        if (query.get('deploy') === 'true') {
          const dep = await deployments.deploy(c, await apis.getApi(c.workspace.id, api.id), { snapshot: pub.snapshot.id });
          res.deployment = dep.deployment.status;
        }
      } else res.snapshot = 'unchanged';
    }
    results.push(res);
  }
  return results;
});

r.get('/meta/auth-kinds', async () => AUTH_KINDS);

export const adminRouter = r;
