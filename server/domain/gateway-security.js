// The OpenAPI document the portal serves describes the API as its consumers reach it: through the
// gateway, which authenticates them the way their plan says. The schemes of the plans the reader can
// see are added to the document, and offered wherever the document requires something — beside what
// it declares already, often the very same access described by hand (a basic auth with the client id
// and secret). An operation that requires nothing is still called through the gateway. Nothing else
// of the document changes. Its reference tester sends the credential of a subscription of the reader
// in these schemes.

// one scheme per way of calling, named so as not to meet the schemes of a document
export const GATEWAY_SCHEMES = {
  apikey: {
    name: 'gateway-api-key',
    scheme: { type: 'http', scheme: 'bearer', bearerFormat: 'otoapk', description: 'The API key of your subscription (My apps), sent as a bearer.' },
  },
  'oauth2-local': {
    name: 'gateway-client-credentials',
    scheme: { type: 'http', scheme: 'basic', description: 'The client id and the client secret of your subscription (My apps).' },
  },
  jwt: {
    name: 'gateway-token',
    scheme: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'A token of the identity provider of your plan.' },
  },
  'oauth2-remote': {
    name: 'gateway-token',
    scheme: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'A token of the identity provider of your plan.' },
  },
};

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

// the requirements of the gateway, one per scheme of the plans: any of them
export function gatewayRequirements(kinds) {
  const names = [...new Set(kinds.map((k) => GATEWAY_SCHEMES[k]?.name).filter(Boolean))];
  return names.map((n) => ({ [n]: [] }));
}

// the requirements of the document, and the gateway's beside them: any of them. Requiring nothing,
// or nothing in one of its alternatives, is not true of an api behind the gateway
function either(own, gateway) {
  const kept = (own || []).filter((r) => r && Object.keys(r).length);
  const names = new Set(gateway.map((g) => Object.keys(g)[0]));
  return [...kept.filter((r) => !Object.keys(r).every((k) => names.has(k))), ...gateway];
}

export function withGatewaySecurity(spec, kinds) {
  const gateway = gatewayRequirements(kinds);
  if (!gateway.length || !spec || typeof spec !== 'object') return spec;
  const schemes = {};
  for (const k of kinds) if (GATEWAY_SCHEMES[k]) schemes[GATEWAY_SCHEMES[k].name] = GATEWAY_SCHEMES[k].scheme;
  const out = { ...spec, components: { ...(spec.components || {}), securitySchemes: { ...(spec.components?.securitySchemes || {}), ...schemes } } };
  out.security = either(spec.security, gateway);
  // an operation with requirements of its own replaces those of the document: the gateway's join them;
  // one that requires nothing (`security: []`) is still called through the gateway
  const paths = {};
  for (const [path, item] of Object.entries(spec.paths || {})) {
    if (!item || typeof item !== 'object') {
      paths[path] = item;
      continue;
    }
    const next = { ...item };
    for (const m of METHODS) {
      const op = item[m];
      if (op && typeof op === 'object' && Array.isArray(op.security)) next[m] = { ...op, security: either(op.security, gateway) };
    }
    paths[path] = next;
  }
  if (spec.paths) out.paths = paths;
  return out;
}
