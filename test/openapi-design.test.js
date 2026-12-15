// The design of an API from its OpenAPI specification: its exposure, its backend, a resource per path
// (or one for the whole API), the specification as its documentation — and the path the backend
// receives, said when the context path is forwarded to it.
import { describe, expect, test } from 'bun:test';
import { backendOf, designFromOpenapi, gatewayPath, operationsOf, parseOpenapi, rootFor, serverOf } from '../server/domain/openapi-design.js';
import { defaultDraft, validateDraft } from '../server/domain/model.js';

const PETSTORE = `openapi: 3.0.3
info: { title: Swagger Petstore, version: 1.0.27, description: "Pets.\\nAnd more." }
servers: [{ url: /api/v3 }]
paths:
  /pet:
    put: { summary: Update an existing pet, tags: [pet] }
    post: { summary: Add a new pet, tags: [pet] }
  /pet/{petId}:
    get: { operationId: getPetById, tags: [pet] }
    delete: { summary: Deletes a pet, tags: [pet] }
  /store/inventory:
    summary: The inventory
    get: { summary: Returns pet inventories }
  /empty: {}
`;
const FROM = 'https://petstore3.swagger.io/api/v3/openapi.yaml';

describe('reading the specification', () => {
  test('JSON or YAML, OpenAPI or Swagger; anything else refused', () => {
    expect(parseOpenapi(PETSTORE).info.title).toBe('Swagger Petstore');
    expect(parseOpenapi('{"swagger": "2.0", "paths": {}}').swagger).toBe('2.0');
    expect(() => parseOpenapi('')).toThrow('empty');
    expect(() => parseOpenapi('title: nothing')).toThrow('not an OpenAPI');
    expect(() => parseOpenapi('{ nope')).toThrow('cannot be read');
  });

  test('its server: relative to where it came from, its variables at their default; Swagger’s host and base path', () => {
    expect(serverOf(parseOpenapi(PETSTORE), FROM)).toBe('https://petstore3.swagger.io/api/v3');
    expect(serverOf({ openapi: '3.1.0', servers: [{ url: 'https://{region}.example.com:{port}/v2', variables: { region: { default: 'eu' }, port: { default: '8443' } } }] })).toBe('https://eu.example.com:8443/v2');
    expect(serverOf({ swagger: '2.0', host: 'legacy.example.com', basePath: '/v1', schemes: ['http', 'https'] })).toBe('https://legacy.example.com/v1');
    // none: the host it came from
    expect(serverOf({ openapi: '3.0.0' }, 'http://docs.example.com:8080/spec.json')).toBe('http://docs.example.com:8080');
    expect(serverOf({ openapi: '3.0.0' })).toBeNull();
  });

  test('its operations path by path: their methods, a name, never a path without one', () => {
    const ops = operationsOf(parseOpenapi(PETSTORE));
    expect(ops.map((o) => [o.path, o.methods, o.name])).toEqual([
      ['/pet', ['PUT', 'POST'], 'Update an existing pet'],
      ['/pet/{petId}', ['GET', 'DELETE'], 'getPetById'],
      ['/store/inventory', ['GET'], 'The inventory'],
    ]);
  });

  test('a path of the gateway: a named segment for each parameter', () => {
    expect(gatewayPath('/pet/{petId}/photos/{photoId}')).toBe('/pet/:petId/photos/:photoId');
    expect(gatewayPath('store')).toBe('/store');
  });

  test('a backend address: its target and its path; http or https only', () => {
    expect(backendOf('https://petstore3.swagger.io/api/v3/')).toEqual({ target: { hostname: 'petstore3.swagger.io', port: 443, tls: true, weight: 1 }, path: '/api/v3' });
    expect(backendOf('http://echo:8080')).toEqual({ target: { hostname: 'echo', port: 8080, tls: false, weight: 1 }, path: '/' });
    expect(() => backendOf('ftp://x')).toThrow('http or https');
    expect(() => backendOf('not an url')).toThrow('not an url');
  });
});

