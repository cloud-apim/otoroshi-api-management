// The public resources and endpoints of an api, without the gateway: the plan the product derives for
// them (keyless, kept to their paths by a selection, restricted to them, limited per caller), a plan
// that gives access to some endpoints of a plugin, an adoption that reads them back, the operations of
// the reference marked public.

import { describe, test, expect } from 'bun:test';
import { normalizeDraft, resolutionOrder, validateDraft } from '../server/domain/model.js';
import { buildOtoroshiApi, publicPlanJson, restrictionsFor } from '../server/otoroshi/projection.js';
import { draftFromOtoroshi } from '../server/otoroshi/drift.js';
import { publicOperations, withGatewaySecurity } from '../server/domain/gateway-security.js';
import { pluginEndpoints } from '../server/domain/typed-docs.js';

const http = (over = {}) =>
  normalizeDraft({
    entrypoint: { domain: 'books.oto.tools', contextPath: '/v1' },
    backends: [{ id: 'b', targets: [{ hostname: 'echo', port: 8080 }] }],
    resources: [
      { id: 'all', path: '/', backendId: 'b' },
      { id: 'foo', path: '/foo', backendId: 'b', public: true },
      { id: 'pet', path: '/pets/:id', backendId: 'b', exact: true, methods: ['GET'], public: true },
    ],
    plans: [{ id: 'keys', name: 'Keys', status: 'published' }],
    ...over,
  });
const ai = (over = {}) =>
  normalizeDraft({
    type: 'ai',
    entrypoint: { domain: 'ai.oto.tools', contextPath: '/v1' },
    backends: [{ id: 'b', kind: 'ai', ai: { providers: ['p'] } }],
    resources: [{ id: 'r', path: '/', backendId: 'b', publicEndpoints: ['GET /models'] }],
    plans: [{ id: 'chat', name: 'Chat', status: 'published', resourceFilter: { mode: 'only', resources: [], endpoints: [{ resource: 'r', endpoint: 'POST /chat/completions' }] } }],
    ...over,
  });

