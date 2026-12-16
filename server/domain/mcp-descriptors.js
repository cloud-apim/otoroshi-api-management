// The MCP descriptor of an MCP api filled from its server: what the deployed version lists, asked through the
// gateway as its consumers ask it — the MCP client of the portal (web/shared/mcp-client.js), in the revision of the
// protocol the server speaks, with a credential the caller gives (a subscription) or none (a keyless plan).
import { badRequest } from '../http/router.js';
import { mcpClient } from '../../web/shared/mcp-client.js';
import { gatewaySettings } from '../otoroshi/client.js';
import { resolveLocal } from '../otoroshi/vault-refs.js';

// where the MCP server of a draft answers on the gateway: the context path, then the path of its resource
export function mcpPath(draft) {
  const mcp = new Set(draft.backends.filter((b) => b.kind === 'mcp').map((b) => b.id));
  const resource = draft.resources.find((r) => r.enabled !== false && mcp.has(r.backendId));
  if (!resource) return null;
  const cp = draft.entrypoint.contextPath === '/' ? '' : draft.entrypoint.contextPath.replace(/\/$/, '');
  const rel = resource.path || '/';
  return `${cp}${rel.startsWith('/') ? rel : `/${rel}`}`;
}

// what the server of a deployed draft lists, and what it is (its revision of the protocol, its name)
export async function describeServer(draft, { authorization } = {}) {
  const path = mcpPath(draft);
  if (!path) throw badRequest('this api has no MCP server');
  const gw = await gatewaySettings();
  const host = await resolveLocal(draft.entrypoint.domain);
  const transport = async ({ method, headers, body }) => {
    const started = performance.now();
    let res;
    try {
      res = await fetch(`${gw.url}${path}`, { method, headers: { ...headers, host, ...(authorization ? { authorization } : {}) }, body, redirect: 'manual', signal: AbortSignal.timeout(30000) });
    } catch (e) {
      throw badRequest(`gateway unreachable: ${e.message}`);
    }
    const text = await res.text();
    return { status: res.status, headers: Object.fromEntries(res.headers), body: text, durationMs: Math.round(performance.now() - started) };
  };
  const client = mcpClient({ transport });
  const server = await client.connect();
  const descriptor = await client.describe();
  return { descriptor, server: { era: server.era, version: server.version, info: server.info } };
}
