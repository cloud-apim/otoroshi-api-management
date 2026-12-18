// GET /api/metrics, against the stack: who reads it, on which instances, and what it says when
// something goes wrong — a task that fails, events refused, a database that does not answer.
//
// Needs the docker stack (mise run up). Starts its own instances of the product, and stops them.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';
import { connect, createServer } from 'node:net';

setDefaultTimeout(90000);

const { config } = await import('../server/config.js');
const { adb, db } = await import('../server/db/index.js');

const RUN = Date.now().toString(36);
const ADMIN = 'metrics-admin-token';
const TOKEN = 'metrics-scrape-token';
const INSTANCES = {
  all: { port: 9141, roles: 'ingester,api,backoffice,portal' },
  ingester: { port: 9142, roles: 'ingester' },
  // the analytics database of this one is behind a relay the test cuts
  cut: { port: 9143, roles: 'ingester,api', relay: true },
};
const procs = [];
// what the instance `ingester` pushes over OTLP, every second
const pushed = [];
const receiver = Bun.serve({
  port: 0,
  async fetch(req) {
    pushed.push({ path: new URL(req.url).pathname, type: req.headers.get('content-type'), auth: req.headers.get('authorization'), body: Buffer.from(await req.arrayBuffer()) });
    return new Response(new Uint8Array(0), { headers: { 'content-type': 'application/x-protobuf' } });
  },
});
const url = (name, path = '/api/metrics') => `http://localhost:${INSTANCES[name].port}${path}`;
const bearer = (token) => ({ authorization: `Bearer ${token}` });