describe('the root of the backend: the backend receives the path of its servers', () => {
  test('the context path the end of its base path, or /: nothing forwarded it does not expect', () => {
    expect(rootFor('/api/v3', '/', 'paths')).toEqual({ root: '/api/v3', forwarded: false });
    expect(rootFor('/api/v3', '/api/v3', 'paths')).toEqual({ root: '/', forwarded: false });
    expect(rootFor('/api/v3', '/v3', 'paths')).toEqual({ root: '/api', forwarded: false });
    // another context path: forwarded, said
    expect(rootFor('/api/v3', '/petstore', 'paths')).toEqual({ root: '/api/v3', forwarded: true });
    // one resource for the whole api strips the context path
    expect(rootFor('/api/v3', '/petstore', 'whole')).toEqual({ root: '/api/v3', forwarded: false });
  });

  test('the context path stripped by the gateway: the base path, whatever the context path', () => {
    expect(rootFor('/api/v3', '/petstore', 'paths', true)).toEqual({ root: '/api/v3', forwarded: false });
    expect(rootFor('/api/v3', '/v3', 'paths', true)).toEqual({ root: '/api/v3', forwarded: false });
    expect(rootFor('/', '/v1', 'paths', true)).toEqual({ root: '/', forwarded: false });
  });
});

