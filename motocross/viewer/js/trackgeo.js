// Track lookups in the sim's coordinates. s = distance along the centreline, d = sideways (+ = left of travel).
// World (three.js) = (track x, height, -track y).
// SPEC §21: the loop is s in [0, length) with the finish line at s = 0. The start straight (the "spur", event.json
// track.spur) forks off the loop: a rider on it has s = length + x (x = metres from the gate). Every lookup below
// (worldAt, zAt, hwAt, headingAt, kAt, groundAt, bermAt, ...) takes both kinds of s. NOTE: s >= length therefore means
// "on the spur" -- to move along the track by a distance use adv(s, ds), not mod(s + ds); unroll(s) gives a continuous
// distance for lap sums (spur samples count as negative loop s before the merge).
// SPEC §22: berms have a lip height (track.berm_h per sample, m; absent = tan(bank) * berm_width as before): the outer
// band rises to it with a rounded lip, then drops steeply to the terrain behind. groundAt / the mesh share outerCols().
import * as THREE from "three";

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const sm = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function makeTrack(T) {
  const L = T.length, STEP = T.step, NS = T.x.length;
  const BERM_W = T.berm_width ?? 4, BERM_TAN = Math.tan(T.berm_bank ?? 0.436);
  const mod = (s) => ((s % L) + L) % L;
  const wrap = (ds) => ((ds % L) + L * 1.5) % L - L / 2;

  // ------------------------------------------------------------ profiles (the loop, closed; the spur, open and extended 16 m behind the gate)
  function smoothArr(raw, n, closed, step) {
    const out = new Float32Array(n), W = Math.max(1, Math.round(6 / step));        // +-6 m triangular window
    for (let i = 0; i < n; i++) {
      let acc = 0, wsum = 0;
      for (let k = -W; k <= W; k++) {
        let j = i + k; if (closed) j = (j + n) % n; else j = clamp(j, 0, n - 1);
        const w = W + 1 - Math.abs(k); acc += raw[j] * w; wsum += w;
      }
      out[i] = acc / wsum;
    }
    return out;
  }
  function prof(A, step, closed, pre, defaultBank) {
    const n = A.x.length, P = { A, n, step, closed, pre, x: A.x, y: A.y, z: A.z, heading: A.heading, width: A.width, kappa: A.kappa };
    const rawK = new Float32Array(n), rawH = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = A.kappa[i];
      if (!k) continue;
      const tb = A.bank ? Math.tan(A.bank[i]) : defaultBank;
      rawK[i] = Math.sign(k) * tb;
      rawH[i] = Math.sign(k) * (A.berm_h ? A.berm_h[i] : tb * BERM_W);
    }
    P.bermK = smoothArr(rawK, n, closed, step);      // signed tan(bank): + = berm on the right (left turn)
    P.bermH = smoothArr(rawH, n, closed, step);      // signed lip height (m)
    // hills only (jumps smoothed away): the ground the track sits on, for the terrain and the track's side slopes
    P.base = new Float32Array(n);
    const half = Math.round(30 / step);
    for (let i = 0; i < n; i++) {
      let acc = 0, c = 0;
      for (let k = -half; k <= half; k++) { let j = i + k; if (closed) j = (j + n * 3) % n; else if (j < 0 || j >= n) continue; acc += A.z[j]; c++; }
      P.base[i] = Math.min(acc / c, A.z[i]);       // never above the track itself (lips, landings) nor far below it on a downhill
    }
    return P;
  }
  const loopA = { x: T.x, y: T.y, z: T.z, heading: T.heading, width: T.width, kappa: T.kappa, bank: T.bank, berm_h: T.berm_h };
  const LOOP = prof(loopA, STEP, true, 0, BERM_TAN);

  let SPUR = null, spurInfo = null;
  if (T.spur && T.spur.x && T.spur.x.length > 2) {
    const S = T.spur, step = S.step || STEP, n0 = S.x.length, pre = Math.ceil(16 / step), n = n0 + pre;
    const mk = () => new Float32Array(n);
    const A = { x: mk(), y: mk(), z: mk(), heading: mk(), width: mk(), kappa: mk() };
    if (S.bank) A.bank = mk(); if (S.berm_h) A.berm_h = mk();
    const h0 = S.heading[0], cx = Math.cos(h0), cy = Math.sin(h0);
    for (let i = 0; i < n; i++) {
      const j = i - pre;
      if (j < 0) { A.x[i] = S.x[0] + cx * j * step; A.y[i] = S.y[0] + cy * j * step; A.z[i] = S.z[0] + 0.03; A.heading[i] = h0; A.width[i] = S.width[0]; A.kappa[i] = 0; if (A.bank) A.bank[i] = 0; if (A.berm_h) A.berm_h[i] = 0; }
      else {
        A.x[i] = S.x[j]; A.y[i] = S.y[j]; A.z[i] = S.z[j] + 0.03; A.heading[i] = S.heading[j]; A.width[i] = S.width[j]; A.kappa[i] = S.kappa[j];   // +3 cm: wins the overlap with the loop at the merge
        if (A.bank) A.bank[i] = S.bank[j]; if (A.berm_h) A.berm_h[i] = S.berm_h[j];
      }
    }
    SPUR = prof(A, step, false, pre, 0);
    spurInfo = { length: S.length ?? (n0 - 1) * step, merge_s: S.merge_s ?? 0, pre, step, n, P: SPUR };
  }
  const SPL = spurInfo ? spurInfo.length : 0, MERGE = spurInfo ? spurInfo.merge_s : 0;

  const onSpur = (s) => !!SPUR && s >= L;
  let forceSpur = false;       // set by the spur* helpers: x < 0 (the pad behind the gate) is still the spur
  const profOf = (s) => (SPUR && (forceSpur || s >= L) ? SPUR : LOOP);
  // [i, j, u] of s in its profile
  function fi(P, s) {
    if (P.closed) { const f = mod(s) / P.step, i = Math.floor(f) % P.n; return [i, (i + 1) % P.n, f - Math.floor(f)]; }
    const f = clamp((s - L) / P.step + P.pre, 0, P.n - 1 - 1e-6), i = Math.floor(f); return [i, i + 1, f - i];
  }
  const idxf = (s) => fi(profOf(s), s);
  const lerpArr = (A, s) => { const [i, j, u] = idxf(s); return A[i] * (1 - u) + A[j] * u; };
  const lerpP = (P, key, s) => { const [i, j, u] = fi(P, s), A = P[key]; return A[i] * (1 - u) + A[j] * u; };
  const zAt = (s) => { const P = profOf(s); return lerpP(P, "z", s); };
  const hwAt = (s) => { const P = profOf(s); return lerpP(P, "width", s) / 2; };
  function headingAt(s) {
    const P = profOf(s), [i, j, u] = fi(P, s); let a = P.heading[i], b = P.heading[j];
    while (b - a > Math.PI) b -= 2 * Math.PI; while (b - a < -Math.PI) b += 2 * Math.PI;
    return a + (b - a) * u;
  }
  const kAt = (s) => { const P = profOf(s); return P.kappa[fi(P, s)[0]]; };
  const bermAt = (s) => { const P = profOf(s); return lerpP(P, "bermK", s); };      // signed tan(bank), ramped at the turn's ends
  const bermHAt = (s) => { const P = profOf(s); return lerpP(P, "bermH", s); };     // signed lip height, m

  // the berm's profile: od = offset from the centre toward the outside; the band is the outer bw metres, rising to H at the lip
  // with a slope near the lip of the turn's bank (tan = b): h = H * u^p, p = tan * bw / H.
  function bermLift(b, hw, d, H) {
    if (!b) return 0;
    const od = d * -Math.sign(b);
    if (H === undefined) { const start = hw - BERM_W; return od > start ? Math.abs(b) * (Math.min(od, hw) - start) : 0; }   // legacy linear band
    H = Math.abs(H); if (H < 1e-3) return 0;
    const bw = Math.min(BERM_W, hw * 0.85), start = hw - bw;
    if (od <= start) return 0;
    const u = Math.min(1, (od - start) / bw);
    return H * Math.pow(u, clamp(Math.abs(b) * bw / H, 1, 2.6));
  }
  // lift at sample i of a profile (the mesh uses this; groundAt uses the lerped version of the same)
  const liftI = (P, i, hw, d) => bermLift(P.bermK[i], hw, d, P.bermH[i]);
  // the outer edge of the track on side sg (+1 left / -1 right): points beyond the lip (metres past hw, y): the rounded lip, the steep
  // back of a berm (or the plain shoulder), down to the terrain. Used by the track mesh and by groundAt beyond the edge.
  function outerCols(P, i, sg, hw = P.width[i] / 2) {
    const z = P.z[i], b = P.bermK[i], H = b && sg * -Math.sign(b) > 0 ? Math.abs(P.bermH[i]) : 0;   // the berm is on the outer side only
    const t = sm(0.1, 0.6, H), e = z + H, gnd = Math.min(e, P.base[i]) - 0.45, g = Math.max(0.45, e - gnd);
    const d1 = 0.6 - 0.3 * t, y1 = e - 0.05 - 0.05 * t;
    const d3 = Math.max(d1 + 0.5, 3.2 * (1 - t) + t * (0.4 + g * 0.8));
    const d2 = (d1 + d3) / 2, y2 = y1 + (gnd - y1) * (0.5 + 0.12 * t);
    return [[d1, y1], [d2, y2], [d3, gnd]];
  }
  const groundAt = (s, d) => {
    const P = profOf(s), [i, j, u] = fi(P, s), hw = (P.width[i] * (1 - u) + P.width[j] * u) / 2, z = P.z[i] * (1 - u) + P.z[j] * u;
    const ad = Math.abs(d);
    if (ad <= hw) return z + bermLift(P.bermK[i] * (1 - u) + P.bermK[j] * u, hw, d, P.bermH[i] * (1 - u) + P.bermH[j] * u);
    const sg = Math.sign(d), oc = outerCols(P, u < 0.5 ? i : j, sg, hw), top = z + (zTop(P, i, j, u, sg)), e = ad - hw;
    let pd = 0, py = top;
    for (const [cd, cy] of oc) { if (e <= cd) return py + (cy - py) * (e - pd) / (cd - pd); pd = cd; py = cy; }
    return oc[2][1] - 0.0;
  };
  function zTop(P, i, j, u, sg) { const b = P.bermK[i] * (1 - u) + P.bermK[j] * u; return b && sg * -Math.sign(b) > 0 ? Math.abs(P.bermH[i] * (1 - u) + P.bermH[j] * u) : 0; }
  function worldAt(s, d, up = 0, out = new THREE.Vector3()) {
    const P = profOf(s), [i, j, u] = fi(P, s), h = headingAt(s);
    const x = P.x[i] * (1 - u) + P.x[j] * u - Math.sin(h) * d, y = P.y[i] * (1 - u) + P.y[j] * u + Math.cos(h) * d;
    return out.set(x, up, -y);
  }
  // the spur by x (metres from sample 0 = the gate line; negative x down to -16 m is the pad behind it)
  const spX = (x) => (spurInfo ? L + x : 0);
  const withSpur = (f) => { forceSpur = true; try { return f(); } finally { forceSpur = false; } };
  const spurWorld = (x, d, up = 0, out = new THREE.Vector3()) => withSpur(() => worldAt(spX(x), d, up, out));
  const spurHeading = (x) => withSpur(() => headingAt(spX(x))), spurZ = (x) => withSpur(() => zAt(spX(x))), spurHw = (x) => withSpur(() => hwAt(spX(x)));

  // moving along the track by ds (m): stays on the spur while it can, then continues on the loop at merge_s (and a loop s wraps)
  function adv(s, ds) {
    if (!(SPUR && s >= L)) return mod(s + ds);
    const x = s - L + ds;
    return x <= SPL ? L + Math.max(x, -spurInfo.pre) : mod(MERGE + (x - SPL));
  }
  // a continuous "distance along the race line": loop s as is; spur s -> merge_s - (spur length - x) (negative before the finish line)
  const unroll = (s) => (SPUR && s >= L ? MERGE - (SPL - (s - L)) : s);
  const loopS = (s) => mod(unroll(s));

  // hills only: the loop's (kept for the old API)
  const base = LOOP.base;
  const bermK = LOOP.bermK;
  const bounds = (() => {
    let bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9;
    const add = (P) => { for (let i = 0; i < P.n; i++) { bx0 = Math.min(bx0, P.x[i]); bx1 = Math.max(bx1, P.x[i]); bz0 = Math.min(bz0, -P.y[i]); bz1 = Math.max(bz1, -P.y[i]); } };
    add(LOOP); if (SPUR) add(SPUR);
    return { x0: bx0, x1: bx1, z0: bz0, z1: bz1, mid: new THREE.Vector3((bx0 + bx1) / 2, 0, (bz0 + bz1) / 2) };
  })();
  const stub = { label: "Start straight", kind: "S", start: 0, end: 0 };
  const section = (s) => { if (SPUR && s >= L) return stub; s = mod(s); for (const sc of T.sections) if (s >= sc.start && s < sc.end) return sc; return T.sections[0]; };
  return { T, L, STEP, NS, BERM_W, BERM_TAN, mod, wrap, idxf, lerpArr, zAt, hwAt, headingAt, kAt, bermK, bermAt, bermHAt, bermLift, groundAt, worldAt, base,
    onSpur, adv, unroll, loopS, spurWorld, spurHeading, spurZ, spurHw, spur: spurInfo, loop: LOOP, liftI, outerCols, bounds, section };
}
