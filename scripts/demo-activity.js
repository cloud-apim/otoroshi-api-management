// The demo, second half: what the screens have to show beyond the apis themselves, idempotently.
//  - the gateway caught up: a gateway that lost its state (a reset, another one) misses what was
//    deployed, so what the drift detection finds missing is deployed again (the snapshot that ran)
//    and provisioned again
//  - an event-driven api with its AsyncAPI specification, a dictionary, a shared authorization server
//  - the catalogue of the portal: categories, a featured api, a review
//  - activity for every dashboard: calls through the gateway now (statuses mixed), and fourteen days
//    of calls and of security events fed to the ingester once, as the data exporter would have
const URL = (process.env.APIM_URL || 'http://localhost:9000').replace(/\/$/, '');
const TOKEN = process.env.APIM_TOKEN || 'apim-admin-token';
const INGEST = process.env.APIM_INGEST_TOKEN || 'ingest-secret';
const GATEWAY = (process.env.APIM_DEMO_GATEWAY || 'http://localhost:8080').replace(/\/$/, '');
const CONSUMER = { email: process.env.APIM_PORTAL_EMAIL || 'carol@shop.test', password: process.env.APIM_PORTAL_PASSWORD || 'carol-password' };
const IDP = 'http://oidc.oto.tools:8090/default';
const DAY = 86400e3;

async function call(method, path, body) {
  const res = await fetch(`${URL}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data?.error || ''}`);
  return data;
}
const W = '/workspaces/default';
// a pseudo-random sequence, the same at each run: the history looks the same every time
let seed = 42;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = (list) => list[Math.floor(rnd() * list.length)];

// ---------------------------------------------------------------- the gateway caught up
// what the gateway lost, as the drift detection sees it: an api deployed again on the snapshot that
// ran, then the keys of its subscriptions
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// the workspaces of the demo (the showcase made after this script, on a first run: nothing to catch up)
for (const ws of ['default', 'gitops', 'showcase']) {
  const found = await call('POST', `/workspaces/${ws}/drift`).catch(() => null);
  if (!found?.missing) continue;
  const reports = await call('GET', `/workspaces/${ws}/drift`);
  const missing = (kind) => reports.filter((r) => r.entity_kind === kind && r.status === 'missing').map((r) => r.entity_id);
  for (const id of missing('api')) {
    const a = await call('GET', `/workspaces/${ws}/apis/${id}`);
    const running = a.deployment?.current?.snapshot_number;
    if (!running) continue;
    await call('POST', `/workspaces/${ws}/apis/${id}/deploy`, { snapshot: running }).catch((e) => console.log(`${ws.padEnd(9)} api ${a.slug}: ${e.message}`));
    console.log(`${ws.padEnd(9)} api ${a.slug} ${a.version}: snapshot #${running} deployed again, the gateway had lost it`);
  }
  if (missing('api').length) await sleep(3000);
  for (const id of missing('subscription')) await call('POST', `/workspaces/${ws}/subscriptions/${id}/resync`).catch(() => null);
  if (missing('subscription').length) console.log(`${ws.padEnd(9)} ${missing('subscription').length} keys provisioned again on the gateway`);
}

// ---------------------------------------------------------------- an event-driven api
const ASYNCAPI = `asyncapi: 3.0.0
info:
  title: Orders events
  version: 1.0.0
  description: |
    The events of the order lifecycle. **Subscribe** to the orders the shop takes, **send** the returns.
servers:
  kafka:
    host: kafka.internal:9092
    protocol: kafka
channels:
  orders:
    address: orders.created
    description: One event per order, once it is paid.
    messages:
      created:
        $ref: '#/components/messages/OrderCreated'
  returns:
    address: returns.requested
    messages:
      requested:
        $ref: '#/components/messages/ReturnRequested'
operations:
  publishOrders:
    action: send
    channel:
      $ref: '#/channels/orders'
    summary: The api publishes the orders it took.
  takeReturns:
    action: receive
    channel:
      $ref: '#/channels/returns'
    summary: A consumer asks for the return of an order.
components:
  messages:
    OrderCreated:
      name: OrderCreated
      title: An order was created
      contentType: application/json
      payload:
        $ref: '#/components/schemas/Order'
      examples:
        - payload: { id: ord_42, total: 49.9, currency: EUR }
    ReturnRequested:
      name: ReturnRequested
      title: A return is requested
      contentType: application/json
      payload:
        type: object
        properties:
          order: { type: string }
          reason: { type: string }
  schemas:
    Order:
      type: object
      properties:
        id: { type: string }
        total: { type: number }
        currency: { type: string }
`;
let orders = (await call('GET', `${W}/apis`)).find((a) => a.slug === 'orders-events');
if (!orders) {
  const team = (await call('GET', `${W}/teams`)).find((t) => !t.personal);
  const created = await call('POST', `${W}/apis`, {
    name: 'Orders events',
    version: '1.0.0',
    description: 'The events of the order lifecycle, through the gateway',
    team_id: team?.id,
    domain: 'orders-events.oto.tools',
    contextPath: '/',
  });
  const draft = created.draft;
  draft.plans = [{ ...draft.plans[0], name: 'Events', status: 'published', validation: 'auto', auth: { kind: 'apikey' } }];
  draft.asyncapi = { format: 'yaml', content: ASYNCAPI };
  await call('PUT', `${W}/apis/${created.id}/draft`, { draft });
  await call('POST', `${W}/apis/${created.id}/publish`, { comment: 'its events', deploy: true });
  orders = created;
  console.log('default   api orders-events 1.0.0: created with its AsyncAPI specification, deployed');
}

