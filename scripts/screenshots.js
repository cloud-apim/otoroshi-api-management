#!/usr/bin/env bun
// Captures the screens of the console and of the portal, for the documentation's screens tour.
//
//   bun run screenshots                       every chapter (needs the dev stack with demo data, and a local chromium)
//   bun run screenshots console-audit         a chapter, and the chapters of some screens: console-api-overview,
//                                             portal-mcp-* — after a change of the interface, the screens it shows
//   bun run screenshots --list [names…]       the chapters, or the ones these names take, and their screens
//
// The tour is made of chapters, each starting from a known state — signed in as who it needs, the light
// theme, in English, the window 1440×900 —, so that one is taken again alone. A screen is written only
// when it changed: identical to its file, or differing by a few pixels — a minute that went by, a relative
// date — (--tolerance=<pixels>, 50 by default), the file is kept, so that the repository only gets the
// screens that really changed. --force writes them all; --prune removes the screens no chapter takes any more.
//
// env: APIM_URL (http://localhost:9000), CHROMIUM (/usr/bin/chromium), OUT (documentation/static/img/screens)
//      APIM_ADMIN_EMAIL / APIM_ADMIN_PASSWORD, APIM_PORTAL_EMAIL / APIM_PORTAL_PASSWORD

import puppeteer from 'puppeteer-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.APIM_URL || 'http://localhost:9000';
const OUT = process.env.OUT || join(import.meta.dir, '..', 'documentation', 'static', 'img', 'screens');
const ADMIN = { email: process.env.APIM_ADMIN_EMAIL || 'admin@otoroshi.io', password: process.env.APIM_ADMIN_PASSWORD || 'password' };
const CONSUMER = { email: process.env.APIM_PORTAL_EMAIL || 'carol@shop.test', password: process.env.APIM_PORTAL_PASSWORD || 'carol-password' };
// a viewer of the workspace, made by this script when it is missing: the console of the business
const VIEWER = { email: process.env.APIM_VIEWER_EMAIL || 'vera@business.test', password: process.env.APIM_VIEWER_PASSWORD || 'vera-password', name: 'Vera, business' };
// a member of the portal of the showcase whose season pass ends soon (scripts/demo-showcase.js)
const SEASON = { email: 'lea@stormwatch.test', password: 'lea-password' };
// a person who asks to join the portal of the showcase (scripts/demo-showcase.js)
const JOINER = { email: process.env.APIM_JOINER_EMAIL || 'nina@bookworms.test', password: process.env.APIM_JOINER_PASSWORD || 'nina-password' };
const WS = 'default';
const W = `/backoffice/ws/${WS}`;
const P = `/${WS}`;

const ARGS = process.argv.slice(2);
const FORCE = ARGS.includes('--force');
const PRUNE = ARGS.includes('--prune');
const TOLERANCE = parseInt(ARGS.find((a) => a.startsWith('--tolerance='))?.split('=')[1] ?? '50', 10);
const INDEX = join(OUT, 'index.json');
const GALLERY = join(import.meta.dir, '..', 'documentation', 'docs', 'screens.mdx');

const shots = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function settle(page, ms = 700) {
  await page.waitForNetworkIdle({ idleTime: 300, timeout: 8000 }).catch(() => {});
  await sleep(ms);
}

// file names are stable, so the documentation pages can show a screen; the order of the tour is the order
// of its chapters, kept in index.json. A screen that did not change keeps its file.
let current = null;
let comparer = null;
const tally = { new: 0, updated: 0, unchanged: 0 };
async function shot(page, name, title, { full = true } = {}) {
  await settle(page);
  const file = `${name}.png`;
  const png = Buffer.from(await page.screenshot({ fullPage: full }));
  const verdict = await keep(join(OUT, file), png);
  tally[verdict.split(' ')[0]]++;
  shots.push({ file, title, chapter: current });
  console.log(`  ${file} — ${verdict}`);
}

// writes a screen unless its file shows the same: the same bytes, or as many pixels apart as the tolerance
async function keep(path, png) {
  const before = existsSync(path) ? readFileSync(path) : null;
  if (before && !FORCE) {
    if (before.equals(png)) return 'unchanged';
    const apart = await pixelsApart(before, png);
    if (apart >= 0 && apart <= TOLERANCE) return `unchanged (${apart} pixels apart, kept)`;
    await writeFile(path, png);
    return apart < 0 ? 'updated (another size)' : `updated (${apart} pixels apart)`;
  }
  await writeFile(path, png);
  return before ? 'updated (forced)' : 'new';
}

// how many pixels two screens have apart, read by the browser (-1: not the same size)
async function pixelsApart(a, b) {
  return comparer.evaluate(
    async (a, b) => {
      const read = async (b64) => {
        const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const canvas = new OffscreenCanvas(img.width, img.height);
        const g = canvas.getContext('2d');
        g.drawImage(img, 0, 0);
        return { w: img.width, h: img.height, px: g.getImageData(0, 0, img.width, img.height).data };
      };
      const [x, y] = await Promise.all([read(a), read(b)]);
      if (x.w !== y.w || x.h !== y.h) return -1;
      let n = 0;
      for (let i = 0; i < x.px.length; i += 4)
        if (Math.abs(x.px[i] - y.px[i]) > 8 || Math.abs(x.px[i + 1] - y.px[i + 1]) > 8 || Math.abs(x.px[i + 2] - y.px[i + 2]) > 8) n++;
      return n;
    },
    a.toString('base64'),
    b.toString('base64')
  );
}

// Scalar renders its sections as they come into view: scrolled through, then back to the top, a full
// page shows all of them
async function scrollThrough(page) {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < height; y += 500) {
    await page.evaluate((y) => window.scrollTo(0, y), y);
    await sleep(120);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(400);
}

async function go(page, path) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' });
  await settle(page);
}

// clicks the first visible element whose text (or aria-label) matches
async function click(page, text, { selector = 'button, a, [role=tab], summary, tr.clickable' } = {}) {
  const done = await page.evaluate(
    (text, selector) => {
      const els = [...document.querySelectorAll(selector)].filter((e) => e.offsetParent !== null);
      const label = (e) => e.getAttribute('aria-label') || '';
      const el =
        els.find((e) => label(e) === text || e.innerText.trim() === text) ||
        els.find((e) => e.innerText.trim().startsWith(text) || (text && label(e).startsWith(text)));
      if (!el) return false;
      el.click();
      return true;
    },
    text,
    selector
  );
  if (!done) console.warn(`    ! nothing to click for "${text}"`);
  await settle(page, 500);
  return done;
}

// clicks the n-th visible element matching a selector (and a text, when given)
async function clickNth(page, selector, n, text = null) {
  const done = await page.evaluate(
    (selector, n, text) => {
      const els = [...document.querySelectorAll(selector)].filter((e) => e.offsetParent !== null && (text === null || e.innerText.trim() === text));
      if (!els[n]) return false;
      els[n].click();
      return true;
    },
    selector,
    n,
    text
  );
  if (!done) console.warn(`    ! nothing to click for ${selector} #${n}`);
  await settle(page, 500);
  return done;
}

// waits for the code editors (Monaco, loaded on first use) to be rendered
async function editors(page) {
  await page.waitForSelector('.code-editor .monaco-editor .view-lines', { timeout: 15000 }).catch(() => console.warn('    ! no code editor rendered'));
  await settle(page, 600);
}

// the selectors of a subscription to try an API with (Try it with, Fill with the credentials of): the
// first subscription of the visitor chosen
async function withSubscription(page) {
  const selects = await page.$$('select');
  for (const sel of selects) {
    const value = await sel.evaluate((el) => {
      const first = el.options[0]?.textContent || '';
      return /Placeholders|No subscription/.test(first) && el.options.length > 1 ? el.options[1].value : null;
    });
    if (value) await sel.select(value);
  }
  await settle(page, 600);
}

// an element at the top of the window, below the fixed header of the portal
async function belowHeader(page, selector) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 90);
  }, selector);
  await settle(page, 400);
}

// the subscription of an application to the AI API of the demo: its live quotas shown, its budget among them
async function appBudget(page) {
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('.card')].find((c) => /Assistant v/.test(c.textContent));
    [...(card?.querySelectorAll('button') || [])].find((b) => /Show live quotas/.test(b.textContent))?.click();
  });
  await page.waitForFunction(() => /AI budget/.test(document.body.innerText), { timeout: 10000 }).catch(() => console.warn('    ! no AI budget shown'));
  await settle(page, 600);
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && /^AI budget/.test(e.textContent.trim()));
    el?.scrollIntoView({ block: 'center' });
  });
  await settle(page, 400);
}

// an option of the n-th select of the open dialog: the one whose text has `label`, its first choice otherwise
async function pickInModal(page, nth, label = null) {
  const sel = (await page.$$('.modal select'))[nth];
  if (!sel) return console.warn(`    ! no select #${nth} in the dialog`);
  const value = await sel.evaluate((el, label) => [...el.options].find((o, i) => (label ? o.textContent.includes(label) : i === 1 && o.value))?.value, label);
  if (value) await sel.select(value);
  await settle(page, 500);
}

// the first element of the page with that text, or the last one ({ last: true }), its top at the top ({ block: 'start' })
async function scrollTo(page, text, { last = false, block = 'center' } = {}) {
  await page.evaluate(
    (text, last, block) => {
      const all = [...document.querySelectorAll('label, .bold, h3, .s-label, .label')].filter((e) => e.innerText.trim() === text);
      (last ? all[all.length - 1] : all[0])?.scrollIntoView({ block });
    },
    text,
    last,
    block
  );
  await settle(page, 300);
}

async function api(page, path, method = 'GET', body) {
  return page.evaluate(
    async (path, method, body) => {
      const r = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return r.json();
    },
    path,
    method,
    body
  );
}

async function theme(page, value) {
  await page.evaluate((v) => localStorage.setItem('apim.theme', v), value);
}

