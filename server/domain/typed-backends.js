// The backends of the apis whose type is not http: each one is a plugin of an extension of the gateway,
// which answers the calls itself — an OpenAI-compatible API in front of AI providers (the LLM
// extension), an MCP virtual server (the LLM extension), channels of event brokers (the Event Brokers
// extension). A backend of the draft says what the plugin serves, in the terms of the product; the
// projection writes the plugin at the end of the flow of the routes that call the backend, and an HTTP
// backend the gateway requires and never calls.
//
// What a backend references — providers, models, tools, MCP connectors, broker connections — are
// entities of the gateway usable in the workspace, or its shared entities (otoroshi/usable.js).

const AI = 'cp:otoroshi_plugins.com.cloud.apim.otoroshi.extensions.aigateway.plugins';
const EVENTS = 'cp:otoroshi_plugins.com.cloud.apim.otoroshi.extensions.eventbrokers.plugins';

export const BACKEND_PLUGINS = {
  ai: `${AI}.OpenAiCompatApi`,
  mcp: `${AI}.McpRespEndpoint`,
  events: `${EVENTS}.EventsGateway`,
};

const AI_GROUP = 'ai-gateway.extensions.cloud-apim.com';
const EVENTS_GROUP = 'event-brokers.extensions.cloud-apim.com';

// what each kind of backend references, by field: the type of entity, and the field of the plugin
export const BACKEND_REFERENCES = {
  ai: [
    { field: 'providers', type: `${AI_GROUP}/providers`, label: 'providers', plugin: 'language_model_refs' },
    { field: 'embeddingModels', type: `${AI_GROUP}/embedding-models`, label: 'embedding models', plugin: 'embedding_model_refs' },
    { field: 'imageModels', type: `${AI_GROUP}/image-models`, label: 'image models', plugin: 'image_model_refs' },
    { field: 'audioModels', type: `${AI_GROUP}/audio-models`, label: 'audio models', plugin: 'audio_model_refs' },
    { field: 'moderationModels', type: `${AI_GROUP}/moderation-models`, label: 'moderation models', plugin: 'moderation_model_refs' },
    { field: 'ocrModels', type: `${AI_GROUP}/ocr-models`, label: 'OCR models', plugin: 'ocr_model_refs' },
    { field: 'decisionModels', type: `${AI_GROUP}/decision-models`, label: 'decision models', plugin: 'decision_model_refs' },
    // the presets a request applies by its "context" field, and the tools served on …/mcp
    { field: 'contexts', type: `${AI_GROUP}/prompt-contexts`, label: 'presets', plugin: 'context_refs', notAModel: true },
    { field: 'mcpServer', type: `${AI_GROUP}/mcp-virtual-servers`, label: 'MCP virtual server', plugin: 'mcp_server_ref', single: true, notAModel: true },
  ],
  // everything an MCP server serves is the virtual server's: its tools, connectors, resources, prompts,
  // scopes, audit
  mcp: [{ field: 'server', type: `${AI_GROUP}/mcp-virtual-servers`, label: 'MCP virtual server', plugin: 'server_ref', single: true }],
  events: [{ field: 'connection', type: `${EVENTS_GROUP}/event-broker-connections`, label: 'broker connection', plugin: 'ref', single: true, perChannel: true }],
};

export const BACKEND_KINDS = ['http', ...Object.keys(BACKEND_PLUGINS)];
export const EVENT_OPERATIONS = ['publish', 'subscribe', 'request'];
// the names of the channels, as the Events Studio writes them
const CHANNEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/;

const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x ?? '').trim()).filter(Boolean))];
const text = (v) => (typeof v === 'string' ? v : '');
// the options of a channel go to the plugin as strings: it drops a map holding anything else
const strings = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' && !Array.isArray(o) ? o : {}).filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), String(v ?? '')]));

export function defaultChannel(overrides = {}) {
  return { name: 'events', description: '', enabled: true, operations: ['publish', 'subscribe'], connection: '', options: { topic: '' }, allowedTopics: [], ...overrides };
}

