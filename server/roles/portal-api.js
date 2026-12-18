// The developer portal API (/front/api). One portal per workspace: the workspace is resolved
// from the URL by the server, never from a session. The catalogue is served from the snapshots that
// run on the gateway, so it stays readable during a gateway incident.

import * as portalDesign from '../domain/portal-design.js';
import { imageUrl } from '../domain/api-identity.js';
import { chatMessages, chatTools } from '../domain/chat-messages.js';
import { readCertificate } from '../domain/pki.js';
import { Router, badRequest, forbidden, notFound, unauthorized } from '../http/router.js';
import { pageParams } from '../http/paging.js';
import { db } from '../db/index.js';
import * as identity from '../domain/identity.js';
import * as applications from '../domain/applications.js';
import * as subscriptions from '../domain/subscriptions.js';
import * as analytics from '../domain/analytics.js';
import { audit } from '../domain/audit.js';
import { normalizeDraft, parseSpec } from '../domain/model.js';
import { GATEWAY_SCHEMES, publicOperations, withGatewaySecurity } from '../domain/gateway-security.js';
import { aiOpenapi, endpointKey, eventsAsyncapi, pluginEndpoints, typedEndpoints } from '../domain/typed-docs.js';
import { parseMcpDescriptor } from '../../web/shared/mcp-descriptor.js';
import { budgetSummary } from '../domain/ai-budgets.js';
import { typedQuotaSummary } from '../domain/typed-quotas.js';
import { accessSummary } from '../domain/plan-access.js';
import { accessView, ownLimitsSummary } from '../domain/subscription-overrides.js';
import { runningDraft } from '../domain/subscription-fields.js';
import { gatewaySettings, oto } from '../otoroshi/client.js';
import YAML from 'yaml';
import { listFields } from '../domain/metadata.js';
import { isFixed } from '../domain/field-rules.js';
import { subscriptionFields } from '../domain/subscription-fields.js';
import * as notifications from '../domain/notifications.js';
import { resolveLocal } from '../otoroshi/vault-refs.js';
import * as billing from '../payments/billing.js';
import * as discovery from '../domain/discovery.js';
import * as announcements from '../domain/announcements.js';
import * as messages from '../domain/messages.js';
import { usageOf } from '../payments/usage.js';
import { portalUrl } from '../portal-exposure.js';
import * as joining from '../domain/joining.js';
import * as teams from '../domain/teams.js';
import * as access from '../domain/access.js';
import * as testers from '../domain/testers.js';
import * as leaving from '../domain/leaving.js';
import * as workflow from '../domain/workflow.js';
import { followComputed } from '../domain/subscription-fields.js';
import { changedPaths } from '../domain/field-rules.js';
import { portalAuth } from '../auth/settings.js';

const r = new Router();

export async function gatewayBaseUrl(draft) {
  const gw = await gatewaySettings();
  const scheme = gw.publicScheme || 'http';
  const port = gw.publicPort ? String(gw.publicPort) : '';
  const defaultPort = (scheme === 'http' && port === '80') || (scheme === 'https' && port === '443');
  const cp = !draft.entrypoint.contextPath || draft.entrypoint.contextPath === '/' ? '' : draft.entrypoint.contextPath.replace(/\/$/, '');
  // a domain that differs between environments is a vault reference the gateway resolves
  return `${scheme}://${await resolveLocal(draft.entrypoint.domain)}${port && !defaultPort ? `:${port}` : ''}${cp}`;
}

// the catalogue: what is deployed, filtered by the visibility ACL (visibility is never projected)
async function catalogue(ctx) {
  const rows = await db`select a.id, a.slug, a.team_id, a.lifecycle, a.previous_version_id, a.categories, a.featured, s.content, s.number, s.published_at
    from apis a
    join lateral (select d.snapshot_id, d.action from api_deployments d where d.api_id = a.id and d.status = 'deployed' order by d.finished_at desc limit 1) dep on true
    join api_snapshots s on s.id = dep.snapshot_id
    where a.workspace_id = ${ctx.workspace.id} and dep.action = 'deploy' and a.lifecycle in ('published', 'deprecated')
    order by a.slug, a.created_at`;
  // a person who is not a member — waiting for approval, refused — sees what anybody sees
  const tags = await identity.userAclTags(ctx.role ? ctx.user : null, ctx.workspace.id);
  const privileged = ctx.user?.is_admin || ['admin', 'producer'].includes(ctx.role);
  return rows.filter((row) => identity.aclAllows(row.content.api.visibility, row.content.api.acl, tags, privileged)).map((row) => ({ row, tags, privileged }));
}

function publicPlan(p, draft) {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    status: p.status,
    auth_kind: p.auth.kind,
    validation: p.validation,
    subscribable: p.subscribable && p.status === 'published',
    // listed on request: subscribing needs the access a team asks for
    on_request: p.visibility === 'semi_public',
    rate_limit: p.rateLimit.enabled ? { calls: p.rateLimit.calls, window_ms: p.rateLimit.windowMs } : null,
    // what each subscription of a plan of an AI api may spend
    ai_budget: draft.type === 'ai' ? budgetSummary(p) : null,
    // the tool calls of a plan of an MCP server, the events of one of an event broker proxy
    typed_quota: typedQuotaSummary(p, draft.type),
    // what its keys may use of an API of an extension: its models, its tools and scopes, its channels — what it restricts
    access: accessSummary(p.access, draft.type),
    // what really applies, never a theoretical total
    quota: { daily: p.quota.daily, monthly: p.quota.monthly },
    resources:
      p.resourceFilter.mode === 'only'
        ? p.resourceFilter.resources.map((rid) => draft.resources.find((r) => r.id === rid)).filter(Boolean).map((r) => ({ name: r.name, path: r.path, methods: r.methods }))
        : null,
    terms: p.terms.enabled ? { url: p.terms.url, page: p.terms.pageSlug } : null,
    usage_statement: p.usageStatement.enabled ? { required: p.usageStatement.required, prompt: p.usageStatement.prompt } : null,
    // a fixed term: its subscriptions end that long after they start (a paid one is paid once for it)
    term: p.term.length ? { length: p.term.length, unit: p.term.unit, renewable: p.term.renewal.enabled } : null,
    pricing:
      p.pricing.kind === 'paid'
        ? {
            amount: p.pricing.amount,
            currency: p.pricing.currency,
            interval: p.pricing.interval,
            usage: p.pricing.usage.enabled ? { unit_amount: Number(p.pricing.usage.unitAmount) || 0, counts: p.pricing.usage.counts } : null,
          }
        : null,
    // a price on quote: agreed with each consumer, its label by language (empty: the portal says so in its words)
    quote: p.pricing.kind === 'quote' ? { label: p.pricing.label } : null,
  };
}

// what the portal shows of the discovery axes: the workspace may keep its reviews or its usage off
function discoveryOf(portal = {}) {
  return { reviews: portal.discovery?.reviews !== false, usage: portal.discovery?.usage !== false, categories: portal.categories || [] };
}

// the signals of the catalogue, once per listing: the rating of each api, its subscribed
// applications and its calls of the last thirty days, across its versions
async function signals(ctx) {
  const d = discoveryOf(ctx.workspace.portal);
  const [rated, subscribed, calls, ids] = await Promise.all([
    d.reviews ? discovery.ratings(ctx.workspace.id) : new Map(),
    d.usage ? discovery.subscribers(ctx.workspace.id) : new Map(),
    d.usage ? analytics.callsByApi(ctx.workspace.id, 30).catch(() => new Map()) : new Map(),
    db`select id, slug from apis where workspace_id = ${ctx.workspace.id}`,
  ]);
  const callsBySlug = new Map();
  for (const { id, slug } of ids) if (calls.has(id)) callsBySlug.set(slug, (callsBySlug.get(slug) || 0) + calls.get(id));
  return { d, rated, subscribed, callsBySlug };
}

