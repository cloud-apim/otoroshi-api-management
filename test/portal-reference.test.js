// The reference of an API on the portal, tried with one of the reader's subscriptions: the document
// served declares how the gateway authenticates the plans the reader sees, the credential of the
// subscription chosen comes in that scheme — the API key of an apikey plan, the client id and secret
// of an oauth2-local one —, and a request of the reference sent with it through the test proxy
// passes the gateway.
//
// Needs the docker stack (mise run up): the gateway serves the calls.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'portal-reference-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const WS = `reference-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const DOMAIN = `atlas-${RUN}.oto.tools`;
const READER = { email: `atlas-reader-${RUN}@example.com`, password: `atlas-reader-${RUN}`, name: 'Atlas reader' };
const OTHER = { email: `atlas-other-${RUN}@example.com`, password: `atlas-other-${RUN}`, name: 'Atlas other' };
const SPEC = {
  openapi: '3.0.3',
  info: { title: 'Atlas', version: '1.0.0' },
  // the access its author described by hand
  security: [{ basicAuth: [] }],
  components: { securitySchemes: { basicAuth: { type: 'http', scheme: 'basic' } } },
  paths: { '/maps': { get: { summary: 'List the maps', responses: { 200: { description: 'the maps' } } } } },
};
let server;
const ids = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer portal-reference-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
// a person signed in to the portal: its cookie on each call
async function portalSession(who) {
  const res = await fetch(`${ROOT}/${WS}/front/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: who.email, password: who.password }) });
  expect(res.status).toBe(200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return async (method, path, { body, headers = {} } = {}) => {
    const r = await fetch(`${ROOT}/${WS}/front/api${path}`, { method, headers: { cookie, 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
  };
}
async function until(fn, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(400);
  }
  return null;
}

beforeAll(async () => {
  server = await start();
  await ok('POST', '/workspaces', { name: `Reference ${RUN}`, slug: WS });
  const api = await ok('POST', `/workspaces/${WS}/apis`, { name: `Atlas ${RUN}`, version: '1.0.0', domain: DOMAIN, contextPath: '/' });
  ids.api = api.id;
  const draft = api.draft;
  const [first] = draft.plans;
  draft.openapi = { ...draft.openapi, content: JSON.stringify(SPEC) };
  draft.plans = [
    { ...first, name: 'Keys', status: 'published' },
    { ...first, id: `plan_local_${RUN}`, name: 'Tokens', status: 'published', auth: { kind: 'oauth2-local', config: { defaultKeyPair: 'otoroshi-jwt-signing', expiration: 3600 } } },
    // a plan the readers do not see: nothing of it in their document
    {
      ...first,
      id: `plan_hidden_${RUN}`,
      name: 'Partners',
      status: 'published',
      visibility: 'restricted',
      acl: ['partners'],
      auth: { kind: 'jwt', config: { verifier: '', clientIdPath: 'client_id', derive: { enabled: true, kind: 'jwks', jwksUrl: 'https://idp.example.com/jwks', secret: '', size: 256, issuer: '', audience: '', header: 'Authorization', prefix: 'Bearer ' } } },
    },
  ];
  ids.keys = draft.plans[0].id;
  ids.tokens = draft.plans[1].id;
  await ok('PUT', `/workspaces/${WS}/apis/${api.id}/draft`, draft);
  await ok('POST', `/workspaces/${WS}/apis/${api.id}/publish`, { comment: 'reference', deploy: true });
  for (const who of [READER, OTHER]) {
    const user = await ok('POST', '/users', who);
    await ok('POST', `/workspaces/${WS}/members`, { user_id: user.id, role: 'consumer' });
    who.id = user.id;
  }
});

afterAll(async () => {
  try {
    await call('DELETE', `/workspaces/${WS}/apis/${ids.api}`);
    await call('DELETE', `/workspaces/${WS}`);
    for (const who of [READER, OTHER]) if (who.id) await call('DELETE', `/users/${who.id}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the reference of the portal, tried with a subscription', () => {
  test('its document declares the schemes of the gateway the reader’s plans call with, beside the one written by hand', async () => {
    const reader = await portalSession(READER);
    const doc = (await reader('GET', `/apis/${ids.api}/openapi`)).body;
    expect(Object.keys(doc.components.securitySchemes).sort()).toEqual(['basicAuth', 'gateway-api-key', 'gateway-client-credentials']);
    expect(doc.security).toEqual([{ basicAuth: [] }, { 'gateway-api-key': [] }, { 'gateway-client-credentials': [] }]);
    expect(doc.servers[0].url).toBe(`http://${DOMAIN}:8080`);
  });

  test('the credential of an apikey subscription is its API key; a request sent with it through the proxy passes the gateway', async () => {
    const reader = await portalSession(READER);
    const app = (await reader('POST', '/applications', { body: { name: `Atlas viewer ${RUN}` } })).body;
    const sub = (await reader('POST', '/subscriptions', { body: { api_id: ids.api, plan_id: ids.keys, application_id: app.id } })).body;
    expect(sub.status).toBe('active');
    ids.keySub = sub.id;
    ids.app = app.id;
    const mine = (await reader('GET', `/apis/${ids.api}/my-subscriptions`)).body;
    expect(mine).toEqual([expect.objectContaining({ id: sub.id, auth_kind: 'apikey', plan_name: 'Keys' })]);
    // the key is minted on the gateway: the credential comes once it is there
    const cred = await until(async () => {
      const r = await reader('GET', `/apis/${ids.api}/my-subscriptions/${sub.id}/credential`);
      return r.status === 200 ? r.body : null;
    });
    expect(cred).toMatchObject({ scheme: 'gateway-api-key', kind: 'apikey' });
    expect(cred.bearer).toMatch(/^otoapk_/);
    expect(cred.client_secret).toBeUndefined();
    // what the reference sends: through the proxy of the portal, to the host of the api
    const target = encodeURIComponent(`http://${DOMAIN}:8080/maps`);
    const sent = await until(async () => {
      const r = await fetch(`${ROOT}/${WS}/front/api/test?scalar_url=${target}`, { headers: { authorization: `Bearer ${cred.bearer}` } });
      return r.status === 200 ? r.status : null;
    });
    expect(sent).toBe(200);
    expect((await fetch(`${ROOT}/${WS}/front/api/test?scalar_url=${target}`)).status).toBe(401);
    // read from the portal: in the audit trail
    const [trail] = await db`select summary from audit_events where action = 'credential.read' and entity_id = ${sub.id} order by id desc limit 1`;
    expect(trail.summary).toContain('to try');
  });

  test('the credential of an oauth2-local subscription is its client id and secret', async () => {
    const reader = await portalSession(READER);
    const sub = (await reader('POST', '/subscriptions', { body: { api_id: ids.api, plan_id: ids.tokens, application_id: ids.app } })).body;
    const cred = await until(async () => {
      const r = await reader('GET', `/apis/${ids.api}/my-subscriptions/${sub.id}/credential`);
      return r.status === 200 ? r.body : null;
    });
    expect(cred).toMatchObject({ scheme: 'gateway-client-credentials', kind: 'oauth2-local' });
    expect(cred.client_id).toBeTruthy();
    expect(cred.client_secret).toBeTruthy();
    expect(cred.bearer).toBeUndefined();
  });

  test('never the credential of someone else’s subscription', async () => {
    const other = await portalSession(OTHER);
    expect((await other('GET', `/apis/${ids.api}/my-subscriptions`)).body).toEqual([]);
    const r = await other('GET', `/apis/${ids.api}/my-subscriptions/${ids.keySub}/credential`);
    expect([403, 404]).toContain(r.status);
  });
});
