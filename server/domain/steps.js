// The validation of a request as an ordered list of steps — of a plan (here), of the joining of a portal
// (joining.js) —, between its form (asked when subscribing) and its payment (last): the review of the team of the
// API (of the administrators, for joining), an external validator by email, the decision of a third-party system
// over HTTP. In the draft, frozen in the snapshot with the rest of the plan; a request keeps
// the steps of the snapshot it was made on (workflow.js runs them). `auto` (no step) and `manual` (the review
// alone) are the two short ways to write the most common processes. Nothing of this reaches the gateway.

export const VALIDATIONS = ['auto', 'manual', 'steps'];
export const STEP_KINDS = ['review', 'email', 'http'];
export const EMAIL_MODES = ['any', 'all'];
export const DEFAULT_REQUEST_DAYS = 30;
export const DEFAULT_LINK_DAYS = 7;
export const DEFAULT_DEADLINE_HOURS = 72;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const bounded = (v, min, max, def) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : def;
};
let seq = 0;
const stepId = () => `step_${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function normalizeStep(s = {}) {
  const kind = STEP_KINDS.includes(s.kind) ? s.kind : 'review';
  const base = { id: String(s.id || stepId()), kind, name: String(s.name || '').trim().slice(0, 80) };
  if (kind === 'email')
    return {
      ...base,
      emails: [...new Set((Array.isArray(s.emails) ? s.emails : String(s.emails || '').split(/[\s,;]+/)).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))],
      mode: EMAIL_MODES.includes(s.mode) ? s.mode : 'any',
      linkDays: bounded(s.linkDays, 1, 60, DEFAULT_LINK_DAYS),
    };
  if (kind === 'http') return { ...base, endpointId: String(s.endpointId || '').trim(), deadlineHours: bounded(s.deadlineHours, 1, 24 * 60, DEFAULT_DEADLINE_HOURS) };
  return base;
}

export const normalizeSteps = (steps) => (Array.isArray(steps) ? steps : []).map(normalizeStep);
export const requestDays = (v) => bounded(v, 1, 365, DEFAULT_REQUEST_DAYS);

// the steps a request of a plan runs: none for `auto`, the review of the team for `manual`, its own otherwise
export function stepsOf(plan) {
  if (plan.validation === 'manual') return [{ id: 'review', kind: 'review', name: '' }];
  if (plan.validation === 'steps') return normalizeSteps(plan.steps);
  return [];
}

// what is wrong in the steps of a plan, said with its name
export function stepProblems(plan) {
  const out = [];
  if (!VALIDATIONS.includes(plan.validation)) out.push(`plan "${plan.name}": its validation is ${VALIDATIONS.join(', ')}`);
  if (plan.validation !== 'steps') return out;
  const steps = normalizeSteps(plan.steps);
  if (!steps.length) out.push(`plan "${plan.name}" is validated in steps: give it one at least`);
  return [...out, ...stepsProblems(steps, `plan "${plan.name}"`)];
}

// what is wrong in a list of steps — of a plan, of the joining of a portal —, said with whose they are
export function stepsProblems(steps, whose) {
  const out = [];
  steps.forEach((s, i) => {
    const which = `${whose}, step ${i + 1}${s.name ? ` (${s.name})` : ''}`;
    if (s.kind === 'email') {
      if (!s.emails.length) out.push(`${which}: the address of a validator at least`);
      s.emails.filter((e) => !EMAIL.test(e)).forEach((e) => out.push(`${which}: ${e} is not an email address`));
    }
    if (s.kind === 'http' && !s.endpointId) out.push(`${which}: the decision endpoint of the workspace it calls`);
  });
  return out;
}

// a step in words, for the people who follow a request: its name, or what it is — the review of a request to join a
// portal is its administrators'
export function stepLabel(s, kind = 'subscription') {
  if (s.name) return s.name;
  if (s.kind === 'review') return kind === 'membership' ? 'the administrators of the portal' : 'the team of the API';
  return s.kind === 'email' ? 'an external validator' : 'a third-party system';
}
