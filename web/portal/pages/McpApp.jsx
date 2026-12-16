// The host of an MCP App on the portal, the way Claude, ChatGPT or the MCP Studio host one: the interface a tool of
// an MCP server shows its result in (MCP Apps: a `text/html;profile=mcp-app` resource, `ui://…`, named by the tool,
// `_meta.ui.resourceUri`). The app runs in a frame of its own: the page the portal serves for it (`<base>/_mcp-app`,
// its own policy) with a sandbox — scripts only, an origin of its own: it never gets the session of the portal —,
// under the policy it declares (`_meta.ui.csp`). It talks JSON-RPC with the chat through postMessage: it gets the
// input and the result of the call it shows, calls the tools of the server and reads its resources through the chat
// (with the consumer's subscription), posts a message in the conversation, tells the model what it shows, opens a
// link, asks for the full screen.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../shared/ui.jsx';
import { runtime } from '../context.jsx';
import { useI18n } from '../i18n.jsx';

// the version of the MCP Apps protocol the portal speaks
export const MCP_APPS_PROTOCOL = '2026-01-26';
export const MCP_APPS_EXTENSION = 'io.modelcontextprotocol/ui';
export const MCP_APP_MIME = 'text/html;profile=mcp-app';

// the app of a tool: its `ui://` resource
export const appOf = (tool) => tool?._meta?.ui?.resourceUri || tool?._meta?.['ui/resourceUri'] || tool?._meta?.['openai/outputTemplate'] || null;
// a tool only its app may call, the model does not see (`_meta.ui.visibility`: ['app'])
export const forModel = (tool) => {
  const v = tool?._meta?.ui?.visibility;
  return !Array.isArray(v) || v.includes('model');
};

const SOURCE = /^(https?|wss?):\/\/(\*\.)?[A-Za-z0-9.-]+(:[0-9]{1,5})?$/;
const sources = (list) => (Array.isArray(list) ? list.filter((d) => typeof d === 'string' && SOURCE.test(d)) : []);
const directive = (name, list, base = []) => {
  const all = [...base, ...list];
  return `${name} ${all.length ? all.join(' ') : "'none'"}`;
};

// the policy an app runs under, from the `_meta.ui.csp` of its resource: its own inline scripts and styles, the
// hosts it declares, nothing else
export function cspOf(meta) {
  const csp = meta?.ui?.csp || {};
  const resources = sources(csp.resourceDomains);
  return [
    "default-src 'none'",
    directive('script-src', resources, ["'unsafe-inline'"]),
    directive('style-src', resources, ["'unsafe-inline'"]),
    directive('img-src', resources, ['data:', 'blob:']),
    directive('font-src', resources, ['data:']),
    directive('media-src', resources, ['data:', 'blob:']),
    directive('connect-src', sources(csp.connectDomains)),
    directive('frame-src', sources(csp.frameDomains)),
    directive('base-uri', sources(csp.baseUriDomains)),
    "form-action 'none'",
  ].join('; ');
}

// The frame has an origin of its own, opaque: there, the storage and the cookies of the page throw, and the scripts
// of many apps stop on it. They are kept in memory, for as long as the frame lives
const STORAGE_SHIM = `<script>(function () {
  function mem() { var d = {}; return { getItem: function (k) { return Object.prototype.hasOwnProperty.call(d, k) ? d[k] : null; }, setItem: function (k, v) { d[k] = String(v); }, removeItem: function (k) { delete d[k]; }, clear: function () { d = {}; }, key: function (i) { return Object.keys(d)[i] || null; }, get length() { return Object.keys(d).length; } }; }
  ['localStorage', 'sessionStorage'].forEach(function (n) { try { window[n].length; } catch (e) { try { Object.defineProperty(window, n, { value: mem(), configurable: true }); } catch (e2) {} } });
  try { document.cookie; } catch (e) { var jar = {}; try { Object.defineProperty(document, 'cookie', { configurable: true, get: function () { return Object.keys(jar).map(function (k) { return k + '=' + jar[k]; }).join('; '); }, set: function (v) { var p = String(v).split(';')[0], i = p.indexOf('='); if (i > 0) jar[p.substring(0, i).trim()] = p.substring(i + 1).trim(); } }); } catch (e2) {} }
})();</script>`;

// the html of the app with its policy first in its head, then what its scripts expect of a page
function withPolicy(html, meta) {
  const tag = `<meta http-equiv="Content-Security-Policy" content="${cspOf(meta).replace(/"/g, '&quot;')}">${STORAGE_SHIM}`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${tag}`);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${tag}</head>`);
  return `<!doctype html><html><head>${tag}</head><body>${html}</body></html>`;
}

