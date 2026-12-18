// The declarative documents of a workspace beside its Api and Portal documents, against a real server: a Workspace
// document makes the workspace, writes its settings, its categories — their truth — and its teams of the console,
// never removes one; scripts allowed only acknowledged, by an administrator, never by a remote catalog; the place of an
// api in the catalogue in its Api document; an Announcement document, by its name, its subscribers told only when it
// asks; everything exported as documents and applied back unchanged.
//
// Needs postgres (mise run up); nothing reaches the gateway.

import { describe, test, expect, beforeAll, afterAll, setDefaultTimeout } from 'bun:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

setDefaultTimeout(60000);

const { config } = await import('../server/config.js');
config.port = parseInt(process.env.APIM_TEST_PORT || '9117', 10);
config.workers.enabled = false;
config.adminToken = 'wsdoc-test-token';

const { start } = await import('../server/main.js');

const RUN = Date.now().toString(36);
const WS = `wsdoc-${RUN}`;
const ROOT = `http://localhost:${config.port}`;
let server;
const state = {};

async function call(method, path, body) {
  const res = await fetch(`${ROOT}/api${path}`, {
    method,
    headers: { authorization: 'Bearer wsdoc-test-token', 'content-type': 'application/json' },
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
const apply = (docs, q = '') => call('POST', ws(`/apply${q}`), docs);

const workspaceDoc = (spec = {}) => ({
  apiVersion: 'otoroshi-apim.io/v1',
  kind: 'Workspace',
  metadata: { name: WS },
  spec: {
    name: `Acme ${RUN}`,
    description: 'Made by a document',
    teams: [{ name: 'Orders team', description: 'Baskets and checkout' }, { name: 'Platform team' }],
    portal: {
      languages: ['en', 'fr'],
      defaultLanguage: 'en',
      selfSignup: false,
      categories: [
        { slug: 'commerce', name: { en: 'Commerce', fr: 'Commerce' } },
        { slug: 'delivery', name: { en: 'Delivery', fr: 'Livraison' } },
      ],
      discovery: { reviews: true, usage: false },
    },
    ...spec,
  },
});
const apiDoc = (catalogue) => ({
  apiVersion: 'otoroshi-apim.io/v1',
  kind: 'Api',
  metadata: { name: 'orders' },
  spec: {
    version: '1.0.0',
    name: 'Orders',
    team: 'Orders team',
    ...(catalogue ? { catalogue } : {}),
    draft: { entrypoint: { domain: `orders-${RUN}.oto.tools`, contextPath: '/' }, plans: [{ id: `plan_${RUN}_free`, name: 'Free', status: 'published', validation: 'auto' }] },
  },
});
const announcementDoc = (spec = {}, name = 'winter') => ({ apiVersion: 'otoroshi-apim.io/v1', kind: 'Announcement', metadata: { name }, spec: { api: 'orders', title: 'The winter catalogue', body: 'Squash, citrus, cheeses.', ...spec } });

beforeAll(async () => {
  server = await start();
});

afterAll(async () => {
  try {
    await call('DELETE', `/workspaces/${WS}`);
  } catch (e) {
    console.error('cleanup', e.message);
  }
  server?.stop(true);
});

describe('the declarative documents of a workspace', () => {
  test('a Workspace document makes the workspace — refused first when it would allow scripts unacknowledged', async () => {
    const refused = await apply([workspaceDoc({ portal: { scripts: { allowed: true } } })]);
    expect(refused.status).toBe(400);
    expect((await call('GET', ws(''))).status).toBe(404);
    // an announcement before its api, the api before the workspace: applied in their order of need
    const res = await ok('POST', ws('/apply'), [announcementDoc(), apiDoc({ categories: ['commerce'], featured: true }), workspaceDoc()]);
    expect(res.map((r) => [r.kind, r.action])).toEqual([
      ['Workspace', 'created'],
      ['Api', 'created'],
      ['Announcement', 'created'],
    ]);
    expect(res[0].teams.created).toEqual(['Orders team', 'Platform team']);
    // told nobody: it did not ask
    expect(res[2].told).toBe(0);
    const w = await ok('GET', ws(''));
    expect(w).toMatchObject({ name: `Acme ${RUN}`, description: 'Made by a document', portal: { selfSignup: false, defaultLanguage: 'en', discovery: { reviews: true, usage: false } } });
    expect(w.portal.categories.map((c) => c.slug)).toEqual(['commerce', 'delivery']);
    const teams = await ok('GET', ws('/teams?side=console'));
    expect(teams.find((t) => t.name === 'Orders team').description).toBe('Baskets and checkout');
    const api = (await ok('GET', ws('/apis'))).find((a) => a.slug === 'orders');
    expect([api.categories, api.featured, api.team_name]).toEqual([['commerce'], true, 'Orders team']);
    state.api = api;
    const anns = await ok('GET', ws(`/apis/${api.id}/announcements`));
    expect(anns.map((a) => a.title)).toEqual(['The winter catalogue']);
  });

  test('applied again: nothing changes; what it says is written, the rest kept, nothing removed by omission', async () => {
    const again = await ok('POST', ws('/apply'), [workspaceDoc(), apiDoc({ categories: ['commerce'], featured: true }), announcementDoc()]);
    expect(again.map((r) => r.action)).toEqual(['unchanged', 'updated', 'unchanged']);
    // a team made in the console stays, a team no longer listed too; the categories are the list
    await ok('POST', ws('/teams'), { name: 'Made by hand' });
    const res = await ok('POST', ws('/apply'), [
      workspaceDoc({ teams: [{ name: 'orders team', description: 'Checkout' }], portal: { categories: [{ slug: 'commerce', name: 'Commerce' }] } }),
    ]);
    expect(res[0]).toMatchObject({ action: 'updated', teams: { created: [], updated: ['orders team'] } });
    expect((await ok('GET', ws('/teams?side=console'))).map((t) => t.name).sort()).toEqual(['Made by hand', 'Orders team', 'Platform team']);
    expect((await ok('GET', ws(''))).portal.categories).toEqual([{ slug: 'commerce', name: { en: 'Commerce' } }]);
    // an api placed in a category the workspace does not declare: refused
    expect((await apply([apiDoc({ categories: ['delivery'] })])).status).toBe(400);
    // a setting a document does not hold
    expect((await apply([workspaceDoc({ portal: { oidc: { clientSecret: 'x' } } })])).status).toBe(400);
  });

  test('scripts: allowed by an administrator, the warning acknowledged, in the audit trail; taken back the same way', async () => {
    expect((await apply([workspaceDoc({ portal: { scripts: { allowed: true } } })])).status).toBe(400);
    await ok('POST', ws('/apply'), [workspaceDoc({ portal: { scripts: { allowed: true, acknowledge: true } } })]);
    expect((await ok('GET', ws('/portal/scripts'))).enabled).toBe(true);
    expect((await ok('GET', ws('/audit?action=portal.scripts.allow'))).total).toBe(1);
    // allowed already: the document that says so changes nothing
    expect((await ok('POST', ws('/apply'), [workspaceDoc({ portal: { scripts: { allowed: true } } })]))[0].action).toBe('unchanged');
    await ok('POST', ws('/apply'), [workspaceDoc({ portal: { scripts: { allowed: false } } })]);
    expect((await ok('GET', ws('/portal/scripts'))).enabled).toBe(false);
  });

  test('an announcement, by its name: corrected in place, nobody told again; a console one found by its id', async () => {
    const res = await ok('POST', ws('/apply'), [announcementDoc({ title: 'The winter catalogue: 120 products' })]);
    expect(res[0]).toMatchObject({ kind: 'Announcement', action: 'updated', name: 'winter' });
    const byHand = await ok('POST', ws(`/apis/${state.api.id}/announcements`), { title: 'Written in the console', body: 'x', notify: false });
    const docs = await ok('GET', ws('/documents?kind=Announcement'));
    expect(docs.map((d) => d.metadata.name)).toEqual(['winter', byHand.id]);
    expect((await ok('POST', ws('/apply'), docs)).map((r) => r.action)).toEqual(['unchanged', 'unchanged']);
    // one written in the console, declared later under a name of its own: taken over by its title, not made twice
    const takeOver = await ok('POST', ws(`/apis/${state.api.id}/announcements`), { title: 'Written by hand first', body: 'y', notify: false });
    expect((await ok('POST', ws('/apply'), [announcementDoc({ title: 'Written by hand first', body: 'y' }, 'by-hand')]))[0]).toMatchObject({ action: 'unchanged', id: takeOver.id });
    expect((await ok('GET', ws('/documents?kind=Announcement'))).map((d) => d.metadata.name)).toEqual(['winter', byHand.id, 'by-hand']);
    expect((await apply([announcementDoc({}, 'Not A Name')])).status).toBe(400);
    expect((await apply([announcementDoc({ api: 'missing' }, 'lost')])).status).toBe(404);
  });

  test('every document of the workspace exported, then applied back: nothing changes', async () => {
    const docs = await ok('GET', ws('/documents'));
    expect(docs.map((d) => d.kind)).toEqual(['Workspace', 'Api', 'Announcement', 'Announcement', 'Announcement']);
    expect(docs[0].spec).toMatchObject({ name: `Acme ${RUN}`, portal: { scripts: { allowed: false } } });
    expect(docs[1].spec.catalogue).toEqual({ categories: ['commerce'], featured: true });
    const res = await ok('POST', ws('/apply'), docs);
    expect(res.filter((r) => r.kind !== 'Api').map((r) => r.action)).toEqual(['unchanged', 'unchanged', 'unchanged', 'unchanged']);
  });

  test('a remote catalog: the workspace and the announcements reconciled — never the permission of scripts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'apim-wsdoc-'));
    const files = {
      '/site/workspace.yaml': `apiVersion: otoroshi-apim.io/v1\nkind: Workspace\nmetadata: { name: ${WS} }\nspec:\n  description: From the catalog\n  teams: [{ name: Catalog team }]\n  portal:\n    scripts: { allowed: true, acknowledge: true }\n`,
      '/site/news.yaml': `apiVersion: otoroshi-apim.io/v1\nkind: Announcement\nmetadata: { name: spring }\nspec:\n  api: orders\n  title: Spring is here\n  body: { file: spring.md }\n`,
      '/site/spring.md': 'Asparagus, at last.',
    };
    const source = Bun.serve({ port: 0, fetch: (req) => (files[new URL(req.url).pathname] ? new Response(files[new URL(req.url).pathname]) : new Response('', { status: 404 })) });
    try {
      const cats = [];
      for (const f of ['workspace.yaml', 'news.yaml']) cats.push(await ok('POST', ws('/catalogs'), { name: f, kind: 'http', url: `http://localhost:${source.port}/site/${f}`, mode: 'draft' }));
      const preview = await ok('POST', ws(`/catalogs/${cats[0].id}/preview`));
      expect(preview.items[0]).toMatchObject({ kind: 'workspace', action: 'update', changes: ['description', 'teams[Catalog team]: created'], warnings: [expect.stringContaining('does not allow scripts')] });
      for (const c of cats) expect((await ok('POST', ws(`/catalogs/${c.id}/sync`))).ok).toBe(true);
      expect((await ok('GET', ws(''))).description).toBe('From the catalog');
      expect((await ok('GET', ws('/portal/scripts'))).enabled).toBe(false);
      expect((await ok('GET', ws(`/apis/${state.api.id}/announcements`))).find((a) => a.title === 'Spring is here').body).toBe('Asparagus, at last.');
      expect((await ok('POST', ws(`/catalogs/${cats[1].id}/preview`))).items).toEqual([expect.objectContaining({ kind: 'announcement', slug: 'spring', action: 'unchanged' })]);
      for (const c of cats) await ok('DELETE', ws(`/catalogs/${c.id}`));
    } finally {
      source.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('the command line applies several files of any kind, and writes every document of a workspace', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'apim-wsdoc-cli-'));
    const env = { ...process.env, APIM_URL: ROOT, APIM_TOKEN: 'wsdoc-test-token' };
    const cli = async (...args) => {
      const p = Bun.spawn(['bun', 'cli/apim.js', ...args], { env, stdout: 'pipe', stderr: 'pipe' });
      const [code, out, err] = [await p.exited, await new Response(p.stdout).text(), await new Response(p.stderr).text()];
      return { code, out: out + err };
    };
    try {
      await writeFile(join(dir, 'news.md'), 'Every order says its carbon.');
      await writeFile(join(dir, 'workspace.yaml'), `apiVersion: otoroshi-apim.io/v1\nkind: Workspace\nmetadata: { name: ${WS} }\nspec:\n  teams: [{ name: Carbon team }]\n`);
      await writeFile(join(dir, 'news.yaml'), `apiVersion: otoroshi-apim.io/v1\nkind: Announcement\nmetadata: { name: carbon }\nspec:\n  api: orders\n  title: Every order says its carbon\n  body: { file: news.md }\n`);
      const applied = await cli('apply', WS, '-f', join(dir, 'news.yaml'), '-f', join(dir, 'workspace.yaml'));
      expect(applied.code).toBe(0);
      expect(applied.out).toContain(`workspace ${WS} updated: team Carbon team created`);
      expect(applied.out).toContain('announcement carbon of orders created');
      const out = join(dir, 'all.yaml');
      expect((await cli('documents', WS, '-o', out)).code).toBe(0);
      expect(await Bun.file(out).text()).toContain('kind: Workspace');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
