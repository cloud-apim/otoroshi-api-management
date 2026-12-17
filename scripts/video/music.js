// The music of the teaser, synthesized: 30 seconds at 120 beats a minute (a beat is half a second, a bar
// two), so that the cuts of the teaser fall on the beats. No sample, no file: oscillators, noise,
// filters, a reverb — written as a 16-bit stereo WAV.
//
//   bars 0     four stabs, one a word of the opening
//   bar  1     the impact of the logo, the pad
//   bars 2–12  the groove: kick, claps, hats, a pumping bass, the pad, an arpeggio
//   bar  13    the build: a roll, a riser
//   bar  14    the impact of the end card, the last chord ringing out

const SR = 44100;
const BPM = 120;
const BEAT = 60 / BPM;
const BAR = 4 * BEAT;
export const MUSIC_SECONDS = 30;

const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

// a filter of RBJ's cookbook
function biquad(type, f, q = 0.707) {
  const s = { x1: 0, x2: 0, y1: 0, y2: 0 };
  const set = (f) => {
    const w = (2 * Math.PI * Math.min(f, SR * 0.45)) / SR;
    const a = Math.sin(w) / (2 * q);
    const c = Math.cos(w);
    let b0, b1, b2;
    if (type === 'lp') [b0, b1, b2] = [(1 - c) / 2, 1 - c, (1 - c) / 2];
    else if (type === 'hp') [b0, b1, b2] = [(1 + c) / 2, -(1 + c), (1 + c) / 2];
    else [b0, b1, b2] = [a, 0, -a];
    const a0 = 1 + a;
    Object.assign(s, { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: (-2 * c) / a0, a2: (1 - a) / a0 });
  };
  set(f);
  const run = (x) => {
    const y = s.b0 * x + s.b1 * s.x1 + s.b2 * s.x2 - s.a1 * s.y1 - s.a2 * s.y2;
    s.x2 = s.x1;
    s.x1 = x;
    s.y2 = s.y1;
    s.y1 = y;
    return y;
  };
  run.set = set;
  return run;
}

// a saw without too much aliasing (polyBLEP)
function saw(phase, dt) {
  let v = 2 * phase - 1;
  if (phase < dt) {
    const t = phase / dt;
    v -= t + t - t * t - 1;
  } else if (phase > 1 - dt) {
    const t = (phase - 1) / dt;
    v -= t * t + t + t + 1;
  }
  return v;
}

let seed = 7;
const noise = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2147483648 - 1;
};

