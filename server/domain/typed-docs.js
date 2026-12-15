// What the portal says of an api whose backends are plugins of an extension of the gateway, when its
// producer wrote no specification of their own: the OpenAPI of the OpenAI-compatible API of an AI
// inference proxy, the AsyncAPI of the channels of an event broker proxy — both made from what its
// backends serve —, and where each one answers. Pure.

const join = (base, path) => `${String(base).replace(/\/$/, '')}${path === '/' ? '' : path}`;

// where the backends that are plugins answer: the base url of the api, then the path of their resources
export function typedEndpoints(draft, baseUrl) {
  const typed = new Map(draft.backends.filter((b) => b.kind && b.kind !== 'http').map((b) => [b.id, b]));
  return draft.resources
    .filter((r) => r.enabled !== false && typed.has(r.backendId))
    .map((r) => {
      const b = typed.get(r.backendId);
      return {
        kind: b.kind,
        name: r.name,
        url: join(baseUrl, r.path || '/'),
        backend: b.name,
        ...(b.kind === 'events' ? { channels: b.events.channels.filter((c) => c.enabled).map((c) => ({ name: c.name, description: c.description, operations: c.operations })) } : {}),
      };
    });
}

const json = (schema, example) => ({ content: { 'application/json': { schema, ...(example ? { example } : {}) } } });
const multipart = (properties, required) => ({ content: { 'multipart/form-data': { schema: { type: 'object', required, properties } } } });
const MODEL = { type: 'string', description: 'the model: <provider>/<model> picks a provider of the API and one of its models; without it, the default model of the first provider (GET /models lists the ids to send)' };
const FILE = { type: 'string', format: 'binary' };
const ANY = { description: 'see the API of OpenAI', type: 'object' };
const ok = (description, schema = ANY, type = 'application/json') => ({ 200: { description, content: { [type]: { schema } } } });

// the groups of the endpoints, as the AI Studio of the LLM extension tells them
const GROUPS = [
  { name: 'Text', description: 'Three formats for the same models: pick the one your SDK or your agent speaks.' },
  { name: 'Embeddings', description: 'Vectors for search and retrieval.' },
  { name: 'Images', description: 'Draw and edit images.' },
  { name: 'Audio', description: 'Speak, transcribe and translate.' },
  { name: 'Moderation', description: 'Rate a content before it reaches a model or a user.' },
  { name: 'Documents', description: 'Read scans and PDF documents.' },
  { name: 'Decisions', description: 'Typed questions about a state, answered with probabilities.' },
  { name: 'Tools', description: 'The tools of the API, for MCP clients.' },
  { name: 'Discovery', description: 'What the API can be asked for.' },
];

const MESSAGES = { type: 'array', items: { type: 'object', required: ['role', 'content'], properties: { role: { type: 'string', enum: ['system', 'user', 'assistant', 'tool'] }, content: { description: 'a text, or content parts: text, images, audio, files' } } } };
const QUESTION = 'What is the meaning of life?';

