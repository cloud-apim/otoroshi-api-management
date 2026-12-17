// The studio of the videos: a recorder that films a page of chromium (the frames of its screencast, with
// their time), cut where it is paused; the gestures of someone using the page — a mouse that travels,
// clicks, types, scrolls —, drawn by the overlay (overlay.js); and the assembly of the frames into a video
// by ffmpeg, at a constant frame rate.

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OVERLAY } from './overlay.js';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// the size of a filmed page, and of the video: a page of 1600 × 900 drawn at 1.2, so 1920 × 1080
export const VIEW = { width: 1600, height: 900, deviceScaleFactor: 1.2 };
export const SIZE = { width: 1920, height: 1080 };

// ------------------------------------------------------------------ the recorder

export class Recorder {
  // the frames, at most of the size given: the size of the video
  constructor(dir, size = SIZE) {
    this.dir = dir;
    this.size = size;
    this.frames = [];
    this.segments = [];
    this.paused = true;
    this.n = 0;
    this.writes = [];
  }
  async init() {
    await rm(this.dir, { recursive: true, force: true });
    await mkdir(this.dir, { recursive: true });
    return this;
  }
  // the page filmed from now on
  async film(page) {
    if (this.page === page) return;
    if (this.session) {
      await this.session.send('Page.stopScreencast').catch(() => {});
      await this.session.detach().catch(() => {});
    }
    this.page = page;
    await page.bringToFront();
    const session = (this.session = await page.createCDPSession());
    session.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      if (this.paused || this.session !== session) return;
      const t = metadata?.timestamp ? metadata.timestamp * 1000 : Date.now();
      const file = join(this.dir, `${String(++this.n).padStart(6, '0')}.jpg`);
      this.frames.push({ t, file });
      this.writes.push(writeFile(file, Buffer.from(data, 'base64')));
    });
    await session.send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: this.size.width, maxHeight: this.size.height, everyNthFrame: 1 });
    await page.evaluate(() => window.__video?.nudge()).catch(() => {});
  }
  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.from = Date.now();
    this.page?.evaluate(() => window.__video?.nudge()).catch(() => {});
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.segments.push({ start: this.from, end: Date.now() });
  }
  // the time of the video now: what was filmed until now
  now() {
    return this.segments.reduce((n, s) => n + s.end - s.start, 0) + (this.paused ? 0 : Date.now() - this.from);
  }
  async stop() {
    this.pause();
    if (this.session) await this.session.send('Page.stopScreencast').catch(() => {});
    await Promise.all(this.writes);
  }
  // the frames on the time of the video: each shown until the next, a segment starting on its first frame
  timeline() {
    const out = [];
    let offset = 0;
    let last = null;
    for (const s of this.segments) {
      const inside = this.frames.filter((f) => f.t >= s.start && f.t < s.end);
      const before = this.frames.filter((f) => f.t < s.start).at(-1) || last;
      const first = inside[0];
      // the segment opens on the frame the page showed then
      if (before && (!first || first.t - s.start > 40)) out.push({ at: offset, file: before.file });
      for (const f of inside) out.push({ at: offset + (f.t - s.start), file: f.file });
      if (inside.length) last = inside.at(-1);
      offset += s.end - s.start;
    }
    return { frames: out, duration: offset };
  }
}

// a video of the frames of a recorder, at a constant rate
export async function assemble(recorder, file, { fps = 30, crf = 23 } = {}) {
  const { frames, duration } = recorder.timeline();
  if (!frames.length) throw new Error('nothing filmed');
  const lines = ['ffconcat version 1.0'];
  frames.forEach((f, i) => {
    const next = i + 1 < frames.length ? frames[i + 1].at : duration;
    const d = Math.max(0, (next - f.at) / 1000);
    if (d <= 0) return;
    lines.push(`file '${f.file}'`, `duration ${d.toFixed(4)}`);
  });
  lines.push(`file '${frames.at(-1).file}'`);
  const list = join(recorder.dir, 'frames.ffconcat');
  await writeFile(list, `${lines.join('\n')}\n`);
  const { width, height } = recorder.size;
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-vf', `scale=${width}:${height}:flags=lanczos,fps=${fps},format=yuv420p`, '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf), '-tune', 'animation', '-movflags', '+faststart', '-an', file]);
  return duration;
}

