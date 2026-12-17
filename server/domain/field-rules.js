// The rules of a typed metadata field, without the database: a value coerced to its type, the values of
// an object checked against its fields, and — for the metadata of a subscription — the fields of the
// workspace, of the API and of the plan merged, their values written in hard, and the ones a field
// puts on the key of the gateway.
//
// The values of the metadata stay in the product, but one thing: a field of a subscription given a
// name on the key (`key_name`) puts its value — given on the subscription, or written in hard on the
// field (`value`) — in the metadata of the ApiSubscription, which Otoroshi copies on the keys it mints
// for it. The application reads it there with the identity of its caller.

export const TYPES = ['string', 'text', 'number', 'boolean', 'date', 'url', 'email', 'enum'];
export const FIELD_KEY = /^[a-z][a-z0-9_.-]*$/;
// a name of the metadata of a key: what Otoroshi and the product put there themselves is not one
export const KEY_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
// the names the gateway, the extensions or the product put on a key: its access and quotas (plan-access.js), its AI budget
const RESERVED = new Set([
  'created_by', 'id_ref', 'api_id', 'plan_id', 'access_mode', 'plan_consumer', 'created_at', 'updated_at', 'user_profile',
  'ai_budget_ref', 'ai_models_include', 'ai_models_exclude', 'mcp_tools_include', 'mcp_tools_exclude', 'mcp_scopes', 'event_brokers_scopes', 'mcp_tools_quota', 'event_brokers_quota',
]);
export const reservedKeyName = (n) => RESERVED.has(n) || /^(apim_|otoroshi)/i.test(n);

// The metadata a subscription is given by hand, outside its fields, which its keys carry: each a name of the
// metadata of a key — not one the gateway, the extensions or the product put there, not one a field of the
// subscription puts there (taken) —, its value as text; an empty value is no entry. At most OWN_METADATA_MAX
export const OWN_METADATA_MAX = 50;
const OWN_VALUE_MAX = 4096;
export function normalizeOwnMetadata(input, taken = new Set()) {
  const errors = [];
  if (input !== null && input !== undefined && (typeof input !== 'object' || Array.isArray(input))) return { values: {}, errors: ['its metadata are an object of names and values'] };
  const values = {};
  for (const [raw, v] of Object.entries(input || {})) {
    const name = String(raw).trim();
    if (v === null || v === undefined || v === '') continue;
    if (typeof v === 'object') errors.push(`${name}: a value is text, a number or a boolean`);
    else if (!KEY_NAME.test(name)) errors.push(`${name}: a name of the metadata of a key is letters, digits, _ . -, 64 at most`);
    else if (reservedKeyName(name)) errors.push(`${name}: the gateway, its extensions or the product put that name on the keys`);
    else if (taken.has(name)) errors.push(`${name}: a field of the subscription puts that name on its keys`);
    else if (String(v).length > OWN_VALUE_MAX) errors.push(`${name}: a value is ${OWN_VALUE_MAX} characters at most`);
    else values[name] = String(v);
  }
  if (Object.keys(values).length > OWN_METADATA_MAX) errors.push(`${OWN_METADATA_MAX} entries at most`);
  return { values, errors };
}

export function coerce(f, v) {
  if (v === undefined || v === null || v === '') return null;
  switch (f.type) {
    case 'number': {
      const n = Number(v);
      if (Number.isNaN(n)) throw new Error('must be a number');
      return n;
    }
    case 'boolean':
      return v === true || v === 'true';
    case 'date':
      if (Number.isNaN(new Date(v).getTime())) throw new Error('must be a date');
      return String(v).slice(0, 10);
    case 'url':
      try {
        new URL(v);
      } catch (e) {
        throw new Error('must be a url');
      }
      return String(v);
    case 'email':
      if (!/^[^@\s]+@[^@\s]+$/.test(v)) throw new Error('must be an email');
      return String(v);
    case 'enum':
      if (!(f.options || []).includes(v)) throw new Error(`must be one of ${(f.options || []).join(', ')}`);
      return v;
    default:
      return String(v);
  }
}

// a value written in hard on the field: every object of its scope has it, nobody gives it
export const isFixed = (f) => f?.value !== undefined && f?.value !== null && f?.value !== '';

// ---------------------------------------------------------------- values computed