// every endpoint of the OpenAI-compatible plugin (OpenAiCompatApi), with what it needs from the backend
const ENDPOINTS = [
  { path: '/chat/completions', method: 'post', tag: 'Text', needs: 'providers', title: 'Chat completions', summary: 'The OpenAI chat format: messages in, an answer out. What most SDKs, frameworks and agents speak.', features: ['Streaming with "stream": true, as server-sent events', 'Tool calling and structured outputs, with the models that support them', 'Images, audio and PDF documents in the messages, as content parts', 'A preset of the API applied with the "context" field', 'Every provider answers it: the gateway translates for the ones with an API of their own'], body: json({ type: 'object', required: ['messages'], properties: { model: MODEL, messages: MESSAGES, stream: { type: 'boolean' }, temperature: { type: 'number' }, max_tokens: { type: 'integer' }, tools: { type: 'array', items: { type: 'object' } }, response_format: { type: 'object' }, context: { type: 'string', description: 'a preset of the API' } } }, { messages: [{ role: 'user', content: QUESTION }] }) },
  { path: '/responses', method: 'post', tag: 'Text', needs: 'providers', title: 'Responses', summary: 'The newer OpenAI format, with an input and instructions instead of messages.', features: ['An input as a plain text, a list of messages, or content mixing text, images and files', 'Streaming with the events of the Responses API', 'Function calls and their outputs', 'Also served on /open-responses, following the Open Responses specification'], body: json({ type: 'object', required: ['input'], properties: { model: MODEL, input: { description: 'a text, a list of messages, or content parts' }, instructions: { type: 'string' }, stream: { type: 'boolean' } } }, { input: QUESTION }) },
  { path: '/messages', method: 'post', tag: 'Text', needs: 'providers', title: 'Messages', summary: 'The Anthropic format, for the Anthropic SDKs and Claude Code: any model of the API answers it.', features: ['Streaming with the Anthropic events', 'Tools, system prompt and thinking, translated for the model that answers', 'Claude Code running on the models of the API'], body: json({ type: 'object', required: ['messages', 'max_tokens'], properties: { model: MODEL, messages: MESSAGES, system: { type: 'string' }, max_tokens: { type: 'integer' }, stream: { type: 'boolean' } } }, { max_tokens: 1024, messages: [{ role: 'user', content: QUESTION }] }) },
  { path: '/messages/count_tokens', method: 'post', tag: 'Text', needs: 'providers', title: 'Count tokens', summary: 'How many tokens a request of the Anthropic format takes, before sending it.', features: [], body: json({ type: 'object', required: ['messages'], properties: { model: MODEL, messages: MESSAGES, system: { type: 'string' } } }, { messages: [{ role: 'user', content: QUESTION }] }) },
  { path: '/embeddings', method: 'post', tag: 'Embeddings', needs: 'embeddingModels', title: 'Embeddings', summary: 'Turns texts into vectors, to search, cluster and retrieve them.', features: ['One text, or a list of texts embedded in a single call'], body: json({ type: 'object', required: ['input'], properties: { model: MODEL, input: { description: 'a text, or a list of texts' }, encoding_format: { type: 'string', enum: ['float', 'base64'] } } }, { input: ['The quick brown fox', 'jumps over the lazy dog'] }) },
  { path: '/images/generations', method: 'post', tag: 'Images', needs: 'imageModels', title: 'Image generation', summary: 'Draws images from a prompt.', features: ['Number of images, size, quality and response format, as in the OpenAI images API'], body: json({ type: 'object', required: ['prompt'], properties: { model: MODEL, prompt: { type: 'string' }, n: { type: 'integer' }, size: { type: 'string' }, quality: { type: 'string' }, response_format: { type: 'string', enum: ['url', 'b64_json'] } } }, { prompt: 'A lighthouse at dawn, in watercolor' }) },
  { path: '/images/edits', method: 'post', tag: 'Images', needs: 'imageModels', title: 'Image edition', summary: 'Changes an image you send, following a prompt.', features: ['The image is uploaded as multipart/form-data'], body: multipart({ image: FILE, prompt: { type: 'string' }, model: MODEL, mask: FILE, n: { type: 'integer' }, size: { type: 'string' } }, ['image', 'prompt']) },
  { path: '/audio/speech', method: 'post', tag: 'Audio', needs: 'audioModels', title: 'Speech', summary: 'Reads a text out loud: the answer is the audio file.', features: ['The voice of the connection, or the one the request names with "voice"', 'The audio format is an option of the request, "response_format"'], body: json({ type: 'object', required: ['input'], properties: { model: MODEL, input: { type: 'string' }, voice: { type: 'string' }, response_format: { type: 'string' } } }, { input: 'Hello, and welcome!' }), response: ok('The audio', FILE, 'application/octet-stream') },
  { path: '/audio/transcriptions', method: 'post', tag: 'Audio', needs: 'audioModels', title: 'Transcription', summary: 'Writes down what an audio file says.', features: ['The audio file is uploaded as multipart/form-data'], body: multipart({ file: FILE, model: MODEL, language: { type: 'string' }, response_format: { type: 'string' } }, ['file']) },
  { path: '/audio/translations', method: 'post', tag: 'Audio', needs: 'audioModels', title: 'Translation', summary: 'Writes down in English what an audio file says in another language.', features: ['The audio file is uploaded as multipart/form-data'], body: multipart({ file: FILE, model: MODEL, response_format: { type: 'string' } }, ['file']) },
  { path: '/moderations', method: 'post', tag: 'Moderation', needs: 'moderationModels', title: 'Moderation', summary: 'Rates a content against the categories of a moderation model.', features: ['A flag and a score for each category'], body: json({ type: 'object', required: ['input'], properties: { model: MODEL, input: { description: 'a text, or a list of texts' } } }, { input: 'Some text to check' }) },
  { path: '/ocr', method: 'post', tag: 'Documents', needs: 'ocrModels', title: 'OCR', summary: 'Extracts the text of a PDF or of a picture of a document, page by page.', features: ['A document named by its URL in a JSON body', 'Or a file uploaded as multipart/form-data', 'The whole text, and the markdown of each page'], body: json({ type: 'object', required: ['document'], properties: { model: MODEL, document: { type: 'object', properties: { type: { type: 'string', enum: ['document_url', 'image_url'] }, document_url: { type: 'string' }, image_url: { type: 'string' } } } } }, { document: { type: 'document_url', document_url: 'https://example.com/invoice.pdf' } }) },
  { path: '/systemone', method: 'post', tag: 'Decisions', needs: 'decisionModels', title: 'Decisions', summary: 'The System One format: closed questions about a state, each answered with the probability of its outcomes.', features: ['Yes or no questions (noul), choices among options (choice) and scores on a scale (score)', 'Several questions about the same state in one call', 'A confidence with every choice and every score', 'The path the TypeSafe SDKs call'], body: json({ type: 'object', properties: { model: MODEL } }) },
  { path: '/decisions', method: 'post', tag: 'Decisions', needs: 'decisionModels', title: 'Decisions (OpenAI)', summary: 'The decisions format of OpenAI, for the same decision models: ask them from the OpenAI SDKs.', features: ['Predicates, choices among typed values and scores on labelled levels', 'The answers in the order of the questions, a refusal for one a model would not answer', 'Text or user messages as input, with pictures for the decision models that look at them'], body: json({ type: 'object', properties: { model: MODEL, input: {} } }) },
  { path: '/mcp', method: 'post', tag: 'Tools', needs: 'mcpServer', title: 'MCP server', summary: 'The tools of the API for MCP clients, over Streamable HTTP, with the same API keys as the models.', features: ['Tools, resources and prompts of its MCP virtual server', 'A tool call counts for the owner of the key, like a model call'], body: json({ type: 'object', required: ['jsonrpc', 'method'], properties: { jsonrpc: { type: 'string', const: '2.0' }, id: {}, method: { type: 'string' }, params: { type: 'object' } } }, { jsonrpc: '2.0', id: 1, method: 'tools/list' }) },
  { path: '/models', method: 'get', tag: 'Discovery', title: 'Models', summary: 'The models of the providers of the API, with the ids to send.', features: ['?enriched=true adds what each model can do, its limits and its prices', '?kind= keeps one type of model: text, image, audio, embedding, moderation, ocr, video, decision', '?endpoint= keeps the models served on one endpoint, chat_completions or responses for instance', '?has_cost=true keeps the models whose calls are priced'], params: ['enriched', 'kind', 'endpoint', 'has_cost'], response: ok('The models', { type: 'object', properties: { object: { type: 'string', const: 'list' }, data: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, object: { type: 'string' }, owned_by: { type: 'string' } } } } } }) },
  { path: '/contexts', method: 'get', tag: 'Discovery', needs: 'contexts', title: 'Presets', summary: 'The presets of the API: a request applies one by naming it, or its id, in its "context" field.', features: [] },
  { path: '/providers', method: 'get', tag: 'Discovery', title: 'Provider catalog', summary: 'Every kind of provider the gateway can talk to, with what each one can do.', features: ['?capabilities=image,text keeps the providers able to do all of them'], params: ['capabilities'] },
  { path: '/model-capabilities', method: 'get', tag: 'Discovery', title: 'Model capabilities', summary: 'The catalog of the providers the other way round: the providers of each type of model.', features: [] },
];

