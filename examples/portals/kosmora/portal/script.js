// Kosmora — the script of the portal: a field of stars behind the home, slowly drifting, in the dark theme.
// It reads nothing and sends nothing: it draws. Still for the visitors who ask for less motion.
// It runs only where the administrators of the workspace allow scripts on the portal.
(() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = () => document.documentElement.dataset.theme === 'dark';
  let canvas = null;
  let frame = 0;
  let stars = [];

  function size() {
    if (!canvas) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = canvas.clientWidth * ratio;
    canvas.height = canvas.clientHeight * ratio;
  }

  function draw() {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const { width: w, height: h } = canvas;
    const ratio = w / canvas.clientWidth;
    ctx.clearRect(0, 0, w, h);
    if (dark()) {
      for (const s of stars) {
        if (!still.matches) {
          s.x = (s.x + 0.00003 * s.z) % 1;
          s.t += 0.015 * s.z;
        }
        // fainter towards the bottom of the hero, where the page begins
        const fade = Math.max(0, 1 - s.y * 1.1);
        ctx.globalAlpha = (0.25 + 0.75 * Math.abs(Math.sin(s.t))) * s.z * fade;
        ctx.fillStyle = s.hue;
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h, s.z * 1.25 * ratio, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    frame = still.matches ? 0 : requestAnimationFrame(draw);
  }

  function mount() {
    canvas = document.createElement('canvas');
    canvas.className = 'k-stars';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.prepend(canvas);
    const hues = ['#e8ecf8', '#e8ecf8', '#e8ecf8', '#9ef0ff', '#c4b5fd'];
    // the same sky at every visit: a small generator, always started from the same seed
    let seed = 20121;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
    stars = Array.from({ length: 220 }, () => ({ x: random(), y: random(), z: 0.25 + random() * 0.75, t: random() * 6.3, hue: hues[Math.floor(random() * hues.length)] }));
    size();
    draw();
  }

  function unmount() {
    cancelAnimationFrame(frame);
    canvas?.remove();
    canvas = null;
  }

  // the portal is one page that changes: the stars follow the home, they come and go with it
  function follow() {
    const home = !!document.querySelector('.k-hero');
    if (home && !canvas) mount();
    else if (!home && canvas) unmount();
  }

  new MutationObserver(follow).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', size);
  // the theme changed: drawn again at once, even when still
  new MutationObserver(() => canvas && still.matches && draw()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  follow();
})();
