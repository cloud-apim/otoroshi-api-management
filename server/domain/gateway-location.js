// Where the entities a workspace projects land on the gateway: an Otoroshi location, a tenant and its
// teams. The Api of each of its APIs, their subscriptions (and the keys the gateway mints from them),
// the objects derived from their plans, the certificates of its applications, its shared entities.
// The default location of Otoroshi unless the installation administrators say otherwise: the gateway
// resolves what an entity references by its id, whatever its location — a location says who sees and
// edits the entity on the gateway, not how it serves.

import { db } from '../db/index.js';
import { badRequest } from '../http/router.js';

export const DEFAULT_LOCATION = Object.freeze({ tenant: 'default', teams: ['default'] });

// an id of a tenant or of a team of Otoroshi
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export function normalizeLocation(v) {
  const tenant = String(v?.tenant ?? '').trim() || DEFAULT_LOCATION.tenant;
  const teams = [...new Set((Array.isArray(v?.teams) ? v.teams : []).map((t) => String(t ?? '').trim()).filter(Boolean))];
  return { tenant, teams: teams.length ? teams : [...DEFAULT_LOCATION.teams] };
}

export function locationProblems(v) {
  const l = normalizeLocation(v);
  const out = [];
  if (!ID.test(l.tenant)) out.push(`the tenant ${JSON.stringify(l.tenant)} is not an id of Otoroshi: letters, digits, and _ . : -`);
  for (const t of l.teams) if (!ID.test(t)) out.push(`the team ${JSON.stringify(t)} is not an id of Otoroshi: letters, digits, and _ . : -`);
  return out;
}

export const sameLocation = (a, b) => {
  const x = normalizeLocation(a);
  const y = normalizeLocation(b);
  return x.tenant === y.tenant && x.teams.length === y.teams.length && x.teams.every((t, i) => t === y.teams[i]);
};

// the location of a workspace, as stored (null: the default one)
export const locationOf = (ws) => normalizeLocation(ws?.gateway_location);

export async function workspaceLocation(workspaceId) {
  if (!workspaceId) return normalizeLocation(null);
  const [row] = await db`select gateway_location from workspaces where id = ${workspaceId}`;
  return normalizeLocation(row?.gateway_location);
}

export function checkedLocation(v) {
  const problems = locationProblems(v);
  if (problems.length) throw badRequest(problems.join('; '));
  return normalizeLocation(v);
}
