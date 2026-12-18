// Unit tests of the model and the projection — no database, no gateway.
import { describe, expect, test } from 'bun:test';
import { defaultDraft, normalizeDraft, validateDraft, resolutionOrder, plansAreEquivalent, defaultPlan, termEnd, termOf, termMs, normalizeDomainPatterns, domainAllowed, suggestDomain } from '../server/domain/model.js';
import { degradationCodes, remindersFor, startDates } from '../server/domain/subscriptions.js';
import { buildOtoroshiApi, derivedEntities, buildOtoroshiSubscription, restrictionsFor, restrictionPath, rateLimitingFor, comparableApi, THREAT_PRESET, threatFromPreset, threatPresetConfig } from '../server/otoroshi/projection.js';
import { diff } from '../server/domain/diff.js';
import { maskUrl } from '../server/domain/ingest.js';

function draft(plans = []) {
  return normalizeDraft({
    entrypoint: { domain: 'pets.oto.tools', contextPath: '/v1' },
    backends: [{ id: 'b1', name: 'echo', targets: [{ hostname: 'echo', port: 8080 }] }],
    flows: [{ id: 'f1', name: 'flow', plugins: [] }],
    resources: [
      { id: 'r_pets', name: 'Pets', path: '/pets', methods: ['GET'], backendId: 'b1', flowId: 'f1' },
      { id: 'r_store', name: 'Store', path: '/store', backendId: 'b1', flowId: 'f1', exact: true },
    ],
    plans,
  });
}

describe('validation', () => {
  test('an api without a published or deprecated plan is closed, and says so', () => {
    const v = validateDraft(draft([defaultPlan({ status: 'staging' })]));
    expect(v.ok).toBe(true);
    expect(v.warnings.map((w) => w.code)).toContain('no_served_plan');
    // a deprecated plan is still served
    expect(validateDraft(draft([defaultPlan({ status: 'deprecated' })])).warnings.map((w) => w.code)).not.toContain('no_served_plan');
  });

  test('two keyless or jwt plans that can both match need a selection, the plan without one last', () => {
    const jwt = (id) => defaultPlan({ id, name: id, status: 'published', auth: { kind: 'jwt', config: { verifier: 'v' } } });
    expect(validateDraft(draft([jwt('a'), jwt('b')])).ok).toBe(false);
    const gold = { ...jwt('gold'), selection: [{ path: '$.token.tier', value: 'gold' }] };
    const v = validateDraft(draft([gold, jwt('free')]));
    expect(v.ok).toBe(true);
    expect(v.warnings.map((w) => w.code)).not.toContain('selection_shadowed');
    // the plan without selection first would take every caller
    expect(validateDraft(draft([jwt('free'), gold])).warnings.map((w) => w.code)).toContain('selection_shadowed');
    // a deprecated plan is served: it counts
    expect(validateDraft(draft([jwt('a'), { ...jwt('b'), status: 'deprecated' }])).ok).toBe(false);
    // two apikey plans are told apart by the key itself, and take no selection
    const key = (id) => defaultPlan({ id, status: 'published' });
    expect(validateDraft(draft([key('a'), key('b')])).ok).toBe(true);
    expect(validateDraft(draft([{ ...key('a'), selection: [{ path: '$.request.ip', value: 'x' }] }])).ok).toBe(false);
  });

  test('the request id of the gateway is sent to the backends, unless the api says otherwise', () => {
    const snap = (settings) => ({ api: { id: 'api_1', name: 'x', version: '1' }, draft: { ...draft([]), settings: { ...draft([]).settings, ...settings } } });
    const plugins = (s) => buildOtoroshiApi(snap(s)).flows[0].plugins.map((p) => p.plugin);
    expect(plugins({})).toContain('cp:otoroshi.next.plugins.OtoroshiHeadersIn');
    expect(plugins({ correlationId: false })).not.toContain('cp:otoroshi.next.plugins.OtoroshiHeadersIn');
  });

  test('the selection, the counter failure strategy and the circuit breaker are projected on the plan', () => {
    const p = defaultPlan({ id: 'gold', status: 'published', auth: { kind: 'jwt', config: { verifier: 'v' } }, selection: [{ path: '$.token.tier', value: 'gold' }], counterFailure: 'deny', circuitBreaker: 'subscription' });
    const plan = buildOtoroshiApi({ api: { id: 'api_1', name: 'x', version: '1' }, draft: draft([p]) }).plans[0];
    expect(plan.selection).toEqual([{ path: '$.token.tier', value: 'gold' }]);
    expect(plan.counter_failure).toEqual({ mode: 'deny' });
    expect(plan.circuit_breaker_scope).toBe('consumer');
    expect(plan.metadata).toEqual({ apim_unit: 'calls' });
    expect(validateDraft(draft([p])).warnings.map((w) => w.code)).not.toContain('not_enforced');
  });

  test('a token or budget plan is refused without an llm backend', () => {
    const v = validateDraft(draft([defaultPlan({ status: 'published', unit: 'tokens' })]));
    expect(v.ok).toBe(false);
  });

  test('a resource pointing to an unknown backend is an error', () => {
    const d = draft([defaultPlan({ status: 'published' })]);
    d.resources[0].backendId = 'nope';
    expect(validateDraft(d).ok).toBe(false);
  });

  test('resolution order follows the extractor indexes, keyless last', () => {
    const order = resolutionOrder(
      draft([
        defaultPlan({ id: 'k', status: 'published', auth: { kind: 'keyless' } }),
        defaultPlan({ id: 'j', status: 'published', auth: { kind: 'jwt', config: { verifier: 'v' } } }),
        defaultPlan({ id: 'a', status: 'published', auth: { kind: 'apikey' } }),
      ])
    ).map((o) => o.id);
    expect(order).toEqual(['a', 'j', 'k']);
  });

  test('transfer equivalence is the auth mechanism', () => {
    expect(plansAreEquivalent(defaultPlan({ auth: { kind: 'apikey' } }), defaultPlan({ auth: { kind: 'apikey' } }))).toBe(true);
    expect(plansAreEquivalent(defaultPlan({ auth: { kind: 'apikey' } }), defaultPlan({ auth: { kind: 'jwt' } }))).toBe(false);
  });
});

