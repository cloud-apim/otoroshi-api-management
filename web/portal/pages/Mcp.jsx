// The MCP server of an api: where it answers, how a client connects to it, and its tools tried with one
// of the consumer's subscriptions — listed, then one called with its arguments — over the streamable
// HTTP transport, through the gateway — in the revision of the protocol the server speaks (McpClient.jsx).
import React, { useState } from 'react';
import { Badge, Callout, Code, CopyButton, Empty, Icon } from '../../shared/ui.jsx';
import { useI18n } from '../i18n.jsx';
import { TryWith, relativeTo, useTryWith } from './TryWith.jsx';
import { ToolApp, appOf } from './McpApp.jsx';
import { useMcpClient } from './McpClient.jsx';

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
  const [tools, setTools] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [tool, setTool] = useState(null);
  const [args, setArgs] = useState('{}');
  const [result, setResult] = useState(null);
  const path = relativeTo(a, endpoint);
  const client = useMcpClient(a, tryWith.chosen, path);
  // what an app does here: the tools of the server and its resources, with the subscription
  const rpcResult = (method, params) => client.result(method, params);

  // what the server is, then its tools
  const connect = async () => {
    setBusy(true);
    setError(null);
    setTools(null);
    setTool(null);
    setResult(null);
    try {
      const server = await client.connect();
      const list = await client.listTools();
      setTools({ server, list });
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
      const res = await client.call('tools/call', { name: tool.name, arguments: parsed });
      setResult({ status: res.status, durationMs: res.durationMs, answer: res.answer, args: parsed, raw: res.raw });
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
                <div className="row gap-6 small muted">
                  <span>{t('mcp.connected', { name: tools.server.info?.name || '—', version: tools.server.info?.version || '—' })}</span>
                  {/* the revision of the protocol it speaks: stateless, or with the initialize handshake */}
                  <Badge kind={tools.server.era === 'stateless' ? 'info' : ''}>{t('mcp.protocol', { version: tools.server.version })}</Badge>
                  <span>{t(tools.server.era === 'stateless' ? 'mcp.stateless' : 'mcp.handshake')}</span>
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
