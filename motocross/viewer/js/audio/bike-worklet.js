// The field's engines, synthesized sample by sample on the audio thread (an AudioWorklet).
// Adapted from the Pitwall site's F1 engine model (static/js/sound/engine-worklet.js) for a 450 cc four-stroke
// motocross single:
//
//   crankshaft ── one cylinder firing every 720°: each firing is an exhaust blowdown pulse looked up by crank angle,
//                 sharper and bigger with load, with cycle-to-cycle combustion variation (lumpy and uneven at idle and
//                 part throttle: the "thump"), ignition cut on the rev limiter (the bounce) and on up-shifts, fuel cut
//                 on the overrun with afterfire pops and decel burble.
//   exhaust       header (feedback waveguide, valve end) → silencer (a big Helmholtz body + packing low-pass) →
//                 short tailpipe (open-end waveguide) → radiation (d/dt) → an asymmetric soft clip, plus turbulent
//                 flow noise gated by each pulse: the "rasp" that takes over at high rpm and full load.
//   intake        suction pulses into the airbox resonance, throttle-body roar (the honk you hear onboard).
//   mechanics     valve-train ticks, straight-cut primary/gearbox whine, the chain over the sprockets.
//   ground        knobby-tyre buzz, roost (dirt and gravel clicks thrown by the rear tyre, a wetter splatter in mud),
//                 wind at speed (onboard).
//
// Each voice is then carried through air to the listener exactly as the site's model does: a delay line read at
// distance / 343 m/s (real Doppler), a ground-reflection tap, interaural time / level difference, distance roll-off,
// air absorption, and an occlusion low-pass when a hill is between the bike and the microphone.
// Self-contained (no imports) so every browser can addModule() it. Field layout must match FIELDS in index.js.

const SR = sampleRate, ISR = 1 / SR;
const STRIDE = 22;
const RPM = 0, THR = 1, GEAR = 2, V = 3, LIM = 4, AIR = 5, SPIN = 6, ROOST = 7, WET = 8, BRK = 9,
  DIST = 10, HH = 11, PAN = 12, FRONT = 13, VR = 14, DETAIL = 15, PRIO = 16, SEED = 17, SLOT = 18, OCC = 19, ONB = 20, ON = 21;
const MAX_SLOTS = 16;
const C_AIR = 343, MAX_D = 600;
const DLEN = 1 << Math.ceil(Math.log2(SR * (MAX_D / C_AIR) + 256)), DMASK = DLEN - 1;
const WG = 1024, WMASK = WG - 1;
const ITD = 0.00066 * SR;
const REF = 10;   // metres at which a bike plays at unit gain

const SIN_N = 4096, SIN = new Float32Array(SIN_N + 1);
for (let i = 0; i <= SIN_N; i++) SIN[i] = Math.sin((i / SIN_N) * Math.PI * 2);
const sinC = (ph) => { const x = ph * SIN_N, i = x | 0; return SIN[i] + (SIN[i + 1] - SIN[i]) * (x - i); };

// Blowdown pulse vs crank degrees after the exhaust valve opens (0.25° steps): hard (full load) and soft (light).
// A big-bore single breathes one long, heavy pulse per cycle, then the pipe rings until the next.
const PW = 260, PN = PW * 4 + 2;
function pulse(rise, tau) {
  const t = new Float32Array(PN);
  for (let i = 0; i < PN; i++) {
    const a = i / 4;
    let s = a < rise ? 0.5 - 0.5 * Math.cos((Math.PI * a) / rise) : Math.exp(-(a - rise) / tau);
    s -= 0.16 * Math.exp(-((a - 215) ** 2) / 380);   // overlap: the pipe pulls on the cylinder
    const taper = a > PW - 50 ? 0.5 + 0.5 * Math.cos((Math.PI * Math.min(50, a - (PW - 50))) / 50) : 1;
    t[i] = s * taper;
  }
  return t;
}
const EX_HARD = pulse(10, 38), EX_SOFT = pulse(28, 64);
const IW = 220, IN_T = new Float32Array(IW * 4 + 2);
for (let i = 0; i < IN_T.length; i++) { const a = Math.min(IW, i / 4); IN_T[i] = -Math.sin((Math.PI * a) / IW) * (1 + 0.2 * Math.sin(a * 0.27)); }

