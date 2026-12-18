#!/usr/bin/env bun
// Loads the demo data, idempotently (used by `mise run demo`):
//  - examples/petstore.yaml in the default workspace, published and deployed, its default flow
//    pinning a shared policy group
//  - a gitops workspace with a remote catalog serving examples/catalog/apis.yaml, synchronised
//  - the texts of the default portal, in English and French
//  - the Otoroshi data exporter that feeds the ingester
//  - routes another team wrote for the APIs only, adoptable in the default workspace (Otoroshi 18.3)
//  - scripts/demo-typed.js: an api of each type the extensions of the gateway serve, on what a platform
//    team made there
//  - a (fake) Stripe account linked to the default workspace, for its paid plans
//  - then scripts/demo-activity.js: the gateway caught up, an event-driven api, a dictionary, a shared
//    resource, the catalogue of the portal, and activity for every dashboard
//  - then scripts/demo-showcase.js: a workspace whose portal is designed (themed, and templates in draft)
//  - then scripts/demo-portals.js: the two portals of examples/portals, as far as a design goes
import { readFileSync } from 'node:fs';
import YAML from 'yaml';

const URL = (process.env.APIM_URL || 'http://localhost:9000').replace(/\/$/, '');
const TOKEN = process.env.APIM_TOKEN || 'apim-admin-token';
const CATALOG_URL = process.env.APIM_DEMO_CATALOG_URL || 'http://catalog.oto.tools/catalog/apis.yaml';

async function call(method, path, body) {
  const res = await fetch(`${URL}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data?.error || ''} ${data?.details?.errors?.map((e) => e.message).join(', ') || ''}`);
  return data;
}

// a shared policy group with two published versions; petstore pins the first one, so its flow
// shows that a newer version is available
const header = (value) => [{ plugin: 'cp:otoroshi.next.plugins.AdditionalHeadersOut', enabled: true, include: [], exclude: [], config: { headers: { 'X-Company-Policy': value } } }];
let group = (await call('GET', '/workspaces/default/policy-groups')).find((g) => g.name === 'Company security headers');
if (!group) {
  group = await call('POST', '/workspaces/default/policy-groups', { name: 'Company security headers', description: 'what every api sends back', plugins: header('v1') });
  await call('POST', `/workspaces/default/policy-groups/${group.id}/publish`, { comment: 'first version' });
  await call('PUT', `/workspaces/default/policy-groups/${group.id}`, { plugins: header('v2') });
  await call('POST', `/workspaces/default/policy-groups/${group.id}/publish`, { comment: 'policy v2' });
  console.log('default   policy group Company security headers: v1, v2 published');
}

const petstore = YAML.parseAllDocuments(readFileSync(new globalThis.URL('../examples/petstore.yaml', import.meta.url), 'utf8')).map((d) => d.toJSON());
for (const doc of petstore.filter((d) => d.kind === 'Api')) {
  doc.spec.draft.flows.find((f) => f.id === 'default_flow')?.plugins.push({ group: group.name, version: 1 });
}
const applied = await call('POST', '/workspaces/default/apply?publish=true&deploy=true&comment=demo', petstore);
applied.forEach((r) => console.log(`default   api ${r.api.slug} ${r.api.version}: ${r.action}${r.snapshot ? `, snapshot ${r.snapshot}` : ''}${r.deployment ? `, ${r.deployment}` : ''}`));

const workspaces = await call('GET', '/workspaces');
if (!workspaces.some((w) => w.slug === 'gitops')) {
  await call('POST', '/workspaces', { name: 'GitOps', slug: 'gitops' });
  console.log('gitops    workspace created');
}
const catalogs = await call('GET', '/workspaces/gitops/catalogs');
const catalog =
  catalogs.find((c) => c.url === CATALOG_URL) ||
  (await call('POST', '/workspaces/gitops/catalogs', { name: 'platform catalog', kind: 'http', url: CATALOG_URL, mode: 'deploy', interval_seconds: 60 }));
const sync = await call('POST', `/workspaces/gitops/catalogs/${catalog.id}/sync`, {});
if (!sync.ok) console.log(`gitops    catalog sync: ${sync.error || 'see items'}`);
sync.items.forEach((i) => console.log(`gitops    api ${i.slug} ${i.version}: ${i.action}${i.snapshot ? `, snapshot ${i.snapshot}` : ''}${i.deployment ? `, ${i.deployment}` : ''}${i.error ? ` (${i.error})` : ''}`));

