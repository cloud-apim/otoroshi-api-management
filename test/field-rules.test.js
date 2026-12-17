// The rules of the metadata fields of the subscriptions, without a database: values written in hard,
// the fields of the workspace, the API and the plan merged, what lands on the keys of the gateway.

import { describe, expect, test } from 'bun:test';
import { changedPaths, computedProblems, effectiveValues, fieldProblems, keyComputedPaths, keyDefinitions, keyMetadata, mergeFields, normalizeFieldDef, normalizeOwnMetadata, OWN_METADATA_MAX, renderComputed, validateValues } from '../server/domain/field-rules.js';

const ws = [
  { key: 'tier', label: 'Tier', type: 'enum', options: ['gold', 'silver'], portal: true, key_name: 'tier' },
  { key: 'partner', label: 'Partner', type: 'string', value: 'acme', key_name: 'partner' },
  { key: 'contract', label: 'Contract', type: 'string', required: true },
];

describe('the fields of a subscription', () => {
  test('merged by their key: the plan’s over the API’s over the workspace’s, where the field stood', () => {
    const merged = mergeFields([
      { origin: 'workspace', fields: ws },
      { origin: 'api', fields: [{ key: 'region', type: 'string', key_name: 'region' }] },
      { origin: 'plan', fields: [{ key: 'tier', type: 'string', value: 'gold', key_name: 'level' }] },
    ]);
    expect(merged.map((f) => [f.key, f.origin, f.overrides || null])).toEqual([
      ['tier', 'plan', 'workspace'],
      ['partner', 'workspace', null],
      ['contract', 'workspace', null],
      ['region', 'api', null],
    ]);
  });

  test('a value written in hard: neither asked, nor required, nor kept with the values — the field’s', () => {
    const checked = validateValues(ws, { tier: 'gold', partner: 'forged', contract: 'C-1', other: 'kept' });
    expect(checked).toEqual({ values: { tier: 'gold', contract: 'C-1', other: 'kept' }, errors: [] });
    expect(validateValues(ws, {}).errors.map((e) => e.key)).toEqual(['contract']);
    expect(effectiveValues(ws, { tier: 'gold' })).toEqual({ tier: 'gold', partner: 'acme' });
  });

  test('on the key: the fields given a name there, with a value, as strings', () => {
    const fields = [...ws, { key: 'seats', type: 'number', key_name: 'seats' }, { key: 'beta', type: 'boolean', key_name: 'beta' }];
    expect(keyMetadata(fields, { tier: 'silver', contract: 'C-1', seats: 12, beta: false })).toEqual({ tier: 'silver', partner: 'acme', seats: '12', beta: 'false' });
    expect(keyMetadata(fields, {})).toEqual({ partner: 'acme' });
    // what the keys depend on: the names and what is written in hard, not the help nor the labels
    expect(keyDefinitions(ws)).toEqual(keyDefinitions(ws.map((f) => ({ ...f, help: 'other', label: 'other' }))));
    expect(keyDefinitions(ws)).not.toEqual(keyDefinitions(ws.map((f) => (f.key === 'partner' ? { ...f, value: 'other' } : f))));
  });

  test('what is wrong: a key, a name the gateway or the product puts on a key, a value of another type, a name twice', () => {
    expect(fieldProblems([{ key: 'Bad', type: 'string' }])).toEqual(['subscription metadata: field Bad: its key is lowercase letters, digits, _ . -']);
    expect(fieldProblems([{ key: 'a', type: 'string', key_name: 'created_by' }])[0]).toContain('created_by is a name the gateway or the product puts on a key itself');
    expect(fieldProblems([{ key: 'a', type: 'string', key_name: 'apim_x' }])[0]).toContain('apim_x is a name');
    expect(fieldProblems([{ key: 'a', type: 'number', value: 'many' }])[0]).toContain('its value written in hard must be a number');
    expect(fieldProblems([{ key: 'a', type: 'string', key_name: 'x' }, { key: 'b', type: 'string', key_name: 'x' }])[0]).toContain('the name x is given to another field on the key');
    expect(fieldProblems(ws)).toEqual([]);
  });

  test('the metadata a subscription is given by hand: names of the metadata of a key, not reserved, not a field’s; values as text', () => {
    expect(normalizeOwnMetadata({ tenant: 'acme', seats: 12, beta: true, empty: '', gone: null })).toEqual({ values: { tenant: 'acme', seats: '12', beta: 'true' }, errors: [] });
    expect(normalizeOwnMetadata({ ' tenant ': 'acme' }).values).toEqual({ tenant: 'acme' });
    const refused = normalizeOwnMetadata({ apim_subscription_id: 'x', ai_budget_ref: 'b', otoroshi_x: 'y', 'bad name': 'v', tier: 'gold', nested: { a: 1 } }, new Set(['tier'])).errors.join(' | ');
    for (const n of ['apim_subscription_id', 'ai_budget_ref', 'otoroshi_x']) expect(refused).toContain(`${n}: the gateway, its extensions or the product put that name on the keys`);
    expect(refused).toContain('bad name: a name of the metadata of a key');
    expect(refused).toContain('tier: a field of the subscription puts that name on its keys');
    expect(refused).toContain('nested: a value is text, a number or a boolean');
    expect(normalizeOwnMetadata(['a']).errors[0]).toContain('an object of names and values');
    expect(normalizeOwnMetadata({ v: 'x'.repeat(5000) }).errors[0]).toContain('characters at most');
    const many = Object.fromEntries(Array.from({ length: OWN_METADATA_MAX + 1 }, (_, i) => [`k${i}`, 'v']));
    expect(normalizeOwnMetadata(many).errors).toContain(`${OWN_METADATA_MAX} entries at most`);
  });

  test('a field as a draft declares it: typed, its value coerced, nothing said left out', () => {
    expect(normalizeFieldDef({ key: 'seats', type: 'number', value: '12', key_name: ' seats ' })).toEqual({ key: 'seats', label: 'seats', type: 'number', options: [], required: false, portal: false, help: '', value: 12, key_name: 'seats' });
    expect(normalizeFieldDef({ key: 'x', type: 'nope' })).toEqual({ key: 'x', label: 'x', type: 'string', options: [], required: false, portal: false, help: '' });
  });
});

