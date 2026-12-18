// The reports a workspace sends by email each month, against a real server: set by its administrators, to any
// address; the month before, in the time zone of the workspace; a summary in the body, the report attached — as each
// transport takes a file —; sent once a month by the sweep, at once by hand; every send in the audit trail.
//
// Needs postgres (mise run up); a fake email provider; nothing reaches the gateway.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'rsched-test-token';

const { start } = await import('../server/main.js');
const { db, adb } = await import('../server/db/index.js');
const { invalidateEmailSettings } = await import('../server/domain/email.js');
const { monthBefore, sendDue } = await import('../server/domain/report-schedules.js');

const RUN = Date.now().toString(36);
const WS = `rsched-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const FINANCE = `finance-${RUN}@acme.test`;
let server;
let saved;
const ids = {};

// the provider: what it was asked to send
const provider = { requests: [] };
const fake = Bun.serve({
  port: 0,
  async fetch(req) {
    const text = await req.text();
    provider.requests.push({ path: new URL(req.url).pathname, type: req.headers.get('content-type'), text });
    return new Response(JSON.stringify({ Messages: [{ To: [{ MessageID: 1 }] }], id: 'x' }), { status: 200, headers: { 'content-type': 'application/json', 'x-message-id': 'sg-1' } });
  },
});
const API_BASE = `http://localhost:${fake.port}`;

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer rsched-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const ws = (p = '') => `/workspaces/${WS}${p}`;
const settings = async (value) => {
  const r = await call('PUT', '/settings/email', value);
  invalidateEmailSettings();
  return r;
};
const mailjet = () => provider.requests.filter((r) => r.path === '/v3.1/send').map((r) => JSON.parse(r.text).Messages[0]);

beforeAll(async () => {
  server = await start();
  saved = (await db`select value from settings where key = 'email'`)[0]?.value || null;
  expect((await settings({ transport: 'mailjet', from: 'Reports <no-reply@example.test>', apiKey: 'mj-key', apiSecret: 'mj-secret', apiBase: API_BASE })).status).toBe(200);
  ids.ws = (await ok('POST', '/workspaces', { name: `Reports by email ${RUN}`, slug: WS })).id;
  await ok('PUT', ws(), { timezone: 'Europe/Paris' });
  ids.api = (await ok('POST', ws('/apis'), { name: 'Books', version: '1.0.0', domain: `rsched-${RUN}.oto.tools` })).id;
  // the month before now, in Paris: 120 calls on its third day
  const { range } = monthBefore('Europe/Paris');
  ids.label = monthBefore('Europe/Paris').label;
  await adb`insert into call_rollups ${adb([{ hour: new Date(range.from.getTime() + 2 * 86400e3), workspace_id: ids.ws, api_id: ids.api, plan_id: '', subscription_id: '', application_id: '', method: 'GET', path: '/books', status_class: 200, calls: 120, errors: 0, rate_limited: 0, duration_sum: 1200, overhead_sum: 0, bytes_in: 0, bytes_out: 0, durations: {} }])}`;
});

afterAll(async () => {
  await adb`delete from call_rollups where workspace_id = ${ids.ws}`;
  await db`update settings set value = ${saved} where key = 'email'`.catch(() => {});
  if (!saved) await db`delete from settings where key = 'email'`;
  invalidateEmailSettings();
  try {
    await call('DELETE', ws());
  } catch (e) {
    console.error('cleanup', e.message);
  }
  fake.stop(true);
  server?.stop(true);
});

