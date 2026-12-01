// What the gateway still lacks for the product to work, without a gateway: what blocks — and shows the
// banner of the installation administrators —, and what is only advised.

import { describe, expect, test } from 'bun:test';
import { KEY_ID, missingFrom, runsOnStart, setupConfigProblems } from '../server/domain/setup.js';

const codes = (facts) => missingFrom(facts).map((m) => `${m.level}:${m.code}`);
const exporter = { id: 'apim_ingester_exporter', enabled: true };

describe('what the gateway still lacks', () => {
  test('nothing: the gateway answers, the product calls it with its own key, its events are stored', () => {
    expect(codes({ reachable: true, clientId: KEY_ID, exporter, pushes: { stored: { at: '2026-12-01T10:00:00Z' } } })).toEqual([]);
  });

  test('the gateway does not answer: said alone, nothing else can be known', () => {
    expect(missingFrom({ reachable: false, error: 'connection refused', clientId: 'other' })).toEqual([
      expect.objectContaining({ code: 'gateway_unreachable', level: 'blocking', where: 'connection', error: 'connection refused' }),
    ]);
  });

  test('no exporter, or a disabled one, blocks; a key the product did not make is only advised', () => {
    expect(codes({ reachable: true, clientId: 'apim-admin-client', exporter: null })).toEqual(['blocking:exporter', 'advised:product_key']);
    expect(codes({ reachable: true, clientId: KEY_ID, exporter: { ...exporter, enabled: false } })).toEqual(['blocking:exporter_disabled']);
    expect(codes({ reachable: true, clientId: 'apim-admin-client', exporter })).toEqual(['advised:product_key']);
  });

  test('a push refused after the last one stored blocks: the events are lost; an older refusal does not', () => {
    const refusedAfter = { stored: { at: '2026-12-01T10:00:00Z' }, rejected: { at: '2026-12-01T10:05:00Z' } };
    const refusedBefore = { stored: { at: '2026-12-01T10:05:00Z' }, rejected: { at: '2026-12-01T10:00:00Z' } };
    expect(codes({ reachable: true, clientId: KEY_ID, exporter, pushes: refusedAfter })).toEqual(['blocking:events_refused']);
    expect(codes({ reachable: true, clientId: KEY_ID, exporter, pushes: refusedBefore })).toEqual([]);
    expect(codes({ reachable: true, clientId: KEY_ID, exporter, pushes: { rejected: { at: '2026-12-01T10:00:00Z' } } })).toEqual(['blocking:events_refused']);
  });
});

describe('the setup at start', () => {
  const ok = { parts: [{ part: 'key', status: 'ok' }, { part: 'exporter', status: 'changed' }] };
  const failed = { parts: [{ part: 'key', status: 'ok' }, { part: 'exporter', status: 'error' }] };

  test('off never; once until a run leaves no part in error; always at every start', () => {
    expect([null, ok, failed].map((r) => runsOnStart('off', r))).toEqual([false, false, false]);
    expect([null, ok, failed].map((r) => runsOnStart('once', r))).toEqual([true, false, true]);
    expect([null, ok, failed].map((r) => runsOnStart('always', r))).toEqual([true, true, true]);
  });

  test('what the installation cannot ask: a mode, a part, half an admin key', () => {
    expect(setupConfigProblems({ onStart: 'once', parts: ['key', 'exporter'] })).toEqual([]);
    expect(setupConfigProblems({ onStart: 'sometimes', parts: ['key'] })[0]).toContain('APIM_SETUP_ON_START is off, once, always, not sometimes');
    expect(setupConfigProblems({ onStart: 'once', parts: ['key', 'routes'] })[0]).toContain('not a part of the setup: routes');
    expect(setupConfigProblems({ onStart: 'once', parts: [] })).toEqual(['APIM_SETUP_PARTS names no part']);
    expect(setupConfigProblems({ onStart: 'once', parts: ['key'], adminClientId: 'admin' })).toEqual(['APIM_SETUP_ADMIN_CLIENT_ID and APIM_SETUP_ADMIN_CLIENT_SECRET go together']);
  });
});

