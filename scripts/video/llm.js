#!/usr/bin/env bun
// Puts a real OpenAI-compatible model behind the chats of the demo, for the videos — the fake server of the
// stack only repeats what it is told. It changes three things of the default workspace:
//  - the AI provider of the API Assistant, on the gateway: its endpoint, its key, its default model;
//  - the models of Carol's own subscription to Assistant (the model given, instead of fake-gpt);
//  - the LLM of the chat of the MCP server Platform tools (Portal › Testers).
// The key is read from the environment and never printed.
//
//   OPENAI_API_KEY=… bun scripts/video/llm.js [--model gpt-4o-mini] [--url https://api.openai.com/v1]
//   bun scripts/video/llm.js --restore       (back on the fake OpenAI server of the stack)
//
// env: APIM_URL (http://localhost:9000), APIM_TOKEN (apim-admin-token), OTOROSHI_DEMO_URL (http://localhost:8080)

const URL = (process.env.APIM_URL || 'http://localhost:9000').replace(/\/$/, '');
const TOKEN = process.env.APIM_TOKEN || 'apim-admin-token';
const OTOROSHI = (process.env.OTOROSHI_DEMO_URL || 'http://localhost:8080').replace(/\/$/, '');
const AI = '/apis/ai-gateway.extensions.cloud-apim.com/v1';
const FAKE = { url: 'http://fake-openai:8080/v1', model: 'fake-gpt', key: 'not-a-real-key' };

const args = process.argv.slice(2);
const flag = (name, otherwise) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : otherwise;
};
const restore = args.includes('--restore');
const target = restore ? FAKE : { url: flag('url', 'https://api.openai.com/v1'), model: flag('model', 'gpt-4o-mini'), key: process.env.OPENAI_API_KEY };
if (!target.key) {
  console.error('OPENAI_API_KEY is not set (or use --restore)');
  process.exit(1);
}

async function call(method, path, body) {
  const res = await fetch(`${URL}/api${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data?.error || ''}`);
  return data;
}
async function otoroshi(method, path, body) {
  const res = await fetch(`${OTOROSHI}${path}`, {
    method,
    headers: { host: 'otoroshi-api.oto.tools', authorization: `Basic ${btoa('apim-admin-client:apim-admin-secret')}`, 'content-type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status}`);
  return res.json().catch(() => null);
}

// the provider of Assistant
const provider = await otoroshi('GET', `${AI}/providers/demo_assistant_provider`);
await otoroshi('PUT', `${AI}/providers/demo_assistant_provider`, { ...provider, connection: { ...provider.connection, base_url: target.url, token: target.key }, options: { ...provider.options, model: target.model } });
console.log(`provider Assistant models  -> ${target.url}, ${target.model}`);

// Carol's subscription to Assistant: its own models
const ws = '/workspaces/default';
const assistant = (await call('GET', `${ws}/apis?type=ai`)).find((a) => a.name === 'Assistant');
const carol = ((await call('GET', `${ws}/subscriptions?api=${assistant.id}`)) || []).find((s) => s.application_name === 'Carol shop' && s.status === 'active');
if (carol?.overrides?.access?.models) {
  await call('PUT', `${ws}/subscriptions/${carol.id}/overrides`, { ...carol.overrides, access: { ...carol.overrides.access, models: { ...carol.overrides.access.models, selected: [target.model] } } });
  console.log(`Carol shop on Assistant    -> ${target.model}`);
}

// the chat of Platform tools
const tools = (await call('GET', `${ws}/apis?type=mcp`)).find((a) => a.name === 'Platform tools');
await call('PUT', `${ws}/apis/${tools.id}/testers`, { chat: { url: target.url, model: target.model, apiKey: target.key } });
console.log(`chat of Platform tools     -> ${target.url}, ${target.model}`);
