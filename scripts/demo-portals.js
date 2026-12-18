// The demo, last part: the two portals of examples/portals, loaded idempotently — what the documents of the
// examples carry goes through the command line, as anyone would apply them; the rest, that no document carries
// yet, through the admin api:
//  - the workspace, its teams, the categories of its portal, payments through the fake Stripe of the stack
//  - `otoroshi-apim apply <ws> -f apis.yaml --publish --deploy`: the APIs, their plans, their documentation
//  - where each API stands in the catalogue (categories, featured), an announcement or two
//  - scripts allowed on the portal that has one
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
  {
    dir: 'bramble-and-bay',
    slug: 'bramble',
    name: 'Bramble & Bay',
    description: 'A fictional marketplace of farms and makers: a portal in the mode themed.',
    teams: ['Marketplace team', 'Logistics team', 'Loyalty team'],
    categories: [
      { slug: 'catalogue', name: { en: 'Catalogue & stock', fr: 'Catalogue et stock' } },
      { slug: 'orders', name: { en: 'Orders & checkout', fr: 'Commandes' } },
      { slug: 'delivery', name: { en: 'Delivery', fr: 'Livraison' } },
      { slug: 'loyalty', name: { en: 'Loyalty & content', fr: 'Fidélité et contenus' } },
    ],
    placement: {
      products: { categories: ['catalogue'], featured: true },
      orders: { categories: ['orders'], featured: true },
      recipes: { categories: ['catalogue', 'loyalty'], featured: true },
      'delivery-slots': { categories: ['delivery', 'orders'] },
      hubs: { categories: ['delivery'] },
      loyalty: { categories: ['loyalty'] },
    },
    announcements: [
      { api: 'products', title: 'The winter catalogue: 120 new products', body: 'Squash from Hollow Oak, citrus from the south, and the first cheeses of the season — `GET /products?season=winter`.' },
      { api: 'orders', title: 'Every order says its carbon', body: '`carbon_g` is on every order: the grams of CO₂ of its delivery. Offer the `green` slots first.' },
    ],
  },
  {
    dir: 'kosmora',
    slug: 'kosmora',
    name: 'Kosmora',
    description: 'A fictional company of Earth observation: a portal in the mode templates, with a script.',
    teams: ['Imagery team', 'Insights team', 'Platform team'],
    categories: [
      { slug: 'imagery', name: { en: 'Imagery', fr: 'Imagerie' } },
      { slug: 'tasking', name: { en: 'Tasking', fr: 'Missions' } },
      { slug: 'insights', name: { en: 'Insights & alerts', fr: 'Analyses et alertes' } },
      { slug: 'platform', name: { en: 'Platform', fr: 'Plateforme' } },
    ],
    placement: {
      imagery: { categories: ['imagery'], featured: true },
      tasking: { categories: ['tasking', 'imagery'], featured: true },
      'change-detection': { categories: ['insights'], featured: true },
      atmosphere: { categories: ['insights'] },
      places: { categories: ['platform'] },
    },
    announcements: [
      { api: 'atmosphere', title: 'Atmosphere is in beta', body: 'Clouds, aerosols, NO₂ and ozone from nine satellites, every hour, on a grid of 1 km. Free while in beta — tell us what you build.' },
      { api: 'imagery', title: '30 cm over Europe', body: 'KS-7 and KS-8 are in orbit: the archive is at **30 cm** over Europe since November, and `bands=ndvi` is on every tile.' },
    ],
    // its design holds a script: a field of stars behind the home
    scripts: true,
  },
];

export async function loadPortal(p) {
  const W = `/workspaces/${p.slug}`;
  if (!(await call('GET', '/workspaces')).some((w) => w.slug === p.slug)) {
    await call('POST', '/workspaces', { name: p.name, slug: p.slug, description: p.description });
    console.log(`${p.slug.padEnd(9)} workspace created`);
  }
  const teams = await call('GET', `${W}/teams?side=console`);
  for (const name of p.teams) if (!teams.some((t) => t.name === name)) await call('POST', `${W}/teams`, { name });
  await call('PUT', W, { portal: { categories: p.categories } });
  // the paid plans are sold through a Stripe account: the fake one of the development stack
  const payments = await call('GET', `${W}/payments`);
  if (payments.available && !payments.account) {
    const { url } = await call('POST', `${W}/payments/connect`);
    const authorize = await fetch(url, { redirect: 'manual' });
    await fetch(authorize.headers.get('location'), { redirect: 'manual' });
  }
  const dir = join(ROOT, 'examples/portals', p.dir);
  console.log(`${p.slug.padEnd(9)} ${(await cli('apply', p.slug, '-f', join(dir, 'apis.yaml'), '--publish', '--deploy')).split('\n').join(` · `)}`);
  const apis = await call('GET', `${W}/apis`);
  for (const [slug, placement] of Object.entries(p.placement)) {
    const api = apis.find((a) => a.slug === slug);
    if (api) await call('PUT', `${W}/apis/${api.id}/placement`, placement);
  }
  for (const a of p.announcements || []) {
    const api = apis.find((x) => x.slug === a.api);
    if (api && !(await call('GET', `${W}/apis/${api.id}/announcements`)).some((x) => x.title === a.title)) await call('POST', `${W}/apis/${api.id}/announcements`, { title: a.title, body: a.body, notify: false });
  }
  if (p.scripts) await call('PUT', `${W}/portal/scripts`, { enabled: true, acknowledge: true });
  console.log(`${p.slug.padEnd(9)} ${await cli('portal', 'push', p.slug, join(dir, 'portal'), '--publish', '--comment', 'examples/portals')}`);
  console.log(`${p.slug.padEnd(9)} ${(await call('GET', '/workspaces')).find((w) => w.slug === p.slug).portal_url}`);
}

if (import.meta.main) {
  const only = process.argv[2];
  for (const p of PORTALS.filter((x) => !only || x.slug === only)) await loadPortal(p);
}