// where a chapter starts: the window 1440×900, the light theme, in English, signed out of the portals, and
// signed in to the console as `as` — an administrator by default, no one with null
async function begin(page, { as = ADMIN } = {}) {
  await page.setViewport({ width: 1440, height: 900 });
  if (!page.url().startsWith(BASE)) await go(page, '/backoffice/');
  await page.evaluate(() => {
    localStorage.setItem('apim.theme', 'light');
    localStorage.setItem('apim.console.lang', 'en');
    localStorage.setItem('apim.portal.lang', 'en');
    sessionStorage.removeItem('apim.portal.preview');
  });
  for (const base of ['/backoffice/api', `${P}/front/api`, '/showcase/front/api']) await api(page, `${base}/auth/logout`, 'POST', {}).catch(() => null);
  if (as) await api(page, '/backoffice/api/auth/login', 'POST', as);
}

// a chapter of the portal: signed out of the console, signed in to the portal of the workspace as `as`
async function beginPortal(page, { as = null } = {}) {
  await begin(page, { as: null });
  if (as) await api(page, `${P}/front/api/auth/login`, 'POST', as);
}

// what the chapters of the console read of the demo data, once, as an administrator
let demoData = null;
async function demo(page) {
  if (demoData) return demoData;
  const books = await api(page, `/backoffice/api/workspaces/${WS}/apis/books`);
  const subs = await api(page, `/backoffice/api/workspaces/${WS}/subscriptions`);
  const apps = await api(page, `/backoffice/api/workspaces/${WS}/applications`);
  demoData = {
    books,
    A: `${W}/apis/${books.id}`,
    subs,
    bookSub: subs.find((s) => s.api_slug === 'books' && s.status === 'active') || subs[0],
    pendingSub: subs.find((s) => s.status === 'pending'),
    app: apps.find((a) => a.name === 'Carol shop') || apps[0],
    groups: await api(page, `/backoffice/api/workspaces/${WS}/policy-groups`),
    typed: Object.fromEntries(((await api(page, `/backoffice/api/workspaces/${WS}/apis`)) || []).filter((a) => a.type && a.type !== 'http').map((a) => [a.type, a])),
  };
  return demoData;
}

// the chapters, in the order of the tour
const CHAPTERS = [];
const chapter = (name, run) => CHAPTERS.push({ name, run });

chapter('console-home', async (page) => {
  await begin(page, { as: null });
  await go(page, '/backoffice/');
  await shot(page, 'console-login', 'Console — sign in (local accounts and the OIDC provider)', { full: false });
  await api(page, '/backoffice/api/auth/login', 'POST', ADMIN);

  const books = await api(page, `/backoffice/api/workspaces/${WS}/apis/books`);
  const subs = await api(page, `/backoffice/api/workspaces/${WS}/subscriptions`);
  const bookSub = subs.find((s) => s.api_slug === 'books' && s.status === 'active') || subs[0];
  const pendingSub = subs.find((s) => s.status === 'pending');
  const apps = await api(page, `/backoffice/api/workspaces/${WS}/applications`);
  const app = apps.find((a) => a.name === 'Carol shop') || apps[0];
  const groups = await api(page, `/backoffice/api/workspaces/${WS}/policy-groups`);

  await go(page, W);
  await shot(page, 'console-home', 'Home — what needs attention, traffic, recent activity');
  await page.keyboard.down('Control');
  await page.keyboard.press('k');
  await page.keyboard.up('Control');
  await sleep(300);
  await page.keyboard.type('book', { delay: 40 });
  await shot(page, 'console-search', 'Search (⌘K) — workspaces, pages and objects', { full: false });
  await page.keyboard.press('Escape');
  await click(page, 'switch workspace');
  await shot(page, 'console-workspace-selector', 'The workspace selector opens the sidebar', { full: false });
  await page.keyboard.press('Escape');
  await go(page, W);
  await click(page, 'user menu', { selector: 'button[aria-haspopup=menu]' });
  await shot(page, 'console-user-menu', 'The menu of the person signed in — notifications (with their indicator), theme, tokens, sign out', { full: false });
  await page.keyboard.press('Escape');
  await page.mouse.click(900, 450);
  await go(page, `${W}/notifications?filter=all`);
  await shot(page, 'console-notifications', 'Notifications — read and marked done by each person, even those addressed to a team');
});

chapter('console-apis', async (page) => {
  await begin(page);
  await go(page, `${W}/apis`);
  await shot(page, 'console-apis', 'APIs — lifecycle, deployment state, plans and subscriptions');
  await click(page, 'New API');
  await shot(page, 'console-new-api', 'New API — its type (HTTP, AI inference, MCP server, event broker: the ones the extensions of the gateway serve), created as a draft, end to end', { full: false });
  await go(page, `${W}/apis`);
  await click(page, 'Adopt from gateway');
  await shot(page, 'console-adopt', 'Adopt mode — take over an Api that already runs on the gateway', { full: false });
  // promotion: the deployed snapshot of Petstore, taken by another workspace as by the next
  // installation — the dry run only
  const promotion = await api(page, `/backoffice/api/workspaces/${WS}/apis/petstore/snapshots/deployed/promotion`);
  const promotionFile = join(OUT, '..', 'petstore-promotion.json');
  await writeFile(promotionFile, JSON.stringify(promotion));
  await go(page, '/backoffice/ws/gitops/apis');
  await click(page, 'Promote a snapshot');
  await (await page.$('.modal input[type=file]')).uploadFile(promotionFile);
  await sleep(1500);
  await shot(page, 'console-promote', 'Promotion — the same snapshot on the next installation, after its dry run', { full: false });
  await (await import('node:fs/promises')).unlink(promotionFile);
});

chapter('console-api', async (page) => {
  await begin(page);
  const { A } = await demo(page);
  await go(page, A);
  await shot(page, 'console-api-overview', 'API — how to call it, plans, effective resolution order');
  // the API as a file: a document for a remote catalog or the command line, or a resource of Kubernetes
  await click(page, 'Export');
  await click(page, 'Kubernetes');
  await settle(page, 1200);
  await shot(page, 'console-api-export', 'API — exported as a file: the document of a remote catalog or the command line, or a resource Api of Kubernetes', { full: false });
  await page.keyboard.press('Escape');
  await go(page, `${A}/resources`);
  await shot(page, 'console-api-resources', 'API — entrypoint and resources (projected as routes)');
  await click(page, 'edit');
  await shot(page, 'console-api-resource-edit', 'API — editing a resource', { full: false });
  await page.keyboard.press('Escape');
  // designed from its OpenAPI specification: the draft's, read again — nothing applied
  await click(page, 'From an OpenAPI…');
  await click(page, 'Read it');
  await settle(page, 800);
  await page.type('.modal input[placeholder^="https://backend"]', 'http://echo:8080/v1');
  await settle(page, 1500);
  // the design and what the draft becomes, at the bottom of the window
  await page.evaluate(() => document.querySelector('.modal-body')?.scrollTo(0, 10000));
  await settle(page, 300);
  await shot(page, 'console-api-from-openapi', 'API — designed from its OpenAPI specification: its exposure, its backend, a resource per path, and what the backend receives', { full: false });
  await click(page, 'Cancel');
  await go(page, `${A}/backends`);
  await shot(page, 'console-api-backends', 'API — backends (infrastructure, never the offer)');
  await click(page, 'edit');
  await shot(page, 'console-api-backend-edit', 'API — editing a backend', { full: false });
  await go(page, `${A}/adopted`);
  await shot(page, 'console-api-adopted-routes', 'API — adopted routes: routes another team wrote on the gateway for the APIs only, answering under the base URL of the API', { full: false });
});

chapter('console-flows', async (page) => {
  await begin(page);
  await go(page, `${W}/apis/petstore/flows`);
  await shot(page, 'console-api-flows', 'API — policy flows: Otoroshi plugins in order, a shared policy group pinned to a version, a flow for one plan');
  await page.setViewport({ width: 1440, height: 1080 });
  await clickNth(page, '[aria-label=edit]', 1);
  await shot(page, 'console-api-plugin-edit', 'Editing a plugin of a flow — a form generated from the description the gateway gives of the plugin', { full: false });
  await clickNth(page, '.seg button', 0, 'JSON');
  await editors(page);
  await shot(page, 'console-api-plugin-json', 'Editing a plugin — the same configuration as JSON, in a code editor', { full: false });
  await click(page, 'Cancel');
  await click(page, 'Add plugin');
  await page.type('[aria-label="search plugins"]', 'compression');
  await click(page, 'Brotli compression', { selector: '.palette-item' });
  await shot(page, 'console-api-plugin-add', "Adding a plugin — the gateway's catalog, and the plugin chosen with its default configuration", { full: false });
  await click(page, 'Cancel');
  await click(page, 'Add plugin');
  await page.type('[aria-label="search plugins"]', 'apikeys');
  await click(page, 'Apikeys', { selector: '.palette-item' });
  await click(page, 'Extractors', { selector: 'button' });
  await shot(page, 'console-api-plugin-form', 'A generated form — nested groups, switches, lists, as the gateway describes the plugin', { full: false });
  await click(page, 'Cancel');
  await page.setViewport({ width: 1440, height: 900 });
});