// ---------------------------------------------------------------- a dictionary, a shared resource
if (!(await call('GET', `${W}/dictionaries`)).some((d) => d.name === 'regions')) {
  await call('POST', `${W}/dictionaries`, {
    name: 'regions',
    description: 'the backend of each region, and its limits',
    entries: { eu: 'https://eu.backend.internal', us: 'https://us.backend.internal', limits: { eu: 1000, us: 500 } },
  });
  console.log('default   dictionary regions: projected into the global env of the gateway');
}
let idp = (await call('GET', `${W}/shared-resources`)).find((r) => r.name === 'Demo identity provider');
if (!idp) {
  idp = await call('POST', `${W}/shared-resources`, {
    name: 'Demo identity provider',
    description: 'the identity provider of the development stack',
    kind: 'authorization-server',
    content: { issuer: IDP, jwksUrl: `${IDP}/jwks`, discoveryUrl: `${IDP}/.well-known/openid-configuration`, userInfoUrl: `${IDP}/userinfo`, scope: 'openid' },
  });
  await call('POST', `${W}/shared-resources/${idp.id}/publish`, { comment: 'the development identity provider' });
  console.log('default   shared resource Demo identity provider: v1 published');
}
// an api whose partners sign in with it pins v1; a v2 asks for the profile too: the api is behind
const ordersApi = await call('GET', `${W}/apis/orders-events`);
if (!ordersApi.draft.plans.some((p) => p.auth?.config?.sharedResource)) {
  const draft = ordersApi.draft;
  draft.plans.push({
    id: 'plan_orders_partners',
    name: 'Partners (SSO)',
    description: 'The partners sign in with the identity provider of the company.',
    status: 'published',
    validation: 'manual',
    auth: { kind: 'oauth2-remote', config: { clientIdPath: 'sub', audiences: ['orders-events'], sharedResource: { id: idp.id, version: 1 } } },
  });
  await call('PUT', `${W}/apis/${ordersApi.id}/draft`, { draft });
  await call('POST', `${W}/apis/${ordersApi.id}/publish`, { comment: 'the partners sign in with the identity provider', deploy: true });
  console.log('default   api orders-events: a Partners (SSO) plan pinning Demo identity provider v1');
}
if ((await call('GET', `${W}/shared-resources/${idp.id}`)).versions.length < 2) {
  const { draft } = await call('GET', `${W}/shared-resources/${idp.id}`);
  await call('PUT', `${W}/shared-resources/${idp.id}`, { content: { ...draft, scope: 'openid profile' } });
  await call('POST', `${W}/shared-resources/${idp.id}/publish`, { comment: 'the profile scope too' });
  console.log('default   shared resource Demo identity provider: v2 published, orders-events behind');
}