describe('projection', () => {
  test('resource filtering: allowed list first, the rest is forbidden', () => {
    const d = draft();
    const r = restrictionsFor({ resourceFilter: { mode: 'only', resources: ['r_pets', 'r_store'] } }, d);
    expect(r.enabled).toBe(true);
    // with allowLast=true Otoroshi never reads the allowed list
    expect(r.allowLast).toBe(false);
    // the paths are regexes Otoroshi matches against the whole request path
    expect(r.allowed).toEqual([
      { method: 'GET', path: '/v1/pets(/.*)?', authorized_entity: null },
      { method: '*', path: '/v1/store', authorized_entity: null },
    ]);
    expect(r.forbidden).toEqual([{ method: '*', path: '/.*', authorized_entity: null }]);
    const matches = (re, path) => new RegExp(`^(?:${re})$`).test(path);
    expect(matches(r.allowed[0].path, '/v1/pets/42')).toBe(true);
    expect(matches(r.allowed[0].path, '/v1/pets')).toBe(true);
    expect(matches(r.allowed[0].path, '/v1/petshop')).toBe(false);
    expect(matches(restrictionPath('/v1/users/:id', true), '/v1/users/42')).toBe(true);
    expect(matches(restrictionPath('/v1.2/a+b', true), '/v1x2/a+b')).toBe(false);
    expect(matches(restrictionPath('', false), '/')).toBe(true);
    expect(restrictionsFor({ resourceFilter: { mode: 'all', resources: [] } }, d).enabled).toBe(false);
  });

  test('rate limit and quotas become a fixed window strategy', () => {
    const s = rateLimitingFor({ rateLimit: { enabled: true, calls: 500, windowMs: 60000 }, quota: { daily: 1000, monthly: null } }).strategy;
    expect(s).toEqual({ id: 'FixedWindowStrategyConfig', windowDurationMs: 60000, quota: { window: 500, daily: 1000, monthly: 10000000 } });
  });

  test('the api entity is managed as code and never carries portal-only data', () => {
    const plan = defaultPlan({ id: 'p', status: 'published', usageStatement: { enabled: true, required: true, prompt: 'SECRET-PROMPT' }, pricing: { kind: 'paid', amount: 42 } });
    const d = draft([plan]);
    d.asyncapi = { content: 'asyncapi: 3.0.0\ninfo:\n  title: SECRET-CHANNELS\n  version: 1.0.0', format: 'yaml' };
    d.mcpDescriptor = { content: JSON.stringify({ tools: [{ name: 'SECRET-TOOL', inputSchema: { type: 'object' } }] }) };
    const e = buildOtoroshiApi({ api: { id: 'api_1', name: 'Pets', version: '1.0.0', workspace_id: 'ws', tags: [], translations: { name: { fr: 'SECRET-ANIMAUX' } }, image: { url: 'https://SECRET-IMAGE' } }, draft: d }, { snapshotId: 'snap_1', snapshotNumber: 3 });
    expect(e.metadata.created_by).toBe('external=otoroshi-api-management');
    expect(e.metadata.deployment_ref).toBe('snap_1');
    expect(e.contextPath).toBe('/v1');
    expect(e.state).toBe('published');
    expect(e.documentation).toBeNull();
    expect(JSON.stringify(e)).not.toContain('SECRET-PROMPT');
    expect(JSON.stringify(e)).not.toContain('SECRET-CHANNELS');
    expect(JSON.stringify(e)).not.toContain('SECRET-TOOL');
    // what the portal shows of it beside its name: its name by language, its image
    expect(JSON.stringify(e)).not.toContain('SECRET-ANIMAUX');
    expect(JSON.stringify(e)).not.toContain('SECRET-IMAGE');
    expect(JSON.stringify(e.plans)).not.toContain('"price"');
    expect(e.routes.map((r) => r.frontend.domains[0])).toEqual(['/pets', '/store']);
  });

  test('a shared policy group is expanded inline from the version the snapshot froze', () => {
    const d = draft([defaultPlan({ status: 'published' })]);
    d.flows[0].plugins = [{ plugin: 'cp:a', config: {} }, { group: 'pg_1', version: 2 }];
    const groups = { 'pg_1@2': { name: 'company', plugins: [{ plugin: 'cp:headers', config: { v: 2 } }, { plugin: 'cp:cors', config: {} }] } };
    const e = buildOtoroshiApi({ api: { id: 'a', name: 'x', version: '1', workspace_id: 'ws' }, draft: d, policyGroups: groups });
    expect(e.flows[0].plugins.map((p) => p.plugin)).toEqual(['cp:a', 'cp:headers', 'cp:cors', 'cp:otoroshi.next.plugins.OtoroshiHeadersIn']);
    // a snapshot that does not carry the pinned version cannot be projected
    expect(() => buildOtoroshiApi({ api: { id: 'a', name: 'x', version: '1', workspace_id: 'ws' }, draft: d, policyGroups: {} })).toThrow(/pg_1 v2/);
    // a floating reference is refused at validation
    d.flows[0].plugins[1].version = null;
    expect(validateDraft(d).ok).toBe(false);
  });

  test('only an active subscription is projected as enabled', () => {
    for (const [status, wanted] of [['active', 'enabled'], ['suspended', 'disabled'], ['pending', 'disabled']]) {
      const s = buildOtoroshiSubscription({ id: 's', status, application_id: 'app', workspace_id: 'ws', plan_id: 'p', api_id: 'a', auth_kind: 'apikey', dates: {} }, { application: { name: 'x' } });
      expect(s.status).toBe(wanted);
      expect(s.metadata.id_ref).toBe('app');
    }
  });

  test('drift comparison ignores what the gateway adds and key order', () => {
    const d = draft([defaultPlan({ id: 'p', status: 'published' })]);
    const e = buildOtoroshiApi({ api: { id: 'api_1', name: 'Pets', version: '1', workspace_id: 'ws' }, draft: d });
    const fromGateway = JSON.parse(JSON.stringify({ ...e, deployments: [{ id: 'x' }], metadata: { ...e.metadata, created_at: 'now' } }));
    fromGateway.backends[0].backend.targets[0] = Object.fromEntries(Object.entries(fromGateway.backends[0].backend.targets[0]).reverse());
    expect(diff(comparableApi(e), comparableApi(fromGateway))).toEqual([]);
    fromGateway.routes[0].frontend.methods = ['GET', 'DELETE'];
    expect(diff(comparableApi(e), comparableApi(fromGateway)).map((c) => c.path)).toEqual(['routes[Pets].methods']);
  });
});