chapter('console-plans', async (page) => {
  await begin(page);
  const { A } = await demo(page);
  await go(page, `${W}/apis/petstore/plans`);
  await click(page, 'Subscription metadata');
  await shot(page, 'console-api-subscription-fields', 'API — plans: the metadata fields of the subscriptions of every plan, asked in the request form and put on their keys', { full: false });
  await page.keyboard.press('Escape');
  await clickNth(page, 'button', 1, 'Edit');
  await scrollTo(page, 'Plan plugins');
  await shot(page, 'console-plan-flow', 'Plan editor — the flow a plan adds on top of the route, for its consumers only', { full: false });
  await click(page, 'Subscription metadata', { selector: '[role=tab]' });
  await shot(page, 'console-plan-subscription-fields', 'Plan editor — the metadata of its subscriptions: the workspace’s and the API’s above, its own below — a value written in hard on its keys', { full: false });

  await go(page, `${A}/plans`);
  await shot(page, 'console-api-plans', 'API — plans: the policy lives here');
  await click(page, 'Edit');
  await shot(page, 'console-plan-general', 'Plan editor — general', { full: false });
  for (const [tab, name, title] of [
    ['Access', 'console-plan-access', 'Plan editor — access: auth mechanism, selection'],
    ['Limits', 'console-plan-limits', 'Plan editor — limits: rate, quotas, resources, failure strategies'],
    ['Threat protection', 'console-plan-threats', 'Plan editor — threat protection: the Threat Protection Suite on the calls of the plan, its policies referenced'],
    ['Catalogue & approval', 'console-plan-catalogue', 'Plan editor — catalogue and approval: never projected'],
    ['Pricing', 'console-plan-pricing', 'Plan editor — pricing'],
  ]) {
    await click(page, tab, { selector: '[role=tab]' });
    await shot(page, name, title, { full: false });
  }
  // the gateway objects a plan derives, shown on the editor without saving: the trusted CA of an
  // mtls plan, the authorization server of an oauth2-remote plan
  await click(page, 'Access', { selector: '[role=tab]' });
  await page.select('.drawer .setting select', 'mtls');
  await click(page, 'Trust a CA');
  await page.waitForSelector('.modal .code-editor .monaco-editor .view-lines', { timeout: 15000 }).catch(() => console.warn('    ! no code editor rendered'));
  // pasted, as a person does: Monaco reads the clipboard of the focused edit context
  await page.click('.modal .code-editor .monaco-editor .view-lines');
  await page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, readFileSync(join(import.meta.dir, '..', 'test', 'fixtures', 'atlas-partner-ca.pem'), 'utf8').trim());
  await settle(page, 900);
  await shot(page, 'console-plan-trust-ca', 'Trusting a CA in an mtls plan — read by the product, with the DN Otoroshi will compare', { full: false });
  await click(page, 'Trust it');
  await shot(page, 'console-plan-mtls', 'An mtls plan — its trusted CAs, derived as certificates of the gateway', { full: false });
  await page.select('.drawer .setting select', 'oauth2-remote');
  await clickNth(page, '.drawer .seg button', 0, 'Describe it');
  await page.type('.drawer input[placeholder="https://idp.example/realms/partners"]', 'http://oidc.oto.tools:8090/default');
  await click(page, 'Discover');
  await shot(page, 'console-plan-oauth2-remote', 'An oauth2-remote plan — the authorization server described, its auth module derived', { full: false });

});

chapter('console-documentation', async (page) => {
  await begin(page);
  const { books, A } = await demo(page);
  await go(page, `${A}/documentation`);
  await editors(page);
  await shot(page, 'console-api-docs', 'API — multilingual documentation pages, in Markdown in a code editor');
  await go(page, `${A}/openapi`);
  await editors(page);
  await shot(page, 'console-api-openapi', 'API — OpenAPI specification, in a code editor', { full: false });
  const orders = await api(page, `/backoffice/api/workspaces/${WS}/apis/orders-events`);
  if (orders?.id) {
    await go(page, `${W}/apis/${orders.id}/asyncapi`);
    await editors(page);
    await shot(page, 'console-api-asyncapi', 'API — AsyncAPI specification of an event-driven api, and its channels', { full: false });
  }
  const shopEvents = await api(page, `/backoffice/api/workspaces/${WS}/apis/shop-events`);
  if (shopEvents?.id) {
    await go(page, `${W}/apis/${shopEvents.id}/asyncapi`);
    await editors(page);
    await shot(page, 'console-api-asyncapi-events', 'API — the AsyncAPI of an event broker api: the events of its channels, from the AsyncAPI of the stream of its broker, matched to the channels of the gateway', { full: false });
  }
  const tools = await api(page, `/backoffice/api/workspaces/${WS}/apis/platform-tools`);
  if (tools?.id) {
    await go(page, `${W}/apis/${tools.id}/mcp-descriptor`);
    await editors(page);
    await shot(page, 'console-api-mcp-descriptor', 'API — the MCP descriptor of an MCP server: what its server lists (tools/list), listed by the deployed server, for the reference of the portal', { full: false });
  }
  await go(page, `${A}/catalogue`);
  await shot(page, 'console-api-catalogue', 'API — its place in the catalogue of the portal (categories, featured), and the reviews of its consumers');
  await go(page, `${A}/announcements`);
  await shot(page, 'console-api-announcements', 'API — its announcements, like a blog on its page in the portal, its subscribers told');
  const announced = await api(page, `/backoffice/api/workspaces/${WS}/apis/${books.id}/announcements`);
  // the one of the demo, whatever else was published by hand since
  const announcement = announced?.find((n) => n.title.startsWith('Search by author')) || announced?.at(-1);
  if (announcement) {
    await go(page, `${A}/announcements/${announcement.id}`);
    await click(page, 'Edit');
    await editors(page);
    await shot(page, 'console-api-announcement', 'API — an announcement on its page, written in Markdown — Edit, Preview —', { full: false });
  }
});

chapter('console-api-subscriptions', async (page) => {
  await begin(page);
  const { A, bookSub } = await demo(page);
  await go(page, `${A}/subscriptions`);
  await shot(page, 'console-api-subscriptions', 'API — its subscriptions');
  if (bookSub) {
    await go(page, `${A}/subscriptions?open=${bookSub.id}`);
    await shot(page, 'console-subscription-drawer', 'Subscription — request, credentials, lifecycle, transfer', { full: false });
    await scrollTo(page, 'Metadata', { block: 'start' });
    await shot(page, 'console-subscription-metadata', 'Subscription — its metadata: its fields, the ones given by hand on its keys, what its keys carry', { full: false });
  }
  // a subscription granted from the console, on behalf of a user of the portal
  await go(page, `${A}/subscriptions`);
  await click(page, 'Subscribe an application');
  await pickInModal(page, 0);
  await click(page, 'A user of the portal', { selector: '.modal .seg button' });
  await pickInModal(page, 1, CONSUMER.email);
  await pickInModal(page, 2);
  await shot(page, 'console-grant', 'Subscribe an application — granted by a producer, for themselves or on behalf of a user of the console or of the portal: the validation skipped or not, a paid plan offered or paid by the consumer', { full: false });
  await page.keyboard.press('Escape');
});

chapter('console-deployment', async (page) => {
  await begin(page);
  const { books, A } = await demo(page);
  await go(page, `${A}/deployment`);
  await shot(page, 'console-api-deployment', 'API — deployed state, gateway drift, snapshots (rollback), history');
  await click(page, 'View');
  await editors(page);
  await shot(page, 'console-snapshot', 'A snapshot on its page — immutable, read only, exported, deployed or rolled back to', { full: false });
  await go(page, A);
  await click(page, 'Deploy');
  await shot(page, 'console-deploy-dry-run', 'Deploy — the diff is always shown first', { full: false });

  // a harmless pending change, to show the publication dialog, then reverted
  const original = books.description;
  await api(page, `/backoffice/api/workspaces/${WS}/apis/${books.id}`, 'PUT', { description: `${original} — reference API` });
  await go(page, A);
  await shot(page, 'console-api-out-of-sync', 'The gap between the draft and what runs is always shown', { full: false });
  await click(page, 'Publish');
  await shot(page, 'console-publish', 'Publish — changes since the last snapshot, validation', { full: false });
  await api(page, `/backoffice/api/workspaces/${WS}/apis/${books.id}`, 'PUT', { description: original });

  await go(page, `${A}/test`);
  await click(page, 'Send');
  await sleep(800);
  await editors(page);
  await shot(page, 'console-api-test', 'Test — a request tried through the gateway, with the credentials of a subscription and the trace of the policies');
  await go(page, `${A}/analytics?range=7d`);
  await page.setViewport({ width: 1440, height: 1500 });
  await shot(page, 'console-api-analytics', 'API — analytics, in the catalogue vocabulary', { full: false });
  await page.setViewport({ width: 1440, height: 900 });
  await go(page, `${A}/settings`);
  await click(page, 'Technical details', { selector: 'summary' });
  await shot(page, 'console-api-settings', 'API — settings, versions, technical details (the escape hatch), danger zone');

});

