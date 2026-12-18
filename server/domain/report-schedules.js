// The reports a workspace sends by email each month, for the month before, in its time zone: a summary in the body —
// the totals, the rows most called —, the whole report attached (.xlsx or .csv). Set by the administrators of the
// workspace, to any address — a finance team without an account —; every send in the audit trail. A schedule sends
// from the first month that starts after it is made; a send can be tried at once (the month before now).
//
// The emails go through the transport of the installation; without one, they are kept (Global settings › Email), their
// attachment named, not kept.

import { db, newId } from '../db/index.js';
import { badRequest, notFound } from '../http/router.js';
import { audit } from './audit.js';
import { GROUPS, SPLITS, csv, period, spreadsheet, usageReport } from './reports.js';
import { UTC, partsOf, wallClock } from './timezone.js';

export const FORMATS = ['xlsx', 'csv'];
const LANGS = ['en', 'fr'];
const MAX_RECIPIENTS = 20;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// a month is sent an hour after it ended in the time zone: the calls of its last hour have arrived
const SETTLE_MS = 3600e3;
const FILTERS = ['api', 'plan', 'application', 'team', 'subscription'];

const zoneOf = (ws) => ws.timezone || UTC;

// the month a send is about: the month before an instant, in a time zone — its label, its range
export function monthBefore(tz, now = new Date()) {
  const range = period('last-month', now, tz);
  const p = partsOf(tz, range.from);
  return { label: `${p.y}-${String(p.m + 1).padStart(2, '0')}`, range };
}

