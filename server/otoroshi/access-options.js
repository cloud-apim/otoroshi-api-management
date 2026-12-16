// What the access of the plans and the subscriptions of an api of an extension may name (plan-access.js),
// offered by the console: the models — the default model of each provider of its backends, and those its
// calls asked —, the tools and the scopes of its MCP virtual servers, its channels and their operations.
// Read on the gateway: an entity it does not have, or a gateway that does not answer, offers nothing more;
// anything else may still be typed.

import { adb } from '../db/index.js';
import { normalizeDraft } from '../domain/model.js';
import { apiChannels } from '../domain/plan-access.js';
import { oto } from './client.js';

const AI = '/apis/ai-gateway.extensions.cloud-apim.com/v1';
const get = (kind, id) => oto.getEntity(`${AI}/${kind}`, id).catch(() => null);

export async function accessOptions(api) {
  const draft = normalizeDraft(api.draft);
  if (draft.type === 'ai') {
    const ids = [...new Set(draft.backends.flatMap((b) => (b.kind === 'ai' ? b.ai?.providers || [] : [])))];
    const providers = (await Promise.all(ids.map((id) => get('providers', id)))).filter(Boolean);
    const seen = await adb`select distinct model from ai_usage where api_id = ${api.id} and type = 'LLMUsageAudit' and model is not null and model <> ''
      and at > now() - interval '30 days' limit 200`.catch(() => []);
    const models = [...new Set([...providers.map((p) => p.options?.model).filter(Boolean), ...seen.map((r) => r.model)])].sort();
    return { type: 'ai', models, providers: providers.map((p) => ({ id: p.id, name: p.name, provider: p.provider, model: p.options?.model || null })) };
  }
  if (draft.type === 'mcp') {
    const ids = [...new Set(draft.backends.flatMap((b) => (b.kind === 'mcp' && b.mcp?.server ? [b.mcp.server] : [])))];
    const servers = (await Promise.all(ids.map((id) => get('mcp-virtual-servers', id)))).filter(Boolean);
    const functions = (await Promise.all([...new Set(servers.flatMap((s) => s.config?.refs || []))].map((id) => get('tool-functions', id)))).filter(Boolean);
    const scopes = servers.flatMap((s) => Object.values(s.config?.tool_scopes || {}).flatMap((v) => (Array.isArray(v) ? v : String(v || '').split(','))));
    return {
      type: 'mcp',
      tools: [...new Set(functions.map((f) => f.name).filter(Boolean))].sort(),
      scopes: [...new Set(scopes.map((x) => String(x).trim()).filter(Boolean))].sort(),
      // the tools of their MCP connectors are those of remote servers: not known here
      connectors: servers.reduce((n, s) => n + (s.config?.mcp_refs || []).length, 0),
    };
  }
  if (draft.type === 'events') return { type: 'events', channels: apiChannels(draft) };
  return { type: draft.type };
}
