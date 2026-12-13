// Shared Web Audio pieces for the MX viewer: noise, a reverb, the ambience beds (crowd, rain, wind, the pit-lane
// generator) and every one-shot (gate drop, crash impacts and tumbling, landings, a sliding bike, the crowd, PA
// chimes, thunder). Adapted from the Pitwall site's static/js/sound/synth.js; all synthesized, no audio files.
// One-shots take A.pf, the playback pitch factor: slow-motion replays play them lower and longer.

export function makeShared(ctx) {
  const sr = ctx.sampleRate;
  const noise = ctx.createBuffer(1, Math.floor(sr * 3), sr);
  const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  // pink-ish noise for the crowd (less hiss than white)
  const pink = ctx.createBuffer(1, Math.floor(sr * 4), sr), pd = pink.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < pd.length; i++) { const w = Math.random() * 2 - 1; b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0527; pd[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2; }
  return { noise, pink, reverb: impulse(ctx, 1.8, 3.6) };
}
function impulse(ctx, secs, decay) {   // open-air: a short, sparse tail (grandstands, banks, trees)
  const sr = ctx.sampleRate, len = Math.floor(sr * secs), b = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay) * Math.min(1, i / (sr * 0.03)) * (Math.random() < 0.3 ? 1.6 : 0.6);
  }
  return b;
}

// ---------------------------------------------------------------- helpers
export const gainN = (ctx, v = 0) => { const g = ctx.createGain(); g.gain.value = v; return g; };
export function filt(ctx, type, f, q = 0.7) { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }
export function noiseSrc(A, t, dur, buf) {
  const s = A.ctx.createBufferSource(); s.buffer = buf || A.sh.noise; s.loop = true; s.playbackRate.value = A.pf || 1;
  s.start(t, Math.random() * 2.5); s.stop(t + dur + 0.05); return s;
}
export function osc(A, type, f, t, dur) {
  const o = A.ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f * (A.pf || 1), t); o.start(t); o.stop(t + dur + 0.05); return o;
}
export const chain = (...n) => { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; };
export function env(g, t, peak, a, d, hold = 0) {
  const p = g.gain;
  p.setValueAtTime(0.0001, t);
  p.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
  if (hold) p.setValueAtTime(Math.max(0.0002, peak), t + a + hold);
  p.exponentialRampToValueAtTime(0.0001, t + a + hold + d);
}
function wet(A, out, amt) { const g = gainN(A.ctx, 1); g.connect(out); if (amt) { const s = gainN(A.ctx, amt); g.connect(s); s.connect(A.verb); } return g; }
const S = (A, x) => x / (A.pf || 1);   // stretch a duration in slow motion
const rampF = (A, param, f, t) => param.exponentialRampToValueAtTime(Math.max(1, f * (A.pf || 1)), t);

/** A point in the world (three.js coords) to play a one-shot from; the listener is the microphone. */
export function placeAt(A, x, y, z, ref = 8) {
  const p = A.ctx.createPanner();
  p.panningModel = "equalpower"; p.distanceModel = "inverse"; p.refDistance = ref; p.rolloffFactor = 1.1; p.maxDistance = 2000;
  if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } else p.setPosition(x, y, z);
  p.connect(A.buses.fx);
  return p;
}