// the default portal speaks the two languages of the portal; a text already written is kept
const texts = {
  title: { en: 'Default developer portal', fr: 'Portail développeur Default' },
  tagline: { en: 'Discover, subscribe to and test our APIs.', fr: 'Découvrez nos API, abonnez-vous et testez-les.' },
  homeMarkdown: {
    en: '## Welcome\n\nThe APIs of this workspace, documented and ready to be tested. Create an application, subscribe to a plan, and follow your consumption from your applications.',
    fr: '## Bienvenue\n\nLes API de cet espace, documentées et prêtes à être testées. Créez une application, abonnez-vous à un plan, et suivez votre consommation depuis vos applications.',
  },
};
const portal = (await call('GET', '/workspaces/default')).portal || {};
const localized = (v) => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([, t]) => t));
const merged = Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, { ...v, ...localized(portal[k]) }]));
if (JSON.stringify(merged) !== JSON.stringify(Object.fromEntries(Object.keys(texts).map((k) => [k, portal[k]])))) {
  await call('PUT', '/workspaces/default', { portal: { ...portal, ...merged } });
  console.log('default   portal texts in en and fr');
}

const exporter = await call('POST', '/gateway/exporter', {});
console.log(`gateway   data exporter -> ${exporter.url}`);

// the paid plans of the default workspace are sold through a Stripe account — the fake Stripe of the
// development stack, linked the way an administrator links a real one
const payments = await call('GET', '/workspaces/default/payments');
if (payments.available && !payments.account) {
  const { url } = await call('POST', '/workspaces/default/payments/connect');
  const authorize = await fetch(url, { redirect: 'manual' });
  await fetch(authorize.headers.get('location'), { redirect: 'manual' });
  console.log(`default   payments through a ${payments.provider} Stripe account`);
}