function placementOf(row, sig) {
  const known = new Set(sig.d.categories.map((c) => c.slug));
  return {
    categories: (row.categories || []).filter((c) => known.has(c)),
    featured: !!row.featured,
    rating: sig.d.reviews ? sig.rated.get(row.slug) || null : undefined,
    usage: sig.d.usage ? { applications: sig.subscribed.get(row.slug) || 0, calls_30d: sig.callsBySlug.get(row.slug) || 0 } : undefined,
  };
}

// the plans of an api its reader sees: published or deprecated, its visibility allowing them
function visiblePlans(entry, draft) {
  return draft.plans.filter((p) => ['published', 'deprecated'].includes(p.status) && identity.aclAllows(p.visibility, p.acl, entry.tags, entry.privileged));
}

// what of an api is called without a credential: its public resources, the endpoints of the plugins of
// its typed resources it opens — where they answer, and the limits of their callers
function publicView(draft, baseUrl) {
  const join = (...parts) => parts.reduce((a, p) => (p === '/' || !p ? a : `${a.replace(/\/$/, '')}${p}`), String(baseUrl));
  const enabled = draft.resources.filter((r) => r.enabled !== false);
  const resources = enabled.filter((r) => r.public).map((r) => ({ name: r.name, methods: r.methods, url: join(r.path), exact: !!r.exact }));
  const endpoints = enabled
    .filter((r) => !r.public && r.publicEndpoints?.length)
    .flatMap((r) => {
      const known = pluginEndpoints(draft.backends.find((b) => b.id === r.backendId));
      return r.publicEndpoints.map((key) => {
        const e = known.find((x) => endpointKey(x) === key);
        const [method, path] = key.split(' ');
        return { method, url: join(r.path, path), title: e?.title || path };
      });
    });
  if (!resources.length && !endpoints.length) return null;
  const rl = draft.publicAccess?.rateLimit;
  return { resources, endpoints, rate_limit: rl?.enabled ? { calls: rl.calls, window_ms: rl.windowMs } : null };
}

async function apiView(entry, { full = false, sig = null } = {}) {
  const { row, tags, privileged } = entry;
  const c = row.content;
  const draft = normalizeDraft(c.draft);
  const base = {
    id: row.id,
    slug: row.slug,
    name: c.api.name,
    version: c.api.version,
    description: c.api.description,
    // its name and its description by language (the portal picks the reader's), its image — as published
    ...(c.api.translations ? { translations: c.api.translations } : {}),
    image: imageUrl(c.api.image),
    tags: c.api.tags,
    lifecycle: row.lifecycle,
    snapshot: row.number,
    published_at: row.published_at,
    plans_count: draft.plans.filter((p) => p.status === 'published').length,
    type: draft.type,
    // an AI inference proxy has the OpenAPI of its OpenAI-compatible API, an event broker proxy the
    // AsyncAPI of its channels, when its producer wrote none
    has_openapi: !!draft.openapi.content?.trim() || draft.type === 'ai',
    has_asyncapi: !!parseSpec(draft.asyncapi.content)?.asyncapi || draft.type === 'events',
    // an MCP server described in its version: the portal shows its tools without calling it
    has_mcp_descriptor: draft.type === 'mcp' && !!parseMcpDescriptor(draft.mcpDescriptor?.content).descriptor,
    ...(sig ? placementOf(row, sig) : {}),
  };
  if (!full) return base;
  const baseUrl = await gatewayBaseUrl(draft);
  return {
    ...base,
    base_url: baseUrl,
    // where the backends that are plugins of the gateway answer: an OpenAI-compatible API, an MCP
    // endpoint, channels
    ...(draft.type !== 'http' ? { endpoints: typedEndpoints(draft, baseUrl) } : {}),
    resources: draft.resources.filter((r) => r.enabled).map((r) => ({ name: r.name, description: r.description, path: r.path, methods: r.methods, public: !!r.public })),
    // called without a credential, through a plan the product derives
    public: publicView(draft, baseUrl),
    plans: visiblePlans(entry, draft).map((p) => publicPlan(p, draft)),
    languages: draft.documentation.languages,
    default_language: draft.documentation.defaultLanguage,
    pages: (c.docs?.pages || []).map((p) => ({ id: p.id, slug: p.slug, parent_id: p.parent_id, position: p.position, title: p.title })),
  };
}

async function findEntry(ctx, idOrSlug) {
  const list = await catalogue(ctx);
  const matching = list.filter((e) => e.row.id === idOrSlug || e.row.slug === idOrSlug);
  if (!matching.length) throw notFound('api not found');
  // by slug: the most recent version
  return matching[matching.length - 1];
}

function requireSignedIn(ctx) {
  if (!ctx.user) throw unauthorized('please sign in');
}

// what the portal does for its members only: a person signed in who is not one — waiting for
// approval, refused, a member of another portal — is refused
function requireUser(ctx) {
  requireSignedIn(ctx);
  if (!ctx.role) throw forbidden('you are not a member of this portal yet');
}

async function myApplicationIds(ctx) {
  const apps = await applications.listApplications(ctx.workspace.id, { userId: ctx.user.id, side: 'portal' });
  return apps.map((a) => a.id);
}

// ---------------------------------------------------------------- portal & auth

function publicPortal(portal = {}) {
  const { oidc, playground, ...rest } = portal;
  return { ...rest, sso: oidc?.enabled ? { label: oidc.label || 'single sign-on' } : null };
}

r.get('/portal', async ({ ctx, query }) => {
  // the published design, or the draft through a preview link of the console
  const preview = query.get('preview') && portalDesign.readPreviewToken(query.get('preview'), ctx.workspace);
  const shown = preview ? { number: null, design: await portalDesign.draftOf(ctx.workspace) } : await portalDesign.publishedDesign(ctx.workspace);
  return {
    workspace: { slug: ctx.workspace.slug, name: ctx.workspace.name, description: ctx.workspace.description },
    portal: { ...publicPortal(ctx.workspace.portal), usageHistoryDays: await identity.usageHistoryDays(ctx.workspace) },
    design: { ...portalDesign.publicDesign(shown.design, ctx.workspace, shown.number), preview: !!preview },
    user: ctx.user ? { ...identity.publicUser(ctx.user), role: ctx.role } : null,
    joining: ctx.user ? await joining.joinState(ctx.workspace, ctx.user, ctx.role) : null,
  };
});

// the language the person uses on the portal: what their notifications and their emails are written in
r.put('/me/lang', async ({ ctx, body }) => {
  requireSignedIn(ctx);
  return identity.setLanguage(ctx.user, body?.lang);
});

r.get('/me', async ({ ctx }) => {
  requireSignedIn(ctx);
  const teams = await identity.listTeams(ctx.workspace.id, ctx.user.id);
  return { user: identity.publicUser(ctx.user), role: ctx.role, teams };
});

// An external validator of a request, by the signed link of their email — no account: what they decide on, then
// their decision. A third-party system that answered later calls back with its own
r.get('/validations/:token', async ({ ctx, params }) => workflow.validatorView(ctx.workspace.id, params.token));
r.post('/validations/:token', async ({ ctx, params, body }) => workflow.validatorDecides(ctx.workspace.id, params.token, { accept: body?.decision === 'accept', message: body?.message }));
r.post('/validations/callback/:token', async ({ params, body }) => workflow.callback(params.token, body || {}));

// leaving this portal, the account with its last membership: what goes first, then done — the password asked
// again (a recent sign-in for an account of an identity provider)
r.get('/me/leave', async ({ ctx }) => {
  requireSignedIn(ctx);
  return leaving.planOf(ctx);
});
r.post('/me/leave', async ({ ctx, body }) => {
  requireSignedIn(ctx);
  return leaving.leavePortal(ctx, { password: body?.password });
});

