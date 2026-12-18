// The metrics of the product, for those who operate it: GET /api/metrics, in the text format of
// Prometheus — which the OpenTelemetry collector scrapes too.
//
// A route of the admin api, for the installation administrators. Two static tokens open it without
// reading the database — the metrics are read when it is down too — and on every instance, whatever
// its roles, since each counts what it does: APIM_METRICS_TOKEN, which opens nothing else and is the
// one to give a scraper, and the admin token.

import { createHash, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { STARTED, instanceMetrics, refreshInstance, worker } from './instance.js';
import { otlpSettings, pushMetrics } from './otlp.js';
import { render } from './registry.js';
import { stateMetrics } from './state.js';

const digest = (s) => createHash('sha256').update(String(s)).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

// the families of this instance and of the installation, read now
export async function families(opts) {
  const state = await stateMetrics(opts);
  refreshInstance();
  return [...instanceMetrics, ...state];
}

export async function exposition(opts) {
  return render(await families(opts));
}

// The push over OTLP, when the installation gives an endpoint (APIM_METRICS_OTLP_ENDPOINT): on every
// instance, whatever its roles, as a scraper reads them all — a worker of its own, metrics_export. A
// configuration that is not right refuses the start.
export function startMetricsExport(settings = otlpSettings()) {
  if (!settings) return null;
  console.log(`[apim] the metrics pushed to ${new URL(settings.url).origin} over OTLP (${settings.protocol}) every ${settings.intervalMs / 1000} s`);
  return worker('metrics_export', settings.intervalMs, async () => pushMetrics(settings, await families(), { startMs: STARTED }), { firstMs: settings.intervalMs > 10000 ? 10000 : null });
}

export async function metricsResponse() {
  return new Response(await exposition(), { headers: { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' } });
}

// the metrics when the request carries a static token that opens them, null otherwise
export async function metricsByToken(req) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const opens = [config.metrics.token, config.adminToken].filter(Boolean).some((t) => same(token, t));
  if (!token || !opens || !['GET', 'HEAD'].includes(req.method)) return null;
  return metricsResponse();
}
