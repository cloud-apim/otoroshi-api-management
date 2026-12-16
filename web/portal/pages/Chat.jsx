// A small chat to try an AI inference API or an MCP server, entirely in the browser: the conversation
// lives in this tab, nothing of it is kept by the portal. Every call goes through the gateway with one of
// the consumer's subscriptions:
//  - an AI inference API answers itself: its chat completions;
//  - an MCP server lends its tools to the LLM of the portal (its settings): the LLM asks for a tool, the
//    browser calls it on the server, gives the result back, until the LLM answers. A tool that shows its result
//    in an app (MCP Apps) shows it in the conversation (McpApp.jsx): what the app does goes through the chat.
import React, { useEffect, useRef, useState } from 'react';
import { Badge, Callout, Code, Icon } from '../../shared/ui.jsx';
import { api, usePortal } from '../context.jsx';
import { useI18n } from '../i18n.jsx';
import { TryWith, gatewayCall, relativeTo, useTryWith } from './TryWith.jsx';
import { MCP_APPS_EXTENSION, MCP_APP_MIME, ToolApp, appOf, forModel } from './McpApp.jsx';

const MCP_PROTOCOL = '2025-11-25';
const MAX_STEPS = 8;

const parse = (text) => {
  try {
    return typeof text === 'string' ? JSON.parse(text) : text;
  } catch {
    return null;
  }
};

// the JSON-RPC answer of an MCP response: a JSON body, or the last event of a stream
function rpcAnswer(res) {
  const text = String(res.body || '').trim();
  if (text.startsWith('{')) return parse(text);
  const data = text
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trim())
    .filter(Boolean)
    .pop();
  return data ? parse(data) : null;
}

const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => c.text || '').join('') : '');

// the messages, as the consumer reads them: what was said, the tools called and what they answered — the app of a
// tool showing its result
function Messages({ items, busy, renderApp }) {
  const { t } = useI18n();
  const end = useRef(null);
  // in a block: a browser may answer the scroll with a promise, which is not an effect's cleanup
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [items.length, busy]);
  return (
    <div className="pt-chat-messages">
      {!items.length && <p className="muted small">{t('chat.empty')}</p>}
      {items.map((m, i) =>
        m.role === 'tool-call' && m.app && renderApp ? (
          <div key={i} className="pt-chat-app col gap-6">
            {renderApp(m, i)}
            <details className="pt-chat-tool">
              <summary className="small">
                <Icon name="plug" size={12} /> <span className="mono">{m.name}</span> {m.error ? <Badge kind="negative">{t('chat.toolFailed')}</Badge> : null}
              </summary>
              <div className="small muted mt-8">{t('chat.arguments')}</div>
              <Code lang="json">{JSON.stringify(m.arguments, null, 2)}</Code>
              <div className="small muted mt-8">{t('chat.result')}</div>
              <Code>{m.result}</Code>
            </details>
          </div>
        ) : m.role === 'tool-call' ? (
          <details key={i} className="pt-chat-tool">
            <summary className="small">
              <Icon name="plug" size={12} /> <span className="mono">{m.name}</span> {m.error ? <Badge kind="negative">{t('chat.toolFailed')}</Badge> : null}
            </summary>
            <div className="small muted mt-8">{t('chat.arguments')}</div>
            <Code lang="json">{JSON.stringify(m.arguments, null, 2)}</Code>
            <div className="small muted mt-8">{t('chat.result')}</div>
            <Code>{m.result}</Code>
          </details>
        ) : (
          <div key={i} className={`pt-chat-msg ${m.role}`}>
            <div className="pt-chat-who tiny muted">{m.role === 'user' ? t('chat.you') : m.role === 'error' ? t('chat.error') : t('chat.assistant')}</div>
            <div className="pt-chat-text">{m.content}</div>
            {m.meta && <div className="tiny faint" style={{ marginTop: 4 }}>{m.meta}</div>}
          </div>
        )
      )}
      {busy && (
        <div className="row gap-6 small muted">
          <span className="spinner" /> {busy}
        </div>
      )}
      <div ref={end} />
    </div>
  );
}