const isRequest = (msg) => msg && msg.method && msg.id !== undefined && msg.id !== null;

// the style of the portal given to the app (the standard variables of MCP Apps, `hostContext.styles.variables`): its
// colors, fonts, radii and shadows, as the theme and the brand of the workspace make them now — an app that uses them
// looks like the portal it runs in
const STYLE = {
  '--color-background-primary': 'surface',
  '--color-background-secondary': 'surface-2',
  '--color-background-tertiary': 'bg',
  '--color-background-inverse': 'ink',
  '--color-background-ghost': 'hover',
  '--color-background-info': 'info-bg',
  '--color-background-danger': 'negative-bg',
  '--color-background-success': 'positive-bg',
  '--color-background-warning': 'warning-bg',
  '--color-text-primary': 'ink',
  '--color-text-secondary': 'muted',
  '--color-text-tertiary': 'faint',
  '--color-text-inverse': 'surface',
  '--color-text-info': 'info-text',
  '--color-text-danger': 'negative-text',
  '--color-text-success': 'positive-text',
  '--color-text-warning': 'warning-text',
  '--color-text-disabled': 'faint',
  '--color-border-primary': 'border-strong',
  '--color-border-secondary': 'border',
  '--color-border-tertiary': 'border',
  '--color-border-info': 'accent-border',
  '--color-border-danger': 'negative',
  '--color-border-success': 'positive',
  '--color-border-warning': 'warning',
  '--color-ring-primary': 'accent',
  '--color-ring-danger': 'negative',
  '--color-ring-success': 'positive',
  '--color-ring-warning': 'warning',
  '--font-sans': 'font',
  '--font-mono': 'mono',
  '--border-radius-sm': 'radius-sm',
  '--border-radius-md': 'radius',
  '--shadow-md': 'shadow',
  '--shadow-lg': 'shadow-lg',
};
function portalStyle() {
  const css = getComputedStyle(document.documentElement);
  const variables = {};
  for (const [name, token] of Object.entries(STYLE)) {
    const v = css.getPropertyValue(`--${token}`).trim();
    if (v) variables[name] = v;
  }
  return { variables };
}

function useTheme() {
  const read = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setTheme(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);
  return theme;
}

