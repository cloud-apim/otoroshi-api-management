#!/usr/bin/env bun
// The teaser of the product: 30 seconds of motion design (teaser.html) on music synthesized for it
// (music.js), made of screens and clips of the product taken from the demo data:
//  1. captures — screens of the console and the portal, and three clips filmed on the portal as Carol: the
//     chat of the AI API Assistant, the chat of the MCP server Platform tools, an event of Shop events;
//  2. the frames of teaser.html, one at a time;
//  3. the music, and the video.
//
//   mise run video:teaser              (needs the stack with the demo data, chromium and ffmpeg)
//   bun scripts/video/teaser.js --no-capture    (the frames again, from the captures already made)
//   bun scripts/video/teaser.js --clips-only    (the clips taken again — after a change of the LLM —, the screens kept)
//   bun scripts/video/teaser.js --clips=mcp     (only the clips named — ai, mcp, events —, the others kept)
//
// The chats answer with the LLM the demo gives them: the fake server of the stack, unless a real model was
// put behind them (scripts/video/llm.js) — a real one makes better clips.
// env: APIM_URL (http://localhost:9000), CHROMIUM (/usr/bin/chromium), OUT (documentation/static/video),
//      WORK (a directory of the system's temp), FPS (60)

import puppeteer from 'puppeteer-core';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compose, wav, MUSIC_SECONDS } from './music.js';
import { Recorder, assemble, click, ffmpeg, go, settle, sleep, stage, travel, type, until } from './studio.js';

const BASE = (process.env.APIM_URL || 'http://localhost:9000').replace(/\/$/, '');
const OUT = process.env.OUT || join(import.meta.dir, '..', '..', 'documentation', 'static', 'video');
const WORK = process.env.WORK || join(tmpdir(), 'apim-video-teaser');
const ASSETS = join(WORK, 'assets');
const FPS = Number(process.env.FPS || 60);
const ADMIN = { email: process.env.APIM_ADMIN_EMAIL || 'admin@otoroshi.io', password: process.env.APIM_ADMIN_PASSWORD || 'password' };
const CAROL = { email: 'carol@shop.test', password: 'carol-password' };
const WS = 'default';
const capture = !process.argv.includes('--no-capture');
const named = process.argv.find((a) => a.startsWith('--clips='))?.slice(8).split(',');
const clipsOnly = process.argv.includes('--clips-only') || !!named;
const wanted = (name) => !named || named.includes(name);

// the screens: a page of 1440 × 900 drawn at 1.5; the clips: a page of 1100 × 760 drawn at 1.6, so that
// their text stays readable in the windows of the teaser
const STILL = { width: 1440, height: 900, deviceScaleFactor: 1.5 };
const CLIP = { width: 1100, height: 760, deviceScaleFactor: 1.6 };
const CLIP_SIZE = { width: 1760, height: 1216 };

const api = (page, path, method = 'GET', body) =>
  page.evaluate(
    async (path, method, body) => {
      const r = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return r.json().catch(() => null);
    },
    path,
    method,
    body
  );

async function begin(page, { console: asAdmin = false, portal = false } = {}) {
  await page.goto(`${BASE}/backoffice/`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    localStorage.setItem('apim.theme', 'light');
    localStorage.setItem('apim.console.lang', 'en');
    localStorage.setItem('apim.portal.lang', 'en');
    window.__video?.reset();
  });
  if (asAdmin) await api(page, '/backoffice/api/auth/login', 'POST', ADMIN);
  if (portal) await api(page, `/${WS}/front/api/auth/login`, 'POST', CAROL);
}

// the subscription to try with: the first of the visitor's
async function withSubscription(page) {
  for (const sel of await page.$$('select')) {
    const value = await sel.evaluate((el) => {
      const first = el.options[0]?.textContent || '';
      return /Placeholders|No subscription/.test(first) && el.options.length > 1 ? el.options[1].value : null;
    });
    if (value) await sel.select(value);
  }
  await settle(page, 600);
}

// the cursor out of the screens
const hideCursor = (page) => page.evaluate(() => document.querySelector('#__v .v-cursor')?.style.setProperty('display', 'none'));

async function still(page, name) {
  await settle(page, 900);
  await hideCursor(page);
  await page.screenshot({ path: join(ASSETS, `${name}.jpg`), type: 'jpeg', quality: 90 });
  console.log(`  ${name}.jpg`);
}