const MIX = Object.assign({ ex: 1, in: 1, mech: 1, tyre: 1, roost: 1 }, globalThis.__bikeMix || {});
const GEAR_T = [0, 17, 19, 21, 23, 25, 27];   // straight-cut gearbox: each gear whines at its own pitch

class SVF {
  constructor() { this.ic1 = 0; this.ic2 = 0; this.a1 = 0; this.a2 = 0; this.a3 = 0; this.k = 1; this.lpOut = 0; }
  set(fc, q) {
    const g = Math.tan(Math.PI * Math.min(0.45 * SR, Math.max(10, fc)) * ISR), k = (this.k = 1 / q);
    this.a1 = 1 / (1 + g * (g + k)); this.a2 = g * this.a1; this.a3 = g * this.a2;
  }
  bp(x) {
    const v3 = x - this.ic2, v1 = this.a1 * this.ic1 + this.a2 * v3, v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1; this.ic2 = 2 * v2 - this.ic2; this.lpOut = v2;
    return v1;
  }
  bpn(x) { return this.bp(x) * this.k; }
}
const onePole = (fc) => 1 - Math.exp(-2 * Math.PI * Math.min(fc, 0.45 * SR) * ISR);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

class Voice {
  constructor() {
    this.used = false; this.vg = 0; this.buf = null;
    this.p = new Float32Array(STRIDE); this.pt = 0;
    this.hd = new Float32Array(WG); this.tl = new Float32Array(WG);
    this.svMuf = new SVF(); this.svBody = new SVF(); this.svRasp = new SVF(); this.svIn = new SVF(); this.svInd = new SVF();
    this.svTyre = new SVF(); this.svRoost = new SVF(); this.svWind = new SVF(); this.svOcc = 0;
  }

  reset(seed) {
    let s = (seed * 2654435761) >>> 0 || 1;
    const r = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    this.rng = (s ^ 0x9e3779b9) >>> 0 || 7;
    this.lh = 0.85 + r() * 0.2; this.lt = 0.28 + r() * 0.12; this.rough = 0.08 + r() * 0.05; this.teeth = 0.95 + r() * 0.1;
    this.mufF = 0.9 + r() * 0.2;
    if (!this.buf) this.buf = new Float32Array(DLEN);
    this.buf.fill(0); this.hd.fill(0); this.tl.fill(0); this.w = 0; this.fastRpm = 0;
    this.th = r() * 720; this.aPrev = 720; this.amp = 0.5;
    this.rpm = this.rpm1 = this.p[RPM] || 1800; this.load = 0.3; this.heat = 0.4;
    this.lph = this.lpt = this.yPrev = this.m1 = this.m2 = this.flow = 0;
    this.cut = 0; this.popP = 0; this.popE = 0; this.popLp = 0; this.mechE = 0; this.prevThr = 0; this.limPh = 0;
    this.phG = 0; this.phC = 0; this.roostE = 0; this.spin = 0; this.on = this.p[ON] > 0 ? 1 : 0;
    this.d = this.p[DIST]; this.dg = Math.sqrt(this.d * this.d + 4 * this.p[HH]); this.pan = this.p[PAN]; this.front = this.p[FRONT];
    this.occ = this.p[OCC]; this.eL = this.eR = this.oL = this.oR = 0; this.vg = 0; this.snapping = false; this.stale = false; this.used = true;
  }

