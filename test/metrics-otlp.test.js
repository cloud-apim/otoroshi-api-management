// The metrics pushed over OTLP/HTTP: the configuration, the request made of the families of the registry,
// its protobuf encoding byte for byte, and the push to a receiver — what it answers on a refusal or a
// partial success. No infrastructure: the receiver is started here.

import { describe, test, expect, afterAll } from 'bun:test';
import { Counter, Gauge, Histogram } from '../server/metrics/registry.js';
import { decodeProtobuf, encodeProtobuf, otlpRequest, otlpSettings, pushMetrics } from '../server/metrics/otlp.js';

const conf = (over) => ({ endpoint: 'http://collector:4318', protocol: 'http/protobuf', headers: '', intervalMs: 60000, resourceAttributes: '', ...over });

describe('the configuration', () => {
  test('none without an endpoint; the path of the metrics after a base, a path given kept', () => {
    expect(otlpSettings(conf({ endpoint: null }))).toBeNull();
    expect(otlpSettings(conf(), { port: 9000 }).url).toBe('http://collector:4318/v1/metrics');
    expect(otlpSettings(conf({ endpoint: 'https://otlp.example.com/otlp/v1/metrics' })).url).toBe('https://otlp.example.com/otlp/v1/metrics');
  });

  test('the headers and the resource attributes as OpenTelemetry writes them, decoded; the resource says the instance', () => {
    const s = otlpSettings(conf({ headers: 'Authorization=Bearer%20abc, x-scope-orgid=team-a', resourceAttributes: 'k8s.namespace.name=apim,deployment.environment.name=recette' }), { port: 9001, installationName: 'production' });
    expect(s.headers).toEqual({ Authorization: 'Bearer abc', 'x-scope-orgid': 'team-a' });
    expect(s.resource).toMatchObject({ 'service.name': 'otoroshi-api-management', 'k8s.namespace.name': 'apim', 'deployment.environment.name': 'recette' });
    expect(s.resource['service.instance.id']).toEndWith(':9001');
    expect(otlpSettings(conf(), { installationName: 'production' }).resource['deployment.environment.name']).toBe('production');
    expect([s.protocol, s.intervalMs, s.timeoutMs]).toEqual(['http/protobuf', 60000, 10000]);
  });

  test('what is wrong refuses the start, all of it at once', () => {
    let error;
    try {
      otlpSettings(conf({ endpoint: 'collector:4318', protocol: 'grpc', intervalMs: 10, headers: 'nokey' }));
    } catch (e) {
      error = e;
    }
    expect(error.config).toBe(true);
    for (const v of ['APIM_METRICS_OTLP_ENDPOINT', 'APIM_METRICS_OTLP_PROTOCOL', 'APIM_METRICS_OTLP_INTERVAL_MS', 'APIM_METRICS_OTLP_HEADERS']) expect(error.message).toContain(v);
  });
});

// the three kinds of the registry, as the product has them
function sample() {
  const requests = new Counter('apim_http_requests_total', 'Requests answered', ['face', 'status']);
  requests.inc({ face: 'api', status: '2xx' }, 3);
  const up = new Gauge('apim_database_up', 'The database answers', ['database']);
  up.set({ database: 'app' }, 1);
  const empty = new Gauge('apim_nothing_yet', 'No series');
  const duration = new Histogram('apim_http_request_duration_seconds', 'Time to answer', ['face'], [0.1, 1]);
  for (const v of [0.05, 0.5, 0.7, 5]) duration.observe({ face: 'api' }, v);
  return [requests, up, empty, duration];
}