// joining the portal: what it asks the people who join, whether they wait for an administrator, and
// where the person signed in stands — for the sign-up page too, before any account
r.get('/join', async ({ ctx }) => {
  const form = await joining.joinForm(ctx.workspace);
  const j = joining.joiningOf(ctx.workspace.portal);
  return {
    approval: j.approval,
    identity_provider_exempt: j.identityProviderExempt,
    retry_after_days: j.retryAfterDays,
    fields: form.fields,
    motivation: form.motivation,
    state: ctx.user ? await joining.joinState(ctx.workspace, ctx.user, ctx.role) : null,
  };
});

// a person signed in who is not a member: the form answered, they join — or ask to, and wait. Not
// while a request of theirs waits, nor before the delay after a refusal
r.post('/join', async ({ ctx, body }) => {
  requireSignedIn(ctx);
  // the identity provider signed them in: an account of no password, on a portal that has one
  const idp = !ctx.user.password_hash && portalAuth(ctx.workspace).oidc.enabled;
  if (!ctx.role && !ctx.workspace.portal?.selfSignup && !idp) throw forbidden('you are not a member of this portal');
  // the exemption of the identity provider is decided as it signs the person in, never here
  return joining.join(ctx, ctx.workspace, ctx.user, { via: 'portal', recordedVia: idp ? 'oidc' : 'portal', answers: body?.answers, motivation: body?.motivation });
});

// the person whose request waits: they withdraw it — they ask again when they want —, or change their answers — the
// review starting over at its first step
r.delete('/join', async ({ ctx }) => {
  requireSignedIn(ctx);
  return joining.withdrawRequest(ctx, ctx.workspace, ctx.user);
});
r.put('/join', async ({ ctx, body }) => {
  requireSignedIn(ctx);
  return joining.changeAnswers(ctx, ctx.workspace, ctx.user, { answers: body?.answers, motivation: body?.motivation });
});

// the typed fields the portal asks: the request form of a subscription, the application fields
// the typed fields the portal asks: the request form of a subscription, the application fields. Given
// an api and a plan, the request form is the plan's: the fields of the workspace, of the api and of
// the plan, but those written in hard — what lands on the keys stays the producers' concern
r.get('/metadata-fields', async ({ ctx, query }) => {
  const fields = (await listFields(ctx.workspace.id)).filter((f) => f.portal && ['subscription', 'application'].includes(f.scope) && !isFixed(f));
  const apiId = query.get('api');
  const planId = query.get('plan');
  const owned = apiId && planId ? (await db`select 1 from apis where id = ${apiId} and workspace_id = ${ctx.workspace.id}`).length : 0;
  const forPlan = owned
    ? (await subscriptionFields(ctx.workspace.id, apiId, planId)).filter((f) => f.portal && !isFixed(f)).map((f) => ({ ...f, scope: 'subscription' }))
    : fields.filter((f) => f.scope === 'subscription');
  return [...forPlan, ...fields.filter((f) => f.scope === 'application')].map(({ workspace_id, key_name, value, origin, overrides, ...f }) => f);
});

// ---------------------------------------------------------------- catalogue

// the order of the catalogue: the featured apis first, then by name, unless asked otherwise
const SORTS = {
  featured: (a, b) => Number(b.featured) - Number(a.featured) || a.name.localeCompare(b.name),
  name: (a, b) => a.name.localeCompare(b.name),
  popular: (a, b) => (b.usage?.applications || 0) - (a.usage?.applications || 0) || (b.usage?.calls_30d || 0) - (a.usage?.calls_30d || 0) || a.name.localeCompare(b.name),
  rating: (a, b) => (b.rating?.average || 0) - (a.rating?.average || 0) || (b.rating?.count || 0) - (a.rating?.count || 0) || a.name.localeCompare(b.name),
  recent: (a, b) => String(b.published_at).localeCompare(String(a.published_at)),
};

r.get('/apis', async ({ ctx, query }) => {
  const list = await catalogue(ctx);
  const q = (query.get('q') || '').toLowerCase();
  const tag = query.get('tag');
  const category = query.get('category');
  const sig = await signals(ctx);
  const views = await Promise.all(list.map((e) => apiView(e, { sig })));
  const sort = SORTS[query.get('sort')] || SORTS.featured;
  return views
    .filter(
      (a) =>
        (!q || a.name.toLowerCase().includes(q) || (a.description || '').toLowerCase().includes(q) || (a.tags || []).some((t) => t.toLowerCase().includes(q))) &&
        (!tag || (a.tags || []).includes(tag)) &&
        (!category || a.categories.includes(category)) &&
        (query.get('featured') !== 'true' || a.featured)
    )
    .sort(sort);
});

// Listed on request: for the API and each of its plans, whether it is, and which of the teams of the reader have
// the access — or asked for it —; the requests of their teams for this API
r.get('/apis/:api/access', async ({ ctx, params }) => {
  const entry = await findEntry(ctx, params.api);
  const draft = normalizeDraft(entry.row.content.draft);
  const snapshotApi = entry.row.content.api;
  const plans = visiblePlans(entry, draft);
  const onRequest = snapshotApi.visibility === 'semi_public' || plans.some((p) => p.visibility === 'semi_public' || !p.subscribable);
  if (!ctx.user || !ctx.role || !onRequest) return { on_request: snapshotApi.visibility === 'semi_public', teams: [], plans: Object.fromEntries(plans.map((p) => [p.id, { on_request: p.visibility === 'semi_public', teams: [] }])), requests: [] };
  const [api] = await db`select * from apis where id = ${entry.row.id}`;
  const mine = await identity.listTeams(ctx.workspace.id, ctx.user.id, { side: 'portal' });
  const requests = await access.requestsOfPerson(ctx.workspace.id, ctx.user, api.id);
  const pending = (teamId, planId, kind) => requests.find((r) => r.status === 'pending' && r.team_id === teamId && (r.plan_id || null) === (planId || null) && r.kind === kind) || null;
  const tags = entry.tags;
  const teamsFor = (plan) =>
    mine.map((t) => {
      const has = access.hasAccess({ api, snapshotApi, plan, teamId: t.id, userTags: tags });
      return { id: t.id, name: t.name, personal: !!t.personal, has: plan ? has.ok : has.api, pending: pending(t.id, plan?.id || null, 'access')?.id || null };
    });
  return {
    on_request: snapshotApi.visibility === 'semi_public',
    teams: teamsFor(null),
    plans: Object.fromEntries(plans.map((p) => [p.id, { on_request: p.visibility === 'semi_public', subscribable: !!p.subscribable, teams: teamsFor(p) }])),
    requests,
  };
});

// a team of the reader asks: the access to the API or to one of its plans listed on request, or a plan out of
// self-service for one of its applications
r.post('/apis/:api/access-requests', async ({ ctx, params, body }) => {
  requireSignedIn(ctx);
  if (!ctx.role) throw forbidden('you are not a member of this portal');
  const entry = await findEntry(ctx, params.api);
  const draft = normalizeDraft(entry.row.content.draft);
  const plan = body.plan_id ? visiblePlans(entry, draft).find((p) => p.id === body.plan_id) : null;
  if (body.plan_id && !plan) throw notFound('plan not found');
  const [api] = await db`select * from apis where id = ${entry.row.id}`;
  return access.requestAccess(ctx, ctx.workspace, { api, snapshotApi: entry.row.content.api, plan, teamId: body.team_id, applicationId: body.application_id || null, message: body.message, kind: body.kind === 'subscription' ? 'subscription' : 'access' });
});

r.get('/apis/:api', async ({ ctx, params }) => {
  const entry = await findEntry(ctx, params.api);
  const view = await apiView(entry, { full: true, sig: await signals(ctx) });
  const versions = (await catalogue(ctx)).filter((e) => e.row.slug === entry.row.slug).map((e) => ({ id: e.row.id, version: e.row.content.api.version, lifecycle: e.row.lifecycle }));
  const announced = (await db`select count(*)::int as n from api_announcements where workspace_id = ${ctx.workspace.id} and api_slug = ${entry.row.slug}`)[0].n;
  // the chat of an MCP server: whether it has an LLM, and its model — never its url nor its key; whether the
  // reader may try with the test key of the API — never the key
  const [row] = await db`select testers from apis where id = ${entry.row.id}`;
  const chat = row?.testers?.chat?.url ? { model: row.testers.chat.model || null } : null;
  // listed on request: subscribing needs the access a team asks for
  return { ...view, versions, announcements_count: announced, on_request: entry.row.content.api.visibility === 'semi_public', chat, test_key: await testers.offersTestKey(row || {}, ctx) };
});