// ---------------------------------------------------------------- beds: crowd, rain, wind; the pit-lane generator
export class Ambience {
  constructor(A) {
    const ctx = A.ctx, t = ctx.currentTime;
    this.A = A;
    const pink = ctx.createBufferSource(); pink.buffer = A.sh.pink; pink.loop = true; pink.start(t, 0.3);
    const wn = ctx.createBufferSource(); wn.buffer = A.sh.noise; wn.loop = true; wn.start(t, 1.1);
    // the crowd: a murmur band and a brighter cheer band, slowly breathing
    this.crowd = gainN(ctx, 0); this.cheer = gainN(ctx, 0);
    const breathe = ctx.createOscillator(); breathe.frequency.value = 0.13; breathe.start(t);
    const bd = gainN(ctx, 0.25), cg = gainN(ctx, 1); breathe.connect(bd); bd.connect(cg.gain);
    chain(pink, filt(ctx, "bandpass", 480, 0.7), cg, this.crowd, A.buses.amb);
    chain(pink, filt(ctx, "bandpass", 1400, 1.1), this.cheer, A.buses.amb);
    // rain on the track and on the bikes: bright hiss and a duller patter
    this.rain = gainN(ctx, 0);
    chain(wn, filt(ctx, "highpass", 1800, 0.5), filt(ctx, "lowpass", 9000, 0.5), this.rain, A.buses.amb);
    this.patter = gainN(ctx, 0);
    const pf = filt(ctx, "bandpass", 700, 0.6), am = ctx.createOscillator(), amg = gainN(ctx, 0.5);
    am.type = "square"; am.frequency.value = 23; am.start(t); am.connect(amg); amg.connect(this.patter.gain);
    chain(wn, pf, this.patter, A.buses.amb);
    // wind across the hills (louder up in the helicopter)
    this.wind = gainN(ctx, 0);
    const wf = filt(ctx, "lowpass", 380, 0.6), gust = ctx.createOscillator(), gg = gainN(ctx, 120);
    gust.frequency.value = 0.07; gust.start(t); gust.connect(gg); gg.connect(wf.frequency);
    chain(pink, wf, this.wind, A.buses.amb);
  }
  set(crowd, rain, wind) {
    const t = this.A.ctx.currentTime;
    this.crowd.gain.setTargetAtTime(crowd, t, 1.0);
    this.cheer.gain.setTargetAtTime(crowd * 0.25, t, 1.0);
    this.rain.gain.setTargetAtTime(rain * 0.22, t, 1.5);
    this.patter.gain.setTargetAtTime(rain * 0.08, t, 1.5);
    this.wind.gain.setTargetAtTime(wind, t, 1.5);
  }
}

/** A diesel generator in the mechanics area: 1500 rpm four-cylinder (50 Hz firing) + alternator hum, placed in 3D. */
export function makeGenerator(A, x, y, z) {
  const ctx = A.ctx, t = ctx.currentTime;
  const p = ctx.createPanner();
  p.panningModel = "equalpower"; p.distanceModel = "inverse"; p.refDistance = 4; p.rolloffFactor = 1.6; p.maxDistance = 400;
  if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } else p.setPosition(x, y, z);
  const out = gainN(ctx, 0); out.connect(p); p.connect(A.buses.amb);
  const fire = ctx.createOscillator(); fire.type = "sawtooth"; fire.frequency.value = 50; fire.start(t);
  const wob = ctx.createOscillator(); wob.frequency.value = 0.9; wob.start(t); const wg = gainN(ctx, 0.6); wob.connect(wg); wg.connect(fire.frequency);
  chain(fire, filt(ctx, "lowpass", 260, 1.4), gainN(ctx, 0.5), out);
  const hum = ctx.createOscillator(); hum.frequency.value = 100; hum.start(t);
  chain(hum, gainN(ctx, 0.12), out);
  const n = ctx.createBufferSource(); n.buffer = A.sh.noise; n.loop = true; n.start(t, 0.5);
  const am = ctx.createOscillator(); am.frequency.value = 25; am.start(t); const amg = gainN(ctx, 0.5), ng = gainN(ctx, 0.5);
  am.connect(amg); amg.connect(ng.gain);
  chain(n, filt(ctx, "bandpass", 1200, 0.9), gainN(ctx, 0.12), ng, out);
  return { set(v) { out.gain.setTargetAtTime(v, ctx.currentTime, 0.5); } };
}