describe('usage price', () => {
  const metered = (pricing) => defaultPlan({ name: 'metered', status: 'published', pricing: { kind: 'paid', amount: 0, currency: 'EUR', interval: 'month', ...pricing } });
  test('a usage price names its metered price and its meter, on a paid plan; it never reaches the gateway', () => {
    const ok = metered({ usage: { enabled: true, priceRef: 'price_m', meterEventName: 'api_calls' } });
    expect(validateDraft(draft([ok])).ok).toBe(true);
    const errors = (p) => validateDraft(draft([p])).errors.map((e) => e.path);
    expect(errors(metered({ usage: { enabled: true } }))).toEqual(['plans[0].pricing.usage.priceRef', 'plans[0].pricing.usage.meterEventName']);
    expect(errors(metered({ kind: 'free', usage: { enabled: true, priceRef: 'price_m', meterEventName: 'e' } }))).toEqual(['plans[0].pricing.usage']);
    expect(errors(metered({ usage: { enabled: true, priceRef: 'price_m', meterEventName: 'e', counts: 'everything' } }))).toEqual(['plans[0].pricing.usage.counts']);
    expect(JSON.stringify(buildOtoroshiApi({ api: { id: 'a', name: 'x', version: '1', workspace_id: 'ws' }, draft: draft([ok]) }))).not.toContain('price_m');
  });
});

