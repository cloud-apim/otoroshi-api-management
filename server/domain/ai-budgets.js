// The AI budget of a plan of an AI inference api: what its subscriptions may spend, in tokens and in
// dollars, over a period — each subscription its own counter. Either the plan describes it, and the
// product derives an AiBudget of the LLM extension from it (`apim_budget_<api>_<plan>`), or it references
// a budget of the gateway usable in the workspace. Either way the keys of its subscriptions name the
// budget (`ai_budget_ref` in their metadata), the way the extension binds a budget to the keys.
//
// The extension counts a budget over cycles of an hour, a day or a year from its start: a week is 7 days
// and a month 30 days, counted from a fixed date. A budget may offer top-ups: in a period, a subscription
// may be given some, each adding tokens or dollars to what it may spend until the period ends (the
// extensions of a budget of the LLM extension). Pure.

export const AI_BUDGETS = 'ai-gateway.extensions.cloud-apim.com/ai-budgets';
export const AI_BUDGET_MODES = ['none', 'described', 'reference'];
export const AI_BUDGET_PERIODS = { hour: { value: 1, unit: 'hour' }, day: { value: 1, unit: 'day' }, week: { value: 7, unit: 'day' }, month: { value: 30, unit: 'day' }, year: { value: 1, unit: 'year' } };
// each subscription counts apart: the key that calls names it
export const SUBSCRIPTION_PARTITION = '${apikey.metadata.apim_subscription_id}';
// the cycles start at a fixed date: a day at midnight UTC
const START = '2020-01-01T00:00:00.000Z';
const END = '2100-01-01T00:00:00.000Z';

const positive = (v) => (v === null || v === undefined || v === '' ? null : Number(v) > 0 ? Number(v) : NaN);

export function defaultAiBudget() {
  return { mode: 'none', ref: '', period: 'month', tokens: null, usd: null, action: 'block', topUps: defaultTopUps() };
}

// none by default: max, how many a subscription may be given in a period; tokens and usd, what each adds
export function defaultTopUps() {
  return { max: 0, tokens: null, usd: null };
}

function normalizeTopUps(input) {
  const t = { ...defaultTopUps(), ...(input || {}) };
  const max = Math.max(0, Math.floor(Number(t.max) || 0));
  return max ? { max, tokens: positive(t.tokens), usd: positive(t.usd) } : defaultTopUps();
}

export function normalizeAiBudget(input = {}) {
  const b = { ...defaultAiBudget(), ...(input || {}) };
  return {
    mode: AI_BUDGET_MODES.includes(b.mode) ? b.mode : 'none',
    ref: String(b.ref || '').trim(),
    period: AI_BUDGET_PERIODS[b.period] ? b.period : 'month',
    tokens: positive(b.tokens),
    usd: positive(b.usd),
    action: b.action === 'soft' ? 'soft' : 'block',
    topUps: normalizeTopUps(b.topUps),
  };
}

// what is wrong with the AI budget of a plan of an api of a type
export function aiBudgetProblems(plan, type) {
  const b = normalizeAiBudget(plan.aiBudget);
  const at = `plan "${plan.name}"`;
  if (b.mode === 'none') return [];
  if (type !== 'ai') return [`${at}: only the plans of an AI inference api have an AI budget`];
  if (b.mode === 'reference' && !b.ref) return [`${at}: choose the AI budget of the gateway it references`];
  if (b.mode === 'described') {
    const out = [];
    if (Number.isNaN(b.tokens) || Number.isNaN(b.usd)) out.push(`${at}: an AI budget is a number of tokens or of dollars, more than zero`);
    else if (b.tokens === null && b.usd === null) out.push(`${at}: its AI budget says neither tokens nor dollars`);
    out.push(...topUpsProblems(b.topUps).map((m) => `${at}: ${m}`));
    return out;
  }
  return [];
}

// what is wrong with the top-ups of a budget
export function topUpsProblems(t) {
  if (!t?.max) return [];
  if (Number.isNaN(t.tokens) || Number.isNaN(t.usd)) return ['a top-up of its AI budget adds a number of tokens or of dollars, more than zero'];
  if (t.tokens === null && t.usd === null) return ['a top-up of its AI budget adds neither tokens nor dollars'];
  return [];
}

// the extensions of an AiBudget, from the top-ups it offers: none when it offers none
export function budgetExtensions(t) {
  if (!t?.max) return {};
  return { extensions: { enabled: true, max_per_cycle: t.max, limits: { ...(t.tokens ? { total_tokens: Math.round(t.tokens) } : {}), ...(t.usd ? { total_usd: t.usd } : {}) } } };
}

