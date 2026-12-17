#!/usr/bin/env bun
// The apis of the extensions of the gateway, for the demo (imported by scripts/demo.js), idempotently:
// what a platform team made on the gateway — an AI provider, a tool and the MCP virtual server that
// serves it, a Redis connection — usable in the default workspace, and an api of each type on them,
// published and deployed. Only the types the gateway serves.

const URL = (process.env.APIM_URL || 'http://localhost:9000').replace(/\/$/, '');
const TOKEN = process.env.APIM_TOKEN || 'apim-admin-token';
const OTOROSHI = (process.env.OTOROSHI_DEMO_URL || 'http://localhost:8080').replace(/\/$/, '');
const WS = 'default';

async function call(method, path, body) {
  const res = await fetch(`${URL}/api${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data?.error || ''} ${data?.details?.errors?.map((e) => e.message).join(', ') || ''}`);
  return data;
}
const otoroshi = async (method, path, body) => {
  const res = await fetch(`${OTOROSHI}${path}`, {
    method,
    headers: { host: 'otoroshi-api.oto.tools', authorization: `Basic ${btoa('apim-admin-client:apim-admin-secret')}`, 'content-type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return res.ok ? res.json().catch(() => null) : null;
};

const AI = '/apis/ai-gateway.extensions.cloud-apim.com/v1';
const EB = '/apis/event-brokers.extensions.cloud-apim.com/v1';
const served = Object.fromEntries((await call('GET', '/gateway/api-types')).map((t) => [t.type, t.available === true]));

// an entity of the platform team on the gateway, from the template of its kind
async function entity(path, id, template, patch) {
  if (await otoroshi('GET', `${path}/${id}`)) return false;
  const base = await otoroshi('GET', `${path}/${template}`);
  if (!base) return false;
  await otoroshi('POST', path, { ...base, ...patch(base), id });
  return true;
}

// the fake OpenAI-compatible server of the stack (docker/fake-openai.js): no model, no call outside
const FAKE_OPENAI = process.env.APIM_DEMO_FAKE_OPENAI || 'http://fake-openai:8080/v1';
const usable = [];
if (served.ai) {
  const provider = { name: 'Assistant models', description: 'the models of the assistant, written by the platform team: the fake OpenAI server of the development stack', model: 'fake-gpt' };
  const existing = await otoroshi('GET', `${AI}/providers/demo_assistant_provider`);
  // priced and estimated as the model it stands for: its spend and its footprint are those of a real one
  const AS = { 'costs-tracking-model': 'gpt-4o-mini', 'eco-impacts-model': 'gpt-4o-mini' };
  if (await entity(`${AI}/providers`, 'demo_assistant_provider', '_template', (b) => ({ name: provider.name, description: provider.description, metadata: { ...(b.metadata || {}), ...AS }, connection: { ...b.connection, base_url: FAKE_OPENAI, token: 'not-a-real-key' }, options: { ...b.options, model: provider.model } })))
    console.log('gateway   AI provider Assistant models, on the fake OpenAI server');
  else if (existing && (existing.connection?.base_url !== FAKE_OPENAI || existing.metadata?.['costs-tracking-model'] !== AS['costs-tracking-model'])) {
    await otoroshi('POST', `${AI}/providers/demo_assistant_provider`, { ...existing, description: provider.description, metadata: { ...(existing.metadata || {}), ...AS }, connection: { ...existing.connection, base_url: FAKE_OPENAI }, options: { ...existing.options, model: provider.model } });
    console.log('gateway   AI provider Assistant models, on the fake OpenAI server, priced as gpt-4o-mini');
  }
  usable.push({ type: 'ai-gateway.extensions.cloud-apim.com/providers', id: 'demo_assistant_provider' });
}
if (served.mcp) {
  const forecast = "'inline module';\nexports.tool_call = function(args_str) { const args = JSON.parse(args_str); return JSON.stringify({ city: args.city, forecast: 'sunny', temperature: 21 }); };";
  if (await entity(`${AI}/tool-functions`, 'demo_tool_forecast', '_template', () => ({ name: 'forecast', description: 'the weather forecast of a city', parameters: { city: { type: 'string', description: 'the city' } }, required: ['city'], backend: { kind: 'QuickJs', options: { jsPath: forecast } } })))
    console.log('gateway   tool function forecast');
  if (await entity(`${AI}/mcp-virtual-servers`, 'demo_platform_tools', '_template', (b) => ({ name: 'Platform tools', description: 'the tools of the platform team', config: { ...(b.config || {}), refs: ['demo_tool_forecast'], emit_audit_events: true } })))
    console.log('gateway   MCP virtual server Platform tools');
  // the forecast shown in an app (MCP Apps): a card of the weather of the city, which calls the tool again to refresh
  // itself and tells the model what it shows — the hosts of MCP Apps (the chat of the portal) show it, in their style
  // (the standard variables of MCP Apps, its own colors otherwise)
  const card = `<!doctype html><html><head><meta charset="utf-8"><title>Forecast</title><style>
body { margin: 0; font-family: var(--font-sans, system-ui, sans-serif); color: var(--color-text-primary, #0b1220); }
:root[data-theme='dark'] body { color: var(--color-text-primary, #e8ebf0); }
.card { display: flex; align-items: center; gap: 16px; padding: 14px 16px; }
.icon { font-size: 40px; line-height: 1; }
.city { font-weight: 600; font-size: 16px; }
.temp { font-size: 26px; font-weight: 700; }
.sky { color: var(--color-text-secondary, #5b6472); font-size: 13px; text-transform: capitalize; }
button { margin-left: auto; font: inherit; font-size: 13px; padding: 4px 10px; border-radius: var(--border-radius-sm, 6px); border: 1px solid var(--color-border-primary, #8b8f97); background: transparent; color: inherit; cursor: pointer; }
button:hover { background: var(--color-background-ghost, rgba(127, 127, 127, 0.1)); }
</style></head><body>
<div class="card"><div class="icon" id="icon">⛅</div><div><div class="city" id="city">…</div><div class="temp" id="temp"></div><div class="sky" id="sky"></div></div><button id="again">Refresh</button></div>
<script src="mcp-app-bridge.js"></script>
<script>
var ICONS = { sunny: '☀️', cloudy: '☁️', rainy: '🌧️' };
function show(r) {
  var d = mcpApp.structured(r) || {};
  document.getElementById('city').textContent = d.city || '—';
  document.getElementById('temp').textContent = d.temperature != null ? d.temperature + ' °C' : '';
  document.getElementById('sky').textContent = d.forecast || '';
  document.getElementById('icon').textContent = ICONS[d.forecast] || '⛅';
  mcpApp.updateModelContext('The forecast card shows ' + (d.city || '') + ': ' + (d.forecast || '') + ', ' + d.temperature + ' °C');
}
mcpApp.onToolResult(show);
document.getElementById('again').onclick = function () { var d = mcpApp.structured() || {}; mcpApp.callTool('forecast', { city: d.city || 'Lyon' }).then(show); };
</script></body></html>`;
  const forecastApp = { name: 'Forecast card', description: 'the forecast of a city, as a card', uri: 'ui://platform-tools/forecast', entry: 'index.html', files: { 'index.html': card } };
  if (await entity(`${AI}/mcp-apps`, 'demo_forecast_app', '_template', () => forecastApp)) console.log('gateway   MCP app Forecast card');
  else {
    // an older card: the one of this version
    const had = await otoroshi('GET', `${AI}/mcp-apps/demo_forecast_app`);
    if (had && had.files?.['index.html'] !== card) {
      await otoroshi('PUT', `${AI}/mcp-apps/demo_forecast_app`, { ...had, ...forecastApp });
      console.log('gateway   MCP app Forecast card updated');
    }
  }
  // the server speaks the stateless revision of MCP (2026-07-28) — and the earlier ones, on the same endpoint
  const tools = await otoroshi('GET', `${AI}/mcp-virtual-servers/demo_platform_tools`);
  if (tools && (!(tools.config?.app_bindings || []).length || tools.config?.protocol_version !== '2026-07-28')) {
    await otoroshi('PUT', `${AI}/mcp-virtual-servers/demo_platform_tools`, {
      ...tools,
      config: { ...tools.config, protocol_version: '2026-07-28', app_bindings: (tools.config?.app_bindings || []).length ? tools.config.app_bindings : [{ app_ref: 'demo_forecast_app', tools: ['forecast'] }] },
    });
    console.log('gateway   Platform tools in MCP 2026-07-28, its forecast shown in its app');
  }
  usable.push({ type: 'ai-gateway.extensions.cloud-apim.com/mcp-virtual-servers', id: 'demo_platform_tools' });
}
if (served.events) {
  if (await entity(`${EB}/event-broker-connections`, 'demo_redis', '_template?broker=redis', (b) => ({ name: 'Shop Redis', description: 'the Redis of the shop', settings: { ...b.settings, uri: 'redis://redis:6379', mode: 'streams' } })))
    console.log('gateway   broker connection Shop Redis');
  usable.push({ type: 'event-brokers.extensions.cloud-apim.com/event-broker-connections', id: 'demo_redis' });
}
if (usable.length) {
  const now = await call('GET', `/workspaces/${WS}/gateway-entities`);
  const missing = usable.filter((u) => !now.usable.some((x) => x.type === u.type && x.id === u.id));
  if (missing.length) {
    const items = now.usable.filter((u) => u.scope === 'workspace').map((u) => ({ type: u.type, id: u.id }));
    await call('PUT', `/workspaces/${WS}/gateway-entities`, { items: [...items, ...missing] });
    console.log(`default   ${missing.length} entities of the platform team usable by its apis`);
  }
}

// an api of a type on them: its backend, a plan of API keys, published and deployed
async function typedApi(type, { name, description, domain, contextPath, backend, tags }) {
  const all = await call('GET', `/workspaces/${WS}/apis?type=${type}`);
  if (all.some((a) => a.name === name)) return;
  const created = await call('POST', `/workspaces/${WS}/apis`, { name, description, type, domain, contextPath, tags, withDefaultPlan: true });
  const { draft } = await call('GET', `/workspaces/${WS}/apis/${created.id}`);
  draft.backends[0] = { ...draft.backends[0], name: 'platform', [type]: { ...draft.backends[0][type], ...backend } };
  await call('PUT', `/workspaces/${WS}/apis/${created.id}/draft`, draft);
  await call('POST', `/workspaces/${WS}/apis/${created.id}/publish`, { comment: 'on the gateway of the platform team', deploy: true });
  console.log(`default   ${name}, an api of the type ${type}, deployed`);
}
if (served.ai)
  await typedApi('ai', { name: 'Assistant', description: 'An OpenAI-compatible API: chat, completions, models — the models of the platform', domain: 'assistant.oto.tools', contextPath: '/v1', tags: ['ai'], backend: { providers: ['demo_assistant_provider'] } });
if (served.mcp)
  await typedApi('mcp', { name: 'Platform tools', description: 'The tools of the platform, for your agents: an MCP server', domain: 'tools.oto.tools', contextPath: '/', tags: ['mcp'], backend: { server: 'demo_platform_tools' } });
if (served.events)
  await typedApi('events', {
    name: 'Shop events',
    description: 'The orders of the shop as they happen: publish, consume, stream',
    domain: 'events.oto.tools',
    contextPath: '/v1',
    tags: ['events'],
    backend: { channels: [{ name: 'orders', description: 'the orders of the shop', enabled: true, operations: ['publish', 'subscribe'], connection: 'demo_redis', options: { stream: 'shop-orders' }, allowedTopics: [] }] },
  });

// the LLM of the chat of Platform tools, to try the MCP server with its tools on the portal: the fake OpenAI server
const ws = await call('GET', `/workspaces/${WS}`);
if (served.mcp) {
  const tools = (await call('GET', `/workspaces/${WS}/apis?type=mcp`)).find((x) => x.name === 'Platform tools');
  if (tools && !(await call('GET', `/workspaces/${WS}/apis/${tools.id}/testers`)).chat) {
    await call('PUT', `/workspaces/${WS}/apis/${tools.id}/testers`, { chat: { url: FAKE_OPENAI, model: 'fake-gpt', apiKey: 'not-a-real-key' } });
    console.log('default   the chat of Platform tools on the fake OpenAI server');
  }
}

// the portal shows its consumers what their AI calls cost (hidden unless a workspace says so)
if (served.ai && ws.portal?.aiSpend === undefined) {
  await call('PUT', `/workspaces/${WS}`, { portal: { aiSpend: true } });
  console.log('default   the portal shows the consumers the spend of their AI calls');
}

// the plan of the AI API gives each subscription an AI budget: tokens a day, and top-ups
if (served.ai) {
  const assistant = (await call('GET', `/workspaces/${WS}/apis?type=ai`)).find((a) => a.name === 'Assistant');
  if (assistant) {
    const { draft } = await call('GET', `/workspaces/${WS}/apis/${assistant.id}`);
    // two top-ups of 2000 tokens a day, given from the panel of a subscription
    if (draft.plans[0] && (draft.plans[0].aiBudget?.mode !== 'described' || !draft.plans[0].aiBudget?.topUps?.max)) {
      draft.plans[0] = { ...draft.plans[0], aiBudget: { mode: 'described', tokens: 5000, period: 'day', action: 'block', topUps: { max: 2, tokens: 2000 } } };
      await call('PUT', `/workspaces/${WS}/apis/${assistant.id}/draft`, draft);
      await call('POST', `/workspaces/${WS}/apis/${assistant.id}/publish`, { comment: 'an AI budget for each subscription, and its top-ups', deploy: true });
      console.log('default   Assistant: 5000 tokens a day for each subscription, two top-ups of 2000');
    }
  }
}

// the list of the models of the AI API is public: a client discovers them before it subscribes
if (served.ai) {
  const assistant = (await call('GET', `/workspaces/${WS}/apis?type=ai`)).find((a) => a.name === 'Assistant');
  if (assistant) {
    const { draft } = await call('GET', `/workspaces/${WS}/apis/${assistant.id}`);
    if (draft.resources[0] && !(draft.resources[0].publicEndpoints || []).includes('GET /models')) {
      draft.resources[0] = { ...draft.resources[0], publicEndpoints: [...(draft.resources[0].publicEndpoints || []), 'GET /models'] };
      await call('PUT', `/workspaces/${WS}/apis/${assistant.id}/draft`, draft);
      await call('POST', `/workspaces/${WS}/apis/${assistant.id}/publish`, { comment: 'the list of the models, public', deploy: true });
      console.log('default   Assistant: GET /models public');
    }
  }
}

// the plans of the MCP server and of the event broker proxy count what goes through, each subscription
// apart — when the extensions of the gateway have the plugins that count them
const plugins = new Set(((await call('GET', '/gateway/plugins').catch(() => [])) || []).map((p) => p.id));
for (const [type, name, plugin, quota, said] of [
  ['mcp', 'Platform tools', 'cp:otoroshi_plugins.com.cloud.apim.otoroshi.extensions.aigateway.plugins.McpToolsQuota', { toolsQuota: { perMinute: 60, perDay: 2000, perMonth: null } }, '60 tool calls a minute, 2000 a day'],
  ['events', 'Shop events', 'cp:otoroshi_plugins.com.cloud.apim.otoroshi.extensions.eventbrokers.plugins.EventBrokersQuota', { eventsQuota: { published: { perMinute: null, perDay: 5000, perMonth: null }, consumed: { perMinute: null, perDay: 20000, perMonth: null } } }, '5000 events published a day, 20000 consumed'],
]) {
  if (!served[type] || !plugins.has(plugin)) continue;
  const a = (await call('GET', `/workspaces/${WS}/apis?type=${type}`)).find((x) => x.name === name);
  if (!a) continue;
  const { draft } = await call('GET', `/workspaces/${WS}/apis/${a.id}`);
  const key = Object.keys(quota)[0];
  // a quota is set when one of its windows says a number
  const set = (q) => !!q && Object.values(q).some((v) => (v && typeof v === 'object' ? set(v) : Number(v) > 0));
  if (!draft.plans[0] || set(draft.plans[0][key])) continue;
  draft.plans[0] = { ...draft.plans[0], ...quota };
  await call('PUT', `/workspaces/${WS}/apis/${a.id}/draft`, draft);
  await call('POST', `/workspaces/${WS}/apis/${a.id}/publish`, { comment: 'quotas for each subscription', deploy: true });
  console.log(`default   ${name}: ${said}, for each subscription`);
}

// the MCP descriptor of Platform tools: what its server lists, kept with the version — the reference of the portal
// shows its tools without calling the server. Listed by the deployed server, with a subscription to it
if (served.mcp) {
  const a = (await call('GET', `/workspaces/${WS}/apis?type=mcp`)).find((x) => x.name === 'Platform tools');
  const { draft } = a ? await call('GET', `/workspaces/${WS}/apis/${a.id}`) : {};
  const sub = a && !draft?.mcpDescriptor?.content?.trim() ? ((await call('GET', `/workspaces/${WS}/subscriptions?api=${a.id}&status=active`)) || [])[0] : null;
  if (sub) {
    const r = await call('POST', `/workspaces/${WS}/apis/${a.id}/design/mcp-descriptor`, { from_server: true, subscription_id: sub.id }).catch((e) => ({ error: e.message }));
    if (r.summary) {
      await call('POST', `/workspaces/${WS}/apis/${a.id}/publish`, { comment: 'its MCP descriptor, for the reference of the portal', deploy: true });
      console.log(`default   Platform tools: its MCP descriptor (${r.summary.tools} tools, ${r.summary.resources} resources)`);
    } else console.log(`default   Platform tools: no MCP descriptor (${r.error})`);
  }
}

// the events of Shop events: the AsyncAPI of the stream of its broker, as the team that writes it keeps it — its
// server and its address are the broker's, which the portal does not show: only its messages are read, the channel
// of the gateway that reads the stream matched by its topic
if (served.events) {
  const a = (await call('GET', `/workspaces/${WS}/apis?type=events`)).find((x) => x.name === 'Shop events');
  const { draft } = a ? await call('GET', `/workspaces/${WS}/apis/${a.id}`) : {};
  if (draft && !draft.asyncapi?.content?.trim()) {
    draft.asyncapi = {
      format: 'yaml',
      override: false,
      content: `asyncapi: 3.0.0
info:
  title: Shop orders
  version: 1.2.0
  description: The life of an order of the shop, from its creation to its delivery.
servers:
  redis:
    host: redis.internal:6379
    protocol: redis
channels:
  shopOrders:
    address: shop-orders
    messages:
      orderCreated:
        $ref: '#/components/messages/orderCreated'
      orderShipped:
        $ref: '#/components/messages/orderShipped'
components:
  messages:
    orderCreated:
      name: order.created
      title: An order was made
      summary: A customer confirmed their cart.
      contentType: application/json
      payload:
        $ref: '#/components/schemas/order'
      examples:
        - name: two books
          payload: { order: 42, customer: carol, lines: [{ sku: BK-7, quantity: 2, price: 12.5 }], total: 25 }
    orderShipped:
      name: order.shipped
      title: An order left the warehouse
      summary: Its parcel is with the carrier.
      contentType: application/json
      payload:
        type: object
        required: [order, carrier]
        properties:
          order: { type: integer, description: the number of the order }
          carrier: { type: string, enum: [colissimo, dhl, ups] }
          tracking: { type: string, description: the tracking number of the parcel }
  schemas:
    order:
      type: object
      required: [order, customer, lines, total]
      properties:
        order: { type: integer, description: the number of the order }
        customer: { type: string, description: who ordered }
        lines:
          type: array
          items:
            type: object
            properties:
              sku: { type: string }
              quantity: { type: integer, minimum: 1 }
              price: { type: number, description: in euros }
        total: { type: number, description: in euros }
`,
    };
    await call('PUT', `/workspaces/${WS}/apis/${a.id}/draft`, draft);
    await call('POST', `/workspaces/${WS}/apis/${a.id}/publish`, { comment: 'the events of its channels', deploy: true });
    console.log('default   Shop events: the events of its channel orders (order.created, order.shipped)');
  }
}

// a partner whose contract says more than its plan: Carol's subscription to the AI API has its own access (the
// models it uses) and its own AI budget — what the console and the portal show of a subscription of its own
if (served.ai) {
  const a = (await call('GET', `/workspaces/${WS}/apis?type=ai`)).find((x) => x.name === 'Assistant');
  const subs = a ? (await call('GET', `/workspaces/${WS}/subscriptions?api=${a.id}`)) || [] : [];
  const carol = subs.find((s) => s.application_name === 'Carol shop' && s.status === 'active');
  if (carol && !Object.keys(carol.overrides || {}).length) {
    await call('PUT', `/workspaces/${WS}/subscriptions/${carol.id}/overrides`, {
      access: { models: { mode: 'selected', selected: ['fake-gpt'] } },
      aiBudget: { tokens: 20000, usd: 5, period: 'day', action: 'block' },
    });
    console.log('default   Assistant: Carol shop with its own models and AI budget');
  }
}