describe('the request', () => {
  const request = otlpRequest(sample(), { resource: { 'service.name': 'otoroshi-api-management' }, startMs: 1_700_000_000_000, nowMs: 1_700_000_060_000.5 });
  const metrics = request.resourceMetrics[0].scopeMetrics[0].metrics;

  test('a counter is a monotonic cumulative sum, a gauge a gauge, under the names of /api/metrics; a family without a series is not sent', () => {
    expect(metrics.map((m) => m.name)).toEqual(['apim_http_requests_total', 'apim_database_up', 'apim_http_request_duration_seconds']);
    expect(metrics[0].sum).toEqual({
      dataPoints: [{ attributes: [{ key: 'face', value: { stringValue: 'api' } }, { key: 'status', value: { stringValue: '2xx' } }], startTimeUnixNano: '1700000000000000000', timeUnixNano: '1700000060000500000', asDouble: 3 }],
      aggregationTemporality: 2,
      isMonotonic: true,
    });
    expect(metrics[1].gauge.dataPoints).toEqual([{ attributes: [{ key: 'database', value: { stringValue: 'app' } }], timeUnixNano: '1700000060000500000', asDouble: 1 }]);
  });

  test('a histogram: a count per bucket, not cumulated, the last beyond the last bound', () => {
    expect(metrics[2].histogram.aggregationTemporality).toBe(2);
    expect(metrics[2].histogram.dataPoints[0]).toMatchObject({ count: '4', sum: 6.25, bucketCounts: ['1', '2', '1'], explicitBounds: [0.1, 1] });
  });

  test('in protobuf, byte for byte where it is known; read back, the same request', () => {
    // KeyValue { key: "a", value: { string_value: "b" } }
    expect([...encodeProtobuf({ key: 'a', value: { stringValue: 'b' } }, 'KeyValue')]).toEqual([0x0a, 0x01, 0x61, 0x12, 0x03, 0x0a, 0x01, 0x62]);
    // Sum { aggregation_temporality: 2, is_monotonic: true }
    expect([...encodeProtobuf({ aggregationTemporality: 2, isMonotonic: true }, 'Sum')]).toEqual([0x10, 0x02, 0x18, 0x01]);
    // NumberDataPoint { time_unix_nano: 1 (fixed64), as_double: 1.5 }
    expect([...encodeProtobuf({ timeUnixNano: '1', asDouble: 1.5 }, 'NumberDataPoint')]).toEqual([0x19, 1, 0, 0, 0, 0, 0, 0, 0, 0x21, 0, 0, 0, 0, 0, 0, 0xf8, 0x3f]);
    // HistogramDataPoint { bucket_counts: [1, 2] }, packed
    expect([...encodeProtobuf({ bucketCounts: ['1', '2'] }, 'HistogramDataPoint')]).toEqual([0x32, 16, 1, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0]);
    expect(decodeProtobuf(encodeProtobuf(request))).toEqual(request);
  });
});

describe('the push', () => {
  const received = [];
  let answer = () => new Response(encodeProtobuf({}, 'ExportMetricsServiceResponse'), { headers: { 'content-type': 'application/x-protobuf' } });
  const receiver = Bun.serve({
    port: 0,
    async fetch(req) {
      received.push({ path: new URL(req.url).pathname, type: req.headers.get('content-type'), auth: req.headers.get('authorization'), body: Buffer.from(await req.arrayBuffer()) });
      return answer();
    },
  });
  afterAll(() => receiver.stop(true));
  const settings = (over) => otlpSettings(conf({ endpoint: `http://127.0.0.1:${receiver.port}`, headers: 'authorization=Bearer%20otlp-secret', ...over }));

  test('in protobuf by default, to /v1/metrics, with the headers given; the points counted', async () => {
    expect(await pushMetrics(settings(), sample(), { startMs: Date.now() - 1000 })).toEqual({ points: 3 });
    const last = received.at(-1);
    expect([last.path, last.type, last.auth]).toEqual(['/v1/metrics', 'application/x-protobuf', 'Bearer otlp-secret']);
    const request = decodeProtobuf(last.body);
    expect(request.resourceMetrics[0].resource.attributes.find((a) => a.key === 'service.name').value.stringValue).toBe('otoroshi-api-management');
    expect(request.resourceMetrics[0].scopeMetrics[0].metrics.map((m) => m.name)).toContain('apim_http_request_duration_seconds');
  });

  test('in JSON when asked', async () => {
    await pushMetrics(settings({ protocol: 'http/json' }), sample());
    const last = received.at(-1);
    expect(last.type).toBe('application/json');
    expect(JSON.parse(last.body.toString()).resourceMetrics[0].scopeMetrics[0].metrics[0].sum.dataPoints[0].asDouble).toBe(3);
  });

  test('a refusal and a partial success are errors that say what the receiver answered', async () => {
    answer = () => new Response(encodeProtobuf({ code: '8', message: 'quota exceeded' }, 'Status'), { status: 429, headers: { 'content-type': 'application/x-protobuf' } });
    await expect(pushMetrics(settings(), sample())).rejects.toThrow('answered 429: quota exceeded');
    answer = () => new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain' } });
    await expect(pushMetrics(settings(), sample())).rejects.toThrow('answered 502: bad gateway');
    answer = () => Response.json({ partialSuccess: { rejectedDataPoints: '1', errorMessage: 'a name refused' } });
    await expect(pushMetrics(settings({ protocol: 'http/json' }), sample())).rejects.toThrow('refused 1 of 3 points: a name refused');
    answer = () => new Response(encodeProtobuf({ partialSuccess: { rejectedDataPoints: '2' } }, 'ExportMetricsServiceResponse'), { headers: { 'content-type': 'application/x-protobuf' } });
    await expect(pushMetrics(settings(), sample())).rejects.toThrow('refused 2 of 3 points');
  });
});