// the announcements of an api, across its versions, to whoever can see the api: the most recent first
r.get('/apis/:api/announcements', async ({ ctx, params }) => {
  const entry = await findEntry(ctx, params.api);
  return (await announcements.listAnnouncements(ctx.workspace.id, entry.row.slug)).map(({ id, title, body, created_at, updated_at, author_name }) => ({ id, title, body, created_at, updated_at, author_name }));
});

// the reviews of an api, across its versions: from the consumers who subscribed to it
r.get('/apis/:api/reviews', async ({ ctx, params }) => {
  const entry = await findEntry(ctx, params.api);
  if (!discoveryOf(ctx.workspace.portal).reviews) throw notFound('this portal has no reviews');
  const list = await discovery.listReviews(ctx.workspace.id, entry.row.slug);
  return {
    rating: list.length ? { average: Math.round((list.reduce((s, r) => s + r.rating, 0) / list.length) * 10) / 10, count: list.length } : null,
    reviews: list.map(({ user_id, hidden, hidden_by, ...r }) => ({ ...r, mine: user_id === ctx.user?.id })),
    can_review: !!ctx.role && (await discovery.canReview(ctx.user, ctx.workspace.id, entry.row.slug)),
  };
});

r.put('/apis/:api/reviews/mine', async ({ ctx, params, body }) => {
  requireUser(ctx);
  const entry = await findEntry(ctx, params.api);
  if (!discoveryOf(ctx.workspace.portal).reviews) throw notFound('this portal has no reviews');
  const saved = await discovery.saveReview(ctx, ctx.workspace.id, entry.row.slug, body || {});
  return { id: saved.id, rating: saved.rating, comment: saved.comment, updated_at: saved.updated_at };
});

r.delete('/apis/:api/reviews/mine', async ({ ctx, params }) => {
  requireUser(ctx);
  const entry = await findEntry(ctx, params.api);
  await discovery.deleteReview(ctx, ctx.workspace.id, entry.row.slug);
  return { deleted: true };
});

r.get('/apis/:api/pages/:page', async ({ ctx, params }) => {
  const entry = await findEntry(ctx, params.api);
  const page = (entry.row.content.docs?.pages || []).find((p) => p.slug === params.page || p.id === params.page);
  if (!page) throw notFound('page not found');
  return page;
});

// the OpenAPI document of the deployed snapshot, its servers pointing at the gateway
r.get('/apis/:api/openapi', async ({ ctx, params }) => {
  const entry = await findEntry(ctx, params.api);
  const draft = normalizeDraft(entry.row.content.draft);
  const raw = draft.openapi.content || '';
  // an AI inference proxy without a specification of its own: the one of its OpenAI-compatible API
  if (!raw.trim() && draft.type === 'ai') return withGatewaySecurity(aiOpenapi(draft, entry.row.content.api, await gatewayBaseUrl(draft)), visiblePlans(entry, draft).map((p) => p.auth.kind), publicOperations(draft));
  if (!raw.trim()) throw notFound('this api has no openapi specification');
  let spec;
  try {
    spec = raw.trim().startsWith('{') ? JSON.parse(raw) : YAML.parse(raw);
  } catch (e) {
    throw badRequest('the openapi specification of this api cannot be parsed');
  }
  spec.servers = [{ url: await gatewayBaseUrl(draft), description: 'Otoroshi gateway' }];
  // as its consumers reach it: authenticated by the gateway, as the plans the reader sees say
  return withGatewaySecurity(spec, visiblePlans(entry, draft).map((p) => p.auth.kind), publicOperations(draft));
});

// the AsyncAPI specification of an event-driven api, its servers the gateway: the brokers stay
// private, the consumers reach them through the routes of the api
r.get('/apis/:api/asyncapi', async ({ ctx, params }) => {
  const entry = await findEntry(ctx, params.api);
  const draft = normalizeDraft(entry.row.content.draft);
  const own = parseSpec(draft.asyncapi.content);
  // an event broker proxy: its channels as the gateway serves them, the events of its producer's document in
  // them — unless the producer serves their own document instead
  if (draft.type === 'events' && !(own?.asyncapi && draft.asyncapi.override)) return eventsAsyncapi(draft, entry.row.content.api, await gatewayBaseUrl(draft), own?.asyncapi ? own : null);
  const spec = own;
  if (!spec?.asyncapi) throw notFound('this api has no AsyncAPI specification');
  const base = new URL(await gatewayBaseUrl(draft));
  const pathname = base.pathname === '/' ? '' : base.pathname;
  spec.servers = String(spec.asyncapi).startsWith('2')
    ? { gateway: { url: `${base.origin}${pathname}`, protocol: base.protocol.replace(':', ''), description: 'Otoroshi gateway' } }
    : { gateway: { host: base.host, pathname: pathname || undefined, protocol: base.protocol.replace(':', ''), description: 'Otoroshi gateway' } };
  return spec;
});

// the MCP descriptor of the deployed snapshot of an MCP api: what its server lists, as its producer kept it
r.get('/apis/:api/mcp-descriptor', async ({ ctx, params }) => {
  const entry = await findEntry(ctx, params.api);
  const draft = normalizeDraft(entry.row.content.draft);
  const { descriptor } = draft.type === 'mcp' ? parseMcpDescriptor(draft.mcpDescriptor?.content) : {};
  if (!descriptor) throw notFound('this api has no MCP descriptor');
  return descriptor;
});

// ---------------------------------------------------------------- teams (an individual gets an implicit one)
// Its owners manage a team of the portal — invite, remove, choose the roles and who sees the secrets —,
// its members use its applications

r.get('/teams', async ({ ctx }) => {
  requireUser(ctx);
  await identity.personalTeam(ctx, ctx.workspace.id, ctx.user);
  const mine = await identity.listTeams(ctx.workspace.id, ctx.user.id, { side: 'portal' });
  return Promise.all(mine.map((t) => teams.teamView(ctx, t)));
});

r.post('/teams', async ({ ctx, body }) => {
  requireUser(ctx);
  return identity.createTeam(ctx, ctx.workspace.id, { name: body.name, description: body.description, ownerId: ctx.user.id, side: 'portal' });
});

// a team of the portal the person signed in is a member of
async function myTeam(ctx, id) {
  requireUser(ctx);
  const team = await identity.findTeam(ctx.workspace.id, id);
  if (!team || team.side !== 'portal' || !(await identity.isTeamMember(team.id, ctx.user.id))) throw notFound('team not found');
  return team;
}

// its name, its description, who sees the secrets of its applications: its owners
r.put('/teams/:team', async ({ ctx, params, body }) => {
  const team = await myTeam(ctx, params.team);
  await identity.requireManageTeam(ctx, team);
  if (team.personal && body.secrets) throw badRequest('a personal team has its user alone');
  const updated = await identity.updateTeam(ctx, team, { name: body.name, description: body.description, secrets: body.secrets });
  await followComputed(ctx, ctx.workspace.id, 'team', [team.id], changedPaths('team', team, updated), { what: `team ${updated.name} changed` });
  return teams.teamView(ctx, updated);
});

// the invitations waiting for the person signed in
r.get('/teams/invitations', async ({ ctx }) => {
  requireUser(ctx);
  return teams.myInvitations(ctx.workspace, ctx.user);
});
r.post('/teams/invitations/:id/accept', async ({ ctx, params }) => teams.acceptInvitation(ctx, ctx.workspace, params.id, { join: joining.join }));
r.post('/teams/invitations/:id/decline', async ({ ctx, params }) => teams.declineInvitation(ctx, ctx.workspace, params.id));