// ---------------------------------------------------------------- the catalogue of the portal
const ws = await call('GET', W);
if (!(ws.portal?.categories || []).length) {
  await call('PUT', W, {
    portal: {
      categories: [
        { slug: 'retail', name: { en: 'Retail', fr: 'Commerce' } },
        { slug: 'events', name: { en: 'Events', fr: 'Événements' } },
      ],
    },
  });
  const apis = await call('GET', `${W}/apis`);
  const place = async (slug, body) => {
    const a = apis.find((x) => x.slug === slug);
    if (a) await call('PUT', `${W}/apis/${a.id}/placement`, body);
  };
  await place('books', { categories: ['retail'], featured: true });
  await place('petstore', { categories: ['retail'] });
  await place('orders-events', { categories: ['events'] });
  console.log('default   portal categories: Retail (books featured, petstore), Events (orders-events)');
}
// a review of a consumer who subscribed
const login = await fetch(`${URL}/default/front/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(CONSUMER) });
const cookie = login.headers.get('set-cookie')?.split(';')[0];
if (login.ok && cookie) {
  const reviews = await (await fetch(`${URL}/default/front/api/apis/books/reviews`, { headers: { cookie } })).json().catch(() => null);
  if (reviews?.can_review && !reviews.reviews.some((r) => r.mine)) {
    await fetch(`${URL}/default/front/api/apis/books/reviews/mine`, {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ rating: 4, comment: 'Clear documentation, quick to start with. The search could take more filters.' }),
    });
    console.log('default   a review of books by its consumer');
  }
}
// a team of the portal that shares applications: Carol owns it, Dan joined it from his invitation, an
// address without an account is invited; its secrets are seen by its owners only — once
if (login.ok && cookie) {
  const portal = async (method, path, body, as = cookie) => {
    const res = await fetch(`${URL}/default/front/api${path}`, { method, headers: { cookie: as, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return res.json().catch(() => null);
  };
  const teams = await portal('GET', '/teams');
  if (Array.isArray(teams) && !teams.some((t) => t.name === 'Shop developers')) {
    const DAN = { email: 'dan@shop.test', password: 'dan-password', name: 'Dan' };
    await call('POST', `${W}/members`, { ...DAN, role: 'consumer' }).catch(() => null);
    const team = await portal('POST', '/teams', { name: 'Shop developers' });
    await portal('POST', `/teams/${team.id}/invitations`, { email: DAN.email });
    const dan = (await fetch(`${URL}/default/front/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(DAN) })).headers.get('set-cookie')?.split(';')[0];
    const [invitation] = (dan && (await portal('GET', '/teams/invitations', null, dan))) || [];
    if (invitation) await portal('POST', `/teams/invitations/${invitation.id}/accept`, null, dan);
    await portal('POST', `/teams/${team.id}/invitations`, { email: 'erin@shop.test' });
    await portal('PUT', `/teams/${team.id}`, { secrets: 'owners' });
    await portal('POST', '/applications', { name: 'Shop back office', team_id: team.id });
    console.log('default   a team of the portal: Carol, Dan who joined from his invitation, an address invited; its secrets seen by its owners');
  }
}
// the test key of Books: the key of an application of its team on its plan Free — its own quota —, sent by the
// testers of the portal for whoever tries Books without a subscription, visitors without an account too
const books = await call('GET', `${W}/apis/books`).catch(() => null);
if (books && !(await call('GET', `${W}/apis/${books.id}/testers`)).test_key) {
  const free = books.draft.plans.find((p) => p.name === 'Free');
  const apps = await call('GET', `${W}/applications`);
  const app = (Array.isArray(apps) ? apps : apps.items || []).find((a) => a.name === 'Books test key') || (await call('POST', `${W}/applications`, { name: 'Books test key', team_id: books.team_id, description: 'the test key of Books, for the testers of the portal' }));
  const subs = await call('GET', `${W}/subscriptions?application=${app.id}&status=active`);
  const sub = (Array.isArray(subs) ? subs : subs.items || [])[0] || (await call('POST', `${W}/subscriptions`, { api_id: books.id, plan_id: free.id, application_id: app.id, grant: { skip_validation: true, payment: 'offered', note: 'the test key of the portal' }, metadata: { siret: '00000000000000' } }));
  const cred = (await call('GET', `${W}/subscriptions/${sub.id}`)).credentials.find((c) => c.status === 'active');
  if (cred) {
    await call('PUT', `${W}/apis/${books.id}/testers`, { test_key: { client_id: cred.client_id, client_secret: cred.client_secret, audience: 'everyone' } });
    console.log('default   Books: a test key for its testers, on its plan Free');
  }
}
// the notifications of the default workspace by email too — in the development stack, written to the
// log of the product (APIM_EMAIL_TRANSPORT=log)
const mail = await call('GET', `${W}/email`).catch(() => null);
if (mail && !mail.portal.enabled && !mail.console.enabled) {
  await call('PUT', `${W}/email`, { portal: { enabled: true, kinds: { 'subscription.ending': false } }, console: { enabled: true } });
  console.log('default   its notifications by email too');
}
// a webhook of the default workspace: its subscriptions and its announcements, posted to the echo
// backend of the development stack, which answers 200
const hooks = await call('GET', `${W}/webhooks`).catch(() => null);
if (Array.isArray(hooks) && !hooks.some((h) => h.name === 'Echo')) {
  await call('POST', `${W}/webhooks`, { name: 'Echo', url: 'http://echo:8080/webhooks', types: ['subscription.*', 'api.announcement.publish'] });
  console.log('default   a webhook, its subscriptions and announcements posted to the echo backend');
}
// a conversation of its consumer about books, answered by the workspace: once
if (login.ok && cookie) {
  const mine = await (await fetch(`${URL}/default/front/api/conversations`, { headers: { cookie } })).json().catch(() => null);
  if (mine && !mine.total) {
    const res = await fetch(`${URL}/default/front/api/conversations`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'A filter by year of publication?', subject: { kind: 'api', id: 'books' }, body: 'The search by author is coming, thanks! Could \`/books\` also filter by **year of publication**? We list the new books of a year.' }),
    });
    const conv = await res.json().catch(() => null);
    if (conv?.id) {
      await call('POST', `${W}/conversations/${conv.id}/messages`, { body: 'Not yet: it is on our list for the summer. Meanwhile, \`?sort=published\` gives the most recent first.' });
      console.log('default   a conversation of its consumer about books, answered');
    }
  }
}
// an announcement of books, its subscribers told: once
const announced = await call('GET', `${W}/apis/books/announcements`).catch(() => []);
if (Array.isArray(announced) && !announced.length) {
  await call('POST', `${W}/apis/books/announcements`, {
    title: 'Search by author, from June',
    body: 'The `/books` resource takes an `author` parameter from **June 2**: no change for the calls that do not use it.\n\n```http\nGET /v1/books?author=Ursula%20K.%20Le%20Guin\n```\n\nThe search by title keeps its parameter, `title`; both combine. The plans and their quotas stay the same.\n\nA question: the support of the portal answers it.',
  });
  console.log('default   an announcement of books, its subscribers told');
}