// the exposition read as a scraper does: every sample under a family that said its type, once
function parse(text) {
  const types = new Map();
  const samples = new Map();
  expect(text.endsWith('\n')).toBe(true);
  for (const line of text.trimEnd().split('\n')) {
    const type = /^# TYPE (\S+) (counter|gauge|histogram)$/.exec(line);
    if (type) {
      expect([type[1], types.has(type[1])]).toEqual([type[1], false]);
      types.set(type[1], type[2]);
      continue;
    }
    if (line.startsWith('# HELP ')) continue;
    const m = /^([a-z_]+)(\{(?:[a-z_]+="(?:[^"\\]|\\.)*",?)*\})? (\S+)$/.exec(line);
    expect([line, !!m]).toEqual([line, true]);
    const family = types.has(m[1]) ? m[1] : m[1].replace(/_(bucket|sum|count)$/, '');
    expect([line, types.has(family)]).toEqual([line, true]);
    const key = m[1] + (m[2] || '');
    expect([key, samples.has(key)]).toEqual([key, false]);
    expect([line, Number.isFinite(Number(m[3]))]).toEqual([line, true]);
    samples.set(key, Number(m[3]));
  }
  return samples;
}
const scrape = async (name) => {
  const res = await fetch(url(name), { headers: bearer(TOKEN) });
  expect(res.status).toBe(200);
  return parse(await res.text());
};
// the state is read every ten seconds at most
async function until(name, ok, what) {
  let got;
  for (let i = 0; i < 40; i++) {
    got = await scrape(name);
    if (ok(got)) return got;
    await Bun.sleep(1000);
  }
  throw new Error(`${what}: never seen`);
}

// a relay to the database of the stack, whose bytes stop on demand: a database that hangs
const relay = { port: 9149, frozen: false, sockets: new Set(), server: null };
function startRelay() {
  const target = new URL(config.db.analytics);
  const [host, port] = [target.hostname, Number(target.port || 5432)];
  relay.server = createServer((client) => {
    const upstream = connect(port, host);
    for (const [from, to] of [[client, upstream], [upstream, client]]) {
      relay.sockets.add(from);
      from.on('data', (d) => relay.frozen || to.write(d));
      from.on('error', () => to.destroy());
      from.on('close', () => to.destroy());
    }
  }).listen(relay.port, '127.0.0.1');
  target.hostname = '127.0.0.1';
  target.port = String(relay.port);
  return target.toString();
}

beforeAll(async () => {
  const relayed = startRelay();
  for (const i of Object.values(INSTANCES))
    procs.push(
      Bun.spawn(['bun', 'server/main.js'], {
        cwd: new URL('..', import.meta.url).pathname,
        env: {
          ...process.env,
          APIM_ROLES: i.roles,
          APIM_PORT: String(i.port),
          APIM_ADMIN_TOKEN: ADMIN,
          APIM_METRICS_TOKEN: TOKEN,
          APIM_WORKERS_ENABLED: 'false',
          APIM_DATABASE_POOL: '3',
          APIM_ANALYTICS_DATABASE_POOL: '2',
          ...(i.relay ? { APIM_ANALYTICS_DATABASE_URL: relayed } : {}),
          ...(i.roles === 'ingester'
            ? {
                APIM_METRICS_OTLP_ENDPOINT: `http://127.0.0.1:${receiver.port}`,
                APIM_METRICS_OTLP_INTERVAL_MS: '1000',
                APIM_METRICS_OTLP_HEADERS: 'authorization=Bearer%20otlp-token',
                APIM_METRICS_OTLP_RESOURCE_ATTRIBUTES: `k8s.namespace.name=metrics-${RUN}`,
              }
            : {}),
        },
        stdout: 'ignore',
        stderr: 'ignore',
      })
    );
  for (const name of Object.keys(INSTANCES)) {
    let up = false;
    for (let i = 0; i < 120 && !up; i++) up = (await fetch(url(name, '/health')).then((r) => r.ok).catch(() => false)) || (await Bun.sleep(250), false);
    if (!up) throw new Error(`instance ${name} did not start`);
  }
});

afterAll(async () => {
  for (const p of procs) p.kill('SIGKILL');
  await Promise.all(procs.map((p) => p.exited));
  for (const s of relay.sockets) s.destroy();
  relay.server?.close();
  receiver.stop(true);
  await db`delete from tasks where dedupe_key like ${`metrics-${RUN}-%`}`;
  await adb`delete from calls where req_id = ${`metrics-${RUN}`}`;
  await adb`delete from raw_events where payload->>'reqId' = ${`metrics-${RUN}`}`;
});

describe('pushed over OTLP', () => {
  test('an instance given an endpoint pushes its metrics and those of the installation, as protobuf, with the headers and the resource given', async () => {
    const { decodeProtobuf } = await import('../server/metrics/otlp.js');
    for (let i = 0; i < 60 && !pushed.length; i++) await Bun.sleep(250);
    expect(pushed.length).toBeGreaterThan(0);
    const last = pushed.at(-1);
    expect([last.path, last.type, last.auth]).toEqual(['/v1/metrics', 'application/x-protobuf', 'Bearer otlp-token']);
    const [resourceMetrics] = decodeProtobuf(last.body).resourceMetrics;
    const resource = Object.fromEntries(resourceMetrics.resource.attributes.map((a) => [a.key, a.value.stringValue]));
    expect(resource).toMatchObject({ 'service.name': 'otoroshi-api-management', 'k8s.namespace.name': `metrics-${RUN}` });
    expect(resource['service.instance.id']).toEndWith(`:${INSTANCES.ingester.port}`);
    const metrics = new Map(resourceMetrics.scopeMetrics[0].metrics.map((m) => [m.name, m]));
    const point = (name, labels) => (metrics.get(name).gauge || metrics.get(name).sum).dataPoints.find((p) => Object.entries(labels).every(([k, v]) => p.attributes.some((a) => a.key === k && a.value.stringValue === v)));
    expect(point('apim_info', { roles: 'ingester' }).asDouble).toBe(1);
    expect(point('apim_database_up', { database: 'app' }).asDouble).toBe(1);
    expect(metrics.get('apim_ingest_batches_total').sum).toMatchObject({ aggregationTemporality: 2, isMonotonic: true });
    // the push is a worker of its own, counted like the others
    const seen = pushed.length;
    for (let i = 0; i < 20 && pushed.length <= seen; i++) await Bun.sleep(250);
    const again = new Map(decodeProtobuf(pushed.at(-1).body).resourceMetrics[0].scopeMetrics[0].metrics.map((m) => [m.name, m]));
    expect(again.get('apim_worker_runs_total').sum.dataPoints.find((p) => p.attributes.some((a) => a.value.stringValue === 'metrics_export') && p.attributes.some((a) => a.value.stringValue === 'ok')).asDouble).toBeGreaterThan(0);
  });
});

describe('who reads the metrics', () => {
  test('the token of the scraper opens them and nothing else', async () => {
    const res = await fetch(url('all'), { headers: bearer(TOKEN) });
    expect([res.status, res.headers.get('content-type')]).toEqual([200, 'text/plain; version=0.0.4; charset=utf-8']);
    expect((await fetch(url('all', '/api/me'), { headers: bearer(TOKEN) })).status).toBe(401);
    expect((await fetch(url('all'), { method: 'POST', headers: { ...bearer(TOKEN), 'content-type': 'application/json' } })).status).not.toBe(200);
  });

  test('the installation administrators too; nobody else', async () => {
    expect((await fetch(url('all'), { headers: bearer(ADMIN) })).status).toBe(200);
    expect((await fetch(url('all'))).status).toBe(401);
    expect((await fetch(url('all'), { headers: bearer('wrong') })).status).toBe(401);
    expect((await fetch(url('all'), { headers: { authorization: 'Bearer ' } })).status).toBe(401);
    // a personal token: the one of an administrator opens them, the one of a producer does not
    const admin = { ...bearer(ADMIN), 'content-type': 'application/json' };
    const call = async (method, path, body, headers = admin) => (await fetch(url('all', `/api${path}`), { method, headers, body: body && JSON.stringify(body) })).json();
    const user = await call('POST', '/users', { email: `metrics-${RUN}@example.com`, name: 'Metrics', password: 'a-long-password' });
    try {
      const login = await fetch(url('all', '/backoffice/api/auth/login'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `metrics-${RUN}@example.com`, password: 'a-long-password' }) });
      const cookie = login.headers.get('set-cookie').split(';')[0];
      expect((await fetch(url('all', '/backoffice/api/metrics'), { headers: { cookie } })).status).toBe(403);
      const own = await (await fetch(url('all', '/backoffice/api/me/tokens'), { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'metrics' }) })).json();
      expect((await fetch(url('all'), { headers: bearer(own.token) })).status).toBe(403);
    } finally {
      await call('DELETE', `/users/${user.id}`);
    }
  });

  test('an instance without the admin api answers its own', async () => {
    const m = await scrape('ingester');
    expect([...m.keys()].find((k) => k.startsWith('apim_info'))).toContain('roles="ingester"');
    expect((await fetch(url('ingester'))).status).toBe(401);
    expect((await fetch(url('ingester', '/api/me'), { headers: bearer(ADMIN) })).status).toBe(404);
    // the state of the installation, the same as from the others
    expect([m.get('apim_database_up{database="app"}'), m.get('apim_database_up{database="analytics"}'), m.get('apim_gateway_up')]).toEqual([1, 1, 1]);
    expect(m.has('apim_tasks_oldest_seconds{state="pending"}')).toBe(true);
  });
});