// an owner invites an address: the person accepts or declines. The answer never says whether the address
// has an account, nor who is a member of the console
const inviteRoute = async ({ ctx, params, body }) => {
  const team = await myTeam(ctx, params.team);
  await teams.invite(ctx, ctx.workspace, team, { email: body.email, role: body.role || 'member', lang: body.lang });
  return { invited: true };
};
r.post('/teams/:team/invitations', inviteRoute);
// the address of the portal before invitations: an invitation too
r.post('/teams/:team/members', inviteRoute);
r.delete('/teams/:team/invitations/:id', async ({ ctx, params }) => teams.cancelInvitation(ctx, await myTeam(ctx, params.team), params.id));

// a member made owner, an owner made member
r.put('/teams/:team/members/:user', async ({ ctx, params, body }) => teams.setRole(ctx, await myTeam(ctx, params.team), params.user, body.role));

// a member removed by an owner, or the person signed in leaving (their own id); ?rotate=true makes the
// secrets the removed member could see anew
r.delete('/teams/:team/members/:user', async ({ ctx, params, query }) =>
  teams.removeMember(ctx, await myTeam(ctx, params.team), params.user, { rotate: ['true', '1'].includes(query.get('rotate')) })
);

// whether the person signed in sees the secrets of an application: its team says — every member, or its
// owners only. One who does not still calls with its keys through the portal, never reading them
const seesSecrets = async (ctx, app) => teams.canSeeSecrets(ctx, await identity.findTeam(ctx.workspace.id, app.team_id));
const withoutSecret = ({ client_secret, bearer, next_secret, next_bearer, ...c }) => ({ ...c, hidden: true });

// ---------------------------------------------------------------- applications

r.get('/applications', async ({ ctx }) => {
  requireUser(ctx);
  return applications.listApplications(ctx.workspace.id, { userId: ctx.user.id, side: 'portal' });
});

r.post('/applications', async ({ ctx, body }) => {
  requireUser(ctx);
  const teamId = body.team_id || (await identity.personalTeam(ctx, ctx.workspace.id, ctx.user)).id;
  return applications.createApplication(ctx, ctx.workspace.id, { ...body, team_id: teamId });
});

r.get('/applications/:app', async ({ ctx, params }) => {
  requireUser(ctx);
  const app = await applications.getApplication(ctx.workspace.id, params.app);
  await applications.requireSeeApplication(ctx, app);
  const subs = await subscriptions.listSubscriptions(ctx.workspace.id, { applicationId: app.id });
  // what each one's keys may use: its plan's access, or its own
  const accessOf = async (s) => {
    const draft = await runningDraft(s.api_id);
    return accessView((draft?.plans || []).find((p) => p.id === s.plan_id), s.overrides, draft?.type).summary;
  };
  const sees = await seesSecrets(ctx, app);
  const withCreds = await Promise.all(
    subs.map(async ({ overrides, own_metadata, process, ...s }) => ({
      ...s,
      // where a request validated in steps stands: the steps by their name, never who they ask
      process: workflow.consumerProcess(process),
      credentials: (await subscriptions.credentialsOf(s.id)).map((c) => (sees ? c : withoutSecret(c))),
      renewal: await subscriptions.renewalState(s),
      access: await accessOf({ ...s, overrides }),
      // the limits it has of its own instead of its plan's
      own_limits: ownLimitsSummary(overrides),
    }))
  );
  if (sees) await audit(ctx, { action: 'credential.read', entityKind: 'application', entityId: app.id, summary: `credentials of ${app.name} read from the portal`, via: 'portal' });
  return { ...app, subscriptions: withCreds, shared_key: await applications.sharedCredentialOf(app.id), secrets_hidden: !sees };
});

// reads a client certificate a consumer pastes for its application
r.post('/certificates/inspect', async ({ ctx, body }) => {
  requireUser(ctx);
  try {
    return readCertificate(body.pem);
  } catch (e) {
    throw badRequest(`not a readable PEM certificate: ${e.message}`);
  }
});

r.put('/applications/:app', async ({ ctx, params, body }) => {
  requireUser(ctx);
  const app = await applications.getApplication(ctx.workspace.id, params.app);
  await applications.requireSeeApplication(ctx, app);
  const updated = await applications.updateApplication(ctx, app, { name: body.name, description: body.description, client_id: body.client_id, certificates: body.certificates, metadata: body.metadata, shared_credential: body.shared_credential });
  // the keys whose fields compute from the application follow
  await followComputed(ctx, ctx.workspace.id, 'application', [app.id], changedPaths('application', app, updated), { what: `application ${updated.name} changed` });
  return updated;
});

// an application moved to another of the teams of the person signed in, with its keys: by an owner of the
// team it leaves — one always is of their personal team —, never with a payment under way
r.post('/applications/:app/move', async ({ ctx, params, body }) => {
  requireUser(ctx);
  const app = await applications.getApplication(ctx.workspace.id, params.app);
  await applications.requireSeeApplication(ctx, app);
  const from = await identity.findTeam(ctx.workspace.id, app.team_id);
  if (!(await identity.canManageTeam(ctx, from))) throw forbidden('only an owner of its team moves an application to another team');
  const team = await myTeam(ctx, body.team_id || '');
  return applications.moveApplication(ctx, app, team);
});

r.delete('/applications/:app', async ({ ctx, params }) => {
  requireUser(ctx);
  const app = await applications.getApplication(ctx.workspace.id, params.app);
  await applications.requireSeeApplication(ctx, app);
  await applications.deleteApplication(ctx, app);
  return { deleted: true };
});

// ---------------------------------------------------------------- subscriptions

// a subscription as its consumer reads it: where its validation stands, never who the steps ask
const forConsumer = (s) => (s && typeof s === 'object' && 'process' in s ? { ...s, process: workflow.consumerProcess(s.process) } : s);

r.post('/subscriptions', async ({ ctx, body }) => {
  requireUser(ctx);
  const entry = await findEntry(ctx, body.api_id);
  return forConsumer(await subscriptions.requestSubscription(ctx, ctx.workspace.id, { ...body, api_id: entry.row.id }));
});

const mySub = async (ctx, id) => {
  requireUser(ctx);
  const sub = await subscriptions.getSubscription(ctx.workspace.id, id);
  const app = await applications.getApplication(ctx.workspace.id, sub.application_id);
  await applications.requireSeeApplication(ctx, app);
  return sub;
};