// an entity of the gateway that is not the product's — an auth module an operator made, the company's
// directory — made usable by the default workspace: its flows reference it from the forms of their
// plugins (Workspace settings › Gateway entities). Made on the Otoroshi of the development stack, with
// its admin key
const OTOROSHI = (process.env.OTOROSHI_DEMO_URL || 'http://localhost:8080').replace(/\/$/, '');
const otoroshi = async (method, path, body) => {
  const res = await fetch(`${OTOROSHI}${path}`, {
    method,
    headers: { host: 'otoroshi-api.oto.tools', authorization: `Basic ${btoa('apim-admin-client:apim-admin-secret')}`, 'content-type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return res.ok ? res.json().catch(() => null) : null;
};
const DIRECTORY = 'demo_corporate_directory';
const AUTH_MODULES = '/apis/security.otoroshi.io/v1/auth-modules';
if (!(await otoroshi('GET', `${AUTH_MODULES}/${DIRECTORY}`))) {
  const template = await otoroshi('GET', `${AUTH_MODULES}/_template?type=basic`);
  if (template) {
    await otoroshi('POST', AUTH_MODULES, {
      ...template,
      id: DIRECTORY,
      name: 'Corporate directory',
      desc: 'the accounts of the company — an operator made it, the product references it',
      users: [],
    });
    console.log('gateway   auth module Corporate directory');
  }
}
const entities = await call('GET', '/workspaces/default/gateway-entities');
if (entities.gateway && !entities.usable.some((u) => u.id === DIRECTORY)) {
  const items = entities.usable.filter((u) => u.scope === 'workspace').map((u) => ({ type: u.type, id: u.id }));
  await call('PUT', '/workspaces/default/gateway-entities', { items: [...items, { type: 'security.otoroshi.io/auth-modules', id: DIRECTORY }] }).catch((e) => console.warn(`default   gateway entities: ${e.message}`));
  console.log('default   the auth module Corporate directory usable in its flows');
}
// routes another team wrote for the APIs only, on Otoroshi 18.3 or later: not served on their own, an
// API of the default workspace may adopt them (Design › Adopted routes)
const infos = await otoroshi('GET', '/api/infos');
const sem = infos?.otoroshi_version_sem || {};
if (entities.gateway && (sem.major > 18 || (sem.major === 18 && sem.minor >= 3))) {
  const ROUTES = '/apis/proxy.otoroshi.io/v1/routes';
  const team = [
    { id: 'demo_team_users', name: 'Users directory', description: 'the users of the platform, written by its team for the APIs only', path: '/users' },
    { id: 'demo_team_groups', name: 'Groups directory', description: 'the groups of the platform, written by its team for the APIs only', path: '/groups' },
  ];
  for (const r of team) {
    if (await otoroshi('GET', `${ROUTES}/${r.id}`)) continue;
    await otoroshi('POST', ROUTES, {
      id: r.id,
      name: r.name,
      description: r.description,
      tags: ['platform-team'],
      metadata: {},
      enabled: true,
      api_only: true,
      _loc: { tenant: 'default', teams: ['default'] },
      frontend: { domains: [`directory.oto.tools${r.path}`], strip_path: false, exact: false, headers: {}, query: {}, cookies: {}, methods: [] },
      backend: { targets: [{ id: 'echo', hostname: 'echo', port: 8080, tls: false, weight: 1 }], root: '/', rewrite: false, load_balancing: { type: 'RoundRobin' } },
      plugins: [{ plugin: 'cp:otoroshi.next.plugins.OverrideHost', enabled: true, include: [], exclude: [], config: {} }],
    });
    console.log(`gateway   route ${r.name}, for the APIs only`);
  }
  const now = await call('GET', '/workspaces/default/gateway-entities');
  const missing = team.filter((r) => !now.usable.some((u) => u.id === r.id));
  if (missing.length) {
    const items = now.usable.filter((u) => u.scope === 'workspace').map((u) => ({ type: u.type, id: u.id }));
    await call('PUT', '/workspaces/default/gateway-entities', { items: [...items, ...missing.map((r) => ({ type: 'proxy.otoroshi.io/routes', id: r.id }))] }).catch((e) => console.warn(`default   gateway entities: ${e.message}`));
    console.log('default   the routes of the platform team adoptable by its APIs');
  }
}
// and an entity the workspace owns, without going to the gateway: a shared entity, written there when
// published
if (entities.gateway && !(await call('GET', '/workspaces/default/shared-resources')).some((r) => r.name === 'Partner accounts')) {
  try {
    const template = await call('GET', `/workspaces/default/shared-resources/template?type=${encodeURIComponent('security.otoroshi.io/auth-modules')}`);
    const r = await call('POST', '/workspaces/default/shared-resources', {
      name: 'Partner accounts',
      description: 'the accounts of the partners, kept by the platform team',
      kind: 'gateway-entity',
      type: 'security.otoroshi.io/auth-modules',
      content: { ...template, type: 'basic', name: 'Partner accounts', desc: 'the accounts of the partners', users: [] },
    });
    await call('POST', `/workspaces/default/shared-resources/${r.id}/publish`, { comment: 'the partners of the launch' });
    console.log('default   the shared entity Partner accounts, an auth module written to the gateway');
  } catch (e) {
    console.warn(`default   shared entity: ${e.message}`);
  }
}

// metadata given by hand on the keys of the subscriptions to the Books API: the tenant of each consumer in
// the backend, outside the fields of the workspace
try {
  const books = (await call('GET', '/workspaces/default/apis')).find?.((a) => a.slug === 'books' || a.name === 'Books');
  const subs = books ? (await call('GET', `/workspaces/default/subscriptions?api=${books.id}`)) || [] : [];
  for (const sub of subs.filter((x) => x.status === 'active' && !Object.keys(x.own_metadata || {}).length)) {
    const tenant = String(sub.application_name || sub.application_id).toLowerCase().replace(/[^a-z0-9]+/g, '-');
    await call('PUT', `/workspaces/default/subscriptions/${sub.id}/own-metadata`, { tenant, region: 'eu-west' });
    console.log(`default   Books: ${sub.application_name} carries tenant=${tenant} on its keys`);
  }
} catch (e) {
  console.warn(`default   metadata of its own: ${e.message}`);
}

// the apis of the extensions of the gateway: an AI inference proxy, an MCP server, an event broker proxy
await import('./demo-typed.js');

// what the screens show beyond the apis: an event-driven api, a dictionary, a shared resource, the
// catalogue of the portal, and activity for every dashboard
await import('./demo-activity.js');

// a workspace whose portal is designed: themed and published, its next design written as templates
await import('./demo-showcase.js');

// the two portals of the examples: Bramble & Bay (themed), Kosmora (templates, with a script)
const { PORTALS, loadPortal } = await import('./demo-portals.js');
for (const p of PORTALS) await loadPortal(p);

