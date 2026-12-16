// The tester of an MCP server, in a modal over its reference — the way Scalar opens its client over an OpenAPI: what
// the server offers on the side, the request of the one chosen (the arguments of a tool or of a prompt, as their
// schema says them; the uri of a resource) sent through the gateway with one of the reader's subscriptions, in the
// revision of the protocol the server speaks, and what it answered — the app of a tool showing its result.
import React, { useEffect, useMemo, useState } from 'react';
import { Badge, Callout, Code, Icon, Modal } from '../../shared/ui.jsx';
import { SearchInput } from '../../shared/lists.jsx';
import { exampleOf } from '../../shared/mcp-descriptor.js';
import { useI18n } from '../i18n.jsx';
import { TryWith, relativeTo, useTryWith } from './TryWith.jsx';
import { ToolApp, appOf } from './McpApp.jsx';
import { useMcpClient } from './McpClient.jsx';

const METHOD = { tool: 'tools/call', prompt: 'prompts/get', resource: 'resources/read', template: 'resources/read' };
const GROUPS = [
  ['tool', 'mref.tools'],
  ['prompt', 'mref.prompts'],
  ['resource', 'mref.resources'],
  ['template', 'mref.templates'],
];

// what is sent at first: arguments as the schema says them, the uri of the resource
function inputOf(item) {
  if (item.kind === 'tool') return JSON.stringify(exampleOf(item.x.inputSchema || { type: 'object' }), null, 2);
  if (item.kind === 'prompt') return JSON.stringify(Object.fromEntries((item.x.arguments || []).map((x) => [x.name, ''])), null, 2);
  return item.kind === 'template' ? item.x.uriTemplate : item.x.uri;
}

export function McpTest({ a, items, open, onOpen, onClose }) {
  const { t } = useI18n();
  const tryWith = useTryWith(a);
  const endpoint = (a.endpoints || []).find((e) => e.kind === 'mcp');
  const client = useMcpClient(a, tryWith.chosen, endpoint ? relativeTo(a, endpoint.url) : '/');
  const [q, setQ] = useState('');
  const [inputs, setInputs] = useState({});
  const [answers, setAnswers] = useState({});
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState(null);
  // another subscription: another client, nothing of the former one kept
  useEffect(() => {
    setAnswers({});
    setServer(null);
  }, [client]);
  const item = items.find((i) => i.id === open) || items[0];
  const listed = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? items.filter((i) => words.every((w) => i.text.includes(w))) : items;
  }, [items, q]);
  if (!item) return null;
  const input = inputs[item.id] ?? inputOf(item);
  const res = answers[item.id];
  const resource = item.kind === 'resource' || item.kind === 'template';

  const send = async () => {
    setBusy(true);
    let out;
    try {
      let params;
      if (resource) params = { uri: input.trim() };
      else {
        let args;
        try {
          args = JSON.parse(input || '{}');
        } catch {
          throw new Error(t('mcp.badArgs'));
        }
        params = { name: item.name, arguments: args };
      }
      out = { ...(await client.call(METHOD[item.kind], params)), params, at: Date.now() };
      setServer(client.server);
    } catch (e) {
      out = { error: e.message };
    }
    setAnswers((x) => ({ ...x, [item.id]: out }));
    setBusy(false);
  };

  return (
    <Modal title={t('mref.test.title', { name: a.name })} onClose={onClose} size="pt-mtest-modal">
      <div className="pt-mtest">
        <nav className="pt-mtest-nav" aria-label={t('mref.title')}>
          <SearchInput value={q} onChange={setQ} placeholder={t('mref.search')} />
          {GROUPS.map(([kind, title]) => {
            const of = listed.filter((i) => i.kind === kind);
            if (!of.length) return null;
            return (
              <React.Fragment key={kind}>
                <div className="pt-mref-group">
                  <span>{t(title)}</span>
                  <span>{of.length}</span>
                </div>
                {of.map((i) => (
                  <button key={i.id} type="button" className={`pt-mtest-item ${i.id === item.id ? 'on' : ''}`} onClick={() => onOpen(i.id)} title={i.name}>
                    {i.label}
                  </button>
                ))}
              </React.Fragment>
            );
          })}
          {!listed.length && <div className="muted small">{t('mref.noMatch')}</div>}
        </nav>
        <div className="pt-mtest-main col gap-12">
          <TryWith a={a} tab="reference" state={tryWith} help={t('mref.with.help')} />
          <div className="pt-mtest-request row gap-8">
            <Badge kind="info">{METHOD[item.kind]}</Badge>
            <span className="mono bold grow pt-mtest-name">{item.name}</span>
            {server && (
              <span className="small muted" title={t(server.era === 'stateless' ? 'mcp.stateless' : 'mcp.handshake')}>
                {t('mcp.protocol', { version: server.version })}
              </span>
            )}
            <button className="btn primary sm" onClick={send} disabled={busy || !tryWith.chosen}>
              {busy ? <span className="spinner" /> : <Icon name="play" />} {t('mref.test.send')}
            </button>
          </div>
          {item.x.description && <p className="muted small pt-mref-desc" style={{ marginTop: 0 }}>{item.x.description}</p>}
          <label className="label" htmlFor="mtest-input">
            {resource ? t('mref.test.uri') : t('mcp.arguments')}
          </label>
          {resource ? (
            <input id="mtest-input" className="input mono" spellCheck={false} value={input} onChange={(e) => setInputs((x) => ({ ...x, [item.id]: e.target.value }))} />
          ) : (
            <textarea id="mtest-input" className="textarea mono" rows={7} spellCheck={false} value={input} onChange={(e) => setInputs((x) => ({ ...x, [item.id]: e.target.value }))} />
          )}
          <div className="label">{t('mref.test.response')}</div>
          <Answer item={item} res={res} client={client} />
        </div>
      </div>
    </Modal>
  );
}