async function stills(browser) {
  const page = await stage(browser, null, STILL);
  await begin(page, { console: true });
  const W = `${BASE}/backoffice/ws/${WS}`;
  const books = (await api(page, `/backoffice/api/workspaces/${WS}/apis`)).find((a) => a.name === 'Books');
  const A = `${W}/apis/${books.id}`;
  await go(page, A);
  await still(page, 'console-api');
  await go(page, `${A}/plans`);
  await click(page, { text: 'Edit' });
  await click(page, { text: 'Limits', within: '[role=tab]' });
  await still(page, 'console-plan');
  await go(page, `${A}/analytics?range=7d`);
  await sleep(1200);
  await still(page, 'console-analytics');
  await go(page, `${W}/observability?view=ai&range=7d`);
  await sleep(1200);
  await still(page, 'console-ai');

  await begin(page, { portal: true });
  await go(page, `${BASE}/${WS}/`);
  await still(page, 'portal-home');
  await go(page, `${BASE}/${WS}/apis`);
  await still(page, 'portal-catalogue');
  const apps = await api(page, `/${WS}/front/api/applications`);
  const app = apps.find((a) => a.name === 'Carol shop') || apps[0];
  await go(page, `${BASE}/${WS}/apps/${app.id}`);
  await still(page, 'portal-app');
  await go(page, `${BASE}/${WS}/usage?range=7d`);
  await sleep(1200);
  await still(page, 'portal-usage');
  await page.browserContext().close();
}