describe('what they say', () => {
  test('every part of the state is read, every series is there at 0 before anything happens', async () => {
    const m = await scrape('all');
    const parts = [...m].filter(([k]) => k.startsWith('apim_state_up'));
    expect(parts.length).toBeGreaterThan(8);
    for (const [k, v] of parts) expect([k, v]).toEqual([k, 1]);
    for (const k of ['apim_http_requests_total{face="console",status="5xx"}', 'apim_task_runs_total{kind="deploy_api",outcome="failed"}', 'apim_deliveries_total{channel="webhook",outcome="error"}', 'apim_gateway_requests_total{method="POST",outcome="unreachable"}'])
      expect([k, m.get(k)]).toEqual([k, 0]);
    for (const k of ['apim_tasks{kind="sync_subscription",state="failed"}', 'apim_drift_entities{kind="api",status="missing"}', 'apim_api_deployments{status="failed"}', 'apim_webhook_endpoints{state="stopped"}']) expect([k, m.has(k)]).toEqual([k, true]);
  });

  test('the requests and the batches of events are counted, the scrapes and the probes are not', async () => {
    const before = await scrape('ingester');
    const post = (token, body) => fetch(url('ingester', '/ingest'), { method: 'POST', headers: bearer(token), body });
    const at = new Date(Date.now() - 20000).toISOString();
    await post('wrong', '[]');
    await post(config.ingest.token, 'not json');
    await post(config.ingest.token, JSON.stringify([{ '@type': 'GatewayEvent', '@timestamp': at, reqId: `metrics-${RUN}`, method: 'GET', url: 'http://metrics.example/x', status: 200, duration: 3 }, { '@type': 'AlertEvent' }]));
    await fetch(url('ingester', '/health'));
    const after = await scrape('ingester');
    const grew = (k) => after.get(k) - before.get(k);
    expect(['rejected', 'invalid', 'stored', 'error'].map((o) => grew(`apim_ingest_batches_total{outcome="${o}"}`))).toEqual([1, 1, 1, 0]);
    expect(['call', 'other', 'ai'].map((t) => grew(`apim_ingest_events_total{type="${t}"}`))).toEqual([1, 1, 0]);
    expect(grew('apim_ingest_unattributed_calls_total')).toBe(1);
    // 20 seconds between the call and its ingestion
    expect([after.get('apim_ingest_delay_seconds_bucket{le="10"}'), after.get('apim_ingest_delay_seconds_bucket{le="30"}')]).toEqual([0, 1]);
    expect(['2xx', '4xx', '5xx'].map((s) => grew(`apim_http_requests_total{face="ingest",status="${s}"}`))).toEqual([1, 1, 1]);
    const answered = (m) => [...m].filter(([k]) => k.startsWith('apim_http_request_duration_seconds_count')).reduce((n, [, v]) => n + v, 0);
    expect(answered(after) - answered(before)).toBe(3);
  });

  test('a task that waits, one tried again and one given up show in the queue, with their age', async () => {
    const task = (key, status, attempts, age) => db`insert into tasks (id, kind, payload, dedupe_key, status, attempts, run_after, created_at)
      values (${`task_metrics_${RUN}_${key}`}, 'sync_subscription', ${{ subscription_id: 'sub_none' }}, ${`metrics-${RUN}-${key}`}, ${status}, ${attempts}, now() + interval '1 hour', now() - make_interval(secs => ${age}))`;
    const K = (state) => `apim_tasks{kind="metrics_test",state="${state}"}`;
    await task('a', 'pending', 0, 400);
    await task('b', 'pending', 3, 7200);
    await task('c', 'failed', 25, 90000);
    // a kind of its own: the workers of the stack dismiss the failed task of a subscription that is gone
    await db`update tasks set kind = 'metrics_test' where dedupe_key like ${`metrics-${RUN}-%`}`;
    const m = await until('all', (x) => x.get(K('failed')) === 1, 'the tasks');
    expect(['pending', 'retrying', 'running', 'failed'].map((s) => m.get(K(s)))).toEqual([1, 1, 0, 1]);
    expect(m.get('apim_tasks_oldest_seconds{state="pending"}')).toBeGreaterThanOrEqual(400);
    expect(m.get('apim_tasks_oldest_seconds{state="retrying"}')).toBeGreaterThanOrEqual(7200);
    expect(m.get('apim_tasks_oldest_seconds{state="failed"}')).toBeGreaterThanOrEqual(90000);
    // the same from an instance that runs no task
    expect((await until('ingester', (x) => x.get(K('failed')) === 1, 'the tasks, from the ingester')).get(K('retrying'))).toBe(1);
  });

  test('a database that hangs: said down within the time of a scrape, its metrics absent, the rest still there', async () => {
    await until('cut', (x) => x.get('apim_database_up{database="analytics"}') === 1, 'the analytics database up');
    relay.frozen = true;
    const m = await until('cut', (x) => x.get('apim_database_up{database="analytics"}') === 0, 'the analytics database down');
    expect([m.get('apim_state_up{part="ingestion"}'), m.has('apim_rollup_pending_calls')]).toEqual([0, false]);
    expect([m.get('apim_database_up{database="app"}'), m.get('apim_state_up{part="tasks"}'), m.get('apim_gateway_up')]).toEqual([1, 1, 1]);
    await Bun.sleep(10500);
    const started = Date.now();
    await scrape('cut');
    expect(Date.now() - started).toBeLessThan(6000);
  });
});
