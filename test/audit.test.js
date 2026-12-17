// The audit trail, searched by a period and exported as the list shows it: from and to included, a
// date alone as `to` being the whole day; csv, spreadsheet or json, every page of the list; the export
// itself traced; the viewers of a workspace neither list nor export it.
//
// Needs the database of the docker stack (mise run up), not the gateway.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'audit-test-token';

const { start } = await import('../server/main.js');
const { db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const WS = `audit-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
const PASSWORD = `pw-${RUN}-secret`;
const VIEWER = `vic-${RUN}@audit.test`;
let server;
let wsId;
let viewerToken;

async function as(token, method, path) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: `Bearer ${token}` } });
  return res;
}
async function ok(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer audit-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json().catch(() => null);
  if (res.status >= 300) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(out)}`);
  return out;
}
const list = (q) => ok('GET', `/workspaces/${WS}/audit?${new URLSearchParams(q)}`);
const exported = (q, base = `/workspaces/${WS}/audit/export`) => as('audit-test-token', 'GET', `${base}?${new URLSearchParams(q)}`);

beforeAll(async () => {
  server = await start();
  wsId = (await ok('POST', '/workspaces', { name: `Audit ${RUN}`, slug: WS })).id;
  // three events of the past, at known times
  const events = [
    ['2026-01-10T10:00:00Z', 'test.alpha', `first ${RUN}`, {}],
    ['2026-01-11T12:00:00Z', 'test.beta', `=SUM(1) "quoted", ${RUN}`, { k: 'v' }],
    ['2026-01-12T09:00:00Z', 'test.alpha', `third ${RUN}`, {}],
  ];
  for (const [at, action, summary, data] of events)
    await db`insert into audit_events (workspace_id, at, actor, action, entity_kind, entity_id, summary, data, ip)
      values (${wsId}, ${at}, ${{ id: 'usr_test', email: 'ann@audit.test', name: 'Ann', via: 'api' }}, ${action}, 'api', 'api_test', ${summary}, ${data}, '10.0.0.1')`;
  await ok('POST', `/workspaces/${WS}/members`, { email: VIEWER, name: 'Vic', password: PASSWORD, role: 'viewer' });
  const login = await fetch(`${ROOT}/backoffice/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: VIEWER, password: PASSWORD }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  viewerToken = (await (await fetch(`${ROOT}/backoffice/api/me/tokens`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'audit test' }) })).json()).token;
});

afterAll(async () => {
  try {
    await ok('DELETE', `/workspaces/${WS}`);
    const [viewer] = (await ok('GET', `/users?q=${encodeURIComponent(VIEWER)}`)).items;
    if (viewer) await ok('DELETE', `/users/${viewer.id}`);
    await db`delete from audit_events where workspace_id = ${wsId} and action like 'test.%'`;
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the audit trail by a period', () => {
  test('from and to included; a date alone as to is that whole day', async () => {
    const day = await list({ action: 'test.', from: '2026-01-11', to: '2026-01-11' });
    expect(day.items.map((e) => e.action)).toEqual(['test.beta']);
    expect(day.total).toBe(1);
    const since = await list({ action: 'test.', from: '2026-01-10T10:00:00Z' });
    expect(since.items.map((e) => e.summary)).toEqual([`third ${RUN}`, `=SUM(1) "quoted", ${RUN}`, `first ${RUN}`]);
    const until = await list({ action: 'test.', to: '2026-01-11T11:59:59Z' });
    expect(until.items.map((e) => e.summary)).toEqual([`first ${RUN}`]);
    // with the search and the paging
    const page = await list({ action: 'test.', from: '2026-01-10', q: 'third', limit: 1 });
    expect(page).toMatchObject({ total: 1, limit: 1 });
  });

  test('a date that is not one is refused', async () => {
    const res = await exported({ from: 'yesterday' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('from');
    expect((await as('audit-test-token', 'GET', `/workspaces/${WS}/audit?to=nope`)).status).toBe(400);
  });
});

describe('the audit trail exported', () => {
  test('as CSV: every event the list matches, a formula kept a text, the data as JSON', async () => {
    const res = await exported({ action: 'test.', from: '2026-01-10' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toMatch(new RegExp(`attachment; filename="audit-${WS}-[0-9-]+\\.csv"`));
    expect(res.headers.get('x-apim-exported')).toBe('3');
    expect(res.headers.get('x-apim-truncated')).toBe('false');
    // a BOM first, so that a spreadsheet reads it as UTF-8
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = new TextDecoder().decode(bytes).trim().split('\r\n');
    expect(lines[0]).toBe('Time (UTC),Actor,Actor name,Via,Action,Entity kind,Entity,Summary,Address,Data,Id');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toStartWith('2026-01-12T09:00:00.000Z,ann@audit.test,Ann,api,test.alpha,api,api_test,');
    expect(lines[2]).toContain(`"'=SUM(1) ""quoted"", ${RUN}"`);
    expect(lines[2]).toContain('"{""k"":""v""}"');
  });

  test('as a spreadsheet, with what it holds; as JSON, the events as they are', async () => {
    const xlsx = await exported({ action: 'test.', from: '2026-01-11', format: 'xlsx' });
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const bytes = new Uint8Array(await xlsx.arrayBuffer());
    expect(String.fromCharCode(bytes[0], bytes[1])).toBe('PK');
    // read back by a spreadsheet, when there is one
    if (Bun.which('soffice')) {
      const dir = mkdtempSync(join(tmpdir(), 'audit-'));
      writeFileSync(join(dir, 'a.xlsx'), bytes);
      Bun.spawnSync(['soffice', '--headless', '--convert-to', 'csv', '--outdir', dir, join(dir, 'a.xlsx')]);
      const rows = readFileSync(join(dir, 'a.csv'), 'utf8').trim().split('\n');
      expect(rows).toHaveLength(3);
      expect(rows[1]).toStartWith('2026-01-12 09:00:00,ann@audit.test');
    }
    const json = await exported({ action: 'test.beta', format: 'json' });
    expect(json.headers.get('content-type')).toContain('application/json');
    const events = await json.json();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'test.beta', data: { k: 'v' }, actor: { email: 'ann@audit.test' }, ip: '10.0.0.1' });
    expect((await exported({ format: 'pdf' })).status).toBe(400);
  });

  test('the export is itself in the audit trail', async () => {
    await exported({ action: 'test.alpha', format: 'json' });
    const [last] = (await list({ action: 'audit.export', limit: 1 })).items;
    expect(last).toMatchObject({ action: 'audit.export', entity_kind: 'workspace', entity_id: wsId, data: { format: 'json', count: 2, filter: { action: 'test.alpha' } } });
    expect(last.summary).toBe('audit trail exported: 2 events');
  });

  test('the installation export names the workspace of each event', async () => {
    const res = await exported({ action: 'test.', q: RUN }, '/audit/export');
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split('\r\n');
    expect(lines[0]).toStartWith('Time (UTC),Workspace,Actor');
    expect(lines.slice(1).every((l) => l.split(',')[1] === WS)).toBe(true);
    expect(lines).toHaveLength(4);
  });

  test('a viewer neither lists nor exports it', async () => {
    expect((await as(viewerToken, 'GET', `/workspaces/${WS}/audit`)).status).toBe(403);
    expect((await as(viewerToken, 'GET', `/workspaces/${WS}/audit/export`)).status).toBe(403);
    expect((await as(viewerToken, 'GET', '/audit/export')).status).toBe(403);
  });
});