// A field of a subscription whose value is computed for each one, from what it belongs to: an expression
// the administrator writes — `${team.name}`, `acme-${application.metadata.cost_center}`, `${user.email}`.
// What it reads: its application (id, name, client_id, metadata), the team of the application (id, name,
// metadata), the person who asked for it (email, name, the metadata of their membership), its API (id,
// name, version, slug, metadata), its plan (id, name, metadata), the subscription (id, name). Nothing is
// implied: an email lands on a key because a field says so
export const COMPUTED_MAX = 500;
const COMPUTED_VAR = /\$\{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*\}/g;
const COMPUTED_PATH = /^(application\.(id|name|client_id)|team\.(id|name)|user\.(email|name)|api\.(id|name|version|slug)|plan\.(id|name)|subscription\.(id|name)|(application|team|user|api|plan)\.metadata\.[A-Za-z0-9_.-]+)$/;
export const COMPUTED_KINDS = ['application', 'team', 'user', 'api', 'plan', 'subscription'];
export const isComputed = (f) => typeof f?.computed === 'string' && f.computed.trim() !== '';

// the paths an expression reads: application.name, team.metadata.region…
export const computedPaths = (expr) => [...String(expr || '').matchAll(COMPUTED_VAR)].map((m) => m[1]);

export function computedProblems(expr) {
  const e = String(expr || '');
  if (e.length > COMPUTED_MAX) return [`its expression has ${COMPUTED_MAX} characters at most`];
  const paths = computedPaths(e);
  if (!paths.length) return ['its expression reads nothing: ${application.name}, ${team.name}, ${user.email}… — a value written in hard otherwise'];
  const unknown = paths.filter((p) => !COMPUTED_PATH.test(p));
  return unknown.length ? [`its expression reads what is not known: ${unknown.join(', ')} — application, team, user, api, plan: their id, name and metadata.<key>; user.email; api.version, api.slug; application.client_id; subscription.id, subscription.name`] : [];
}