function Composer({ onSend, disabled, onClear, extra }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const send = () => {
    if (!text.trim() || disabled) return;
    onSend(text.trim());
    setText('');
  };
  return (
    <div className="col gap-8">
      <textarea
        className="textarea"
        rows={3}
        value={text}
        placeholder={t('chat.placeholder')}
        aria-label={t('chat.placeholder')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
      <div className="row gap-8">
        <button className="btn primary sm" onClick={send} disabled={disabled || !text.trim()}>
          <Icon name="play" /> {t('chat.send')}
        </button>
        <button className="btn sm" onClick={onClear}>
          {t('chat.clear')}
        </button>
        {extra}
        <span className="spacer" />
        <span className="tiny faint">{t('chat.private')}</span>
      </div>
    </div>
  );
}

// the chat completions of an AI inference API, with the consumer's subscription
function AiChat({ a, tryWith }) {
  const { t } = useI18n();
  const endpoint = (a.endpoints || []).find((e) => e.kind === 'ai');
  const base = relativeTo(a, endpoint.url).replace(/\/$/, '');
  const [model, setModel] = useState('');
  const [models, setModels] = useState([]);
  const [system, setSystem] = useState('');
  const [history, setHistory] = useState([]); // what the API is sent
  const [shown, setShown] = useState([]); // what the consumer reads
  const [busy, setBusy] = useState(null);

  // the models of the API, to pick one: a free text when it does not list them
  useEffect(() => {
    if (!tryWith.chosen) return;
    gatewayCall(a, tryWith.chosen, { method: 'GET', path: `${base}/models` })
      .then((res) => setModels(res.status === 200 ? (parse(res.body)?.data || []).map((m) => m.id).filter(Boolean) : []))
      .catch(() => setModels([]));
  }, [a.id, tryWith.chosen]);

  const send = async (text) => {
    const next = [...history, { role: 'user', content: text }];
    setHistory(next);
    setShown((s) => [...s, { role: 'user', content: text }]);
    setBusy(t('chat.thinking'));
    try {
      const res = await gatewayCall(a, tryWith.chosen, {
        method: 'POST',
        path: `${base}/chat/completions`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...(model.trim() ? { model: model.trim() } : {}), messages: [...(system.trim() ? [{ role: 'system', content: system.trim() }] : []), ...next] }),
      });
      const body = parse(res.body);
      const message = body?.choices?.[0]?.message;
      if (res.status !== 200 || !message) throw new Error(body?.error?.message || body?.error || `${res.status} ${String(res.body || '').slice(0, 300)}`);
      setHistory((h) => [...h, { role: 'assistant', content: textOf(message.content) }]);
      const usage = body.usage ? t('chat.usage', { tokens: body.usage.total_tokens ?? '—', ms: res.durationMs }) : t('chat.duration', { ms: res.durationMs });
      setShown((s) => [...s, { role: 'assistant', content: textOf(message.content), meta: `${body.model ? `${body.model} · ` : ''}${usage}` }]);
    } catch (e) {
      setShown((s) => [...s, { role: 'error', content: e.message }]);
    }
    setBusy(null);
  };

  return (
    <div className="card">
      <div className="card-head">
        <h3 className="grow">{t('chat.title.ai')}</h3>
        <input className="input mono" style={{ width: 260 }} list="chat-models" value={model} onChange={(e) => setModel(e.target.value)} placeholder={t('chat.model')} aria-label={t('chat.model')} />
        <datalist id="chat-models">
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
      <div className="card-body col gap-12">
        <details>
          <summary className="small">{t('chat.system')}</summary>
          <textarea className="textarea mt-8" rows={2} value={system} onChange={(e) => setSystem(e.target.value)} aria-label={t('chat.system')} />
        </details>
        <Messages items={shown} busy={busy} />
        <Composer
          onSend={send}
          disabled={!!busy || !tryWith.chosen}
          onClear={() => {
            setHistory([]);
            setShown([]);
          }}
        />
      </div>
    </div>
  );
}