// the OpenAI-compatible API of an AI inference proxy: every endpoint of its plugin the models of its
// backends serve, grouped as the AI Studio of the LLM extension groups them
export function aiOpenapi(draft, api, baseUrl) {
  const ai = draft.backends.filter((b) => b.kind === 'ai').map((b) => b.ai);
  const has = (field) => ai.some((c) => (Array.isArray(c[field]) ? c[field].length : !!c[field]));
  const served = ENDPOINTS.filter((e) => !e.needs || has(e.needs));
  const paths = {};
  for (const e of served) {
    const description = [e.summary, ...(e.features.length ? ['', ...e.features.map((f) => `- ${f}`)] : [])].join('\n');
    paths[e.path] = {
      ...(paths[e.path] || {}),
      [e.method]: {
        tags: [e.tag],
        summary: e.title,
        description,
        ...(e.params ? { parameters: e.params.map((name) => ({ name, in: 'query', required: false, schema: { type: 'string' } })) } : {}),
        ...(e.body ? { requestBody: { required: true, ...e.body } } : {}),
        responses: e.response || ok('The answer'),
      },
    };
  }
  const used = new Set(served.map((e) => e.tag));
  const servers = typedEndpoints(draft, baseUrl)
    .filter((e) => e.kind === 'ai')
    .map((e) => ({ url: e.url, description: 'Otoroshi gateway' }));
  return {
    openapi: '3.1.0',
    info: {
      title: api.name,
      version: api.version,
      description: `${api.description ? `${api.description}\n\n` : ''}An OpenAI-compatible API: point an OpenAI client — or an Anthropic one on /messages — at its base url, with the API key of your subscription.`,
    },
    servers: servers.length ? servers : [{ url: baseUrl, description: 'Otoroshi gateway' }],
    tags: GROUPS.filter((g) => used.has(g.name)),
    paths,
  };
}