// The chat of the portal, to try an MCP server with its tools: a completion of the LLM of the server
// (its Portal › Testers in the console), its key added by the product, nothing kept — the
// conversation lives in the browser, which calls the tools of the server itself, through the gateway,
// with the subscription chosen. For a consumer signed in, with an active subscription to the api. No setting of
// reasoning is forwarded (chat-messages.js)
const PLAYGROUND_FIELDS = ['messages', 'tools', 'tool_choice', 'temperature', 'max_tokens'];
r.post('/apis/:api/playground/chat', async ({ ctx, params, body }) => {
  const entry = await findEntry(ctx, params.api);
  const [row] = await db`select testers, draft from apis where id = ${entry.row.id}`;
  // with the test key of the API, for whom it is offered; with a subscription of the reader otherwise
  const withTestKey = body?.subscription_id === testers.TEST_KEY;
  if (withTestKey) {
    if (!(await testers.offersTestKey(row, ctx))) throw ctx.user ? forbidden('this api offers you no test key') : unauthorized('please sign in');
  } else requireUser(ctx);
  const conf = testers.chatConf(row);
  if (!conf) throw notFound('this MCP server has no LLM for its chat');
  if (!withTestKey) {
    const sub = await mySub(ctx, body?.subscription_id);
    if (sub.api_id !== entry.row.id) throw badRequest('this subscription is not to this api');
    if (sub.status !== 'active') throw badRequest('this subscription is not active');
  }
  if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > 200) throw badRequest('messages: the conversation, 1 to 200 messages');
  const payload = Object.fromEntries(PLAYGROUND_FIELDS.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
  // the conversation and the tools as chat completions take them: nothing a model reasoned is sent back
  payload.messages = chatMessages(body.messages);
  if (!payload.messages.length) throw badRequest('messages: the conversation, 1 to 200 messages');
  if (body.tools !== undefined) payload.tools = chatTools(body.tools);
  if (conf.model) payload.model = conf.model;
  payload.stream = false;
  const text = JSON.stringify(payload);
  if (text.length > 1024 * 1024) throw badRequest('the conversation is larger than 1 MB: start a new one');
  // an endpoint the gateway serves — an AI api of the installation — is reached at the gateway, with its host
  const target = new URL(`${conf.url}/chat/completions`);
  const served = (await db`select 1 from apis where draft->'entrypoint'->>'domain' = ${target.hostname} limit 1`).length > 0;
  const gw = served ? await gatewaySettings() : null;
  const url = served ? `${gw.url}${target.pathname}${target.search}` : target.href;
  const headers = { 'content-type': 'application/json', accept: 'application/json', ...(conf.apiKey ? { authorization: `Bearer ${conf.apiKey}` } : {}), ...(served ? { host: target.host } : {}) };
  const started = performance.now();
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers, body: text, signal: AbortSignal.timeout(120000) });
  } catch (e) {
    throw badRequest(`the LLM of the chat does not answer: ${e.message}`);
  }
  const answer = await res.text();
  let json = null;
  try {
    json = JSON.parse(answer);
  } catch {}
  return { status: res.status, durationMs: Math.round(performance.now() - started), body: json ?? answer.slice(0, 64 * 1024) };
});

// the consumer's own subscriptions to an api, the ones it can call with: what the composer offers
r.get('/apis/:api/my-subscriptions', async ({ ctx, params }) => {
  if (!ctx.user || !ctx.role) return [];
  const entry = await findEntry(ctx, params.api);
  const apps = await applications.listApplications(ctx.workspace.id, { userId: ctx.user.id, side: 'portal' });
  const ids = new Set(apps.map((a) => a.id));
  const subs = await db`select s.id, s.plan_id, s.auth_kind, s.status, s.request->>'plan_name' as plan_name, s.application_id
    from subscriptions s where s.api_id = ${entry.row.id} and s.status = 'active'`;
  const hidden = new Set();
  for (const a of apps) if (!(await seesSecrets(ctx, a))) hidden.add(a.id);
  return subs
    .filter((s) => ids.has(s.application_id) && ['apikey', 'oauth2-local'].includes(s.auth_kind))
    .map((s) => ({ id: s.id, plan_name: s.plan_name || s.plan_id, auth_kind: s.auth_kind, application_name: apps.find((a) => a.id === s.application_id)?.name, secrets_hidden: hidden.has(s.application_id) }));
});

// what the reference tester of the portal sends for one of the consumer's subscriptions to an api: in
// the scheme of the gateway its plan calls with, the API key of an apikey plan, the client id and secret
// of an oauth2-local one. Read from the portal, in the audit trail like any read of credentials
r.get('/apis/:api/my-subscriptions/:sub/credential', async ({ ctx, params }) => {
  requireUser(ctx);
  const entry = await findEntry(ctx, params.api);
  const sub = await mySub(ctx, params.sub);
  if (sub.api_id !== entry.row.id) throw badRequest('this subscription is not to this api');
  if (sub.status !== 'active') throw badRequest('this subscription is not active');
  await teams.requireSeeSecrets(ctx, await identity.findTeam(ctx.workspace.id, (await applications.getApplication(ctx.workspace.id, sub.application_id)).team_id));
  const cred = (await subscriptions.credentialsOf(sub.id)).find((c) => c.status === 'active');
  const scheme = GATEWAY_SCHEMES[sub.auth_kind]?.name;
  if (!cred || !scheme) throw badRequest('this subscription has no credentials to call with');
  await audit(ctx, { action: 'credential.read', entityKind: 'subscription', entityId: sub.id, summary: `credentials of ${sub.id} read from the portal, to try ${entry.row.slug || entry.row.id}`, via: 'portal' });
  return cred.bearer
    ? { scheme, kind: sub.auth_kind, bearer: cred.bearer }
    : { scheme, kind: sub.auth_kind, client_id: cred.client_id, client_secret: cred.client_secret };
});

// the composer of the portal, for the apis without an OpenAPI specification (one composer for
// both faces): the request goes through the gateway — its routing, its plans, its quotas — with the
// credentials of one of the consumer's own subscriptions, or none
r.post('/apis/:api/test', async ({ ctx, params, body }) => {
  const entry = await findEntry(ctx, params.api);
  const draft = normalizeDraft(entry.row.content.draft);
  const cp = draft.entrypoint.contextPath === '/' ? '' : draft.entrypoint.contextPath.replace(/\/$/, '');
  const rel = String(body.path || '/');
  const path = `${cp}${rel.startsWith('/') ? rel : `/${rel}`}`;
  const headers = {};
  for (const [k, v] of Object.entries(body.headers || {})) if (!['host', 'cookie'].includes(k.toLowerCase())) headers[k] = String(v);
  headers.host = await resolveLocal(draft.entrypoint.domain);
  // the test key of the API, for whom it is offered: sent by the portal, never shown
  if (body.subscription_id === testers.TEST_KEY) {
    const [row] = await db`select testers from apis where id = ${entry.row.id}`;
    const key = await testers.testKeyFor(row, ctx);
    if (!key) throw ctx.user ? forbidden('this api offers you no test key') : unauthorized('please sign in');
    headers.authorization = 'Basic ' + Buffer.from(`${key.client_id}:${key.client_secret}`).toString('base64');
  } else if (body.subscription_id) {
    const sub = await mySub(ctx, body.subscription_id);
    if (sub.api_id !== entry.row.id) throw badRequest('this subscription is not to this api');
    const cred = (await subscriptions.credentialsOf(sub.id)).find((c) => c.status === 'active');
    if (!cred) throw badRequest('this subscription has no credentials to call with');
    headers.authorization = 'Basic ' + Buffer.from(`${cred.client_id}:${cred.client_secret}`).toString('base64');
  }
  const method = String(body.method || 'GET').toUpperCase();
  const gw = await gatewaySettings();
  const started = performance.now();
  // a stream that does not end — events consumed as they come —: read that long at most (max_ms)
  const listen = Math.min(Math.max(parseInt(body.max_ms, 10) || 0, 0), 30000);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), listen ? listen + 5000 : 30000);
  let res;
  try {
    res = await fetch(`${gw.url}${path}${body.query ? `?${String(body.query).replace(/^\?/, '')}` : ''}`, {
      method,
      headers,
      body: ['GET', 'HEAD'].includes(method) ? undefined : body.body || undefined,
      redirect: 'manual',
      signal: abort.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    throw badRequest(`gateway unreachable: ${e.message}`);
  }
  let buf;
  if (listen && res.body) {
    const chunks = [];
    let size = 0;
    const reader = res.body.getReader();
    const until = Date.now() + listen;
    try {
      while (Date.now() < until && size < 256 * 1024) {
        const next = await Promise.race([reader.read(), Bun.sleep(Math.max(until - Date.now(), 0)).then(() => null)]);
        if (!next || next.done) break;
        chunks.push(next.value);
        size += next.value.byteLength;
      }
    } catch {}
    abort.abort();
    const all = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      all.set(c, at);
      at += c.byteLength;
    }
    buf = all.buffer;
  } else buf = await res.arrayBuffer();
  clearTimeout(timer);
  const out = Object.fromEntries([...res.headers].filter(([k]) => !['set-cookie'].includes(k.toLowerCase())));
  return {
    status: res.status,
    durationMs: Math.round(performance.now() - started),
    headers: out,
    body: new TextDecoder().decode(buf.slice(0, 256 * 1024)),
    truncated: buf.byteLength > 256 * 1024,
    size: buf.byteLength,
  };
});

