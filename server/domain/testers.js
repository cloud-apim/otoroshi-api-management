// The testers of an API on the portal, set on the API itself (its group Portal › Testers): the LLM the chat of
// an MCP server talks to, and the test key of the API — a key of the gateway its team gives, with the limits it
// gave it, which the testers of the portal send for whoever tries without a subscription, never shown. Live
// like its place in the catalogue — no snapshot —, its secrets sealed at rest and never handed back; nothing of
// it reaches the gateway.
//
// The test key is made from here: a plan chosen, its request form filled, the product subscribes the application
// of the API kept for it (one per API, in the team of the API) and the testers reference that subscription — its
// rotation, its suspension, its closing apply by themselves; removed or replaced, the subscription is closed. A
// key from elsewhere is still given by hand (its client id and secret, sealed).

import { db } from '../db/index.js';
import { badRequest } from '../http/router.js';
import { audit } from './audit.js';
import { normalizeDraft } from './model.js';
import { open, seal } from './secrets.js';
import * as subscriptions from './subscriptions.js';

const masked = (sealed) => {
  const v = sealed ? open(sealed) : '';
  return v ? `${v.slice(0, 3)}••••••••` : '';
};
// a masked value sent back by the console keeps the stored secret
const kept = (input, stored) => (input && !String(input).includes('••') ? seal(String(input)) : stored || '');

// The LLM of the chat of an MCP server: an OpenAI-compatible endpoint — its base url, its model, its key, which
// only the product sends. None: the portal offers no chat for this server
function chatOf(input, stored) {
  if (!input || !String(input.url || '').trim()) return undefined;
  let u;
  try {
    u = new URL(String(input.url).trim());
  } catch {
    throw badRequest('the url of the LLM of the chat is not an url: the base url of an OpenAI-compatible API, https://…/v1');
  }
  if (!['http:', 'https:'].includes(u.protocol)) throw badRequest('the LLM of the chat is called over http or https');
  return { url: u.href.replace(/\/$/, ''), model: String(input.model || '').trim(), apiKey: kept(input.apiKey, stored?.apiKey) };
}

// the test key, for anyone who sees the API — visitors without an account too — or for the people signed in
export const AUDIENCES = ['everyone', 'signed_in'];
// what a tester of the portal names it with, instead of a subscription
export const TEST_KEY = 'test-key';

function testKeyOf(input, stored) {
  // the key the product made keeps its subscription; only who may use it changes here
  if (input && stored?.subscription_id && !input.client_id) {
    const audience = input.audience || stored.audience || 'everyone';
    if (!AUDIENCES.includes(audience)) throw badRequest(`the test key is for ${AUDIENCES.join(' or ')}`);
    return { subscription_id: stored.subscription_id, audience };
  }
  if (!input || !String(input.client_id || '').trim()) return undefined;
  const audience = input.audience || stored?.audience || 'everyone';
  if (!AUDIENCES.includes(audience)) throw badRequest(`the test key is for ${AUDIENCES.join(' or ')}`);
  const clientId = String(input.client_id).trim();
  // a new client id takes its own secret; the same one keeps the stored secret when none is given
  const secret = kept(input.client_secret, stored?.client_id === clientId ? stored?.client_secret : '');
  if (!secret) throw badRequest('the test key needs its client secret');
  return { client_id: clientId, client_secret: secret, audience };
}

const typeOf = (api) => normalizeDraft(api.draft).type;

// the subscription a test key the product made references, with its application and the key it calls with
async function keySubscription(id) {
  const [s] = await db`select s.id, s.status, s.plan_id, s.request->>'plan_name' as plan_name, s.application_id, a.name as application_name
    from subscriptions s join applications a on a.id = s.application_id where s.id = ${id}`;
  if (!s) return null;
  const cred = (await subscriptions.credentialsOf(s.id)).find((c) => c.status === 'active') || null;
  return { ...s, credential: cred };
}

// what the console reads: the secrets masked; a key the product made, by its subscription
export async function testersOf(api) {
  const t = api.testers || {};
  let key = null;
  if (t.test_key?.subscription_id) {
    const s = await keySubscription(t.test_key.subscription_id);
    key = { subscription_id: t.test_key.subscription_id, audience: t.test_key.audience, status: s?.status || 'deleted', plan_id: s?.plan_id || null, plan_name: s?.plan_name || null, application_id: s?.application_id || null, application_name: s?.application_name || null, client_id: s?.credential?.client_id || null };
  } else if (t.test_key) key = { client_id: t.test_key.client_id, client_secret: masked(t.test_key.client_secret), audience: t.test_key.audience };
  return {
    type: typeOf(api),
    chat: t.chat ? { url: t.chat.url, model: t.chat.model || '', apiKey: masked(t.chat.apiKey) } : null,
    test_key: key,
  };
}

const audienceAllows = (k, ctx) => k.audience !== 'signed_in' || !!(ctx.user && ctx.role);

