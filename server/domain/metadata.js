// One metadata mechanism, with the scope as a parameter: same model, same screen, same api
// for a workspace, an api, a plan, a subscription or an application. Fields are typed — the type
// drives rendering and validation — and values stay in the product, but the fields of a subscription
// given a name on the key: their values land on the keys of the gateway (field-rules.js).

import { db, newId } from '../db/index.js';
import { badRequest } from '../http/router.js';
import { audit } from './audit.js';
import { TYPES as FIELD_TYPES, coerce, fieldProblems, isComputed, isFixed, keyDefinitions, validateValues } from './field-rules.js';
export { validateValues } from './field-rules.js';

// member: a person in a workspace — the fields marked for the portal are what it asks the people who join
export const SCOPES = ['workspace', 'api', 'plan', 'subscription', 'application', 'member'];
export const TYPES = FIELD_TYPES;

export async function listFields(workspaceId, scope = null) {
  return db`select * from metadata_fields where workspace_id = ${workspaceId}
    and (${scope}::text is null or scope = ${scope}) order by scope, position, key`;
}

// the label and the help of a field in other languages, the ones given only
function translationsOf(f) {
  const t = f.translations && typeof f.translations === 'object' ? f.translations : {};
  const out = {};
  for (const [lang, v] of Object.entries(t)) {
    if (!/^[a-z]{2}(-[a-z0-9]+)?$/i.test(lang) || !v || typeof v !== 'object') continue;
    const entry = {};
    if (typeof v.label === 'string' && v.label.trim()) entry.label = v.label.trim();
    if (typeof v.help === 'string' && v.help.trim()) entry.help = v.help.trim();
    if (Object.keys(entry).length) out[lang] = entry;
  }
  return out;
}

// the whole set is replaced at once: the field list is a document the admin edits
export async function saveFields(ctx, workspaceId, fields) {
  if (!Array.isArray(fields)) throw badRequest('expected a list of fields');
  const seen = new Set();
  for (const f of fields) {
    if (!SCOPES.includes(f.scope)) throw badRequest(`unknown scope ${f.scope}`);
    if (!TYPES.includes(f.type || 'string')) throw badRequest(`unknown type ${f.type}`);
    if (!/^[a-z][a-z0-9_.-]*$/.test(f.key || '')) throw badRequest(`invalid key "${f.key}": lowercase letters, digits, _ . -`);
    if (seen.has(`${f.scope}:${f.key}`)) throw badRequest(`duplicate key ${f.scope}:${f.key}`);
    if (f.type === 'enum' && !(f.options || []).length) throw badRequest(`enum field ${f.key} needs options`);
    // a value written in hard, a name on the key: the fields of a subscription only
    if (f.scope !== 'subscription' && (isFixed(f) || f.key_name || isComputed(f))) throw badRequest(`field ${f.scope}:${f.key}: a value written in hard or computed, and a name on the key, are for the fields of a subscription`);
    seen.add(`${f.scope}:${f.key}`);
  }
  const problems = fieldProblems(fields.filter((f) => f.scope === 'subscription'), 'the subscriptions of the workspace');
  if (problems.length) throw badRequest(problems.join('; '));
  await db.begin(async (tx) => {
    await tx`delete from metadata_fields where workspace_id = ${workspaceId}`;
    for (const [i, f] of fields.entries()) {
      const value = isFixed(f) ? coerce(f, f.value) : null;
      await tx`insert into metadata_fields (id, workspace_id, scope, key, label, type, options, required, portal, help, position, translations, value, key_name, computed)
        values (${f.id || newId('mf')}, ${workspaceId}, ${f.scope}, ${f.key}, ${f.label || f.key}, ${f.type || 'string'}, ${f.options || []},
          ${!!f.required}, ${!!f.portal}, ${f.help || ''}, ${f.position ?? i}, ${translationsOf(f)}, ${value}, ${f.key_name ? String(f.key_name).trim() : null}, ${isComputed(f) ? f.computed.trim() : null})`;
    }
  });
  await audit(ctx, { action: 'metadata.fields.update', workspaceId, entityKind: 'workspace', entityId: workspaceId, summary: `${fields.length} metadata fields defined` });
  return listFields(workspaceId);
}

export async function checkValues(workspaceId, scope, values, opts) {
  const fields = await listFields(workspaceId, scope);
  const res = validateValues(fields, values, opts);
  if (res.errors.length) throw badRequest(`invalid metadata: ${res.errors.map((e) => e.message).join(', ')}`, { errors: res.errors });
  return res.values;
}
