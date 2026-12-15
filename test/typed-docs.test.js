// What the portal says of the apis of the extensions, without the gateway: where they answer, the
// OpenAPI of an AI inference proxy, the AsyncAPI of an event broker proxy.

import { describe, expect, test } from 'bun:test';
import { defaultDraft } from '../server/domain/model.js';
import { aiOpenapi, eventsAsyncapi, typedEndpoints } from '../server/domain/typed-docs.js';

const api = { name: 'Typed', version: '2.0.0', description: 'what it is' };
const BASE = 'https://typed.example.com/v1';

describe('the documents of the apis of the extensions', () => {
  test('where they answer: the base url, then the path of their resources', () => {
    const d = defaultDraft({ type: 'mcp' });
    expect(typedEndpoints(d, BASE)).toEqual([{ kind: 'mcp', name: 'MCP endpoint', url: `${BASE}/mcp`, backend: 'default' }]);
    d.resources[0].enabled = false;
    expect(typedEndpoints(d, BASE)).toEqual([]);
  });

  test('an AI inference proxy: the endpoints of the kinds of models it serves, on its base url', () => {
    const d = defaultDraft({ type: 'ai' });
    d.backends[0].ai.providers = ['p'];
    const spec = aiOpenapi(d, api, BASE);
    expect(spec.servers).toEqual([{ url: BASE, description: 'Otoroshi gateway' }]);
    // the text formats of the providers, and the discovery
    expect(Object.keys(spec.paths)).toEqual(['/chat/completions', '/responses', '/messages', '/messages/count_tokens', '/models', '/providers', '/model-capabilities']);
    expect(spec.tags.map((t) => t.name)).toEqual(['Text', 'Discovery']);
    // the endpoints of the other models, of its presets, of its tools
    d.backends[0].ai.embeddingModels = ['e'];
    d.backends[0].ai.imageModels = ['i'];
    d.backends[0].ai.mcpServer = 'srv';
    const more = Object.keys(aiOpenapi(d, api, BASE).paths);
    expect(more).toEqual(expect.arrayContaining(['/embeddings', '/images/generations', '/images/edits', '/mcp']));
    expect(more).not.toContain('/audio/speech');
    expect(aiOpenapi(d, api, BASE).paths['/images/edits'].post.requestBody.content['multipart/form-data']).toBeTruthy();
    expect(spec.info).toMatchObject({ title: 'Typed', version: '2.0.0' });
  });

  test('an event broker proxy: a channel per channel, its operations from the side of the gateway', () => {
    const d = defaultDraft({ type: 'events' });
    d.backends[0].events.channels = [
      { name: 'orders', description: 'the orders', enabled: true, operations: ['publish', 'subscribe', 'request'], connection: 'c', options: {}, allowedTopics: [] },
      { name: 'off', description: '', enabled: false, operations: ['publish'], connection: 'c', options: {}, allowedTopics: [] },
    ];
    const spec = eventsAsyncapi(d, api, BASE);
    expect(spec.servers.gateway).toMatchObject({ host: 'typed.example.com', protocol: 'https' });
    expect(Object.fromEntries(Object.entries(spec.channels).map(([k, c]) => [k, c.address]))).toEqual({ orders: '/v1/channels/orders/events', orders_request: '/v1/channels/orders/request' });
    expect(Object.fromEntries(Object.entries(spec.operations).map(([k, o]) => [k, o.action]))).toEqual({ 'orders.publish': 'receive', 'orders.subscribe': 'send', 'orders.request': 'receive' });
  });
});