describe('a price on quote', () => {
  const quoted = (extra = {}) => defaultPlan({ name: 'enterprise', status: 'published', validation: 'manual', pricing: { kind: 'quote', label: { en: 'From 499 € / month', fr: 'À partir de 499 € / mois' } }, ...extra });
  test('agreed with each consumer: always reviewed, never billed, its label kept by language — and never on the gateway', () => {
    const errors = (p) => validateDraft(draft([p])).errors.map((e) => e.path);
    expect(errors(quoted())).toEqual([]);
    expect(errors(quoted({ validation: 'steps', steps: [{ kind: 'team' }] }))).not.toContain('plans[0].validation');
    // subscribed without a review, it would be a free plan
    expect(errors(quoted({ validation: 'auto' }))).toEqual(['plans[0].validation']);
    // given by its team only, no review to have
    expect(errors(quoted({ validation: 'auto', subscribable: false }))).toEqual([]);
    expect(errors(defaultPlan({ name: 'odd', status: 'published', pricing: { kind: 'barter' } }))).toEqual(['plans[0].pricing.kind']);
    expect(errors(quoted({ pricing: { kind: 'quote', label: 'x'.repeat(201) } }))).toEqual(['plans[0].pricing.label']);
    // a label is a text for every language, or one per language; nothing else is kept
    expect(normalizeDraft(draft([quoted({ pricing: { kind: 'quote', label: 'Ask us' } })])).plans[0].pricing.label).toBe('Ask us');
    expect(normalizeDraft(draft([quoted({ pricing: { kind: 'quote', label: { fr: 'Sur devis', '<x>': 'y', en: 3 } } })])).plans[0].pricing.label).toEqual({ fr: 'Sur devis' });
    expect(JSON.stringify(buildOtoroshiApi({ api: { id: 'a', name: 'x', version: '1', workspace_id: 'ws' }, draft: draft([quoted()]) }))).not.toContain('499');
  });
});

describe('the term of a plan', () => {
  const termed = (term, extra = {}) => defaultPlan({ id: 'p_term', name: 'trial', status: 'published', term, ...extra });

  test('a term ends by the calendar; none by default', () => {
    expect(termOf(normalizeDraft(draft([defaultPlan({ status: 'published' })])).plans[0])).toBeNull();
    expect(termEnd('2026-03-10T09:30:00.000Z', { length: 15, unit: 'day' })).toBe('2026-03-25T09:30:00.000Z');
    expect(termEnd('2026-01-31T12:00:00.000Z', { length: 1, unit: 'month' })).toBe('2026-02-28T12:00:00.000Z');
    expect(termEnd('2028-01-31T12:00:00.000Z', { length: 1, unit: 'month' })).toBe('2028-02-29T12:00:00.000Z');
    expect(termEnd('2026-11-29T08:00:00.000Z', { length: 1, unit: 'year' })).toBe('2027-11-29T08:00:00.000Z');
    expect(termEnd('2028-02-29T08:00:00.000Z', { length: 1, unit: 'year' })).toBe('2029-02-28T08:00:00.000Z');
    expect(termMs({ length: 2, unit: 'day' })).toBeLessThan(termMs({ length: 1, unit: 'month' }));
    expect(termMs(null)).toBe(Infinity);
  });

  test('normalized and checked: its unit, ten years at most, five reminders between 1 and 365 days; paid once, its usage is not billed', () => {
    const plan = normalizeDraft(draft([termed({ length: '15', unit: 'day', reminders: ['1', 7, 7] })])).plans[0];
    expect(plan.term).toEqual({ length: 15, unit: 'day', reminders: [7, 1], renewal: { enabled: false, opensDays: 30, graceDays: 30, max: null } });
    expect(normalizeDraft(draft([termed({ length: 1, unit: 'year', renewal: { enabled: true, opensDays: '60', graceDays: 0, max: '3' } })])).plans[0].term.renewal).toEqual({ enabled: true, opensDays: 60, graceDays: 0, max: 3 });
    expect(normalizeDraft(draft([termed({ length: 0 })])).plans[0].term.length).toBeNull();
    expect(validateDraft(draft([termed({ length: 15, unit: 'day' })])).ok).toBe(true);
    const errors = (p) => validateDraft(draft([p])).errors.map((e) => e.path);
    expect(errors(termed({ length: 2, unit: 'week' }))).toEqual(['plans[0].term.unit']);
    expect(errors(termed({ length: 11, unit: 'year' }))).toEqual(['plans[0].term.length']);
    expect(errors(termed({ length: 1, unit: 'year', reminders: [400] }))).toEqual(['plans[0].term.reminders']);
    expect(errors(termed({ length: 1, unit: 'year', reminders: [30, 14, 7, 3, 2, 1] }))).toEqual(['plans[0].term.reminders']);
    expect(errors(termed({ length: 1, unit: 'year', renewal: { enabled: true, opensDays: 400 } }))).toEqual(['plans[0].term.renewal']);
    expect(errors(termed({ length: 1, unit: 'year', renewal: { enabled: true, graceDays: -1 } }))).toEqual(['plans[0].term.renewal']);
    const metered = { kind: 'paid', amount: 10, currency: 'EUR', usage: { enabled: true, priceRef: 'price_m', meterEventName: 'api_calls' } };
    expect(errors(termed({ length: 1, unit: 'year' }, { pricing: metered }))).toEqual(['plans[0].term']);
  });

  test('a subscription starts its term — unless an end was set by hand — and the reminders already due are not sent', () => {
    const term = { length: 3, unit: 'day', reminders: [7, 1] };
    const dates = startDates({ request: { term } }, '2026-05-01T10:00:00.000Z');
    expect(dates).toEqual({ started_at: '2026-05-01T10:00:00.000Z', ending_at: '2026-05-04T10:00:00.000Z', ending_from: 'term', reminded: { for: '2026-05-04T10:00:00.000Z', days: [7] } });
    expect(startDates({ request: { term }, dates: { ending_at: '2026-06-01T00:00:00.000Z' } }, '2026-05-01T10:00:00.000Z')).toEqual({ started_at: '2026-05-01T10:00:00.000Z' });
    expect(startDates({ request: {} }, '2026-05-01T10:00:00.000Z')).toEqual({ started_at: '2026-05-01T10:00:00.000Z' });
    expect(remindersFor('2026-05-10T00:00:00.000Z', [7, 1], Date.parse('2026-05-01T00:00:00.000Z')).days).toEqual([]);
  });

  test('a shorter term, or a term where there was none, changes the contract', () => {
    const plan = (term) => normalizeDraft(draft([termed(term)])).plans[0];
    const none = normalizeDraft(draft([defaultPlan({ status: 'published' })])).plans[0];
    expect(degradationCodes(none, plan({ length: 1, unit: 'year' }))).toEqual(['term']);
    expect(degradationCodes(plan({ length: 1, unit: 'year' }), plan({ length: 15, unit: 'day' }))).toEqual(['term']);
    expect(degradationCodes(plan({ length: 15, unit: 'day' }), plan({ length: 1, unit: 'month' }))).toEqual([]);
    expect(degradationCodes(plan({ length: 15, unit: 'day' }), none)).toEqual([]);
  });

  test('it never reaches the gateway', () => {
    const e = buildOtoroshiApi({ api: { id: 'a', name: 'x', version: '1', workspace_id: 'ws' }, draft: draft([termed({ length: 15, unit: 'day', reminders: [9] })]) });
    expect(JSON.stringify(e)).not.toContain('reminders');
    expect(JSON.stringify(e.plans)).not.toContain('"term"');
  });
});

