// What the portal shows of an API beside its pages, against a real server: its name and its description in each
// language — one text alone being the text of every language, the reference the one of the default language of the
// portal —, and an image of its own, uploaded or an url; both published with the version, carried by its document.
//
// Needs the docker stack (mise run up): the catalogue lists what runs on the gateway.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'identity-test-token';

const { start } = await import('../server/main.js');

const RUN = Date.now().toString(36);
const WS = `identity-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
let server;
const state = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, {
    method,
    headers: { authorization: 'Bearer identity-test-token', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(method, path, body) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const ws = (p) => `/workspaces/${WS}${p}`;
const portal = async (path) => (await fetch(`${ROOT}/${WS}/front/api${path}`)).json();
// a png of one pixel
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

beforeAll(async () => {
  server = await start();
  await ok('POST', '/workspaces', { name: `Identity ${RUN}`, slug: WS });
  state.team = await ok('POST', ws('/teams'), { name: 'Orders team' });
});

afterAll(async () => {
  try {
    await call('DELETE', `/workspaces/${WS}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the name, the description and the image of an api', () => {
  test('written by language: the reference is the text of the default language of the portal; one text alone is every language', async () => {
    const api = await ok('POST', ws('/apis'), {
      name: { en: 'Orders', fr: 'Commandes' },
      description: { en: 'Place and follow orders', fr: 'Passer et suivre des commandes' },
      version: '1.0.0',
      team_id: state.team.id,
      domain: `orders-${RUN}.oto.tools`,
    });
    state.api = api;
    expect(api).toMatchObject({ slug: 'orders', name: 'Orders', description: 'Place and follow orders' });
    expect(api.translations).toEqual({ name: { en: 'Orders', fr: 'Commandes' }, description: { en: 'Place and follow orders', fr: 'Passer et suivre des commandes' } });
    // a text in one language alone is the text of every language: no translation kept
    let row = await ok('PUT', ws(`/apis/${api.id}`), { description: { fr: 'Seulement en français' } });
    expect([row.description, row.translations.description]).toEqual(['Seulement en français', undefined]);
    // a plain text too: the name is then the same in every language
    row = await ok('PUT', ws(`/apis/${api.id}`), { name: 'Orders' });
    expect(row.translations).toEqual({});
    row = await ok('PUT', ws(`/apis/${api.id}`), { name: { en: 'Orders', fr: 'Commandes' }, description: { en: 'Place and follow orders', fr: 'Passer et suivre des commandes' } });
    expect(row.translations.name.fr).toBe('Commandes');
    expect((await call('PUT', ws(`/apis/${api.id}`), { name: { fr: '' } })).status).toBe(400);
    expect((await call('PUT', ws(`/apis/${api.id}`), { name: { french: 'Commandes' } })).status).toBe(400);
    // the console finds it by any of its texts
    expect((await ok('GET', ws('/apis?q=commandes'))).map((a) => a.id)).toEqual([api.id]);
  });

  test('an image of its own: uploaded with the files of the portal, or an https url — nothing else', async () => {
    const id = state.api.id;
    const row = await ok('PUT', ws(`/apis/${id}`), { image: { name: 'orders.png', data: PNG } });
    expect(row.image).toEqual({ hash: expect.stringMatching(/^[0-9a-f]{64}$/), contentType: 'image/png' });
    state.hash = row.image.hash;
    expect((await call('PUT', ws(`/apis/${id}`), { image: 'http://example.com/a.png' })).status).toBe(400);
    expect((await call('PUT', ws(`/apis/${id}`), { image: { name: 'x.js', contentType: 'text/javascript', data: Buffer.from('alert(1)').toString('base64') } })).status).toBe(400);
    expect((await call('PUT', ws(`/apis/${id}`), { image: { hash: 'f'.repeat(64) } })).status).toBe(400);
    expect((await ok('PUT', ws(`/apis/${id}`), { image: { url: 'https://cdn.example.com/orders.svg' } })).image).toEqual({ url: 'https://cdn.example.com/orders.svg' });
    expect((await ok('PUT', ws(`/apis/${id}`), { image: null })).image).toBeNull();
    // given again by its digest, as the console sends it back
    expect((await ok('PUT', ws(`/apis/${id}`), { image: { hash: state.hash } })).image.hash).toBe(state.hash);
  });

  test('published with the version: the portal reads them from what runs, and serves the image', async () => {
    const id = state.api.id;
    const api = await ok('GET', ws(`/apis/${id}`));
    const draft = api.draft;
    draft.plans = [{ ...draft.plans[0], status: 'published', validation: 'auto' }];
    await ok('PUT', ws(`/apis/${id}/draft`), { draft });
    await ok('POST', ws(`/apis/${id}/publish`), { comment: 'first', deploy: true });
    expect((await ok('GET', ws(`/apis/${id}/changes`))).hasChanges).toBe(false);
    const shown = await portal('/apis/orders');
    expect(shown).toMatchObject({ name: 'Orders', translations: { name: { fr: 'Commandes' } }, image: `_design/assets/${state.hash}` });
    expect((await portal('/apis')).find((a) => a.slug === 'orders')).toMatchObject({ translations: { description: { fr: 'Passer et suivre des commandes' } }, image: `_design/assets/${state.hash}` });
    const img = await fetch(`${ROOT}/${WS}/_design/assets/${state.hash}`);
    expect([img.status, img.headers.get('content-type')]).toEqual([200, 'image/png']);
    // changed in the draft, the portal keeps the published one until the next publication
    await ok('PUT', ws(`/apis/${id}`), { name: { en: 'Orders', fr: 'Les commandes' } });
    expect((await ok('GET', ws(`/apis/${id}/changes`))).hasChanges).toBe(true);
    expect((await portal('/apis/orders')).translations.name.fr).toBe('Commandes');
  });

  test('an api without them is not changed by them: what an older snapshot lacks is no difference', async () => {
    const plain = await ok('POST', ws('/apis'), { name: 'Plain', version: '1.0.0', team_id: state.team.id, domain: `plain-${RUN}.oto.tools` });
    await ok('POST', ws(`/apis/${plain.id}/publish`), { comment: 'first' });
    expect((await ok('GET', ws(`/apis/${plain.id}/changes`))).hasChanges).toBe(false);
    expect((await portal('/apis')).find((a) => a.slug === 'plain')).toBeUndefined();
  });

  test('carried by its document and by a new version', async () => {
    const doc = await ok('GET', ws(`/apis/${state.api.id}/document`));
    expect(doc.spec).toMatchObject({ name: { en: 'Orders', fr: 'Les commandes' }, image: { hash: state.hash, contentType: 'image/png' } });
    // a document names its image by its bytes (a file beside it, inlined by the cli), its name by language
    const applied = await ok('POST', ws('/apply'), {
      ...doc,
      metadata: { name: 'returns' },
      spec: { ...doc.spec, version: '1.0.0', name: { en: 'Returns', fr: 'Retours' }, description: 'Take an order back', image: { path: 'returns.png', data: PNG }, draft: { ...doc.spec.draft, entrypoint: { ...doc.spec.draft.entrypoint, domain: `returns-${RUN}.oto.tools` } } },
    });
    const returns = await ok('GET', ws(`/apis/${applied[0]?.api?.id || applied.results?.[0]?.api?.id}`));
    expect(returns).toMatchObject({ name: 'Returns', description: 'Take an order back', translations: { name: { fr: 'Retours' } }, image: { hash: state.hash } });
    // a document that says nothing of them keeps them
    await ok('POST', ws('/apply'), { ...doc, metadata: { name: 'returns' }, spec: { version: '1.0.0', tags: ['returns'] } });
    expect(await ok('GET', ws(`/apis/${returns.id}`))).toMatchObject({ name: 'Returns', translations: { name: { fr: 'Retours' } }, image: { hash: state.hash } });
    const next = await ok('POST', ws(`/apis/${state.api.id}/versions`), { version: '2.0.0' });
    expect(next).toMatchObject({ version: '2.0.0', name: 'Orders', translations: { name: { fr: 'Les commandes' } }, image: { hash: state.hash } });
  });
});
