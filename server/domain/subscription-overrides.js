// What a subscription has of its own instead of its plan: its access — the models, the tools and scopes, the
// channels its keys may use (plan-access.js) —, part by part. Replaced as a whole; a part it does not have is
// its plan's. Pure.

import { accessProblems, accessSummary, effectiveAccess, normalizeAccess, normalizeAccessOverride } from './plan-access.js';

export function normalizeOverrides(input = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const access = normalizeAccessOverride(o.access);
  return { ...(Object.keys(access).length ? { access } : {}) };
}

// what is wrong with the overrides of a subscription to a plan of an api (its draft that runs)
export function overridesProblems(overrides, draft) {
  const o = normalizeOverrides(overrides);
  return o.access ? accessProblems(o.access, draft?.type, draft, 'its access', { partial: true }) : [];
}

// the access of a subscription as the console and the portal show it: its plan's, its own parts, what applies
export function accessView(plan, overrides, type) {
  const own = normalizeOverrides(overrides).access || {};
  const effective = effectiveAccess(plan?.access, own);
  return { plan: normalizeAccess(plan?.access), own, effective, summary: accessSummary(effective, type) };
}