describe('the plan of the public endpoints', () => {
  test('keyless, its selection the public paths, its restrictions them, limited per caller', () => {
    const plan = publicPlanJson(http({ publicAccess: { rateLimit: { enabled: true, calls: 5, windowMs: 60000 } } }));
    expect(plan.access_mode_configuration_type).toBe('keyless');
    expect(plan.selection).toEqual([{ path: '$.request.path', value: 'Regex((?:/v1/foo(/.*)?|/v1/pets/[^/]+))' }]);
    expect(plan.access_mode_configuration.restrictions.allowed).toEqual([
      { method: '*', path: '/v1/foo(/.*)?', authorized_entity: null },
      { method: 'GET', path: '/v1/pets/[^/]+', authorized_entity: null },
    ]);
    expect(plan.rate_limiting.strategy).toMatchObject({ windowDurationMs: 60000, quota: { window: 5 } });
    // first among the plans of the api, before its own
    expect(buildOtoroshiApi({ api: { id: 'api_x', name: 'X', version: '1' }, draft: http() }).plans.map((p) => p.id)).toEqual(['apim_public', 'keys']);
    expect(resolutionOrder(http()).map((p) => p.name)).toEqual(['Keys', 'Public endpoints']);
  });

  test('none when nothing is public, nor for a disabled resource', () => {
    expect(publicPlanJson(http({ resources: [{ id: 'all', path: '/', backendId: 'b' }] }))).toBeNull();
    expect(publicPlanJson(http({ resources: [{ id: 'foo', path: '/foo', backendId: 'b', public: true, enabled: false }] }))).toBeNull();
    expect(buildOtoroshiApi({ api: { id: 'api_x', name: 'X', version: '1' }, draft: http({ resources: [{ id: 'all', path: '/', backendId: 'b' }] }) }).plans.map((p) => p.id)).toEqual(['keys']);
  });

  test('an endpoint of the plugin of a typed resource, exactly; a plan given some endpoints only', () => {
    const d = ai();
    expect(validateDraft(d).errors).toEqual([]);
    expect(publicPlanJson(d).access_mode_configuration.restrictions.allowed).toEqual([{ method: 'GET', path: '/v1/models', authorized_entity: null }]);
    expect(restrictionsFor(d.plans[0], d).allowed).toEqual([{ method: 'POST', path: '/v1/chat/completions', authorized_entity: null }]);
  });

  test('the endpoints of a plugin: an AI inference proxy, the channels of an event broker proxy, none for an MCP server', () => {
    expect(pluginEndpoints({ kind: 'ai', ai: { providers: ['p'] } }).filter((e) => e.served).map((e) => `${e.method} ${e.path}`)).toContain('GET /models');
    expect(pluginEndpoints({ kind: 'events', events: { channels: [{ name: 'news', operations: ['subscribe'], enabled: true }] } }).map((e) => `${e.method} ${e.path}`)).toEqual(['GET /channels', 'GET /channels/news/events', 'GET /channels/news/ws']);
    expect(pluginEndpoints({ kind: 'mcp', mcp: { server: 's' } })).toEqual([]);
  });

  test('checked: an endpoint of the backend, a limit with a number', () => {
    const errors = validateDraft(
      ai({
        resources: [{ id: 'r', path: '/', backendId: 'b', publicEndpoints: ['GET /nope'] }],
        plans: [{ id: 'chat', name: 'Chat', status: 'published', resourceFilter: { mode: 'only', resources: [], endpoints: [{ resource: 'gone', endpoint: 'GET /models' }] } }],
        publicAccess: { rateLimit: { enabled: true, calls: 0, windowMs: 1000 } },
      })
    ).errors.map((e) => e.message);
    expect(errors).toEqual([
      'resource "All endpoints": GET /nope is not an endpoint of its backend',
      'the rate limit of the public endpoints is a number of calls, more than zero, over a window',
      'plan "Chat" gives access to GET /models of an unknown resource',
    ]);
  });

  test('only public: no plan of its own, the public endpoints still answer', () => {
    expect(validateDraft(http({ plans: [] })).warnings.map((w) => w.code)).toContain('only_public');
  });
});

describe('adopted back from the gateway', () => {
  test('the plan of the public endpoints read back as what it comes from, not as a plan', () => {
    const d = http({ publicAccess: { rateLimit: { enabled: true, calls: 5, windowMs: 1000 } } });
    const back = draftFromOtoroshi(buildOtoroshiApi({ api: { id: 'api_x', name: 'X', version: '1' }, draft: d }));
    expect(back.plans.map((p) => p.id)).toEqual(['keys']);
    expect(back.resources.filter((r) => r.public).map((r) => r.id)).toEqual(['foo', 'pet']);
    expect(back.publicAccess.rateLimit).toEqual({ enabled: true, calls: 5, windowMs: 1000 });
    const typed = draftFromOtoroshi(buildOtoroshiApi({ api: { id: 'api_y', name: 'Y', version: '1' }, draft: ai() }));
    expect(typed.resources[0].publicEndpoints).toEqual(['GET /models']);
  });
});

describe('the reference of the portal', () => {
  test('a public operation needs no credential; the others the gateway’s', () => {
    const isPublic = publicOperations(http());
    const spec = withGatewaySecurity({ paths: { '/foo/bar': { get: {} }, '/pets/{id}': { get: {}, delete: {} }, '/books': { get: {} } } }, ['apikey'], isPublic);
    expect(spec.paths['/foo/bar'].get.security).toEqual([]);
    expect(spec.paths['/pets/{id}'].get.security).toEqual([]);
    expect(spec.paths['/pets/{id}'].delete.security).toBeUndefined();
    expect(spec.paths['/books'].get.security).toBeUndefined();
    expect(spec.security).toEqual([{ 'gateway-api-key': [] }]);
    const models = withGatewaySecurity({ paths: { '/models': { get: {} }, '/chat/completions': { post: {} } } }, ['apikey'], publicOperations(ai()));
    expect(models.paths['/models'].get.security).toEqual([]);
    expect(models.paths['/chat/completions'].post.security).toBeUndefined();
  });
});
