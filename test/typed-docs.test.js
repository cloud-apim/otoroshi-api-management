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

  test('an AI inference proxy: every endpoint of its plugin, on its base url; the ones without their models said', () => {
    const d = defaultDraft({ type: 'ai' });
    d.backends[0].ai.providers = ['p'];
    const spec = aiOpenapi(d, api, BASE);
    expect(spec.servers).toEqual([{ url: BASE, description: 'Otoroshi gateway' }]);
    expect(Object.keys(spec.paths).sort()).toEqual(
      ['/chat/completions', '/responses', '/open-responses', '/oai-responses', '/messages', '/messages/count_tokens', '/embeddings', '/images/generations', '/images/edits', '/audio/speech', '/audio/transcriptions', '/audio/translations', '/moderations', '/ocr', '/systemone', '/decisions', '/mcp', '/models', '/contexts', '/providers', '/model-capabilities'].sort()
    );
    expect(spec.tags.map((t) => t.name)).toEqual(['Text', 'Embeddings', 'Images', 'Audio', 'Moderation', 'Documents', 'Decisions', 'Tools', 'Discovery']);
    // the providers serve the text formats; no embedding model yet: said
    expect(spec.paths['/chat/completions'].post.description).not.toContain('answers 404');
    expect(spec.paths['/embeddings'].post.description).toContain('This API has no embedding model yet');
    d.backends[0].ai.embeddingModels = ['e'];
    expect(aiOpenapi(d, api, BASE).paths['/embeddings'].post.description).not.toContain('answers 404');
    // multipart where the plugin takes files, both bodies for the OCR
    expect(Object.keys(spec.paths['/images/edits'].post.requestBody.content)).toEqual(['multipart/form-data']);
    expect(Object.keys(spec.paths['/ocr'].post.requestBody.content)).toEqual(['application/json', 'multipart/form-data']);
    expect(spec.paths['/models'].get.parameters.map((p) => p.name)).toEqual(['enriched', 'kind', 'endpoint', 'has_cost', 'raw']);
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
