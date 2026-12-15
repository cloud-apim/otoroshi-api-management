// The design of an API from its OpenAPI specification: where it is exposed (a domain, a context path),
// the backend it calls (an address, from the servers of the specification by default), its resources
// — one per path of the specification, or one for the whole API —, and the specification itself as its
// documentation. Like the import of Otoroshi (Api.fromOpenApi), a path becomes a resource of its own:
// its methods, matched exactly, `{id}` a named segment `:id`, its path left on the request, so the
// backend receives its root, the context path, then the path. The root is chosen for the backend to
// receive the path of its servers: the context path the end of its base path, or `/`. Otherwise the
// backend receives the context path too, said before anything is written. Pure: the admin API fetches
// the specification and writes the draft.
import YAML from 'yaml';
import { newId } from '../db/index.js';
import { defaultBackend, normalizeDraft } from './model.js';

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
export const DESIGN_MODES = ['paths', 'whole'];
export const RESOURCE_MODES = ['replace', 'add'];
export const MAX_SPEC_BYTES = 5 * 1024 * 1024;

// the specification, from its text: JSON or YAML, OpenAPI 3 or Swagger 2
export function parseOpenapi(text) {
  const raw = String(text ?? '').trim();
  if (!raw) throw new Error('the specification is empty');
  let spec;
  try {
    spec = raw.startsWith('{') ? JSON.parse(raw) : YAML.parse(raw);
  } catch (e) {
    throw new Error(`the specification cannot be read: ${e.message}`);
  }
  if (!spec || typeof spec !== 'object' || (!spec.openapi && !spec.swagger)) throw new Error('not an OpenAPI specification: no "openapi" (or "swagger") field');
  return spec;
}

// `{id}` → `:id`, as the router of Otoroshi names a segment
export const gatewayPath = (p) => (String(p || '/').startsWith('/') ? String(p || '/') : `/${p}`).replace(/\{([^}/]+)\}/g, ':$1');

const contextPathOf = (cp) => {
  const p = `/${String(cp ?? '/').trim().replace(/^\/+|\/+$/g, '')}`;
  return p === '/' ? '/' : p;
};

// the first server of the specification, as an absolute url: a relative one against the url the
// specification came from, its variables at their default
export function serverOf(spec, from) {
  let url = null;
  if (spec.swagger) {
    if (spec.host) url = `${(spec.schemes || []).includes('https') ? 'https' : spec.schemes?.[0] || 'https'}://${spec.host}${spec.basePath || ''}`;
    else if (spec.basePath) url = spec.basePath;
  } else {
    const s = (spec.servers || []).find((x) => x?.url);
    if (s) url = String(s.url).replace(/\{([^}]+)\}/g, (_, v) => s.variables?.[v]?.default ?? '');
  }
  if (!url) return from ? new URL('/', from).href.replace(/\/$/, '') : null;
  try {
    return new URL(url, from || undefined).href.replace(/\/$/, '');
  } catch {
    return null;
  }
}

