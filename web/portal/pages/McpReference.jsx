// The reference of an MCP server on the portal, the way Scalar shows an OpenAPI: a menu of what the server offers —
// its tools, its prompts, its resources —, then each of them, what it takes and what it gives beside how to call it.
// From the MCP descriptor of the version (what its producer kept of the lists of the server: the result of
// tools/list) when it has one: the server is not called. Without it, listed by the server once the reader connects
// with one of their subscriptions. Each of them is tried in a modal over the reference (McpTest.jsx), as Scalar does.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '../../shared/router.jsx';
import { Badge, Callout, CopyButton, Empty, Icon, Loader, useLoad } from '../../shared/ui.jsx';
import { CodeEditor } from '../../shared/code-editor.jsx';
import { Pager, SearchInput, usePaging } from '../../shared/lists.jsx';
import { exampleOf, mcpDescriptorSummary, resolveSchema, typeOf } from '../../shared/mcp-descriptor.js';
import { headerValue, paramHeaders } from '../../shared/mcp-client.js';
import { api } from '../context.jsx';
import { useI18n } from '../i18n.jsx';
import { TryWith, relativeTo, useTryWith } from './TryWith.jsx';
import { appOf, forModel } from './McpApp.jsx';
import { MCP_STATELESS, useMcpClient } from './McpClient.jsx';
import { McpTest } from './McpTest.jsx';

const KINDS = [
  { kind: 'tool', field: 'tools', key: 'name', title: 'mref.tools' },
  { kind: 'prompt', field: 'prompts', key: 'name', title: 'mref.prompts' },
  { kind: 'resource', field: 'resources', key: 'uri', title: 'mref.resources' },
  { kind: 'template', field: 'resourceTemplates', key: 'uriTemplate', title: 'mref.templates' },
];
const PAGE = 25;

export function McpReference({ a }) {
  const described = useLoad(() => (a.has_mcp_descriptor ? api.get(`/apis/${a.id}/mcp-descriptor`) : Promise.resolve(null)), [a.id, a.has_mcp_descriptor]);
  if (!a.has_mcp_descriptor) return <LiveReference a={a} />;
  return <Loader state={described}>{(descriptor) => <McpDoc a={a} descriptor={descriptor} />}</Loader>;
}