export async function ffmpeg(args) {
  const p = Bun.spawn(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', ...args], { stdout: 'inherit', stderr: 'inherit' });
  if ((await p.exited) !== 0) throw new Error(`ffmpeg ${args.join(' ')} failed`);
}

// ------------------------------------------------------------------ a filmed page

export async function stage(browser, recorder, view = VIEW) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(view);
  await page.evaluateOnNewDocument(OVERLAY);
  page.on('pageerror', (e) => console.warn(`    ! ${e.message}`));
  page.on('dialog', (d) => {
    console.warn(`    ! dialog: ${d.message()}`);
    d.dismiss();
  });
  page.recorder = recorder;
  page.view = view;
  page.mouseAt = { x: view.width / 2, y: view.height / 2 };
  return page;
}

export async function settle(page, ms = 500) {
  await page.waitForNetworkIdle({ idleTime: 300, timeout: 8000 }).catch(() => {});
  await sleep(ms);
}

export async function go(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await settle(page);
  // the cursor where it was
  await page.mouse.move(page.mouseAt.x, page.mouseAt.y);
}

export const until = (page, fn, timeout = 20000, ...args) => page.waitForFunction(fn, { timeout, polling: 250 }, ...args);

// the time someone takes to read a caption: 2 s, and a little more per word
export const readTime = (text) => 1400 + String(text).split(/\s+/).length * 230;

// the caption of a step; it stays until the next one. `hold` waits as long as it takes to read it
export async function say(page, text, { step, num, top = false, hold = true } = {}) {
  await page.evaluate((c) => window.__video.caption(c), { text, step, num, top });
  if (hold) await sleep(readTime(text) * (typeof hold === 'number' ? hold : 1));
}
export const unsay = (page) => page.evaluate(() => window.__video.caption(null));

// a title card over the whole page
export async function card(page, c, ms = 4200) {
  await page.evaluate((c) => window.__video.card(c), c);
  await sleep(ms);
}
export const uncard = async (page) => {
  await page.evaluate(() => window.__video.card(null));
  await sleep(700);
};

// the element: a handle, a selector, or { text, within } — the visible button, link, tab… whose text (or
// aria-label) is the one given, else the first that starts with it
export async function find(page, target) {
  if (target && typeof target === 'object' && 'asElement' in target) return target;
  if (typeof target === 'string') {
    const h = await page.waitForSelector(target, { visible: true, timeout: 15000 }).catch(() => null);
    if (!h) throw new Error(`nothing for ${target}`);
    return h;
  }
  // { contains, within }: the smallest element (a block of the page, a card…) whose text has the one given
  const { text, contains, within = contains ? 'div, section, article, form, li, tr, p, span' : 'button, a, [role=tab], tr.clickable, label.switch', minHeight = 0 } = target;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const h = await page.evaluateHandle(
      (text, contains, within, minHeight) => {
        const els = [...document.querySelectorAll(within)].filter((e) => e.offsetParent !== null && !e.closest('#__v'));
        if (contains) {
          const area = (e) => e.offsetWidth * e.offsetHeight;
          return els.filter((e) => e.innerText.includes(contains) && e.offsetHeight >= minHeight).sort((a, b) => area(a) - area(b))[0] || null;
        }
        const label = (e) => e.getAttribute('aria-label') || '';
        return els.find((e) => e.innerText.trim() === text || label(e) === text) || els.find((e) => e.innerText.trim().startsWith(text)) || null;
      },
      text,
      contains,
      within,
      minHeight
    );
    const el = h.asElement();
    if (el) return el;
    await sleep(250);
  }
  throw new Error(`nothing for "${text || contains}"`);
}