// a backend address: its target, and the path it serves under
export function backendOf(url) {
  let u;
  try {
    u = new URL(String(url || '').trim());
  } catch {
    throw new Error(`the address of the backend is not an url: ${url}`);
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('the address of the backend is http or https');
  const tls = u.protocol === 'https:';
  return { target: { hostname: u.hostname, port: Number(u.port) || (tls ? 443 : 80), tls, weight: 1 }, path: contextPathOf(u.pathname) };
}

// the operations of the specification, path by path, in its order
export function operationsOf(spec) {
  const out = [];
  for (const [path, item] of Object.entries(spec.paths || {})) {
    if (!item || typeof item !== 'object') continue;
    const ops = METHODS.filter((m) => item[m] && typeof item[m] === 'object');
    if (!ops.length) continue;
    const first = item[ops[0]];
    out.push({
      path,
      methods: ops.map((m) => m.toUpperCase()),
      name: item.summary || first.summary || first.operationId || path,
      description: item.description || first.description || '',
      tags: [...new Set(ops.flatMap((m) => item[m].tags || []))],
    });
  }
  return out;
}

// what the specification says of itself
export function summaryOf(spec, from) {
  return {
    title: spec.info?.title || '',
    version: spec.info?.version || '',
    description: spec.info?.description || '',
    format: spec.openapi ? `OpenAPI ${spec.openapi}` : `Swagger ${spec.swagger}`,
    server: serverOf(spec, from),
    operations: operationsOf(spec),
  };
}

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const sameTarget = (a, b) => a.hostname === b.hostname && Number(a.port) === Number(b.port) && !!a.tls === !!b.tls;

// the root of the backend, for it to receive the path of its servers: its base path when the gateway
// strips the context path — or the resource the whole path it matched —, else what is left of it once
// the context path, forwarded by the gateway, is taken from its end
export function rootFor(basePath, contextPath, mode, strip = false) {
  const base = contextPathOf(basePath);
  const cp = contextPathOf(contextPath);
  if (mode === 'whole' || cp === '/' || strip) return { root: base, forwarded: false };
  if (base === cp) return { root: '/', forwarded: false };
  if (base.endsWith(cp)) return { root: base.slice(0, -cp.length) || '/', forwarded: false };
  return { root: base, forwarded: true };
}

// the draft designed from the specification, and what was done to it
export function designFromOpenapi(draft, spec, input) {
  const before = normalizeDraft(draft);
  const mode = DESIGN_MODES.includes(input.mode) ? input.mode : 'paths';
  const resourcesMode = RESOURCE_MODES.includes(input.resources) ? input.resources : 'replace';
  const contextPath = contextPathOf(input.contextPath ?? before.entrypoint.contextPath);
  const domain = String(input.domain || before.entrypoint.domain || '').trim().toLowerCase();
  if (!domain) throw new Error('give the domain the api is exposed on');
  const address = input.backend || serverOf(spec, input.from);
  if (!address) throw new Error('give the address of the backend: the specification has no server');
  const { target, path: basePath } = backendOf(address);
  // in place of the resources, the gateway strips the context path the backends do not know about
  // (Otoroshi 18.3, unless told otherwise); added to them, it goes on doing what it did for them
  const strip =
    typeof input.stripContextPath === 'boolean' ? input.stripContextPath : resourcesMode === 'replace' && mode === 'paths' ? contextPath !== '/' : before.entrypoint.stripContextPath;
  const { root, forwarded } = rootFor(basePath, contextPath, mode, strip);
  const warnings = [];
  const summary = summaryOf(spec, input.from);
  const only = Array.isArray(input.only) ? new Set(input.only) : null;
  const ops = summary.operations.filter((o) => !only || only.has(o.path));
  if (mode === 'paths' && !ops.length) throw new Error('the specification has no operation to make a resource of');
  if (mode === 'paths' && forwarded)
    warnings.push({
      code: 'context_path_forwarded',
      message: `the gateway forwards the context path: the backend receives ${root === '/' ? '' : root}${contextPath}${gatewayPath(ops[0]?.path || '/')} — strip the context path, choose the context path ${basePath} (or one its end is), or the mode of one resource for the whole api`,
    });
  if (strip && !before.entrypoint.stripContextPath && resourcesMode === 'add' && before.resources.some((r) => !r.stripPath))
    warnings.push({ code: 'context_path_stripped', message: 'the context path is stripped for the resources the draft has already: their backends no longer receive it' });

  // the backend: the one of the draft with this target and root, or a new one
  let backend = before.backends.find((b) => b.kind === 'http' && b.targets.length === 1 && sameTarget(b.targets[0], target) && contextPathOf(b.root) === root);
  const backendCreated = !backend;
  if (!backend) {
    const name = slug(summary.title) || slug(target.hostname) || 'backend';
    const taken = new Set(before.backends.map((b) => b.name));
    let unique = name;
    for (let i = 2; taken.has(unique); i++) unique = `${name}-${i}`;
    backend = defaultBackend({ name: unique, targets: [target], root, rewrite: false });
  }
  const flowId = before.flows[0]?.id || 'default_flow';

  const made =
    mode === 'whole'
      ? [{ id: newId('res'), name: summary.title || 'All endpoints', description: summary.description ? summary.description.split('\n')[0].slice(0, 200) : '', path: '/', methods: [], exact: false, stripPath: true, backendId: backend.id, flowId, enabled: true }]
      : ops.map((o) => ({ id: newId('res'), name: String(o.name).slice(0, 120), description: String(o.description || '').split('\n')[0].slice(0, 200), path: gatewayPath(o.path), methods: o.methods, exact: true, stripPath: false, backendId: backend.id, flowId, enabled: true }));

  let resources;
  const kept = [];
  if (resourcesMode === 'replace') resources = made;
  else {
    const has = new Set(before.resources.map((r) => r.path));
    const added = made.filter((r) => {
      if (!has.has(r.path)) return true;
      kept.push(r.path);
      return false;
    });
    resources = [...before.resources, ...added];
    if (kept.length) warnings.push({ code: 'kept_existing', message: `${kept.length} path(s) the draft has already kept as they are: ${kept.slice(0, 5).join(', ')}${kept.length > 5 ? '…' : ''}` });
  }

  // in place of the resources of the draft: the backends no resource calls any more go with them,
  // and so do the resources the plans filtered on
  let backends = backendCreated ? [...before.backends, backend] : before.backends;
  const removedBackends = [];
  let plans = before.plans;
  if (resourcesMode === 'replace') {
    const used = new Set(resources.map((r) => r.backendId));
    removedBackends.push(...backends.filter((b) => !used.has(b.id)).map((b) => b.name));
    backends = backends.filter((b) => used.has(b.id));
    const ids = new Set(resources.map((r) => r.id));
    plans = before.plans.map((p) => {
      if (p.resourceFilter?.mode !== 'only') return p;
      const left = (p.resourceFilter.resources || []).filter((id) => ids.has(id));
      if (left.length !== (p.resourceFilter.resources || []).length) warnings.push({ code: 'plan_filter_dropped', message: `plan "${p.name}" filtered on resources that are replaced: its filter is to choose again` });
      return { ...p, resourceFilter: { ...p.resourceFilter, resources: left } };
    });
  }

  const text = String(input.content ?? '');
  const next = normalizeDraft({
    ...before,
    entrypoint: { ...before.entrypoint, domain, contextPath, stripContextPath: strip },
    backends,
    resources,
    plans,
    openapi: { ...before.openapi, content: text, format: text.trim().startsWith('{') ? 'json' : 'yaml' },
  });
  return {
    draft: next,
    report: {
      mode,
      resources_mode: resourcesMode,
      entrypoint: next.entrypoint,
      backend: { name: backend.name, created: backendCreated, target, root },
      resources: made.length - kept.length,
      replaced: resourcesMode === 'replace' ? before.resources.length : 0,
      removed_backends: removedBackends,
      // what the backend receives for the first operation, called on the gateway
      example: ops[0] ? exampleOf(ops[0], { domain, contextPath, root, target, mode, strip }) : null,
      warnings,
    },
  };
}

// a call on the gateway, and the request the backend receives for it
function exampleOf(op, { domain, contextPath, root, target, mode, strip }) {
  const path = op.path.replace(/\{([^}/]+)\}/g, '42');
  const cp = contextPath === '/' ? '' : contextPath;
  const r = root === '/' ? '' : root;
  const backendPath = mode === 'whole' || strip ? `${r}${path}` : `${r}${cp}${path}`;
  const port = (target.tls && target.port === 443) || (!target.tls && target.port === 80) ? '' : `:${target.port}`;
  return { method: op.methods[0], gateway: `${domain}${cp}${path}`, backend: `${target.tls ? 'https' : 'http'}://${target.hostname}${port}${backendPath || '/'}` };
}