// ---------------------------------------------------------------- activity
// the apis whose subscriptions call: their base url, their paths, the keys of their consumers
const apis = await call('GET', `${W}/apis`);
const callers = [];
const typedCallers = [];
for (const s of (await call('GET', `${W}/subscriptions`)).filter((x) => x.status === 'active' && x.auth_kind === 'apikey')) {
  const a = await call('GET', `${W}/apis/${s.api_id}`);
  const detail = await call('GET', `${W}/subscriptions/${s.id}`);
  // the key in use: a rotation leaves the revoked ones in the list
  const key = detail.credentials?.find((c) => c.status === 'active');
  if (!key) continue;
  const base = new globalThis.URL(a.base_url);
  // an API of an extension is called as its clients call it: below
  if (a.draft.type && a.draft.type !== 'http') {
    typedCallers.push({ sub: s, api: a, key, base, type: a.draft.type });
    continue;
  }
  const paths = a.draft.resources.filter((r) => r.enabled !== false).map((r) => r.path.replace(/\{[^}]+\}/g, '42'));
  callers.push({ sub: s, api: a, key, base, paths: paths.length ? paths : ['/'] });
}

// calls through the gateway now, the status asked of the echo backend: the statuses of a healthy api,
// mostly answered, a few not found or refused, rarely failing. The consumers take turns, a few calls a
// second each, under the rate limit of their plan
const STATUSES = [...Array(84).fill(200), 201, 201, 204, 204, 304, 304, 400, 404, 404, 404, 401, 429, 429, 500, 503, 502];
let live = 0;
// a caller without a key, once per api: refused by the gateway
for (const base of new Set(callers.map((c) => c.base.href)))
  await fetch(`${GATEWAY}${new globalThis.URL(base).pathname}`, { headers: { Host: new globalThis.URL(base).hostname } }).catch(() => null);
for (let i = 0; i < 12; i++) {
  for (const c of callers) {
    const status = pick(STATUSES);
    const path = `${c.base.pathname.replace(/\/$/, '')}${pick(c.paths)}`.replace(/\/+/g, '/');
    await fetch(`${GATEWAY}${path}?page=${1 + (i % 4)}`, {
      headers: {
        Host: c.base.hostname,
        'Otoroshi-Client-Id': c.key.client_id,
        'Otoroshi-Client-Secret': c.key.client_secret,
        'User-Agent': 'demo-client/1.0',
        ...(status !== 200 ? { 'x-set-response-status-code': String(status) } : {}),
      },
    }).catch(() => null);
    live++;
  }
  await sleep(400);
}
console.log(`default   ${live} calls through the gateway, exported to the ingester`);

async function ingest(events) {
  for (let i = 0; i < events.length; i += 500) {
    const res = await fetch(`${URL}/ingest`, {
      method: 'POST',
      headers: { authorization: `Bearer ${INGEST}` },
      body: events
        .slice(i, i + 500)
        .map((e) => JSON.stringify(e))
        .join('\n'),
    });
    if (!res.ok) throw new Error(`ingest: ${res.status}`);
  }
}

