#!/usr/bin/env bun
// Films the tutorial of the documentation (documentation/docs/tutorials/expose-and-consume.mdx) as a video,
// captioned step by step: a producer exposes an API from the console, a consumer finds it on the portal,
// signs up, subscribes and calls it, and both see the traffic. Re-run it whenever the interface changes:
//
//   mise run video:tutorial   (needs the dev stack, the data exporter installed, chromium and ffmpeg)
//
// It starts by deleting the workspace `acme` and the consumer of the tutorial, like the captures of the
// tutorial do, and types the values of its tables. While the traffic of the last part is made (a few
// minutes of calls, for charts that have something to show), the recording is paused.
// env: APIM_URL (http://localhost:9000), APIM_TOKEN (apim-admin-token), CHROMIUM (/usr/bin/chromium),
//      OUT (documentation/static/video), WORK (a directory of the system's temp)

import puppeteer from 'puppeteer-core';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Recorder, assemble, card, click, closeTerminal, ffmpeg, field, go, say, scroll, settle, sleep, spotlight, stage, terminal, travel, type, uncard, unsay, until } from './studio.js';

const BASE = process.env.APIM_URL || 'http://localhost:9000';
const TOKEN = process.env.APIM_TOKEN || 'apim-admin-token';
const OUT = process.env.OUT || join(import.meta.dir, '..', '..', 'documentation', 'static', 'video');
const WORK = process.env.WORK || join(tmpdir(), 'apim-video-tutorial');
const TUTORIAL = join(import.meta.dir, '..', '..', 'documentation', 'docs', 'tutorials', 'expose-and-consume.mdx');
const ADMIN = { email: process.env.APIM_ADMIN_EMAIL || 'admin@otoroshi.io', password: process.env.APIM_ADMIN_PASSWORD || 'password' };
const CONSUMER = { name: 'Dana', email: 'dana@example.com', password: 'dana-tutorial-password' };
const WS = 'acme';
const API = { name: 'Shipments', domain: 'shipments.oto.tools', contextPath: '/v1' };
const BACKEND = { host: 'request.otoroshi.io', port: '443' };
const GATEWAY = process.env.GATEWAY_URL || 'http://shipments.oto.tools:8080';
// the minutes of traffic made for the last part
const TRAFFIC_MINUTES = Number(process.env.TRAFFIC_MINUTES || 6);

// ------------------------------------------------------------------ the admin api, for the setup