// a clip: filmed, made a video at 30 frames a second, then frames again — at the pace of the video
async function clip(browser, name, play) {
  const rec = await new Recorder(join(WORK, 'rec', name), CLIP_SIZE).init();
  const page = await stage(browser, rec, CLIP);
  await begin(page, { portal: true });
  await play(page, rec);
  await rec.stop();
  const file = join(WORK, `${name}.mp4`);
  const ms = await assemble(rec, file, { fps: 30, crf: 18 });
  const dir = join(ASSETS, 'clips', name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await ffmpeg(['-i', file, '-q:v', '3', join(dir, '%05d.jpg')]);
  await page.browserContext().close();
  console.log(`  ${name}: ${(ms / 1000).toFixed(1)} s`);
  return ms;
}

const BOX = 'textarea[placeholder^="Your message"]';

// the card whose text starts with the one given, right below the fixed header of the portal
async function toTop(page, text) {
  await page.evaluate((text) => {
    const header = document.querySelector('header')?.offsetHeight || 60;
    const card = [...document.querySelectorAll('.card')].find((e) => e.innerText.trim().startsWith(text));
    if (card) window.scrollTo(0, card.getBoundingClientRect().top + scrollY - header - 14);
  }, text);
  await sleep(500);
}

// an answer, once nothing is on its way any more
const answered = () => {
  const box = document.querySelector('.pt-chat-messages');
  return !!box && !!box.querySelector('.pt-chat-msg.assistant') && !box.querySelector('.spinner');
};

// the chat of an API: the message box in sight, a question typed, its answer
async function chat(page, rec, path, question, done = answered) {
  await go(page, `${BASE}/${WS}/apis/${path}/chat`);
  await withSubscription(page);
  await page.waitForFunction((box) => document.querySelector(box) && !document.querySelector(box).disabled, { timeout: 20000 }, BOX);
  await toTop(page, 'Try it with');
  await page.mouse.move(700, 600);
  page.mouseAt = { x: 700, y: 600 };
  await rec.film(page);
  rec.resume();
  await sleep(300);
  await type(page, BOX, question, { delay: 30 });
  await page.keyboard.press('Enter');
  await travel(page, 1000, 700);
  // the wait of the model cut, beyond a second
  await sleep(1000);
  rec.pause();
  await until(page, done, 90000).catch(() => console.warn(`    ! no answer to "${question}"`));
  await sleep(300);
  rec.resume();
  await sleep(600);
  // the page follows the conversation
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
  await sleep(2600);
  rec.pause();
}

async function clips(browser) {
  const out = {};
  if (wanted('ai')) out.ai = await clip(browser, 'ai', (page, rec) => chat(page, rec, 'assistant', 'Write a two-line tagline for an API that tracks parcels.'));
  if (wanted('mcp')) out.mcp = await clip(browser, 'mcp', (page, rec) => chat(page, rec, 'platform-tools', 'What is the weather like in Lyon', () => {
      const box = document.querySelector('.pt-chat-messages');
      return !!box && !!box.querySelector('.pt-chat-msg.assistant') && !box.querySelector('.spinner') && !!document.querySelector('.pt-app-host iframe');
    }));
  if (wanted('events')) out.events = await clip(browser, 'events', async (page, rec) => {
    await go(page, `${BASE}/${WS}/apis/shop-events/try`);
    await withSubscription(page);
    await toTop(page, 'Try a channel');
    for (const sel of await page.$$('select')) {
      if (await sel.evaluate((e) => [...e.options].some((o) => o.value === '20'))) await sel.select('20');
    }
    await rec.film(page);
    rec.resume();
    await click(page, { text: 'Listen' }, { idle: false });
    await type(page, '#events-payload', '{ "order": "ord_1042", "status": "shipped" }', { delay: 24 });
    await click(page, { text: 'Publish' }, { idle: false, after: 900 });
    // the event comes in when the listening ends: the wait cut
    rec.pause();
    await until(page, () => document.body.innerText.includes('specversion'), 40000).catch(() => console.warn('    ! no event received'));
    await sleep(300);
    rec.resume();
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
    await travel(page, 700, 560);
    await sleep(2400);
    rec.pause();
  });
  return out;
}

// ------------------------------------------------------------------ the run

await mkdir(OUT, { recursive: true });
await mkdir(ASSETS, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox', '--hide-scrollbars', '--allow-file-access-from-files'] });
try {
  if (capture) {
    console.log('captures');
    if (!clipsOnly) await stills(browser);
    const before = existsSync(join(ASSETS, 'clips.json')) ? JSON.parse(readFileSync(join(ASSETS, 'clips.json'), 'utf8')) : {};
    await writeFile(join(ASSETS, 'clips.json'), JSON.stringify({ ...before, ...(await clips(browser)) }));
  }
  // the clips, played within their scene: sped up when they are longer than it
  const lengths = JSON.parse(readFileSync(join(ASSETS, 'clips.json'), 'utf8'));
  const room = { ai: 4.0, mcp: 4.0, events: 2.2 };
  const clipsOf = {};
  for (const name of Object.keys(room)) {
    const count = (await readdir(join(ASSETS, 'clips', name))).length;
    clipsOf[name] = { count, fps: 30, speed: Math.max(1, count / 30 / room[name]) };
  }

  console.log('frames');
  const frames = join(WORK, 'frames');
  await rm(frames, { recursive: true, force: true });
  await mkdir(frames, { recursive: true });
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
  await page.goto(`file://${join(import.meta.dir, 'teaser.html')}`, { waitUntil: 'load' });
  const mascot = `data:image/webp;base64,${readFileSync(join(import.meta.dir, '..', '..', 'documentation', 'static', 'img', 'mascot.webp')).toString('base64')}`;
  await page.evaluate((a) => window.setAssets(a), { base: `file://${ASSETS}`, clips: clipsOf, mascot });
  await page.evaluate(() => document.fonts.ready);
  const total = Math.round(MUSIC_SECONDS * FPS);
  for (let i = 0; i < total; i++) {
    await page.evaluate((t) => window.render(t), i / FPS);
    await page.screenshot({ path: join(frames, `${String(i + 1).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 93 });
    if (i % (FPS * 5) === 0) console.log(`  ${(i / FPS).toFixed(0)} s`);
  }
} finally {
  await browser.close();
}

console.log('music and video');
const music = join(WORK, 'teaser.wav');
await writeFile(music, wav(compose()));
const file = join(OUT, 'teaser.mp4');
await ffmpeg(['-framerate', String(FPS), '-i', join(WORK, 'frames', '%05d.jpg'), '-i', music, '-c:v', 'libx264', '-preset', 'slower', '-crf', '25', '-x264-params', 'aq-mode=3', '-pix_fmt', 'yuv420p', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=7', '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', file]);
// its poster: the logo
await ffmpeg(['-ss', '3.4', '-i', file, '-frames:v', '1', '-q:v', '3', join(OUT, 'teaser.jpg')]);
console.log(file);
