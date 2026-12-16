import React, { useEffect, useState } from 'react';
import YAML from 'yaml';
import { Badge, Callout, Empty, Field, FileButton, Icon, Input, Loader, Markdown, Select, Seg, Switch, TagsInput, errorMessage, useConfirm, useLoad, useToast } from '../../../shared/ui.jsx';
import { useWs } from '../../context.jsx';
import { CodeEditor, codeLanguage } from '../../../shared/code-editor.jsx';
import { ListToolbar, MiniPager, Pager, useLocalPaging } from '../../../shared/lists.jsx';
import { tr, Tr } from '../../../shared/i18n.jsx';
import { channelsOf, producerChannelOf, unmatchedProducerChannels } from '../../../shared/asyncapi.js';
import { mcpDescriptorSummary, parseMcpDescriptor } from '../../../shared/mcp-descriptor.js';

// documentation stays in the product, never in the gateway, and is multilingual from the
// start: the languages belong to the customer
export function DocsTab({ api, draft, setDraft, readOnly, reload, dirty }) {
  const { wapi } = useWs();
  const toast = useToast();
  const confirm = useConfirm();
  const pages = useLoad(() => wapi.get(`/apis/${api.id}/pages`), [api.id]);
  const paging = useLocalPaging(pages.data, { prefix: 'pages', size: 25, text: (p) => `${Object.values(p.title || {}).join(' ')} ${p.slug}` });
  const [selected, setSelected] = useState(null);
  const langs = draft.documentation.languages;
  useEffect(() => {
    if (!selected && pages.data?.length) setSelected(pages.data[0].id);
  }, [pages.data]);
  const add = async () => {
    try {
      const p = await wapi.post(`/apis/${api.id}/pages`, { title: Object.fromEntries(langs.map((l) => [l, tr('New page')])), content: {}, slug: `page-${Date.now().toString(36)}` });
      await pages.reload();
      setSelected(p.id);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  return (
    <div className="col gap-16">
      <div className="card">
        <div className="card-body row wrap gap-16">
          <Field label={tr('Languages')} hint={tr('any language the customer wants; the first is the default')}>
            <TagsInput
              value={langs}
              onChange={(v) => v.length && setDraft((d) => ({ ...d, documentation: { ...d.documentation, languages: v, defaultLanguage: v.includes(d.documentation.defaultLanguage) ? d.documentation.defaultLanguage : v[0] } }))}
              placeholder={tr('en, fr, de…')}
            />
          </Field>
          <Field label={tr('Default language')}>
            <Select value={draft.documentation.defaultLanguage} onChange={(v) => setDraft((d) => ({ ...d, documentation: { ...d.documentation, defaultLanguage: v } }))} options={langs} />
          </Field>
          <p className="muted small grow">{tr('Pages are saved as you go, in the draft: the portal shows them once a snapshot is published and deployed.')}</p>
        </div>
      </div>
      <div>
        <ListToolbar paging={paging} placeholder={tr('search pages, titles, slugs')} onReload={pages.reload} loading={pages.loading} />
        <Loader state={pages}>
          {() => (
            <div className="split">
              <div className="card" style={{ padding: 8 }}>
                <div className="pagelist col gap-4">
                  {paging.items.map((p) => (
                    <button key={p.id} className={selected === p.id ? 'on' : ''} onClick={() => setSelected(p.id)}>
                      <Icon name="doc" />
                      <span className="grow ellipsis">{p.title?.[draft.documentation.defaultLanguage] || Object.values(p.title || {})[0] || p.slug}</span>
                      <span className="faint tiny">{Object.keys(p.title || {}).length}</span>
                    </button>
                  ))}
                  {paging.q && !paging.items.length && (
                    <div className="muted small" style={{ padding: '8px 10px' }}>
                      {tr('No page matches.')}
                    </div>
                  )}
                  {!readOnly && (
                    <button onClick={add}>
                      <Icon name="plus" /> {tr('New page')}
                    </button>
                  )}
                </div>
                {/* the side column is narrow: the small pager of a widget */}
                <MiniPager
                  page={paging.page}
                  pages={Math.max(1, Math.ceil(paging.total / paging.limit))}
                  onPage={paging.setPage}
                  from={paging.total ? paging.offset + 1 : 0}
                  to={Math.min(paging.offset + paging.limit, paging.total)}
                  total={paging.total}
                />
              </div>
              <div>
                {selected ? (
                  <PageEditor
                    key={selected}
                    api={api}
                    pageId={selected}
                    langs={langs}
                    readOnly={readOnly}
                    onSaved={() => {
                      pages.reload();
                      if (!dirty) reload();
                    }}
                    onDelete={async (p) => {
                      if (!(await confirm({ title: tr('Delete page {0}?', [p.slug]), danger: true, confirmLabel: tr('Delete') }))) return;
                      await wapi.del(`/apis/${api.id}/pages/${p.id}`);
                      setSelected(null);
                      pages.reload();
                    }}
                  />
                ) : (
                  <div className="card">
                    <Empty title={tr('No page')} icon="doc" action={!readOnly && <button className="btn primary" onClick={add}>{tr('Write the first page')}</button>} />
                  </div>
                )}
              </div>
            </div>
          )}
        </Loader>
      </div>
    </div>
  );
}

function PageEditor({ api, pageId, langs, readOnly, onSaved, onDelete }) {
  const { wapi } = useWs();
  const toast = useToast();
  const state = useLoad(() => wapi.get(`/apis/${api.id}/pages/${pageId}`), [pageId]);
  const [lang, setLang] = useState(langs[0]);
  const [page, setPage] = useState(null);
  const [mode, setMode] = useState('write');
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    if (state.data) setPage(state.data);
  }, [state.data]);
  if (!page) return <Loader state={state}>{() => null}</Loader>;
  const setLangValue = (key, v) => {
    setPage((p) => ({ ...p, [key]: { ...p[key], [lang]: v } }));
    setChanged(true);
  };
  const save = async () => {
    try {
      await wapi.put(`/apis/${api.id}/pages/${page.id}`, { slug: page.slug, title: page.title, content: page.content, position: page.position });
      setChanged(false);
      toast(tr('Page saved in the draft'));
      onSaved();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const missing = langs.filter((l) => !page.content?.[l]?.trim());
  return (
    <div className="card">
      <div className="card-head">
        <Seg value={lang} onChange={setLang} options={langs.map((l) => ({ value: l, label: l.toUpperCase() + (page.content?.[l]?.trim() ? '' : ' ·') }))} />
        <span className="spacer" />
        <Seg value={mode} onChange={setMode} options={[{ value: 'write', label: tr('Write') }, { value: 'preview', label: tr('Preview') }]} />
      </div>
      <div className="card-body col">
        {missing.length > 0 && <Callout kind="info"><Tr text={'Not translated yet: {0}. The portal falls back on the default language.'} args={[missing.join(', ')]} /></Callout>}
        <div className="grid-2">
          <Field label={tr('Title ({0})', [lang])}>
            <Input value={page.title?.[lang] || ''} onChange={(v) => setLangValue('title', v)} disabled={readOnly} />
          </Field>
          <Field label={tr('Slug')} hint={tr('url of the page on the portal')}>
            <Input
              value={page.slug}
              onChange={(v) => {
                setPage((p) => ({ ...p, slug: v }));
                setChanged(true);
              }}
              mono
              disabled={readOnly}
            />
          </Field>
        </div>
        {mode === 'write' ? (
          <CodeEditor
            key={lang}
            value={page.content?.[lang] || ''}
            onChange={(v) => setLangValue('content', v)}
            language="markdown"
            wordWrap="on"
            readOnly={readOnly}
            minHeight={420}
            maxHeight={760}
            ariaLabel={tr('page content ({0})', [lang])}
            placeholder={tr('# Markdown')}
          />
        ) : (
          <div className="panel" style={{ background: 'var(--surface)' }}>
            <Markdown source={page.content?.[lang] || ''} />
          </div>
        )}
        {!readOnly && (
          <div className="row">
            <button className="btn primary" disabled={!changed} onClick={save}>
              {tr('Save page')}
            </button>
            <span className="spacer" />
            <button className="btn danger ghost" onClick={() => onDelete(page)}>
              <Icon name="trash" /> {tr('Delete page')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function OpenApiTab({ draft, setDraft, readOnly }) {
  const [url, setUrl] = useState('');
  const toast = useToast();
  const content = draft.openapi.content || '';
  let parsed = null;
  let error = null;
  if (content.trim()) {
    try {
      parsed = content.trim().startsWith('{') ? JSON.parse(content) : YAML.parse(content);
      if (!parsed?.openapi && !parsed?.swagger) error = tr('not an OpenAPI document: no "openapi" field');
    } catch (e) {
      error = e.message;
    }
  }
  const paths = parsed?.paths ? Object.entries(parsed.paths) : [];
  const methodsOf = (ops) =>
    Object.keys(ops || {})
      .filter((m) => ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].includes(m))
      .map((m) => m.toUpperCase());
  const pathPage = useLocalPaging(paths, { prefix: 'paths', size: 25, text: ([p, ops]) => `${p} ${methodsOf(ops).join(' ')} ${Object.values(ops || {}).map((o) => `${o?.operationId || ''} ${o?.summary || ''}`).join(' ')}` });
  const set = (v) => setDraft((d) => ({ ...d, openapi: { ...d.openapi, content: v } }));
  return (
    <div className="col gap-16">
      <p className="muted small">
        {tr("The specification is rendered on the portal with Scalar, its servers pointing at the gateway, and its test requests go through the portal proxy with the consumer's own credentials.")}
      </p>
      {!readOnly && (
        <div className="row">
          <input className="input" style={{ maxWidth: 480 }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder={tr('https://…/openapi.json — import from a url')} aria-label={tr('openapi url')} />
          <button
            className="btn"
            disabled={!url}
            onClick={async () => {
              try {
                const res = await fetch(url);
                set(await res.text());
                toast(tr('Specification imported into the draft'));
              } catch (e) {
                toast(tr('cannot fetch {0}: {1}', [url, e.message]), 'error');
              }
            }}
          >
            <Icon name="download" /> {tr('Import')}
          </button>
          <span className="faint small">{tr('or')}</span>
          <FileButton
            accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml"
            onFile={(text, file) => {
              set(text);
              toast(tr('{0} imported into the draft', [file.name]));
            }}
          >
            {tr('From a local file…')}
          </FileButton>
        </div>
      )}
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <div className="card">
          <div className="card-head">
            <h3 className="grow">{tr('Specification (YAML or JSON)')}</h3>
          </div>
          <div className="card-body">
            <CodeEditor
              value={content}
              onChange={set}
              language={codeLanguage(content)}
              readOnly={readOnly}
              minHeight={520}
              maxHeight={760}
              wordWrap="on"
              ariaLabel={tr('openapi specification')}
              placeholder={tr('openapi: 3.1.0\ninfo:\n  title: My API\n  version: 1.0.0\npaths: {}')}
            />
          </div>
        </div>
        <div className="card">
          <div className="card-head">
            <h3 className="grow">{tr('Outline')}</h3>
          </div>
          <div className="card-body col">
            {!content.trim() && <p className="muted small">{tr('No specification yet.')}</p>}
            {error && <Callout kind="negative">{error}</Callout>}
            {parsed && !error && (
              <>
                <div>
                  <div className="bold">{parsed.info?.title}</div>
                  <div className="muted small">
                    <Tr text={'{0} · version {1} · {2} paths'} args={[parsed.openapi || parsed.swagger, parsed.info?.version, paths.length]} />
                  </div>
                </div>
                <ListToolbar paging={pathPage} placeholder={tr('search paths, methods')} />
                {pathPage.items.map(([p, ops]) => (
                  <div key={p} className="mono small">
                    {methodsOf(ops).join(' ')} {p}
                  </div>
                ))}
                {pathPage.q && !pathPage.items.length && <p className="muted small">{tr('No path matches.')}</p>}
              </>
            )}
          </div>
          {parsed && !error && pathPage.items.length > 0 && <Pager paging={pathPage} total={pathPage.total} />}
        </div>
      </div>
    </div>
  );
}

export function AsyncApiTab({ draft, setDraft, readOnly }) {
  const [url, setUrl] = useState('');
  const toast = useToast();
  const content = draft.asyncapi?.content || '';
  let parsed = null;
  let error = null;
  if (content.trim()) {
    try {
      parsed = content.trim().startsWith('{') ? JSON.parse(content) : YAML.parse(content);
      if (!parsed?.asyncapi) error = tr('not an AsyncAPI document: no "asyncapi" field');
    } catch (e) {
      error = e.message;
    }
  }
  const channels = parsed && !error ? channelsOf(parsed) : [];
  const sideOf = (o) => (o.side === 'send' ? tr('consumers send') : tr('consumers receive'));
  const channelPage = useLocalPaging(channels, {
    prefix: 'channels',
    size: 25,
    text: (c) => `${c.name} ${c.address || ''} ${c.description || ''} ${c.operations.map((o) => `${sideOf(o)} ${o.summary || ''} ${(o.messages || []).map((m) => m?.name || m?.title || '').join(' ')}`).join(' ')}`,
  });
  const set = (v) => setDraft((d) => ({ ...d, asyncapi: { ...(d.asyncapi || { format: 'yaml' }), content: v } }));
  // an event broker proxy: the document is made from what the gateway serves, this one gives its events — unless
  // it is served as it is
  const events = draft.type === 'events';
  const override = !!draft.asyncapi?.override;
  const gatewayChannels = events ? draft.backends.filter((b) => b.kind === 'events').flatMap((b) => b.events?.channels || []) : [];
  const composed = events && !override;
  const unmatched = composed && parsed && !error ? unmatchedProducerChannels(parsed, gatewayChannels) : [];
  return (
    <div className="col gap-16">
      {events ? (
        <p className="muted small">
          {tr('The AsyncAPI of an event broker api is made from what the gateway serves — its servers, its channels and their operations: published with POST, consumed as ndjson or as Server-Sent Events, over a websocket, in request-reply, each event a CloudEvent. This document gives its events: the messages of its channels, matched to the channels of the gateway by their name, their address or their topic — its servers, addresses and operations are not read: import the AsyncAPI of the topics of your broker as it is. It never reaches the gateway.')}
        </p>
      ) : (
        <p className="muted small">
          {tr('The AsyncAPI specification of an event-driven api — its channels, its operations, its messages — is rendered on the portal with Scalar, its servers pointing at the gateway: the brokers stay private, the consumers reach them through the routes of the api. It never reaches the gateway.')}
        </p>
      )}
      {events && (
        <div className="row gap-8">
          <Switch
            checked={override}
            disabled={readOnly}
            onChange={(v) => setDraft((d) => ({ ...d, asyncapi: { ...(d.asyncapi || { format: 'yaml', content: '' }), override: v } }))}
            label={tr('Serve this document as it is, in place of the one made from what the gateway serves')}
          />
        </div>
      )}
      {!readOnly && (
        <div className="row">
          <input className="input" style={{ maxWidth: 480 }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder={tr('https://…/asyncapi.yaml — import from a url')} aria-label={tr('asyncapi url')} />
          <button
            className="btn"
            disabled={!url}
            onClick={async () => {
              try {
                const res = await fetch(url);
                set(await res.text());
                toast(tr('Specification imported into the draft'));
              } catch (e) {
                toast(tr('cannot fetch {0}: {1}', [url, e.message]), 'error');
              }
            }}
          >
            <Icon name="download" /> {tr('Import')}
          </button>
          <span className="faint small">{tr('or')}</span>
          <FileButton
            accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml"
            onFile={(text, file) => {
              set(text);
              toast(tr('{0} imported into the draft', [file.name]));
            }}
          >
            {tr('From a local file…')}
          </FileButton>
        </div>
      )}
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <div className="card">
          <div className="card-head">
            <h3 className="grow">{tr('Specification (YAML or JSON)')}</h3>
          </div>
          <div className="card-body">
            <CodeEditor
              value={content}
              onChange={set}
              language={codeLanguage(content)}
              readOnly={readOnly}
              minHeight={520}
              maxHeight={760}
              wordWrap="on"
              ariaLabel={tr('asyncapi specification')}
              placeholder={tr('asyncapi: 3.0.0\ninfo:\n  title: My events\n  version: 1.0.0\nchannels: {}')}
            />
          </div>
        </div>
        <div className="card">
          <div className="card-head">
            <h3 className="grow">{tr('Outline')}</h3>
          </div>
          <div className="card-body col">
            {!content.trim() && <p className="muted small">{events ? tr('No document: the events of every channel are the CloudEvent alone.') : tr('No specification yet.')}</p>}
            {error && <Callout kind="negative">{error}</Callout>}
            {composed && (
              <div className="col gap-6">
                <div className="small muted">{tr('The events of the channels of the gateway:')}</div>
                {gatewayChannels.map((c) => {
                  const mine = parsed && !error ? producerChannelOf(parsed, c) : null;
                  return (
                    <div key={c.name} className="small">
                      <span className="mono bold">{c.name}</span>{' '}
                      {mine ? (
                        <>
                          <span className="muted">
                            <Tr text={'← {0}:'} args={[mine.address || mine.name]} />
                          </span>{' '}
                          {mine.messages.map(([name]) => name).join(', ') || <span className="faint">{tr('no message')}</span>}
                        </>
                      ) : (
                        <span className="faint">{tr('the CloudEvent alone')}</span>
                      )}
                    </div>
                  );
                })}
                {unmatched.length > 0 && <Callout kind="warning">{tr('Channels of this document the gateway does not serve, their events not shown: {0}', [unmatched.join(', ')])}</Callout>}
              </div>
            )}
            {parsed && !error && !composed && (
              <>
                <div>
                  <div className="bold">{parsed.info?.title}</div>
                  <div className="muted small">
                    <Tr text={'AsyncAPI {0} · version {1} · {2} channels'} args={[parsed.asyncapi, parsed.info?.version, channels.length]} />
                  </div>
                </div>
                <ListToolbar paging={channelPage} placeholder={tr('search channels, addresses, operations')} />
                {channelPage.items.map((c) => (
                  <div key={c.name} className="mono small">
                    {c.operations.map(sideOf).join(' · ') || '—'} — {c.address}
                  </div>
                ))}
                {channelPage.q && !channelPage.items.length && <p className="muted small">{tr('No channel matches.')}</p>}
              </>
            )}
          </div>
          {!composed && parsed && !error && channelPage.items.length > 0 && <Pager paging={channelPage} total={channelPage.total} />}
        </div>
      </div>
    </div>
  );
}

// the MCP descriptor of an MCP api: what its server lists — the result of tools/list, and of its other lists —, kept
// with the version so that the portal shows the reference of its tools without calling the server. Listed by the
// deployed server (through the gateway, with one of the caller's subscriptions or without a credential), from a file,
// or written; it never reaches the gateway
export function McpDescriptorTab({ api, draft, setDraft, readOnly }) {
  const { wapi } = useWs();
  const toast = useToast();
  const subs = useLoad(() => wapi.get(`/subscriptions?api=${api.id}&status=active`), [api.id]);
  const [credential, setCredential] = useState('');
  const [listing, setListing] = useState(false);
  const content = draft.mcpDescriptor?.content || '';
  const { descriptor, error } = parseMcpDescriptor(content);
  const summary = descriptor ? mcpDescriptorSummary(descriptor) : null;
  const tools = descriptor?.tools || [];
  const toolPage = useLocalPaging(tools, { prefix: 'tools', size: 25, text: (x) => `${x.name} ${x.title || ''} ${x.description || ''}` });
  const set = (v) => setDraft((d) => ({ ...d, mcpDescriptor: { content: v } }));
  const list = subs.data?.items || subs.data || [];
  const fill = async () => {
    setListing(true);
    try {
      const r = await wapi.post(`/apis/${api.id}/design/mcp-descriptor?dry_run=true`, { from_server: true, ...(credential ? { subscription_id: credential } : {}) });
      set(r.content);
      toast(tr('Listed by {0}: {1} tools — in the draft, to save', [`${r.server?.info?.name || tr('the server')} (MCP ${r.server?.version})`, r.summary?.tools ?? 0]));
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
    setListing(false);
  };
  return (
    <div className="col gap-16">
      <p className="muted small">
        {tr('What the MCP server of this api lists — the result of tools/list, and of prompts/list, resources/list and resources/templates/list when it has them —, kept with the version: the portal shows the reference of its tools from it, without calling the server. Without it, a reader connects with a subscription to list them. It never reaches the gateway.')}
      </p>
      {!readOnly && (
        <div className="row gap-8 wrap">
          {api.deployment?.deployed ? (
            <>
              <Select
                value={credential}
                onChange={setCredential}
                style={{ maxWidth: 360 }}
                aria-label={tr('the subscription to list the server with')}
                options={[{ value: '', label: tr('without a credential') }, ...list.map((x) => ({ value: x.id, label: `${x.application_name} — ${x.request?.plan_name || x.plan_id}` }))]}
              />
              <button className="btn" disabled={listing} onClick={fill}>
                {listing ? <span className="spinner" /> : <Icon name="download" />} {tr('List the deployed server')}
              </button>
              <span className="faint small">{tr('or')}</span>
            </>
          ) : (
            <span className="muted small">{tr('Deploy the api to list its server through the gateway, or')}</span>
          )}
          <FileButton
            accept=".json,application/json"
            onFile={(text, file) => {
              set(text);
              toast(tr('{0} imported into the draft', [file.name]));
            }}
          >
            {tr('From a local file…')}
          </FileButton>
          {content.trim() && (
            <button className="btn ghost" onClick={() => set('')}>
              <Icon name="trash" /> {tr('Remove')}
            </button>
          )}
        </div>
      )}
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <div className="card">
          <div className="card-head">
            <h3 className="grow">{tr('Descriptor (JSON)')}</h3>
          </div>
          <div className="card-body">
            <CodeEditor
              value={content}
              onChange={set}
              language="json"
              readOnly={readOnly}
              minHeight={520}
              maxHeight={760}
              wordWrap="on"
              ariaLabel={tr('MCP descriptor')}
              placeholder={'{\n  "tools": [\n    { "name": "forecast", "description": "…", "inputSchema": { "type": "object", "properties": {} } }\n  ]\n}'}
            />
          </div>
        </div>
        <div className="card">
          <div className="card-head">
            <h3 className="grow">{tr('Outline')}</h3>
          </div>
          <div className="card-body col">
            {!content.trim() && <p className="muted small">{tr('No descriptor: the portal lists the tools from the server, once its reader connects.')}</p>}
            {error && <Callout kind="negative">{error}</Callout>}
            {summary && (
              <>
                <div className="muted small">
                  <Tr text={'{0} tools · {1} prompts · {2} resources · {3} resource templates'} args={[summary.tools, summary.prompts, summary.resources, summary.resourceTemplates]} />
                </div>
                <ListToolbar paging={toolPage} placeholder={tr('search tools')} />
                {toolPage.items.map((x) => (
                  <div key={x.name} className="col" style={{ gap: 2 }}>
                    <div className="row gap-6">
                      <span className="mono small bold">{x.name}</span>
                      {x.title && <span className="small">{x.title}</span>}
                      {(x._meta?.ui?.resourceUri || x._meta?.['ui/resourceUri']) && <Badge kind="info">{tr('app')}</Badge>}
                      {x.annotations?.readOnlyHint && <Badge>{tr('read-only')}</Badge>}
                      {x.annotations?.destructiveHint && <Badge kind="warning">{tr('destructive')}</Badge>}
                    </div>
                    {x.description && <div className="muted small">{x.description}</div>}
                  </div>
                ))}
                {toolPage.q && !toolPage.items.length && <p className="muted small">{tr('No tool matches.')}</p>}
              </>
            )}
          </div>
          {summary && toolPage.items.length > 0 && <Pager paging={toolPage} total={toolPage.total} />}
        </div>
      </div>
    </div>
  );
}
