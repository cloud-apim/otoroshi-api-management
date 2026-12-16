// The MCP client of the portal (web/shared/mcp-client.js) for the MCP server of an api, through the gateway with one
// of the consumer's subscriptions; its texts in the language of the portal.
import { useEffect, useMemo, useRef } from 'react';
import { mcpClient } from '../../shared/mcp-client.js';
import { useI18n } from '../i18n.jsx';
import { gatewayCall } from './TryWith.jsx';

export { MCP_HANDSHAKE, MCP_STATELESS, answerOf } from '../../shared/mcp-client.js';

// the client of the MCP server of an api for a subscription (`path`: where the server answers, relative to the api):
// a new one when the subscription or the endpoint changes
export function useMcpClient(a, subscription, path) {
  const { t } = useI18n();
  const tr = useRef(t);
  useEffect(() => {
    tr.current = t;
  }, [t]);
  const id = a.id;
  return useMemo(
    () =>
      mcpClient({
        transport: (request) => gatewayCall({ id }, subscription, { ...request, path }),
        client: { name: 'developer portal', version: '1.0.0' },
        t: (...x) => tr.current(...x),
      }),
    [id, subscription, path]
  );
}
