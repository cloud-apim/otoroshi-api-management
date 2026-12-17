// The decision endpoints of a workspace: the third-party systems the validation of a plan asks over HTTP — an
// ITSM, a CRM, a KYC check, a contract database. An url, checked as the url of a webhook (no private network
// unless the installation allows it), and a secret that signs the requests as the webhooks do (Standard
// Webhooks): sealed at rest, shown once at the creation and on demand afterwards — the read audited. A step of a
// plan names one by its id; a request asks the one its step names when it reaches it.

import { db, newId } from '../db/index.js';
import { badRequest, notFound } from '../http/router.js';
import { audit } from './audit.js';
import { open, seal } from './secrets.js';
import { checkUrl, newSecret } from './webhooks.js';
import { maskSecret } from './identity.js';

const view = (e) => {
  const { secret, ...rest } = e;
  return { ...rest, secret: maskSecret(open(secret)) };
};

export async function listEndpoints(workspaceId) {
  return (await db`select * from decision_endpoints where workspace_id = ${workspaceId} order by name`).map(view);
}

export async function getEndpoint(workspaceId, id) {
  const [row] = await db`select * from decision_endpoints where workspace_id = ${workspaceId} and id = ${id}`;
  if (!row) throw notFound('decision endpoint not found');
  return row;
}
export const showEndpoint = (e) => view(e);

export async function createEndpoint(ctx, workspaceId, input = {}) {
  const name = String(input.name || '').trim();
  if (!name) throw badRequest('the name of a decision endpoint: what it is, CRM, KYC…');
  const url = await checkUrl(String(input.url || ''));
  const secret = newSecret();
  const id = newId('dce');
  const [row] = await db`insert into decision_endpoints (id, workspace_id, name, url, secret) values (${id}, ${workspaceId}, ${name}, ${url}, ${seal(secret)}) returning *`;
  await audit(ctx, { action: 'decision_endpoint.create', workspaceId, entityKind: 'decision_endpoint', entityId: id, summary: `decision endpoint ${name} created: ${url}` });
  return { ...view(row), secret };
}

export async function updateEndpoint(ctx, endpoint, patch = {}) {
  const name = patch.name !== undefined ? String(patch.name).trim() || endpoint.name : endpoint.name;
  const url = patch.url !== undefined ? await checkUrl(String(patch.url)) : endpoint.url;
  const [row] = await db`update decision_endpoints set name = ${name}, url = ${url}, updated_at = now() where id = ${endpoint.id} returning *`;
  await audit(ctx, { action: 'decision_endpoint.update', workspaceId: endpoint.workspace_id, entityKind: 'decision_endpoint', entityId: endpoint.id, summary: `decision endpoint ${name} updated: ${url}` });
  return view(row);
}

// the steps that name it fail when they reach it; the requests waiting on it are decided by a producer
export async function deleteEndpoint(ctx, endpoint) {
  await db`delete from decision_endpoints where id = ${endpoint.id}`;
  await audit(ctx, { action: 'decision_endpoint.delete', workspaceId: endpoint.workspace_id, entityKind: 'decision_endpoint', entityId: endpoint.id, summary: `decision endpoint ${endpoint.name} deleted` });
}

export async function revealSecret(ctx, endpoint) {
  await audit(ctx, { action: 'decision_endpoint.secret.read', workspaceId: endpoint.workspace_id, entityKind: 'decision_endpoint', entityId: endpoint.id, summary: `secret of the decision endpoint ${endpoint.name} read` });
  return { secret: open(endpoint.secret) };
}

export async function rotateSecret(ctx, endpoint) {
  const secret = newSecret();
  await db`update decision_endpoints set secret = ${seal(secret)}, updated_at = now() where id = ${endpoint.id}`;
  await audit(ctx, { action: 'decision_endpoint.secret.rotate', workspaceId: endpoint.workspace_id, entityKind: 'decision_endpoint', entityId: endpoint.id, summary: `secret of the decision endpoint ${endpoint.name} made anew` });
  return { secret };
}
