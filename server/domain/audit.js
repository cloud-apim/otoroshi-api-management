// The admin api writes the audit trail itself: every write goes through it, so nothing escapes.
import { db } from '../db/index.js';
import { likePattern } from '../http/paging.js';

export async function audit(ctx, { action, workspaceId, entityKind, entityId, summary = '', data = {} }) {
  const actor = ctx?.user
    ? { id: ctx.user.id, email: ctx.user.email, name: ctx.user.name, via: ctx.via || 'api' }
    : { id: 'system', email: 'system', name: 'system', via: ctx?.via || 'system' };
  try {
    await db`insert into audit_events (workspace_id, actor, action, entity_kind, entity_id, summary, data, ip)
      values (${workspaceId || ctx?.workspace?.id || null}, ${actor}, ${action}, ${entityKind || null}, ${entityId || null},
              ${summary}, ${data}, ${ctx?.ip || null})`;
  } catch (e) {
    console.error('[apim] audit write failed', e);
  }
}

// the audit trail as a paged list, the most recent first: an entity, an action prefix, a period (from and
// to, included), and a search over the action, the summary, the actor and the entity
export async function searchAudit(workspaceId, { limit = 50, offset = 0, q = '', entityId, action, from, to } = {}) {
  const where = () => auditWhere(workspaceId, { entityId, action, from, to, q });
  const [items, [{ total }]] = await Promise.all([
    db`select * from audit_events where ${where()} order by id desc limit ${limit} offset ${offset}`,
    db`select count(*)::int as total from audit_events where ${where()}`,
  ]);
  return { items, total, limit, offset };
}

function auditWhere(workspaceId, { entityId, action, from, to, q }) {
  const pattern = q ? likePattern(q) : null;
  return db`(${workspaceId}::text is null or workspace_id = ${workspaceId})
      and (${entityId || null}::text is null or entity_id = ${entityId || null})
      and (${action || null}::text is null or action like ${(action || '') + '%'})
      and (${from || null}::timestamptz is null or at >= ${from || null}::timestamptz)
      and (${to || null}::timestamptz is null or at <= ${to || null}::timestamptz)
      and (${pattern}::text is null or action ilike ${pattern} or summary ilike ${pattern} or actor->>'email' ilike ${pattern} or entity_id ilike ${pattern})`;
}

// the events a list of the audit trail shows, whole — its filters and its search, the most recent first,
// up to `max` —, to download: as a table (the spreadsheet, the csv) or as they are (json)
export const AUDIT_EXPORT_MAX = 50000;
export async function exportAudit(workspaceId, filter = {}, { max = AUDIT_EXPORT_MAX } = {}) {
  const items = await db`select a.*, (select slug from workspaces w where w.id = a.workspace_id) as workspace_slug from audit_events a
    where ${auditWhere(workspaceId, filter)} order by a.id desc limit ${max}`;
  return { items, count: items.length, truncated: items.length >= max };
}

// the columns of an export, and its rows; the data of an event as its JSON
export function auditTable(items, { workspaces = false } = {}) {
  const columns = [
    { header: 'Time (UTC)', format: 'datetime', width: 20, value: (e) => new Date(e.at) },
    ...(workspaces ? [{ header: 'Workspace', width: 18, value: (e) => e.workspace_slug || '' }] : []),
    { header: 'Actor', width: 28, value: (e) => e.actor?.email || '' },
    { header: 'Actor name', width: 22, value: (e) => e.actor?.name || '' },
    { header: 'Via', width: 10, value: (e) => e.actor?.via || '' },
    { header: 'Action', width: 28, value: (e) => e.action },
    { header: 'Entity kind', width: 16, value: (e) => e.entity_kind || '' },
    { header: 'Entity', width: 34, value: (e) => e.entity_id || '' },
    { header: 'Summary', width: 60, value: (e) => e.summary || '' },
    { header: 'Address', width: 16, value: (e) => e.ip || '' },
    { header: 'Data', width: 60, value: (e) => (e.data && Object.keys(e.data).length ? JSON.stringify(e.data) : '') },
    { header: 'Id', format: 'int', width: 10, value: (e) => Number(e.id) },
  ];
  return { columns, rows: items.map((e) => columns.map((c) => c.value(e))) };
}

export async function listAudit(workspaceId, { limit = 100, before, entityId, action } = {}) {
  const lim = Math.min(parseInt(limit, 10) || 100, 500);
  return db`select * from audit_events
    where (${workspaceId}::text is null or workspace_id = ${workspaceId})
      and (${entityId || null}::text is null or entity_id = ${entityId || null})
      and (${action || null}::text is null or action like ${(action || '') + '%'})
      and (${before || null}::bigint is null or id < ${before || null})
    order by id desc limit ${lim}`;
}
