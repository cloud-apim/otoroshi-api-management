// The MCP server of an api: where it answers, how a client connects to it, and its tools tried with one
// of the consumer's subscriptions — listed, then one called with its arguments — over the streamable
// HTTP transport, through the gateway.
import React, { useState } from 'react';
import { Badge, Callout, Code, CopyButton, Empty, Icon } from '../../shared/ui.jsx';
import { useI18n } from '../i18n.jsx';
import { TryWith, gatewayCall, relativeTo, useTryWith } from './TryWith.jsx';
import { MCP_APPS_EXTENSION, MCP_APP_MIME, ToolApp, appOf } from './McpApp.jsx';

const PROTOCOL = '2025-11-25';

// the JSON-RPC answer of a response: a JSON body, or the last event of a stream
function answerOf(res) {
  const text = String(res.body || '').trim();
  if (!text) return null;
  try {
    if (text.startsWith('{')) return JSON.parse(text);
    const data = text
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .filter(Boolean)
      .pop();
    return data ? JSON.parse(data) : null;
  } catch {
    return null;
  }
}

// arguments to start from, as the input schema of a tool says them
function exampleOf(schema) {
  const props = schema?.properties || {};
  return Object.fromEntries(Object.entries(props).map(([k, p]) => [k, p.default ?? (p.type === 'number' || p.type === 'integer' ? 0 : p.type === 'boolean' ? false : p.type === 'array' ? [] : p.type === 'object' ? {} : '')]));
}

function Endpoint({ e }) {
  const { t } = useI18n();
  return (
    <div className="row gap-6">
      <code className="pt-url grow">{e.url}</code>
      <CopyButton text={e.url} />
      <span className="muted small">{t('mcp.transport')}</span>
    </div>
  );
}

