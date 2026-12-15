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

// the operations of a document an api opens to the public, by the public surface of its draft: a public
// resource and what is under it (its methods), an endpoint of the plugin of a typed resource exactly.
// The paths of the document are under the base url of the api
export function publicOperations(draft) {
  const enabled = (draft.resources || []).filter((r) => r.enabled !== false);
  const under = (path, base) => base === '/' || path === base || path.startsWith(`${base.replace(/\/$/, '')}/`);
  const join = (base, sub) => `${base === '/' ? '' : base.replace(/\/$/, '')}${sub}`;
  // a segment of a resource written :id is the {id} of a document
  const templated = (p) => p.replace(/:(\w+)/g, '{$1}');
  const resources = enabled.filter((r) => r.public).map((r) => ({ ...r, path: templated(r.path || '/') }));
  const endpoints = enabled.filter((r) => !r.public).flatMap((r) => (r.publicEndpoints || []).map((e) => ({ method: e.split(' ')[0].toLowerCase(), path: join(r.path, e.split(' ')[1]) })));
  return (method, path) =>
    resources.some((r) => (r.exact ? path === r.path : under(path, r.path)) && (!r.methods?.length || r.methods.map((m) => m.toLowerCase()).includes(method))) ||
    endpoints.some((e) => e.method === method && e.path === path);
}

export function withGatewaySecurity(spec, kinds, isPublic = null) {
  const gateway = gatewayRequirements(kinds);
  if (!spec || typeof spec !== 'object') return spec;
  if (!gateway.length && !isPublic) return spec;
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
      if (!op || typeof op !== 'object') continue;
      // an operation the api opens to the public: called without a credential
      if (isPublic?.(m, path)) next[m] = { ...op, security: [], description: [op.description, '_Public: called without a credential._'].filter(Boolean).join('\n\n') };
      else if (Array.isArray(op.security)) next[m] = { ...op, security: either(op.security, gateway) };
    }
    paths[path] = next;
  }
  if (spec.paths) out.paths = paths;
  return out;
}