// The period a budget counts in now, as the extension computes its cycles: from its start, one duration
// after the other — { start, end } as dates, none for a budget without a duration
const DURATION_HOURS = { hour: 1, day: 24, year: 24 * 365 };
export function budgetPeriod(budget, now = Date.now()) {
  const hours = (budget?.duration?.value || 0) * (DURATION_HOURS[budget?.duration?.unit] || 0);
  const start = Date.parse(budget?.start_at || '');
  if (!hours || Number.isNaN(start)) return null;
  const slice = hours * 3600000;
  const index = now <= start ? 0 : Math.max(0, Math.ceil((now - start) / slice) - 1);
  return { start: new Date(start + index * slice).toISOString(), end: new Date(start + (index + 1) * slice).toISOString() };
}

export const derivedBudgetId = (apiId, planId) => `apim_budget_${apiId}_${planId}`;

// the budget the keys of a plan name: the one derived from it, the one it references, or none
export function aiBudgetRef(apiId, plan, type) {
  if (type !== 'ai') return null;
  const b = normalizeAiBudget(plan?.aiBudget);
  if (b.mode === 'described') return derivedBudgetId(apiId, plan.id);
  if (b.mode === 'reference') return b.ref || null;
  return null;
}

// what decides the budget the keys of a plan name, whatever its id: a change re-synchronises them
export function aiBudgetKey(plan, type) {
  if (type !== 'ai') return 'none';
  const b = normalizeAiBudget(plan?.aiBudget);
  return b.mode === 'reference' ? `reference:${b.ref}` : b.mode;
}

// the AiBudget derived from a plan that describes its budget
export function derivedBudget(api, plan, metadata, location = null) {
  const b = normalizeAiBudget(plan.aiBudget);
  const id = derivedBudgetId(api.id, plan.id);
  return {
    _loc: { tenant: location?.tenant || 'default', teams: location?.teams?.length ? location.teams : ['default'] },
    id,
    name: `${api.name} ${api.version} — ${plan.name}`,
    description: `derived by otoroshi-api-management from plan ${plan.name} of ${api.name} ${api.version}: what each of its subscriptions may spend`,
    metadata,
    tags: [],
    enabled: true,
    start_at: START,
    end_at: END,
    duration: AI_BUDGET_PERIODS[b.period],
    limits: { ...(b.tokens ? { total_tokens: Math.round(b.tokens) } : {}), ...(b.usd ? { total_usd: b.usd } : {}) },
    scope: {
      apikeys: [],
      users: [],
      groups: [],
      providers: [],
      models: [],
      extract_from_apikey_meta: true,
      extract_from_apikey_group_meta: false,
      extract_from_user_meta: false,
      extract_from_user_auth_module_meta: false,
      extract_from_provider_meta: false,
      always_apply_rules: false,
      rules: [],
      rules_match_mode: 'all',
      partition_by: SUBSCRIPTION_PARTITION,
    },
    action_on_exceed: { mode: b.action, alert_on_exceed: true, alert_on_almost_exceed: true, alert_on_almost_exceed_percentage: 80 },
    ...budgetExtensions(b.topUps),
  };
}

// a budget as the product compares it to the gateway: what it decides
export function comparableBudget(e) {
  return {
    enabled: e.enabled !== false,
    duration: e.duration || null,
    limits: { total_tokens: e.limits?.total_tokens ?? null, total_usd: e.limits?.total_usd ?? null },
    partition_by: e.scope?.partition_by || null,
    from_key: !!e.scope?.extract_from_apikey_meta,
    action: e.action_on_exceed?.mode || 'soft',
    top_ups: e.extensions?.enabled ? { max: e.extensions.max_per_cycle ?? 1, tokens: e.extensions.limits?.total_tokens ?? null, usd: e.extensions.limits?.total_usd ?? null } : null,
  };
}

// what a budget says to the people it applies to: its limits over its period
export function budgetSummary(plan) {
  const b = normalizeAiBudget(plan.aiBudget);
  if (b.mode !== 'described') return b.mode === 'reference' ? { mode: 'reference' } : null;
  return { mode: 'described', period: b.period, tokens: b.tokens, usd: b.usd, blocking: b.action === 'block', ...(b.topUps.max ? { top_ups: b.topUps } : {}) };
}