describe('values computed for each subscription', () => {
  const context = {
    application: { id: 'app_1', name: 'Ledger client', client_id: null, metadata: { cost_center: 'C42', 'cost.code': 'X' } },
    team: { id: 'team_1', name: 'Acme', metadata: {} },
    user: { email: 'ann@acme.test', name: 'Ann', metadata: { country: 'FR' } },
    api: { id: 'api_1', name: 'Ledger', version: '1.0.0', slug: 'ledger', metadata: {} },
    plan: { id: 'plan_1', name: 'Gold', metadata: { tier: 'gold' } },
    subscription: { id: 'sub_1', name: 'CI' },
  };
  const fields = [
    { key: 'org', type: 'string', computed: '${team.name}', key_name: 'org' },
    { key: 'billing', type: 'string', computed: '${team.name}/${application.metadata.cost.code}', key_name: 'billing' },
    { key: 'country', type: 'string', computed: '${user.metadata.country}' },
    { key: 'none', type: 'string', computed: '${team.metadata.region}', key_name: 'region' },
  ];

  test('an expression read in the context of a subscription; nothing read, no value', () => {
    expect(renderComputed('${team.name}', context)).toBe('Acme');
    expect(renderComputed('cc-${application.metadata.cost_center}-${plan.metadata.tier}', context)).toBe('cc-C42-gold');
    expect(renderComputed('${ subscription.name }', context)).toBe('CI');
    expect(renderComputed('x-${team.metadata.region}', context)).toBe('');
    expect(renderComputed('${user.email}', { ...context, user: null })).toBe('');
  });

  test('on the keys when given a name there, never asked, never kept with the values', () => {
    expect(keyMetadata(fields, {}, context)).toEqual({ org: 'Acme', billing: 'Acme/X' });
    expect(effectiveValues(fields, {}, context)).toEqual({ org: 'Acme', billing: 'Acme/X', country: 'FR' });
    expect(validateValues(fields, { org: 'given', other: 1 }).values).toEqual({ other: 1 });
    expect(keyComputedPaths(fields)).toEqual(['team.name', 'application.metadata.cost.code', 'team.metadata.region']);
    expect(keyDefinitions(fields).find((d) => d.key === 'org').computed).toBe('${team.name}');
  });

  test('what an expression may read is checked; a field computed is asked to nobody', () => {
    expect(computedProblems('${team.name} ${user.email}')).toEqual([]);
    expect(computedProblems('${team.password}')[0]).toContain('team.password');
    expect(computedProblems('just text')[0]).toContain('reads nothing');
    expect(fieldProblems([{ key: 'x', type: 'string', computed: '${team.name}', value: 'y' }])[0]).toContain('not both');
    expect(fieldProblems([{ key: 'x', type: 'string', computed: '${team.name}', portal: true }])[0]).toContain('asked to nobody');
    expect(normalizeFieldDef({ key: 'org', computed: ' ${team.name} ', key_name: 'org' })).toMatchObject({ computed: '${team.name}', key_name: 'org' });
  });

  test('what changed on an object, path by path', () => {
    expect(changedPaths('team', { name: 'Acme', metadata: { a: 1 } }, { name: 'Acme Corp', metadata: { a: 1 } })).toEqual(['team.name']);
    expect(changedPaths('application', { metadata: { a: 1 } }, { metadata: { a: 2, b: 3 } })).toEqual(['application.metadata.a', 'application.metadata.b']);
  });
});