chapter('console-typed', async (page) => {
  await begin(page);
  const { typed } = await demo(page);
  // the APIs of the extensions (scripts/demo-typed.js): an AI inference API, an MCP server, an event
  // broker proxy — their backends, the limits of their plans, their own figures
  const LIMITS = { ai: 'AI budget', mcp: 'Tool calls', events: 'Events published' };
  for (const [type, label] of [
    ['ai', 'an AI inference API'],
    ['mcp', 'an MCP server'],
    ['events', 'an event broker proxy'],
  ]) {
    const t = typed[type];
    if (!t) continue;
    const T = `${W}/apis/${t.id}`;
    if (type === 'ai') {
      await go(page, T);
      await shot(page, 'console-ai-api', 'An AI inference API — its OpenAI-compatible endpoints under its base URL, its plans', { full: false });
    }
    await go(page, `${T}/backends`);
    await click(page, 'edit');
    await shot(
      page,
      `console-${type}-backend`,
      {
        ai: 'AI inference API — its backend: the providers and the models of the gateway it serves, its presets',
        mcp: 'MCP server — its backend: an MCP virtual server of the gateway, its tools and connectors its own',
        events: 'Event broker proxy — its backend: its channels, their operations, their broker connection and their options',
      }[type],
      { full: false }
    );
    // a provider created where it is missing: a shared entity of the workspace, from the template of the gateway
    if (type === 'ai') {
      await click(page, 'New provider');
      // its name has the focus
      await settle(page, 400);
      await page.keyboard.type('Team Mistral');
      await settle(page, 1200);
      await shot(page, 'console-backend-new-entity', 'AI inference API — a provider created from its backend: a shared entity of the workspace, from the template of the gateway, published at once and chosen', { full: false });
      await page.keyboard.press('Escape');
    }
    await page.keyboard.press('Escape');
    // what an API opens to the public: GET /models of the AI API of the demo
    if (type === 'ai') {
      await go(page, `${T}/resources`);
      await shot(page, 'console-api-public', 'API — its public endpoints: what is called without a credential (GET /models of an AI inference API), and the limits of their callers');
      await click(page, 'edit');
      // the setting of the resource at the top of the dialog: public, or some endpoints of its plugin
      await page.evaluate(() => [...document.querySelectorAll('.modal-body label')].find((l) => l.innerText.trim() === 'Public')?.scrollIntoView({ block: 'start' }));
      await settle(page, 300);
      await shot(page, 'console-resource-public', 'A resource — called without a credential, or some endpoints of the plugin of its backend: GET /models of an AI inference API', { full: false });
      await page.keyboard.press('Escape');
    }
    // what the keys of its plan may use: its models, its tools and scopes, its channels
    const RIGHTS = { ai: ['Models', 'Selected models'], mcp: ['Tools', 'Selected tools'], events: ['Channels', 'Selected channels'] }[type];
    await go(page, `${T}/plans`);
    await click(page, 'Edit');
    await click(page, RIGHTS[0], { selector: '[role=tab]' });
    await click(page, RIGHTS[1], { selector: '.drawer .seg button' });
    await settle(page, 600);
    await shot(
      page,
      `console-plan-${RIGHTS[0].toLowerCase()}`,
      {
        ai: 'A plan of an AI inference API — the models its keys may call: all, selected, or rules allowed and blocked',
        mcp: 'A plan of an MCP server — the tools its keys see and call, and the scopes they carry',
        events: 'A plan of an event broker proxy — the channels and the operations its keys may do',
      }[type],
      { full: false }
    );
    await page.keyboard.press('Escape');
    // a subscription with its own access and limits: Carol's to the AI API, in the demo
    if (type === 'ai') {
      const own = ((await api(page, `/backoffice/api/workspaces/${WS}/subscriptions?api=${t.id}`)) || []).find((x) => Object.keys(x.overrides || {}).length);
      if (own) {
        await go(page, `${T}/subscriptions?open=${own.id}`);
        await page.evaluate(() => [...document.querySelectorAll('.drawer .label')].find((l) => l.innerText.trim() === 'Access')?.scrollIntoView({ block: 'start' }));
        await settle(page, 400);
        await shot(page, 'console-subscription-own', 'A subscription with its own access and limits — the models its keys may call and its AI budget, instead of its plan’s', { full: false });
      }
    }
    await go(page, `${T}/plans`);
    await click(page, 'Edit');
    await click(page, 'Limits', { selector: '[role=tab]' });
    await scrollTo(page, LIMITS[type]);
    await shot(
      page,
      `console-plan-${type === 'ai' ? 'ai-budget' : type === 'mcp' ? 'tool-calls' : 'events-quotas'}`,
      {
        ai: 'Plan editor — the AI budget of each subscription: tokens and dollars over a period, blocking or alerting — described, or a budget of the gateway',
        mcp: 'Plan editor — the quotas of tool calls of each subscription: a minute, a day, a month',
        events: 'Plan editor — the quotas of the events each subscription publishes and consumes: a minute, a day, a month',
      }[type],
      { full: false }
    );
    await page.keyboard.press('Escape');
    if (type === 'ai') {
      // one counted by its plan's budget: its top-ups, the link to its plan
      const all = (await api(page, `/backoffice/api/workspaces/${WS}/subscriptions?api=${t.id}`)) || [];
      const sub = all.find?.((s) => s.status === 'active' && !Object.keys(s.overrides || {}).length) || all.find?.((s) => s.status === 'active');
      if (sub) {
        await go(page, `${T}/subscriptions?open=${sub.id}`);
        // its panel, below its Limits — which have an AI budget too
        await scrollTo(page, 'AI budget', { last: true, block: 'start' });
        await shot(page, 'console-subscription-budget', 'The AI budget of a subscription — its period, what it spent and has left, its top-ups, its calls by model; its consumption reset, a top-up given', { full: false });
      }
    }
    // its own figures, view by view: the overview, then the others
    const VIEWS = {
      ai: [
        ['', 'console-ai-analytics', 'AI inference API — its overview: spend, completions, tokens (in, out, reasoning, from the cache), latency and failures against the period before; its models over time; the subscriptions closest to their budget'],
        ['models', 'console-ai-models', 'AI inference API — its models (calls, tokens, spend, cache, p95, failures), what was called, its subscriptions, what moved most against the period before'],
        ['performance', 'console-ai-performance', 'AI inference API — its performance: the percentiles of a completion, its failures, the answers cut by a filter or the length, its most frequent errors'],
        ['footprint', 'console-ai-footprint', 'AI inference API — its environmental footprint, as the LLM extension estimates it: emissions (and making the hardware), energy, water, by model'],
      ],
      mcp: [
        ['', 'console-mcp-analytics', 'MCP server — its overview: its messages, tool calls, failures, p95 and clients against the period before; its tool calls by tool over time; the most called, failing and slowest tools'],
        ['tools', 'console-mcp-tools', 'MCP server — its tools: their errors (the protocol’s or the tool’s), their percentiles, the failure rate over time, the most frequent errors'],
        ['clients', 'console-mcp-clients', 'MCP server — its clients (Claude, ChatGPT, Cursor…), the methods of the protocol, its subscriptions'],
      ],
      events: [
        ['', 'console-events-analytics', 'Event broker proxy — its overview: events published, consumed, refused, publish latency, subscriptions open against the period before; the busiest channels, topics, subscriptions'],
        ['brokers', 'console-events-brokers', 'Event broker proxy — its brokers, their kinds, the gateway nodes, the changes of state of the connections (their outages)'],
        ['events', 'console-events-types', 'Event broker proxy — its events by type, content type and topic'],
      ],
    }[type];
    await page.setViewport({ width: 1440, height: 1100 });
    for (const [tv, name, title] of VIEWS) {
      await go(page, `${T}/analytics?range=7d${tv ? `&tv=${tv}` : ''}`);
      await settle(page, 600);
      await page.evaluate(() => document.querySelector('#typed-usage')?.scrollIntoView({ block: 'start' }));
      await settle(page, 400);
      await shot(page, name, title, { full: false });
    }
    await page.setViewport({ width: 1440, height: 900 });
  }
});

chapter('console-shared', async (page) => {
  await begin(page);
  const { groups } = await demo(page);
  await go(page, `${W}/policy-groups`);
  await shot(page, 'console-policy-groups', 'Shared policy groups');
  if (groups[0]) {
    await go(page, `${W}/policy-groups/${groups[0].id}`);
    await shot(page, 'console-policy-group', 'A policy group — draft, versions, the apis that use it and lag behind');
  }
  await go(page, `${W}/shared-resources`);
  await shot(page, 'console-shared-resources', 'Shared resources — an authorization server described once, pinned by the plans');
  const resources = await api(page, `/backoffice/api/workspaces/${WS}/shared-resources`);
  const server = resources.find((r) => r.kind === 'authorization-server');
  if (server) {
    await go(page, `${W}/shared-resources/${server.id}`);
    await shot(page, 'console-shared-resource', 'A shared resource — its draft, its versions, the plans that pin it');
  }
  const entity = resources.find((r) => r.kind === 'gateway-entity');
  if (entity) {
    await go(page, `${W}/shared-resources/${entity.id}`);
    await editors(page);
    await shot(page, 'console-shared-entity', 'A shared entity — an auth module the workspace owns: its YAML, written to the gateway when published, what references it, its versions');
  }
  await go(page, `${W}/dictionaries`);
  await shot(page, 'console-dictionaries', 'Dictionaries — named values given to the expression language of the gateway');
  const dicts = await api(page, `/backoffice/api/workspaces/${WS}/dictionaries`);
  if (dicts[0]) {
    await go(page, `${W}/dictionaries/${dicts[0].id}`);
    await editors(page);
    await shot(page, 'console-dictionary', 'A dictionary — its values, and the expression that reads each of them');
  }
});

chapter('console-consumers', async (page) => {
  await begin(page);
  const { pendingSub, app } = await demo(page);
  await go(page, `${W}/applications`);
  await shot(page, 'console-applications', 'Applications');
  if (app) {
    await go(page, `${W}/applications/${app.id}`);
    await shot(page, 'console-application', 'An application and its subscriptions');
    await click(page, 'Identity', { selector: 'button' });
    await shot(page, 'console-application-identity', 'An application — expected client_id, one API key for every API, certificates, metadata');
  }
  await go(page, `${W}/subscriptions?status=pending`);
  await shot(page, 'console-subscriptions', 'Subscriptions waiting for review');
  if (pendingSub) {
    await go(page, `${W}/subscriptions?status=pending&open=${pendingSub.id}`);
    await shot(page, 'console-review', 'Reviewing a request: usage statement, request form, terms', { full: false });
  }
  await go(page, `${W}/messages?status=all`);
  await shot(page, 'console-messages', 'Messages — the conversations of the people of the portal, routed to the team that answers');
  const convs = await api(page, `/backoffice/api/workspaces/${WS}/conversations`);
  if (convs?.items?.[0]) {
    await go(page, `${W}/messages/${convs.items[0].id}`);
    await shot(page, 'console-conversation', 'A conversation — its messages, an answer, closed or reopened');
  }
});

chapter('console-observability', async (page) => {
  await begin(page);
  await go(page, `${W}/observability?range=7d`);
  await page.setViewport({ width: 1440, height: 1500 });
  await shot(page, 'console-observability', 'Observability — the figures, responses and latency over time, hits by application and api', { full: false });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight * 0.45));
  await settle(page, 400);
  await shot(page, 'console-observability-tops', 'Observability — the tops: failed and slow apis, applications, plans, hosts, paths', { full: false });
  // the apis of a type of the workspace together: a tab for each type it has
  for (const [view, title] of [
    ['ai', 'Observability — the AI inference APIs of the workspace together: their spend and tokens, by API, by model, by subscription, their footprint'],
    ['mcp', 'Observability — the MCP servers of the workspace together: their tool calls, by API, by tool, by subscription'],
    ['events', 'Observability — the event broker proxies of the workspace together: their events, by API, by channel, by access mode, by subscription'],
  ]) {
    await go(page, `${W}/observability?view=${view}&range=7d`);
    await shot(page, `console-observability-${view}`, title, { full: false });
  }
  await page.setViewport({ width: 1440, height: 900 });
  await go(page, `${W}/observability?view=logs&range=24h`);
  await shot(page, 'console-logs', 'Observability — the request log, filtered like the dashboards, exported as CSV', { full: false });
  await click(page, '', { selector: 'tr.clickable' });
  await shot(page, 'console-log-call', 'A call of the request log — where its time went', { full: false });
  await page.keyboard.press('Escape');
  await go(page, `${W}/observability?view=security&range=14d`);
  await shot(page, 'console-security', 'Observability — the security events of the Threat Protection Suite, by category, action and plan', { full: false });
});