// one path read in the context of a subscription: what it names, as text — nothing when it has none
function readPath(path, context) {
  const [kind, attr, ...rest] = path.split('.');
  const obj = context?.[kind];
  if (!obj) return '';
  const v = attr === 'metadata' ? obj.metadata?.[rest.join('.')] : obj[attr];
  if (v === undefined || v === null) return '';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

// the value of an expression for a subscription; empty when everything it reads is empty
export function renderComputed(expr, context) {
  let read = false;
  const out = String(expr || '').replace(COMPUTED_VAR, (_, path) => {
    const v = readPath(path, context);
    if (v !== '') read = true;
    return v;
  });
  return read ? out : '';
}

// validates the declared keys and keeps the undeclared ones untouched (an escape hatch must not
// destroy what it does not know). `only` restricts to a subset (e.g. the fields a requester fills). A
// field written in hard is not kept with the values: it is the field's
export function validateValues(fields, values = {}, { only = null, requireAll = true } = {}) {
  const out = { ...(values || {}) };
  const errors = [];
  for (const f of fields) {
    if (isFixed(f) || isComputed(f)) {
      delete out[f.key];
      continue;
    }
    if (only && !only(f)) continue;
    try {
      const v = coerce(f, values?.[f.key]);
      if (v === null) {
        delete out[f.key];
        if (f.required && requireAll) errors.push({ key: f.key, message: `${f.label || f.key} is required` });
      } else out[f.key] = v;
    } catch (e) {
      errors.push({ key: f.key, message: `${f.label || f.key} ${e.message}` });
    }
  }
  return { values: out, errors };
}

// the values of an object as they hold: the ones given, the ones written in hard on its fields, and — given
// the context of a subscription — the ones computed
export function effectiveValues(fields, values = {}, context = null) {
  const out = { ...(values || {}) };
  for (const f of fields) {
    if (isFixed(f)) out[f.key] = f.value;
    else if (isComputed(f)) {
      const v = context ? renderComputed(f.computed, context) : '';
      if (v !== '') out[f.key] = v;
      else delete out[f.key];
    }
  }
  return out;
}

// ---------------------------------------------------------------- the definitions of the fields

const asArray = (x) => (Array.isArray(x) ? x : []);

// a field as an API or a plan declares it in its draft: the same model as the workspace's
export function normalizeFieldDef(f = {}) {
  const type = TYPES.includes(f.type) ? f.type : 'string';
  const options = type === 'enum' ? asArray(f.options).map(String) : [];
  const def = {
    key: String(f.key || '').trim(),
    label: String(f.label || f.key || '').trim(),
    type,
    options,
    required: !!f.required,
    portal: !!f.portal,
    help: String(f.help || ''),
  };
  let value = f.value ?? null;
  try {
    value = coerce({ type, options }, value);
  } catch (e) {
    // kept as given: the validation says what is wrong with it
  }
  if (value !== null) def.value = value;
  if (isComputed(f)) def.computed = f.computed.trim();
  const keyName = String(f.key_name || '').trim();
  if (keyName) def.key_name = keyName;
  return def;
}

export const normalizeFieldDefs = (list) => asArray(list).map(normalizeFieldDef);

// what is wrong with a list of fields — of the subscriptions of a workspace, an API or a plan
export function fieldProblems(fields, where = 'subscription metadata') {
  const out = [];
  const keys = new Set();
  const names = new Set();
  for (const f of asArray(fields)) {
    const at = `${where}: field ${f.key || '(no key)'}`;
    if (!FIELD_KEY.test(f.key || '')) out.push(`${at}: its key is lowercase letters, digits, _ . -`);
    if (keys.has(f.key)) out.push(`${at}: declared twice`);
    keys.add(f.key);
    if (!TYPES.includes(f.type || 'string')) out.push(`${at}: unknown type ${f.type}`);
    if (f.type === 'enum' && !asArray(f.options).length) out.push(`${at}: an enum needs options`);
    if (isFixed(f)) {
      try {
        coerce(f, f.value);
      } catch (e) {
        out.push(`${at}: its value written in hard ${e.message}`);
      }
    }
    if (isComputed(f)) {
      if (isFixed(f)) out.push(`${at}: a value written in hard or computed, not both`);
      if (f.portal) out.push(`${at}: a value computed is asked to nobody`);
      for (const p of computedProblems(f.computed)) out.push(`${at}: ${p}`);
    }
    if (f.key_name) {
      if (!KEY_NAME.test(f.key_name)) out.push(`${at}: its name on the key is letters, digits, _ . - (64 at most)`);
      else if (reservedKeyName(f.key_name)) out.push(`${at}: ${f.key_name} is a name the gateway or the product puts on a key itself`);
      if (names.has(f.key_name)) out.push(`${at}: the name ${f.key_name} is given to another field on the key`);
      names.add(f.key_name);
    }
  }
  return out;
}

// the fields of the subscriptions of a plan: the workspace's, the API's, the plan's — a field of the
// same key declared further down takes the place of the one above, where it stood. Each says where it
// comes from, and what it takes the place of
export function mergeFields(levels) {
  const out = [];
  for (const { origin, fields } of levels) {
    for (const f of asArray(fields)) {
      const i = out.findIndex((x) => x.key === f.key);
      const field = { ...f, origin };
      if (i >= 0) out[i] = { ...field, overrides: out[i].origin };
      else out.push(field);
    }
  }
  return out;
}

// what a subscription puts on its keys: the fields given a name there, with a value — computed in the context
// of the subscription for the ones that are
export function keyMetadata(fields, values = {}, context = null) {
  const all = effectiveValues(fields, values, context);
  const out = {};
  for (const f of fields) {
    if (!f.key_name) continue;
    const v = all[f.key];
    if (v === undefined || v === null || v === '') continue;
    out[f.key_name] = typeof v === 'string' ? v : String(v);
  }
  return out;
}

// what decides the metadata of the keys, whatever the values: the fields given a name on the key, and
// what they write in hard — two lists that differ change the keys
export const keyDefinitions = (fields) =>
  asArray(fields)
    .filter((f) => f.key_name)
    .map((f) => ({ key: f.key, key_name: f.key_name, type: f.type || 'string', value: isFixed(f) ? f.value : null, computed: isComputed(f) ? f.computed.trim() : null }))
    .sort((a, b) => a.key_name.localeCompare(b.key_name));

// the paths the fields on the key of a subscription compute from
export const keyComputedPaths = (fields) => [...new Set(asArray(fields).filter((f) => f.key_name && isComputed(f)).flatMap((f) => computedPaths(f.computed)))];

// the paths of an object that changed between two of its states: name, client_id…, and each metadata.<key>
export function changedPaths(kind, before = {}, after = {}) {
  const out = [];
  for (const attr of ['id', 'name', 'client_id', 'email', 'version', 'slug']) if ((before?.[attr] ?? null) !== (after?.[attr] ?? null)) out.push(`${kind}.${attr}`);
  const keys = new Set([...Object.keys(before?.metadata || {}), ...Object.keys(after?.metadata || {})]);
  for (const k of keys) if (JSON.stringify(before?.metadata?.[k] ?? null) !== JSON.stringify(after?.metadata?.[k] ?? null)) out.push(`${kind}.metadata.${k}`);
  return out;
}