// what the server answered: its status, then what the result holds — the app of a tool showing it
function Answer({ item, res, client }) {
  const { t } = useI18n();
  if (!res) return <p className="muted small">{t('mref.test.none')}</p>;
  if (res.error) return <Callout kind="negative">{res.error}</Callout>;
  const result = res.answer?.result;
  const ok = res.status === 200 && !res.answer?.error && !result?.isError;
  const app = item.kind === 'tool' ? appOf(item.x) : null;
  return (
    <div className="col gap-8 pt-mtest-answer">
      <div className="row gap-6 small">
        <Badge kind={ok ? 'positive' : 'negative'}>{res.status}</Badge>
        <span className="muted">{res.durationMs} ms</span>
        {result?.isError && <span className="negative-text">{t('mref.test.toolError')}</span>}
      </div>
      {res.answer?.error && <Callout kind="negative">{res.answer.error.message}</Callout>}
      {app && result && !result.isError && (
        <ToolApp
          key={res.at}
          uri={app}
          tool={item.x}
          args={res.params.arguments}
          result={result}
          callTool={(name, args) => client.result('tools/call', { name, arguments: args || {} })}
          readResource={(uri) => client.result('resources/read', { uri })}
        />
      )}
      {result && <Contents item={item} result={result} />}
      {res.raw && <Code>{String(res.raw)}</Code>}
      {res.answer && (
        <details>
          <summary className="small">{t('mref.test.raw')}</summary>
          <Code lang="json">{JSON.stringify(res.answer, null, 2)}</Code>
        </details>
      )}
    </div>
  );
}

const textBlock = (text, key) => (
  <Code key={key} lang={/^\s*[[{]/.test(text) ? 'json' : undefined}>
    {/^\s*[[{]/.test(text) ? pretty(text) : text}
  </Code>
);
function pretty(text) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

// the content of a result: the blocks of a tool (text, image, audio, resource), the messages of a prompt, the
// contents of a resource
function Contents({ item, result }) {
  const { t } = useI18n();
  const block = (c, i) =>
    c?.type === 'text' ? (
      textBlock(c.text, i)
    ) : c?.type === 'image' && c.data ? (
      <img key={i} src={`data:${c.mimeType};base64,${c.data}`} alt="" style={{ maxWidth: '100%', borderRadius: 8 }} />
    ) : c?.type === 'audio' && c.data ? (
      <audio key={i} controls src={`data:${c.mimeType};base64,${c.data}`} />
    ) : (
      <Code key={i} lang="json">
        {JSON.stringify(c, null, 2)}
      </Code>
    );
  if (item.kind === 'tool')
    return (
      <>
        {(result.content || []).map(block)}
        {result.structuredContent !== undefined && (
          <>
            <div className="small muted">{t('mref.test.structured')}</div>
            <Code lang="json">{JSON.stringify(result.structuredContent, null, 2)}</Code>
          </>
        )}
      </>
    );
  if (item.kind === 'prompt')
    return (result.messages || []).map((m, i) => (
      <div key={i} className="col gap-4">
        <div className="small muted">{m.role}</div>
        {block(m.content, i)}
      </div>
    ));
  return (result.contents || []).map((c, i) => (
    <div key={i} className="col gap-4">
      <div className="small muted mono">
        {c.uri} {c.mimeType ? `· ${c.mimeType}` : ''}
      </div>
      {typeof c.text === 'string' ? textBlock(c.text, i) : <Code>{t('mref.test.blob', { n: Math.floor(((c.blob || '').length * 3) / 4) })}</Code>}
    </div>
  ));
}