chapter('console-reports', async (page) => {
  await begin(page);
  const { typed } = await demo(page);
  await go(page, `${W}/reports?period=last-30-days&by=application&compare=true`);
  await shot(page, 'console-reports', 'Reports — the usage of a period, grouped, compared with the period before, downloaded as a spreadsheet or CSV', { full: false });
  await go(page, `${W}/reports?period=last-30-days&by=api&split=week`);
  await shot(page, 'console-reports-split', 'Reports — week by week; a row leads to its dashboards over the period', { full: false });
  if (typed.ai) {
    await go(page, `${W}/reports?period=last-30-days&by=application`);
    await page.setViewport({ width: 1440, height: 1100 });
    await settle(page, 400);
    await shot(page, 'console-reports-extensions', 'Reports — the spend and the emissions of the AI APIs, the tool calls and the events, by application, beside the calls', { full: false });
    await page.setViewport({ width: 1440, height: 900 });
  }
});

chapter('console-audit', async (page) => {
  await begin(page);
  await go(page, `${W}/audit`);
  await shot(page, 'console-audit', 'Audit — writes, and reads of credentials and request logs', { full: false });
  await click(page, '', { selector: 'tr.clickable' });
  await editors(page);
  await shot(page, 'console-audit-event', 'An audit event, read-only', { full: false });
  await go(page, `${W}/audit?range=7d&action=subscription.`);
  await click(page, 'Export', { selector: '.page-head button' });
  await shot(page, 'console-audit-export', 'Audit — the subscriptions of the last 7 days, exported as the list shows them: CSV, a spreadsheet, JSON', { full: false });

});

chapter('console-settings', async (page) => {
  await begin(page);
  for (const [tab, name, title] of [
    ['general', 'console-ws-general', 'Workspace settings — general, and where its entities land on the gateway: a tenant and its teams'],
    ['members', 'console-ws-members', 'Workspace settings — the members of the console: administrators, producers, viewers'],
    ['teams', 'console-ws-teams', 'Workspace settings — the teams of the console'],
    ['metadata', 'console-ws-metadata', 'Workspace settings — typed metadata fields'],
    ['entities?type=security.otoroshi.io%2Fauth-modules', 'console-ws-entities', 'Workspace settings — the entities of the gateway its flows and plans may reference: the auth modules of the gateway, one made usable; the kinds of shared entities it may create'],
    ['entities?type=ai-gateway.extensions.cloud-apim.com%2Fproviders', 'console-ws-entities-ai', 'Workspace settings — the AI providers of the gateway, made usable by the AI inference APIs of the workspace'],
    ['payments', 'console-ws-payments', 'Workspace settings — payments: the Stripe account the paid plans are sold with, and what Stripe said'],
    ['email', 'console-ws-email', 'Workspace settings — email: the notifications sent by email, to the people of the portal and to the producers, kind by kind'],
    ['webhooks', 'console-ws-webhooks', 'Workspace settings — webhooks: the events of the workspace sent to endpoints, signed, retried'],
    ['export', 'console-ws-export', 'Workspace settings — export and import'],
  ]) {
    await go(page, `${W}/settings/${tab}`);
    if (tab === 'export') await editors(page);
    await shot(page, name, title);
  }
  const teams = await api(page, `/backoffice/api/workspaces/${WS}/teams?side=console`);
  const platform = teams?.[0];
  if (platform) {
    await go(page, `${W}/settings/teams/${platform.id}`);
    await shot(page, 'console-ws-team', 'A team — its members, owners or members, and the APIs and applications it owns');
  }
  const hooks = await api(page, `/backoffice/api/workspaces/${WS}/webhooks`);
  if (hooks?.[0]) {
    await go(page, `${W}/settings/webhooks/${hooks[0].id}`);
    await shot(page, 'console-ws-webhook', 'A webhook — its page: its secret, a test, its deliveries, replayed one by one or since a date');
  }
});

chapter('console-portal', async (page) => {
  await begin(page);
  const { typed } = await demo(page);
  // the page of a developer portal: the showcase workspace, its portal themed, its next design
  // written as templates in the draft
  const D = '/backoffice/ws/showcase/portal';
  for (const [section, name, title, edit] of [
    ['', 'console-portal-overview', 'Developer portal — the published design, the changes of the draft, publish and preview'],
    ['users', 'console-portal-users', 'Developer portal — its users: the consumers of the workspace, beside the requests to join it'],
    ['users?view=teams', 'console-portal-teams', 'Developer portal — the teams of its users: the personal team of each one, and the teams they share'],
    ['settings', 'console-portal-settings', 'Developer portal — its settings: languages, signup, new members (approval, questions), identity provider, categories'],
    ['design', 'console-portal-design', 'Developer portal — its design: the mode (default, themed, templates), the texts, the theme'],
    ['home', 'console-portal-home', 'Developer portal — the home written as a template (Markdoc), the tags of the portal beside it', true],
    ['templates', 'console-portal-templates', 'Developer portal — the template of an api, its variables', true],
    ['navigation', 'console-portal-navigation', 'Developer portal — the links of its header and its footer'],
    ['styles', 'console-portal-styles', 'Developer portal — its style sheet and its script, scripts off by default', true],
    ['assets', 'console-portal-assets', 'Developer portal — its assets: images, fonts, style sheets'],
    ['versions', 'console-portal-versions', 'Developer portal — the versions of its design, restored into the draft'],
    ['sync', 'console-portal-sync', 'Developer portal — a folder synchronised with the cli, or a remote catalog'],
  ]) {
    await go(page, section ? `${D}/${section}` : D);
    if (edit) await editors(page);
    await shot(page, name, title, { full: section !== 'home' && section !== 'templates' });
  }
  // the emails of the portal of the showcase: a kind, the text of the product, its variables
  await go(page, `${D}/emails`);
  await shot(page, 'console-portal-emails', 'Developer portal — its emails: their layout and footer, the text of each kind in each language, written in Markdoc with its variables, previewed', { full: false });
  // a team of the portal on its page (scripts/demo-activity.js): its owners manage it on the portal, an
  // administrator here too
  const shared = ((await api(page, `/backoffice/api/workspaces/${WS}/teams?side=portal`)) || []).find?.((t) => t.name === 'Shop developers');
  if (shared) {
    await go(page, `${W}/portal/teams/${shared.id}`);
    await shot(page, 'console-portal-team', 'Developer portal — a team of the portal: its members and their roles, who sees its secrets, an invitation waiting; an administrator does what its owners do', { full: false });
  }
  // the LLM of the chat of an MCP server, set on the API: Platform tools'
  if (typed.mcp) {
    await go(page, `${W}/apis/${typed.mcp.id}/testers`);
    await shot(page, 'console-portal-chat-llm', 'The testers of an MCP server — its test key, for whoever tries it without a subscription, and the LLM of its chat on the portal: their secrets sealed and never given to the portal', { full: false });
  }
  await go(page, `${D}/versions/1`);
  await editors(page);
  await shot(page, 'console-portal-version', 'Developer portal — a version of its design on its page, restored into the draft from there', { full: false });
  // allowing scripts is an act of its own: the warning, never accepted by the tour
  await go(page, `${D}/styles`);
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('.setting, .card-body > div')].find((e) => e.innerText.includes('Allow scripts on this portal'));
    row?.querySelector('input[type=checkbox]')?.click();
  });
  await settle(page, 500);
  await shot(page, 'console-portal-scripts', 'Allowing scripts on a portal — the warning, to acknowledge', { full: false });
  await page.keyboard.press('Escape');

  // the people who ask to join that portal: its new members wait for approval
  await go(page, '/backoffice/ws/showcase/portal/users?view=requests');
  await shot(page, 'console-membership-requests', 'Developer portal — the requests to join the portal, beside its users', { full: false });
  const waiting = await api(page, '/backoffice/api/workspaces/showcase/membership-requests?status=pending');
  if (waiting?.items?.[0]) {
    await go(page, `/backoffice/ws/showcase/portal/users?view=requests&request=${waiting.items[0].id}`);
    await shot(page, 'console-membership-request', 'A request to join — the answers and the motivation, accepted or rejected with a message', { full: false });
  }
});

chapter('console-terms', async (page) => {
  await begin(page);
  // a plan with a term: the trial of the showcase, and a subscription running it
  const forecasts = (await api(page, '/backoffice/api/workspaces/showcase/apis')).find?.((a) => a.slug === 'forecasts');
  if (forecasts) {
    await go(page, `/backoffice/ws/showcase/apis/${forecasts.id}/plans`);
    await clickNth(page, 'button', 2, 'Edit');
    await click(page, 'Catalogue & approval', { selector: '[role=tab]' });
    await shot(page, 'console-plan-term', 'Plan editor — a term: its subscriptions expire 14 days after they start, the consumer told before the end', { full: false });
    await page.keyboard.press('Escape');
    await go(page, `/backoffice/ws/showcase/apis/${forecasts.id}/plans`);
    await clickNth(page, 'button', 3, 'Edit');
    await click(page, 'Catalogue & approval', { selector: '[role=tab]' });
    await page.evaluate(() => [...document.querySelectorAll('.drawer label, .drawer span')].find((e) => e.innerText.trim() === 'Renewable from the portal')?.scrollIntoView({ block: 'center' }));
    await settle(page, 300);
    await shot(page, 'console-plan-renewal', 'Plan editor — a term renewable from the portal: from 30 days before its end to 15 days after it', { full: false });
    await page.keyboard.press('Escape');
  }
  const pass = (await api(page, '/backoffice/api/workspaces/showcase/subscriptions')).find?.((s) => s.plan_id === 'plan_showcase_season' && s.status === 'active');
  if (pass) {
    await go(page, `/backoffice/ws/showcase/subscriptions?open=${pass.id}`);
    await page.evaluate(() => [...document.querySelectorAll('.drawer .label')].find((e) => e.innerText.trim() === 'Renewal')?.scrollIntoView({ block: 'center' }));
    await settle(page, 300);
    await shot(page, 'console-subscription-renewal', 'A subscription renewable from the portal — its window, and a renewal by a producer at once', { full: false });
  }
  const trial = (await api(page, '/backoffice/api/workspaces/showcase/subscriptions')).find?.((s) => s.plan_id === 'plan_showcase_trial');
  if (trial) {
    await go(page, `/backoffice/ws/showcase/subscriptions?open=${trial.id}`);
    await shot(page, 'console-subscription-term', 'A subscription to a plan with a term — its end, from the term of its plan, moved by hand if need be', { full: false });
  }
});

