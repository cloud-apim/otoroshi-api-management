// The finer access of a plan of an API of an extension, and of a subscription that has its own: the models the
// keys of an AI inference API may call, the tools and the scopes of the keys of an MCP server, the channels and
// the operations of the keys of an event broker proxy — what the studios of the extensions set on a key.
//
// The extensions enforce it from the metadata of the calling key, which the product writes on the subscription
// (Otoroshi copies it onto its keys):
//   - `ai_models_include`, `ai_models_exclude` (the LLM extension): regular expressions matched against the
//     model a call asks, `model`, `provider/model` or `provider###model`; blank restricts nothing;
//   - `mcp_tools_include`, `mcp_tools_exclude` (the LLM extension): regular expressions on the names of the
//     tools, a tool the key may not use hidden and refused; `mcp_scopes`: the scopes the key carries — a tool
//     the virtual server reserves to some scopes is offered to the keys carrying them;
//   - `event_brokers_scopes` (the Event Brokers extension): `<channel>:<operation>`, `*` standing for anything;
//     a channel the key may do nothing on does not exist for it.
//
// A subscription may have its own value for each part (`overrides.access`): its plan's otherwise. Pure.

export const ACCESS_MODES = ['all', 'selected', 'rules'];
export const CHANNEL_OPERATIONS = ['publish', 'subscribe', 'request'];
// the metadata of the keys the product writes for their access and their quotas: no field of a workspace
// writes them
export const ACCESS_METADATA = ['ai_models_include', 'ai_models_exclude', 'mcp_tools_include', 'mcp_tools_exclude', 'mcp_scopes', 'event_brokers_scopes'];
// the parts of the access, by type of api
export const ACCESS_PARTS = { ai: ['models'], mcp: ['tools', 'scopes'], events: ['channels'] };
const ALL_PARTS = ['models', 'tools', 'scopes', 'channels'];

const strings = (v) => [...new Set((Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\n,]/) : []).map((x) => String(x ?? '').trim()).filter(Boolean))];
const modeOf = (v) => (ACCESS_MODES.includes(v) ? v : 'all');

const defaultNames = () => ({ mode: 'all', selected: [], include: [], exclude: [] });
export const defaultChannels = () => ({ mode: 'all', selected: [], rules: [] });
export const defaultAccess = () => ({ models: defaultNames(), tools: defaultNames(), scopes: [], channels: defaultChannels() });

const normalizeNames = (n) => ({ mode: modeOf(n?.mode), selected: strings(n?.selected), include: strings(n?.include), exclude: strings(n?.exclude) });
const normalizeChannels = (c) => ({ mode: modeOf(c?.mode), selected: strings(c?.selected), rules: strings(c?.rules) });
const NORMALIZE = { models: normalizeNames, tools: normalizeNames, scopes: strings, channels: normalizeChannels };

export function normalizeAccess(input = {}) {
  const a = input && typeof input === 'object' ? input : {};
  return Object.fromEntries(ALL_PARTS.map((p) => [p, NORMALIZE[p](a[p])]));
}

// the parts a subscription has of its own: only those given
export function normalizeAccessOverride(input) {
  if (!input || typeof input !== 'object') return {};
  return Object.fromEntries(ALL_PARTS.filter((p) => input[p] !== undefined && input[p] !== null).map((p) => [p, NORMALIZE[p](input[p])]));
}

// what a subscription may do: its own parts, its plan's for the others
export function effectiveAccess(planAccess, override = {}) {
  const plan = normalizeAccess(planAccess);
  const own = normalizeAccessOverride(override);
  return { ...plan, ...own };
}

// a part restricts something
const restricts = (part, v) => (part === 'scopes' ? v.length > 0 : v.mode !== 'all');
export const restrictsAnything = (access, type) => (ACCESS_PARTS[type] || []).some((p) => restricts(p, normalizeAccess(access)[p]));

// the channels of an event broker proxy, with the operations each one offers
export function apiChannels(draft) {
  const out = new Map();
  for (const b of draft?.backends || [])
    for (const ch of b.kind === 'events' ? b.events?.channels || [] : [])
      if (ch?.name && ch.enabled !== false) out.set(ch.name, [...new Set([...(out.get(ch.name) || []), ...(ch.operations || [])])]);
  return [...out.entries()].map(([name, operations]) => ({ name, operations }));
}

const PATTERN_FORBIDDEN = /,/;
function regexProblem(p) {
  if (PATTERN_FORBIDDEN.test(p)) return `${p}: no comma in a rule`;
  try {
    new RegExp(p);
    return null;
  } catch {
    return `${p}: not a regular expression`;
  }
}
const CHANNEL_RULE = /^[^\s,:]+(:(\*|publish|subscribe|request))?$/;
const SCOPE = /^[^\s,]+$/;

