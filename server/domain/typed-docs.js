// What the portal says of an api whose backends are plugins of an extension of the gateway, when its
// producer wrote no specification of their own: the OpenAPI of the OpenAI-compatible API of an AI
// inference proxy, the AsyncAPI of the channels of an event broker proxy — both made from what its
// backends serve —, and where each one answers. Pure.

import { producerChannelOf } from '../../web/shared/asyncapi.js';
export { producerChannelOf, unmatchedProducerChannels } from '../../web/shared/asyncapi.js';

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
const MODEL = { type: 'string', description: 'The model. `<provider>/<model>` (or `<provider id>###<model>`) picks a provider of the API and one of its models; without a provider, the first one of the API answers, with its default model when `model` is left out. GET /models lists the ids to send.' };
const FILE = { type: 'string', format: 'binary' };
const STR = { type: 'string' };
const INT = { type: 'integer' };
const NUM = { type: 'number' };
const BOOL = { type: 'boolean' };
const OBJ = { type: 'object' };
const arr = (items) => ({ type: 'array', items });
const obj = (properties, required) => ({ type: 'object', properties, ...(required ? { required } : {}) });
const ERROR = obj({ error: { description: 'the error: a code, or an object with its message' }, error_description: STR });
// the answers of an endpoint: what it returns, and the errors of the gateway and of the providers
const answers = (description, schema, type = 'application/json', stream = false) => ({
  200: { description, content: { [type]: { schema }, ...(stream ? { 'text/event-stream': { schema: { type: 'string', description: 'with "stream": true, the answer as server-sent events' } } } : {}) } },
  400: { description: 'A request the model or the gateway refuses — a budget exceeded among them', content: { 'application/json': { schema: ERROR } } },
  401: { description: 'No credential, or not one of a subscription to this API', content: { 'application/json': { schema: ERROR } } },
  404: { description: 'No model of this kind on this API, or an unknown path', content: { 'application/json': { schema: ERROR } } },
  429: { description: 'The quotas of the plan, or the rate limit of the provider', content: { 'application/json': { schema: ERROR } } },
});
const STREAM_PARAMS = [
  { name: 'stream', in: 'query', required: false, schema: BOOL, description: 'streams the answer, as "stream": true does' },
  { name: 'x-stream', in: 'header', required: false, schema: BOOL, description: 'streams the answer, as "stream": true does' },
];
const query = (name, description, schema = STR) => ({ name, in: 'query', required: false, schema, description });

// a message of the chat format: a text, or parts mixing text, images, audio and files
const CONTENT = { description: 'a text, or parts: { "type": "text", "text" }, { "type": "image_url", "image_url": { "url" } }, { "type": "input_audio", … }, { "type": "file", "file": { "filename", "file_data" | "file_url" } }', oneOf: [STR, arr(OBJ)] };
const CHAT_MESSAGE = obj({ role: { type: 'string', enum: ['system', 'developer', 'user', 'assistant', 'tool'] }, content: CONTENT, name: STR, tool_calls: arr(OBJ), tool_call_id: STR, reasoning_details: { ...arr(OBJ), description: 'the reasoning of the model, sent back as received to keep its thought across turns' } }, ['role']);
const USAGE = obj({ prompt_tokens: INT, completion_tokens: INT, total_tokens: INT, completion_tokens_details: obj({ reasoning_tokens: INT }), prompt_tokens_details: obj({ cached_tokens: INT }) });
const QUESTION = 'What is the meaning of life?';
const STATE = 'The checkout has been failing for every customer for the last hour.';

// the groups of the endpoints, as the AI Studio of the LLM extension tells them
const GROUPS = [
  { name: 'Text', description: 'Three formats for the same models: pick the one your SDK or your agent speaks.' },
  { name: 'Embeddings', description: 'Vectors for search and retrieval.' },
  { name: 'Images', description: 'Draw and edit images.' },
  { name: 'Audio', description: 'Speak, transcribe and translate.' },
  { name: 'Moderation', description: 'Rate a content before it reaches a model or a user.' },
  { name: 'Documents', description: 'Read scans and PDF documents.' },
  { name: 'Decisions', description: 'Typed questions about a state, answered with probabilities.' },
  { name: 'Discovery', description: 'What the API can be asked for.' },
];