export function AppHost({ html, meta, tool, toolInput, toolResult, callTool, readResource, onMessage, onModelContext, maxHeight = 640, title }) {
  const { t, lang } = useI18n();
  const theme = useTheme();
  const frame = useRef(null);
  const ready = useRef(false);
  const latest = useRef({});
  // small at first: an app reports the height of its document, never less than its frame
  const [height, setHeight] = useState(48);
  const [fullscreen, setFullscreen] = useState(false);
  const doc = useMemo(() => withPolicy(html || '', meta), [html, meta]);
  const border = meta?.ui?.prefersBorder !== false;

  latest.current = { tool, toolInput, toolResult, callTool, readResource, onMessage, onModelContext, theme, fullscreen, maxHeight, doc };

  const context = () => ({
    theme: latest.current.theme,
    displayMode: latest.current.fullscreen ? 'fullscreen' : 'inline',
    availableDisplayModes: ['inline', 'fullscreen'],
    containerDimensions: { maxHeight: latest.current.maxHeight },
    locale: lang || navigator.language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    platform: 'web',
    userAgent: 'developer-portal',
    styles: portalStyle(),
    ...(latest.current.tool ? { toolInfo: { tool: latest.current.tool } } : {}),
  });

  const send = (message) => frame.current?.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*');
  const notify = (method, params) => send({ method, params });

  useEffect(() => {
    const reply = (id, result) => send({ id, result });
    const fail = (id, code, message) => send({ id, error: { code, message } });
    const run = (id, promise) =>
      Promise.resolve(promise)
        .then((result) => reply(id, result || {}))
        .catch((e) => fail(id, -32603, e?.message || 'failed'));
    const onMessageEvent = (event) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const msg = event.data;
      // the frame is ready: it is given the app
      if (msg?.type === 'mcp-app:ready') {
        ready.current = false;
        frame.current.contentWindow.postMessage({ type: 'mcp-app:html', html: latest.current.doc }, '*');
        return;
      }
      if (!msg || msg.jsonrpc !== '2.0') return;
      const h = latest.current;
      const params = msg.params || {};
      switch (msg.method) {
        case 'ui/initialize':
          reply(msg.id, {
            protocolVersion: MCP_APPS_PROTOCOL,
            hostInfo: { name: 'developer portal', version: '1.0.0' },
            hostCapabilities: {
              openLinks: {},
              serverTools: h.callTool ? {} : undefined,
              serverResources: h.readResource ? {} : undefined,
              logging: {},
              message: h.onMessage ? {} : undefined,
              updateModelContext: h.onModelContext ? {} : undefined,
            },
            hostContext: context(),
          });
          return;
        case 'ui/notifications/initialized':
          ready.current = true;
          notify('ui/notifications/tool-input', { arguments: h.toolInput || {} });
          if (h.toolResult) notify('ui/notifications/tool-result', h.toolResult);
          return;
        case 'ui/notifications/size-changed':
          if (typeof params.height === 'number') setHeight(Math.max(40, Math.ceil(params.height)));
          return;
        case 'tools/call':
          if (!h.callTool) return fail(msg.id, -32601, 'this host can not call tools here');
          return run(msg.id, h.callTool(params.name, params.arguments || {}));
        case 'resources/read':
          if (!h.readResource) return fail(msg.id, -32601, 'this host can not read resources here');
          return run(msg.id, h.readResource(params.uri));
        case 'ui/open-link':
          if (typeof params.url === 'string' && /^https?:\/\//.test(params.url)) {
            window.open(params.url, '_blank', 'noopener,noreferrer');
            return reply(msg.id, {});
          }
          return fail(msg.id, -32602, 'only http(s) links are opened');
        case 'ui/message':
          if (!h.onMessage) return fail(msg.id, -32601, 'there is no conversation here');
          return run(msg.id, h.onMessage(params));
        case 'ui/update-model-context':
          if (h.onModelContext) h.onModelContext(params);
          return reply(msg.id, {});
        case 'ui/request-display-mode': {
          const mode = params.mode === 'fullscreen' ? 'fullscreen' : 'inline';
          setFullscreen(mode === 'fullscreen');
          return reply(msg.id, { mode });
        }
        case 'notifications/message':
          return;
        case 'ping':
          return reply(msg.id, {});
        default:
          if (isRequest(msg)) fail(msg.id, -32601, `Method not found: ${msg.method}`);
      }
    };
    window.addEventListener('message', onMessageEvent);
    return () => window.removeEventListener('message', onMessageEvent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // what changes once the app runs: its result (by what it holds), the theme, the display mode
  const resultKey = useMemo(() => JSON.stringify(toolResult || null), [toolResult]);
  useEffect(() => {
    if (ready.current && toolResult) notify('ui/notifications/tool-result', toolResult);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultKey]);
  useEffect(() => {
    if (ready.current) notify('ui/notifications/host-context-changed', { theme, displayMode: fullscreen ? 'fullscreen' : 'inline', styles: portalStyle() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, fullscreen]);
  // the app is told it goes away
  useEffect(
    () => () => {
      if (ready.current) notify('ui/resource-teardown', {});
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  return (
    <div className={`pt-app-host${fullscreen ? ' fullscreen' : ''}${border ? ' bordered' : ''}`}>
      {fullscreen && (
        <div className="pt-app-host-bar">
          <strong className="grow">{title || t('app.title')}</strong>
          <button className="btn sm" onClick={() => setFullscreen(false)}>
            <Icon name="x" size={14} /> {t('app.exitFullscreen')}
          </button>
        </div>
      )}
      <iframe
        ref={frame}
        title={title || t('app.title')}
        // scripts and forms, an origin of its own: never the session of the portal
        sandbox="allow-scripts allow-forms"
        src={`${runtime.base}/_mcp-app`}
        style={fullscreen ? undefined : { height: Math.min(height, maxHeight) }}
      />
    </div>
  );
}

// The app of a tool, read from the server the way a host reads it (`resources/read` of its `ui://` uri), shown with
// the input and the result of a call
export function ToolApp({ uri, tool, args, result, callTool, readResource, onMessage, onModelContext }) {
  const { t } = useI18n();
  const [resource, setResource] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    readResource(uri)
      .then((r) => {
        const html = (r?.contents || []).find((c) => typeof c.text === 'string');
        if (!live) return;
        if (!html) setError(new Error(t('app.noHtml', { uri })));
        else setResource(html);
      })
      .catch((e) => live && setError(e));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri]);
  if (error) return <div className="small negative-text">{t('app.unreadable', { uri, error: error.message })}</div>;
  if (!resource) return <div className="faint small">{t('app.loading', { uri })}</div>;
  return (
    <AppHost
      html={resource.text}
      meta={resource._meta}
      title={tool?.title || tool?.name}
      tool={tool}
      toolInput={args}
      toolResult={result}
      callTool={callTool}
      readResource={readResource}
      onMessage={onMessage}
      onModelContext={onModelContext}
    />
  );
}