const PARTS_LABEL = { models: 'models', tools: 'tools', scopes: 'scopes', channels: 'channels' };
const TYPE_LABEL = { models: 'an AI inference API', tools: 'an MCP server', scopes: 'an MCP server', channels: 'an event broker proxy' };

// what is wrong with an access — of a plan, or the parts of its own a subscription has — for an api of a type
export function accessProblems(access, type, draft, at, { partial = false } = {}) {
  const a = partial ? normalizeAccessOverride(access) : normalizeAccess(access);
  const out = [];
  for (const part of Object.keys(a)) {
    const v = a[part];
    const own = (ACCESS_PARTS[type] || []).includes(part);
    if (!own) {
      if (restricts(part, v)) out.push(`${at}: ${PARTS_LABEL[part]} are chosen for ${TYPE_LABEL[part]} only`);
      continue;
    }
    if (part === 'models' || part === 'tools') {
      const what = part === 'models' ? 'model' : 'tool';
      if (v.mode === 'selected' && !v.selected.length) out.push(`${at}: choose at least one ${what}, or every ${what}`);
      if (v.mode === 'selected') v.selected.filter((x) => x.includes(',')).forEach((x) => out.push(`${at}: ${x}: no comma in the name of a ${what}`));
      if (v.mode === 'rules') [...v.include, ...v.exclude].map(regexProblem).filter(Boolean).forEach((m) => out.push(`${at}: ${m}`));
    }
    if (part === 'scopes') v.filter((s) => !SCOPE.test(s)).forEach((s) => out.push(`${at}: ${s}: a scope has no space nor comma`));
    if (part === 'channels') {
      if (v.mode === 'selected') {
        if (!v.selected.length) out.push(`${at}: choose at least one operation of a channel, or every channel`);
        const channels = apiChannels(draft);
        for (const s of v.selected) {
          const [name, op] = s.split(':');
          const ch = channels.find((c) => c.name === name);
          if (!ch || !CHANNEL_OPERATIONS.includes(op)) out.push(`${at}: ${s}: not a channel and an operation of this API`);
          else if (!ch.operations.includes(op)) out.push(`${at}: ${s}: the channel ${name} does not offer ${op}`);
        }
      }
      if (v.mode === 'rules') {
        if (!v.rules.length) out.push(`${at}: write at least one rule, or choose every channel`);
        v.rules.filter((r) => !CHANNEL_RULE.test(r)).forEach((r) => out.push(`${at}: ${r}: a rule is <channel>:<operation>, * standing for anything`));
      }
    }
  }
  return out;
}

// a name as an expression matching it alone
export const exactPattern = (name) => String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function namesMetadata(v, prefix) {
  if (v.mode === 'selected') return { [`${prefix}_include`]: v.selected.map(exactPattern).join(',') };
  if (v.mode === 'rules') return { ...(v.include.length ? { [`${prefix}_include`]: v.include.join(',') } : {}), ...(v.exclude.length ? { [`${prefix}_exclude`]: v.exclude.join(',') } : {}) };
  return {};
}

// the metadata of the keys an access writes, for an api of a type: none for what restricts nothing
export function accessMetadata(access, type) {
  const a = normalizeAccess(access);
  const out = {};
  if (type === 'ai') Object.assign(out, namesMetadata(a.models, 'ai_models'));
  if (type === 'mcp') {
    Object.assign(out, namesMetadata(a.tools, 'mcp_tools'));
    if (a.scopes.length) out.mcp_scopes = a.scopes.join(',');
  }
  if (type === 'events') {
    if (a.channels.mode === 'selected') out.event_brokers_scopes = a.channels.selected.join(',');
    if (a.channels.mode === 'rules') out.event_brokers_scopes = a.channels.rules.join(',');
  }
  return out;
}

// what the portal and the console say of an access, for an api of a type: only what it restricts
export function accessSummary(access, type) {
  const a = normalizeAccess(access);
  const out = {};
  for (const part of ACCESS_PARTS[type] || []) {
    const v = a[part];
    if (!restricts(part, v)) continue;
    if (part === 'scopes') out.scopes = v;
    else if (part === 'channels') out.channels = v.mode === 'selected' ? { selected: v.selected } : { rules: v.rules };
    else out[part] = v.mode === 'selected' ? { selected: v.selected } : { include: v.include, exclude: v.exclude };
  }
  return out;
}