export function compose() {
  const N = Math.round(MUSIC_SECONDS * SR);
  const L = new Float32Array(N);
  const R = new Float32Array(N);
  const sendL = new Float32Array(N);
  const sendR = new Float32Array(N);
  // what the kick ducks: the pad and the bass
  const DL = new Float32Array(N);
  const DR = new Float32Array(N);
  const kicks = [];

  const add = (i, l, r, send = 0, ducked = false) => {
    if (i < 0 || i >= N) return;
    if (ducked) {
      DL[i] += l;
      DR[i] += r;
    } else {
      L[i] += l;
      R[i] += r;
    }
    if (send) {
      sendL[i] += l * send;
      sendR[i] += r * send;
    }
  };

  function kick(t, gain = 0.95) {
    kicks.push(t);
    const at = Math.round(t * SR);
    let ph = 0;
    for (let i = 0; i < SR * 0.45; i++) {
      const s = i / SR;
      const f = 46 + 120 * Math.exp(-s * 30);
      ph += (2 * Math.PI * f) / SR;
      const v = Math.sin(ph) * Math.exp(-s * 6.5) * gain + (i < 90 ? noise() * 0.25 * (1 - i / 90) : 0);
      add(at + i, v, v);
    }
  }
  function clap(t, gain = 0.32) {
    const at = Math.round(t * SR);
    const bp = biquad('bp', 1600, 1.2);
    for (let i = 0; i < SR * 0.3; i++) {
      const s = i / SR;
      const env = (s < 0.01 ? 1 : s < 0.02 ? 0.7 : s < 0.03 ? 0.85 : 0.8) * Math.exp(-Math.max(0, s - 0.03) * 18);
      const v = bp(noise()) * env * gain * 2.4;
      add(at + i, v, v, 0.5);
    }
  }
  function hat(t, open = false, gain = 0.1, pan = 0.2) {
    const at = Math.round(t * SR);
    const hp = biquad('hp', 7500, 0.8);
    const len = open ? 0.16 : 0.035;
    for (let i = 0; i < SR * len * 3; i++) {
      const s = i / SR;
      const v = hp(noise()) * Math.exp((-s / len) * 2.2) * gain;
      add(at + i, v * (1 - pan), v * (1 + pan));
    }
  }
  // a voice of detuned saws, filtered, with an envelope; spread over the two channels
  function voice(t, dur, notes, { gain = 0.1, cutoff = 1800, attack = 0.01, release = 0.25, detune = 0.08, send = 0.35, q = 0.9, sweep = null } = {}) {
    const at = Math.round(t * SR);
    const len = Math.round((dur + release) * SR);
    const fl = biquad('lp', cutoff, q);
    const fr = biquad('lp', cutoff, q);
    const oscs = notes.flatMap((m) => [-1, 0, 1].map((d) => ({ f: hz(m) * Math.pow(2, (d * detune) / 12), ph: Math.random(), side: d })));
    for (let i = 0; i < len; i++) {
      const s = i / SR;
      if (sweep && i % 64 === 0) {
        const c = sweep(s);
        fl.set(c);
        fr.set(c);
      }
      const env = (s < attack ? s / attack : 1) * (s > dur ? Math.max(0, 1 - (s - dur) / release) : 1);
      let l = 0;
      let r = 0;
      for (const o of oscs) {
        const dt = o.f / SR;
        o.ph = (o.ph + dt) % 1;
        const v = saw(o.ph, dt);
        l += v * (o.side <= 0 ? 1 : 0.4);
        r += v * (o.side >= 0 ? 1 : 0.4);
      }
      const g = (env * gain) / oscs.length;
      add(at + i, fl(l) * g * 3, fr(r) * g * 3, send, true);
    }
  }
  function pluck(t, m, { gain = 0.07, decay = 0.16, pan = 0, send = 0.45 } = {}) {
    const at = Math.round(t * SR);
    const f = hz(m);
    const lp = biquad('lp', 5200, 1.4);
    let ph = 0;
    for (let i = 0; i < SR * (decay * 5); i++) {
      const s = i / SR;
      if (i % 64 === 0) lp.set(900 + 6000 * Math.exp(-s * 18));
      ph = (ph + f / SR) % 1;
      const v = lp(saw(ph, f / SR) * 0.6 + (ph < 0.5 ? 0.4 : -0.4)) * Math.exp(-s / decay) * gain;
      add(at + i, v * (1 - pan), v * (1 + pan), send);
    }
  }
  function bass(t, m, dur = BEAT / 2 - 0.02) {
    const at = Math.round(t * SR);
    const lp = biquad('lp', 520, 1.1);
    let ph = 0;
    let sub = 0;
    for (let i = 0; i < SR * (dur + 0.05); i++) {
      const s = i / SR;
      const f = hz(m);
      ph = (ph + f / SR) % 1;
      sub += (2 * Math.PI * (f / 2)) / SR;
      const env = Math.min(1, s / 0.004) * (s > dur ? Math.max(0, 1 - (s - dur) / 0.05) : 1) * (0.75 + 0.25 * Math.exp(-s * 12));
      const v = (lp(saw(ph, f / SR)) * 0.55 + Math.sin(sub) * 0.5) * env * 0.26;
      add(at + i, v, v, 0, true);
    }
  }
  function riser(t, dur) {
    const at = Math.round(t * SR);
    const bp = biquad('bp', 400, 2.5);
    for (let i = 0; i < SR * dur; i++) {
      const s = i / SR;
      const k = s / dur;
      if (i % 64 === 0) bp.set(300 * Math.pow(30, k));
      const v = bp(noise()) * Math.pow(k, 1.6) * 0.42;
      add(at + i, v * (1 - 0.4 * Math.sin(s * 9)), v * (1 + 0.4 * Math.sin(s * 9)), 0.4);
    }
  }
  function impact(t, gain = 1) {
    const at = Math.round(t * SR);
    const hp = biquad('hp', 3000, 0.7);
    let ph = 0;
    for (let i = 0; i < SR * 2.2; i++) {
      const s = i / SR;
      ph += (2 * Math.PI * (38 + 40 * Math.exp(-s * 8))) / SR;
      const boom = Math.sin(ph) * Math.exp(-s * 2.2) * 0.7;
      const crash = hp(noise()) * Math.exp(-s * 2.6) * 0.22;
      add(at + i, (boom + crash) * gain, (boom + crash * 0.9) * gain, 0.6);
    }
    kicks.push(t);
  }

  // the chords: A minor, F, C, G — bright and going somewhere
  const CHORDS = [
    { pad: [57, 60, 64, 69], bass: 45, arp: [69, 72, 76, 81] },
    { pad: [53, 57, 60, 65], bass: 41, arp: [65, 69, 72, 77] },
    { pad: [55, 60, 64, 67], bass: 48, arp: [67, 72, 76, 79] },
    { pad: [55, 59, 62, 67], bass: 43, arp: [67, 71, 74, 79] },
  ];
  const ARP = [0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 2, 3, 3, 2, 1, 2];

  // bar 0: the four words, a stab each
  for (let b = 0; b < 4; b++) {
    const t = b * BEAT;
    kick(t, 0.9);
    voice(t, 0.18, CHORDS[b].pad.map((m) => m + 12), { gain: 0.16, cutoff: 3200, release: 0.3, send: 0.6 });
    if (b === 3) riser(t, BEAT);
  }
  // bar 1: the logo
  impact(BAR);
  voice(BAR, BAR - 0.1, CHORDS[0].pad, { gain: 0.13, attack: 0.2, release: 0.6, cutoff: 600, sweep: (s) => 600 + 2200 * Math.min(1, s / 2) });
  [0, 1, 2, 3, 2, 3, 1, 3].forEach((n, i) => pluck(BAR + i * (BEAT / 2), CHORDS[0].arp[n] + 12, { gain: 0.045, decay: 0.3, pan: i % 2 ? 0.5 : -0.5 }));
  // bars 2–12: the groove
  for (let bar = 2; bar <= 12; bar++) {
    const t0 = bar * BAR;
    const ch = CHORDS[(bar - 2) % 4];
    const lift = bar >= 7;
    voice(t0, BAR - 0.05, ch.pad, { gain: lift ? 0.11 : 0.09, attack: 0.08, release: 0.3, cutoff: lift ? 2600 : 1700 });
    for (let b = 0; b < 4; b++) {
      const t = t0 + b * BEAT;
      kick(t);
      if (b % 2 === 1) clap(t);
      hat(t + BEAT / 2, true, 0.07);
      hat(t + BEAT / 4, false, 0.045, -0.3);
      hat(t + (3 * BEAT) / 4, false, 0.045, 0.3);
      bass(t + BEAT / 2, ch.bass);
      if (lift) bass(t + BEAT * 0.75, ch.bass + 12, BEAT / 4 - 0.02);
    }
    for (let k = 0; k < 16; k++) pluck(t0 + k * (BEAT / 4), ch.arp[ARP[k]] + (lift && k % 4 === 3 ? 12 : 0), { gain: lift ? 0.055 : 0.042, pan: k % 2 ? 0.45 : -0.45 });
  }
  // bar 13: the build
  const t13 = 13 * BAR;
  voice(t13, BAR, CHORDS[3].pad, { gain: 0.1, attack: 0.1, cutoff: 800, sweep: (s) => 800 + 4500 * (s / BAR) });
  for (let b = 0; b < 4; b++) kick(t13 + b * BEAT, 0.8);
  for (let k = 0; k < 16; k++) clap(t13 + k * (BAR / 16) * (1 - 0.0 * k), 0.08 + 0.2 * (k / 16));
  riser(t13, BAR);
  // bar 14: the end card
  const t14 = 14 * BAR;
  impact(t14, 1.1);
  voice(t14, 1.3, [48, 55, 60, 64, 67, 74], { gain: 0.15, attack: 0.02, release: 0.8, cutoff: 3000, sweep: (s) => 3000 * Math.exp(-s * 0.8) + 500 });
  [72, 76, 79, 84, 79, 76].forEach((m, i) => pluck(t14 + 0.12 * i, m, { gain: 0.05, decay: 0.5, pan: i % 2 ? 0.5 : -0.5 }));

  // the pad and the bass make room for the kick (sidechain)
  kicks.sort((a, b) => a - b);
  let k = 0;
  for (let n = 0; n < N; n++) {
    const s = n / SR;
    while (k + 1 < kicks.length && kicks[k + 1] <= s) k++;
    const since = kicks.length && kicks[k] <= s ? s - kicks[k] : 10;
    const duck = 1 - 0.6 * Math.exp(-since * 9);
    L[n] += DL[n] * duck;
    R[n] += DR[n] * duck;
  }

  // the reverb: four combs and two all-passes (Schroeder), on what was sent to it
  const reverb = (input, offset) => {
    const out = new Float32Array(N);
    const combs = [1557, 1617, 1491, 1422].map((d) => ({ d: d + offset, buf: new Float32Array(d + offset), i: 0, f: 0 }));
    for (let n = 0; n < N; n++) {
      let s = 0;
      for (const c of combs) {
        const y = c.buf[c.i];
        c.f = y * 0.75 + c.f * 0.25;
        c.buf[c.i] = input[n] + c.f * 0.8;
        c.i = (c.i + 1) % c.d;
        s += y;
      }
      out[n] = s / 4;
    }
    for (const d of [225, 556]) {
      const buf = new Float32Array(d);
      let i = 0;
      for (let n = 0; n < N; n++) {
        const y = buf[i];
        const x = out[n];
        buf[i] = x + y * 0.5;
        out[n] = y - x * 0.5;
        i = (i + 1) % d;
      }
    }
    return out;
  };
  const rl = reverb(sendL, 0);
  const rr = reverb(sendR, 23);
  for (let n = 0; n < N; n++) {
    L[n] += rl[n] * 0.32;
    R[n] += rr[n] * 0.32;
  }

  // the master: softly clipped, faded at the end, brought to -1 dBFS
  let peak = 0;
  for (let n = 0; n < N; n++) {
    const s = n / SR;
    const fade = Math.min(1, s / 0.01) * (s > MUSIC_SECONDS - 1.2 ? Math.max(0, (MUSIC_SECONDS - s) / 1.2) : 1);
    L[n] = Math.tanh(L[n] * 1.1) * fade;
    R[n] = Math.tanh(R[n] * 1.1) * fade;
    peak = Math.max(peak, Math.abs(L[n]), Math.abs(R[n]));
  }
  const g = 0.89 / (peak || 1);
  return { L: L.map((v) => v * g), R: R.map((v) => v * g) };
}

export function wav({ L, R }) {
  const n = L.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i])) * 32767), 46 + i * 4);
  }
  return buf;
}

if (import.meta.main) {
  const out = process.argv[2] || 'teaser.wav';
  await Bun.write(out, wav(compose()));
  console.log(out);
}
