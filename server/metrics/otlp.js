// The metrics pushed over OTLP/HTTP, beside GET /api/metrics: every instance sends its own to an
// endpoint of OpenTelemetry — a collector, a backend that takes OTLP — every interval. The same
// families, under the same names (the alerts and the dashboard read them as they are): a counter is
// a monotonic cumulative sum, a gauge a gauge, a histogram a histogram of explicit buckets. Cumulative:
// a push that fails is not tried again, the next one carries what it would have.
//
// Encoded as binary protobuf (http/protobuf, the default of OpenTelemetry) or JSON (http/json), by
// the few messages of opentelemetry-proto it takes — no dependency.

import { hostname } from 'node:os';
import pkg from '../../package.json';
import { config } from '../config.js';

const DEFAULT_PATH = 'v1/metrics';
const PROTOCOLS = ['http/protobuf', 'http/json'];
const CUMULATIVE = 2;

const refused = (message) => Object.assign(new Error(message), { config: true });

// `key=value,key=value`, as OpenTelemetry writes headers and resource attributes: each part decoded
function pairs(text, what, problems) {
  const out = {};
  for (const part of String(text || '').split(',')) {
    if (!part.trim()) continue;
    const at = part.indexOf('=');
    if (at <= 0) {
      problems.push(`${what}: "${part.trim()}" is not key=value`);
      continue;
    }
    try {
      out[decodeURIComponent(part.slice(0, at).trim())] = decodeURIComponent(part.slice(at + 1).trim());
    } catch {
      problems.push(`${what}: "${part.trim()}" is not percent-encoded`);
    }
  }
  return out;
}

