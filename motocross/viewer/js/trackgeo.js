// Track lookups in the sim's coordinates. s = distance along the centreline, d = sideways (+ = left of travel).
// World (three.js) = (track x, height, -track y).
import * as THREE from "three";

export function makeTrack(T) {
  const L = T.length, STEP = T.step, NS = T.x.length;
  const BERM_W = T.berm_width ?? 4, BERM_TAN = Math.tan(T.berm_bank ?? 0.436);
  const mod = (s) => ((s % L) + L) % L;
  const wrap = (ds) => ((ds % L) + L * 1.5) % L - L / 2;
  function idxf(s) { const f = mod(s) / STEP; const i = Math.floor(f) % NS; return [i, (i + 1) % NS, f - Math.floor(f)]; }
  const lerpArr = (A, s) => { const [i, j, u] = idxf(s); return A[i] * (1 - u) + A[j] * u; };
  const zAt = (s) => lerpArr(T.z, s), hwAt = (s) => lerpArr(T.width, s) / 2;
  function headingAt(s) {
    const [i, j, u] = idxf(s); let a = T.heading[i], b = T.heading[j];
    while (b - a > Math.PI) b -= 2 * Math.PI; while (b - a < -Math.PI) b += 2 * Math.PI;
    return a + (b - a) * u;
  }
  const kAt = (s) => T.kappa[idxf(s)[0]];
  // The berm: per sample, the signed tangent of the turn's own bank (bowls steeper, off-cambers flat), ramped in and
  // out over a few metres at each end of the turn so the banked band never appears or vanishes in one step.
  const bermK = new Float32Array(NS);
  {
    const raw = new Float32Array(NS);
    for (let i = 0; i < NS; i++) {
      const k = T.kappa[i];
      if (!k) continue;
      const bank = T.bank ? T.bank[i] : (T.berm_bank ?? 0.436);
      raw[i] = Math.sign(k) * Math.tan(bank);
    }
    const W = Math.max(1, Math.round(6 / STEP));        // +-6 m triangular window
    for (let i = 0; i < NS; i++) {
      let acc = 0, wsum = 0;
      for (let k = -W; k <= W; k++) { const w = W + 1 - Math.abs(k); acc += raw[(i + k + NS) % NS] * w; wsum += w; }
      bermK[i] = acc / wsum;
    }
  }
  const bermAt = (s) => lerpArr(bermK, s);
  function bermLift(b, hw, d) {   // height of the banked outer band above the track at offset d; b = bermAt(s)
    if (!b) return 0;
    const od = d * -Math.sign(b), start = hw - BERM_W;
    return od > start ? Math.abs(b) * (Math.min(od, hw) - start) : 0;
  }
  const groundAt = (s, d) => zAt(s) + bermLift(bermAt(s), hwAt(s), d);
  function worldAt(s, d, up = 0, out = new THREE.Vector3()) {
    const [i, j, u] = idxf(s), h = headingAt(s);
    const x = T.x[i] * (1 - u) + T.x[j] * u - Math.sin(h) * d, y = T.y[i] * (1 - u) + T.y[j] * u + Math.cos(h) * d;
    return out.set(x, up, -y);
  }
  // hills only (jumps smoothed away): the ground the track sits on, for the terrain and the track's side slopes
  const base = new Float32Array(NS);
  {
    const half = Math.round(30 / STEP), pre = new Float64Array(NS * 3 + 1);
    for (let i = 0; i < NS * 3; i++) pre[i + 1] = pre[i] + T.z[i % NS];
    for (let i = 0; i < NS; i++) {
      const a = i + NS - half, b = i + NS + half + 1;
      base[i] = (pre[b] - pre[a]) / (b - a);
    }
    // never above the track itself (lips, landings) nor far below it on a downhill
    for (let i = 0; i < NS; i++) base[i] = Math.min(base[i], T.z[i]);
  }
  let bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9;
  for (let i = 0; i < NS; i++) { bx0 = Math.min(bx0, T.x[i]); bx1 = Math.max(bx1, T.x[i]); bz0 = Math.min(bz0, -T.y[i]); bz1 = Math.max(bz1, -T.y[i]); }
  const section = (s) => { s = mod(s); for (const sc of T.sections) if (s >= sc.start && s < sc.end) return sc; return T.sections[0]; };
  return { T, L, STEP, NS, BERM_W, BERM_TAN, mod, wrap, idxf, lerpArr, zAt, hwAt, headingAt, kAt, bermK, bermAt, bermLift, groundAt, worldAt, base,
    bounds: { x0: bx0, x1: bx1, z0: bz0, z1: bz1, mid: new THREE.Vector3((bx0 + bx1) / 2, 0, (bz0 + bz1) / 2) }, section };
}