chapter('console-gitops', async (page) => {
  await begin(page);
  await go(page, '/backoffice/ws/gitops/settings/catalogs');
  await shot(page, 'console-ws-catalogs', 'Workspace settings — remote catalogs');
  const gitopsCatalogs = await api(page, '/backoffice/api/workspaces/gitops/catalogs');
  if (gitopsCatalogs?.[0]) {
    await go(page, `/backoffice/ws/gitops/settings/catalogs/${gitopsCatalogs[0].id}`);
    await shot(page, 'console-catalog', 'A remote catalog on its page — its settings, its last sync, the APIs it manages');
    await click(page, 'Preview a sync');
    await sleep(1500);
    await shot(page, 'console-catalog-preview', 'A catalog sync, previewed as a dry run, on the page of the catalog');
  }
  await go(page, '/backoffice/ws/gitops/apis/weather');
  await shot(page, 'console-managed-api', 'An api managed by a catalog: edited at its source, operable here', { full: false });
});

chapter('console-gateway', async (page) => {
  await begin(page);
  for (const [path, name, title] of [
    ['/backoffice/gateway/status', 'console-gateway-status', 'Gateway — health, projection queue, ingestion'],
    ['/backoffice/gateway/drift', 'console-gateway-drift', 'Gateway — drift reports'],
    ['/backoffice/gateway/connection', 'console-gateway-connection', 'Gateway — connection and data exporter'],
    ['/backoffice/gateway/ingestion', 'console-gateway-ingestion', 'Gateway — ingestion: the sampling of the raw path, the pseudonymisation of personal data, the retention of each path'],
    ['/backoffice/settings/workspaces', 'console-global-workspaces', 'Global settings — workspaces, portal exposure'],
    ['/backoffice/settings/accounts', 'console-global-accounts', 'Global settings — accounts: one per person, where each reaches — the console of a workspace, its portal'],
    ['/backoffice/settings/authentication', 'console-global-auth', 'Global settings — authentication'],
    ['/backoffice/settings/email', 'console-global-email', 'Global settings — email: the transport of the installation, a test, the emails sent'],
    ['/backoffice/settings/audit', 'console-global-audit-export', 'Global settings — audit trail exporters'],
    ['/backoffice/settings/tokens', 'console-global-tokens', 'Global settings — api tokens for the cli and ci'],
  ]) {
    await go(page, path);
    await shot(page, name, title, { full: path !== '/backoffice/gateway/status' });
  }
  // the setup of the gateway, and what a dry run of it says
  await go(page, '/backoffice/gateway/setup');
  await click(page, 'Dry run');
  await sleep(1500);
  await shot(page, 'console-gateway-setup', 'Gateway — setup: what the product needs on the gateway, a dry run first');

});

chapter('console-dark-french', async (page) => {
  await begin(page);
  const { A } = await demo(page);
  await theme(page, 'dark');
  await go(page, W);
  await shot(page, 'console-dark-home', 'Dark theme — home');
  await go(page, `${A}/plans`);
  await click(page, 'Edit');
  await click(page, 'Limits', { selector: '[role=tab]' });
  await shot(page, 'console-dark-plan', 'Dark theme — plan editor', { full: false });
  await go(page, `${W}/apis/petstore/flows`);
  await page.setViewport({ width: 1440, height: 1080 });
  await clickNth(page, '[aria-label=edit]', 1);
  await clickNth(page, '.seg button', 0, 'JSON');
  await editors(page);
  await shot(page, 'console-dark-plugin-edit', 'Dark theme — the plugin editor, its code editor following the theme', { full: false });
  await page.setViewport({ width: 1440, height: 900 });
  await theme(page, 'light');
  await page.evaluate(() => localStorage.setItem('apim.console.lang', 'fr'));
  await go(page, `${A}/plans`);
  await click(page, 'Modifier');
  await shot(page, 'console-french', 'The console in French — the language of the browser, or the one chosen in the user menu', { full: false });
  await page.evaluate(() => localStorage.setItem('apim.console.lang', 'en'));
});

chapter('console-viewer', async (page) => {
  await begin(page);
  // a viewer: the dashboards and the reports, nothing else
  const known = await api(page, `/backoffice/api/users?q=${encodeURIComponent(VIEWER.email)}`);
  const viewer = known?.items?.find((u) => u.email === VIEWER.email) || (await api(page, '/backoffice/api/users', 'POST', VIEWER));
  // in two workspaces: the selector of the sidebar goes from one to the other
  for (const w of [WS, 'gitops']) await api(page, `/backoffice/api/workspaces/${w}/members`, 'POST', { user_id: viewer.id, role: 'viewer' });
  await api(page, '/backoffice/api/auth/logout', 'POST', {});
  await api(page, '/backoffice/api/auth/login', 'POST', VIEWER);
  await go(page, `/backoffice/ws/${WS}`);
  await shot(page, 'console-viewer', 'A viewer — someone of the business: the dashboards of usage and the reports of its workspaces, nothing else', { full: false });
  await page.keyboard.down('Control');
  await page.keyboard.press('k');
  await page.keyboard.up('Control');
  await page.keyboard.type('book');
  await shot(page, 'console-viewer-search', 'The search of a viewer — an API, a plan, an application leads to its dashboards', { full: false });
  await page.keyboard.press('Escape');
  await api(page, '/backoffice/api/auth/logout', 'POST', {});
  await api(page, '/backoffice/api/auth/login', 'POST', ADMIN);
  // a consumer who signs in to the console is sent to its portal
  await api(page, '/backoffice/api/auth/logout', 'POST', {});
  await api(page, '/backoffice/api/auth/login', 'POST', CONSUMER);
  await go(page, '/backoffice/');
  await shot(page, 'console-consumer', 'A consumer signed in to the console: its place is the developer portal', { full: false });
  await api(page, '/backoffice/api/auth/logout', 'POST', {});
});

chapter('portal-public', async (page) => {
  await beginPortal(page);
  await go(page, `${P}/`);
  await shot(page, 'portal-home', 'Portal — home of a workspace portal (anonymous visitor)');
  await go(page, `${P}/apis`);
  await shot(page, 'portal-catalogue', 'Portal — catalogue: categories, featured apis, ratings, usage');
  await go(page, `${P}/apis/books`);
  await shot(page, 'portal-api', 'Portal — an api: base url, quickstart, resources');
  await go(page, `${P}/apis/books/docs`);
  await shot(page, 'portal-docs', 'Portal — documentation, in the languages of the api');
  await go(page, `${P}/apis/books/reference`);
  await sleep(1500);
  await scrollThrough(page);
  await shot(page, 'portal-reference', 'Portal — API reference, and testing from it (Scalar)');
  await go(page, `${P}/apis/books/plans`);
  await shot(page, 'portal-plans', 'Portal — plans: what really applies, per credential');
  await go(page, `${P}/apis/books/reviews`);
  await shot(page, 'portal-reviews', 'Portal — the reviews of the consumers who subscribed');
  await go(page, `${P}/apis/books/announcements`);
  await shot(page, 'portal-announcements', 'Portal — the announcements of an api, each one its first lines');
  await click(page, '', { selector: 'a.pt-announce' });
  await shot(page, 'portal-announcement', 'Portal — an announcement, opened');
  await go(page, `${P}/apis/orders-events/reference`);
  await sleep(1500);
  await scrollThrough(page);
  await shot(page, 'portal-events', 'Portal — the reference of an event-driven api: its AsyncAPI specification, rendered by Scalar');
  await go(page, `${P}/signin`);
  await shot(page, 'portal-signin', 'Portal — sign in, with the IdP of the workspace', { full: false });
  await go(page, `${P}/signup`);
  await shot(page, 'portal-signup', 'Portal — self signup', { full: false });
});

chapter('portal-join', async (page) => {
  await beginPortal(page);
  // a portal that holds its new members for approval: its questions at sign-up, a request waiting
  await go(page, '/showcase/signup');
  await shot(page, 'portal-join-signup', 'Portal — signing up where new members wait for approval: the questions of the workspace, a motivation');
  await api(page, '/showcase/front/api/auth/login', 'POST', JOINER);
  await go(page, '/showcase/apis');
  await shot(page, 'portal-join-waiting', 'Portal — a request waiting: signed in, the public APIs only, told where one stands', { full: false });
  await go(page, '/showcase/join');
  await shot(page, 'portal-join-pending', 'Portal — the request to join, its answers, waiting for an administrator', { full: false });
  await api(page, '/showcase/front/api/auth/logout', 'POST', {});
});

chapter('portal-renewal', async (page) => {
  await beginPortal(page);
  // a season pass that ends soon: renewed from the portal, the same keys
  await api(page, '/showcase/front/api/auth/login', 'POST', SEASON);
  const storm = (await api(page, '/showcase/front/api/applications')).find?.((a) => a.name === 'Storm watch');
  if (storm) {
    await go(page, `/showcase/apps/${storm.id}`);
    await shot(page, 'portal-renewal', 'Portal — a subscription that ends soon, renewed from the portal for another term, the same keys', { full: false });
  }
  await api(page, '/showcase/front/api/auth/logout', 'POST', {});
});

chapter('portal-apps', async (page) => {
  await beginPortal(page, { as: CONSUMER });
  const apps = await api(page, `${P}/front/api/applications`);
  const app = apps.find((a) => a.name === 'Carol shop') || apps[0];
  await go(page, `${P}/apis/petstore/plans`);
  await click(page, 'Subscribe');
  await shot(page, 'portal-subscribe', 'Portal — subscribing: application, usage statement, request form, terms', { full: false });
  await go(page, `${P}/apps`);
  await shot(page, 'portal-apps', 'Portal — my applications');
  if (app) {
    await go(page, `${P}/apps/${app.id}`);
    await shot(page, 'portal-app', 'Portal — an application: credentials, live quotas, transfer consent, one API key for every API');
    // answer the pending proposal, so that the subscription can ask for a move itself
    const sub = (await api(page, `${P}/front/api/applications/${app.id}`)).subscriptions?.find((s) => s.pending_transfer?.status === 'awaiting_consent');
    if (sub) await api(page, `${P}/front/api/subscriptions/${sub.id}/transfer/consent`, 'POST', { accept: false });
    await go(page, `${P}/apps/${app.id}`);
    await click(page, 'Change plan');
    await shot(page, 'portal-change-plan', 'Portal — asking to move to an equivalent plan', { full: false });
  }
});