// ---------------------------------------------------------------- one-shots
export const SFX = {
  /** The start gate drops: a row of steel gates slamming flat, a clattering ring, and the thud through the ground. */
  gateSlam(A, t, out = A.buses.fx, n = 12) {
    const ctx = A.ctx, o = wet(A, out, 0.35);
    for (let i = 0; i < Math.max(8, n); i++) {
      const at = t + Math.random() * 0.07;
      const s = noiseSrc(A, at, 0.12), g = gainN(ctx); env(g, at, 0.22, 0.002, S(A, 0.09));
      chain(s, filt(ctx, "bandpass", (900 + Math.random() * 1500) * (A.pf || 1), 2.5), g, o);
      for (const [m, d] of [[1, 0.35], [2.76, 0.22], [5.4, 0.12]]) {
        const f = 310 + Math.random() * 160, r = osc(A, "sine", f * m, at, S(A, d)), rg = gainN(ctx); env(rg, at, 0.035 / m, 0.002, S(A, d)); chain(r, rg, o);
      }
    }
    const th = osc(A, "sine", 90, t, S(A, 0.5)), tg = gainN(ctx); rampF(A, th.frequency, 38, t + S(A, 0.3)); env(tg, t, 0.8, 0.004, S(A, 0.4)); chain(th, tg, o);
    const lo = noiseSrc(A, t, 0.5), lg = gainN(ctx); env(lg, t, 0.4, 0.003, S(A, 0.35)); chain(lo, filt(ctx, "lowpass", 500), lg, o);
  },
  /** A bike hits the ground: plastic crack, a heavy thud, metal on dirt. p = how hard 0..1 */
  crash(A, t, p = 0.6, out = A.buses.fx) {
    const ctx = A.ctx, k = 0.35 + 0.65 * p, o = wet(A, out, 0.15);
    const n = noiseSrc(A, t, 0.6), ng = gainN(ctx); env(ng, t, 0.5 * k, 0.002, S(A, 0.22));
    chain(n, filt(ctx, "bandpass", 2200 * (A.pf || 1), 0.8), ng, o);
    const th = osc(A, "sine", 110, t, S(A, 0.35)); rampF(A, th.frequency, 40, t + S(A, 0.25));
    const tg = gainN(ctx); env(tg, t, 0.9 * k, 0.003, S(A, 0.3)); chain(th, tg, o);
    const d = noiseSrc(A, t, 0.8), dg = gainN(ctx); env(dg, t, 0.45 * k, 0.01, S(A, 0.6));
    chain(d, filt(ctx, "lowpass", 900 * (A.pf || 1)), dg, o);   // dirt thrown up
    for (const [f, dd] of [[640, 0.4], [1490, 0.3], [2730, 0.2]]) {   // bars / pegs ringing
      const r = osc(A, "sine", f * (0.95 + Math.random() * 0.1), t + 0.02, S(A, dd)), rg = gainN(ctx);
      env(rg, t + 0.02, 0.05 * k, 0.002, S(A, dd)); chain(r, rg, o);
    }
  },
  /** The rider's body hitting the dirt while tumbling. */
  tumble(A, t, p = 0.5, out = A.buses.fx) {
    const ctx = A.ctx, k = 0.3 + 0.7 * p;
    const th = osc(A, "sine", 75 + Math.random() * 25, t, S(A, 0.22)); rampF(A, th.frequency, 36, t + S(A, 0.18));
    const tg = gainN(ctx); env(tg, t, 0.6 * k, 0.004, S(A, 0.18)); chain(th, tg, out);
    const n = noiseSrc(A, t, 0.3), ng = gainN(ctx); env(ng, t, 0.3 * k, 0.003, S(A, 0.2));
    chain(n, filt(ctx, "lowpass", (500 + 600 * Math.random()) * (A.pf || 1)), ng, out);
  },
  /** A fallen bike sliding: a short grain of plastic and metal on dirt (called repeatedly while it slides). */
  scrape(A, t, p = 0.5, out = A.buses.fx) {
    const ctx = A.ctx, n = noiseSrc(A, t, 0.2), g = gainN(ctx); env(g, t, 0.18 * p, 0.02, S(A, 0.13));
    chain(n, filt(ctx, "bandpass", (1500 + Math.random() * 1800) * (A.pf || 1), 1.2), g, out);
  },
  /** A landing: tyres and suspension taking the weight, chassis clack when it bottoms. p 0..1, bottom bool */
  landing(A, t, p = 0.5, bottom = false, out = A.buses.fx) {
    const ctx = A.ctx, k = 0.25 + 0.75 * p;
    const th = osc(A, "sine", 62, t, S(A, 0.3)); rampF(A, th.frequency, 34, t + S(A, 0.22));
    const tg = gainN(ctx); env(tg, t, 0.8 * k, 0.006, S(A, 0.26)); chain(th, tg, out);
    const n = noiseSrc(A, t, 0.3), ng = gainN(ctx); env(ng, t, 0.35 * k, 0.004, S(A, 0.16));
    chain(n, filt(ctx, "lowpass", 700 * (A.pf || 1)), ng, out);
    const c = noiseSrc(A, t + 0.01, 0.2), cg = gainN(ctx); env(cg, t + 0.01, 0.12 * k, 0.003, S(A, 0.2));
    chain(c, filt(ctx, "bandpass", 2600 * (A.pf || 1), 0.8), cg, out);   // dirt crunching under the knobs
    if (bottom) {
      const at = t + 0.05, m = osc(A, "square", 180, at, S(A, 0.08)), mg = gainN(ctx); env(mg, at, 0.12, 0.001, S(A, 0.07));
      chain(m, filt(ctx, "bandpass", 1100 * (A.pf || 1), 3), mg, out);
    }
  },
  /** The crowd reacts (amt 0..1.5): a roar for passes and big air, a gasp-and-roar for crashes. */
  crowd(A, t, amt = 1, kind = "cheer") {
    const ctx = A.ctx, out = wet(A, A.buses.amb, 0.3), dur = S(A, kind === "gasp" ? 2.6 : 3.4);
    const trem = osc(A, "sine", 4.7, t, dur), tg = gainN(ctx, 0.28), wave = gainN(ctx, 1);
    trem.connect(tg); tg.connect(wave.gain); wave.connect(out);
    const bands = kind === "gasp" ? [[700, 0.9, 1], [1700, 1.4, 0.4]] : [[540, 0.8, 1], [1350, 1.2, 0.6], [2600, 1.5, 0.25]];
    bands.forEach(([f, q, kk]) => {
      const n = noiseSrc(A, t, dur, A.sh.pink), g = gainN(ctx);
      env(g, t, 0.5 * amt * kk, kind === "gasp" ? 0.12 : 0.4, dur - 0.5, 0.2);
      chain(n, filt(ctx, "bandpass", f * (A.pf || 1), q), g, wave);
    });
  },
  /** The PA system: a two-note chime (soft) or three rising notes (big: the win). */
  chime(A, t, kind = "soft") {
    const ctx = A.ctx, out = wet(A, A.buses.fx, 0.6);
    const notes = kind === "big" ? [659.3, 830.6, 987.8] : [784, 622.3];
    notes.forEach((f, i) => {
      const at = t + i * 0.32;
      [[1, 0.06, 1.4], [2, 0.018, 0.8], [3.01, 0.01, 0.5]].forEach(([m, a, d]) => {
        const o = osc(A, "sine", f * m, at, S(A, d)), g = gainN(ctx); env(g, at, a, 0.004, S(A, d));
        chain(o, filt(ctx, "bandpass", 1800, 0.5), g, out);   // through a horn speaker
      });
    });
  },
  /** Rain arrives: distant thunder. */
  thunder(A, t) {
    const ctx = A.ctx, n = noiseSrc(A, t, 4.5), g = gainN(ctx), p = g.gain;
    p.setValueAtTime(0.0001, t); p.exponentialRampToValueAtTime(0.4, t + 0.08);
    let at = t + 0.3;
    for (let i = 0; i < 6; i++) { p.exponentialRampToValueAtTime(0.1 + Math.random() * 0.3, at); at += 0.25 + Math.random() * 0.45; }
    p.exponentialRampToValueAtTime(0.0001, t + 4.4);
    chain(n, filt(ctx, "lowpass", 170, 0.8), g, wet(A, A.buses.amb, 0.4));
  },
  /** A radiator boiling over: a hiss and sputter near the bike. */
  steam(A, t, out = A.buses.fx) {
    const ctx = A.ctx, n = noiseSrc(A, t, 1.6), g = gainN(ctx); env(g, t, 0.16, 0.08, S(A, 1.3), 0.2);
    chain(n, filt(ctx, "highpass", 3000), g, out);
  },
};