async function call(method, path, body) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const out = await res.json().catch(() => null);
  if (res.status >= 300) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(out)}`);
  return out;
}

async function reset() {
  const workspaces = await call('GET', '/workspaces');
  if ((workspaces.items || workspaces).some((w) => w.slug === WS)) {
    const apis = await call('GET', `/workspaces/${WS}/apis`);
    for (const a of apis.items || apis) await call('DELETE', `/workspaces/${WS}/apis/${a.id}`);
    await call('DELETE', `/workspaces/${WS}`);
  }
  const users = await call('GET', `/users?q=${encodeURIComponent(CONSUMER.email)}`);
  for (const u of (users.items || users).filter((u) => u.email === CONSUMER.email)) await call('DELETE', `/users/${u.id}`);
  await call('POST', '/workspaces', { name: 'Acme', slug: WS });
  await call('POST', `/workspaces/${WS}/teams`, { name: 'Logistics' });
}

async function specification() {
  const doc = await readFile(TUTORIAL, 'utf8');
  const block = /```yaml title="shipments\.openapi\.yaml"\n([\s\S]*?)\n```/.exec(doc);
  if (!block) throw new Error('no shipments.openapi.yaml block in the tutorial');
  const file = join(await mkdtemp(join(tmpdir(), 'video-')), 'shipments.openapi.yaml');
  await writeFile(file, `${block[1]}\n`);
  return file;
}

async function saveDraft(page) {
  await click(page, { text: 'Save draft' });
  await until(page, () => !document.body.innerText.includes('Saving…') && ![...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Save draft' && !b.disabled && b.offsetParent));
  await sleep(400);
}

// ------------------------------------------------------------------ part 1: the producer, in the console

async function producer(page, rec) {
  await go(page, `${BASE}/backoffice/`);
  await page.evaluate(() => {
    localStorage.setItem('apim.theme', 'light');
    localStorage.setItem('apim.console.lang', 'en');
    window.__video.reset();
  });
  await go(page, `${BASE}/backoffice/`);
  await rec.film(page);
  rec.resume();

  await card(page, { kicker: 'Tutorial', title: 'Expose and consume *an API*', sub: 'From an empty workspace to a live API, a self-service subscriber and real-time analytics — in a few minutes.', chips: ['Console', 'Developer portal', 'Otoroshi gateway', 'Analytics'] }, 5200);
  await page.evaluate(() => window.__video.card(null));
  await sleep(250);
  await card(page, { kicker: 'Part 1 · The producer', title: 'Expose *the API*', sub: 'In the console: describe it, point it at its backend, give it a contract and a plan — then publish it to the gateway.' }, 4200);
  await uncard(page);

  // 1. sign in
  await say(page, 'Welcome to the **console** — where API teams design, publish and run their APIs.', { step: 'Sign in', num: 1, hold: 0.6 });
  await type(page, 'input[type=email]', ADMIN.email);
  await type(page, 'input[type=password]', ADMIN.password, { delay: 30 });
  await click(page, { text: 'Sign in' });
  await until(page, () => location.pathname.startsWith('/backoffice/ws/'));

  // 2. the api
  await go(page, `${BASE}/backoffice/ws/${WS}/apis`);
  await say(page, 'Create the API: a **name**, a **domain** and a **context path** are all it takes to start.', { step: 'Create the API', num: 2, hold: 0.5 });
  await click(page, { text: 'New API' });
  await page.waitForSelector('.modal', { timeout: 10000 });
  const fieldIn = (label) => field(page, label, '.modal');
  await type(page, await fieldIn('Name'), API.name);
  await type(page, await fieldIn('Description'), 'Follow the parcels you send', { delay: 26 });
  await type(page, await fieldIn('Domain'), API.domain, { delay: 30 });
  await type(page, await fieldIn('Context path'), API.contextPath);
  await sleep(500);
  await click(page, { text: 'Create draft' });
  await until(page, () => /\/apis\/api_/.test(location.pathname));
  const apiId = /\/apis\/(api_[^/]+)/.exec(new URL(page.url()).pathname)[1];
  const W = `${BASE}/backoffice/ws/${WS}/apis/${apiId}`;
  await settle(page, 600);
  await say(page, 'Everything starts as a **draft**: change it freely — nothing reaches the gateway until you publish.', { step: 'Create the API', num: 2 });

  // 3. the backend
  await go(page, `${W}/backends`);
  await say(page, 'Point it at its **backend**: where the gateway sends the calls — here a public echo service, over TLS.', { step: 'The backend', num: 3, hold: 0.6 });
  await click(page, { text: 'edit' });
  await page.waitForSelector('.modal', { timeout: 10000 });
  await type(page, '.modal input[value="echo"]', BACKEND.host, { delay: 30 });
  await type(page, '.modal input[value="8080"]', BACKEND.port);
  await click(page, { text: 'TLS', within: '.modal label.switch' });
  await sleep(500);
  await click(page, { text: 'Apply', within: '.modal button' });

  // 4. the contract
  await click(page, { text: 'Documentation', within: '[role=tab]' });
  await click(page, { text: 'OpenAPI', within: '[role=tab], a, button' });
  await say(page, 'Give it its **contract**: drop in its OpenAPI specification…', { step: 'The contract', num: 4, hold: 0.5 });
  const input = await page.$('input[type=file]');
  await input.uploadFile(await specification());
  await until(page, () => document.body.innerText.includes('/shipments/{id}'));
  await settle(page, 500);
  await say(page, '…and its operations appear at once: the portal will document them, the console will check them.', { step: 'The contract', num: 4, hold: 0.7 });
  await spotlight(page, { contains: '/shipments/{id}', minHeight: 120 }, 2400).catch(() => {});
  await saveDraft(page);

  // 5. the plan
  await click(page, { text: 'Design', within: '[role=tab]' });
  await click(page, { text: 'Plans', within: '[role=tab], a, button' });
  await say(page, 'A **plan** is what consumers subscribe to: who may call, how much, and how they get their key.', { step: 'The plan', num: 5, hold: 0.6 });
  await click(page, { text: 'Edit' });
  const inDrawer = (label) => field(page, label, '.drawer');
  await type(page, await inDrawer('Name'), 'Free');
  await type(page, await inDrawer('Description'), 'A thousand calls a day, a key at once.', { delay: 24 });
  await click(page, { text: 'Limits', within: '.drawer [role=tab], .drawer button' });
  await say(page, 'Its **quotas**, enforced by the gateway: 10 calls a second, 1,000 a day.', { step: 'The plan', num: 5, hold: 0.4 });
  await type(page, await inDrawer('Daily'), '1000');
  await sleep(900);
  await click(page, { text: 'Catalogue & approval', within: '.drawer [role=tab], .drawer button' });
  await say(page, 'Approval is **automatic**: keys are issued at once. We also ask subscribers what they will build.', { step: 'The plan', num: 5, hold: 0.5 });
  await click(page, { text: 'Ask for a usage statement', within: '.drawer label.switch' });
  await sleep(900);
  await click(page, { text: 'Apply to the draft' });
  await saveDraft(page);

  // 6. publish and deploy
  await say(page, '**Publish** freezes the draft into an immutable snapshot; **deploy** pushes it to the Otoroshi gateway.', { step: 'Publish and deploy', num: 6, hold: 0.5 });
  await click(page, { text: 'Publish' });
  await page.waitForSelector('.modal', { timeout: 10000 });
  const comment = await inModal(page, 'Comment');
  if (comment) await type(page, comment, 'First version');
  await sleep(500);
  await click(page, { text: 'Publish and deploy', within: '.modal button' });
  await until(page, () => /runs on the gateway|deployed/i.test(document.body.innerText) && !document.querySelector('.modal'), 60000);
  await click(page, { text: 'Overview', within: '[role=tab], a, button' });
  await settle(page, 800);
  await say(page, '**Live.** The API runs on the gateway — and its page is already on the developer portal.', { step: 'Publish and deploy', num: 6, hold: 0.5 });
  await spotlight(page, { contains: 'runs on the gateway', minHeight: 20 }, 2600).catch(() => sleep(2000));
  await unsay(page);
  return { apiId, W };
}

const inModal = (page, label) => field(page, label, '.modal').catch(() => null);

// ------------------------------------------------------------------ part 2: the consumer, on the portal

async function consumer(page, rec) {
  const P = `${BASE}/${WS}`;
  await go(page, `${P}/`);
  await page.evaluate(() => {
    localStorage.setItem('apim.theme', 'light');
    localStorage.setItem('apim.portal.lang', 'en');
    window.__video.reset();
  });
  await go(page, `${P}/`);
  await page.evaluate(() => window.__video.card({ kicker: 'Part 2 · The consumer', title: 'Subscribe, *self-service*', sub: 'On the developer portal: find the API, sign up, subscribe and get a key — no ticket, no waiting.' }, { instant: true }));
  await sleep(300);
  await rec.film(page);
  await sleep(3800);
  await uncard(page);

  // 7. the api on the portal
  await say(page, 'The **developer portal** of the workspace: every published API, ready to be discovered.', { step: 'Find the API', num: 7 });
  await travel(page, 800, 500);
  await scroll(page, 380, 1200);
  await scroll(page, -380, 900);
  await click(page, { text: 'APIs', within: 'header a, nav a' }).catch(() => go(page, `${P}/apis`));
  await settle(page, 500);
  await say(page, 'The **catalogue**: search it, filter it, open an API.', { step: 'Find the API', num: 7, hold: 0.6 });
  await click(page, '.pt-api-card');
  await until(page, () => location.pathname.endsWith('/apis/shipments'));
  await settle(page, 600);
  await say(page, 'Each API has its page: its base URL, how to call it, its endpoints and its plans.', { step: 'Find the API', num: 7, hold: 0.6 });
  await scroll(page, 520, 1600);
  await sleep(900);
  await scroll(page, -520, 1000);
  await click(page, { text: 'API reference', within: '[role=tab], a, button' });
  await until(page, () => document.body.innerText.includes('List your shipments'), 30000);
  await settle(page, 1200);
  await say(page, 'An **interactive reference**, generated from the contract the producer gave.', { step: 'Find the API', num: 7, hold: 0.6 });
  await travel(page, 900, 520);
  await scroll(page, 700, 1800);
  await sleep(800);
  await scroll(page, -700, 1000);
  await click(page, { text: 'Plans', within: '[role=tab], a, button' });
  await settle(page, 500);
  await say(page, 'Its **plans**, side by side: limits, approval, price.', { step: 'Find the API', num: 7, hold: 0.8 });

  // 8. an account
  await click(page, { text: 'Sign in to subscribe' });
  await until(page, () => location.pathname.endsWith('/signin'));
  await click(page, { text: 'Create account', within: 'main a' });
  await until(page, () => location.pathname.endsWith('/signup'));
  await say(page, 'Signing up takes seconds — and the email is verified before the account exists.', { step: 'Create an account', num: 8, hold: 0.5 });
  await type(page, 'input[autocomplete=name]', CONSUMER.name);
  await type(page, 'input[type=email]', CONSUMER.email, { delay: 30 });
  await type(page, 'input[type=password]', CONSUMER.password, { delay: 22 });
  await click(page, 'form button[type=submit]');
  await until(page, () => document.body.innerText.includes('Check your mailbox'));
  await say(page, 'A confirmation link is on its way. No mail server here: the product keeps every email it sends — let’s follow the link.', { step: 'Create an account', num: 8 });
  const [mail] = (await call('GET', `/settings/email/deliveries?q=${encodeURIComponent(CONSUMER.email)}`)).items;
  const { text } = await call('GET', `/settings/email/deliveries/${mail.id}`);
  const link = /https?:\/\/\S+\/verify-email\?token=[\w-]+/.exec(text)[0];
  await go(page, link.replace(/^https?:\/\/[^/]+/, BASE));

  // 9. subscribe
  await page.waitForSelector('.modal', { timeout: 20000 });
  await until(page, () => document.querySelector('.modal')?.innerText.includes('Intended usage'));
  await settle(page, 500);
  await say(page, 'Signed in, back on the plan: the key belongs to an **application** — create one, and say what it is for.', { step: 'Subscribe', num: 9, hold: 0.5 });
  await type(page, await field(page, 'Application name', '.modal'), 'Parcel tracker');
  await type(page, await field(page, 'Intended usage', '.modal'), 'A page where our customers follow their parcels', { delay: 22 });
  await sleep(400);
  await click(page, '.modal button[type=submit]');
  await until(page, () => document.body.innerText.includes('You are subscribed!'));
  await settle(page, 400);
  await say(page, '**Approved instantly** — the API key is ready.', { step: 'Subscribe', num: 9, hold: 0.4 });
  await spotlight(page, '.modal', 2600, 4).catch(() => {});
  await click(page, { text: 'Go to the application', within: '.modal button, .modal a' });
  await until(page, () => /\/apps\/.+/.test(location.pathname));
  await settle(page, 700);

  // 10. my apps
  await say(page, '**My apps** keeps every key, its live quotas and an example call — rotate, change plan or close it, all self-service.', { step: 'Your application', num: 10, hold: 0.7 });
  await travel(page, 800, 520);
  await scroll(page, 400, 1400);
  await sleep(1200);
  await scroll(page, -400, 900);
}

// ------------------------------------------------------------------ the calls

const short = (key) => `${key.slice(0, 10)}…${key.slice(-4)}`;

async function credentials(apiId) {
  const listed = await call('GET', `/workspaces/${WS}/subscriptions?api=${apiId}`);
  const sub = await call('GET', `/workspaces/${WS}/subscriptions/${(listed.items || listed)[0].id}`);
  return sub.credentials[0];
}

const get = (path, bearer) => fetch(`${GATEWAY}${API.contextPath}${path}`, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });

async function routable(bearer) {
  for (let i = 0; i < 40; i++) {
    const r = await get('/shipments?status=in_transit', bearer);
    if (r.status === 200) return;
    await sleep(1500);
  }
  throw new Error('the key never became routable');
}

// curl itself, run: its status line, the headers worth reading, the first lines of its body
async function curl(args, { lines = 9 } = {}) {
  const p = Bun.spawn(['curl', '-s', '-i', ...args], { stdout: 'pipe' });
  const raw = (await new Response(p.stdout).text()).replace(/\r/g, '');
  await p.exited;
  const [head, ...rest] = raw.split('\n\n');
  const [status, ...headers] = head.split('\n');
  const out = [{ type: / [23]\d\d /.test(status) ? 'ok' : 'ko', text: status }];
  for (const h of headers) if (/^(otoroshi-request-id|otoroshi-daily-calls-remaining|content-type):/i.test(h)) out.push({ type: 'dim', text: h });
  out.push({ text: '' });
  const body = rest.join('\n\n');
  let pretty = body;
  try {
    pretty = JSON.stringify(JSON.parse(body), null, 2);
  } catch {}
  const all = pretty.split('\n');
  for (const l of all.slice(0, lines)) out.push({ text: l, wait: 30 });
  if (all.length > lines) out.push({ type: 'dim', text: '  …' });
  return out;
}

async function calls(page, { bearer }) {
  await routable(bearer);
  const url = `${GATEWAY}${API.contextPath}/shipments`;
  await say(page, 'Time to call it: through the gateway, with the key as a **bearer** token.', { step: 'Call the API', num: 11, hold: 0.4 });
  const ok = await curl([`${url}?status=in_transit`, '-H', `Authorization: Bearer ${bearer}`]);
  await terminal(page, {
    title: 'Terminal — curl',
    lines: [{ type: 'command', text: `export API_KEY='${short(bearer)}'` }, { type: 'command', text: `curl -i '${url}?status=in_transit' -H "Authorization: Bearer $API_KEY"` }, ...ok],
  });
  await say(page, '**200 OK** — the gateway checked the key, counted the call against the quota, and passed it on.', { step: 'Call the API', num: 11 });
  await closeTerminal(page);
  const ko = await curl([url], { lines: 3 });
  await terminal(page, { title: 'Terminal — curl', lines: [{ type: 'command', text: `curl -i '${url}'` }, ...ko] });
  await say(page, 'Without a key, the gateway says **no** — before the backend ever sees the call.', { step: 'Call the API', num: 11 });
  await closeTerminal(page);
  await unsay(page);
}

// a few minutes of the traffic of an application: waves of calls, a burst past the rate limit now and
// then, a call without its key; under the daily quota of the plan
async function traffic(bearer, minutes) {
  const end = Date.now() + minutes * 60e3;
  const start = Date.now();
  let n = 0;
  while (Date.now() < end) {
    const k = (Date.now() - start) / (minutes * 60e3);
    const rate = 0.9 + 1.6 * Math.sin(Math.PI * k) + 0.5 * Math.sin(k * 9);
    const r = Math.random();
    if (r < 0.06) await get('/shipments');
    else if (r < 0.08) await Promise.all(Array.from({ length: 13 }, (_, i) => get(`/shipments/shp_${200 + i}`, bearer)));
    else if (r < 0.2) await fetch(`${GATEWAY}${API.contextPath}/shipments`, { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify({ recipient: 'Ada', address: '1 rue de la Paix' }) });
    else await get(r < 0.55 ? '/shipments?status=in_transit' : `/shipments/shp_${100 + Math.floor(Math.random() * 60)}`, bearer);
    n++;
    await sleep(1000 / Math.max(0.3, rate));
  }
  console.log(`  ${n} calls made`);
}

// the calls, once the gateway exported them and the ingester stored them all: the count holds still
async function ingested() {
  let last = -1;
  let still = 0;
  for (let i = 0; i < 180 && still < 5; i++) {
    const { total } = await call('GET', `/workspaces/${WS}/analytics/calls?limit=1`);
    still = total > 0 && total === last ? still + 1 : 0;
    last = total;
    await sleep(1500);
  }
  console.log(`  ${last} calls ingested`);
}

// ------------------------------------------------------------------ part 3: both sides see the traffic

async function followUp(visitor, producerPage, rec, { W, bearer }) {
  await visitor.evaluate(() => window.__video.card({ kicker: 'Part 3 · Both sides', title: 'See the *traffic*', sub: 'The consumer follows their usage; the producer, their subscribers and the analytics of the API — live.' }));
  await sleep(3600);
  rec.pause();
  console.log(`  traffic, ${TRAFFIC_MINUTES} minutes`);
  await traffic(bearer, TRAFFIC_MINUTES);
  await ingested();
  await go(visitor, `${BASE}/${WS}/usage?range=30m`);
  await until(visitor, () => document.body.innerText.includes('Calls'));
  await settle(visitor, 1500);
  rec.resume();
  await sleep(600);
  await uncard(visitor);

  // 12. the consumer's usage
  await say(visitor, 'The consumer sees their own traffic: calls, errors, latency — by application and by API.', { step: 'The consumer’s usage', num: 12, hold: 0.6 });
  await travel(visitor, 800, 500);
  await sleep(1800);
  await scroll(visitor, 560, 1800);
  await sleep(1500);
  await scroll(visitor, 560, 1800);
  await sleep(1500);

  // 13. the producer's subscribers and analytics
  await go(producerPage, `${W}/subscriptions`);
  await settle(producerPage, 600);
  await rec.film(producerPage);
  await say(producerPage, 'On the producer’s side: **Parcel tracker**, on the Free plan, active and synced to the gateway — nobody had to approve it.', { step: 'Your subscribers', num: 13, hold: 0.7 });
  await spotlight(producerPage, { contains: 'Parcel tracker', within: 'tr', minHeight: 20 }, 2400).catch(() => {});
  await unsay(producerPage);
  await go(producerPage, `${W}/analytics?range=30m`);
  await settle(producerPage, 1800);
  await say(producerPage, 'And the **analytics** of the API: every call, by plan, by application, by status — the rate-limited ones too.', { step: 'Your analytics', num: 14, hold: 0.6 });
  await travel(producerPage, 820, 520);
  await sleep(1200);
  await scroll(producerPage, 600, 2000);
  await sleep(1800);
  await scroll(producerPage, 600, 2000);
  await sleep(1800);
  await scroll(producerPage, 700, 2000);
  await sleep(1500);
  await unsay(producerPage);
  await card(producerPage, { kicker: 'That’s it', title: 'An API, live — *in minutes*', sub: 'Designed, published, deployed, subscribed to and measured. Next: AI APIs, MCP servers and event channels — the same console, the same portal.', chips: ['Open source', 'Self-service', 'Built on Otoroshi'] }, 6500);
}

// ------------------------------------------------------------------ the run

await mkdir(OUT, { recursive: true });
await reset();
const rec = await new Recorder(join(WORK, 'frames')).init();
const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox', '--hide-scrollbars'] });
try {
  const page = await stage(browser, rec);
  console.log('part 1, the producer');
  const made = await producer(page, rec);
  const visitor = await stage(browser, rec);
  console.log('part 2, the consumer');
  await consumer(visitor, rec);
  const creds = await credentials(made.apiId);
  await calls(visitor, creds);
  console.log('part 3, the traffic');
  await followUp(visitor, page, rec, { ...made, bearer: creds.bearer });
  await rec.stop();
} catch (e) {
  for (const [i, pg] of (await browser.pages()).entries()) await pg.screenshot({ path: join(WORK, `failed-${i}.jpg`), type: 'jpeg' }).catch(() => {});
  console.error(`failed — the pages are in ${WORK}`);
  throw e;
} finally {
  await browser.close();
}
const file = join(OUT, 'expose-and-consume.mp4');
const ms = await assemble(rec, file, { crf: 26 });
// its poster: the title card
await ffmpeg(['-ss', '3', '-i', file, '-frames:v', '1', '-q:v', '3', join(OUT, 'expose-and-consume.jpg')]);
console.log(`${file}: ${Math.round(ms / 1000)} s`);