r.post('/subscriptions/:sub/close', async ({ ctx, params }) => forConsumer(await subscriptions.closeSubscription(ctx, await mySub(ctx, params.sub))));
// suspended by its consumer — a member of the team of its application —, its keys disabled; resumed by them,
// never what the team of the API or a missing payment suspended. A payment goes on meanwhile
r.post('/subscriptions/:sub/suspend', async ({ ctx, params }) => forConsumer(await subscriptions.suspendSubscription(ctx, await mySub(ctx, params.sub), { byConsumer: true })));
r.post('/subscriptions/:sub/resume', async ({ ctx, params }) => forConsumer(await subscriptions.resumeSubscription(ctx, await mySub(ctx, params.sub), { byConsumer: true })));
// the name its consumer gives a subscription — Production key, CI —; null for none
r.put('/subscriptions/:sub/name', async ({ ctx, params, body }) => forConsumer(await subscriptions.nameSubscription(ctx, await mySub(ctx, params.sub), body?.name ?? null)));

// what the consumer is billed for its usage: the calls reported to the payment provider
r.get('/subscriptions/:sub/usage', async ({ ctx, params, query }) => {
  const sub = await mySub(ctx, params.sub);
  // the consumer sees what is billed or will be: not the batches the provider refused, nor their errors
  const u = await usageOf(sub.id, { ...pageParams(query, { defaultLimit: 200 }), billedOnly: true });
  return { sent: u.sent, pending: u.pending, total: u.total, limit: u.limit, offset: u.offset, reports: u.reports.map(({ error, ...r }) => r) };
});

// from the consumer's side: ask to move to an equivalent plan, or answer a proposal
r.post('/subscriptions/:sub/transfer', async ({ ctx, params, body }) => {
  const sub = await mySub(ctx, params.sub);
  const entry = await findEntry(ctx, body.api_id || sub.api_id);
  return subscriptions.transferSubscription(ctx, sub, { plan_id: body.plan_id, api_id: entry.row.id }, { initiator: 'consumer' });
});
r.post('/subscriptions/:sub/transfer/consent', async ({ ctx, params, body }) =>
  subscriptions.answerTransfer(ctx, await mySub(ctx, params.sub), { accept: !!body.accept }, { side: 'consumer' })
);
// another term: at once, reviewed, or paid first — as the plan says; and dropped while it waits
r.post('/subscriptions/:sub/renew', async ({ ctx, params }) => subscriptions.requestRenewal(ctx, await mySub(ctx, params.sub)));
r.post('/subscriptions/:sub/renewal/drop', async ({ ctx, params }) => subscriptions.dropRenewal(ctx, await mySub(ctx, params.sub)));

// the open notifications of the consumer, searched (title, body) and paged on the server
r.get('/notifications', async ({ ctx, query }) => {
  // the outcome of a request to join is told to a person who is not a member
  requireSignedIn(ctx);
  // in the language of the reader: the one of the page, the last one they used, the default one of the portal
  const lang = query.get('lang') || ctx.user.lang || ctx.workspace.portal?.defaultLanguage || 'en';
  const page = await notifications.searchFor(ctx.user, ctx.workspace.id, 'portal', { ...pageParams(query, { defaultLimit: 50, max: 200 }), lang });
  return { unread: await notifications.unreadCount(ctx.user, ctx.workspace.id, 'portal'), ...page };
});
r.post('/notifications/read', async ({ ctx }) => {
  requireSignedIn(ctx);
  await notifications.markRead(ctx.user, ctx.workspace.id, 'portal');
  return { ok: true };
});

// a paid plan: the Checkout of Stripe, on the account of the workspace — the key is made once Stripe says it is paid
r.post('/subscriptions/:sub/checkout', async ({ ctx, params }) => billing.checkout(ctx, ctx.workspace, await mySub(ctx, params.sub)));
// the portal of Stripe: the invoices, the cards and the cancellation of the team's subscriptions
r.post('/subscriptions/:sub/billing', async ({ ctx, params }) => {
  const sub = await mySub(ctx, params.sub);
  return billing.manage(ctx, ctx.workspace, sub, { back: `${portalUrl(ctx.workspace.slug).replace(/\/$/, '')}/apps/${sub.application_id}` });
});

// a secret made anew: by whoever sees the secrets of its team — the new one is answered
r.post('/subscriptions/:sub/credentials/:cred/rotate', async ({ ctx, params }) => {
  const sub = await mySub(ctx, params.sub);
  await teams.requireSeeSecrets(ctx, await identity.findTeam(ctx.workspace.id, (await applications.getApplication(ctx.workspace.id, sub.application_id)).team_id));
  return subscriptions.rotateCredential(ctx, sub, params.cred);
});

// what the subscription spent of the AI budget of its plan, as the gateway counts it
r.get('/subscriptions/:sub/budget', async ({ ctx, params }) => {
  const sub = await mySub(ctx, params.sub);
  const { subscriptionBudget } = await import('../otoroshi/ai-budgets.js');
  return subscriptionBudget(sub, { forConsumer: true });
});

// live consumption as the gateway counts it, read-only and never on the request path
r.get('/subscriptions/:sub/quotas', async ({ ctx, params }) => {
  const sub = await mySub(ctx, params.sub);
  const creds = await subscriptions.credentialsOf(sub.id);
  const out = [];
  for (const c of creds.filter((c) => c.status === 'active')) {
    try {
      // the credential of the application is counted on the alias of this subscription
      const counted = await subscriptions.countedKeyOf(sub, c);
      if (!counted) continue;
      out.push({ client_id: c.client_id, quotas: await oto.apikeyQuotas(counted) });
    } catch (e) {
      out.push({ client_id: c.client_id, error: 'the gateway is unreachable' });
    }
  }
  return out;
});

// the client ids a subscription is called with: its active ones; a closed one, its last (ids are
// ordered by time)
function keysShown(summary = []) {
  const own = summary.filter((c) => c.kind !== 'alias');
  const active = own.filter((c) => c.status === 'active');
  return (active.length ? active : own.sort((x, y) => (x.id < y.id ? 1 : -1)).slice(0, 1)).map((c) => c.client_id);
}

// the keys of the consumer's own applications — a subscription each, its client ids, never a
// secret —: what its usage is filtered on
r.get('/subscriptions', async ({ ctx }) => {
  requireUser(ctx);
  const subs = await subscriptions.listSubscriptions(ctx.workspace.id, { userId: ctx.user.id });
  return subs.map((s) => ({
    id: s.id,
    status: s.status,
    application_id: s.application_id,
    application_name: s.application_name,
    api_id: s.api_id,
    api_name: s.api_name,
    ...(s.api_translations?.name ? { api_names: s.api_translations.name } : {}),
    api_version: s.api_version,
    plan_name: s.request?.plan_name || s.plan_id,
    shares_credential: !!s.shares_credential,
    client_ids: keysShown(s.credentials_summary),
  }));
});

// how far back the consumer sees its usage: a range that starts earlier starts at the history
async function sinceHistory(ctx, from) {
  if (!from) return from;
  const earliest = new Date(Date.now() - (await identity.usageHistoryDays(ctx.workspace)) * 86400e3);
  return new Date(from) < earliest ? earliest.toISOString() : from;
}

// one key of the consumer's own: the subscription it filters its usage on
async function mySubscriptionFilter(ctx, query) {
  const id = query.get('subscription');
  return id ? (await mySub(ctx, id)).id : null;
}

