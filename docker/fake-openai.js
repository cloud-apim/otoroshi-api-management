// A fake OpenAI-compatible server for the development stack (http://fake-openai:8080/v1 in the compose
// network, http://localhost:8091/v1 from the host): the provider of the AI apis of the demo, and the LLM
// of the chat of the portal. No model behind it, and no call outside: it answers deterministically.
//  - a chat completion repeats what it is told; offered tools, it calls the one the message names (the
//    first one otherwise) with arguments taken from the message, then says what the tool answered;
//  - "stream": true answers as server-sent events;
//  - the models, embeddings, moderations and the Responses API answer too.

const PORT = Number(process.env.PORT || 8080);
const MODELS = ['fake-gpt', 'fake-gpt-mini', 'fake-embedding'];

const words = (s) => String(s || '').split(/\s+/).filter(Boolean);
const tokens = (messages) => messages.reduce((n, m) => n + words(typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')).length, 0);
const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => c.text || '').join(' ') : '');
const id = () => `fake-${Math.random().toString(36).slice(2, 10)}`;

// the arguments of a tool, from the message: its last word for a text, 1 for a number, true for a boolean
function argumentsFor(tool, message) {
  const props = tool.function?.parameters?.properties || {};
  const last = words(message.replace(/[?!.,;:]+$/g, '')).at(-1) || 'world';
  return Object.fromEntries(
    Object.entries(props).map(([k, p]) => [k, p.type === 'number' || p.type === 'integer' ? 1 : p.type === 'boolean' ? true : p.type === 'array' ? [last] : p.type === 'object' ? {} : last])
  );
}

function answer(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const last = messages.at(-1) || { role: 'user', content: '' };
  const tools = Array.isArray(body.tools) ? body.tools.filter((t) => t.type === 'function') : [];
  // the results of the tools it asked for: what they said
  if (last.role === 'tool') {
    const results = [];
    for (let i = messages.length - 1; i >= 0 && messages[i].role === 'tool'; i--) results.unshift(messages[i]);
    const asked = [...messages].reverse().find((m) => m.role === 'assistant' && m.tool_calls?.length);
    const said = results.map((r) => {
      const call = asked?.tool_calls?.find((c) => c.id === r.tool_call_id);
      return `${call?.function?.name || 'the tool'} answered: ${textOf(r.content)}`;
    });
    return { role: 'assistant', content: `Here is what I found — ${said.join('; ')}.` };
  }
  const text = textOf(last.content);
  // a tool to call: the one the message names, the first one otherwise
  if (tools.length && last.role === 'user') {
    const lower = text.toLowerCase();
    const named = tools.find((t) => lower.includes(String(t.function?.name || '').toLowerCase())) || tools.find((t) => words(String(t.function?.name || '').replace(/[_-]+/g, ' ')).some((w) => w.length > 3 && lower.includes(w.toLowerCase()))) || tools[0];
    return { role: 'assistant', content: null, tool_calls: [{ id: `call_${id()}`, type: 'function', function: { name: named.function.name, arguments: JSON.stringify(argumentsFor(named, text)) } }] };
  }
  return { role: 'assistant', content: `You said: "${text}". I am ${body.model || 'fake-gpt'}, the fake model of the development stack: I repeat what I am told, and call the tools I am offered.` };
}

function completion(body) {
  const message = answer(body);
  const prompt = tokens(body.messages || []);
  const completion = words(message.content || JSON.stringify(message.tool_calls || '')).length;
  return {
    id: `chatcmpl-${id()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: body.model || 'fake-gpt',
    choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion },
  };
}

// the same completion as server-sent events: its content word by word
function streamed(c) {
  const enc = new TextEncoder();
  const message = c.choices[0].message;
  const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: c.id, object: 'chat.completion.chunk', created: c.created, model: c.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const parts = [chunk({ role: 'assistant' })];
  if (message.tool_calls) parts.push(chunk({ tool_calls: message.tool_calls.map((t, index) => ({ index, ...t })) }));
  else for (const w of String(message.content).split(/(?<= )/)) parts.push(chunk({ content: w }));
  parts.push(chunk({}, c.choices[0].finish_reason), `data: ${JSON.stringify({ ...c, object: 'chat.completion.chunk', choices: [] })}\n\n`, 'data: [DONE]\n\n');
  return new Response(
    new ReadableStream({
      async start(ctrl) {
        for (const p of parts) {
          ctrl.enqueue(enc.encode(p));
          await Bun.sleep(15);
        }
        ctrl.close();
      },
    }),
    { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } }
  );
}

// a vector of a text, always the same
const vector = (s) => Array.from({ length: 8 }, (_, i) => Math.sin([...String(s)].reduce((h, c) => h * 31 + c.charCodeAt(0), i + 1) % 1000) / 1);

Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/v1/, '');
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    if (req.method === 'GET' && path === '/models') return Response.json({ object: 'list', data: MODELS.map((m) => ({ id: m, object: 'model', created: 1700000000, owned_by: 'fake-openai' })) });
    if (req.method === 'POST' && path === '/chat/completions') {
      const c = completion(body);
      return body.stream ? streamed(c) : Response.json(c);
    }
    if (req.method === 'POST' && path === '/responses') {
      const c = completion({ ...body, messages: typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : body.input || [] });
      const text = c.choices[0].message.content || '';
      return Response.json({ id: `resp_${id()}`, object: 'response', created_at: c.created, model: c.model, status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }], output_text: text, usage: { input_tokens: c.usage.prompt_tokens, output_tokens: c.usage.completion_tokens, total_tokens: c.usage.total_tokens } });
    }
    if (req.method === 'POST' && path === '/embeddings') {
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return Response.json({ object: 'list', model: body.model || 'fake-embedding', data: inputs.map((x, index) => ({ object: 'embedding', index, embedding: vector(x) })), usage: { prompt_tokens: inputs.length, total_tokens: inputs.length } });
    }
    if (req.method === 'POST' && path === '/moderations') {
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return Response.json({ id: `modr-${id()}`, model: body.model || 'fake-moderation', results: inputs.map(() => ({ flagged: false, categories: {}, category_scores: {} })) });
    }
    return Response.json({ error: { message: `the fake OpenAI server does not answer ${req.method} ${url.pathname}`, type: 'not_found' } }, { status: 404 });
  },
});
console.log(`fake OpenAI-compatible server on :${PORT}`);