describe('threat protection', () => {
  const api = { id: 'a', name: 'x', version: '1', workspace_id: 'ws' };
  const protectedPlan = (tp, extra = {}) => defaultPlan({ id: 'p_tp', name: 'guarded', status: 'published', threatProtection: { enabled: true, threatPolicy: 'tp_strict', ...tp }, ...extra });

  test('a plan carries the preset of the Threat Protection Suite in its plugins, after the flow it references', () => {
    const e = buildOtoroshiApi({ api, draft: draft([protectedPlan({ waf: true, wafConfig: 'waf_api', login: true, loginPaths: ['/login'] }, { flowRef: 'f1' })]) });
    const plugins = e.plans[0].plugins;
    expect(plugins.flow_ref).toBe('f1');
    expect(plugins.plugins.map((p) => p.plugin)).toEqual([THREAT_PRESET]);
    expect(plugins.plugins[0].config).toMatchObject({ threat_policy: 'tp_strict', waf: true, waf_config: 'waf_api', login: true, login_paths: ['/login'], reputation_mode: 'block', fail2ban: false });
    // nothing when the plan asks for nothing
    expect(buildOtoroshiApi({ api, draft: draft([defaultPlan({ status: 'published' })]) }).plans[0].plugins).toBeNull();
    expect(buildOtoroshiApi({ api, draft: draft([defaultPlan({ status: 'published', flowRef: 'f1' })]) }).plans[0].plugins).toEqual({ plugins: [], overrides: false, flow_ref: 'f1' });
  });

  test('a change of its protection is drift on the gateway, and adopt mode takes it back as it was', () => {
    const tp = normalizeDraft({ plans: [protectedPlan({ fail2ban: true, apiContract: true, apiContractId: 'c1', apiContractMode: 'enforce' })] }).plans[0].threatProtection;
    expect(threatFromPreset(threatPresetConfig(tp))).toEqual(tp);
    const a = comparableApi(buildOtoroshiApi({ api, draft: draft([protectedPlan({ fail2ban: false })]) }));
    const b = comparableApi(buildOtoroshiApi({ api, draft: draft([protectedPlan({ fail2ban: true })]) }));
    expect(diff(a, b).map((c) => c.path)).toEqual(['plans[guarded].plugins[0].config.fail2ban']);
  });

  test('a protection that records only, or a guard with nothing to guard, is said; a wrong mode is refused', () => {
    const codes = (tp) => validateDraft(draft([protectedPlan(tp)])).warnings.map((w) => w.code);
    expect(codes({ threatPolicy: '' })).toContain('threat_protection_dry_run');
    expect(codes({})).not.toContain('threat_protection_dry_run');
    expect(codes({ login: true })).toContain('login_guard_idle');
    expect(codes({ apiContract: true })).toContain('api_contract_idle');
    const v = validateDraft(draft([protectedPlan({ reputationMode: 'shout' })]));
    expect(v.ok).toBe(false);
    expect(v.errors[0].message).toContain('reputationMode is one of block, monitor');
    // a plan that is not protected says nothing of it
    expect(validateDraft(draft([defaultPlan({ status: 'published', threatProtection: { enabled: false, reputationMode: 'shout' } })])).ok).toBe(true);
  });
});

