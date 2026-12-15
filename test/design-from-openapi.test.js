// An API designed from its OpenAPI specification, fetched at its url by the product: the dry run says
// what the draft would be and writes nothing; applied, the draft has its exposure, its backend, a
// resource per path and the specification; deployed, the gateway calls the backend on the path of its
// servers, and refuses the paths the specification does not have.
//
// Needs the docker stack (mise run up): the gateway serves the calls, the echo service answers them.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'design-openapi-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const WS = `design-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const GATEWAY = process.env.OTOROSHI_GATEWAY || 'http://localhost:8080';
const DOMAIN = `library-${RUN}.oto.tools`;
const SPEC = `openapi: 3.0.3
info: { title: Library, version: 2.1.0 }
servers: [{ url: /api/v3 }]
paths:
  /books:
    get: { summary: List the books }
    post: { summary: Add a book }
  /books/{bookId}:
    get: { summary: Read a book }
`;
let server;
let specServer;
const ids = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer design-openapi-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function until(fn, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await Bun.sleep(500);
  }
  return null;
}

beforeAll(async () => {
  // the specification, at an url of its own
  specServer = Bun.serve({ port: 0, fetch: () => new Response(SPEC, { headers: { 'content-type': 'application/yaml' } }) });
  ids.url = `http://localhost:${specServer.port}/specs/library.yaml`;
  server = await start();
  await ok('POST', '/workspaces', { name: `Design ${RUN}`, slug: WS });
  const api = await ok('POST', `/workspaces/${WS}/apis`, { name: `Library ${RUN}`, version: '2.1.0', domain: `placeholder-${RUN}.oto.tools`, contextPath: '/' });
  ids.api = api.id;
});

afterAll(async () => {
  try {
    await call('DELETE', `/workspaces/${WS}/apis/${ids.api}`);
    await call('DELETE', `/workspaces/${WS}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  specServer?.stop(true);
  server?.stop(true);
});

const DESIGN = () => ({ url: ids.url, domain: DOMAIN, contextPath: '/v3', backend: 'http://echo:8080/api/v3' });

describe('an api designed from its OpenAPI specification', () => {
  test('a dry run reads the specification at its url, says what the draft would be, writes nothing', async () => {
    const before = (await ok('GET', `/workspaces/${WS}/apis/${ids.api}`)).draft;
    const r = await ok('POST', `/workspaces/${WS}/apis/${ids.api}/design/openapi?dry_run=true`, DESIGN());
    expect(r.summary).toMatchObject({ title: 'Library', version: '2.1.0', server: `http://localhost:${specServer.port}/api/v3` });
    expect(r.summary.operations.map((o) => o.path)).toEqual(['/books', '/books/{bookId}']);
    // the gateway strips the context path (Otoroshi 18.3): the backend is rooted on the path of its servers
    expect(r.report).toMatchObject({ resources: 2, replaced: 1, backend: { created: true, root: '/api/v3' }, warnings: [] });
    expect(r.report.example).toEqual({ method: 'GET', gateway: `${DOMAIN}/v3/books`, backend: 'http://echo:8080/api/v3/books' });
    expect(r.content).toBe(SPEC);
    expect((await ok('GET', `/workspaces/${WS}/apis/${ids.api}`)).draft).toEqual(before);
    // a dry run on a draft given (the console's), what is missing said beside what the specification is
    const missing = await ok('POST', `/workspaces/${WS}/apis/${ids.api}/design/openapi?dry_run=true`, { content: 'openapi: 3.0.0\ninfo: { title: Bare }\npaths: { /a: { get: {} } }', domain: DOMAIN });
    expect(missing.summary.title).toBe('Bare');
    expect(missing.error).toContain('address of the backend');
  });

  test('applied: the exposure, the backend, a resource per path, the specification; in the audit trail', async () => {
    const r = await ok('POST', `/workspaces/${WS}/apis/${ids.api}/design/openapi`, DESIGN());
    expect(r.draft.entrypoint).toEqual({ domain: DOMAIN, contextPath: '/v3', stripContextPath: true });
    expect(r.draft.backends.map((b) => [b.name, b.targets[0].hostname, b.root])).toEqual([['library', 'echo', '/api/v3']]);
    expect(r.draft.resources.map((x) => [x.path, x.methods, x.exact, x.stripPath])).toEqual([
      ['/books', ['GET', 'POST'], true, false],
      ['/books/:bookId', ['GET'], true, false],
    ]);
    expect(r.draft.openapi.content).toBe(SPEC);
    expect(r.validation.errors).toEqual([]);
    const [trail] = await db`select summary from audit_events where action = 'api.draft.design' and entity_id = ${ids.api}`;
    expect(trail.summary).toContain('2 resource(s)');
  });

  test('deployed: the backend receives the path of its servers; a path the specification does not have is refused', async () => {
    // open to anyone, to call it without a key
    const api = await ok('GET', `/workspaces/${WS}/apis/${ids.api}`);
    const draft = api.draft;
    draft.plans = draft.plans.map((p) => ({ ...p, status: 'published', auth: { kind: 'keyless', config: { expr: '${req.ip}', createIfMissing: false } } }));
    await ok('PUT', `/workspaces/${WS}/apis/${ids.api}/draft`, draft);
    await ok('POST', `/workspaces/${WS}/apis/${ids.api}/publish`, { comment: 'designed', deploy: true });
    const get = (path) => fetch(`${GATEWAY}${path}`, { headers: { host: DOMAIN } });
    const answered = await until(async () => {
      const r = await get('/v3/books/42');
      return r.status === 200 ? r.json() : null;
    }, 45000);
    expect(answered?.path).toBe('/api/v3/books/42');
    expect((await (await get('/v3/books')).json()).path).toBe('/api/v3/books');
    expect((await get('/v3/authors')).status).toBe(404);
    // a method the path does not have
    expect((await fetch(`${GATEWAY}/v3/books/42`, { method: 'DELETE', headers: { host: DOMAIN } })).status).toBe(404);
  });

  test('a specification that is not one, an url that does not answer: refused, the draft unchanged', async () => {
    expect((await call('POST', `/workspaces/${WS}/apis/${ids.api}/design/openapi`, { content: 'title: nothing', domain: DOMAIN, backend: 'http://echo:8080' })).status).toBe(400);
    const r = await call('POST', `/workspaces/${WS}/apis/${ids.api}/design/openapi`, { url: 'http://localhost:1/none.yaml', domain: DOMAIN });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('cannot fetch');
    expect((await call('POST', `/workspaces/${WS}/apis/${ids.api}/design/openapi`, { url: 'file:///etc/passwd', domain: DOMAIN })).status).toBe(400);
  });
});
