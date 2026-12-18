import React, { useEffect } from 'react';
import { useRouter, Link } from '../shared/router.jsx';
import { Badge, Callout, Icon, Loading, Secret } from '../shared/ui.jsx';
import { AUTH_LABELS, fmtDate, fmtNumber } from '../shared/lib.js';
import { MiniPager, SearchInput } from '../shared/lists.jsx';
import { runtime, usePortal } from './context.jsx';
import { useI18n, usePortalText, windowLabel } from './i18n.jsx';

// the name and the description of an api in the language of the reader: its text in that language, or in the
// default one of the portal, or the one text it has; a subscription names its api the same way
export function useApiText() {
  const { portal } = usePortal();
  const text = usePortalText(portal);
  const name = (a) => text(a?.translations?.name) || a?.name || '';
  const description = (a) => text(a?.translations?.description) || a?.description || '';
  return {
    name,
    description,
    localize: (a) => (a ? { ...a, name: name(a), description: description(a) } : a),
    subName: (s) => text(s?.api_names || s?.api_translations?.name) || s?.api_name || '',
  };
}

// the image of an api, or the first letter of its name
export function ApiIcon({ a, large = false }) {
  const src = a?.image ? (/^https?:\/\//i.test(a.image) ? a.image : `${runtime.base}/${a.image}`) : null;
  return (
    <span className={`pt-api-icon${large ? ' lg' : ''}${src ? ' has-image' : ''}`} aria-hidden="true">
      {src ? <img src={src} alt="" /> : (a?.name || '?').slice(0, 1).toUpperCase()}
    </span>
  );
}

// a page of the members: a person signed in who is not one goes to join the portal first
export function RequireUser({ children }) {
  const { user, person, loading } = usePortal();
  const { navigate, path, search } = useRouter();
  useEffect(() => {
    if (!loading && !user) navigate(`${person ? '/join' : '/signin'}?next=${encodeURIComponent(path + (search || ''))}`, { replace: true });
  }, [loading, user, person]);
  if (!user) return <Loading />;
  return children;
}

export function PageHeader({ title, subtitle, actions, back }) {
  return (
    <div className="pt-page-head">
      {back && (
        <Link to={back.to} className="link small row gap-4" style={{ display: 'inline-flex', marginBottom: 10 }}>
          <Icon name="arrowLeft" size={14} />
          {back.label}
        </Link>
      )}
      <div className="row top wrap gap-16">
        <div className="grow">
          <h1>{title}</h1>
          {subtitle && <p className="muted mt-8" style={{ maxWidth: 720 }}>{subtitle}</p>}
        </div>
        {actions && <div className="row gap-6">{actions}</div>}
      </div>
    </div>
  );
}

// a list inside a card, a column or a menu (useLocalPaging with `local`): its search once it holds
// more than one record (or while a search is on), its pager past one page
export function SmallSearch({ paging, count, placeholder }) {
  if (count < 2 && !paging.q) return null;
  return (
    <div className="row">
      <SearchInput value={paging.q} onChange={paging.setQ} placeholder={placeholder} />
    </div>
  );
}

export function SmallPager({ paging }) {
  return <MiniPager page={paging.page} pages={Math.ceil(paging.total / paging.limit)} onPage={paging.setPage} from={paging.offset + 1} to={Math.min(paging.offset + paging.limit, paging.total)} total={paging.total} />;
}

export function LifecycleBadge({ lifecycle }) {
  const { t } = useI18n();
  if (lifecycle === 'deprecated') return <Badge kind="warning" dot>{t('lifecycle.deprecated')}</Badge>;
  return null;
}

const SUB_KIND = { active: 'positive', pending: 'warning', pending_payment: 'warning', rejected: 'negative', suspended: 'warning', expired: 'warning', closed: '' };

export function SubStatus({ status }) {
  const { t } = useI18n();
  return (
    <Badge kind={SUB_KIND[status] ?? ''} dot>
      {t(`status.${status}`)}
    </Badge>
  );
}

export function authLabel(kind) {
  return AUTH_LABELS[kind] || kind;
}

export function rateLabel(plan, t, lang) {
  if (!plan.rate_limit) return t('plan.unlimited');
  return t('plan.per', { n: fmtNumber(plan.rate_limit.calls), w: windowLabel(plan.rate_limit.window_ms, lang) });
}

// the quotas of tool calls or of events of a plan: a minute, a day, a month
export function windowsLabel(q, t) {
  return [q.per_minute ? t('plan.window.minute', { n: fmtNumber(q.per_minute) }) : null, q.per_day ? t('plan.window.day', { n: fmtNumber(q.per_day) }) : null, q.per_month ? t('plan.window.month', { n: fmtNumber(q.per_month) }) : null]
    .filter(Boolean)
    .join(' · ');
}

// what the keys of a plan, or of a subscription, may use of an API of an extension: one fact a part it
// restricts — its models, its tools, its scopes, its channels and their operations
export function AccessFacts({ access, t }) {
  if (!access || !Object.keys(access).length) return null;
  const names = (v) => (v.selected ? v.selected.join(', ') : [v.include?.length ? t('access.allowed', { list: v.include.join(', ') }) : null, v.exclude?.length ? t('access.blocked', { list: v.exclude.join(', ') }) : null].filter(Boolean).join(' · '));
  const channels = (v) => {
    if (v.rules) return v.rules.join(', ');
    const by = new Map();
    for (const s of v.selected) {
      const [name, op] = s.split(':');
      by.set(name, [...(by.get(name) || []), t(`access.op.${op}`)]);
    }
    return [...by.entries()].map(([name, ops]) => `${name} (${ops.join(', ')})`).join(' · ');
  };
  return (
    <>
      {access.models && (
        <div>
          <dt>{t('access.models')}</dt>
          <dd className="mono small">{names(access.models)}</dd>
        </div>
      )}
      {access.tools && (
        <div>
          <dt>{t('access.tools')}</dt>
          <dd className="mono small">{names(access.tools)}</dd>
        </div>
      )}
      {access.scopes && (
        <div>
          <dt>{t('access.scopes')}</dt>
          <dd className="mono small">{access.scopes.join(', ')}</dd>
        </div>
      )}
      {access.channels && (
        <div>
          <dt>{t('access.channels')}</dt>
          <dd className="small">{channels(access.channels)}</dd>
        </div>
      )}
    </>
  );
}

// what each subscription of a plan of an AI api may spend, over its period
export function aiBudgetLabel(b, t, { own = false } = {}) {
  if (b.mode === 'reference') return t('plan.aiBudget.reference');
  const amounts = [b.tokens ? t('plan.aiBudget.tokens', { n: fmtNumber(b.tokens) }) : null, b.usd ? t('plan.aiBudget.usd', { n: b.usd }) : null].filter(Boolean).join(t('plan.aiBudget.and'));
  // a budget of the subscription's own: its, not each subscription's
  const key = own ? (b.blocking ? 'subs.ownBudget.blocking' : 'subs.ownBudget.soft') : b.blocking ? 'plan.aiBudget.blocking' : 'plan.aiBudget.soft';
  return t(key, { amounts, period: t(`budget.period.${b.period}`) });
}

export function quotaLabel(v, t) {
  return v ? fmtNumber(v) : t('plan.unlimited');
}

// "how to call it" snippets, with the consumer's own credentials when available: the key of an apikey
// plan is sent as its bearer, the client id and secret of an oauth2-local plan as they are
export function snippets({ kind, url, clientId, clientSecret, bearer, method = 'GET' }) {
  const id = clientId || 'YOUR_CLIENT_ID';
  const secret = clientSecret || 'YOUR_CLIENT_SECRET';
  const m = method.toUpperCase();
  switch (kind) {
    case 'apikey': {
      const key = bearer || 'YOUR_API_KEY';
      return {
        curl: `curl -X ${m} '${url}' \\\n  -H 'Authorization: Bearer ${key}'`,
        js: `const res = await fetch('${url}', {\n  method: '${m}',\n  headers: { Authorization: 'Bearer ${key}' },\n});\nconsole.log(await res.json());`,
        python: `import requests\n\nres = requests.${m.toLowerCase()}(\n    '${url}',\n    headers={'Authorization': 'Bearer ${key}'},\n)\nprint(res.json())`,
      };
    }
    case 'oauth2-local':
      return {
        curl: `curl -X ${m} '${url}' \\\n  -u '${id}:${secret}'`,
        js: `const credentials = btoa('${id}:${secret}');\n\nconst res = await fetch('${url}', {\n  method: '${m}',\n  headers: { Authorization: \`Basic \${credentials}\` },\n});\nconsole.log(await res.json());`,
        python: `import requests\n\nres = requests.${m.toLowerCase()}(\n    '${url}',\n    auth=('${id}', '${secret}'),\n)\nprint(res.json())`,
      };
    case 'jwt':
    case 'oauth2-remote':
      return {
        curl: `curl -X ${m} '${url}' \\\n  -H 'Authorization: Bearer YOUR_ACCESS_TOKEN'`,
        js: `const res = await fetch('${url}', {\n  method: '${m}',\n  headers: { Authorization: 'Bearer YOUR_ACCESS_TOKEN' },\n});\nconsole.log(await res.json());`,
        python: `import requests\n\nres = requests.${m.toLowerCase()}(\n    '${url}',\n    headers={'Authorization': 'Bearer YOUR_ACCESS_TOKEN'},\n)\nprint(res.json())`,
      };
    case 'mtls':
      return {
        curl: `curl -X ${m} '${url}' \\\n  --cert client.pem --key client.key`,
        js: `// node.js\nimport https from 'node:https';\nimport fs from 'node:fs';\n\nconst agent = new https.Agent({\n  cert: fs.readFileSync('client.pem'),\n  key: fs.readFileSync('client.key'),\n});\nconst res = await fetch('${url}', { method: '${m}', dispatcher: agent });\nconsole.log(await res.json());`,
        python: `import requests\n\nres = requests.${m.toLowerCase()}(\n    '${url}',\n    cert=('client.pem', 'client.key'),\n)\nprint(res.json())`,
      };
    default:
      return {
        curl: `curl -X ${m} '${url}'`,
        js: `const res = await fetch('${url}', { method: '${m}' });\nconsole.log(await res.json());`,
        python: `import requests\n\nres = requests.${m.toLowerCase()}('${url}')\nprint(res.json())`,
      };
  }
}

// a credential of a subscription: the key of an apikey plan as the one value it is called with — its
// bearer —, its client id and secret folded below; the client id and secret of the others
export function CredentialView({ c, actions }) {
  const { t } = useI18n();
  // the owners of its team keep its secret: its client id alone
  if (c.hidden)
    return (
      <dl className="kv">
        <dt>{t('subs.clientId')}</dt>
        <dd>
          <Secret value={c.client_id} reveal />
        </dd>
      </dl>
    );
  const idAndSecret = (withActions) => (
    <dl className="kv">
      <dt>{t('subs.clientId')}</dt>
      <dd>
        <Secret value={c.client_id} reveal />
      </dd>
      <dt>{t('subs.clientSecret')}</dt>
      <dd className="row gap-6 wrap">
        <Secret value={c.client_secret} />
        {withActions && actions}
      </dd>
    </dl>
  );
  // the secret rotates: the next one beside the current one, until it replaces it
  const next = c.next_secret ? (
    <Callout kind="warning" title={t('subs.nextSecret.title')}>
      <div className="col gap-8">
        <div>{c.rotation_ends_at ? t('subs.nextSecret.until', { date: fmtDate(c.rotation_ends_at) }) : t('subs.nextSecret.soon')}</div>
        <dl className="kv">
          <dt>{t(c.next_bearer ? 'subs.nextApiKey' : 'subs.nextClientSecret')}</dt>
          <dd>
            <Secret value={c.next_bearer || c.next_secret} />
          </dd>
        </dl>
      </div>
    </Callout>
  ) : null;
  if (!c.bearer)
    return next ? (
      <div className="col gap-8">
        {idAndSecret(true)}
        {next}
      </div>
    ) : (
      idAndSecret(true)
    );
  return (
    <div className="col gap-8">
      <dl className="kv">
        <dt>{t('subs.apiKey')}</dt>
        <dd className="row gap-6 wrap">
          <Secret value={c.bearer} />
          {actions}
        </dd>
      </dl>
      {next}
      <div className="faint tiny">{t('subs.apiKey.how')}</div>
      <details className="pt-details">
        <summary>{t('subs.idSecret')}</summary>
        <div className="mt-8">{idAndSecret(false)}</div>
      </details>
    </div>
  );
}

export function Section({ title, children, aside }) {
  return (
    <section className="pt-block">
      {(title || aside) && (
        <div className="row mb-16">
          {title && <h2 className="grow">{title}</h2>}
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

// a term, read: 15 days, 1 year
export const termLabel = (t, term) => (term?.length ? t(`plan.term.${['day', 'month', 'year'].includes(term.unit) ? term.unit : 'month'}${term.length === 1 ? '.one' : ''}`, { n: term.length }) : '');

// the price of a plan as it applies: free, a recurring price, a price per call billed by its usage, or both —
// or, for a plan with a term, a price paid once for it
// the price of a plan as the portal says it: on quote, its label in the language of the reader, or the portal's words
export function planPrice(t, text, plan) {
  if (plan?.quote) return text(plan.quote.label) || t('plan.quote');
  return priceLabel(t, plan?.pricing, plan?.term);
}

export function priceLabel(t, pricing, term) {
  if (!pricing) return t('plan.free');
  if (term?.length) return t('plan.priceTerm', { amount: pricing.amount, currency: pricing.currency, term: termLabel(t, term) });
  const usage = pricing.usage ? t('plan.usage', { amount: pricing.usage.unit_amount, currency: pricing.currency }) : '';
  if (usage && !(Number(pricing.amount) > 0)) return usage;
  const flat = t('plan.price', { amount: pricing.amount, currency: pricing.currency, interval: pricing.interval });
  return usage ? `${flat} + ${usage}` : flat;
}

// how to call an api whose backends are plugins of the gateway: an OpenAI client on its base url, an
// MCP client on its endpoint, the channels of an event broker proxy published and consumed
export function typedSnippets({ type, url, kind, name = 'api', channel = 'events', clientId, clientSecret, bearer }) {
  const auth =
    kind === 'apikey'
      ? `Bearer ${bearer || 'YOUR_API_KEY'}`
      : kind === 'oauth2-local'
        ? `Basic ${typeof btoa === 'function' ? btoa(`${clientId || 'YOUR_CLIENT_ID'}:${clientSecret || 'YOUR_CLIENT_SECRET'}`) : 'BASE64(CLIENT_ID:CLIENT_SECRET)'}`
        : kind === 'keyless' || kind === 'mtls'
          ? null
          : 'Bearer YOUR_ACCESS_TOKEN';
  const token = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
  const h = auth ? ` \\\n  -H 'Authorization: ${auth}'` : '';
  if (type === 'ai')
    return {
      curl: `curl -X POST '${url}/chat/completions'${h} \\\n  -H 'Content-Type: application/json' \\\n  -d '{"messages": [{"role": "user", "content": "Hello!"}]}'`,
      js: `import OpenAI from 'openai';\n\nconst client = new OpenAI({\n  baseURL: '${url}',\n  apiKey: '${token || 'unused'}',${auth && !token ? `\n  defaultHeaders: { Authorization: '${auth}' },` : ''}\n});\n// the models: await client.models.list()\nconst completion = await client.chat.completions.create({\n  model: 'MODEL',\n  messages: [{ role: 'user', content: 'Hello!' }],\n});\nconsole.log(completion.choices[0].message.content);`,
      python: `from openai import OpenAI\n\nclient = OpenAI(\n    base_url='${url}',\n    api_key='${token || 'unused'}',${auth && !token ? `\n    default_headers={'Authorization': '${auth}'},` : ''}\n)\n# the models: client.models.list()\ncompletion = client.chat.completions.create(\n    model='MODEL',\n    messages=[{'role': 'user', 'content': 'Hello!'}],\n)\nprint(completion.choices[0].message.content)`,
    };
  if (type === 'mcp')
    return {
      json: JSON.stringify({ mcpServers: { [name]: { type: 'http', url, ...(auth ? { headers: { Authorization: auth } } : {}) } } }, null, 2),
      cli: `claude mcp add --transport http ${name} '${url}'${auth ? ` \\\n  --header 'Authorization: ${auth}'` : ''}`,
      // the stateless revision of the protocol (2026-07-28): no handshake, what the client is on every request; the
      // initialize handshake of the earlier ones
      curl: `# MCP 2026-07-28, stateless: no handshake — the version, the client and its capabilities on every request\ncurl -X POST '${url}'${h} \\\n  -H 'Content-Type: application/json' \\\n  -H 'Accept: application/json, text/event-stream' \\\n  -H 'MCP-Protocol-Version: 2026-07-28' \\\n  -H 'Mcp-Method: server/discover' \\\n  -d '{"jsonrpc": "2.0", "id": 1, "method": "server/discover", "params": {"_meta": {"io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": {"name": "curl", "version": "1.0.0"}, "io.modelcontextprotocol/clientCapabilities": {}}}}'\n\n# MCP 2025-11-25 and before: the initialize handshake\ncurl -X POST '${url}'${h} \\\n  -H 'Content-Type: application/json' \\\n  -H 'Accept: application/json, text/event-stream' \\\n  -d '{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "curl", "version": "1.0.0"}}}'`,
    };
  const events = `${url}/channels/${channel}/events`;
  return {
    curl: `# publish\ncurl -X POST '${events}'${h} \\\n  -H 'Content-Type: application/json' \\\n  -d '{"hello": "world"}'\n\n# consume, as they come (ndjson; -H 'Accept: text/event-stream' for Server-Sent Events)\ncurl -N '${events}'${h}`,
    js: `const headers = { ${auth ? `Authorization: '${auth}', ` : ''}'Content-Type': 'application/json' };\n\n// publish\nawait fetch('${events}', { method: 'POST', headers, body: JSON.stringify({ hello: 'world' }) });\n\n// consume, as they come: one CloudEvent per line\nconst res = await fetch('${events}', { headers });\nconst reader = res.body.pipeThrough(new TextDecoderStream()).getReader();\nfor (;;) {\n  const { value, done } = await reader.read();\n  if (done) break;\n  console.log(value);\n}`,
    python: `import json, requests\n\nheaders = {${auth ? `'Authorization': '${auth}'` : ''}}\n\n# publish\nrequests.post('${events}', headers=headers, json={'hello': 'world'})\n\n# consume, as they come: one CloudEvent per line\nwith requests.get('${events}', headers=headers, stream=True) as res:\n    for line in res.iter_lines():\n        if line:\n            print(json.loads(line))`,
  };
}