export function Mcp({ a }) {
  const { t } = useI18n();
  const endpoints = (a.endpoints || []).filter((e) => e.kind === 'mcp');
  const [endpoint, setEndpoint] = useState(endpoints[0]?.url || '');
  const tryWith = useTryWith(a);
  const [session, setSession] = useState(null);
  const [tools, setTools] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [tool, setTool] = useState(null);
  const [args, setArgs] = useState('{}');
  const [result, setResult] = useState(null);
  const path = relativeTo(a, endpoint);

  const rpc = async (method, params, { id = Date.now(), sid = session } = {}) =>
    gatewayCall(a, tryWith.chosen, {
      method: 'POST',
      path,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': PROTOCOL, ...(sid ? { 'mcp-session-id': sid } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', ...(id ? { id } : {}), method, ...(params ? { params } : {}) }),
    });

  // what an app does here: the tools of the server and its resources, with the subscription
  const rpcResult = async (method, params) => {
    const answer = answerOf(await rpc(method, params));
    if (!answer) throw new Error(t('app.noAnswer'));
    if (answer.error) throw new Error(answer.error.message || JSON.stringify(answer.error));
    return answer.result;
  };

  // a session, then its tools
  const connect = async () => {
    setBusy(true);
    setError(null);
    setTools(null);
    setTool(null);
    setResult(null);
    try {
      // the portal hosts MCP Apps: it says so
      const init = await rpc('initialize', { protocolVersion: PROTOCOL, capabilities: { extensions: { [MCP_APPS_EXTENSION]: { mimeTypes: [MCP_APP_MIME] } } }, clientInfo: { name: 'developer portal', version: '1.0.0' } }, { sid: null });
      if (init.status !== 200) throw new Error(`${init.status} ${String(init.body || '').slice(0, 300)}`);
      const sid = init.headers?.['mcp-session-id'] || null;
      setSession(sid);
      await rpc('notifications/initialized', undefined, { id: null, sid });
      const listed = await rpc('tools/list', {}, { sid });
      const answer = answerOf(listed);
      if (listed.status !== 200 || !answer?.result) throw new Error(answer?.error?.message || `${listed.status} ${String(listed.body || '').slice(0, 300)}`);
      setTools({ server: answerOf(init)?.result?.serverInfo || null, list: answer.result.tools || [] });
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };

  const call = async () => {
    setBusy(true);
    setResult(null);
    try {
      let parsed;
      try {
        parsed = JSON.parse(args || '{}');
      } catch {
        throw new Error(t('mcp.badArgs'));
      }
      const res = await rpc('tools/call', { name: tool.name, arguments: parsed });
      const answer = answerOf(res);
      setResult({ status: res.status, durationMs: res.durationMs, answer, args: parsed, raw: answer ? null : res.body });
    } catch (e) {
      setResult({ error: e.message });
    }
    setBusy(false);
  };

  if (!endpoints.length)
    return (
      <div className="card">
        <Empty title={t('mcp.none')} icon="doc" />
      </div>
    );
  return (
    <div className="col gap-16" style={{ maxWidth: 960 }}>
      <div className="card">
        <div className="card-head">
          <h3 className="grow">{t('mcp.server')}</h3>
        </div>
        <div className="card-body col gap-8">
          {endpoints.map((e) => (
            <Endpoint key={e.url} e={e} />
          ))}
          <p className="muted small">{t('mcp.help')}</p>
        </div>
      </div>
      <TryWith a={a} tab="mcp" state={tryWith} help={t('mcp.with.help')} />
      <div className="card">
        <div className="card-head">
          <h3 className="grow">{t('mcp.tools')}</h3>
          {endpoints.length > 1 && (
            <select className="select" style={{ width: 'auto' }} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} aria-label={t('mcp.endpoint')}>
              {endpoints.map((e) => (
                <option key={e.url} value={e.url}>
                  {e.url}
                </option>
              ))}
            </select>
          )}
          <button className="btn primary sm" onClick={connect} disabled={busy}>
            <Icon name="play" /> {tools ? t('mcp.reconnect') : t('mcp.connect')}
          </button>
        </div>
        <div className="card-body col gap-12">
          {error && <Callout kind="negative">{error}</Callout>}
          {!tools && !error && <p className="muted small">{t('mcp.connect.help')}</p>}
          {tools && (
            <>
              {tools.server && (
                <div className="small muted">
                  {t('mcp.connected', { name: tools.server.name || '—', version: tools.server.version || '—' })}
                </div>
              )}
              {!tools.list.length && <Empty title={t('mcp.noTools')} />}
              <div className="col gap-6">
                {tools.list.map((x) => (
                  <button
                    key={x.name}
                    className={`pt-tool ${tool?.name === x.name ? 'on' : ''}`}
                    onClick={() => {
                      setTool(x);
                      setArgs(JSON.stringify(exampleOf(x.inputSchema), null, 2));
                      setResult(null);
                    }}
                  >
                    <span className="mono bold">
                      {x.name} {appOf(x) && <Badge kind="info">{t('mcp.app')}</Badge>}
                    </span>
                    {x.description && <span className="muted small">{x.description}</span>}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      {tool && (
        <div className="card">
          <div className="card-head">
            <h3 className="grow mono">{tool.name}</h3>
            <button className="btn primary sm" onClick={call} disabled={busy}>
              <Icon name="play" /> {t('mcp.call')}
            </button>
          </div>
          <div className="card-body col gap-12">
            {tool.description && <p className="small">{tool.description}</p>}
            <details>
              <summary className="small">{t('mcp.schema')}</summary>
              <Code lang="json">{JSON.stringify(tool.inputSchema || {}, null, 2)}</Code>
            </details>
            <label className="label" htmlFor="mcp-args">
              {t('mcp.arguments')}
            </label>
            <textarea id="mcp-args" className="textarea mono" rows={6} value={args} onChange={(e) => setArgs(e.target.value)} />
            {result?.error && <Callout kind="negative">{result.error}</Callout>}
            {result && !result.error && (
              <div className="col gap-8">
                <div className="row gap-6 small">
                  <Badge kind={result.status === 200 && !result.answer?.error && !result.answer?.result?.isError ? 'positive' : 'negative'}>{result.status}</Badge>
                  <span className="muted">{result.durationMs} ms</span>
                </div>
                {result.answer?.error && <Callout kind="negative">{result.answer.error.message}</Callout>}
                {/* the app of the tool shows its result: it calls the tools of the server and reads its resources here too */}
                {appOf(tool) && result.answer?.result && (
                  <ToolApp
                    key={`${tool.name}-${result.durationMs}-${result.status}`}
                    uri={appOf(tool)}
                    tool={tool}
                    args={result.args}
                    result={result.answer.result}
                    callTool={(name, params) => rpcResult('tools/call', { name, arguments: params || {} })}
                    readResource={(uri) => rpcResult('resources/read', { uri })}
                  />
                )}
                {(result.answer?.result?.content || []).map((c, i) => (
                  <Code key={i} lang={c.type === 'text' && String(c.text).trim().startsWith('{') ? 'json' : undefined}>
                    {c.type === 'text' ? c.text : JSON.stringify(c, null, 2)}
                  </Code>
                ))}
                {result.raw && <Code>{String(result.raw)}</Code>}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
