// The backends of the apis of the extensions, without the gateway: a new api of each type, what a
// backend misses, the plugin it becomes and the route that calls it.

import { describe, expect, test } from 'bun:test';
import { defaultDraft, normalizeDraft, validateDraft } from '../server/domain/model.js';
import { backendPlugin, backendReferences, BACKEND_PLUGINS } from '../server/domain/typed-backends.js';
import { buildOtoroshiApi, comparableApi } from '../server/otoroshi/projection.js';
import { diff } from '../server/domain/diff.js';

const api = { id: 'api_1', name: 'Typed', version: '1.0.0', workspace_id: 'ws', tags: [] };
const errorsOf = (d) => validateDraft(d).errors.map((e) => e.message).join(' | ');

describe('a new api of a type', () => {
  test('one backend of its kind, a resource that calls it, a flow without plugin', () => {
    for (const [type, path] of [['ai', '/'], ['mcp', '/mcp'], ['events', '/']]) {
      const d = defaultDraft({ type, domain: 'x.oto.tools' });
      expect(d.backends.map((b) => b.kind)).toEqual([type]);
      expect(d.resources.map((r) => [r.path, r.exact, r.backendId])).toEqual([[path, false, d.backends[0].id]]);
      expect(d.flows[0].plugins).toEqual([]);
    }
  });

  test('what a backend misses: a model, a virtual server, a channel with its connection and a valid name', () => {
    expect(errorsOf(defaultDraft({ type: 'ai' }))).toContain('serves no model');
    expect(errorsOf(defaultDraft({ type: 'mcp' }))).toContain('choose its MCP virtual server');
    expect(errorsOf(defaultDraft({ type: 'events' }))).toContain('choose its broker connection');
    const d = defaultDraft({ type: 'events' });
    d.backends[0].events.channels = [{ name: 'a b', connection: 'c', operations: ['publish'] }, { name: 'ok', connection: 'c', operations: [] }, { name: 'ok', connection: 'c' }];
    const errors = errorsOf(d);
    expect(errors).toContain('its name is letters');
    expect(errors).toContain('it offers no operation');
    expect(errors).toContain('another channel is named ok');
  });

  test('the backends of an api are of its type; an AI or event backend matches what is under the path of its resource', () => {
    const d = defaultDraft({ type: 'ai' });
    d.backends[0].ai.providers = ['p'];
    expect(validateDraft(d).errors).toEqual([]);
    d.resources[0].exact = true;
    expect(errorsOf(d)).toContain('adds its own paths under /');
    const http = defaultDraft({});
    http.backends.push({ id: 'b2', name: 'llm', kind: 'ai', ai: { providers: ['p'] } });
    expect(errorsOf(http)).toContain('the backends of a http api are http backends');
  });
});

describe('the plugin of a backend', () => {
  test('an AI inference proxy: the models of each kind', () => {
    const b = normalizeDraft({ type: 'ai', backends: [{ kind: 'ai', ai: { providers: ['p1', 'p2'], embeddingModels: ['e'] } }] }).backends[0];
    expect(backendPlugin(b)).toMatchObject({ plugin: BACKEND_PLUGINS.ai, config: { language_model_refs: ['p1', 'p2'], embedding_model_refs: ['e'], image_model_refs: [], response_headers: false } });
    expect(backendReferences(b).map((r) => [r.type, r.ids])).toEqual([
      ['ai-gateway.extensions.cloud-apim.com/providers', ['p1', 'p2']],
      ['ai-gateway.extensions.cloud-apim.com/embedding-models', ['e']],
    ]);
  });

  test('an AI inference proxy serves no tools: they are an MCP server, an api of its own', () => {
    // a draft written when its backend could name a virtual server for …/mcp
    const b = normalizeDraft({ type: 'ai', backends: [{ kind: 'ai', ai: { providers: ['p'], mcpServer: 'srv' } }] }).backends[0];
    expect(b.ai).not.toHaveProperty('mcpServer');
    expect(backendPlugin(b).config.mcp_server_ref).toBeNull();
    expect(backendReferences(b).map((r) => r.type)).toEqual(['ai-gateway.extensions.cloud-apim.com/providers']);
  });

  test('an MCP server: its virtual server, nothing inline', () => {
    const b = normalizeDraft({ type: 'mcp', backends: [{ kind: 'mcp', mcp: { server: 'srv', tools: ['ignored'] } }] }).backends[0];
    expect(b.mcp).toEqual({ server: 'srv' });
    expect(backendPlugin(b)).toEqual({ plugin: BACKEND_PLUGINS.mcp, enabled: true, include: [], exclude: [], config: { server_ref: 'srv' } });
  });

  test('an event broker proxy: its channels, their connection, their options as strings', () => {
    const b = normalizeDraft({ type: 'events', backends: [{ kind: 'events', events: { channels: [{ name: 'orders', connection: 'redis', options: { stream: 'orders', max: 3 }, operations: ['subscribe', 'nope'] }] } }] }).backends[0];
    expect(backendPlugin(b).config.channels).toEqual([
      { name: 'orders', description: '', enabled: true, operations: ['subscribe'], ref: 'redis', options: { stream: 'orders', max: '3' }, allowed_overrides: ['take', 'drop', 'duration', 'format', 'heartbeat'], allowed_topics: [], include_headers: true, include_query: true },
    ]);
  });
});

describe('the projection', () => {
  const d = defaultDraft({ type: 'mcp', domain: 'tools.oto.tools' });
  d.backends[0].mcp.server = 'srv';
  d.flows[0].plugins = [{ plugin: 'cp:otoroshi.next.plugins.Cors', enabled: true, include: [], exclude: [], config: {} }];
  const entity = buildOtoroshiApi({ api, draft: d });

  test('its route calls a flow of its own: the flow of the resource, then the plugin; an HTTP backend never called', () => {
    const route = entity.routes[0];
    expect(route.flow_ref).toBe(`default_flow__${d.backends[0].id}`);
    const flow = entity.flows.find((f) => f.id === route.flow_ref);
    expect(flow.plugins.map((p) => p.plugin)).toEqual(['cp:otoroshi.next.plugins.Cors', BACKEND_PLUGINS.mcp, 'cp:otoroshi.next.plugins.OtoroshiHeadersIn']);
    expect(entity.backends[0].backend.targets.map((t) => t.hostname)).toEqual(['request.otoroshi.io']);
    expect(entity.clients_backend_config[0].client).toMatchObject({ retries: 1, global_timeout: 600000 });
  });

  test('what the gateway holds compares to what the product wrote: the plugin changed is a drift', () => {
    expect(diff(comparableApi(entity), comparableApi(structuredClone(entity)))).toEqual([]);
    const changed = structuredClone(entity);
    changed.flows[1].plugins[1].config.server_ref = 'other';
    expect(diff(comparableApi(entity), comparableApi(changed)).length).toBeGreaterThan(0);
  });
});
