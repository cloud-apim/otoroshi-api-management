// Reading an AsyncAPI specification, 2.x or 3.x: its channels and their operations, from the side of a
// consumer of the api. Pure, shared by the console and the portal.

// a local reference of the document (#/components/messages/x), resolved — a cycle or a depth past
// a few levels is left as the reference it is
export function resolver(spec) {
  const get = (ref) =>
    ref
      .replace(/^#\//, '')
      .split('/')
      .map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'))
      .reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), spec);
  const resolve = (v, depth = 0, seen = new Set()) => {
    if (!v || typeof v !== 'object' || depth > 8) return v;
    if (Array.isArray(v)) return v.map((x) => resolve(x, depth + 1, seen));
    if (typeof v.$ref === 'string' && v.$ref.startsWith('#/')) {
      if (seen.has(v.$ref)) return v;
      const target = get(v.$ref);
      return target === undefined ? v : resolve(target, depth + 1, new Set([...seen, v.$ref]));
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x, depth + 1, seen)]));
  };
  return resolve;
}

// the channels of the document, from the consumer's side: what it sends, what it receives. AsyncAPI 3
// describes the operations of the api (send: the api sends, the consumer receives); AsyncAPI 2 the
// ones of the others (publish: a consumer publishes, subscribe: a consumer receives)
export function channelsOf(spec) {
  const resolve = resolver(spec);
  const channels = spec?.channels && typeof spec.channels === 'object' ? spec.channels : {};
  const messagesOf = (m) => {
    if (!m) return [];
    const r = resolve(m);
    if (Array.isArray(r?.oneOf)) return r.oneOf.map((x) => resolve(x));
    return [r];
  };
  if (String(spec?.asyncapi || '').startsWith('2'))
    return Object.entries(channels).map(([name, raw]) => {
      const c = resolve(raw) || {};
      return {
        name,
        address: name,
        description: c.description,
        operations: [
          ...(c.publish ? [{ side: 'send', summary: c.publish.summary || c.publish.description, messages: messagesOf(c.publish.message) }] : []),
          ...(c.subscribe ? [{ side: 'receive', summary: c.subscribe.summary || c.subscribe.description, messages: messagesOf(c.subscribe.message) }] : []),
        ],
      };
    });
  const operations = Object.entries(spec?.operations || {});
  return Object.entries(channels).map(([name, raw]) => {
    const c = resolve(raw) || {};
    const all = Object.values(c.messages || {}).map((x) => resolve(x));
    return {
      name,
      address: c.address ?? name,
      description: c.description,
      operations: operations
        .filter(([, o]) => o?.channel?.$ref === `#/channels/${name}`)
        .map(([id, o]) => ({
          id,
          side: o.action === 'send' ? 'receive' : 'send',
          summary: o.summary || o.description,
          messages: Array.isArray(o.messages) && o.messages.length ? o.messages.map((x) => resolve(x)) : all,
        })),
    };
  });
}

// The AsyncAPI an event broker proxy's producer wrote: only its messages are read — the events of the channels of
// the gateway, which it matches by their name, their address or the topic they read.
// the messages of each channel of a document the producer wrote, 2.x or 3.x, resolved
export function producerChannels(spec) {
  if (!spec || typeof spec !== 'object' || !spec.asyncapi) return [];
  const resolve = resolver(spec);
  const channels = spec.channels && typeof spec.channels === 'object' ? spec.channels : {};
  const listed = (m) => {
    const r = resolve(m);
    return Array.isArray(r?.oneOf) ? r.oneOf.map((x) => resolve(x)) : r ? [r] : [];
  };
  return Object.entries(channels).map(([name, raw]) => {
    const c = resolve(raw) || {};
    const v2 = String(spec.asyncapi).startsWith('2');
    const messages = v2
      ? [...(c.publish ? listed(c.publish.message) : []), ...(c.subscribe ? listed(c.subscribe.message) : [])].map((m, i) => [m?.name || m?.messageId || `${name}_${i}`, m])
      : Object.entries(c.messages || {}).map(([k, m]) => [m?.name || k, resolve(m)]);
    const seen = new Set();
    return { name, address: v2 ? name : (c.address ?? name), messages: messages.filter(([k, m]) => m && !seen.has(k) && seen.add(k)) };
  });
}

// the channel of the producer's document a channel of the gateway is: by its name, its address, the topic it reads
export function producerChannelOf(own, channel) {
  const topic = channel.options?.topic || channel.options?.topics || channel.options?.queue || channel.options?.stream || channel.options?.address || '';
  const names = [channel.name, topic].filter(Boolean);
  return producerChannels(own).find((c) => names.includes(c.name) || names.includes(c.address)) || null;
}
// the channels of the producer's document no channel of the gateway is
export function unmatchedProducerChannels(own, channels) {
  return producerChannels(own)
    .filter((c) => !channels.some((ch) => producerChannelOf(own, ch)?.name === c.name))
    .map((c) => c.name);
}