// the tools of an MCP server lent to the LLM of the portal
function McpChat({ a, tryWith }) {
  const { t } = useI18n();
  const { portal } = usePortal();
  const endpoint = (a.endpoints || []).find((e) => e.kind === 'mcp');
  const path = endpoint ? relativeTo(a, endpoint.url) : '/';
  const [tools, setTools] = useState(null);
  const [session, setSession] = useState(null);
  const [history, setHistory] = useState([]);
  const [shown, setShown] = useState([]);
  const [busy, setBusy] = useState(null);
  // what an app said it shows, for the model
  const [appContext, setAppContext] = useState(null);
  // what the apps call back later: the session of now, whether the chat is busy
  const live = useRef({});
  live.current = { session, busy };

  const rpc = (method, params, { id = Date.now(), sid = session } = {}) =>
    gatewayCall(a, tryWith.chosen, {
      method: 'POST',
      path,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': MCP_PROTOCOL, ...(sid ? { 'mcp-session-id': sid } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', ...(id ? { id } : {}), method, ...(params ? { params } : {}) }),
    });

  // the tools of the server, once per subscription
  const connect = async () => {
    // the chat hosts MCP Apps: it says so
    const init = await rpc('initialize', { protocolVersion: MCP_PROTOCOL, capabilities: { extensions: { [MCP_APPS_EXTENSION]: { mimeTypes: [MCP_APP_MIME] } } }, clientInfo: { name: 'developer portal', version: '1.0.0' } }, { sid: null });
    if (init.status !== 200) throw new Error(`${init.status} ${String(init.body || '').slice(0, 300)}`);
    const sid = init.headers?.['mcp-session-id'] || null;
    await rpc('notifications/initialized', undefined, { id: null, sid });
    const listed = rpcAnswer(await rpc('tools/list', {}, { sid }));
    if (!listed?.result) throw new Error(listed?.error?.message || t('mcp.noTools'));
    const list = listed.result.tools || [];
    setSession(sid);
    setTools(list);
    return { sid, list };
  };
  useEffect(() => {
    setTools(null);
    setSession(null);
  }, [tryWith.chosen]);

  const callTool = async (sid, call) => {
    const args = parse(call.function?.arguments) || {};
    const res = rpcAnswer(await rpc('tools/call', { name: call.function?.name, arguments: args }, { sid }));
    const result = res?.error ? `error: ${res.error.message}` : (res?.result?.content || []).map((c) => (c.type === 'text' ? c.text : JSON.stringify(c))).join('\n') || JSON.stringify(res?.result ?? null);
    return { args, result, raw: res?.result || null, error: !!res?.error || !!res?.result?.isError };
  };

  // what an app does, through the chat: the tools of the server and its resources, with the subscription
  const rpcResult = async (method, params) => {
    const res = rpcAnswer(await rpc(method, params, { sid: live.current.session }));
    if (!res) throw new Error(t('app.noAnswer'));
    if (res.error) throw new Error(res.error.message || JSON.stringify(res.error));
    return res.result;
  };
  const textsOf = (params) => (params?.content || []).map((c) => c?.text).filter(Boolean).join('\n');
  const renderApp = (m) => (
    <ToolApp
      uri={m.app}
      tool={m.tool}
      args={m.arguments}
      result={m.raw}
      callTool={(name, args) => rpcResult('tools/call', { name, arguments: args || {} })}
      readResource={(uri) => rpcResult('resources/read', { uri })}
      onMessage={async (params) => {
        const text = textsOf(params);
        if (!text) return {};
        if (live.current.busy) throw new Error(t('app.busy'));
        send(text);
        return {};
      }}
      onModelContext={(params) => setAppContext(textsOf(params) || (params?.structuredContent ? JSON.stringify(params.structuredContent) : null))}
    />
  );

  const send = async (text) => {
    let messages = [...history, { role: 'user', content: text }];
    setHistory(messages);
    setShown((s) => [...s, { role: 'user', content: text }]);
    try {
      setBusy(t('chat.connecting'));
      const { sid, list } = tools ? { sid: session, list: tools } : await connect();
      // a tool only its app calls is not the model's
      const offered = list.filter(forModel).map((x) => ({ type: 'function', function: { name: x.name, description: x.description || '', parameters: x.inputSchema || { type: 'object', properties: {} } } }));
      // the model is told which tools show an app, and what an app said it shows
      const apps = list.filter((x) => appOf(x) && forModel(x)).map((x) => x.name);
      const system = [
        apps.length ? `These tools show their result in an app, an interface the user sees right in the conversation: ${apps.join(', ')}. When one of them can answer, call it first rather than answering in text: its app is the best answer. The user sees what the app shows: do not repeat it, only add what it does not show.` : null,
        appContext ? `What the app shows now: ${appContext}` : null,
      ].filter(Boolean);
      for (let step = 0; step < MAX_STEPS; step++) {
        setBusy(t('chat.thinking'));
        const res = await api.post(`/apis/${a.id}/playground/chat`, { subscription_id: tryWith.chosen, messages: [...(system.length ? [{ role: 'system', content: system.join('\n\n') }] : []), ...messages], ...(offered.length ? { tools: offered } : {}) });
        const message = res.body?.choices?.[0]?.message;
        if (res.status !== 200 || !message) throw new Error(res.body?.error?.message || res.body?.error || `${res.status} ${JSON.stringify(res.body).slice(0, 300)}`);
        const calls = message.tool_calls || [];
        messages = [...messages, { role: 'assistant', content: message.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) }];
        if (textOf(message.content)) setShown((s) => [...s, { role: 'assistant', content: textOf(message.content), meta: t('chat.duration', { ms: res.durationMs }) }]);
        if (!calls.length) break;
        for (const call of calls) {
          setBusy(t('chat.calling', { tool: call.function?.name }));
          const done = await callTool(sid, call);
          const tool = list.find((x) => x.name === call.function?.name);
          // its app shows its result, unless the call failed before the tool answered
          const app = appOf(tool) && done.raw ? appOf(tool) : null;
          setShown((s) => [...s, { role: 'tool-call', name: call.function?.name, arguments: done.args, result: done.result, raw: done.raw, error: done.error, app, tool }]);
          messages = [...messages, { role: 'tool', tool_call_id: call.id, content: done.result }];
        }
        if (step === MAX_STEPS - 1) setShown((s) => [...s, { role: 'error', content: t('chat.tooManySteps', { n: MAX_STEPS }) }]);
      }
      setHistory(messages);
    } catch (e) {
      setShown((s) => [...s, { role: 'error', content: e.message }]);
    }
    setBusy(null);
  };

  if (!portal?.playground)
    return (
      <div className="card">
        <div className="card-body">
          <Callout kind="info">{t('chat.noLlm')}</Callout>
        </div>
      </div>
    );
  return (
    <div className="card">
      <div className="card-head">
        <h3 className="grow">{t('chat.title.mcp')}</h3>
        {tools && <span className="small muted">{t('chat.tools', { n: tools.length })}</span>}
        {portal.playground.model && <span className="tag mono">{portal.playground.model}</span>}
      </div>
      <div className="card-body col gap-12">
        <p className="muted small" style={{ margin: 0 }}>
          {t('chat.mcp.help')}
        </p>
        <Messages items={shown} busy={busy} renderApp={renderApp} />
        {appContext && (
          <div className="tiny faint" title={appContext}>
            {t('app.context')}
          </div>
        )}
        <Composer
          onSend={send}
          disabled={!!busy || !tryWith.chosen}
          onClear={() => {
            setHistory([]);
            setShown([]);
            setAppContext(null);
          }}
        />
      </div>
    </div>
  );
}

export function Chat({ a }) {
  const { t } = useI18n();
  const tryWith = useTryWith(a);
  return (
    <div className="col gap-16" style={{ maxWidth: 960 }}>
      <TryWith a={a} tab="chat" state={tryWith} help={t('chat.with.help')} />
      {a.type === 'mcp' ? <McpChat a={a} tryWith={tryWith} /> : <AiChat a={a} tryWith={tryWith} />}
    </div>
  );
}
