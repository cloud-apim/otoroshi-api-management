// The types of api, as the console and the portal name them (server/otoroshi/api-types.js serves which
// ones the gateway can serve). The texts are English keys: the console translates them with tr(), the
// portal with its own dictionary.
export const API_TYPE_IDS = ['http', 'ai', 'mcp', 'events'];

export const API_TYPE_META = {
  http: { icon: 'api', label: 'HTTP', hint: 'an HTTP backend: REST, gRPC, GraphQL, websocket…' },
  ai: { icon: 'spark', label: 'AI inference', hint: 'an OpenAI-compatible API in front of AI providers and their models' },
  mcp: { icon: 'plug', label: 'MCP server', hint: 'an MCP server: tools of the gateway, remote MCP servers' },
  events: { icon: 'stream', label: 'Event broker', hint: 'channels of event brokers: publish, consume, stream over HTTP' },
};

export const apiTypeOf = (x) => (API_TYPE_IDS.includes(x?.type) ? x.type : 'http');