// fourteen days of history, fed once: the calls of each consumer, by day and by hour, with the
// rhythm of a working week, up to an hour ago
const past = await call('GET', `${W}/analytics?from=${new Date(Date.now() - 14 * DAY).toISOString()}&to=${new Date(Date.now() - DAY).toISOString()}`);
if (past.totals.calls < 1000 && callers.length) {
  const events = [];
  const now = Date.now();
  let n = 0;
  for (let d = 14; d >= 0; d--) {
    const day = new Date(now - d * DAY);
    const weekend = [0, 6].includes(day.getUTCDay());
    for (const c of callers) {
      const volume = Math.round((weekend ? 30 : 110) * (0.6 + rnd()) * (c.api.slug === 'books' ? 1.6 : 1));
      for (let i = 0; i < volume; i++) {
        const hour = Math.min(23, Math.max(0, Math.round(8 + rnd() * 10 + (rnd() - 0.5) * 6)));
        const at = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, Math.floor(rnd() * 60), Math.floor(rnd() * 60));
        if (at > now - 3600e3) continue;
        const status = pick(STATUSES);
        // a few tens of milliseconds, a long tail, a failure slower
        const backend = status >= 500 ? Math.round(300 + rnd() * 900) : Math.round(12 + rnd() * 40 + (rnd() < 0.08 ? rnd() * 400 : 0));
        const path = `${c.base.pathname.replace(/\/$/, '')}${pick(c.paths)}`.replace(/\/+/g, '/');
        events.push({
          '@type': 'GatewayEvent',
          '@id': `demo-${c.sub.id}-${d}-${i}`,
          '@timestamp': at,
          reqId: `demo-${c.sub.id.slice(-8)}-${d}-${i}`,
          url: `http://${c.base.host}${path}?page=${1 + (i % 4)}`,
          method: pick(['GET', 'GET', 'GET', 'GET', 'POST', 'PUT']),
          from: `203.0.113.${1 + Math.floor(rnd() * 200)}`,
          status,
          duration: backend + 2,
          overhead: 1 + Math.round(rnd() * 3),
          backendDuration: backend,
          data: { dataIn: Math.round(rnd() * 400), dataOut: Math.round(200 + rnd() * 4000) },
          headers: [{ key: 'User-Agent', value: pick(['demo-client/1.0', 'curl/8.9', 'Mozilla/5.0']) }],
          identity: {
            identityType: 'APIKEY',
            identity: c.key.client_id,
            label: c.sub.application_name,
            metadata: {},
            apiRef: { api: c.api.id, plan: c.sub.plan_id, sub: c.sub.id },
          },
          route: { id: `demo_route_${c.api.id}`, name: c.api.name, metadata: { 'Otoroshi-Api-Ref': c.api.id } },
          err: false,
        });
        n++;
      }
    }
  }
  // the security events of the Threat Protection Suite on the most called api, a few a day
  const target = callers.find((c) => c.api.slug === 'books') || callers[0];
  const kinds = [
    ['waf', 'deny', 'blocked', 'SQL injection in the query string'],
    ['waf', 'log', 'observed', 'rules matched without blocking'],
    ['bots', 'log', 'observed', 'an automated client'],
    ['reputation', 'deny', 'blocked', 'an address on a threat feed'],
    ['threat', 'deny', 'blocked', 'score 95 reached tier 90 (deny)'],
  ];
  const security = [];
  for (let d = 14; d >= 1; d--)
    for (let i = 0; i < 3 + Math.floor(rnd() * 6); i++) {
      const [category, action, outcome, message] = pick(kinds);
      const c = pick(callers.filter((x) => x.api.id === target.api.id));
      security.push({
        '@type': 'CloudApimSecurityEvent',
        '@id': `demo-sec-${d}-${i}`,
        '@timestamp': now - d * DAY + Math.floor(rnd() * DAY),
        event: { kind: 'alert', module: 'cloud-apim.security-suite', dataset: `cloud-apim.${category}`, category, action, outcome, severity: action === 'deny' ? 7 : 3 },
        source: { ip: `198.51.100.${1 + Math.floor(rnd() * 200)}`, apikey: rnd() < 0.7 ? c.key.client_id : null, user: null },
        threat: { score: action === 'deny' ? 90 + Math.floor(rnd() * 10) : 45, tags: [`${category}:${action}`], signals: [] },
        otoroshi: { route_id: `demo_route_${c.api.id}`, route_name: c.api.name, node: 'demo', tenant: 'default', teams: ['default'], api_id: c.api.id, groups: [] },
        incident: { id: `demo-incident-${d}`, count: 1 },
        message,
      });
    }
  await ingest(events);
  await ingest(security);
  console.log(`default   ${n} calls and ${security.length} security events of the last fourteen days, fed to the ingester`);
}