function normalize(input = {}, current = {}) {
  const v = { ...current, ...input };
  const name = String(v.name || '').trim();
  if (!name) throw badRequest('a monthly email has a name', { path: 'name' });
  if (name.length > 100) throw badRequest('the name of a monthly email is 100 characters at most', { path: 'name' });
  const p = { ...(current.params || {}), ...(input.params || {}) };
  const params = {
    by: p.by || 'api',
    split: p.split || 'none',
    compare: p.compare === true || p.compare === 'true',
    format: p.format || 'xlsx',
    ...Object.fromEntries(FILTERS.filter((k) => p[k]).map((k) => [k, String(p[k])])),
  };
  if (!GROUPS.includes(params.by)) throw badRequest(`by: one of ${GROUPS.join(', ')}`, { path: 'params.by' });
  if (!SPLITS.includes(params.split)) throw badRequest(`split: one of ${SPLITS.join(', ')}`, { path: 'params.split' });
  if (!FORMATS.includes(params.format)) throw badRequest(`format: one of ${FORMATS.join(', ')}`, { path: 'params.format' });
  const list = Array.isArray(v.recipients) ? v.recipients : String(v.recipients || '').split(/[\s,;]+/);
  const recipients = [...new Set(list.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
  if (!recipients.length) throw badRequest('a monthly email goes to one address at least', { path: 'recipients' });
  if (recipients.length > MAX_RECIPIENTS) throw badRequest(`a monthly email goes to ${MAX_RECIPIENTS} addresses at most`, { path: 'recipients' });
  const bad = recipients.filter((e) => !EMAIL.test(e));
  if (bad.length) throw badRequest(`not an email address: ${bad.join(', ')}`, { path: 'recipients' });
  const lang = LANGS.includes(v.lang) ? v.lang : 'en';
  return { name, params, recipients, lang, enabled: v.enabled !== false };
}

const view = (r) => ({
  id: r.id,
  name: r.name,
  params: r.params,
  recipients: r.recipients,
  lang: r.lang,
  enabled: r.enabled,
  last_month: r.last_month,
  last_sent_at: r.last_sent_at,
  last_error: r.last_error,
  created_at: r.created_at,
  updated_at: r.updated_at,
});

export async function listSchedules(workspaceId) {
  return (await db`select * from report_schedules where workspace_id = ${workspaceId} order by name, created_at`).map(view);
}

async function getRow(workspaceId, id) {
  const row = (await db`select * from report_schedules where workspace_id = ${workspaceId} and id = ${id}`)[0];
  if (!row) throw notFound('monthly email not found');
  return row;
}
export const getSchedule = async (workspaceId, id) => view(await getRow(workspaceId, id));

// made: its first send is the month that starts next — the month before is marked as done
export async function createSchedule(ctx, ws, input) {
  const v = normalize(input);
  const id = newId('rsch');
  const done = monthBefore(zoneOf(ws)).label;
  const [row] = await db`insert into report_schedules (id, workspace_id, name, params, recipients, lang, enabled, last_month, created_by)
    values (${id}, ${ws.id}, ${v.name}, ${v.params}, ${v.recipients}, ${v.lang}, ${v.enabled}, ${done}, ${ctx.user?.id || null}) returning *`;
  await audit(ctx, { action: 'report.schedule.create', workspaceId: ws.id, entityKind: 'report_schedule', entityId: id, summary: `monthly email "${v.name}" to ${v.recipients.join(', ')}`, data: { params: v.params, recipients: v.recipients } });
  return view(row);
}

export async function updateSchedule(ctx, ws, id, input) {
  const current = await getRow(ws.id, id);
  const v = normalize(input, current);
  const [row] = await db`update report_schedules set name = ${v.name}, params = ${v.params}, recipients = ${v.recipients}, lang = ${v.lang}, enabled = ${v.enabled}, updated_at = now()
    where id = ${id} returning *`;
  await audit(ctx, { action: 'report.schedule.update', workspaceId: ws.id, entityKind: 'report_schedule', entityId: id, summary: `monthly email "${v.name}" updated${v.enabled ? '' : ' (paused)'}`, data: { params: v.params, recipients: v.recipients } });
  return view(row);
}

export async function deleteSchedule(ctx, ws, id) {
  const current = await getRow(ws.id, id);
  await db`delete from report_schedules where id = ${id}`;
  await audit(ctx, { action: 'report.schedule.delete', workspaceId: ws.id, entityKind: 'report_schedule', entityId: id, summary: `monthly email "${current.name}" deleted` });
}

// ---------------------------------------------------------------- the email

const WORDS = {
  en: {
    colon: ': ',
    subject: (ws, month) => `${ws} — the usage of ${month}`,
    period: 'Period',
    calls: 'Calls',
    before: 'the month before',
    successful: 'successful',
    errors: 'errors',
    billed: 'Billed calls',
    amount: 'Usage amount',
    top: 'The most called',
    attached: (f) => `The whole report is attached: ${f}.`,
    approximate: 'Approximate in this time zone',
    footer: (ws, name) => `Sent each month by the workspace ${ws} (“${name}”), as its administrators set it in the console: Reports › Monthly emails. Not an invoice.`,
  },
  fr: {
    colon: ' : ',
    subject: (ws, month) => `${ws} — la consommation de ${month}`,
    period: 'Période',
    calls: 'Appels',
    before: 'le mois précédent',
    successful: 'réussis',
    errors: 'erreurs',
    billed: 'Appels facturés',
    amount: 'Montant à l’usage',
    top: 'Les plus appelés',
    attached: (f) => `Le rapport complet est en pièce jointe : ${f}.`,
    approximate: 'Approché dans ce fuseau horaire',
    footer: (ws, name) => `Envoyé chaque mois par le workspace ${ws} (« ${name} »), comme ses administrateurs l’ont réglé dans la console : Rapports › Envois mensuels. Ce n’est pas une facture.`,
  },
};

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// the summary of a report, in a language: its period, its totals, the rows most called
export function summaryEmail({ workspace, name, report, filename, lang = 'en' }) {
  const w = WORDS[lang] || WORDS.en;
  const tz = report.timezone || UTC;
  const locale = lang === 'fr' ? 'fr-FR' : 'en-GB';
  const n = (v) => Number(v || 0).toLocaleString(locale, { maximumFractionDigits: 0 });
  const money = (v, c) => Number(v || 0).toLocaleString(locale, { style: 'currency', currency: c, maximumFractionDigits: 2 });
  const month = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: tz }).format(new Date(report.period.from));
  const t = report.totals;
  const change = t.previous_calls ? ` (${t.calls >= t.previous_calls ? '+' : ''}${Math.round(((t.calls - t.previous_calls) / t.previous_calls) * 1000) / 10} % — ${w.before})` : '';
  const rowName = (r) => Object.values(r.names || {}).filter(Boolean).join(' › ') || '—';
  const top = report.rows.slice(0, 5);
  const lines = [
    `${w.period}${w.colon}${wallClock(tz, report.period.from).slice(0, 10)} → ${wallClock(tz, new Date(new Date(report.period.to).getTime() - 1)).slice(0, 10)} (${tz})`,
    `${w.calls}${w.colon}${n(t.calls)}${change} — ${n(t.success)} ${w.successful}, ${n(t.errors)} ${w.errors}`,
    ...(t.billed ? [`${w.billed}${w.colon}${n(t.billed)}`] : []),
    ...Object.entries(t.amounts || {}).map(([c, v]) => `${w.amount}${w.colon}${money(v, c)}`),
  ];
  const text = [
    w.subject(workspace, month),
    lines.join('\n'),
    top.length ? `${w.top}${w.colon.trimEnd()}\n${top.map((r) => `- ${rowName(r)}${w.colon}${n(r.calls)}`).join('\n')}` : '',
    ...(report.notes?.length ? [`${w.approximate}${w.colon.trimEnd()}\n${report.notes.map((x) => `- ${x}`).join('\n')}`] : []),
    w.attached(filename),
    `—\n${w.footer(workspace, name)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;font-size:15px;line-height:1.5;color:#1a1d21;max-width:600px">
<p style="font-size:17px;font-weight:600;margin:0 0 12px">${escapeHtml(w.subject(workspace, month))}</p>
${lines.map((l) => `<p style="margin:0 0 4px">${escapeHtml(l)}</p>`).join('\n')}
${
  top.length
    ? `<p style="font-weight:600;margin:16px 0 6px">${escapeHtml(w.top)}</p><table style="border-collapse:collapse;font-size:14px">${top
        .map((r) => `<tr><td style="padding:2px 16px 2px 0">${escapeHtml(rowName(r))}</td><td style="padding:2px 0;text-align:right">${escapeHtml(n(r.calls))}</td></tr>`)
        .join('')}</table>`
    : ''
}
${report.notes?.length ? `<p style="margin:16px 0 4px;color:#92400e">${escapeHtml(w.approximate)}${w.colon}${escapeHtml(report.notes.join(' — '))}</p>` : ''}
<p style="margin:16px 0 24px">${escapeHtml(w.attached(filename))}</p>
<p style="font-size:12px;color:#6b7280;margin:0">${escapeHtml(w.footer(workspace, name))}</p>
</div>`;
  return { subject: w.subject(workspace, month), text, html };
}

// sent: the report of the month before now, in the time zone of the workspace, to each address; what happened kept on
// the schedule (`scheduled`: by the monthly sweep, which marks the month done)
export async function sendSchedule(ctx, ws, row, { now = new Date(), scheduled = false } = {}) {
  const tz = zoneOf(ws);
  const { label, range } = monthBefore(tz, now);
  const p = row.params || {};
  const report = await usageReport({ workspaceId: ws.id, range, timezone: tz, by: p.by, split: p.split, compare: !!p.compare, apiId: p.api || null, planId: p.plan || null, applicationId: p.application || null, teamId: p.team || null, subscriptionId: p.subscription || null });
  const format = p.format || 'xlsx';
  const filename = `usage-${ws.slug}-by-${report.by}-${label}.${format}`;
  const content = format === 'csv' ? Buffer.from('\uFEFF' + csv(report), 'utf8') : Buffer.from(spreadsheet(report, { workspace: ws.name, by: `monthly email “${row.name}”` }));
  const contentType = format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const message = summaryEmail({ workspace: ws.name, name: row.name, report, filename, lang: row.lang });
  const { deliver } = await import('./email.js');
  const results = [];
  for (const to of row.recipients) {
    const r = await deliver({ to, ...message, kind: 'report.monthly', workspaceId: ws.id, attachments: [{ filename, contentType, content }] });
    results.push({ to, status: r.status, ...(r.error ? { error: r.error } : {}), delivery: r.delivery });
  }
  const failed = results.filter((r) => r.status === 'failed');
  const error = failed.length ? failed.map((r) => `${r.to}: ${r.error}`).join('; ').slice(0, 1000) : null;
  if (scheduled) await db`update report_schedules set last_sent_at = now(), last_error = ${error}, last_month = ${label} where id = ${row.id}`;
  else await db`update report_schedules set last_sent_at = now(), last_error = ${error} where id = ${row.id}`;
  await audit(ctx, {
    action: 'report.schedule.send',
    workspaceId: ws.id,
    entityKind: 'report_schedule',
    entityId: row.id,
    summary: `monthly email "${row.name}": the report of ${label} sent to ${results.filter((r) => r.status === 'sent').length} of ${results.length}${results.some((r) => r.status === 'kept') ? ' (kept: no transport)' : ''}${scheduled ? '' : ', at once'}`,
    data: { month: label, results },
  });
  return { month: label, file: filename, bytes: content.length, results };
}

// the sweep: each schedule whose month ended — an hour ago, in the time zone of its workspace — and was not sent yet;
// claimed first, so that one instance sends it
export async function sendDue({ now = new Date() } = {}) {
  const rows = await db`select s.*, w.timezone, w.slug, w.name as workspace_name from report_schedules s join workspaces w on w.id = s.workspace_id where s.enabled`;
  let n = 0;
  for (const row of rows) {
    const tz = row.timezone || UTC;
    const { label, range } = monthBefore(tz, new Date(now.getTime() - SETTLE_MS));
    if (row.last_month && row.last_month >= label) continue;
    if (now - range.to < SETTLE_MS) continue;
    const [claimed] = await db`update report_schedules set last_month = ${label} where id = ${row.id} and (last_month is null or last_month < ${label}) returning *`;
    if (!claimed) continue;
    const ws = (await db`select * from workspaces where id = ${row.workspace_id}`)[0];
    try {
      await sendSchedule({ user: null, via: 'report-schedules', role: 'admin', workspace: ws }, ws, claimed, { now: new Date(now.getTime() - SETTLE_MS), scheduled: true });
      n++;
    } catch (e) {
      await db`update report_schedules set last_error = ${String(e.message || e).slice(0, 1000)} where id = ${row.id}`;
    }
  }
  return n;
}