// no descriptor: the server lists what it offers, with one of the reader's subscriptions
function LiveReference({ a }) {
  const { t } = useI18n();
  const tryWith = useTryWith(a);
  const endpoint = (a.endpoints || []).find((e) => e.kind === 'mcp');
  const client = useMcpClient(a, tryWith.chosen, endpoint ? relativeTo(a, endpoint.url) : '/');
  const [params] = useQuery();
  const [state, setState] = useState({});
  const connect = async () => {
    setState({ busy: true });
    try {
      const server = await client.connect();
      setState({ descriptor: await client.describe(), server });
    } catch (e) {
      setState({ error: e.message });
    }
  };
  // another subscription: listed again; a test asked for (a link): listed at once
  const asked = params.get('test') || params.get('tool');
  useEffect(() => {
    setState({});
    if (asked && tryWith.chosen) connect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);
  return (
    <div className="col gap-16">
      <TryWith a={a} tab="reference" state={tryWith} help={t('mref.with.help')} />
      {!state.descriptor && (
        <div className="card">
          <div className="card-body col gap-12">
            <p className="muted small">{t('mref.noDescriptor')}</p>
            {state.error && <Callout kind="negative">{state.error}</Callout>}
            <div>
              <button className="btn primary sm" onClick={connect} disabled={state.busy || !tryWith.chosen}>
                {state.busy ? <span className="spinner" /> : <Icon name="play" />} {t('mcp.connect')}
              </button>
            </div>
          </div>
        </div>
      )}
      {state.descriptor && <McpDoc a={a} descriptor={state.descriptor} server={state.server} />}
    </div>
  );
}

// what the server offers, as a reference: a menu, searched, and the items of the page
function McpDoc({ a, descriptor, server }) {
  const { t } = useI18n();
  const [params, setParams] = useQuery();
  // the item tried in the modal (?test=; ?tool=, the former tester of the server)
  const testing = params.get('test') || (params.get('tool') ? `tool-${params.get('tool')}` : null);
  const test = (id) => setParams({ test: id, tool: null });
  const endpoint = (a.endpoints || []).find((e) => e.kind === 'mcp');
  const url = endpoint?.url || a.base_url;
  // called with the key of a subscription, unless every plan lets anyone call
  const keyed = !(a.plans || []).length || (a.plans || []).some((p) => p.auth_kind !== 'keyless');
  const [lang, setLang] = useState('json');
  const summary = mcpDescriptorSummary(descriptor);
  const items = useMemo(
    () =>
      KINDS.flatMap(({ kind, field, key }) =>
        (descriptor[field] || []).map((x) => ({ kind, id: `${kind}-${x[key]}`, name: x[key], label: kind === 'tool' || kind === 'prompt' ? x.name : x.title || x.name || x[key], text: `${x[key]} ${x.name || ''} ${x.title || ''} ${x.description || ''}`.toLowerCase(), x }))
      ),
    [descriptor]
  );
  const paging = usePaging({ prefix: 'ref', size: PAGE });
  const filtered = useMemo(() => {
    const words = paging.q.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? items.filter((i) => words.every((w) => i.text.includes(w))) : items;
  }, [items, paging.q]);
  const shown = filtered.slice(paging.offset, paging.offset + paging.limit);
  // the item the menu asked for, once its page is shown
  const wanted = useRef(null);
  const [active, setActive] = useState(null);
  useEffect(() => {
    if (!wanted.current) return;
    const el = document.getElementById(wanted.current);
    wanted.current = null;
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [paging.page, shown.length]);
  const go = (item) => {
    const index = filtered.indexOf(item);
    const page = Math.floor(index / paging.limit) + 1;
    setActive(item.id);
    if (page !== paging.page) {
      wanted.current = item.id;
      paging.setPage(page);
    } else document.getElementById(item.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  // the item being read: the last one whose top went past the top of the window
  useEffect(() => {
    const onScroll = () => {
      let current = null;
      for (const i of shown) {
        const el = document.getElementById(i.id);
        if (el && el.getBoundingClientRect().top < 140) current = i.id;
      }
      setActive(current || shown[0]?.id || null);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [shown]);
  return (
    <div className="pt-mref">
      <nav className="pt-mref-nav" aria-label={t('mref.title')}>
        <SearchInput value={paging.q} onChange={paging.setQ} placeholder={t('mref.search')} />
        {KINDS.map(({ kind, title }) => {
          const of = filtered.filter((i) => i.kind === kind);
          if (!of.length) return null;
          return (
            <React.Fragment key={kind}>
              <div className="pt-mref-group">
                <span>{t(title)}</span>
                <span>{of.length}</span>
              </div>
              {of.map((i) => (
                <button key={i.id} type="button" className={`pt-mref-link ${active === i.id ? 'on' : ''}`} onClick={() => go(i)} title={i.name}>
                  {i.label}
                </button>
              ))}
            </React.Fragment>
          );
        })}
        {!filtered.length && <div className="muted small">{t('mref.noMatch')}</div>}
      </nav>
      <div className="card pt-mref-main">
        <div className="card-body">
          <header className="pt-mref-intro col gap-8">
            <h2>{t('mref.title')}</h2>
            <div className="row gap-6 wrap small muted">
              <Badge kind="info">
                {t('mref.tools')} · {summary.tools}
              </Badge>
              {summary.prompts > 0 && (
                <Badge>
                  {t('mref.prompts')} · {summary.prompts}
                </Badge>
              )}
              {summary.resources + summary.resourceTemplates > 0 && (
                <Badge>
                  {t('mref.resources')} · {summary.resources + summary.resourceTemplates}
                </Badge>
              )}
              {/* the revision of the protocol the server speaks, once it said it */}
              {server && <span>{t('mref.revision', { version: server.version })} ·</span>}
              <span>{t('mcp.transport')}</span>
            </div>
            <div className="row gap-6">
              <code className="pt-url grow">{url}</code>
              <CopyButton text={url} />
            </div>
            <p className="muted small">{server ? t('mref.fromServer', { name: server.info?.name || '—' }) : t('mref.fromDescriptor')}</p>
            {descriptor.instructions && (
              <div className="pt-mref-instructions">
                <div className="pt-mref-kind">{t('mref.instructions')}</div>
                <p className="pt-mref-desc">{descriptor.instructions}</p>
              </div>
            )}
          </header>
          {!items.length && <Empty title={t('mref.empty')} icon="doc" />}
          {shown.map((i) =>
            i.kind === 'tool' ? (
              <ToolSection key={i.id} id={i.id} tool={i.x} url={url} keyed={keyed} lang={lang} setLang={setLang} onTest={test} />
            ) : i.kind === 'prompt' ? (
              <PromptSection key={i.id} id={i.id} prompt={i.x} url={url} keyed={keyed} lang={lang} setLang={setLang} onTest={test} />
            ) : (
              <ResourceSection key={i.id} id={i.id} resource={i.x} template={i.kind === 'template'} url={url} keyed={keyed} lang={lang} setLang={setLang} onTest={test} />
            )
          )}
          {filtered.length > PAGE && <Pager paging={paging} total={filtered.length} />}
        </div>
      </div>
      {testing && items.length > 0 && <McpTest a={a} items={items} open={testing} onOpen={test} onClose={() => setParams({ test: null, tool: null })} />}
    </div>
  );
}

// ---------------------------------------------------------------- the items

// the button that tries an item, in the modal
function TestButton({ id, onTest }) {
  const { t } = useI18n();
  return (
    <div>
      <button type="button" className="btn sm" onClick={() => onTest(id)}>
        <Icon name="play" /> {t('mref.test')}
      </button>
    </div>
  );
}

function ToolSection({ id, tool, url, keyed, lang, setLang, onTest }) {
  const { t } = useI18n();
  const args = useMemo(() => exampleOf(tool.inputSchema || { type: 'object' }), [tool]);
  const app = appOf(tool);
  const ann = tool.annotations || {};
  const samples = useMemo(
    () => samplesOf({ url, keyed, method: 'tools/call', params: { name: tool.name, arguments: args }, name: tool.name, headers: paramHeaders(tool.inputSchema, args), call: { ts: `client.callTool({ name: ${js(tool.name)}, arguments: ${js(args, 2)} })`, py: `session.call_tool(${py(tool.name)}, ${py(args, 3)})` } }),
    [tool, url, keyed, args]
  );
  return (
    <section id={id} className="pt-mref-op">
      <div className="pt-mref-op-text">
        <div className="pt-mref-kind">{t('mref.tool')}</div>
        <h3>{tool.title || ann.title || tool.name}</h3>
        <div className="row gap-6 wrap">
          <code className="pt-mref-name">{tool.name}</code>
          {ann.readOnlyHint && <Badge>{t('mref.readOnly')}</Badge>}
          {ann.destructiveHint && !ann.readOnlyHint && <Badge kind="warning">{t('mref.destructive')}</Badge>}
          {ann.idempotentHint && <Badge>{t('mref.idempotent')}</Badge>}
          {ann.openWorldHint && <Badge>{t('mref.openWorld')}</Badge>}
          {app && <Badge kind="info">{t('mcp.app')}</Badge>}
          {!forModel(tool) && <Badge>{t('mref.appOnly')}</Badge>}
        </div>
        {tool.description && <p className="pt-mref-desc">{tool.description}</p>}
        <h4>{t('mref.arguments')}</h4>
        <SchemaTree schema={tool.inputSchema} empty={t('mref.noArguments')} />
        {tool.outputSchema && (
          <>
            <h4>{t('mref.result')}</h4>
            <SchemaTree schema={tool.outputSchema} />
          </>
        )}
        {app && <p className="small muted mt-8">{t('mref.appHelp', { uri: app })}</p>}
      </div>
      <div className="pt-mref-op-code">
        <Samples samples={samples} lang={lang} setLang={setLang} />
        <TestButton id={id} onTest={onTest} />
      </div>
    </section>
  );
}

function PromptSection({ id, prompt, url, keyed, lang, setLang, onTest }) {
  const { t } = useI18n();
  const args = Object.fromEntries((prompt.arguments || []).map((x) => [x.name, 'string']));
  const samples = useMemo(
    () => samplesOf({ url, keyed, method: 'prompts/get', params: { name: prompt.name, arguments: args }, name: prompt.name, call: { ts: `client.getPrompt({ name: ${js(prompt.name)}, arguments: ${js(args, 2)} })`, py: `session.get_prompt(${py(prompt.name)}, ${py(args, 3)})` } }),
    [prompt, url, keyed]
  );
  return (
    <section id={id} className="pt-mref-op">
      <div className="pt-mref-op-text">
        <div className="pt-mref-kind">{t('mref.prompt')}</div>
        <h3>{prompt.title || prompt.name}</h3>
        <code className="pt-mref-name">{prompt.name}</code>
        {prompt.description && <p className="pt-mref-desc">{prompt.description}</p>}
        <h4>{t('mref.arguments')}</h4>
        {(prompt.arguments || []).length ? (
          <div className="pt-mref-props">
            {prompt.arguments.map((x) => (
              <div key={x.name} className="pt-mref-prop">
                <div className="row gap-6 wrap">
                  <span className="mono bold">{x.name}</span>
                  <span className="mono small muted">string</span>
                  {x.required && <span className="pt-mref-required">{t('mref.required')}</span>}
                </div>
                {x.description && <div className="small">{x.description}</div>}
              </div>
            ))}
          </div>
        ) : (
          <p className="muted small">{t('mref.noArguments')}</p>
        )}
      </div>
      <div className="pt-mref-op-code">
        <Samples samples={samples} lang={lang} setLang={setLang} />
        <TestButton id={id} onTest={onTest} />
      </div>
    </section>
  );
}

function ResourceSection({ id, resource, template, url, keyed, lang, setLang, onTest }) {
  const { t } = useI18n();
  const uri = template ? resource.uriTemplate : resource.uri;
  // a template read: its variables as placeholders
  const read = template ? uri.replace(/\{([^}]+)\}/g, (_, v) => `<${v.replace(/^[+#./;?&]/, '')}>`) : uri;
  const samples = useMemo(
    () => samplesOf({ url, keyed, method: 'resources/read', params: { uri: read }, name: read, call: { ts: `client.readResource({ uri: ${js(read)} })`, py: `session.read_resource(${py(read)})` } }),
    [read, url, keyed]
  );
  const ui = resource.mimeType === 'text/html;profile=mcp-app' || String(uri).startsWith('ui://');
  return (
    <section id={id} className="pt-mref-op">
      <div className="pt-mref-op-text">
        <div className="pt-mref-kind">{t(template ? 'mref.template' : 'mref.resource')}</div>
        <h3>{resource.title || resource.name || uri}</h3>
        <div className="row gap-6 wrap">
          <code className="pt-mref-name">{uri}</code>
          {resource.mimeType && <Badge>{resource.mimeType}</Badge>}
          {ui && <Badge kind="info">{t('mref.uiResource')}</Badge>}
        </div>
        {resource.description && <p className="pt-mref-desc">{resource.description}</p>}
        {typeof resource.size === 'number' && <p className="small muted">{t('mref.size', { n: resource.size })}</p>}
      </div>
      <div className="pt-mref-op-code">
        <Samples samples={samples} lang={lang} setLang={setLang} />
        <TestButton id={id} onTest={onTest} />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the schemas

function SchemaTree({ schema, root, empty, depth = 0 }) {
  const { t } = useI18n();
  const top = root || schema || {};
  const s = resolveSchema(schema || {}, top);
  const props = Object.entries(s.properties || {});
  if (!props.length) return empty ? <p className="muted small">{empty}</p> : <div className="small mono muted">{typeOf(s, top)}</div>;
  const required = new Set(s.required || []);
  return (
    <div className="pt-mref-props">
      {props.map(([name, p]) => (
        <Prop key={name} name={name} schema={p} root={top} required={required.has(name)} depth={depth} t={t} />
      ))}
    </div>
  );
}

function Prop({ name, schema, root, required, depth, t }) {
  const s = resolveSchema(schema || {}, root);
  const inner = s.type === 'array' ? resolveSchema(s.items || {}, root) : s;
  const children = depth < 5 ? Object.keys(inner.properties || {}).length : 0;
  const range = (lo, hi) => (lo !== undefined && hi !== undefined ? `${lo}–${hi}` : lo !== undefined ? `≥ ${lo}` : hi !== undefined ? `≤ ${hi}` : null);
  const facts = [
    Array.isArray(s.enum) && t('mref.oneOf', { values: s.enum.map((v) => JSON.stringify(v)).join(', ') }),
    s.default !== undefined && t('mref.default', { value: JSON.stringify(s.default) }),
    s.format && t('mref.format', { format: s.format }),
    range(s.minimum ?? s.exclusiveMinimum, s.maximum ?? s.exclusiveMaximum),
    range(s.minLength, s.maxLength) && t('mref.length', { range: range(s.minLength, s.maxLength) }),
    range(s.minItems, s.maxItems) && t('mref.items', { range: range(s.minItems, s.maxItems) }),
    s.pattern && t('mref.pattern', { pattern: s.pattern }),
  ].filter(Boolean);
  return (
    <div className="pt-mref-prop">
      <div className="row gap-6 wrap">
        <span className="mono bold">{name}</span>
        <span className="mono small muted">{typeOf(s, root)}</span>
        {required && <span className="pt-mref-required">{t('mref.required')}</span>}
      </div>
      {s.description && <div className="small">{s.description}</div>}
      {facts.length > 0 && <div className="small muted">{facts.join(' · ')}</div>}
      {children > 0 && (
        <details className="pt-mref-children">
          <summary className="small">{t('mref.children', { n: children })}</summary>
          <SchemaTree schema={inner} root={root} depth={depth + 1} />
        </details>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- how to call it

const LANGS = [
  { value: 'json', label: 'JSON-RPC', language: 'json' },
  { value: 'curl', label: 'curl', language: 'shell' },
  { value: 'ts', label: 'TypeScript', language: 'typescript' },
  { value: 'py', label: 'Python', language: 'python' },
];

function Samples({ samples, lang, setLang }) {
  const current = LANGS.find((l) => l.value === lang) || LANGS[0];
  return (
    <div className="pt-mref-code">
      <div className="pt-mref-code-head" role="tablist">
        {LANGS.map((l) => (
          <button key={l.value} type="button" role="tab" aria-selected={lang === l.value} className={`pt-mref-code-tab ${lang === l.value ? 'on' : ''}`} onClick={() => setLang(l.value)}>
            {l.label}
          </button>
        ))}
        <span className="grow" />
        <CopyButton text={samples[lang]} className="btn xs ghost" />
      </div>
      {/* in a read-only editor (Monaco, loaded on first use): coloured, folded, searched */}
      <CodeEditor value={samples[lang]} language={current.language} readOnly wordWrap="on" minHeight={60} maxHeight={440} ariaLabel={current.label} />
    </div>
  );
}

// a value as JavaScript, as Python (True, None, its dicts), indented from a column
const indent = (text, n) => text.replace(/\n/g, `\n${' '.repeat(n)}`);
const js = (v, at = 0) => indent(JSON.stringify(v, null, 2), at);
function pyValue(v, level = 0) {
  const pad = '    '.repeat(level + 1);
  const end = '    '.repeat(level);
  if (v === null || v === undefined) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.length ? `[\n${v.map((x) => `${pad}${pyValue(x, level + 1)}`).join(',\n')},\n${end}]` : '[]';
  const entries = Object.entries(v);
  return entries.length ? `{\n${entries.map(([k, x]) => `${pad}${JSON.stringify(k)}: ${pyValue(x, level + 1)}`).join(',\n')},\n${end}}` : '{}';
}
// level: the indentation of the line the value starts on (4 spaces each)
const py = (v, level = 0) => pyValue(v, level);

// a request of the server: its JSON-RPC message, with curl in the stateless revision, with the official SDKs
function samplesOf({ url, keyed, method, params, name, headers = {}, call }) {
  const meta = { 'io.modelcontextprotocol/protocolVersion': MCP_STATELESS, 'io.modelcontextprotocol/clientInfo': { name: 'curl', version: '1.0.0' }, 'io.modelcontextprotocol/clientCapabilities': {} };
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta } });
  const lines = [
    ...(keyed ? ["Authorization: Bearer YOUR_API_KEY"] : []),
    'Content-Type: application/json',
    'Accept: application/json, text/event-stream',
    `MCP-Protocol-Version: ${MCP_STATELESS}`,
    `Mcp-Method: ${method}`,
    ...(name ? [`Mcp-Name: ${headerValue(name)}`] : []),
    ...Object.entries(headers).map(([k, v]) => `${k.replace(/(^|-)([a-z])/g, (_, d, c) => d + c.toUpperCase())}: ${v}`),
  ];
  const auth = keyed ? `{ headers: { Authorization: 'Bearer YOUR_API_KEY' } }` : '{}';
  return {
    json: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }, null, 2),
    curl: `curl -X POST '${url}' \\\n${lines.map((l) => `  -H '${l}'`).join(' \\\n')} \\\n  -d '${body.replace(/'/g, `'\\''`)}'`,
    ts: `import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const transport = new StreamableHTTPClientTransport(new URL('${url}'), {
  requestInit: ${auth},
});
const client = new Client({ name: 'my-app', version: '1.0.0' });
await client.connect(transport);

const result = await ${call.ts};
console.log(result);`,
    py: `import asyncio
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client

async def main():
    async with streamablehttp_client('${url}'${keyed ? ", headers={'Authorization': 'Bearer YOUR_API_KEY'}" : ''}) as (read, write, _):
        async with ClientSession(read, write) as session:
            await session.initialize()
            result = await ${call.py}
            print(result)

asyncio.run(main())`,
  };
}
