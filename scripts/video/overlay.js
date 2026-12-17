// What the videos draw over the pages they film: a cursor that follows the mouse and shows the clicks, the
// caption of the step, a spotlight on what the step is about, the title cards of the chapters and a
// terminal. Installed in every document of a filmed page; its state is kept in the sessionStorage of the
// tab, so that a navigation keeps the caption and the cursor where they were.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MASCOT = `data:image/webp;base64,${readFileSync(join(import.meta.dir, '..', '..', 'documentation', 'static', 'img', 'mascot.webp')).toString('base64')}`;

// the brand: the navy and violet of the mascot's card, its yellow
export const BRAND = { navy: '#002258', violet: '#301775', yellow: '#ffc010', ink: '#0b1020' };

const CSS = `
#__v, #__v * { box-sizing: border-box; }
#__v { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; font-family: 'Adwaita Sans', 'Inter Variable', Inter, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
#__v .v-cursor { position: fixed; left: 0; top: 0; width: 30px; height: 30px; transform: translate(-100px, -100px); will-change: transform; filter: drop-shadow(0 2px 3px rgba(0,0,0,.35)); }
#__v .v-ripple { position: fixed; width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%; border: 3px solid ${BRAND.yellow}; background: rgba(255,192,16,.18); opacity: 0; }
#__v .v-ripple.on { animation: v-ripple .55s ease-out; }
@keyframes v-ripple { from { opacity: 1; transform: scale(.35); } to { opacity: 0; transform: scale(1.25); } }
#__v .v-caption { position: fixed; left: 50%; bottom: 30px; transform: translate(-50%, 14px); max-width: 1180px; min-width: 420px; padding: 16px 26px 18px; border-radius: 18px;
  background: rgba(11, 16, 32, .86); backdrop-filter: blur(14px) saturate(1.3); color: #fff; box-shadow: 0 18px 50px rgba(5, 10, 30, .35), inset 0 0 0 1px rgba(255,255,255,.08);
  opacity: 0; transition: opacity .35s ease, transform .45s cubic-bezier(.2,.8,.2,1), top .45s ease, bottom .45s ease; }
#__v .v-caption.on { opacity: 1; transform: translate(-50%, 0); }
#__v .v-caption.top { bottom: auto; top: 86px; }
#__v .v-step { font-size: 13px; font-weight: 800; letter-spacing: .14em; text-transform: uppercase; color: ${BRAND.yellow}; margin-bottom: 6px; display: flex; gap: 10px; align-items: center; }
#__v .v-step:empty { display: none; }
#__v .v-step .v-num { display: inline-grid; place-items: center; min-width: 24px; height: 24px; padding: 0 7px; border-radius: 12px; background: ${BRAND.yellow}; color: ${BRAND.ink}; letter-spacing: 0; font-size: 13px; }
#__v .v-text { font-size: 23px; font-weight: 600; line-height: 1.38; letter-spacing: -.005em; }
#__v .v-text b { color: ${BRAND.yellow}; font-weight: 700; }
#__v .v-text code { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: .86em; background: rgba(255,255,255,.12); padding: 1px 7px; border-radius: 6px; }
#__v .v-spot { position: fixed; border-radius: 14px; opacity: 0; transition: all .5s cubic-bezier(.2,.8,.2,1);
  box-shadow: 0 0 0 4px ${BRAND.yellow}, 0 0 28px 6px rgba(255,192,16,.55), 0 0 0 9999px rgba(8, 12, 28, .5); }
#__v .v-spot.on { opacity: 1; }
#__v .v-card { position: fixed; inset: 0; display: grid; place-items: center; opacity: 0; transition: opacity .6s ease;
  background: radial-gradient(1200px 700px at 72% 30%, rgba(80, 60, 200, .55), transparent 60%), radial-gradient(900px 600px at 10% 90%, rgba(0, 120, 255, .35), transparent 60%), linear-gradient(135deg, ${BRAND.navy}, ${BRAND.violet}); }
#__v .v-card.on { opacity: 1; }
#__v .v-card .v-inner { display: grid; grid-template-columns: auto 1fr; gap: 56px; align-items: center; max-width: 1320px; padding: 0 80px; }
#__v .v-card img { width: 330px; transform: scale(.6) rotate(-8deg); opacity: 0; transition: transform .9s cubic-bezier(.2,1.4,.3,1) .15s, opacity .4s ease .15s; }
#__v .v-card.on img { transform: none; opacity: 1; }
#__v .v-card .v-kicker { color: ${BRAND.yellow}; font-weight: 800; letter-spacing: .22em; text-transform: uppercase; font-size: 22px; margin-bottom: 18px; opacity: 0; transform: translateY(16px); transition: all .6s cubic-bezier(.2,.8,.2,1) .25s; }
#__v .v-card .v-title { color: #fff; font-weight: 900; font-size: 76px; line-height: 1.02; letter-spacing: -.025em; opacity: 0; transform: translateY(30px); transition: all .7s cubic-bezier(.2,.8,.2,1) .35s; }
#__v .v-card .v-title em { font-style: normal; color: ${BRAND.yellow}; }
#__v .v-card .v-sub { color: rgba(255,255,255,.82); font-size: 28px; font-weight: 500; line-height: 1.4; margin-top: 24px; max-width: 820px; opacity: 0; transform: translateY(20px); transition: all .7s cubic-bezier(.2,.8,.2,1) .5s; }
#__v .v-card .v-chips { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 30px; opacity: 0; transform: translateY(16px); transition: all .7s cubic-bezier(.2,.8,.2,1) .7s; }
#__v .v-card .v-chips span { padding: 9px 18px; border-radius: 999px; background: rgba(255,255,255,.1); box-shadow: inset 0 0 0 1px rgba(255,255,255,.22); color: #fff; font-size: 20px; font-weight: 600; }
#__v .v-card.on .v-kicker, #__v .v-card.on .v-title, #__v .v-card.on .v-sub, #__v .v-card.on .v-chips { opacity: 1; transform: none; }
#__v .v-term { position: fixed; left: 50%; top: 45%; width: 1180px; transform: translate(-50%, -46%) scale(.97); opacity: 0; transition: all .45s cubic-bezier(.2,.8,.2,1);
  border-radius: 14px; overflow: hidden; background: #0d1117; box-shadow: 0 40px 120px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.08); }
#__v .v-term.on { opacity: 1; transform: translate(-50%, -50%); }
#__v .v-term-back { position: fixed; inset: 0; background: rgba(8, 12, 28, .45); opacity: 0; transition: opacity .45s ease; }
#__v .v-term-back.on { opacity: 1; }
#__v .v-term .v-bar { height: 40px; display: flex; align-items: center; gap: 8px; padding: 0 16px; background: #161b22; color: #8b949e; font-size: 14px; font-weight: 600; }
#__v .v-term .v-bar i { width: 13px; height: 13px; border-radius: 50%; display: inline-block; }
#__v .v-term .v-bar span { margin-left: 10px; }
#__v .v-term pre { margin: 0; padding: 20px 26px 24px; min-height: 200px; max-height: 560px; overflow: hidden; color: #e6edf3; font: 500 17px/1.5 'JetBrains Mono', ui-monospace, monospace; white-space: pre-wrap; word-break: break-all; }
#__v .v-term .p { color: ${BRAND.yellow}; }
#__v .v-term .ok { color: #3fb950; font-weight: 700; }
#__v .v-term .ko { color: #ff7b72; font-weight: 700; }
#__v .v-term .dim { color: #8b949e; }
#__v .v-term .caret { display: inline-block; width: 10px; height: 1.1em; vertical-align: -3px; background: #e6edf3; animation: v-blink 1s steps(1) infinite; }
@keyframes v-blink { 50% { opacity: 0; } }
`;