// the field whose label starts with the one given
export async function field(page, label, scope = '') {
  const h = await page.evaluateHandle(
    (label, scope) => {
      const fields = [...document.querySelectorAll(`${scope} .field, ${scope} .setting`)].filter((f) => f.offsetParent !== null);
      const f = fields.find((f) => (f.querySelector('label, .s-label')?.innerText || '').trim().startsWith(label));
      return f?.querySelector('input, textarea') || null;
    },
    label,
    scope
  );
  const el = h.asElement();
  if (!el) throw new Error(`no field "${label}"`);
  return el;
}

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// the mouse, travelling to a point as a hand would
export async function travel(page, x, y) {
  const from = page.mouseAt;
  const dist = Math.hypot(x - from.x, y - from.y);
  const ms = Math.min(950, 320 + dist * 0.55);
  const steps = Math.max(8, Math.round(ms / 16));
  for (let i = 1; i <= steps; i++) {
    const k = ease(i / steps);
    await page.mouse.move(from.x + (x - from.x) * k, from.y + (y - from.y) * k);
    await sleep(16);
  }
  page.mouseAt = { x, y };
}

// the element in sight: scrolled to, if it is not
export async function reveal(page, el) {
  const inView = await el.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return r.top >= 70 && r.bottom <= innerHeight - 20;
  });
  if (!inView) {
    await el.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    await sleep(700);
  }
  const box = await el.boundingBox();
  if (!box) throw new Error('the element has no box');
  return box;
}

// the mouse on an element; the caption out of its way
export async function point(page, target, { dx = 0.5, dy = 0.5 } = {}) {
  const el = await find(page, target);
  const box = await reveal(page, el);
  // the caption goes up when what is pointed at is under it
  await page.evaluate((low) => {
    const c = document.querySelector('#__v .v-caption');
    if (c && c.classList.contains('on')) c.classList.toggle('top', low);
  }, box.y + box.height > page.view.height - 160);
  const x = box.x + box.width * dx;
  const y = box.y + Math.min(box.height * dy, 40);
  await travel(page, x, y);
  return el;
}

export async function click(page, target, opts = {}) {
  const el = await point(page, target, opts);
  await sleep(opts.before ?? 180);
  await page.mouse.down();
  await sleep(70);
  await page.mouse.up();
  // a click that opens a long request (a stream, a long poll) does not wait for the network to rest
  if (opts.idle === false) await sleep(opts.after ?? 300);
  else await settle(page, opts.after ?? 450);
  return el;
}

// typed as someone types: emptied first, then a key at a time
export async function type(page, target, text, { delay = 38, clear = true } = {}) {
  await click(page, target, { after: 150, idle: false });
  if (clear) {
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
  }
  for (const ch of text) {
    await page.keyboard.type(ch);
    await sleep(delay * (0.6 + Math.random() * 0.8));
  }
  await sleep(250);
}

// a spotlight on an element, a while
export async function spotlight(page, target, ms = 2600, pad = 8) {
  const el = await find(page, target);
  const box = await reveal(page, el);
  await page.evaluate((r, pad) => window.__video.spot(r, pad), { x: box.x, y: box.y, width: box.width, height: box.height }, pad);
  await sleep(ms);
  await page.evaluate(() => window.__video.spot(null));
  await sleep(350);
}

// scrolled by the wheel, smoothly, where the mouse is
export async function scroll(page, dy, ms = 1400) {
  const steps = Math.round(ms / 30);
  let done = 0;
  for (let i = 1; i <= steps; i++) {
    const to = Math.round(dy * ease(i / steps));
    await page.mouse.wheel({ deltaY: to - done });
    done = to;
    await sleep(30);
  }
  await sleep(300);
}

export async function terminal(page, t) {
  await page.evaluate((t) => window.__video.terminal(t), t);
}
export async function closeTerminal(page) {
  await page.evaluate(() => window.__video.closeTerminal());
  await sleep(500);
}
