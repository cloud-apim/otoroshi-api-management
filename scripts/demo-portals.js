// The demo, last part: the two portals of examples/portals, loaded idempotently — every one of their documents goes
// through the command line, as anyone would apply them:
//  - `otoroshi-apim apply <ws> -f workspace.yaml`: the workspace (made), its settings, its categories, its teams, the
//    permission of scripts of the portal that has one
//  - the payments, through the fake Stripe of the stack: a connection, which no document carries
//  - `otoroshi-apim apply <ws> -f apis.yaml -f announcements.yaml --publish --deploy`: the APIs, their plans, their
//    documentation, where each stands in the catalogue; the announcements of the APIs
//  - `otoroshi-apim portal push <ws> portal --publish`: the design, a version published
//   bun scripts/demo-portals.js [bramble|kosmora]
import { join } from 'node:path';

const URL = (process.env.APIM_URL || 'http://localhost:9000').replace(/\/$/, '');
const TOKEN = process.env.APIM_TOKEN || 'apim-admin-token';
const ROOT = join(import.meta.dir, '..');

async function call(method, path, body) {
  const res = await fetch(`${URL}/api${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data?.error || ''}`);
  return data;
}

// the command line of the product, as a person runs it
async function cli(...args) {
  const p = Bun.spawn(['bun', join(ROOT, 'cli/apim.js'), ...args], { env: { ...process.env, APIM_URL: URL, APIM_TOKEN: TOKEN }, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`otoroshi-apim ${args.join(' ')}: ${err || out}`);
  return out.trim();
}

export const PORTALS = [
  { dir: 'bramble-and-bay', slug: 'bramble' },
  { dir: 'kosmora', slug: 'kosmora' },
];

export async function loadPortal(p) {
  const W = `/workspaces/${p.slug}`;
  const dir = join(ROOT, 'examples/portals', p.dir);
  const say = (out) => console.log(`${p.slug.padEnd(9)} ${out.split('\n').join(' · ')}`);
  say(await cli('apply', p.slug, '-f', join(dir, 'workspace.yaml')));
  // the paid plans are sold through a Stripe account: the fake one of the development stack
  const payments = await call('GET', `${W}/payments`);
  if (payments.available && !payments.account) {
    const { url } = await call('POST', `${W}/payments/connect`);
    const authorize = await fetch(url, { redirect: 'manual' });
    await fetch(authorize.headers.get('location'), { redirect: 'manual' });
  }
  say(await cli('apply', p.slug, '-f', join(dir, 'apis.yaml'), '-f', join(dir, 'announcements.yaml'), '--publish', '--deploy'));
  say(await cli('portal', 'push', p.slug, join(dir, 'portal'), '--publish', '--comment', 'examples/portals'));
  say((await call('GET', '/workspaces')).find((w) => w.slug === p.slug).portal_url);
}

if (import.meta.main) {
  const only = process.argv[2];
  for (const p of PORTALS.filter((x) => !only || x.slug === only)) await loadPortal(p);
}