// the channels of an event broker proxy, as the gateway serves them: published, consumed (ndjson, or
// Server-Sent Events), over a websocket, in request-reply
export function eventsAsyncapi(draft, api, baseUrl) {
  const base = new URL(baseUrl);
  const endpoints = typedEndpoints(draft, baseUrl).filter((e) => e.kind === 'events');
  const channels = {};
  const operations = {};
  const message = { $ref: '#/components/messages/cloudevent' };
  for (const e of endpoints) {
    const prefix = new URL(e.url).pathname.replace(/\/$/, '');
    for (const c of e.channels) {
      channels[c.name] = { address: `${prefix}/channels/${c.name}/events`, title: c.name, description: c.description || undefined, messages: { cloudevent: message } };
      if (c.operations.includes('publish'))
        operations[`${c.name}.publish`] = { action: 'receive', channel: { $ref: `#/channels/${c.name}` }, summary: `Publish to ${c.name}: POST the events, as CloudEvents or as their data alone`, messages: [{ $ref: `#/channels/${c.name}/messages/cloudevent` }] };
      if (c.operations.includes('subscribe'))
        operations[`${c.name}.subscribe`] = { action: 'send', channel: { $ref: `#/channels/${c.name}` }, summary: `Consume ${c.name}: GET the events as they come, as ndjson, or as Server-Sent Events (Accept: text/event-stream)`, messages: [{ $ref: `#/channels/${c.name}/messages/cloudevent` }] };
      if (c.operations.includes('request')) {
        channels[`${c.name}_request`] = { address: `${prefix}/channels/${c.name}/request`, title: `${c.name} (request-reply)`, messages: { cloudevent: message } };
        operations[`${c.name}.request`] = { action: 'receive', channel: { $ref: `#/channels/${c.name}_request` }, summary: `Request ${c.name}: POST an event, the reply is the answer`, messages: [{ $ref: `#/channels/${c.name}_request/messages/cloudevent` }] };
      }
    }
  }
  return {
    asyncapi: '3.0.0',
    info: {
      title: api.name,
      version: api.version,
      description: `${api.description ? `${api.description}\n\n` : ''}Channels of event brokers over HTTP, with the API key of your subscription.`,
    },
    servers: { gateway: { host: base.host, protocol: base.protocol.replace(':', ''), description: 'Otoroshi gateway' } },
    channels,
    operations,
    components: {
      messages: {
        cloudevent: {
          name: 'cloudevent',
          title: 'CloudEvent',
          contentType: 'application/cloudevents+json',
          summary: 'An event as a CloudEvent: its data, its type, its source — a body of another type is the data of a new event',
          payload: { type: 'object', required: ['specversion', 'id', 'source', 'type'], properties: { specversion: { type: 'string', const: '1.0' }, id: { type: 'string' }, source: { type: 'string' }, type: { type: 'string' }, datacontenttype: { type: 'string' }, time: { type: 'string', format: 'date-time' }, data: {} } },
          examples: [{ payload: { specversion: '1.0', id: '1', source: '/shop', type: 'order.created', datacontenttype: 'application/json', data: { order: 42 } } }],
        },
      },
    },
  };
}