  render(L, R, W, n, t) {
    const p = this.p;
    const want = p[DETAIL] > 0 ? p[PRIO] : 0;
    const vgTarget = this.snapping ? 0 : want;
    if (this.vg < 1e-4 && vgTarget === 0 && !this.snapping) {
      this.vg = 0; this.rpm = this.rpm1 = p[RPM]; this.d = Math.max(0.5, Math.min(MAX_D, p[DIST]));
      this.dg = Math.sqrt(this.d * this.d + 4 * p[HH]); this.pan = p[PAN]; this.occ = p[OCC]; this.stale = true;
      return;
    }
    if (this.stale) { this.buf.fill(0); this.stale = false; }
    const kVg = this.snapping ? 1 - Math.exp(-1 / (0.004 * SR)) : 1 - Math.exp(-1 / (0.06 * SR));

    const thr = clamp01(p[THR]), v = p[V], gear = p[GEAR] | 0, lim = p[LIM] > 0, air = p[AIR] > 0;
    const dt = n * ISR, fd = p[DETAIL] >= 2 ? 1 : 0;
    this.fd = (this.fd ?? fd) + (fd - (this.fd ?? fd)) * Math.min(1, dt / 0.3);
    const FD = this.fd;
    this.on += ((p[ON] > 0 ? 1 : 0) - this.on) * Math.min(1, dt / 0.25);
    const lifted = this.prevThr - thr > 0.3;
    if (lifted && this.rpm > 6000) this.popP = Math.min(0.7, this.popP + 0.5);
    this.prevThr += (thr - this.prevThr) * Math.min(1, dt / 0.04);
    this.popP *= Math.exp(-dt / 1.4);
    const L0 = this.load;
    this.heat += (0.35 + 0.65 * L0 - this.heat) * Math.min(1, dt / 1.6);
    this.spin += (clamp01(p[SPIN]) - this.spin) * Math.min(1, dt / 0.05);
    const roostT = air ? 0 : clamp01(p[ROOST]);
    const wet = clamp01(p[WET]);

    // pipes: the speed of sound in the exhaust follows its temperature
    const cEx = 380 + 420 * this.heat;
    const Dh = Math.min(WG - 4, (2 * this.lh / cEx) * SR), Dt = Math.min(WG - 4, (2 * this.lt / cEx) * SR);
    const sharp = clamp01(0.12 + 0.88 * L0);
    const rpmNow = this.rpm;
    // silencer: the packing passes more top end as flow (throttle x revs) rises; a body resonance under it
    this.svMuf.set((650 + 3200 * L0 * clamp01(rpmNow / 11000) + 500 * clamp01(rpmNow / 12000)) * this.mufF, 0.62);
    this.svBody.set(72 + rpmNow * 0.004, 1.6);
    this.svRasp.set(2300 + rpmNow * 0.18, 0.75);
    this.svIn.set(240 + rpmNow * 0.012, 3.2); this.svInd.set(1100 + rpmNow * 0.08, 0.8);
    const vv = Math.min(1.4, v / 30);
    if (FD > 0.001) {
      this.svTyre.set(210 + v * 16, 1.1); this.svWind.set(280 + v * 10, 0.5);
      this.svRoost.set(wet > 0.5 ? 1100 + 600 * (1 - wet) : 2600 + 900 * this.spin, wet > 0.5 ? 0.9 : 1.4);
    }
    const raspA = 0.55 * L0 * Math.pow(clamp01(rpmNow / 11500), 1.6);
    const tyreA = FD * (air ? 0 : 0.05 * vv * vv);
    const windA = FD * 0.035 * vv * vv;
    const roostA = FD * 0.4 * roostT * (0.6 + 0.8 * this.spin);
    const gearA = FD * (0.003 + 0.01 * L0) * (gear > 0 ? 1 : 0);
    const fG = (rpmNow / 60) * GEAR_T[Math.max(0, Math.min(6, gear))] * 0.35 * this.teeth;   // through the primary reduction
    const fC = (v / (2 * Math.PI * 0.36)) * 49;                                                // chain links over the rear sprocket

    // -------- propagation targets (as the site's model)
    const age = Math.max(0, Math.min(0.15, t - this.pt));
    const vr = Math.max(-200, Math.min(200, p[VR]));
    const dTarget = Math.max(0.5, (p[DIST] + vr * age) * C_AIR / (C_AIR + vr));
    let dVel = vr * C_AIR / (C_AIR + vr) + (dTarget - this.d) * 6;
    if (dVel > 200) dVel = 200; else if (dVel < -200) dVel = -200;
    const dStart = this.d, dEnd = Math.max(0.5, Math.min(MAX_D, this.d + dVel * dt));
    const dgStart = this.dg, dgEnd = Math.sqrt(dEnd * dEnd + 4 * p[HH]);
    const panStart = this.pan, panEnd = this.pan + (p[PAN] - this.pan) * Math.min(1, dt / 0.03);
    this.front += (p[FRONT] - this.front) * Math.min(1, dt / 0.05);
    this.occ += (p[OCC] - this.occ) * Math.min(1, dt / 0.25);
    const dm = 0.5 * (dStart + dEnd), pm = 0.5 * (panStart + panEnd);
    const gDist = Math.min(2.4, REF / (REF + 0.85 * (Math.max(1, dm) - REF))) * (1 - 0.55 * this.occ);
    const back = this.front < 0 ? -this.front : 0;
    const fAir = (500 + 17000 / (1 + dm / 80)) * (1 - 0.3 * back) * (1 - 0.82 * this.occ);
    const aL = onePole(fAir * (pm > 0 ? 1 - 0.6 * pm : 1)), aR = onePole(fAir * (pm < 0 ? 1 + 0.6 * pm : 1));
    const gGround = 0.5 * dm / Math.max(dm, 0.5 * (dgStart + dgEnd));
    const onb = Math.max(clamp01((5 - dm) / 4), p[ONB]);   // onboard: intake, mechanics and wind up, exhaust behind you
    const exW = 1 - 0.4 * onb, inW = 0.18 + 0.9 * onb, mechW = FD * (0.12 + 0.88 * onb), windW = onb;
    const pa = (0.78 * pm + 1) * 0.125, gPL = sinC(pa + 0.25), gPR = sinC(pa);
    const wetA = 0.3 * Math.sqrt(Math.min(1, gDist)) * (0.35 + 0.65 * clamp01(dm / 250));

    const buf = this.buf, hd = this.hd, tl = this.tl;
    let th = this.th, rpm = this.rpm, rpm1 = this.rpm1, load = this.load, w = this.w, aPrev = this.aPrev, amp = this.amp;
    let lph = this.lph, lpt = this.lpt, yPrev = this.yPrev, flow = this.flow;
    let cut = this.cut, popE = this.popE, popLp = this.popLp, mechE = this.mechE, vg = this.vg, eL = this.eL, eR = this.eR;
    let phG = this.phG, phC = this.phC, limPh = this.limPh, roostE = this.roostE, tone = this.tone || 0;
    const aTone = onePole(1400 + 5200 * L0 * clamp01(rpmNow / 11000) + 1200 * clamp01(rpmNow / 12500));
    const on = this.on;
    const rpmT0 = p[RPM], kR = this.fastRpm > 0 ? 0.0035 : 0.0007 * (48000 / SR), kLoad = 1 - Math.exp(-1 / (0.03 * SR));
    if (this.fastRpm > 0) this.fastRpm -= n;
    const loadT = air ? thr * 0.35 : thr;
    const fuelCut = thr < 0.06 && rpm > 3800;
    const ampI = 0.3 + 0.7 * thr, inducA = 0.1 * thr * (rpm / 11000) * (rpm / 11000) + 0.015;
    const radG = 1.1 * (SR / 48000), drive = 1.4 + 2.2 * L0;
    const invN = 1 / n;
    const roostRate = roostA > 1e-4 ? (120 + 900 * roostT) * ISR : 0;
    let s = this.rng;

    for (let i = 0; i < n; i++) {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      const nz = s * 4.656612873077393e-10;

      // the limiter bounces the revs: ignition cut ~18 times a second, revs dip and recover
      let rpmT = rpmT0;
      if (lim) { limPh += 17 * ISR; if (limPh >= 1) limPh -= 1; if (limPh < 0.5) rpmT -= 420; }
      rpm1 += (rpmT - rpm1) * kR; rpm += (rpm1 - rpm) * kR;
      load += (loadT - load) * kLoad;
      th += rpm * 6 * ISR; if (th >= 720) th -= 720;

      // ---- the cylinder
      let x = 0, xi = 0;
      const a = th;
      if (a < aPrev) {   // a new cycle: this one's combustion
        s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
        const u1 = (s >>> 0) / 4294967296;
        s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
        const u2 = (s >>> 0) / 4294967296;
        const g = (u1 + u2 - 1) * 2.45;
        let A;
        if (on < 0.05) A = 0;
        else if (cut > 0 || (lim && limPh < 0.5)) A = 0.05;
        else if (fuelCut) {
          A = 0.09 + 0.06 * u1;   // the overrun: weak, uneven firings, the decel burble
          if (u2 < this.popP * 0.25 + 0.03) popE += 0.25 + u1 * 0.7;   // afterfire in the hot pipe
        } else {
          const idle = clamp01((2600 - rpm) / 1200);   // a big single at idle: lumpy, the odd near-miss
          A = (0.22 + 0.78 * load) * (1 + (this.rough + 0.3 * (1 - load) + 0.25 * idle) * g);
          if (idle > 0 && u2 < 0.06 * idle) A *= 0.35;
        }
        amp = A * on; mechE = 1;
      }
      aPrev = a;
      if (a < PW) {
        const xx = a * 4, j = xx | 0, f = xx - j;
        const h = EX_HARD[j] + (EX_HARD[j + 1] - EX_HARD[j]) * f, sft = EX_SOFT[j] + (EX_SOFT[j + 1] - EX_SOFT[j]) * f;
        x = (h * sharp + sft * (1 - sharp)) * amp;
      }
      let ai = a - 250; if (ai < 0) ai += 720;
      if (ai < IW) xi = IN_T[(ai * 4) | 0] * on;
      if (cut > 0) cut--;

      // ---- exhaust: header → silencer → tailpipe → radiation, with turbulent rasp riding each pulse
      let r = w - Dh, ri = Math.floor(r), rf = r - ri;
      let y = hd[ri & WMASK] + (hd[(ri + 1) & WMASK] - hd[ri & WMASK]) * rf;
      lph += 0.4 * (y - lph); const yh = x - 0.5 * lph; hd[w & WMASK] = yh;
      flow += 0.02 * (Math.abs(x) - flow);
      const rasp = this.svRasp.bp(nz) * (flow * 2.2 + Math.abs(x) * 1.4) * raspA;
      let pop = 0;
      if (popE > 1e-4) { popLp += 0.12 * (popE * nz - popLp); pop = popLp; popE *= 0.9962; }
      this.svMuf.bp(yh); const muf = this.svMuf.lpOut;
      const body = this.svBody.bpn(yh) * 0.55;
      const tin = muf + body + pop * 0.6;
      r = w - Dt; ri = Math.floor(r); rf = r - ri;
      y = tl[ri & WMASK] + (tl[(ri + 1) & WMASK] - tl[ri & WMASK]) * rf;
      lpt += 0.5 * (y - lpt); const yt = tin - 0.55 * lpt; tl[w & WMASK] = yt;
      let ex = (yt - yPrev) * radG * drive + body * 0.25 * drive; yPrev = yt;
      ex = ex > 0 ? ex / (1 + ex) : ex / (1 - 0.7 * ex);
      ex *= 2.4 / (drive * 0.6);
      ex += rasp * 0.5 + pop * 0.5;
      tone += aTone * (ex - tone); ex = tone;   // the pipe's top end opens up with load and revs

      // ---- intake honk
      const inl = this.svIn.bp(xi * ampI) * 0.9 + this.svInd.bp(nz * inducA);
      let src = ex * exW * MIX.ex + inl * inW * 0.4 * MIX.in;

      // ---- the detailed layer
      if (FD > 0.001) {
        mechE *= 0.992;
        const mech = nz * mechE * mechW * 0.012;
        phG += fG * ISR; phG -= phG | 0; phC += fC * ISR; phC -= phC | 0;
        const gw = gearA * mechW * (sinC(phG) + 0.4 * sinC((phG * 2) % 1)) + FD * mechW * 0.006 * vv * (sinC(phC) * (0.6 + 0.4 * nz));
        let ty = this.svTyre.bp(nz) * tyreA + this.svWind.bp(nz * 0.7) * windA * windW;
        if (roostA > 1e-4) {   // dirt and stones thrown off the back: sparse clicks over a spray hiss
          if (((s >>> 0) / 4294967296) < roostRate) roostE = 0.6 + 0.4 * ((s >>> 8) & 255) / 255;
          roostE *= wet > 0.5 ? 0.985 : 0.95;
          ty += this.svRoost.bp(nz) * (roostE + 0.12) * roostA * (1 - 0.5 * onb);
        }
        src += FD * (gw * MIX.mech + ty * MIX.tyre) + mech * MIX.mech;
      }

      // ---- through the air
      buf[w & DMASK] = src;
      const u = i * invN, d = dStart + (dEnd - dStart) * u, dg = dgStart + (dgEnd - dgStart) * u, pan = panStart + (panEnd - panStart) * u;
      const base = d * (SR / C_AIR), bg = dg * (SR / C_AIR);
      const dl = base + (pan > 0 ? pan * ITD : 0), dr = base + (pan < 0 ? -pan * ITD : 0);
      r = w - dl; ri = Math.floor(r); rf = r - ri;
      let sl = buf[ri & DMASK] + (buf[(ri + 1) & DMASK] - buf[ri & DMASK]) * rf;
      r = w - dr; ri = Math.floor(r); rf = r - ri;
      let sr = buf[ri & DMASK] + (buf[(ri + 1) & DMASK] - buf[ri & DMASK]) * rf;
      r = w - bg; ri = Math.floor(r); rf = r - ri;
      const gr = (buf[ri & DMASK] + (buf[(ri + 1) & DMASK] - buf[ri & DMASK]) * rf) * gGround;
      sl += gr; sr += gr;
      eL += aL * (sl - eL); eR += aR * (sr - eR);
      vg += (vgTarget - vg) * kVg;
      const ga = vg * gDist, gl = gPL * ga, grr = gPR * ga;
      L[i] += eL * gl; R[i] += eR * grr; W[i] += (eL * gl + eR * grr) * wetA;
      w++;
    }

    this.rng = s; this.th = th; this.rpm = rpm; this.rpm1 = rpm1; this.load = load; this.w = w & DMASK; this.aPrev = aPrev; this.amp = amp;
    this.lph = lph; this.lpt = lpt; this.yPrev = yPrev; this.flow = flow;
    this.cut = cut; this.popE = popE; this.popLp = popLp; this.mechE = mechE; this.vg = vg; this.eL = eL; this.eR = eR;
    this.phG = phG; this.phC = phC; this.limPh = limPh; this.roostE = roostE; this.tone = tone;
    this.d = dEnd; this.dg = dgEnd; this.pan = panEnd;
    if (this.snapping && vg < 1e-3) {
      this.d = Math.max(0.5, Math.min(MAX_D, p[DIST])); this.dg = Math.sqrt(this.d * this.d + 4 * p[HH]); this.pan = p[PAN]; this.occ = p[OCC];
      this.snapping = false;
    }
  }