describe('ingestion', () => {
  test('secrets in the url are masked on the raw path', () => {
    expect(maskUrl('http://x.oto.tools/v1/books?page=2&api_key=abc&access_token=t')).toBe('http://x.oto.tools/v1/books?page=2&api_key=********&access_token=********');
    expect(maskUrl('/v1/books?q=x')).toBe('/v1/books?q=x');
  });
});

describe('asyncapi', () => {
  test('the channels of a specification, from the side of a consumer, in AsyncAPI 3 and 2', async () => {
    const { channelsOf } = await import('../web/shared/asyncapi.js');
    const v3 = {
      asyncapi: '3.0.0',
      channels: { orders: { address: 'orders.created', messages: { created: { $ref: '#/components/messages/OrderCreated' } } }, returns: { address: 'returns' } },
      operations: { publishOrder: { action: 'send', channel: { $ref: '#/channels/orders' }, summary: 'the api publishes the orders' }, takeReturn: { action: 'receive', channel: { $ref: '#/channels/returns' } } },
      components: { messages: { OrderCreated: { name: 'OrderCreated', payload: { $ref: '#/components/schemas/Order' } } }, schemas: { Order: { type: 'object', properties: { id: { type: 'string' } } } } },
    };
    const c3 = channelsOf(v3);
    expect(c3.map((c) => [c.address, c.operations.map((o) => o.side)])).toEqual([
      ['orders.created', ['receive']],
      ['returns', ['send']],
    ]);
    // the references are resolved, the payload with them
    expect(c3[0].operations[0].messages[0]).toEqual({ name: 'OrderCreated', payload: { type: 'object', properties: { id: { type: 'string' } } } });
    // AsyncAPI 2 describes the operations of the others: publish is what a consumer sends
    const v2 = { asyncapi: '2.6.0', channels: { 'user/signedup': { subscribe: { message: { oneOf: [{ name: 'a' }, { name: 'b' }] } }, publish: { message: { name: 'c' } } } } };
    expect(channelsOf(v2)[0].operations.map((o) => [o.side, o.messages.map((m) => m.name)])).toEqual([
      ['send', ['c']],
      ['receive', ['a', 'b']],
    ]);
    // a reference that loops is left as it is
    const loop = { asyncapi: '3.0.0', channels: { c: { messages: { m: { $ref: '#/components/messages/m' } } } }, components: { messages: { m: { payload: { $ref: '#/components/messages/m' } } } } };
    expect(() => channelsOf(loop)).not.toThrow();
  });

  test('a specification the portal cannot read is said before it is published', () => {
    const d = draft([defaultPlan({ status: 'published' })]);
    d.asyncapi = { content: 'asyncapi: [', format: 'yaml' };
    expect(validateDraft(d).warnings.map((w) => w.code)).toContain('asyncapi_unreadable');
    d.asyncapi.content = 'openapi: 3.1.0';
    expect(validateDraft(d).warnings.map((w) => w.code)).toContain('asyncapi_unreadable');
    d.asyncapi.content = 'asyncapi: 3.0.0\ninfo: { title: x, version: 1.0.0 }';
    expect(validateDraft(d).warnings.map((w) => w.code)).not.toContain('asyncapi_unreadable');
  });
});

describe('the AsyncAPI of an event broker proxy', () => {
  test('its channels the gateway does not serve are said; served as it is, nothing to match', () => {
    const d = defaultDraft({ type: 'events' });
    d.backends[0].events.channels = [{ name: 'orders', description: '', enabled: true, operations: ['publish'], connection: 'c', options: { topic: 'shop.orders' }, allowedTopics: [] }];
    d.asyncapi = { content: 'asyncapi: 3.0.0\ninfo: { title: x, version: "1" }\nchannels:\n  a: { address: shop.orders }\n  b: { address: nowhere }', format: 'yaml' };
    const warned = (x) => validateDraft(x).warnings.filter((w) => w.code === 'asyncapi_unmatched');
    expect(warned(d)[0].message).toContain(': b (');
    d.asyncapi.override = true;
    expect(warned(normalizeDraft(d))).toEqual([]);
  });
});