// the calls of the consumer's own applications: the request log of the portal, and its export
async function myCallFilter(ctx, query) {
  requireUser(ctx);
  const ids = await myApplicationIds(ctx);
  const app = query.get('application');
  if (app && !ids.includes(app)) throw forbidden();
  return {
    workspaceId: ctx.workspace.id,
    applicationIds: ids.length ? ids : ['__none__'],
    applicationId: app,
    subscriptionId: await mySubscriptionFilter(ctx, query),
    apiId: query.get('api'),
    planId: query.get('plan'),
    status: query.get('status'),
    method: query.get('method'),
    path: query.get('path'),
    from: await sinceHistory(ctx, query.get('from')),
    to: query.get('to'),
  };
}

r.get('/analytics/calls', async ({ ctx, query }) => {
  const filter = await myCallFilter(ctx, query);
  const { limit, offset, q } = pageParams(query, { defaultLimit: 50, max: 200 });
  return analytics.searchCalls(filter, { limit, offset, q });
});

r.get('/analytics/calls/export', async ({ ctx, query }) => {
  const filter = await myCallFilter(ctx, query);
  const out = await analytics.exportCalls(filter, { q: (query.get('q') || '').trim(), max: 10000 });
  await audit(ctx, { action: 'analytics.calls.export', workspaceId: ctx.workspace.id, entityKind: 'workspace', entityId: ctx.workspace.id, summary: `request log of the applications of ${ctx.user.email} exported: ${out.count} calls`, data: { filter: Object.fromEntries(query), count: out.count } });
  return new Response(out.csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="calls-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv"`,
      'cache-control': 'no-store',
    },
  });
});

r.get('/analytics', async ({ ctx, query }) => {
  requireUser(ctx);
  // a key of someone else is refused, whatever the consumer has
  const subscriptionId = await mySubscriptionFilter(ctx, query);
  const ids = await myApplicationIds(ctx);
  if (!ids.length) return analytics.overview({ workspaceId: ctx.workspace.id, applicationIds: ['__none__'] });
  const app = query.get('application');
  if (app && !ids.includes(app)) throw forbidden();
  return analytics.overview({
    workspaceId: ctx.workspace.id,
    applicationIds: ids,
    applicationId: app,
    subscriptionId,
    apiId: query.get('api'),
    planId: query.get('plan'),
    status: query.get('status'),
    from: await sinceHistory(ctx, query.get('from')),
    to: query.get('to'),
  });
});

// what the consumer's subscriptions did with an api of an extension: the tokens and the cost of an AI
// api, the tool calls of an MCP server, the events of an event broker proxy
r.get('/analytics/typed', async ({ ctx, query }) => {
  requireUser(ctx);
  const entry = await findEntry(ctx, query.get('api'));
  const type = normalizeDraft(entry.row.content.draft).type;
  const apps = await myApplicationIds(ctx);
  const mine = apps.length ? (await db`select id from subscriptions where workspace_id = ${ctx.workspace.id} and api_id = ${entry.row.id} and application_id = any(${`{${apps.join(',')}}`}::text[])`).map((r) => r.id) : [];
  const subscriptionId = await mySubscriptionFilter(ctx, query);
  const { typedUsage, withoutSpend } = await import('../domain/typed-analytics.js');
  const d = await typedUsage({ workspaceId: ctx.workspace.id, apiId: entry.row.id, type, subscriptionIds: subscriptionId ? [subscriptionId].filter((s) => mine.includes(s)) : mine.length ? mine : ['__none__'], from: await sinceHistory(ctx, query.get('from')), to: query.get('to'), forConsumer: true });
  // what the calls cost is the producer's purchase price: given to the consumers when the portal says so
  return ctx.workspace.portal?.aiSpend === true ? d : withoutSpend(d);
});

// ---------------------------------------------------------------- messages

// the conversations of the person with the workspace: an inbox, about an api or a subscription of theirs
r.get('/conversations', async ({ ctx, query }) => {
  requireUser(ctx);
  return messages.listForPerson(ctx.user, ctx.workspace.id, { ...pageParams(query, { defaultLimit: 25, max: 100 }), status: query.get('status') || null });
});

r.get('/conversations/unread', async ({ ctx }) => {
  requireUser(ctx);
  return { count: await messages.unreadForPerson(ctx.user, ctx.workspace.id) };
});

r.post('/conversations', async ({ ctx, body }) => {
  requireUser(ctx);
  const subject = body?.subject?.kind === 'api' ? { kind: 'api', id: (await findEntry(ctx, body.subject.id)).row.id } : body?.subject || null;
  return messages.openConversation(ctx, ctx.workspace.id, { title: body?.title, body: body?.body, subject });
});

const myConversation = async (ctx, id) => {
  requireUser(ctx);
  const conv = await messages.getConversation(ctx.workspace.id, id);
  if (conv.user_id !== ctx.user.id) throw notFound('conversation not found');
  return conv;
};

r.get('/conversations/:conversation', async ({ ctx, params }) => messages.thread(await myConversation(ctx, params.conversation), ctx.user));

r.post('/conversations/:conversation/messages', async ({ ctx, params, body }) => messages.addMessage(ctx, await myConversation(ctx, params.conversation), 'person', body?.body));

r.post('/conversations/:conversation/close', async ({ ctx, params }) => messages.setStatus(ctx, await myConversation(ctx, params.conversation), 'closed'));

export const portalRouter = r;

// ---------------------------------------------------------------- test proxy (Scalar's requests)
// Scalar sends its requests through `proxyUrl?scalar_url=<target>`. The proxy only talks to the hosts
// of the workspace's deployed apis and never forwards the portal cookies.
export async function testProxy(req, ctx) {
  const url = new URL(req.url);
  const target = url.searchParams.get('scalar_url');
  if (!target) return new Response('missing scalar_url', { status: 400 });
  let t;
  try {
    t = new URL(target);
  } catch (e) {
    return new Response('invalid target', { status: 400 });
  }
  const list = await catalogue(ctx);
  const hosts = new Map();
  for (const e of list) hosts.set(await resolveLocal(normalizeDraft(e.row.content.draft).entrypoint.domain), e);
  if (!hosts.has(t.hostname)) return new Response(`host ${t.hostname} is not an api of this portal`, { status: 403 });
  // `?with=test-key`: the test key of the API, for whom it is offered — sent by the portal, never shown
  let testKey = null;
  if (url.searchParams.get('with') === testers.TEST_KEY) {
    const [row] = await db`select testers from apis where id = ${hosts.get(t.hostname).row.id}`;
    testKey = await testers.testKeyFor(row || {}, ctx);
    if (!testKey) return new Response(JSON.stringify({ error: 'this api offers you no test key' }), { status: ctx.user ? 403 : 401, headers: { 'content-type': 'application/json' } });
  }
  const gw = await gatewaySettings();
  const headers = new Headers();
  for (const [k, v] of req.headers) {
    const lk = k.toLowerCase();
    if (['cookie', 'host', 'origin', 'referer', 'connection', 'content-length'].includes(lk) || lk.startsWith('sec-')) continue;
    headers.set(k, v);
  }
  headers.set('Host', t.host);
  if (testKey) {
    for (const k of ['authorization', 'otoroshi-client-id', 'otoroshi-client-secret']) headers.delete(k);
    headers.set('authorization', 'Basic ' + Buffer.from(`${testKey.client_id}:${testKey.client_secret}`).toString('base64'));
  }
  // the gateway is reached at its own address, with the api host header
  const upstream = `${gw.url}${t.pathname}${t.search}`;
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer();
  try {
    const res = await fetch(upstream, { method: req.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(30000) });
    const out = new Headers();
    for (const [k, v] of res.headers) {
      if (['set-cookie', 'content-encoding', 'transfer-encoding', 'connection'].includes(k.toLowerCase())) continue;
      out.set(k, v);
    }
    return new Response(await res.arrayBuffer(), { status: res.status, headers: out });
  } catch (e) {
    return new Response(JSON.stringify({ error: `gateway unreachable: ${e.message}` }), { status: 502, headers: { 'content-type': 'application/json' } });
  }
}
