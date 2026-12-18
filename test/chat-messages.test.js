// What the chat of an MCP server sends its LLM: the conversation and the tools as chat completions take them —
// never what a model reasoned, whatever form its reasoning came back in.

import { describe, test, expect } from 'bun:test';
import { chatMessages, chatTools } from '../server/domain/chat-messages.js';

describe('the conversation sent to the LLM of a chat', () => {
  test('what a model reasoned is not sent back: no reasoning field, no thinking part', () => {
    const out = chatMessages([
      { role: 'system', content: 'You have tools.' },
      { role: 'user', content: 'salut' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'reasoning', text: 'let me see' }, { type: 'text', text: 'Salut !' }], reasoning_content: 'hmm', reasoning: { effort: 'high' }, thinking: 'hmm', refusal: null },
      { role: 'user', content: 'tu peux vérifier ?' },
      {
        role: 'assistant',
        content: null,
        reasoning_content: 'I should call the tool',
        tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'wasm___get_public_holidays', arguments: '{"year":"2027","country_code":"FR"}' }, extra: 1 }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '[]' },
      { role: 'robot', content: 'not a role' },
    ]);
    expect(out).toEqual([
      { role: 'system', content: 'You have tools.' },
      { role: 'user', content: 'salut' },
      { role: 'assistant', content: 'Salut !' },
      { role: 'user', content: 'tu peux vérifier ?' },
      { role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'wasm___get_public_holidays', arguments: '{"year":"2027","country_code":"FR"}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: '[]' },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/reason|thinking|hmm/);
  });

  test('a content of images keeps its parts; arguments given as an object are a JSON text', () => {
    expect(chatMessages([{ role: 'user', content: [{ type: 'text', text: 'this?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }])[0].content).toHaveLength(2);
    expect(chatMessages([{ role: 'assistant', tool_calls: [{ id: 'c', function: { name: 'f', arguments: { a: 1 } } }] }])[0].tool_calls[0].function.arguments).toBe('{"a":1}');
  });

  test('the tools, as functions — not strict', () => {
    expect(chatTools([{ type: 'function', function: { name: 'get_weather', description: 'The weather', parameters: { type: 'object', properties: { latitude: { type: 'string' } } } } }, { nope: true }])).toEqual([
      { type: 'function', function: { name: 'get_weather', description: 'The weather', strict: false, parameters: { type: 'object', properties: { latitude: { type: 'string' } } } } },
    ]);
  });
});
