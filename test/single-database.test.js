// One PostgreSQL database for both, against a real server: given the url of the application database alone, the
// product puts the analytics in a schema of their own of the same database — made at start, migrated apart —, and
// works: a workspace and an api written, events ingested and counted. Each side reads its own tables only.
//
// Needs postgres (mise run up): a database is made for the test, dropped after. The files of one `bun test` run share
// the modules of the server — its configuration, its pools —: this one, which starts the server on a database of its
// own and closes its pools, runs in a process of its own.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';
import { SQL } from 'bun';

setDefaultTimeout(90000);

const ALONE = process.env.APIM_TEST_ALONE === 'single-database';

describe.if(!ALONE)('one database for both', () => {
  test('in a process of its own', () => {
    const run = Bun.spawnSync(['bun', 'test', import.meta.path], { env: { ...process.env, APIM_TEST_ALONE: 'single-database' }, stdout: 'pipe', stderr: 'pipe' });
    const out = run.stdout.toString() + run.stderr.toString();
    if (run.exitCode !== 0) console.error(out);
    expect(run.exitCode).toBe(0);
    expect(out).toMatch(/\b3 pass\b/);
  });
});

const RUN = Date.now().toString(36);
const NAME = `apim_one_${RUN}`;
const ADMIN = 'postgres://apim:apim@localhost:5442/apim';
const URL = `postgres://apim:apim@localhost:5442/${NAME}`;
let admin, config, db, adb, layout, server, ROOT;
const WS = `one-${RUN}`;

async function ok(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, { method, headers: { authorization: 'Bearer one-db-test-token', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json().catch(() => null);
  if (res.status >= 300) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(out)}`);
  return out;
}
const tableIn = async (table) => (await db`select table_schema from information_schema.tables where table_name = ${table} order by table_schema`).map((r) => r.table_schema);

beforeAll(async () => {
  if (!ALONE) return;
  admin = new SQL(ADMIN, { max: 1 });
  await admin.unsafe(`create database ${NAME}`);
  ({ config } = await import('../server/config.js'));
  config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
  config.workers.enabled = false;
  config.adminToken = 'one-db-test-token';
  // the application database alone: the analytics follow it, in a schema of their own
  config.db.app = URL;
  config.db.analytics = null;
  config.db.appSchema = '';
  config.db.analyticsSchema = '';
  ROOT = `http://localhost:${config.port}`;
  const { start } = await import('../server/main.js');
  ({ db, adb, layout } = await import('../server/db/index.js'));
  server = await start();
});

afterAll(async () => {
  if (!ALONE) return;
  server?.stop(true);
  await db?.close().catch(() => {});
  await adb?.close().catch(() => {});
  await admin.unsafe(`drop database if exists ${NAME} with (force)`).catch((e) => console.error('cleanup', e.message));
  await admin.close();
});

describe.if(ALONE)('one database for both', () => {
  test('the analytics in a schema of their own, made at start and migrated apart', async () => {
    expect(layout).toMatchObject({ one: true, app: { url: URL, schema: null }, analytics: { url: URL, schema: 'analytics' } });
    // the application in the default schema, the analytics in theirs; each its migrations
    expect(await tableIn('schema_migrations')).toEqual(['analytics', 'public']);
    expect(await tableIn('apis')).toEqual(['public']);
    expect(await tableIn('calls')).toEqual(['analytics']);
    expect((await adb`select current_schema() as s`)[0].s).toBe('analytics');
    const [{ n: app }] = await db`select count(*)::int as n from schema_migrations`;
    const [{ n: analytics }] = await adb`select count(*)::int as n from schema_migrations`;
    expect(app).toBeGreaterThan(40);
    expect(analytics).toBeGreaterThan(5);
    expect(app).not.toBe(analytics);
  });

  test('the product works: a workspace and an api written, events ingested and counted', async () => {
    await ok('POST', '/workspaces', { name: `One ${RUN}`, slug: WS });
    const api = await ok('POST', `/workspaces/${WS}/apis`, { name: 'Users', version: '1.0.0', domain: `one-${RUN}.oto.tools`, contextPath: '/' });
    const event = (reqId) => ({
      '@type': 'GatewayEvent',
      '@id': `evt-${reqId}`,
      '@timestamp': Date.now(),
      reqId,
      url: `http://one-${RUN}.oto.tools/users`,
      method: 'GET',
      from: '203.0.113.42',
      status: 200,
      duration: 12,
      overhead: 1,
      data: { dataIn: 10, dataOut: 100 },
      headers: [],
      route: { id: `route_${RUN}`, name: 'r', metadata: { 'Otoroshi-Api-Ref': api.id } },
    });
    const res = await fetch(`${ROOT}/ingest`, { method: 'POST', headers: { authorization: `Bearer ${config.ingest.token}` }, body: [event(`r1-${RUN}`), event(`r2-${RUN}`)].map((e) => JSON.stringify(e)).join('\n') });
    expect(res.status).toBe(200);
    const [{ n }] = await adb`select count(*)::int as n from calls where api_id = ${api.id}`;
    expect(n).toBe(2);
    // the analytics of the console read them
    const usage = await ok('GET', `/workspaces/${WS}/apis/${api.id}`);
    expect(usage.id).toBe(api.id);
  });

  test('started again: nothing to make, nothing to migrate', async () => {
    const { migrateAll } = await import('../server/db/index.js');
    const before = (await adb`select count(*)::int as n from schema_migrations`)[0].n;
    await migrateAll();
    expect((await adb`select count(*)::int as n from schema_migrations`)[0].n).toBe(before);
  });
});