// the cursor, an arrow
const ARROW = `<svg viewBox="0 0 24 24" width="30" height="30"><path d="M3.5 2.2 20 13.4l-7.4 1.2 4.3 7.1-3 1.7-4.2-7.2-5.6 4.9z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

// runs in the page: everything the videos draw, and the functions to draw it
function install(CSS, ARROW, MASCOT) {
  if (window.__video) return;
  const KEY = '__video';
  const state = () => {
    try {
      return JSON.parse(sessionStorage.getItem(KEY) || '{}');
    } catch {
      return {};
    }
  };
  const save = (patch) => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ ...state(), ...patch }));
    } catch {}
  };
  let root;
  const $ = (sel) => root?.querySelector(sel);
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  // a caption takes **bold** and `code`
  const rich = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>');

  function place(x, y) {
    const c = $('.v-cursor');
    if (c) c.style.transform = `translate(${x - 4}px, ${y - 3}px)`;
  }
  function mount() {
    if (document.getElementById('__v')) return;
    root = document.createElement('div');
    root.id = '__v';
    root.innerHTML = `<style>${CSS}</style><div class="v-spot"></div><div class="v-term-back"></div><div class="v-term"><div class="v-bar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i><span></span></div><pre></pre></div><div class="v-caption"><div class="v-step"></div><div class="v-text"></div></div><div class="v-card"><div class="v-inner"><img src="${MASCOT}"><div><div class="v-kicker"></div><div class="v-title"></div><div class="v-sub"></div><div class="v-chips"></div></div></div></div><div class="v-ripple"></div><div class="v-cursor">${ARROW}</div>`;
    document.documentElement.appendChild(root);
    const s = state();
    if (s.cursor) place(s.cursor.x, s.cursor.y);
    if (s.caption) caption(s.caption, { instant: true });
    if (s.card) card(s.card, { instant: true });
  }
  document.addEventListener('mousemove', (e) => {
    place(e.clientX, e.clientY);
    save({ cursor: { x: e.clientX, y: e.clientY } });
  }, true);
  document.addEventListener('mousedown', (e) => {
    const r = $('.v-ripple');
    if (!r) return;
    r.style.left = `${e.clientX}px`;
    r.style.top = `${e.clientY}px`;
    r.classList.remove('on');
    void r.offsetWidth;
    r.classList.add('on');
  }, true);

  function caption(c, { instant } = {}) {
    const el = $('.v-caption');
    if (!el) return;
    if (!c) {
      el.classList.remove('on');
      save({ caption: null });
      return;
    }
    const fill = () => {
      $('.v-step').innerHTML = c.step ? `${c.num ? `<span class="v-num">${esc(c.num)}</span>` : ''}${esc(c.step)}` : '';
      $('.v-text').innerHTML = rich(c.text);
      el.classList.toggle('top', !!c.top);
      el.classList.add('on');
    };
    if (instant || !el.classList.contains('on')) fill();
    else {
      el.classList.remove('on');
      setTimeout(fill, 260);
    }
    save({ caption: c });
  }
  function spot(rect, pad = 8) {
    const el = $('.v-spot');
    if (!el) return;
    if (!rect) return el.classList.remove('on');
    Object.assign(el.style, { left: `${rect.x - pad}px`, top: `${rect.y - pad}px`, width: `${rect.width + 2 * pad}px`, height: `${rect.height + 2 * pad}px` });
    el.classList.add('on');
  }
  function card(c, { instant } = {}) {
    const el = $('.v-card');
    if (!el) return;
    if (!c) {
      el.classList.remove('on');
      save({ card: null });
      return;
    }
    $('.v-kicker').textContent = c.kicker || '';
    $('.v-title').innerHTML = esc(c.title).replace(/\*(.+?)\*/g, '<em>$1</em>');
    $('.v-sub').textContent = c.sub || '';
    $('.v-chips').innerHTML = (c.chips || []).map((x) => `<span>${esc(x)}</span>`).join('');
    if (instant) el.style.transition = 'none';
    el.classList.add('on');
    if (instant) setTimeout(() => (el.style.transition = ''), 50);
    save({ card: c });
  }
  // a terminal: the command typed, then its output
  async function terminal({ title, lines }) {
    const t = $('.v-term');
    const pre = t.querySelector('pre');
    t.querySelector('.v-bar span').textContent = title || 'Terminal';
    pre.innerHTML = '';
    $('.v-term-back').classList.add('on');
    t.classList.add('on');
    await new Promise((r) => setTimeout(r, 500));
    for (const line of lines) {
      if (line.type === 'command') {
        const span = document.createElement('span');
        pre.insertAdjacentHTML('beforeend', '<span class="p">$ </span>');
        pre.appendChild(span);
        const caret = document.createElement('span');
        caret.className = 'caret';
        pre.appendChild(caret);
        for (const ch of line.text) {
          span.textContent += ch;
          await new Promise((r) => setTimeout(r, ch === ' ' ? 45 : 22 + Math.random() * 30));
        }
        await new Promise((r) => setTimeout(r, 350));
        caret.remove();
        pre.insertAdjacentHTML('beforeend', '\n');
      } else {
        pre.insertAdjacentHTML('beforeend', `<span class="${line.type || ''}">${esc(line.text)}</span>\n`);
        await new Promise((r) => setTimeout(r, line.wait ?? 40));
      }
    }
  }
  function closeTerminal() {
    $('.v-term')?.classList.remove('on');
    $('.v-term-back')?.classList.remove('on');
  }
  // a frame for the recorder when nothing moves
  function nudge() {
    const c = $('.v-cursor');
    if (c) c.style.opacity = c.style.opacity === '0.999' ? '1' : '0.999';
  }
  function reset() {
    sessionStorage.removeItem(KEY);
    caption(null);
    card(null);
    spot(null);
    closeTerminal();
  }
  window.__video = { caption, spot, card, terminal, closeTerminal, nudge, reset, place };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
}

export const OVERLAY = `(${install.toString()})(${JSON.stringify(CSS)}, ${JSON.stringify(ARROW)}, ${JSON.stringify(MASCOT)});`;
