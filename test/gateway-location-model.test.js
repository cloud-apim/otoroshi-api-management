// Where the entities of a workspace land on the gateway, without it: a location normalized and checked,
// and given to everything the projection writes for the workspace — the Api, the objects derived from
// its plans, its subscriptions, the certificates of its applications.

import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { locationProblems, normalizeLocation, sameLocation } from '../server/domain/gateway-location.js';
import { normalizeDraft } from '../server/domain/model.js';
import { applicationCertificates, buildOtoroshiApi, buildOtoroshiSubscription, derivedEntities } from '../server/otoroshi/projection.js';

const LOC = { tenant: 'acme', teams: ['payments'] };
const CA = readFileSync(new URL('./fixtures/atlas-partner-ca.pem', import.meta.url), 'utf8');
const snapshot = {
  api: { id: 'api_x', name: 'X', version: '1.0.0' },
  draft: normalizeDraft({
    type: 'ai',
    entrypoint: { domain: 'x.oto.tools', contextPath: '/v1' },
    backends: [{ id: 'b', kind: 'ai', ai: { providers: ['p'] } }],
    resources: [{ id: 'r', path: '/', backendId: 'b' }],
    plans: [
      { id: 'jwt', name: 'Tokens', status: 'published', auth: { kind: 'jwt', config: { derive: { enabled: true, kind: 'jwks', jwksUrl: 'https://idp/jwks' } } }, aiBudget: { mode: 'described', tokens: 1000, period: 'day' } },
    ],
  }),
};

describe('the location of a workspace', () => {
  test('normalized: the default one when it says nothing, its teams deduplicated', () => {
    expect(normalizeLocation(null)).toEqual({ tenant: 'default', teams: ['default'] });
    expect(normalizeLocation({ tenant: ' acme ', teams: ['a', 'a', ' ', 'b'] })).toEqual({ tenant: 'acme', teams: ['a', 'b'] });
    expect(normalizeLocation({ tenant: 'acme' })).toEqual({ tenant: 'acme', teams: ['default'] });
    expect(sameLocation(null, { tenant: 'default', teams: ['default'] })).toBe(true);
    expect(sameLocation(LOC, { tenant: 'acme', teams: ['other'] })).toBe(false);
  });

  test('checked: ids of Otoroshi', () => {
    expect(locationProblems(LOC)).toEqual([]);
    expect(locationProblems({ tenant: 'not a tenant!', teams: ['ok', 'not ok'] })).toEqual([
      'the tenant "not a tenant!" is not an id of Otoroshi: letters, digits, and _ . : -',
      'the team "not ok" is not an id of Otoroshi: letters, digits, and _ . : -',
    ]);
  });

  test('everything the projection writes for the workspace lands there', () => {
    expect(buildOtoroshiApi(snapshot, { location: LOC })._loc).toEqual(LOC);
    expect(buildOtoroshiApi(snapshot)._loc).toEqual({ tenant: 'default', teams: ['default'] });
    const derived = derivedEntities(snapshot, { location: LOC });
    expect(derived.map((d) => [d.kind, d.entity._loc])).toEqual([
      ['AiBudget', LOC],
      ['JwtVerifier', LOC],
    ]);
    const sub = { id: 'sub_1', status: 'active', plan_id: 'jwt', api_id: 'api_x', application_id: 'app_1', auth_kind: 'apikey', metadata: {} };
    expect(buildOtoroshiSubscription(sub, { application: { id: 'app_1', name: 'App' }, location: LOC })._loc).toEqual(LOC);
    const certs = applicationCertificates({ id: 'app_1', name: 'App', certificates: [CA] }, { location: LOC });
    expect(certs.map((c) => c.entity._loc)).toEqual([LOC]);
  });
});
