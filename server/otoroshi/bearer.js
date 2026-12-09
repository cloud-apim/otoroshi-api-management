// The bearer of an api key, as Otoroshi makes it (ApiKey.toBearer): `otoapk_<client id>_<signature>`,
// the signature an HMAC-SHA256 of `otoapk_<client id>` keyed by the secret, in hex. A consumer calls
// with it alone — `Authorization: Bearer otoapk_…` —, one value instead of a client id and a secret;
// a new secret makes a new bearer. The gateway accepts it on the plans whose consumers call with an
// api key: the product offers it on the apikey plans, the client id and secret staying the way of the
// oauth2-local ones (their token endpoint).
import { createHmac } from 'node:crypto';

export const BEARER_PREFIX = 'otoapk_';

export function apikeyBearer(clientId, clientSecret) {
  if (!clientId || !clientSecret) return null;
  const prefix = `${BEARER_PREFIX}${clientId}`;
  return `${prefix}_${createHmac('sha256', clientSecret).update(prefix).digest('hex')}`;
}