describe('a report sent by email each month', () => {
  test('set by the administrators, to any address: checked; its first send the month that starts next', async () => {
    expect((await call('POST', ws('/report-schedules'), { name: 'Finance', recipients: ['not-an-address'] })).status).toBe(400);
    expect((await call('POST', ws('/report-schedules'), { name: 'Finance', recipients: [] })).status).toBe(400);
    expect((await call('POST', ws('/report-schedules'), { name: 'Finance', recipients: [FINANCE], params: { by: 'person' } })).status).toBe(400);
    const s = await ok('POST', ws('/report-schedules'), { name: 'Finance', recipients: [FINANCE, FINANCE.toUpperCase()], params: { by: 'api', compare: true, format: 'xlsx' }, lang: 'fr' });
    ids.schedule = s.id;
    expect(s).toMatchObject({ name: 'Finance', recipients: [FINANCE], params: { by: 'api', split: 'none', compare: true, format: 'xlsx' }, lang: 'fr', enabled: true, last_month: ids.label });
    // nothing due: the month before is marked done
    provider.requests.length = 0;
    expect(await sendDue()).toBe(0);
    expect(mailjet()).toEqual([]);
    expect((await ok('GET', ws('/audit?action=report.schedule.create'))).items[0].summary).toContain(FINANCE);
  });

  test('sent at once: the month before in Paris, a summary in the body, the spreadsheet attached', async () => {
    const res = await ok('POST', ws(`/report-schedules/${ids.schedule}/send`));
    expect(res).toMatchObject({ month: ids.label, file: `usage-${WS}-by-api-${ids.label}.xlsx`, results: [{ to: FINANCE, status: 'sent' }] });
    const [m] = mailjet();
    expect(m.To).toEqual([{ Email: FINANCE }]);
    expect(m.Subject).toContain(`Reports by email ${RUN} — la consommation de`);
    expect(m.TextPart).toContain('Appels : 120');
    expect(m.TextPart).toContain('(Europe/Paris)');
    expect(m.TextPart).toContain(`Books 1.0.0 : 120`);
    expect(m.HTMLPart).toContain('Les plus appelés');
    const [a] = m.Attachments;
    expect([a.Filename, a.ContentType]).toEqual([res.file, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
    // a spreadsheet: a zip
    expect(Buffer.from(a.Base64Content, 'base64').subarray(0, 2).toString()).toBe('PK');
    // sent at once: the sweep still sends next month
    expect((await ok('GET', ws(`/report-schedules/${ids.schedule}`))).last_month).toBe(ids.label);
    const audit = (await ok('GET', ws('/audit?action=report.schedule.send'))).items[0];
    expect(audit.summary).toContain('sent to 1 of 1, at once');
    // the copy kept names the file
    const kept = (await ok('GET', `/settings/email/deliveries?q=${encodeURIComponent(FINANCE)}`)).items[0];
    expect((await ok('GET', `/settings/email/deliveries/${kept.id}`)).text).toContain(`[attached: ${res.file}`);
  });

  test('a csv, through another transport; the sweep sends a month not sent yet, once', async () => {
    await ok('PUT', ws(`/report-schedules/${ids.schedule}`), { params: { format: 'csv' }, lang: 'en' });
    await settings({ transport: 'sendgrid', from: 'Reports <no-reply@example.test>', apiKey: 'SG.key', apiBase: API_BASE });
    // the month before not sent yet: the sweep sends it
    await db`update report_schedules set last_month = '2000-01' where id = ${ids.schedule}`;
    provider.requests.length = 0;
    expect(await sendDue()).toBe(1);
    const sg = JSON.parse(provider.requests.find((r) => r.path === '/v3/mail/send').text);
    expect(sg.subject).toContain('the usage of');
    const [a] = sg.attachments;
    expect([a.filename, a.type, a.disposition]).toEqual([`usage-${WS}-by-api-${ids.label}.csv`, 'text/csv; charset=utf-8', 'attachment']);
    expect(Buffer.from(a.content, 'base64').toString('utf8')).toContain('Books 1.0.0');
    expect((await ok('GET', ws(`/report-schedules/${ids.schedule}`))).last_month).toBe(ids.label);
    // once
    expect(await sendDue()).toBe(0);
    // through mailgun: a multipart form, the file in it
    await settings({ transport: 'mailgun', from: 'Reports <no-reply@example.test>', apiKey: 'mg-key', domain: 'mg.example.test', apiBase: API_BASE });
    provider.requests.length = 0;
    await ok('POST', ws(`/report-schedules/${ids.schedule}/send`));
    const mg = provider.requests.at(-1);
    expect(mg.type).toStartWith('multipart/form-data');
    expect(mg.text).toContain(`filename="usage-${WS}-by-api-${ids.label}.csv"`);
  });

  test('paused, it is not sent; deleted, gone', async () => {
    await ok('PUT', ws(`/report-schedules/${ids.schedule}`), { enabled: false });
    await db`update report_schedules set last_month = '2000-01' where id = ${ids.schedule}`;
    expect(await sendDue()).toBe(0);
    await ok('DELETE', ws(`/report-schedules/${ids.schedule}`));
    expect((await ok('GET', ws('/report-schedules')))).toEqual([]);
  });
});