chapter('portal-extensions', async (page) => {
  await beginPortal(page, { as: CONSUMER });
  const apps = await api(page, `${P}/front/api/applications`);
  const app = apps.find((a) => a.name === 'Carol shop') || apps[0];
  // the APIs of the extensions, tried with a subscription of the consumer
  const found = async (slug) => api(page, `${P}/front/api/apis/${slug}`).catch(() => null);
  const assistant = await found('assistant');
  const tools = await found('platform-tools');
  const shop = await found('shop-events');
  // the message box of a chat: not the system prompt, folded above it
  const BOX = 'textarea[placeholder^="Your message"]';
  const say = async (text, until) => {
    await withSubscription(page);
    // the message box opens once the chat is ready (the models of the API listed, the server connected)
    await page.waitForFunction((box) => document.querySelector(box) && !document.querySelector(box).disabled, { timeout: 15000 }, BOX).catch(() => null);
    await settle(page, 400);
    await page.type(BOX, text, { delay: 10 });
    await page.keyboard.press('Enter');
    await page.waitForFunction((u) => [...document.querySelectorAll('.pt-chat-messages *')].some((e) => e.children.length === 0 && e.textContent.includes(u)), { timeout: 30000 }, until).catch(() => console.warn(`    ! no answer with "${until}"`));
    await settle(page, 800);
  };
  if (assistant?.id) {
    await go(page, `${P}/apis/assistant`);
    await withSubscription(page);
    await shot(page, 'portal-ai-api', 'Portal — an AI inference API: its base URL and the OpenAI SDKs, filled with a subscription of the visitor');
    await go(page, `${P}/apis/assistant/reference`);
    await withSubscription(page);
    await sleep(2000);
    await shot(page, 'portal-ai-reference', 'Portal — the whole OpenAI-compatible API of an AI inference API, grouped as the AI Studio groups it, tried in Scalar', { full: false });
    await go(page, `${P}/apis/assistant/chat`);
    await say('Summarize the orders of the week in three lines.', 'Assistant');
    await shot(page, 'portal-ai-chat', 'Portal — the chat of an AI inference API: its models, a system prompt, the conversation kept in the browser only', { full: false });
    await go(page, `${P}/apis/assistant/plans`);
    await shot(page, 'portal-plans-ai', 'Portal — the plans of an AI inference API: the budget of each subscription, in tokens and in dollars');
  }
  if (tools?.id) {
    await go(page, `${P}/apis/platform-tools`);
    await withSubscription(page);
    await shot(page, 'portal-mcp-api', 'Portal — an MCP server: its endpoint, and the configuration of an MCP client — its JSON, claude mcp add, an initialize with curl');
    // its reference, as Scalar shows an OpenAPI: from its MCP descriptor, the server not called
    await go(page, `${P}/apis/platform-tools/reference`);
    await page.waitForSelector('.pt-mref-op', { timeout: 15000 }).catch(() => console.warn('    ! no reference'));
    await shot(page, 'portal-mcp-reference', 'Portal — the reference of an MCP server, as Scalar shows an OpenAPI: its tools and resources, their arguments, how to call them (JSON-RPC, curl, TypeScript, Python), from its MCP descriptor', { full: false });
    // a tool tried in a modal over it, its result shown in the app of the tool (MCP Apps)
    await click(page, 'Test', { selector: '#tool-forecast button' });
    await page.waitForSelector('#mtest-input', { timeout: 15000 }).catch(() => console.warn('    ! no test modal'));
    // the subscription to call with, chosen in the modal
    await withSubscription(page);
    if (await page.$('#mtest-input')) {
      await page.click('#mtest-input');
      await page.keyboard.down('Control');
      await page.keyboard.press('a');
      await page.keyboard.up('Control');
      await page.keyboard.press('Backspace');
      await page.type('#mtest-input', '{ "city": "Lyon" }');
      await click(page, 'Send', { selector: '.pt-mtest button' });
      await page.waitForSelector('.pt-mtest .pt-app-host iframe', { timeout: 15000 }).catch(() => console.warn('    ! no app shown'));
      await sleep(1500);
    }
    await shot(page, 'portal-mcp-test', 'Portal — an MCP server tried in a modal over its reference: a subscription chosen, a tool called with its arguments, its result shown in its app (MCP Apps)', { full: false });
    await page.keyboard.press('Escape');
    await go(page, `${P}/apis/platform-tools/chat`);
    await say('What is the forecast in Lyon', 'answered');
    await page.waitForSelector('.pt-app-host iframe', { timeout: 15000 }).catch(() => console.warn('    ! no app shown'));
    await sleep(1500);
    await shot(page, 'portal-mcp-chat', 'Portal — the chat of an MCP server: its LLM asks for a tool, the browser calls it on the server with the subscription, the app of the tool shows its result (MCP Apps), the LLM answers', { full: false });
  }
  if (shop?.id) {
    await go(page, `${P}/apis/shop-events`);
    await withSubscription(page);
    await shot(page, 'portal-events-api', 'Portal — an event broker proxy: its channels, published and consumed over HTTP, ndjson, Server-Sent Events and websockets');
    await go(page, `${P}/apis/shop-events/reference`);
    await sleep(1500);
    await scrollThrough(page);
    await shot(page, 'portal-events-reference', 'Portal — the AsyncAPI of an event broker proxy, rendered by Scalar: its channels, their operations, their CloudEvents');
    await go(page, `${P}/apis/shop-events/try`);
    await withSubscription(page);
    await click(page, 'Listen');
    await sleep(1500);
    await click(page, 'Publish');
    await sleep(10500);
    await settle(page, 500);
    await shot(page, 'portal-events-try', 'Portal — the Test tab of an event broker proxy: the channel listened to, an event published meanwhile');
  }
  if (app && assistant?.id) {
    await go(page, `${P}/apps/${app.id}`);
    // the live quotas of its subscription to the AI API, read from the gateway on demand: its budget with them
    await appBudget(page);
    await shot(page, 'portal-app-budget', 'Portal — an application: what each subscription of an AI inference API spent of its budget, beside its quotas', { full: false });
    // a subscription with its own access and limits: what its keys may use, the limits it has instead of its plan's
    await page.evaluate(() => [...document.querySelectorAll('.small.bold')].find((e) => /Its own limits/.test(e.textContent))?.scrollIntoView({ block: 'center' }));
    await settle(page, 400);
    await shot(page, 'portal-app-own', 'Portal — a subscription with its own limits and what its keys may use, instead of its plan’s', { full: false });
  }
});

chapter('portal-usage', async (page) => {
  await beginPortal(page, { as: CONSUMER });
  const found = async (slug) => api(page, `${P}/front/api/apis/${slug}`).catch(() => null);
  const assistant = await found('assistant');
  const tools = await found('platform-tools');
  await go(page, `${P}/usage?range=7d`);
  await page.setViewport({ width: 1440, height: 1400 });
  await shot(page, 'portal-usage', 'Portal — the analytics of my applications', { full: false });
  for (const [x, name, title] of [
    [assistant, 'portal-usage-ai', 'Portal — the usage of an AI inference API by my subscriptions: its spend, its completions and tokens, its environmental footprint'],
    [tools, 'portal-usage-mcp', 'Portal — the usage of an MCP server by my subscriptions: its tool calls, their failures and their time, by tool'],
  ]) {
    if (!x?.id) continue;
    await go(page, `${P}/usage?range=7d&api=${x.id}`);
    await settle(page, 600);
    await belowHeader(page, '#typed-usage');
    await shot(page, name, title, { full: false });
  }
  await page.setViewport({ width: 1440, height: 900 });
  await go(page, `${P}/usage?view=logs&range=24h`);
  await shot(page, 'portal-logs', 'Portal — the request log of my applications, exported as CSV', { full: false });
  await go(page, `${P}/teams`);
  await shot(page, 'portal-teams', 'Portal — my teams: a personal one, and a team I own — its members and their roles, who sees its secrets, an invitation waiting');
  await go(page, `${P}/messages`);
  await shot(page, 'portal-messages', 'Portal — messages: the conversations of a person with the workspace');
  const mine = await api(page, `${P}/front/api/conversations`);
  if (mine?.items?.[0]) {
    await go(page, `${P}/messages/${mine.items[0].id}`);
    await shot(page, 'portal-conversation', 'Portal — a conversation, about an API, answered');
  }
  await go(page, `${P}/messages/new?about=api:books`);
  await shot(page, 'portal-conversation-new', 'Portal — a new conversation, about an API: what routes it');
  await go(page, `${P}/apps`);
  await click(page, 'Notifications');
  await shot(page, 'portal-notifications', 'Portal — notifications', { full: false });

  await page.evaluate(() => localStorage.setItem('apim.portal.lang', 'fr'));
  await go(page, `${P}/apis/books/plans`);
  await shot(page, 'portal-french', 'Portal — in French');
});