describe('the MCP descriptor', () => {
  test('the result of tools/list, its JSON-RPC answer, or the tools alone; the other lists when given', async () => {
    const { parseMcpDescriptor, mcpDescriptorSummary } = await import('../web/shared/mcp-descriptor.js');
    const tools = [{ name: 'forecast', inputSchema: { type: 'object', properties: { city: { type: 'string' } } } }];
    expect(parseMcpDescriptor(JSON.stringify({ tools })).descriptor).toEqual({ tools });
    expect(parseMcpDescriptor(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools, nextCursor: 'x' } })).descriptor).toEqual({ tools });
    expect(parseMcpDescriptor(JSON.stringify(tools)).descriptor).toEqual({ tools });
    const full = { tools, prompts: [{ name: 'summary' }], resources: [{ uri: 'ui://a', name: 'a' }], resourceTemplates: [{ uriTemplate: 'file:///{p}', name: 'f' }], instructions: 'be nice' };
    expect(mcpDescriptorSummary(parseMcpDescriptor(JSON.stringify(full)).descriptor)).toEqual({ tools: 1, prompts: 1, resources: 1, resourceTemplates: 1 });
    expect(parseMcpDescriptor('').descriptor).toBeUndefined();
    expect(parseMcpDescriptor('{').error).toContain('not JSON');
    expect(parseMcpDescriptor('{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"nope"}}').error).toContain('nope');
    expect(parseMcpDescriptor('{"prompts":[]}').error).toContain('"tools"');
    expect(parseMcpDescriptor('{"tools":[{"description":"x"}]}').error).toContain('tools[0]');
    expect(parseMcpDescriptor('{"tools":[{"name":"a"},{"name":"a"}]}').error).toContain('twice');
  });

  test('arguments to start from, as the input schema says them', async () => {
    const { exampleOf, typeOf } = await import('../web/shared/mcp-descriptor.js');
    const schema = {
      type: 'object',
      properties: {
        city: { type: 'string', examples: ['Lyon'] },
        days: { type: 'integer', minimum: 1 },
        unit: { enum: ['celsius', 'fahrenheit'] },
        when: { type: 'string', format: 'date' },
        place: { $ref: '#/$defs/place' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      $defs: { place: { type: 'object', properties: { lat: { type: 'number' } } } },
    };
    expect(exampleOf(schema)).toEqual({ city: 'Lyon', days: 1, unit: 'celsius', when: '2026-01-01', place: { lat: 0 }, tags: ['string'] });
    expect(typeOf(schema.properties.tags)).toBe('array of string');
    expect(typeOf(schema.properties.place, schema)).toBe('object');
    expect(typeOf({ type: ['string', 'null'] })).toBe('string | null');
    // a schema that refers to itself does not loop
    const loop = { $ref: '#/$defs/n', $defs: { n: { type: 'object', properties: { next: { $ref: '#/$defs/n' } } } } };
    expect(() => exampleOf(loop)).not.toThrow();
  });

  test('a descriptor the portal cannot read, or of an api that is no MCP server, is said before it is published', () => {
    const d = draft([defaultPlan({ status: 'published' })]);
    d.mcpDescriptor = { content: '{"tools": 3}' };
    expect(validateDraft(d).warnings.map((w) => w.code)).toContain('mcp_descriptor_unreadable');
    d.mcpDescriptor.content = '{"tools": []}';
    expect(validateDraft(d).warnings.map((w) => w.code)).toContain('mcp_descriptor_unused');
    d.type = 'mcp';
    expect(validateDraft(d).warnings.map((w) => w.code).filter((c) => c.startsWith('mcp_descriptor'))).toEqual([]);
  });
});

describe('shared resources', () => {
  const api = { id: 'a', name: 'x', version: '1', workspace_id: 'ws' };
  const server = { name: 'Corporate IdP', kind: 'authorization-server', content: { issuer: 'https://idp.test', jwksUrl: 'https://idp.test/jwks', discoveryUrl: 'https://idp.test/.well-known/openid-configuration', userInfoUrl: 'https://idp.test/userinfo', clientId: 'gw', clientSecret: '${vault://local/idp}', scope: 'openid' } };
  test('a plan that references a shared resource derives what a plan describing its server derives, from the version the snapshot froze', () => {
    const jwt = defaultPlan({ id: 'p_jwt', status: 'published', auth: { kind: 'jwt', config: { sharedResource: { id: 'res_1', version: 2 }, clientIdPath: 'sub' } } });
    const remote = defaultPlan({ id: 'p_remote', status: 'published', auth: { kind: 'oauth2-remote', config: { sharedResource: { id: 'res_1', version: 2 }, audiences: ['books'] } } });
    const d = draft([jwt, remote]);
    const snapshot = { api, draft: d, sharedResources: { 'res_1@2': server } };
    expect(validateDraft(d).errors).toEqual([]);
    const entity = buildOtoroshiApi(snapshot);
    expect(entity.plans.map((p) => p.access_mode_configuration.verifier)).toEqual(['apim_jwt_a_p_jwt', 'apim_auth_a_p_remote']);
    const derived = derivedEntities(snapshot);
    expect(derived.map((e) => e.kind).sort()).toEqual(['AuthModule', 'JwtVerifier']);
    expect(JSON.stringify(derived.find((e) => e.kind === 'JwtVerifier').entity)).toContain('https://idp.test/jwks');
    const module = derived.find((e) => e.kind === 'AuthModule').entity;
    expect([module.oidConfig, module.clientId, module.clientSecret, module.jwtVerifier.url]).toEqual(['https://idp.test/.well-known/openid-configuration', 'gw', '${vault://local/idp}', 'https://idp.test/jwks']);
    // the audiences of the plan are its own; the issuer is the server's
    expect(entity.plans[1].access_mode_configuration).toMatchObject({ issuer: 'https://idp.test', audiences: ['books'] });
    // a snapshot that does not carry the pinned version cannot be projected
    expect(() => buildOtoroshiApi({ api, draft: d, sharedResources: {} })).toThrow(/res_1 v2/);
  });

  test('a reference pins a version, on a plan that uses an authorization server', () => {
    const errors = (config, kind = 'jwt') => validateDraft(draft([defaultPlan({ status: 'published', auth: { kind, config } })])).errors.map((e) => e.path);
    expect(errors({ sharedResource: { id: 'res_1' } })).toEqual(['plans[0].auth.config.sharedResource']);
    expect(errors({ sharedResource: { id: 'res_1', version: 1 } }, 'apikey')).toEqual(['plans[0].auth.config.sharedResource']);
  });
});