// the configuration of a backend of a kind, its defaults filled
export function typedConfig(kind, c = {}) {
  switch (kind) {
    case 'ai':
      return {
        providers: ids(c.providers),
        embeddingModels: ids(c.embeddingModels),
        imageModels: ids(c.imageModels),
        audioModels: ids(c.audioModels),
        moderationModels: ids(c.moderationModels),
        ocrModels: ids(c.ocrModels),
        decisionModels: ids(c.decisionModels),
        contexts: ids(c.contexts),
        mcpServer: text(c.mcpServer).trim() || null,
        // the model, provider, tokens and cost of each call, in headers of its response
        responseHeaders: c.responseHeaders === true,
      };
    case 'mcp':
      return { server: text(c.server).trim() || null };
    case 'events':
      return {
        channels: (Array.isArray(c.channels) ? c.channels : []).map((ch) => ({
          name: text(ch?.name).trim(),
          description: text(ch?.description),
          enabled: ch?.enabled !== false,
          operations: EVENT_OPERATIONS.filter((o) => (Array.isArray(ch?.operations) ? ch.operations : ['publish', 'subscribe']).includes(o)),
          connection: text(ch?.connection).trim(),
          options: strings(ch?.options),
          allowedTopics: ids(ch?.allowedTopics),
        })),
      };
    default:
      return undefined;
  }
}

export function defaultTypedBackend(kind, overrides = {}) {
  const base = { name: 'default', kind, [kind]: typedConfig(kind, kind === 'events' ? { channels: [defaultChannel()] } : {}) };
  return { ...base, ...overrides };
}

// the ids a backend references, by type of entity: [{ type, ids, path }]
export function backendReferences(b) {
  const refs = BACKEND_REFERENCES[b?.kind] || [];
  const c = b?.[b.kind] || {};
  if (b?.kind === 'events')
    return (c.channels || []).flatMap((ch, i) => (ch.connection ? [{ type: refs[0].type, ids: [ch.connection], path: `channels[${i}].connection`, label: refs[0].label }] : []));
  return refs.flatMap((r) => {
    const v = r.single ? (c[r.field] ? [c[r.field]] : []) : c[r.field] || [];
    return v.length ? [{ type: r.type, ids: v, path: r.field, label: r.label }] : [];
  });
}

// what a backend of a kind misses for its plugin to serve anything
export function typedBackendProblems(b) {
  const c = b[b.kind] || {};
  const out = [];
  const name = `backend "${b.name}"`;
  if (b.kind === 'ai' && !BACKEND_REFERENCES.ai.some((r) => !r.notAModel && (c[r.field] || []).length))
    out.push(`${name} serves no model: choose its providers, or other models`);
  if (b.kind === 'mcp' && !c.server) out.push(`${name} serves no MCP server: choose its MCP virtual server`);
  if (b.kind === 'events') {
    if (!c.channels.length) out.push(`${name} has no channel`);
    const seen = new Set();
    c.channels.forEach((ch, i) => {
      const at = `${name}, channel #${i + 1}`;
      if (!CHANNEL_NAME.test(ch.name)) out.push(`${at}: its name is letters, digits, ".", "_", "~" and "-", starting with a letter or a digit`);
      else if (seen.has(ch.name)) out.push(`${at}: another channel is named ${ch.name}`);
      seen.add(ch.name);
      if (!ch.connection) out.push(`${at} (${ch.name}): choose its broker connection`);
      if (!ch.operations.length) out.push(`${at} (${ch.name}): it offers no operation`);
    });
  }
  return out;
}

// the plugin that serves a backend, at the end of the flow of its routes
export function backendPlugin(b) {
  const c = b[b.kind] || {};
  const slot = (config) => ({ plugin: BACKEND_PLUGINS[b.kind], enabled: true, include: [], exclude: [], config });
  switch (b.kind) {
    case 'ai':
      return slot({
        ...Object.fromEntries(BACKEND_REFERENCES.ai.map((r) => [r.plugin, r.single ? c[r.field] || null : c[r.field] || []])),
        response_headers: !!c.responseHeaders,
      });
    case 'mcp':
      // nothing inline: the virtual server says it all
      return slot({ server_ref: c.server || null });
    case 'events':
      return slot({
        channels: (c.channels || []).map((ch) => ({
          name: ch.name,
          description: ch.description,
          enabled: ch.enabled,
          operations: ch.operations,
          ref: ch.connection,
          options: ch.options,
          allowed_overrides: ['take', 'drop', 'duration', 'format', 'heartbeat'],
          allowed_topics: ch.allowedTopics,
          include_headers: true,
          include_query: true,
        })),
      });
    default:
      return null;
  }
}