describe('the draft designed', () => {
  const spec = parseOpenapi(PETSTORE);
  const base = () => defaultDraft({ domain: 'api.oto.tools', contextPath: '/' });

  test('a resource per path, exact, its path left on the request; the backend of its server; the specification its documentation', () => {
    const { draft, report } = designFromOpenapi(base(), spec, { domain: 'Petstore.oto.tools', contextPath: '/v3', from: FROM, content: PETSTORE });
    // the gateway strips the context path: the backend is rooted on the path of its server
    expect(draft.entrypoint).toEqual({ domain: 'petstore.oto.tools', contextPath: '/v3', stripContextPath: true });
    expect(draft.backends.map((b) => [b.name, b.targets, b.root, b.rewrite])).toEqual([['swagger-petstore', [{ hostname: 'petstore3.swagger.io', port: 443, tls: true, weight: 1 }], '/api/v3', false]]);
    expect(draft.resources.map((r) => [r.name, r.path, r.methods, r.exact, r.stripPath])).toEqual([
      ['Update an existing pet', '/pet', ['PUT', 'POST'], true, false],
      ['getPetById', '/pet/:petId', ['GET', 'DELETE'], true, false],
      ['The inventory', '/store/inventory', ['GET'], true, false],
    ]);
    expect(draft.resources.every((r) => r.backendId === draft.backends[0].id && r.flowId === draft.flows[0].id)).toBe(true);
    expect(draft.openapi).toEqual({ content: PETSTORE, format: 'yaml' });
    expect(validateDraft(draft).errors).toEqual([]);
    // the default backend no resource calls any more went with the resources it served
    expect(report).toMatchObject({ mode: 'paths', resources: 3, replaced: 1, removed_backends: ['default'], warnings: [] });
    expect(report.example).toEqual({ method: 'PUT', gateway: 'petstore.oto.tools/v3/pet', backend: 'https://petstore3.swagger.io/api/v3/pet' });
  });

  test('a context path the backend does not expect: stripped by the gateway', () => {
    const { draft, report } = designFromOpenapi(base(), spec, { domain: 'petstore.oto.tools', contextPath: '/petstore', from: FROM, content: PETSTORE });
    expect(draft.entrypoint.stripContextPath).toBe(true);
    expect(draft.backends[0].root).toBe('/api/v3');
    expect(report.warnings).toEqual([]);
    expect(report.example).toEqual({ method: 'PUT', gateway: 'petstore.oto.tools/petstore/pet', backend: 'https://petstore3.swagger.io/api/v3/pet' });
  });

  test('a gateway that does not strip it (before Otoroshi 18.3): forwarded, and said with the path the backend receives', () => {
    const { draft, report } = designFromOpenapi(base(), spec, { domain: 'petstore.oto.tools', contextPath: '/petstore', from: FROM, content: PETSTORE, stripContextPath: false });
    expect(draft.entrypoint.stripContextPath).toBe(false);
    expect(draft.backends[0].root).toBe('/api/v3');
    expect(report.warnings.map((w) => w.code)).toEqual(['context_path_forwarded']);
    expect(report.example.backend).toBe('https://petstore3.swagger.io/api/v3/petstore/pet');
    // the end of its base path: the root what is left of it
    expect(designFromOpenapi(base(), spec, { domain: 'petstore.oto.tools', contextPath: '/v3', from: FROM, content: PETSTORE, stripContextPath: false }).draft.backends[0].root).toBe('/api');
  });

  test('added to resources whose backends receive the context path: it goes on, unless told to strip it, said', () => {
    const forwarding = designFromOpenapi(base(), spec, { domain: 'petstore.oto.tools', contextPath: '/v3', from: FROM, only: ['/pet'], content: PETSTORE, stripContextPath: false }).draft;
    const kept = designFromOpenapi(forwarding, spec, { domain: 'petstore.oto.tools', contextPath: '/v3', from: FROM, resources: 'add', only: ['/store/inventory'], content: PETSTORE });
    expect(kept.draft.entrypoint.stripContextPath).toBe(false);
    expect(kept.report.backend.root).toBe('/api');
    const stripped = designFromOpenapi(forwarding, spec, { domain: 'petstore.oto.tools', contextPath: '/v3', from: FROM, resources: 'add', only: ['/store/inventory'], content: PETSTORE, stripContextPath: true });
    expect(stripped.draft.entrypoint.stripContextPath).toBe(true);
    expect(stripped.report.warnings.map((w) => w.code)).toEqual(['context_path_stripped']);
  });

  test('one resource for the whole api: every path, the context path stripped', () => {
    const { draft, report } = designFromOpenapi(base(), spec, { domain: 'petstore.oto.tools', contextPath: '/petstore', backend: 'https://petstore3.swagger.io/api/v3', mode: 'whole', content: PETSTORE });
    expect(draft.resources.map((r) => [r.name, r.path, r.methods, r.exact, r.stripPath])).toEqual([['Swagger Petstore', '/', [], false, true]]);
    expect(report.warnings).toEqual([]);
    expect(report.example.backend).toBe('https://petstore3.swagger.io/api/v3/pet');
  });

  test('the paths chosen only; the backend given over the servers of the specification', () => {
    const { draft } = designFromOpenapi(base(), spec, { domain: 'petstore.oto.tools', contextPath: '/', backend: 'http://petstore.internal:9000/', only: ['/pet/{petId}'], content: PETSTORE });
    expect(draft.resources.map((r) => r.path)).toEqual(['/pet/:petId']);
    expect(draft.backends[0]).toMatchObject({ targets: [{ hostname: 'petstore.internal', port: 9000, tls: false, weight: 1 }], root: '/' });
  });

  test('added to the resources of the draft: the paths it has kept, its backend of the same target and root used', () => {
    const first = designFromOpenapi(base(), spec, { domain: 'petstore.oto.tools', contextPath: '/v3', from: FROM, only: ['/pet'], content: PETSTORE }).draft;
    const { draft, report } = designFromOpenapi(first, spec, { domain: 'petstore.oto.tools', contextPath: '/v3', from: FROM, resources: 'add', content: PETSTORE });
    expect(draft.resources.map((r) => r.path)).toEqual(['/pet', '/pet/:petId', '/store/inventory']);
    expect(draft.backends.length).toBe(1);
    expect(report.backend.created).toBe(false);
    expect(report.warnings.map((w) => w.code)).toEqual(['kept_existing']);
  });

  test('the resources a plan filtered on replaced: its filter emptied, said', () => {
    const d = base();
    d.plans = [{ id: 'plan_x', name: 'Gold', status: 'published', auth: { kind: 'apikey', config: {} }, resourceFilter: { mode: 'only', resources: [d.resources[0].id] } }];
    const { draft, report } = designFromOpenapi(d, spec, { domain: 'petstore.oto.tools', contextPath: '/v3', from: FROM, content: PETSTORE });
    expect(draft.plans[0].resourceFilter.resources).toEqual([]);
    expect(report.warnings.map((w) => w.code)).toEqual(['plan_filter_dropped']);
  });

  test('nothing to make it from: refused', () => {
    expect(() => designFromOpenapi(base(), { openapi: '3.0.0', paths: {} }, { domain: 'x.oto.tools', backend: 'http://x' })).toThrow('no operation');
    expect(() => designFromOpenapi(base(), { openapi: '3.0.0', paths: { '/a': { get: {} } } }, { domain: 'x.oto.tools' })).toThrow('address of the backend');
  });
});