chapter('portal-themed', async (page) => {
  await beginPortal(page);
  // a designed portal: the showcase workspace, themed and published, its next design in templates
  await api(page, '/showcase/front/api/auth/logout', 'POST', {});
  await page.evaluate(() => {
    localStorage.setItem('apim.theme', 'light');
    localStorage.setItem('apim.portal.lang', 'en');
  });
  await go(page, '/showcase/');
  await shot(page, 'portal-themed-home', 'A themed portal — its colors, font, radius and logo, its links, a home made of blocks');
  await go(page, '/showcase/apis');
  await shot(page, 'portal-themed-catalogue', 'A themed portal — its catalogue, themed');
  await go(page, '/showcase/pages/guide');
  await shot(page, 'portal-themed-page', 'A themed portal — a page of its own, linked from its header');
  await go(page, '/showcase/apis/forecasts/plans');
  await shot(page, 'portal-plans-term', 'Portal — a plan with a term: 14 days, then it expires');
  // the preview link is the console's: signed in again as an administrator (the console tour ended as a consumer)
  await api(page, '/backoffice/api/auth/login', 'POST', ADMIN);
  const preview = await api(page, '/backoffice/api/workspaces/showcase/portal/preview', 'POST', {});
  if (!preview?.url) console.warn(`    ! no preview link: ${JSON.stringify(preview).slice(0, 160)}`);
  if (preview?.url) {
    await go(page, new URL(preview.url).pathname + new URL(preview.url).search);
    await sleep(800);
    await shot(page, 'portal-templates-home', 'A portal written as templates (Markdoc) — its home, previewed before it is published');
    await go(page, '/showcase/apis/forecasts');
    await sleep(1500);
    await shot(page, 'portal-templates-api', 'A portal written as templates — the overview of an api, its variables and its reference as tags');
    await page.evaluate(() => sessionStorage.removeItem('apim.portal.preview'));
  }
});

// a portal under maintenance: its message to its visitors — the showcase, put under maintenance for the shot
chapter('portal-maintenance', async (page) => {
  await begin(page);
  const message = { en: 'We are moving the portal to its new home. Back at noon, Paris time — your keys keep working meanwhile.' };
  await api(page, '/backoffice/api/workspaces/showcase/portal/maintenance', 'PUT', { enabled: true, message });
  try {
    await go(page, '/showcase/');
    await shot(page, 'portal-maintenance', 'A portal under maintenance — its message to its visitors; its administrators sign in and use it', { full: false });
  } finally {
    await api(page, '/backoffice/api/workspaces/showcase/portal/maintenance', 'PUT', { enabled: false, message });
  }
});

chapter('portal-dark', async (page) => {
  await beginPortal(page);
  await page.evaluate(() => {
    localStorage.setItem('apim.theme', 'dark');
    localStorage.setItem('apim.portal.lang', 'en');
  });
  await go(page, '/showcase/');
  await shot(page, 'portal-themed-dark', 'A themed portal — its colors for the dark theme');
  await go(page, `${P}/`);
  await shot(page, 'portal-dark-home', 'Portal — dark theme');
  await go(page, `${P}/apis/books/reference`);
  await sleep(1500);
  await scrollThrough(page);
  await shot(page, 'portal-dark-reference', 'Portal — dark theme, API reference');
  await page.evaluate(() => localStorage.setItem('apim.theme', 'light'));
});

// the two portals of examples/portals (scripts/demo-portals.js): as far as a design goes, themed and as templates.
// Their motion stilled — the float of an illustration, the stars of a script —, so that a screen is the same twice
chapter('portal-gallery', async (page) => {
  await beginPortal(page);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  const look = (theme, lang) =>
    page.evaluate(
      (theme, lang) => {
        // no theme: the visitor chose none, the portal opens in the one of its design
        if (theme) localStorage.setItem('apim.theme', theme);
        else localStorage.removeItem('apim.theme');
        localStorage.setItem('apim.portal.lang', lang);
      },
      theme,
      lang
    );
  try {
    await look('light', 'en');
    await go(page, '/bramble/');
    await shot(page, 'portal-gallery-bramble-home', 'Bramble & Bay, a themed portal — its fonts, its illustration, a home of blocks styled one by one');
    await go(page, '/bramble/apis/products/plans');
    await shot(page, 'portal-gallery-bramble-plans', 'Bramble & Bay — the plans of an API, the one most chosen drawn so, one on quote', { full: false });
    await look('dark', 'fr');
    await go(page, '/bramble/');
    await shot(page, 'portal-gallery-bramble-dark', 'Bramble & Bay — its dark theme, in French', { full: false });
    // chosen by no one, on a light system: Kosmora opens dark, as its design says
    await look(null, 'fr');
    await go(page, '/kosmora/');
    await shot(page, 'portal-gallery-kosmora-home', 'Kosmora, a portal written as templates — classes on its elements, columns as layouts, a script drawing its stars, a footer of its own; it opens dark, the names of its APIs in French');
    await go(page, '/kosmora/apis/imagery');
    await shot(page, 'portal-gallery-kosmora-api', 'Kosmora — the overview of an API, one template that varies with the API it shows, its image and its name in the language of the page', { full: false });
    await look('dark', 'en');
    await go(page, '/kosmora/pages/pricing');
    await shot(page, 'portal-gallery-kosmora-pricing', 'Kosmora — a page of pricing: the live plans of three APIs, a table, questions', { full: false });
    await look('light', 'en');
    await go(page, '/kosmora/pages/use-cases');
    await shot(page, 'portal-gallery-kosmora-light', 'Kosmora — its light theme', { full: false });
  } finally {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    await look('light', 'en');
  }
});

// the documentation page listing every screen, generated with the screenshots so they never drift
function galleryPage(list) {
  const section = (prefix) =>
    list
      .filter((x) => x.file.startsWith(prefix))
      .map((x) => `### ${x.title.replace(/^(Console|Portal) — /, '')}\n\n![${x.title}](/img/screens/${x.file})\n`)
      .join('\n');
  return `---
sidebar_position: 2
title: Screens tour
description: Every screen of the console and of the developer portal, captured from a running installation.
---

{/* generated by scripts/screenshots.js — run \`bun run screenshots\` to refresh, do not edit by hand */}

# Screens tour

Every screen of the console and of the developer portal, captured from a running installation with
demo data (the Books, Petstore, Weather and Geocoding apis; an AI inference API, an MCP server and an
event broker proxy served by the extensions of the gateway; the Weather Co workspace for the design
of a portal, and the two portals of the examples, Bramble & Bay and Kosmora). Regenerate them with
\`bun run screenshots\` after a change of the interface — the chapters it shows only
(\`bun run screenshots console-audit\`, \`bun run screenshots portal-mcp-*\`): a screen that did not change keeps
its file.

## Console

${section('console-')}
## Developer portal

${section('portal-')}`;
}

// the screens each chapter takes, read from its code: the names it gives them
function screensOf(c) {
  return [...new Set([...c.run.toString().matchAll(/['"`]((?:console|portal)-[a-z0-9-]+)['"`]/g)].map((m) => m[1]))];
}

// the chapter of each screen: from the code of the chapters, then from the index for the names a chapter
// makes (console-${type}-backend) — the chapter it recorded, or the one of the screen before it, the index
// being in the order of the tour
function owners(index) {
  const owner = new Map(CHAPTERS.flatMap((c) => screensOf(c).map((s) => [s, c.name])));
  let last = null;
  for (const s of index) {
    const name = s.file.replace(/\.png$/, '');
    const c = owner.get(name) || (CHAPTERS.some((x) => x.name === s.chapter) ? s.chapter : null) || last;
    if (c && !owner.has(name)) owner.set(name, c);
    last = c;
  }
  return owner;
}

// the chapters a run takes: all of them, or the ones named — by their name, or by the name of one of their
// screens, * for any text (console-api-*)
function chosen(wanted, owner) {
  if (!wanted.length) return CHAPTERS;
  const names = new Set();
  for (const w of wanted) {
    const re = new RegExp(`^${w.replace(/\.png$/, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    const found = [...CHAPTERS.filter((c) => re.test(c.name)).map((c) => c.name), ...[...owner].filter(([screen]) => re.test(screen)).map(([, c]) => c)];
    if (!found.length) throw new Error(`${w}: neither a chapter nor a screen of one (bun run screenshots --list)`);
    found.forEach((n) => names.add(n));
  }
  return CHAPTERS.filter((c) => names.has(c.name));
}

async function main() {
  const before = existsSync(INDEX) ? JSON.parse(readFileSync(INDEX, 'utf8')) : [];
  const owner = owners(before);
  const wanted = ARGS.filter((a) => !a.startsWith('--'));
  const run = chosen(wanted, owner);
  // the chapters, or the ones a run with these names would take, and their screens
  if (ARGS.includes('--list')) {
    for (const c of run) console.log(`${c.name}\n  ${[...owner].filter(([, x]) => x === c.name).map(([s]) => s).join(', ')}`);
    return;
  }
  await mkdir(OUT, { recursive: true });
  const started = Date.now();
  const failed = [];
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--force-color-profile=srgb'],
    defaultViewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
  });
  try {
    comparer = await browser.newPage();
    const page = await browser.newPage();
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    page.on('pageerror', (e) => console.warn(`    ! page error: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && console.warn(`    ! console: ${m.text().slice(0, 200)}`));
    for (const c of run) {
      current = c.name;
      console.log(c.name);
      try {
        await c.run(page);
      } catch (e) {
        // the next chapters start from their own state: they are taken all the same
        console.error(`  ! ${c.name} failed: ${e.message}`);
        failed.push(c.name);
      }
    }
  } finally {
    await browser.close();
  }
  // the index and the gallery: the screens of the chapters taken, the others as they were
  const taken = new Set(run.filter((c) => !failed.includes(c.name)).map((c) => c.name));
  const chapterOf = (s) => owner.get(s.file.replace(/\.png$/, ''));
  const all = CHAPTERS.flatMap((c) => (taken.has(c.name) ? shots.filter((s) => s.chapter === c.name) : before.filter((s) => chapterOf(s) === c.name).map((s) => ({ ...s, chapter: c.name }))));
  await writeFile(INDEX, JSON.stringify(all, null, 2) + '\n');
  await writeFile(GALLERY, galleryPage(all));
  // the screens no chapter takes any more
  const files = new Set(all.map((s) => s.file));
  const stale = readdirSync(OUT).filter((f) => f.endsWith('.png') && !files.has(f));
  for (const f of stale) {
    if (PRUNE) unlinkSync(join(OUT, f));
    console.warn(`  ! ${f}: taken by no chapter${PRUNE ? ', removed' : ' (--prune removes it)'}`);
  }
  const s = Math.round((Date.now() - started) / 1000);
  console.log(`${run.length} chapters, ${shots.length} screens in ${s} s: ${tally.updated} updated, ${tally.new} new, ${tally.unchanged} unchanged`);
  if (failed.length) {
    console.error(`failed: ${failed.join(', ')}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