// ---------------------------------------------------------------- the APIs of the extensions
// what the consumers of the AI, MCP and event broker APIs (scripts/demo-typed.js) do with them, as their
// clients do: completions, tool calls, events published and consumed — through the gateway now, and
// fourteen days fed once to the ingester as the data exporter would have: the calls, the audits of the
// LLM extension (the tokens, the cost and the footprint of a completion, as it reports them for the model
// the demo provider stands for, gpt-4o-mini) and the traffic reports of the Event Brokers extension
const QUESTIONS = ['What can you do for my shop?', 'Summarize the orders of the week in three lines.', 'Write a friendly answer to a late delivery complaint.'];
const channelOf = (c) => c.api.draft.backends?.[0]?.events?.channels?.[0]?.name || 'orders';
const prefix = (c) => c.base.pathname.replace(/\/$/, '');
let tried = 0;
for (const c of typedCallers) {
  const headers = { Host: c.base.hostname, 'Otoroshi-Client-Id': c.key.client_id, 'Otoroshi-Client-Secret': c.key.client_secret, 'content-type': 'application/json', 'User-Agent': 'demo-client/1.0' };
  const post = (path, body, extra = {}) => fetch(`${GATEWAY}${prefix(c)}${path}`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) }).then((r) => r.text()).catch(() => null);
  if (c.type === 'ai') for (const q of QUESTIONS) await post('/chat/completions', { messages: [{ role: 'user', content: q }] });
  if (c.type === 'mcp') {
    const mcp = { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' };
    await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, mcp);
    for (const [i, city] of ['Lyon', 'Nantes'].entries()) await post('/mcp', { jsonrpc: '2.0', id: 2 + i, method: 'tools/call', params: { name: 'forecast', arguments: { city } } }, mcp);
  }
  if (c.type === 'events') await post(`/channels/${channelOf(c)}/events`, [1, 2, 3].map((n) => ({ order: n, status: 'paid' })));
  tried++;
}
if (typedCallers.length) console.log(`default   ${tried} consumers of the APIs of the extensions called them through the gateway`);

const typedPast = async (c) => {
  const t = await call('GET', `${W}/analytics/typed?api=${c.api.id}&from=${new Date(Date.now() - 14 * DAY).toISOString()}&to=${new Date(Date.now() - DAY).toISOString()}`).catch(() => null);
  return t?.totals ? (t.totals.calls ?? t.totals.tool_calls ?? t.totals.published ?? 0) : 0;
};
// whether the last day already says what the figures of a type are kept by now: what an AI call called, the
// client of an MCP call, the topic of an event
const typedToday = async (c) => {
  const t = await call('GET', `${W}/analytics/typed?api=${c.api.id}&from=${new Date(Date.now() - DAY).toISOString()}`).catch(() => null);
  const said = (list, n) => (list || []).some((x) => x.key !== '—' && n(x) >= 10);
  return c.type === 'ai' ? said(t?.byEndpoint, (x) => x.calls) : c.type === 'mcp' ? said(t?.byClient, (x) => x.messages) : said(t?.byTopic, (x) => x.published);
};
const weighted = (pairs) => {
  const total = pairs.reduce((a, [, w]) => a + w, 0);
  let r = rnd() * total;
  for (const [v, w] of pairs) if ((r -= w) < 0) return v;
  return pairs[pairs.length - 1][0];
};
const MCP_CLIENTS = [['Claude', 35], ['ChatGPT', 30], ['Cursor', 20], ['VS Code', 10], ['Otoroshi-ahc', 5]];
const EVENT_TYPES = [['order.created', 50], ['order.paid', 35], ['order.shipped', 15]];

