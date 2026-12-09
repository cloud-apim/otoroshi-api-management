// The OpenAPI document of the portal, as the consumers reach the API: the schemes of the gateway
// added and offered wherever the document requires something, the document unchanged otherwise.
import { describe, expect, test } from 'bun:test';
import { gatewayRequirements, withGatewaySecurity } from '../server/domain/gateway-security.js';

const doc = () => ({
  openapi: '3.0.3',
  info: { title: 'Books', version: '1.0.0' },
  paths: {
    '/books': { get: { summary: 'list' }, post: { summary: 'add', security: [{ backend_key: [] }] } },
    '/health': { get: { summary: 'health', security: [] } },
  },
  components: { schemes: {}, securitySchemes: { backend_key: { type: 'apiKey', in: 'header', name: 'x-key' } } },
});

describe('the security of the gateway in the document of the portal', () => {
  test('one requirement per way of calling of the plans, the two token kinds as one', () => {
    expect(gatewayRequirements(['apikey', 'apikey', 'oauth2-local'])).toEqual([{ 'gateway-api-key': [] }, { 'gateway-client-credentials': [] }]);
    expect(gatewayRequirements(['jwt', 'oauth2-remote'])).toEqual([{ 'gateway-token': [] }]);
    // a certificate or nothing: nothing a browser sends
    expect(gatewayRequirements(['mtls', 'keyless'])).toEqual([]);
  });

  test('the schemes added beside those of the document, which the backend may still need', () => {
    const out = withGatewaySecurity(doc(), ['apikey']);
    expect(Object.keys(out.components.securitySchemes)).toEqual(['backend_key', 'gateway-api-key']);
    expect(out.components.securitySchemes['gateway-api-key']).toMatchObject({ type: 'http', scheme: 'bearer' });
    expect(out.info).toEqual(doc().info);
  });

  test('the gateway offered wherever the document requires something: the document’s, an operation’s own, one that required nothing', () => {
    const out = withGatewaySecurity(doc(), ['apikey', 'oauth2-local']);
    expect(out.security).toEqual([{ 'gateway-api-key': [] }, { 'gateway-client-credentials': [] }]);
    // an operation without requirements of its own takes the document's
    expect(out.paths['/books'].get.security).toBeUndefined();
    // its own, and the gateway's beside them
    expect(out.paths['/books'].post.security).toEqual([{ backend_key: [] }, { 'gateway-api-key': [] }, { 'gateway-client-credentials': [] }]);
    // nothing required: the gateway still is
    expect(out.paths['/health'].get.security).toEqual([{ 'gateway-api-key': [] }, { 'gateway-client-credentials': [] }]);
  });

  test('the access the document described by hand kept beside the gateway’s; requiring nothing, never', () => {
    const d = { ...doc(), security: [{}, { backend_key: [] }] };
    expect(withGatewaySecurity(d, ['jwt']).security).toEqual([{ backend_key: [] }, { 'gateway-token': [] }]);
    // a document served again keeps one requirement per scheme of the gateway
    const twice = withGatewaySecurity(withGatewaySecurity(doc(), ['apikey']), ['apikey']);
    expect(twice.security).toEqual([{ 'gateway-api-key': [] }]);
  });

  test('plans that call with no credential of a browser: the document as it is', () => {
    const d = doc();
    expect(withGatewaySecurity(d, ['keyless', 'mtls'])).toBe(d);
    expect(withGatewaySecurity(d, [])).toBe(d);
  });

  test('the document given is never changed', () => {
    const d = doc();
    withGatewaySecurity(d, ['apikey']);
    expect(d).toEqual(doc());
  });
});