  shift(dir) {
    if (dir > 0) { this.cut = Math.round(0.045 * SR); this.fastRpm = Math.round(0.08 * SR); this.mechE = 1.6; }
    else { this.fastRpm = Math.round(0.06 * SR); this.popP = Math.min(0.7, this.popP + 0.3); this.mechE = 1.2; }
  }
}

class MxBikes extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voices = Array.from({ length: MAX_SLOTS }, () => new Voice());
    this.port.onmessage = (e) => this.msg(e.data);
    this.scratch = new Float32Array(128);
  }
  msg(m) {
    if (m.t === "mute") { for (const vc of this.voices) vc.p[DETAIL] = 0; return; }
    if (m.t !== "f") return;
    const a = m.a, now = currentTime;
    for (let i = 0; i < m.n; i++) {
      const o = i * STRIDE, slot = a[o + SLOT] | 0;
      if (slot < 0 || slot >= MAX_SLOTS) continue;
      const vc = this.voices[slot];
      const fresh = !vc.used || vc.p[SEED] !== a[o + SEED];
      vc.p.set(a.subarray(o, o + STRIDE)); vc.pt = now;
      if (fresh) vc.reset(a[o + SEED]);
    }
    if (m.free) for (const slot of m.free) { const vc = this.voices[slot]; if (vc) vc.p[DETAIL] = 0; }
    if (m.ev) for (const [slot, dir] of m.ev) { const vc = this.voices[slot]; if (vc && vc.used) vc.shift(dir); }
    if (m.snap) for (const vc of this.voices) if (vc.used && vc.vg > 0) vc.snapping = true;
  }
  process(inputs, outputs) {
    const dry = outputs[0], wet = outputs[1];
    const L = dry[0], R = dry[1] || dry[0], n = L.length;
    let W = wet && wet[0];
    if (!W) { if (this.scratch.length < n) this.scratch = new Float32Array(n); W = this.scratch; }
    const t = currentTime;
    for (const vc of this.voices) if (vc.used) vc.render(L, R, W, n, t);
    if (wet && wet[1]) wet[1].set(W);
    return true;
  }
}
registerProcessor("mx-bikes", MxBikes);