// the test key opened, for the reader allowed: what the portal sends to the gateway in their name — the active
// key of its subscription when the product made it
export async function testKeyFor(api, ctx) {
  const k = api.testers?.test_key;
  if (!k || !audienceAllows(k, ctx)) return null;
  if (k.subscription_id) {
    const s = await keySubscription(k.subscription_id);
    if (s?.status !== 'active' || !s.credential) return null;
    return { client_id: s.credential.client_id, client_secret: s.credential.client_secret };
  }
  return { client_id: k.client_id, client_secret: open(k.client_secret) };
}

// whether the test key of an API is offered to the reader of the portal
export const offersTestKey = async (api, ctx) => !!(await testKeyFor(api, ctx));

// a key the product made, no longer the test key: its subscription closed — the gateway revokes it
async function closeKeySubscription(ctx, key) {
  if (!key?.subscription_id) return;
  const [sub] = await db`select * from subscriptions where id = ${key.subscription_id}`;
  if (sub && subscriptions.OPEN_STATUSES.includes(sub.status)) await subscriptions.closeSubscription(ctx, sub);
}

// The test key made by the product: the application of the API kept for it — one per API, in its team, made the
// first time —, subscribed to the plan chosen (its validation skipped, offered), its request form filled with
// what is given; the previous key the product made closed
export async function makeTestKey(ctx, api, { plan_id, metadata = {}, audience = 'everyone' } = {}) {
  if (!AUDIENCES.includes(audience)) throw badRequest(`the test key is for ${AUDIENCES.join(' or ')}`);
  if (!api.team_id) throw badRequest('give the API a team first: the application of its test key is one of its team');
  const was = api.testers || {};
  let [app] = was.key_application ? await db`select * from applications where id = ${was.key_application} and team_id = ${api.team_id}` : [];
  if (!app) {
    const name = `${api.name} ${api.version} — test key`;
    [app] = await db`select * from applications where team_id = ${api.team_id} and lower(name) = lower(${name})`;
    if (!app) {
      const { createApplication } = await import('./applications.js');
      app = await createApplication(ctx, api.workspace_id, { name, team_id: api.team_id, description: `the test key of ${api.name} ${api.version}, sent by the testers of the portal` });
    }
  }
  // the previous one first: an application has one open subscription to a plan
  if (was.test_key?.subscription_id) await closeKeySubscription(ctx, was.test_key);
  const sub = await subscriptions.requestSubscription(ctx, api.workspace_id, { api_id: api.id, plan_id, application_id: app.id, metadata, grant: { skip_validation: true, payment: 'offered', note: 'the test key of the portal' } });
  const next = { ...was, key_application: app.id, test_key: { subscription_id: sub.id, audience } };
  await db`update apis set testers = ${next}, updated_at = now() where id = ${api.id}`;
  await audit(ctx, { action: 'api.testers', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `${api.name} ${api.version}: a test key made — ${app.name} on plan ${sub.request?.plan_name || plan_id}, for ${audience === 'everyone' ? 'everyone' : 'the people signed in'}`, data: { test_key: { subscription_id: sub.id, audience } } });
  return testersOf({ ...api, testers: next });
}

// the LLM of the chat, its key opened: for the product only
export function chatConf(api) {
  const c = api.testers?.chat;
  return c?.url ? { url: c.url, model: c.model || '', apiKey: c.apiKey ? open(c.apiKey) : '' } : null;
}

// set as a whole; `chat: null` removes it. The chat is the one of an MCP server
export async function setTesters(ctx, api, input = {}) {
  const was = api.testers || {};
  const next = { ...was };
  if ('chat' in input) {
    const chat = chatOf(input.chat, was.chat);
    if (chat && typeOf(api) !== 'mcp') throw badRequest('the chat of the portal is the one of an MCP server: this api is not one');
    if (chat) next.chat = chat;
    else delete next.chat;
  }
  if ('test_key' in input) {
    const key = testKeyOf(input.test_key, was.test_key);
    if (key) next.test_key = key;
    else delete next.test_key;
    // a key the product made, removed or replaced by one given by hand: its subscription closed
    if (was.test_key?.subscription_id && next.test_key?.subscription_id !== was.test_key.subscription_id) await closeKeySubscription(ctx, was.test_key);
  }
  await db`update apis set testers = ${next}, updated_at = now() where id = ${api.id}`;
  const said = [];
  if ('chat' in input) said.push(next.chat ? `the LLM of its chat ${next.chat.url}${next.chat.model ? ` (${next.chat.model})` : ''}` : 'no LLM for its chat');
  if ('test_key' in input) said.push(next.test_key ? `the test key ${next.test_key.client_id || `of ${next.test_key.subscription_id}`}, for ${next.test_key.audience === 'everyone' ? 'everyone' : 'the people signed in'}` : 'no test key');
  await audit(ctx, { action: 'api.testers', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `${api.name} ${api.version}: ${said.join(', ') || 'its testers saved'}`, data: { chat: next.chat ? { url: next.chat.url, model: next.chat.model } : null, test_key: next.test_key ? { client_id: next.test_key.client_id || null, subscription_id: next.test_key.subscription_id || null, audience: next.test_key.audience } : null } });
  return testersOf({ ...api, testers: next });
}