describe('the domains of a workspace', () => {
  test('a domain, or *. and a domain; lowercase, once each; the others apart', () => {
    expect(normalizeDomainPatterns(['*.Example.com', 'api.partner.io.', ' *.example.com ', '', 'not a domain', 'a*.b.com', '-x.com'])).toEqual({
      domains: ['*.example.com', 'api.partner.io'],
      invalid: ['not a domain', 'a*.b.com', '-x.com'],
    });
  });

  test('a domain is one of them, or under a wildcard — not the wildcard’s own domain', () => {
    const patterns = ['*.example.com', 'api.partner.io'];
    expect(domainAllowed([], 'anything.test')).toBe(true);
    expect(domainAllowed(patterns, 'api.partner.io')).toBe(true);
    expect(domainAllowed(patterns, 'API.Partner.io.')).toBe(true);
    expect(domainAllowed(patterns, 'tides.example.com')).toBe(true);
    expect(domainAllowed(patterns, 'a.b.example.com')).toBe(true);
    expect(domainAllowed(patterns, 'example.com')).toBe(false);
    expect(domainAllowed(patterns, 'xexample.com')).toBe(false);
    expect(domainAllowed(patterns, 'v2.api.partner.io')).toBe(false);
    expect(domainAllowed(patterns, 'api.partner.io.evil.com')).toBe(false);
  });

  test('a new API under the first', () => {
    expect(suggestDomain([], 'tides')).toBe('tides.oto.tools');
    expect(suggestDomain(['*.example.com'], 'tides')).toBe('tides.example.com');
    expect(suggestDomain(['api.partner.io', '*.example.com'], 'tides')).toBe('api.partner.io');
  });
});

describe('the metadata fields of the subscriptions', () => {
  test('in the draft of an API and of a plan, never on its Api: only a subscription puts them on its keys', () => {
    const d = normalizeDraft({
      subscriptionFields: [{ key: 'shop', label: 'Shop', portal: true, key_name: 'shop' }],
      plans: [{ id: 'p_gold', name: 'Gold', status: 'published', auth: { kind: 'apikey' }, subscriptionFields: [{ key: 'tier', value: 'gold', key_name: 'tier' }] }],
    });
    const e = buildOtoroshiApi({ api: { id: 'a', name: 'x', version: '1', workspace_id: 'ws' }, draft: d });
    expect(JSON.stringify(e)).not.toContain('subscriptionFields');
    expect(JSON.stringify(e)).not.toContain('key_name');
    // the subscription: what its fields put on the key, then the marks of the product, which nothing replaces
    const s = buildOtoroshiSubscription({ id: 's1', status: 'active', application_id: 'app', workspace_id: 'ws', api_id: 'a', plan_id: 'p_gold', auth_kind: 'apikey', dates: {} }, { application: { name: 'App' }, keyMetadata: { tier: 'gold', apim_subscription_id: 'forged' } });
    expect(s.metadata).toMatchObject({ tier: 'gold', apim_subscription_id: 's1' });
  });
});


describe('the type of an api', () => {
  test('http by default, kept in the draft; one the product does not know is an error', () => {
    expect(normalizeDraft({}).type).toBe('http');
    expect(normalizeDraft({ type: 'mcp' }).type).toBe('mcp');
    expect(validateDraft(normalizeDraft({ type: 'ai' })).errors.map((e) => e.path)).not.toContain('type');
    expect(validateDraft({ type: 'soap' }).errors).toContainEqual(expect.objectContaining({ path: 'type' }));
  });
});
