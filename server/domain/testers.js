// The testers of an API on the portal, set on the API itself (its group Portal › Testers): the LLM the chat of
// an MCP server talks to. Live like its place in the catalogue — no snapshot —, its secrets sealed at rest and
// never handed back; nothing of it reaches the gateway.

import { db } from '../db/index.js';
import { badRequest } from '../http/router.js';
import { audit } from './audit.js';
import { normalizeDraft } from './model.js';
import { open, seal } from './secrets.js';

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

const typeOf = (api) => normalizeDraft(api.draft).type;

// what the console reads: the secrets masked
export function testersOf(api) {
  const t = api.testers || {};
  return {
    type: typeOf(api),
    chat: t.chat ? { url: t.chat.url, model: t.chat.model || '', apiKey: masked(t.chat.apiKey) } : null,
  };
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
  await db`update apis set testers = ${next}, updated_at = now() where id = ${api.id}`;
  const said = [];
  if ('chat' in input) said.push(next.chat ? `the LLM of its chat ${next.chat.url}${next.chat.model ? ` (${next.chat.model})` : ''}` : 'no LLM for its chat');
  await audit(ctx, { action: 'api.testers', workspaceId: api.workspace_id, entityKind: 'api', entityId: api.id, summary: `${api.name} ${api.version}: ${said.join(', ') || 'its testers saved'}`, data: { chat: next.chat ? { url: next.chat.url, model: next.chat.model } : null } });
  return testersOf({ ...api, testers: next });
}
