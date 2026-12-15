// The types of api the gateway can serve. An http api needs Otoroshi alone; the others have a backend
// that is a plugin of an extension of the gateway — the LLM extension for an AI inference proxy and an
// MCP server, the Event Brokers extension for an event broker proxy. The product reads the catalog of
// the plugins of the gateway to know which ones it has: a type whose plugin is missing cannot be
// created from the console, and a draft or a deployment of one is warned — the gateway would not serve it.

import { gatewayPlugins } from './client.js';
import { API_TYPES, normalizeDraft } from '../domain/model.js';

const AI_PLUGINS = 'cp:otoroshi_plugins.com.cloud.apim.otoroshi.extensions.aigateway.plugins';
const EVENTS_PLUGINS = 'cp:otoroshi_plugins.com.cloud.apim.otoroshi.extensions.eventbrokers.plugins';

export const TYPES = {
  http: { label: 'HTTP', plugin: null, extension: null },
  ai: { label: 'AI inference proxy', plugin: `${AI_PLUGINS}.OpenAiCompatApi`, extension: 'LLM extension' },
  mcp: { label: 'MCP server', plugin: `${AI_PLUGINS}.McpRespEndpoint`, extension: 'LLM extension' },
  events: { label: 'Event broker proxy', plugin: `${EVENTS_PLUGINS}.EventsGateway`, extension: 'Event Brokers extension' },
};

// each type and whether the gateway serves it: true, false, or null when its catalog cannot be read
export async function apiTypes() {
  const catalog = await gatewayPlugins().catch(() => []);
  const known = catalog.length ? new Set(catalog.map((p) => p.id)) : null;
  return API_TYPES.map((type) => {
    const t = TYPES[type];
    return { type, label: t.label, plugin: t.plugin, extension: t.extension, available: !t.plugin ? true : known ? known.has(t.plugin) : null };
  });
}

export async function typeAvailable(type) {
  return (await apiTypes()).find((t) => t.type === type)?.available ?? false;
}

// a draft whose type the gateway does not serve: nothing said when its catalog cannot be read
export async function typeWarnings(draft) {
  const { type } = normalizeDraft(draft);
  const t = TYPES[type];
  if (!t?.plugin) return [];
  if ((await typeAvailable(type)) !== false) return [];
  return [{ path: 'type', code: 'extension_missing', message: `the gateway has no ${t.extension}: it cannot serve an api of the type ${t.label} — an operator installs the extension first` }];
}
