// What the chat of an MCP server sends its LLM (portal-api.js, POST …/playground/chat): the conversation and the
// tools, as chat completions take them — nothing of what a model reasoned. A model's reasoning (`reasoning`,
// `reasoning_content`, `thinking`, parts of a content of those kinds) is never sent back, and no reasoning setting
// is forwarded: some models refuse function tools on chat completions as soon as a reasoning effort is asked.

const MESSAGE_KEYS = ['role', 'content', 'name', 'tool_calls', 'tool_call_id'];
const ROLES = ['system', 'developer', 'user', 'assistant', 'tool'];
// the parts of a content a model reads: what a person or a tool said — not what a model thought
const PARTS = ['text', 'image_url', 'input_audio', 'file'];

export function chatMessage(m) {
  if (!m || typeof m !== 'object' || !ROLES.includes(m.role)) return null;
  const out = Object.fromEntries(MESSAGE_KEYS.filter((k) => m[k] !== undefined && m[k] !== null).map((k) => [k, m[k]]));
  if (Array.isArray(out.content)) {
    const parts = out.content.filter((p) => p && PARTS.includes(p.type));
    // an answer of text parts alone: its text
    out.content = parts.every((p) => p.type === 'text') ? parts.map((p) => p.text || '').join('') : parts;
  }
  if (m.role === 'assistant' && out.content === undefined) out.content = null;
  if (Array.isArray(out.tool_calls))
    out.tool_calls = out.tool_calls
      .filter((c) => c?.function?.name)
      .map((c) => ({ ...(Number.isInteger(c.index) ? { index: c.index } : {}), id: c.id, type: 'function', function: { name: c.function.name, arguments: typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments ?? {}) } }));
  return out;
}

// the tools of the server, as functions: their name, their description, their parameters — not strict
export function chatTool(t) {
  const f = t?.function || t;
  if (!f?.name) return null;
  return { type: 'function', function: { name: String(f.name), description: String(f.description || ''), strict: false, parameters: f.parameters || { type: 'object', properties: {} } } };
}

export const chatMessages = (list) => (Array.isArray(list) ? list.map(chatMessage).filter(Boolean) : []);
export const chatTools = (list) => (Array.isArray(list) ? list.map(chatTool).filter(Boolean) : []);