// What the push needs, from the configuration: null when no endpoint is given. What is wrong refuses
// the start, all of it at once.
export function otlpSettings(conf = config.metrics.otlp, { port = config.port, installationName = config.installationName } = {}) {
  if (!conf?.endpoint) return null;
  const problems = [];
  let url = null;
  try {
    url = new URL(conf.endpoint);
    if (!['http:', 'https:'].includes(url.protocol)) problems.push(`APIM_METRICS_OTLP_ENDPOINT: an http or https url, not ${url.protocol}`);
    // the base of the receiver: the path of the metrics after it
    if (url.pathname === '/' || url.pathname === '') url.pathname = `/${DEFAULT_PATH}`;
  } catch {
    problems.push(`APIM_METRICS_OTLP_ENDPOINT: "${conf.endpoint}" is not a url`);
  }
  const protocol = conf.protocol || 'http/protobuf';
  if (!PROTOCOLS.includes(protocol)) problems.push(`APIM_METRICS_OTLP_PROTOCOL: ${PROTOCOLS.join(' or ')}, not "${protocol}"`);
  const intervalMs = Number(conf.intervalMs ?? 60000);
  if (!Number.isInteger(intervalMs) || intervalMs < 1000) problems.push(`APIM_METRICS_OTLP_INTERVAL_MS: at least 1000, not "${conf.intervalMs}"`);
  const headers = pairs(conf.headers, 'APIM_METRICS_OTLP_HEADERS', problems);
  const attributes = pairs(conf.resourceAttributes, 'APIM_METRICS_OTLP_RESOURCE_ATTRIBUTES', problems);
  if (problems.length) throw refused(`the push of the metrics over OTLP is not configured right:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  const resource = {
    'service.name': 'otoroshi-api-management',
    'service.version': pkg.version,
    // the pod on Kubernetes; unique on a machine with its port
    'service.instance.id': `${hostname()}:${port}`,
    ...(installationName ? { 'deployment.environment.name': installationName } : {}),
    ...attributes,
  };
  return { url: url.toString(), protocol, intervalMs, timeoutMs: Math.min(10000, intervalMs), headers, resource };
}

// ---------------------------------------------------------------- the request, in its JSON form

const nanos = (ms) => (BigInt(Math.round(ms * 1000)) * 1000n).toString();
const attributesOf = (labels) => Object.entries(labels || {}).map(([key, v]) => ({ key, value: { stringValue: String(v ?? '') } }));

// An ExportMetricsServiceRequest of the families of the registry, as OTLP/JSON writes it — field names
// in lowerCamelCase, the 64-bit integers as strings, the enums as numbers —, which encodeProtobuf takes too
export function otlpRequest(families, { resource = {}, startMs, nowMs = Date.now() }) {
  const start = nanos(startMs ?? nowMs);
  const now = nanos(nowMs);
  const metrics = [];
  for (const m of families) {
    const entries = [...m.values.values()];
    const base = { name: m.name, description: m.help };
    if (m.type === 'histogram') {
      const dataPoints = entries.map((e) => ({
        attributes: attributesOf(e.labels),
        startTimeUnixNano: start,
        timeUnixNano: now,
        count: String(e.count),
        sum: e.sum,
        // a count per bucket, not cumulated; the last one beyond the last bound
        bucketCounts: [...e.counts, e.count - e.counts.reduce((a, b) => a + b, 0)].map(String),
        explicitBounds: m.buckets,
      }));
      if (dataPoints.length) metrics.push({ ...base, histogram: { dataPoints, aggregationTemporality: CUMULATIVE } });
      continue;
    }
    const finite = entries.filter((e) => Number.isFinite(e.value));
    if (!finite.length) continue;
    if (m.type === 'counter')
      metrics.push({ ...base, sum: { dataPoints: finite.map((e) => ({ attributes: attributesOf(e.labels), startTimeUnixNano: start, timeUnixNano: now, asDouble: e.value })), aggregationTemporality: CUMULATIVE, isMonotonic: true } });
    else metrics.push({ ...base, gauge: { dataPoints: finite.map((e) => ({ attributes: attributesOf(e.labels), timeUnixNano: now, asDouble: e.value })) } });
  }
  return {
    resourceMetrics: [
      {
        resource: { attributes: attributesOf(resource) },
        scopeMetrics: [{ scope: { name: 'otoroshi-api-management', version: pkg.version }, metrics }],
      },
    ],
  };
}

// ---------------------------------------------------------------- protobuf

// The messages of opentelemetry-proto the push writes and reads: field → [number, type, repeated]
// (opentelemetry/proto/{collector/metrics,metrics,common,resource}/v1/*.proto)
export const SCHEMA = {
  ExportMetricsServiceRequest: { resourceMetrics: [1, 'ResourceMetrics', true] },
  ExportMetricsServiceResponse: { partialSuccess: [1, 'ExportMetricsPartialSuccess'] },
  ExportMetricsPartialSuccess: { rejectedDataPoints: [1, 'int64'], errorMessage: [2, 'string'] },
  // google.rpc.Status, the body of a refusal
  Status: { code: [1, 'int64'], message: [2, 'string'] },
  ResourceMetrics: { resource: [1, 'Resource'], scopeMetrics: [2, 'ScopeMetrics', true], schemaUrl: [3, 'string'] },
  Resource: { attributes: [1, 'KeyValue', true] },
  ScopeMetrics: { scope: [1, 'InstrumentationScope'], metrics: [2, 'Metric', true], schemaUrl: [3, 'string'] },
  InstrumentationScope: { name: [1, 'string'], version: [2, 'string'] },
  KeyValue: { key: [1, 'string'], value: [2, 'AnyValue'] },
  AnyValue: { stringValue: [1, 'string'], boolValue: [2, 'bool'], doubleValue: [4, 'double'] },
  Metric: { name: [1, 'string'], description: [2, 'string'], unit: [3, 'string'], gauge: [5, 'Gauge'], sum: [7, 'Sum'], histogram: [9, 'Histogram'] },
  Gauge: { dataPoints: [1, 'NumberDataPoint', true] },
  Sum: { dataPoints: [1, 'NumberDataPoint', true], aggregationTemporality: [2, 'enum'], isMonotonic: [3, 'bool'] },
  Histogram: { dataPoints: [1, 'HistogramDataPoint', true], aggregationTemporality: [2, 'enum'] },
  NumberDataPoint: { attributes: [7, 'KeyValue', true], startTimeUnixNano: [2, 'fixed64'], timeUnixNano: [3, 'fixed64'], asDouble: [4, 'double'] },
  HistogramDataPoint: {
    attributes: [9, 'KeyValue', true],
    startTimeUnixNano: [2, 'fixed64'],
    timeUnixNano: [3, 'fixed64'],
    count: [4, 'fixed64'],
    sum: [5, 'double'],
    bucketCounts: [6, 'fixed64', true],
    explicitBounds: [7, 'double', true],
  },
};

const VARINT = 0;
const I64 = 1;
const LEN = 2;

function varint(n) {
  let v = BigInt(n);
  if (v < 0n) v = BigInt.asUintN(64, v);
  const out = [];
  while (v > 127n) {
    out.push(Number(v & 127n) | 128);
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}
const tag = (field, wire) => varint((field << 3) | wire);
const fixed64 = (v) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(v));
  return b;
};
const double = (v) => {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(Number(v));
  return b;
};
const delimited = (field, bytes) => Buffer.concat([tag(field, LEN), varint(bytes.length), bytes]);

// a message of SCHEMA, from its JSON form, in binary protobuf; the repeated numbers packed
export function encodeProtobuf(value, type = 'ExportMetricsServiceRequest') {
  const parts = [];
  for (const [name, [field, kind, repeated]] of Object.entries(SCHEMA[type])) {
    const v = value?.[name];
    if (v === undefined || v === null) continue;
    if (repeated && (kind === 'fixed64' || kind === 'double')) {
      if (v.length) parts.push(delimited(field, Buffer.concat(v.map(kind === 'double' ? double : fixed64))));
      continue;
    }
    for (const item of repeated ? v : [v]) {
      if (SCHEMA[kind]) parts.push(delimited(field, encodeProtobuf(item, kind)));
      else if (kind === 'string') parts.push(delimited(field, Buffer.from(String(item), 'utf8')));
      else if (kind === 'bool') parts.push(tag(field, VARINT), varint(item ? 1 : 0));
      else if (kind === 'enum' || kind === 'int64') parts.push(tag(field, VARINT), varint(item));
      else if (kind === 'fixed64') parts.push(tag(field, I64), fixed64(item));
      else if (kind === 'double') parts.push(tag(field, I64), double(item));
    }
  }
  return Buffer.concat(parts);
}

// the other way, to the JSON form: what a receiver answers — and the tests read what is sent
export function decodeProtobuf(bytes, type = 'ExportMetricsServiceRequest') {
  const buf = Buffer.from(bytes);
  const byNumber = new Map(Object.entries(SCHEMA[type]).map(([name, [field, kind, repeated]]) => [field, { name, kind, repeated }]));
  const out = {};
  let i = 0;
  const readVarint = () => {
    let result = 0n;
    let shift = 0n;
    let b;
    do {
      if (i >= buf.length) throw new Error('a truncated varint');
      b = buf[i++];
      result |= BigInt(b & 127) << shift;
      shift += 7n;
    } while (b & 128);
    return result;
  };
  while (i < buf.length) {
    const key = Number(readVarint());
    const [field, wire] = [key >> 3, key & 7];
    let raw;
    if (wire === VARINT) raw = readVarint();
    else if (wire === I64) raw = buf.subarray(i, (i += 8));
    else if (wire === LEN) {
      const n = Number(readVarint());
      raw = buf.subarray(i, (i += n));
    } else if (wire === 5) {
      i += 4;
      continue;
    } else throw new Error(`wire type ${wire} at ${i}`);
    if (i > buf.length) throw new Error('a truncated field');
    const def = byNumber.get(field);
    if (!def) continue;
    const { name, kind, repeated } = def;
    let values;
    if (wire === LEN && (kind === 'fixed64' || kind === 'double')) {
      values = [];
      for (let at = 0; at + 8 <= raw.length; at += 8) values.push(kind === 'double' ? raw.readDoubleLE(at) : raw.readBigUInt64LE(at).toString());
    } else if (SCHEMA[kind]) values = [decodeProtobuf(raw, kind)];
    else if (kind === 'string') values = [raw.toString('utf8')];
    else if (kind === 'bool') values = [raw !== 0n];
    else if (kind === 'enum') values = [Number(raw)];
    else if (kind === 'int64') values = [BigInt.asIntN(64, raw).toString()];
    else if (kind === 'fixed64') values = [raw.readBigUInt64LE(0).toString()];
    else if (kind === 'double') values = [raw.readDoubleLE(0)];
    if (repeated) out[name] = [...(out[name] || []), ...values];
    else out[name] = values.at(-1);
  }
  return out;
}

// ---------------------------------------------------------------- the push

const pointsOf = (request) =>
  request.resourceMetrics.flatMap((r) => r.scopeMetrics.flatMap((s) => s.metrics)).reduce((n, m) => n + (m.sum || m.gauge || m.histogram).dataPoints.length, 0);

// One push of the families: the number of points sent, or an error that says what the receiver answered
export async function pushMetrics(settings, families, { startMs, nowMs = Date.now() } = {}) {
  const request = otlpRequest(families, { resource: settings.resource, startMs, nowMs });
  const json = settings.protocol === 'http/json';
  const res = await fetch(settings.url, {
    method: 'POST',
    headers: { ...settings.headers, 'content-type': json ? 'application/json' : 'application/x-protobuf' },
    body: json ? JSON.stringify(request) : encodeProtobuf(request),
    signal: AbortSignal.timeout(settings.timeoutMs),
  });
  const body = Buffer.from(await res.arrayBuffer());
  const type = res.headers.get('content-type') || '';
  // what it answered, in the encoding it says: protobuf, JSON — anything else is not read
  const read = (message) => {
    try {
      if (type.includes('json')) return JSON.parse(body.toString('utf8') || '{}');
      if (type.includes('protobuf')) return decodeProtobuf(body, message);
    } catch {}
    return {};
  };
  if (!res.ok) {
    const said = read('Status').message || (/json|protobuf/.test(type) ? '' : body.toString('utf8').replace(/\s+/g, ' ').trim());
    throw new Error(`the OTLP endpoint answered ${res.status}${said ? `: ${said.slice(0, 200)}` : ''}`);
  }
  // a partial success: some points refused, which sending them again would not change
  const partial = read('ExportMetricsServiceResponse').partialSuccess;
  if (partial && (Number(partial.rejectedDataPoints || 0) > 0 || partial.errorMessage))
    throw new Error(`the OTLP endpoint refused ${partial.rejectedDataPoints || 0} of ${pointsOf(request)} points${partial.errorMessage ? `: ${partial.errorMessage}` : ''}`);
  return { points: pointsOf(request) };
}