// what the consumers of the APIs of the extensions did in a day — or in what is gone of today, `until` now:
// the calls, the audits of the LLM extension (the tokens — some read from the cache —, the cost and the
// footprint of a completion, as it reports them for the model the demo provider stands for, gpt-4o-mini; what
// was called, why its answer ended), the MCP messages of their clients (initialize, tools/list, tools/call…,
// a tool refused or in error now and then), the traffic reports of the Event Brokers extension (by topic, type
// of event, node), an outage of the broker now and then
function typedDay(c, events, day, tag, until = Infinity) {
  const weekend = [0, 6].includes(day.getUTCDay());
  const at = (hour) => Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, Math.floor(rnd() * 60), Math.floor(rnd() * 60));
  const hourOf = () => Math.min(23, Math.max(0, Math.round(8 + rnd() * 10 + (rnd() - 0.5) * 6)));
  const range = (avg, unit) => ({ value: { min: avg * 0.5, max: avg * 1.5, avg }, unit });
  const gateway = (id, t, method, path, status, duration) => ({
    '@type': 'GatewayEvent',
    '@id': `demo-${id}`,
    '@timestamp': t,
    reqId: `demo-${id}`,
    url: `http://${c.base.host}${prefix(c)}${path}`,
    method,
    from: `203.0.113.${1 + Math.floor(rnd() * 200)}`,
    status,
    duration: duration + 2,
    overhead: 1 + Math.round(rnd() * 3),
    backendDuration: duration,
    data: { dataIn: Math.round(200 + rnd() * 2000), dataOut: Math.round(200 + rnd() * 4000) },
    headers: [{ key: 'User-Agent', value: 'demo-client/1.0' }],
    identity: { identityType: 'APIKEY', identity: c.key.client_id, label: c.sub.application_name, metadata: {}, apiRef: { api: c.api.id, plan: c.sub.plan_id, sub: c.sub.id } },
    route: { id: `demo_route_${c.api.id}`, name: c.api.name, metadata: { 'Otoroshi-Api-Ref': c.api.id } },
    err: false,
  });
  const audit = (id, t, extra) => ({
    '@type': 'AuditEvent',
    '@id': `demo-${id}`,
    '@timestamp': t,
    apikey: { clientId: c.key.client_id, clientName: c.sub.application_name },
    route: { id: `demo_route_${c.api.id}`, name: c.api.name, metadata: { 'Otoroshi-Api-Ref': c.api.id } },
    ...extra,
  });
  if (c.type === 'ai') {
    // a completion: a prompt of a few hundred tokens — part of it read from the cache, often —, an answer of a
    // few hundred; priced and estimated as gpt-4o-mini — $0.15 and $0.60 a million tokens, the footprint of its
    // answer; now and then an embedding, an answer cut by its length or by a content filter, a provider failing
    const volume = Math.round((weekend ? 8 : 34) * (0.6 + rnd()));
    for (let i = 0; i < volume; i++) {
      const t = at(hourOf());
      if (t > until) continue;
      const failed = rnd() < 0.02;
      const endpoint = weighted([['chat/completion/blocking', 60], ['chat/completion/stream', 30], ['embeddings', 10]]);
      const input = Math.round(180 + rnd() * 900);
      const output = endpoint === 'embeddings' ? 0 : Math.round(60 + rnd() * 520);
      const cached = rnd() < 0.4 ? Math.round(input * (0.5 + rnd() * 0.3)) : 0;
      const duration = Math.round(350 + output * (9 + rnd() * 6));
      const gwp = Math.max(output, 20) * 6.6e-8 * (0.8 + rnd() * 0.4);
      events.push(gateway(`ai-${tag}-${i}`, t, 'POST', endpoint === 'embeddings' ? '/embeddings' : '/chat/completions', failed ? 502 : 200, duration));
      events.push(
        audit(`llm-${tag}-${i}`, t, {
          audit: 'LLMUsageAudit',
          provider_kind: 'openai',
          model: 'fake-gpt',
          call_duration: duration,
          consumed_using: endpoint,
          ...(failed
            ? { error: { message: pick(['the provider did not answer in time', 'the provider is rate limited: 429 Too Many Requests']) } }
            : {
                finish_reason: endpoint === 'embeddings' ? null : weighted([['stop', 94], ['length', 4], ['content_filter', 2]]),
                usage: { prompt_tokens: input, generation_tokens: output, reasoning_tokens: 0, cached_tokens: cached },
                costs: { input_cost: input * 0.15e-6, output_cost: output * 0.6e-6, reasoning_cost: 0, total_cost: input * 0.15e-6 + output * 0.6e-6, currency: 'dollar', source: 'price-table' },
                impacts: { energy: range(Math.max(output, 20) * 1.27e-7, 'kWh'), gwp: range(gwp, 'kgCO2eq'), wcf: range(Math.max(output, 20) * 5.6e-7, 'L'), embodied: { gwp: range(gwp * 0.1, 'kgCO2eq') } },
              }),
        })
      );
    }
  }
  if (c.type === 'mcp') {
    // the sessions of the agents: initialize, then a list of the tools, then their tool calls — now and then a
    // tool the server does not have (refused by the protocol), a forecast the tool cannot give
    const sessions = Math.round((weekend ? 2 : 7) * (0.6 + rnd()));
    for (let s = 0; s < sessions; s++) {
      const client = weighted(MCP_CLIENTS);
      const start = at(hourOf());
      const calls = 2 + Math.floor(rnd() * 5);
      const steps = ['initialize', 'notifications/initialized', 'tools/list', ...Array.from({ length: calls }, () => 'tools/call'), ...(rnd() < 0.3 ? ['resources/list'] : []), ...(rnd() < 0.3 ? ['ping'] : [])];
      steps.forEach((method, i) => {
        const t = start + i * 4000;
        if (t > until) return;
        const unknown = method === 'tools/call' && rnd() < 0.03;
        const name = method === 'tools/call' ? (unknown ? 'search_cities' : 'forecast') : null;
        const toolError = method === 'tools/call' && !unknown && rnd() < 0.04;
        const duration = method === 'tools/call' ? Math.round(4 + rnd() * 60 + (rnd() < 0.05 ? rnd() * 400 : 0)) : 1 + Math.round(rnd() * 3);
        events.push(gateway(`mcp-${tag}-${s}-${i}`, t, 'POST', '/mcp', 200, duration));
        events.push(
          audit(`mcpa-${tag}-${s}-${i}`, t, {
            audit: 'McpAudit',
            mcp_method: method,
            mcp_request_payload: { method, params: name ? { name, arguments: {} } : {} },
            status: unknown ? 'error' : 'success',
            duration,
            transport: 'http',
            client_name: client,
            mcp_protocol_version: '2025-11-25',
            mcp_response: unknown ? { error: { code: -32602, message: `unknown tool: ${name}` } } : toolError ? { result: { isError: true, content: [{ type: 'text', text: 'no forecast for this city' }] } } : null,
          })
        );
      });
    }
  }
  if (c.type === 'events') {
    // what moved through the channel, reported every hour of a working day: published over HTTP, consumed by a
    // stream, by type of event; its broker lost for a few minutes now and then
    const channel = channelOf(c);
    const connection = { id: 'demo_redis', name: 'Shop Redis', broker: 'redis' };
    const node = { id: 'otoroshi-leader', name: 'otoroshi-leader' };
    for (let hour = 8; hour <= 19; hour++) {
      const t = at(hour);
      if (t > until) continue;
      for (const [type] of EVENT_TYPES) {
        const published = Math.round((weekend ? 2 : 12) * rnd() * (type === 'order.created' ? 1 : type === 'order.paid' ? 0.7 : 0.3));
        if (!published) continue;
        const failed = rnd() < 0.08 ? 1 : 0;
        const consumed = Math.round(published * (0.8 + rnd() * 0.2));
        const batches = Math.max(1, Math.ceil(published / 3));
        const report = (id, access, counts) => ({
          '@type': 'EventBrokerTrafficReport',
          '@id': `demo-${id}`,
          '@timestamp': t,
          window: { from: t - 3600e3, to: t, duration_ms: 3600e3 },
          route: { id: `demo_route_${c.api.id}`, name: c.api.name, groups: [`virtual_group_for_${c.api.id}`] },
          node,
          connection,
          channel,
          topic: 'shop-orders',
          type,
          content_type: 'application/json',
          access,
          apikey: { clientId: c.key.client_id, clientName: c.sub.application_name },
          published: 0,
          publish_failed: 0,
          consumed: 0,
          acked: 0,
          bytes_in: 0,
          bytes_out: 0,
          ...counts,
        });
        const ms = Array.from({ length: batches }, () => Math.round(2 + rnd() * 8 + (rnd() < 0.05 ? rnd() * 80 : 0)));
        events.push(report(`evp-${tag}-${hour}-${type}`, 'http', { published, publish_failed: failed, bytes_in: published * 52, publish: { batches, ms_sum: ms.reduce((a, b) => a + b, 0), ms_max: Math.max(...ms) } }));
        const open = 1 + Math.floor(rnd() * 3);
        events.push(report(`evc-${tag}-${hour}-${type}`, pick(['sse', 'ndjson', 'websocket']), { consumed, acked: consumed, bytes_out: consumed * 52, subscriptions: { opened: 1, open } }));
        for (let b = 0; b < batches; b++) events.push(gateway(`ev-${tag}-${hour}-${type}-${b}`, t, 'POST', `/channels/${channel}/events`, 200, ms[b] + 3));
      }
    }
    // an outage of its broker, some days
    if (rnd() < 0.35) {
      const lost = at(9 + Math.floor(rnd() * 9));
      if (lost + 180e3 < until) {
        const state = (id, t, previous, current, error) => ({ '@type': 'EventBrokerConnectionEvent', '@id': `demo-${id}`, '@timestamp': t, connection, node, previous_state: previous, state: current, status: error ? { error } : {} });
        events.push(state(`bs-${tag}-1`, lost, 'connected', 'unavailable', 'Connection refused: redis:6379'));
        events.push(state(`bs-${tag}-2`, lost + 60e3 + Math.round(rnd() * 120e3), 'unavailable', 'connected'));
      }
    }
  }
}