const RESPONSES_BODY = json(
  obj({ model: MODEL, input: { description: 'a text, a list of messages, or content mixing text, images and files', oneOf: [STR, arr(OBJ)] }, instructions: STR, stream: BOOL, temperature: NUM, top_p: NUM, max_output_tokens: INT, tools: arr(OBJ), tool_choice: {}, previous_response_id: STR, reasoning: obj({ effort: { type: 'string', enum: ['minimal', 'low', 'medium', 'high'] } }), text: obj({ format: OBJ }), metadata: OBJ, user: STR }, ['input']),
  { input: QUESTION }
);
const RESPONSE = obj({ id: STR, object: { type: 'string', const: 'response' }, created_at: INT, model: STR, status: STR, output: arr(OBJ), output_text: STR, usage: obj({ input_tokens: INT, output_tokens: INT, total_tokens: INT }) });

// every endpoint of the OpenAI-compatible plugin (OpenAiCompatApi), with the models of the backend it needs
const ENDPOINTS = [
  {
    path: '/chat/completions', method: 'post', tag: 'Text', needs: 'providers', title: 'Chat completions',
    summary: 'The OpenAI chat format: messages in, an answer out. What most SDKs, frameworks and agents speak.',
    features: ['Streaming with "stream": true (or ?stream=true, or the x-stream header), as server-sent events', 'Tool calling and structured outputs, with the models that support them', 'Images, audio and PDF documents in the messages, as content parts', 'The reasoning of the model in "reasoning" and "reasoning_details", to send back as received', 'A preset of the API applied with the "context" field', 'Every provider answers it: the gateway translates for the ones with an API of their own'],
    params: STREAM_PARAMS,
    body: json(
      obj({ model: MODEL, messages: arr(CHAT_MESSAGE), stream: BOOL, stream_options: obj({ include_usage: BOOL }), temperature: NUM, top_p: NUM, n: INT, stop: { oneOf: [STR, arr(STR)] }, max_tokens: INT, max_completion_tokens: INT, presence_penalty: NUM, frequency_penalty: NUM, logit_bias: OBJ, logprobs: BOOL, top_logprobs: INT, seed: INT, user: STR, tools: arr(obj({ type: { type: 'string', const: 'function' }, function: obj({ name: STR, description: STR, parameters: OBJ, strict: BOOL }) })), tool_choice: {}, parallel_tool_calls: BOOL, response_format: obj({ type: { type: 'string', enum: ['text', 'json_object', 'json_schema'] }, json_schema: OBJ }), reasoning_effort: { type: 'string', enum: ['minimal', 'low', 'medium', 'high'] }, context: { ...STR, description: 'a preset of the API (GET /contexts), applied to the request' }, provider: { ...STR, description: 'the id of a provider of the API, in place of a prefix of the model' } }, ['messages']),
      { messages: [{ role: 'user', content: QUESTION }] }
    ),
    response: answers('The completion', obj({ id: STR, object: { type: 'string', const: 'chat.completion' }, created: INT, model: STR, choices: arr(obj({ index: INT, message: obj({ role: STR, content: STR, reasoning: STR, reasoning_details: arr(OBJ), tool_calls: arr(OBJ) }), finish_reason: STR })), usage: USAGE }), 'application/json', true),
  },
  { path: '/responses', method: 'post', tag: 'Text', needs: 'providers', title: 'Responses', summary: 'The newer OpenAI format, with an input and instructions instead of messages.', features: ['An input as a plain text, a list of messages, or content mixing text, images and files', 'Streaming with the events of the Responses API', 'Function calls and their outputs', 'The Open Responses proxy in place of the OpenAI one when the API is set so'], params: STREAM_PARAMS, body: RESPONSES_BODY, response: answers('The response', RESPONSE, 'application/json', true) },
  { path: '/open-responses', method: 'post', tag: 'Text', needs: 'providers', title: 'Open Responses', summary: 'The Responses format following the Open Responses specification, always served this way.', features: ['The same request as /responses'], params: STREAM_PARAMS, body: RESPONSES_BODY, response: answers('The response', RESPONSE, 'application/json', true) },
  { path: '/oai-responses', method: 'post', tag: 'Text', needs: 'providers', title: 'OpenAI Responses', summary: 'The Responses format of OpenAI, always served this way.', features: ['The same request as /responses'], params: STREAM_PARAMS, body: RESPONSES_BODY, response: answers('The response', RESPONSE, 'application/json', true) },
  {
    path: '/messages', method: 'post', tag: 'Text', needs: 'providers', title: 'Messages',
    summary: 'The Anthropic format, for the Anthropic SDKs and Claude Code: any model of the API answers it.',
    features: ['Streaming with the Anthropic events', 'Tools, system prompt and thinking, translated for the model that answers', 'Claude Code running on the models of the API'],
    params: STREAM_PARAMS,
    body: json(obj({ model: MODEL, messages: arr(obj({ role: { type: 'string', enum: ['user', 'assistant'] }, content: { oneOf: [STR, arr(OBJ)] } }, ['role', 'content'])), system: { oneOf: [STR, arr(OBJ)] }, max_tokens: INT, temperature: NUM, top_p: NUM, top_k: INT, stop_sequences: arr(STR), stream: BOOL, tools: arr(OBJ), tool_choice: OBJ, thinking: obj({ type: STR, budget_tokens: INT }), metadata: OBJ }, ['messages', 'max_tokens']), { max_tokens: 1024, messages: [{ role: 'user', content: QUESTION }] }),
    response: answers('The message', obj({ id: STR, type: { type: 'string', const: 'message' }, role: STR, model: STR, content: arr(obj({ type: STR, text: STR })), stop_reason: STR, usage: obj({ input_tokens: INT, output_tokens: INT }) }), 'application/json', true),
  },
  { path: '/messages/count_tokens', method: 'post', tag: 'Text', needs: 'providers', title: 'Count tokens', summary: 'The input tokens of a request of the Anthropic format, before sending it.', features: ['Counted by the provider when it can, else measured or estimated as the API is set'], body: json(obj({ model: MODEL, messages: arr(OBJ), system: { oneOf: [STR, arr(OBJ)] }, tools: arr(OBJ) }, ['messages']), { messages: [{ role: 'user', content: QUESTION }] }), response: answers('The tokens', obj({ input_tokens: INT })) },
  { path: '/embeddings', method: 'post', tag: 'Embeddings', needs: 'embeddingModels', title: 'Embeddings', summary: 'Turns texts into vectors, to search, cluster and retrieve them.', features: ['One text, or a list of texts embedded in a single call'], body: json(obj({ model: MODEL, input: { oneOf: [STR, arr(STR)] }, encoding_format: { type: 'string', enum: ['float', 'base64'] }, dimensions: INT, user: STR }, ['input']), { input: 'The quick brown fox jumps over the lazy dog' }), response: answers('The embeddings', obj({ object: { type: 'string', const: 'list' }, model: STR, data: arr(obj({ object: STR, index: INT, embedding: arr(NUM) })), usage: obj({ prompt_tokens: INT, total_tokens: INT }) })) },
  { path: '/images/generations', method: 'post', tag: 'Images', needs: 'imageModels', title: 'Image generation', summary: 'Draws images from a prompt.', features: ['Number of images, size, quality, style and response format, as in the OpenAI images API', 'Decoded to the image itself when the API is set so'], body: json(obj({ model: MODEL, prompt: STR, n: INT, size: STR, quality: STR, style: STR, background: STR, output_format: STR, response_format: { type: 'string', enum: ['url', 'b64_json'] }, user: STR }, ['prompt']), { prompt: 'A white cat sitting on a windowsill', n: 1, size: '1024x1024' }), response: answers('The images', obj({ created: INT, data: arr(obj({ url: STR, b64_json: STR, revised_prompt: STR })) })) },
  { path: '/images/edits', method: 'post', tag: 'Images', needs: 'imageModels', title: 'Image edition', summary: 'Changes the images you send, following a prompt.', features: ['The picture as "image", or several as "image[]", uploaded as multipart/form-data', 'OpenAI compatible providers get it as is, OpenRouter as images of a chat message'], body: multipart({ image: FILE, 'image[]': arr(FILE), prompt: STR, model: MODEL, mask: FILE, n: INT, size: STR, quality: STR, response_format: STR }, ['prompt']), response: answers('The images', obj({ created: INT, data: arr(obj({ url: STR, b64_json: STR })) })) },
  { path: '/audio/speech', method: 'post', tag: 'Audio', needs: 'audioModels', title: 'Speech', summary: 'Reads a text out loud: the answer is the audio file.', features: ['The voice of the connection, or the one the request names with "voice"', 'The audio format is an option of the request, "response_format"'], body: json(obj({ model: MODEL, input: STR, voice: STR, instructions: STR, response_format: { type: 'string', enum: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'] }, speed: NUM }, ['input']), { input: 'Hello, how are you?', voice: 'alloy' }), response: answers('The audio', FILE, 'audio/mpeg') },
  { path: '/audio/transcriptions', method: 'post', tag: 'Audio', needs: 'audioModels', title: 'Transcription', summary: 'Writes down what an audio file says.', features: ['The audio file is uploaded as multipart/form-data, up to the upload limit of the API'], body: multipart({ file: FILE, model: MODEL, language: STR, prompt: STR, response_format: { type: 'string', enum: ['json', 'text', 'srt', 'verbose_json', 'vtt'] }, temperature: NUM }, ['file']), response: answers('The text', obj({ text: STR })) },
  { path: '/audio/translations', method: 'post', tag: 'Audio', needs: 'audioModels', title: 'Translation', summary: 'Writes down in English what an audio file says in another language.', features: ['The audio file is uploaded as multipart/form-data'], body: multipart({ file: FILE, model: MODEL, prompt: STR, response_format: STR, temperature: NUM }, ['file']), response: answers('The text, in English', obj({ text: STR })) },
  { path: '/moderations', method: 'post', tag: 'Moderation', needs: 'moderationModels', title: 'Moderation', summary: 'Rates a content against the categories of a moderation model.', features: ['A flag and a score for each category'], body: json(obj({ model: MODEL, input: { oneOf: [STR, arr(STR), arr(OBJ)] } }, ['input']), { input: 'Some text to check for moderation' }), response: answers('The ratings', obj({ id: STR, model: STR, results: arr(obj({ flagged: BOOL, categories: OBJ, category_scores: OBJ })) })) },
  { path: '/ocr', method: 'post', tag: 'Documents', needs: 'ocrModels', title: 'OCR', summary: 'Extracts the text of a PDF or of a picture of a document, page by page.', features: ['A document named by its URL in a JSON body', 'Or a file uploaded as multipart/form-data', 'The whole text, and the markdown of each page'], body: { content: { ...json(obj({ model: MODEL, document: obj({ type: { type: 'string', enum: ['document_url', 'image_url'] }, document_url: STR, image_url: STR }) }, ['document']), { document: { type: 'document_url', document_url: 'https://example.com/scan.pdf' } }).content, ...multipart({ file: FILE, model: MODEL }, ['file']).content } }, response: answers('The text', obj({ model: STR, text: STR, pages: arr(obj({ index: INT, markdown: STR })), usage_info: obj({ pages_processed: INT }) })) },
  { path: '/systemone', method: 'post', tag: 'Decisions', needs: 'decisionModels', title: 'Decisions', summary: 'The System One format: closed questions about a state, each answered with the probability of its outcomes.', features: ['Yes or no questions (noul), choices among options (choice) and scores on a scale (score)', 'Several questions about the same state in one call', 'A confidence with every choice and every score', 'The path the TypeSafe SDKs call'], body: json(obj({ model: MODEL, state: { description: 'the state the questions are about: a text, or a structured value' }, questions: { type: 'object', additionalProperties: obj({ type: { type: 'string', enum: ['noul', 'choice', 'score'] }, instructions: STR, options: arr(STR) }) } }, ['state', 'questions']), { state: STATE, questions: { urgent: { type: 'noul', instructions: 'Is this support request urgent?' } } }), response: answers('The answers, with their probabilities', OBJ) },
  { path: '/decisions', method: 'post', tag: 'Decisions', needs: 'decisionModels', title: 'Decisions (OpenAI)', summary: 'The decisions format of OpenAI, for the same decision models: ask them from the OpenAI SDKs.', features: ['Predicates, choices among typed values and scores on labelled levels', 'The answers in the order of the questions, a refusal for one a model would not answer', 'Text or user messages as input, with pictures for the decision models that look at them'], body: json(obj({ model: MODEL, input: { oneOf: [STR, arr(OBJ)] }, questions: arr(obj({ type: { type: 'string', enum: ['predicate', 'choice', 'score'] }, name: STR, instructions: STR, values: arr({}), levels: arr(OBJ) }, ['type', 'name'])) }, ['input', 'questions']), { input: STATE, questions: [{ type: 'predicate', name: 'urgent', instructions: 'Is this support request urgent?' }] }), response: answers('The answers', OBJ) },
  { path: '/models', method: 'get', tag: 'Discovery', title: 'Models', summary: 'The models of the API, of every kind, with the ids to send.', features: ['?enriched=true adds what each model can do: its types, capabilities, modalities, limits and prices', '?kind= keeps the models of some types: text, image, audio, embedding, moderation, ocr, video, decision', '?endpoint= keeps the models served on some endpoints: chat_completions, responses, embeddings, images_generations…', '?has_cost=true keeps the models whose calls are priced', '?raw=true asks the providers for the ids of their API'], params: [query('enriched', 'adds the metadata of each model', BOOL), query('kind', 'the types of model to keep, comma separated'), query('endpoint', 'the endpoints whose models to keep, comma separated'), query('has_cost', 'the models whose calls are priced, or not', BOOL), query('raw', 'the ids of the API of the providers', BOOL)], response: answers('The models', obj({ object: { type: 'string', const: 'list' }, data: arr(obj({ id: STR, object: STR, created: INT, owned_by: STR, _metadata: OBJ })) })) },
  { path: '/contexts', method: 'get', tag: 'Discovery', needs: 'contexts', title: 'Presets', summary: 'The presets of the API: a request applies one by naming it, or its id, in its "context" field.', features: [], response: answers('The presets', arr(obj({ id: STR, name: STR }))) },
  { path: '/providers', method: 'get', tag: 'Discovery', title: 'Provider catalog', summary: 'Every kind of provider the gateway can talk to, with what each one can do.', features: ['?capabilities=image,text keeps the providers able to do all of them'], params: [query('capabilities', 'the capabilities to have, comma separated')], response: answers('The providers', obj({ object: { type: 'string', const: 'list' }, data: arr(obj({ id: STR, label: STR, capabilities: arr(STR) })) })) },
  { path: '/model-capabilities', method: 'get', tag: 'Discovery', title: 'Model capabilities', summary: 'The types of model the gateway supports, and the providers of each one.', features: [], response: answers('The types of model', OBJ) },
];

// what a backend calls the models an endpoint needs
const NEEDS = { providers: 'provider', embeddingModels: 'embedding model', imageModels: 'image model', audioModels: 'audio model', moderationModels: 'moderation model', ocrModels: 'OCR model', decisionModels: 'decision model', contexts: 'preset' };

// The OpenAI-compatible API of an AI inference proxy: every endpoint of its plugin, grouped as the AI
// Studio of the LLM extension groups them. One whose models the backends of the API do not have yet is
// still described — the plugin answers it 404 — and says so.
// the endpoints a plugin serves under the path of its resource, what a resource of the api may open to
// the public or a plan give access to: the endpoints of an AI inference proxy, the paths of the channels
// of an event broker proxy. None for an MCP server: its resource is its endpoint
export function pluginEndpoints(backend) {
  if (backend?.kind === 'ai') {
    const has = (field) => {
      const v = backend.ai?.[field];
      return Array.isArray(v) ? v.length > 0 : !!v;
    };
    return ENDPOINTS.map((e) => ({ method: e.method.toUpperCase(), path: e.path, title: e.title, group: e.tag, served: !e.needs || has(e.needs) }));
  }
  if (backend?.kind === 'events') {
    const out = [{ method: 'GET', path: '/channels', title: 'The channels', group: 'Discovery', served: true }];
    for (const c of backend.events?.channels || []) {
      if (!c.name) continue;
      const served = c.enabled !== false;
      const ops = c.operations || [];
      if (ops.includes('publish')) out.push({ method: 'POST', path: `/channels/${c.name}/events`, title: `Publish to ${c.name}`, group: c.name, served });
      if (ops.includes('subscribe')) out.push({ method: 'GET', path: `/channels/${c.name}/events`, title: `Consume ${c.name}`, group: c.name, served });
      if (ops.includes('publish') || ops.includes('subscribe')) out.push({ method: 'GET', path: `/channels/${c.name}/ws`, title: `${c.name} over a websocket`, group: c.name, served });
      if (ops.includes('request')) out.push({ method: 'POST', path: `/channels/${c.name}/request`, title: `Request ${c.name}`, group: c.name, served });
    }
    return out;
  }
  return [];
}

// an endpoint as a resource and a plan name it: its method and its path, under the path of the resource
export const endpointKey = (e) => `${e.method} ${e.path}`;

export function aiOpenapi(draft, api, baseUrl) {
  const ai = draft.backends.filter((b) => b.kind === 'ai').map((b) => b.ai);
  const has = (field) => ai.some((c) => (Array.isArray(c[field]) ? c[field].length : !!c[field]));
  const paths = {};
  for (const e of ENDPOINTS) {
    const missing = e.needs && !has(e.needs);
    const description = [e.summary, ...(e.features.length ? ['', ...e.features.map((f) => `- ${f}`)] : []), ...(missing ? ['', `_This API has no ${NEEDS[e.needs]} yet: the endpoint answers 404 until its producer adds one._`] : [])].join('\n');
    paths[e.path] = {
      ...(paths[e.path] || {}),
      [e.method]: {
        operationId: `${e.method}${e.path.replace(/[^a-z0-9]+(.)?/gi, (_, c) => (c ? c.toUpperCase() : ''))}`,
        tags: [e.tag],
        summary: e.title,
        description,
        ...(e.params ? { parameters: e.params } : {}),
        ...(e.body ? { requestBody: { required: true, ...e.body } } : {}),
        responses: e.response || answers('The answer', OBJ),
      },
    };
  }
  const servers = typedEndpoints(draft, baseUrl)
    .filter((e) => e.kind === 'ai')
    .map((e) => ({ url: e.url, description: 'Otoroshi gateway' }));
  return {
    openapi: '3.1.0',
    info: {
      title: api.name,
      version: api.version,
      description: `${api.description ? `${api.description}\n\n` : ''}An OpenAI-compatible API: point an OpenAI client — or an Anthropic one on /messages — at its base url, with the API key of your subscription. The endpoints of the models this API has, and the others, which answer once its producer adds their models.`,
    },
    servers: servers.length ? servers : [{ url: baseUrl, description: 'Otoroshi gateway' }],
    tags: GROUPS,
    paths,
  };
}

// The AsyncAPI of an event broker proxy: what the gateway serves, made from its backends — the plugin of its
// route (EventsGateway) publishes with POST, streams as ndjson or Server-Sent Events, over a websocket, in
// request-reply, each event a CloudEvent —, and the events of its channels, from the AsyncAPI its producer
// wrote: only its messages, matched to the channels of the gateway by their name, their address or the topic of
// the channel; a channel without any has the CloudEvent alone. The producer may serve their own document instead
// (`asyncapi.override`): not this one.
const OPTS = 'x-ca-event-broker-opts-';
// what a consumer may ask of a stream (the overrides the plugin allows by default), as query parameters or as
// headers, prefixed
const STREAM_OPTIONS = {
  take: { type: 'integer', minimum: 0, description: 'the events to read at most: the stream ends after them' },
  drop: { type: 'integer', minimum: 0, description: 'the events to skip first' },
  duration: { type: 'integer', minimum: 0, description: 'how long the stream stays open, in milliseconds' },
  format: { type: 'string', enum: ['cloudevents', 'raw'], default: 'cloudevents', description: 'each event as a CloudEvent, or its data alone (application/octet-stream)' },
  heartbeat: { type: 'integer', minimum: 0, description: 'in milliseconds: an empty line (ndjson) or a comment (Server-Sent Events) that often, so that idle proxies keep the stream — 15000 by default for Server-Sent Events, none for ndjson' },
};
const streamQuery = { type: 'object', properties: Object.fromEntries(Object.entries(STREAM_OPTIONS).map(([k, v]) => [`${OPTS}${k}`, v])) };
const CLOUDEVENT = {
  specversion: { type: 'string', const: '1.0' },
  id: { type: 'string' },
  source: { type: 'string', format: 'uri-reference' },
  type: { type: 'string' },
  subject: { type: 'string' },
  time: { type: 'string', format: 'date-time' },
  datacontenttype: { type: 'string' },
  dataschema: { type: 'string', format: 'uri' },
  data: {},
  data_base64: { type: 'string', contentEncoding: 'base64' },
};
const envelope = (data, contentType) => ({
  type: 'object',
  required: ['specversion', 'id', 'source', 'type'],
  properties: { ...CLOUDEVENT, ...(contentType ? { datacontenttype: { type: 'string', const: contentType } } : {}), ...(data ? { data } : {}) },
});
const key = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');

// an event of the producer as the gateway carries it: a CloudEvent whose data is its payload — or its payload
// itself, when it is a CloudEvent already
function eventMessage(name, m) {
  const payload = m.payload && typeof m.payload === 'object' ? m.payload : null;
  const cloudevent = payload?.properties?.specversion && payload?.properties?.type;
  const examples = (Array.isArray(m.examples) ? m.examples : [])
    .map((ex) => (ex && typeof ex === 'object' && 'payload' in ex ? ex : { payload: ex }))
    .map((ex) => ({
      ...(ex.name ? { name: ex.name } : {}),
      ...(ex.summary ? { summary: ex.summary } : {}),
      payload: cloudevent ? ex.payload : { specversion: '1.0', id: '1', source: `/${name}`, type: m.name || name, ...(m.contentType ? { datacontenttype: m.contentType } : {}), data: ex.payload },
    }));
  return {
    name: m.name || name,
    ...(m.title ? { title: m.title } : {}),
    ...(m.summary ? { summary: m.summary } : {}),
    ...(m.description ? { description: m.description } : {}),
    contentType: 'application/cloudevents+json',
    payload: cloudevent ? payload : envelope(payload || undefined, m.contentType),
    ...(examples.length ? { examples } : {}),
  };
}

export function eventsAsyncapi(draft, api, baseUrl, own = null) {
  const base = new URL(baseUrl);
  const secured = base.protocol === 'https:';
  const channels = {};
  const operations = {};
  const messages = {
    cloudevent: {
      name: 'cloudevent',
      title: 'CloudEvent',
      contentType: 'application/cloudevents+json',
      summary: 'An event as a CloudEvent: its data, its type, its source — published, a body of another type is the data of a new event',
      payload: envelope(),
      examples: [{ payload: { specversion: '1.0', id: '1', source: '/shop', type: 'order.created', datacontenttype: 'application/json', data: { order: 42 } } }],
    },
  };
  const ref = (path) => ({ $ref: path });
  let ws = false;
  // what the channels offer, said in the introduction
  const offered = new Set();
  for (const b of draft.backends.filter((x) => x.kind === 'events')) {
    const resources = draft.resources.filter((r) => r.enabled !== false && r.backendId === b.id);
    for (const r of resources) {
      const prefix = new URL(join(baseUrl, r.path || '/')).pathname.replace(/\/$/, '');
      for (const c of b.events.channels.filter((x) => x.enabled)) {
        const n = c.name;
        const publish = c.operations.includes('publish');
        const subscribe = c.operations.includes('subscribe');
        c.operations.forEach((o) => offered.add(o));
        // its events: the producer's, or the CloudEvent alone
        const mine = own ? producerChannelOf(own, c) : null;
        const events = {};
        for (const [name, m] of mine?.messages || []) {
          const k = key(`${n}.${name}`);
          messages[k] = eventMessage(name, m);
          events[key(name)] = ref(`#/components/messages/${k}`);
        }
        if (!Object.keys(events).length) events.cloudevent = ref('#/components/messages/cloudevent');
        const refsOf = (channel, keys = Object.keys(events)) => keys.map((k) => ref(`#/channels/${channel}/messages/${k}`));
        const description = c.description || undefined;
        if (publish || subscribe) {
          channels[n] = { address: `${prefix}/channels/${n}/events`, title: n, description, servers: [ref('#/servers/http')], messages: { ...events, ...(publish ? { batch: ref('#/components/messages/batch') } : {}) } };
          if (publish)
            operations[`${n}.publish`] = {
              action: 'receive',
              channel: ref(`#/channels/${n}`),
              summary: `Publish to ${n}`,
              description:
                'POST one event — a CloudEvent (`Content-Type: application/cloudevents+json`) —, a batch of them (`application/cloudevents-batch+json`, a JSON array), or its data alone: a body of any other type is the data of a new event. The answer: one JSON line per event published, in order.',
              bindings: { http: { method: 'POST', bindingVersion: '0.3.0' } },
              messages: refsOf(n, [...Object.keys(events), 'batch']),
            };
          if (subscribe) {
            operations[`${n}.consume`] = {
              action: 'send',
              channel: ref(`#/channels/${n}`),
              summary: `Consume ${n} as ndjson`,
              description: `GET the events as they come, one JSON line each (\`application/x-ndjson\`). The stream options, as query parameters or as headers: ${Object.keys(STREAM_OPTIONS).map((k) => `\`${OPTS}${k}\``).join(', ')}.`,
              bindings: { http: { method: 'GET', query: streamQuery, bindingVersion: '0.3.0' } },
              messages: refsOf(n),
            };
            operations[`${n}.consume.sse`] = {
              action: 'send',
              channel: ref(`#/channels/${n}`),
              summary: `Consume ${n} as Server-Sent Events`,
              description: 'GET with `Accept: text/event-stream`: each event a Server-Sent Event, its id given back in `Last-Event-ID` resumes right after it where the broker replays; a comment every 15 seconds keeps the stream. The same stream options as ndjson.',
              bindings: { http: { method: 'GET', query: streamQuery, bindingVersion: '0.3.0' } },
              messages: refsOf(n),
            };
          }
          // the websocket: what the client sends published, what the channel delivers sent
          ws = true;
          channels[`${n}_ws`] = {
            address: `${prefix}/channels/${n}/ws`,
            title: `${n} (websocket)`,
            description,
            servers: [ref('#/servers/websocket')],
            messages: { ...events },
            bindings: {
              ws: {
                method: 'GET',
                query: { type: 'object', properties: { mode: { type: 'string', enum: ['publish', 'subscribe'], description: 'one side only: publish what the client sends, or send what the channel delivers — both by default' } } },
                bindingVersion: '0.1.0',
              },
            },
          };
          if (publish) operations[`${n}.websocket.publish`] = { action: 'receive', channel: ref(`#/channels/${n}_ws`), summary: `Publish to ${n} over a websocket`, description: 'Each message the client sends is an event, as a POST publishes it.', messages: refsOf(`${n}_ws`) };
          if (subscribe) operations[`${n}.websocket.subscribe`] = { action: 'send', channel: ref(`#/channels/${n}_ws`), summary: `Consume ${n} over a websocket`, description: 'Each event the channel delivers is a message of the socket.', messages: refsOf(`${n}_ws`) };
        }
        if (c.operations.includes('request')) {
          channels[`${n}_request`] = { address: `${prefix}/channels/${n}/request`, title: `${n} (request-reply)`, description, servers: [ref('#/servers/http')], messages: { ...events } };
          operations[`${n}.request`] = {
            action: 'receive',
            channel: ref(`#/channels/${n}_request`),
            summary: `Request ${n}`,
            description: 'POST an event: it is published with a correlation id, and the answer of the call is the event that replies to it — the same `correlationid`, published where `replyto` says.',
            bindings: { http: { method: 'POST', bindingVersion: '0.3.0' } },
            messages: refsOf(`${n}_request`),
            reply: { channel: ref(`#/channels/${n}_request`), messages: refsOf(`${n}_request`) },
          };
        }
      }
    }
  }
  messages.batch = {
    name: 'batch',
    title: 'A batch of CloudEvents',
    contentType: 'application/cloudevents-batch+json',
    summary: 'Several events published in one call, in order',
    payload: { type: 'array', items: envelope() },
  };
  const description = own?.info?.description || api.description;
  return {
    asyncapi: '3.0.0',
    info: {
      title: api.name,
      version: api.version,
      description: `${description ? `${description}\n\n` : ''}Channels of event brokers, through the gateway, with the API key of your subscription: ${[
        offered.has('publish') && 'published with POST',
        offered.has('subscribe') && 'consumed as ndjson or as Server-Sent Events',
        ws && 'over a websocket',
        offered.has('request') && 'in request-reply',
      ]
        .filter(Boolean)
        .join(', ')} — each event a CloudEvent.`,
    },
    defaultContentType: 'application/cloudevents+json',
    servers: {
      http: { host: base.host, protocol: secured ? 'https' : 'http', description: 'Publish with POST, consume as ndjson or as Server-Sent Events (Accept: text/event-stream)' },
      ...(ws ? { websocket: { host: base.host, protocol: secured ? 'wss' : 'ws', description: 'Publish and consume over one socket' } } : {}),
    },
    channels,
    operations,
    // the schemas the producer's events refer to, as they wrote them
    components: { messages, ...(own?.components?.schemas ? { schemas: own.components.schemas } : {}) },
  };
}
