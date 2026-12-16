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
      ['/chat/completions', '/responses', '/open-responses', '/oai-responses', '/messages', '/messages/count_tokens', '/embeddings', '/images/generations', '/images/edits', '/audio/speech', '/audio/transcriptions', '/audio/translations', '/moderations', '/ocr', '/systemone', '/decisions', '/models', '/contexts', '/providers', '/model-capabilities'].sort()
    );
    expect(spec.tags.map((t) => t.name)).toEqual(['Text', 'Embeddings', 'Images', 'Audio', 'Moderation', 'Documents', 'Decisions', 'Discovery']);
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
    expect(spec.servers.http).toMatchObject({ host: 'typed.example.com', protocol: 'https' });
    expect(spec.servers.websocket).toMatchObject({ host: 'typed.example.com', protocol: 'wss' });
    expect(Object.fromEntries(Object.entries(spec.channels).map(([k, c]) => [k, c.address]))).toEqual({
      orders: '/v1/channels/orders/events',
      orders_ws: '/v1/channels/orders/ws',
      orders_request: '/v1/channels/orders/request',
    });
    expect(Object.fromEntries(Object.entries(spec.operations).map(([k, o]) => [k, o.action]))).toEqual({
      'orders.publish': 'receive',
      'orders.consume': 'send',
      'orders.consume.sse': 'send',
      'orders.websocket.publish': 'receive',
      'orders.websocket.subscribe': 'send',
      'orders.request': 'receive',
    });
    // how: the http method, the stream options the plugin reads, the side of a websocket, the reply
    expect(spec.operations['orders.publish'].bindings.http.method).toBe('POST');
    expect(Object.keys(spec.operations['orders.consume'].bindings.http.query.properties)).toEqual(['take', 'drop', 'duration', 'format', 'heartbeat'].map((k) => `x-ca-event-broker-opts-${k}`));
    expect(spec.operations['orders.consume.sse'].description).toContain('text/event-stream');
    expect(spec.channels.orders_ws.bindings.ws.query.properties.mode.enum).toEqual(['publish', 'subscribe']);
    expect(spec.operations['orders.request'].reply.channel.$ref).toBe('#/channels/orders_request');
    // a batch is published too; without a document of its producer, its events are the CloudEvent alone
    expect(Object.keys(spec.channels.orders.messages)).toEqual(['cloudevent', 'batch']);
    expect(spec.components.messages.batch.contentType).toBe('application/cloudevents-batch+json');
  });

  test('the events of the channels, from the AsyncAPI of its producer: its messages only, matched by name, address or topic', () => {
    const d = defaultDraft({ type: 'events' });
    d.backends[0].events.channels = [
      { name: 'orders', description: '', enabled: true, operations: ['publish', 'subscribe'], connection: 'c', options: { topic: 'shop.orders' }, allowedTopics: [] },
      { name: 'stock', description: '', enabled: true, operations: ['subscribe'], connection: 'c', options: {}, allowedTopics: [] },
    ];
    // an AsyncAPI 3 of the topics of the broker: its servers and its addresses are the broker's
    const own = {
      asyncapi: '3.0.0',
      info: { title: 'Shop', version: '1', description: 'the events of the shop' },
      servers: { kafka: { host: 'broker.internal:9092', protocol: 'kafka' } },
      channels: {
        shopOrders: { address: 'shop.orders', messages: { OrderCreated: { $ref: '#/components/messages/OrderCreated' } } },
        elsewhere: { address: 'other.topic', messages: { Other: { payload: { type: 'string' } } } },
      },
      components: {
        messages: { OrderCreated: { name: 'order.created', summary: 'an order was made', contentType: 'application/json', payload: { $ref: '#/components/schemas/Order' }, examples: [{ payload: { id: 42 } }] } },
        schemas: { Order: { type: 'object', properties: { id: { type: 'integer' } } } },
      },
    };
    const spec = eventsAsyncapi(d, api, BASE, own);
    // the servers, the addresses, the operations: the gateway's; the broker stays private
    expect(JSON.stringify(spec)).not.toContain('broker.internal');
    expect(spec.channels.orders.address).toBe('/v1/channels/orders/events');
    expect(Object.keys(spec.channels.orders.messages)).toEqual(['order.created', 'batch']);
    expect(Object.keys(spec.channels.orders_ws.messages)).toEqual(['order.created']);
    const event = spec.components.messages['orders.order.created'];
    expect(event).toMatchObject({ name: 'order.created', summary: 'an order was made', contentType: 'application/cloudevents+json' });
    // its payload, the data of the CloudEvent the gateway carries
    expect(event.payload.properties.data).toEqual({ type: 'object', properties: { id: { type: 'integer' } } });
    expect(event.payload.properties.datacontenttype.const).toBe('application/json');
    expect(event.examples[0].payload).toMatchObject({ specversion: '1.0', type: 'order.created', data: { id: 42 } });
    expect(spec.components.schemas.Order).toBeTruthy();
    expect(spec.info.description).toContain('the events of the shop');
    // a channel of the gateway the document does not describe: the CloudEvent alone
    expect(Object.keys(spec.channels.stock.messages)).toEqual(['cloudevent']);
    // an AsyncAPI 2, matched by the name of its channel
    const v2 = { asyncapi: '2.6.0', info: { title: 'x', version: '1' }, channels: { stock: { subscribe: { message: { oneOf: [{ name: 'stock.low', payload: { type: 'object' } }, { name: 'stock.out' }] } } } } };
    expect(Object.keys(eventsAsyncapi(d, api, BASE, v2).channels.stock.messages)).toEqual(['stock.low', 'stock.out']);
  });
});