const toFeed = [];
for (const c of typedCallers) if ((await typedPast(c)) < 50) toFeed.push(c);
if (toFeed.length) {
  const events = [];
  const now = Date.now();
  for (let d = 14; d >= 1; d--) for (const c of toFeed) typedDay(c, events, new Date(now - d * DAY), `${c.sub.id.slice(-8)}-${d}`);
  await ingest(events);
  console.log(`default   ${events.length} calls, audits and traffic reports of the APIs of the extensions, the last fourteen days, fed to the ingester`);
}
// the last day, when it does not say yet what the figures are kept by now (a demo fed before)
const toFeedToday = [];
for (const c of typedCallers) if (!(await typedToday(c))) toFeedToday.push(c);
if (toFeedToday.length) {
  const events = [];
  const now = Date.now();
  for (const c of toFeedToday) {
    const today = new Date(now);
    typedDay(c, events, today, `${c.sub.id.slice(-8)}-t${today.toISOString().slice(0, 10)}`, now - 60e3);
    // the hours of yesterday within the last day
    typedDay(c, events, new Date(now - DAY), `${c.sub.id.slice(-8)}-y${today.toISOString().slice(0, 10)}`, now);
  }
  await ingest(events.filter((e) => e['@timestamp'] >= now - DAY));
  console.log(`default   the last day of the APIs of the extensions, with what their figures are kept by, fed to the ingester`);
}
