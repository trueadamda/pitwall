// Track furniture: tuff blocks along the edges, hay bales at the jump faces, banner fencing, flag marshals, TV camera
// scaffolds, portable light towers, feather flags, spectators (fence rows, banks and hillsides) with umbrellas.
// Everything is instanced or merged: a handful of draw calls for thousands of objects.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { canvasTex, instanced, instancedTiles, colored, fbm, smooth } from "./util.js";
import { makePeople, SHIRTS } from "./people.js";

// brand-neutral banner panels (fictional sponsors only)
const BANNERS = [["PITWALL", "#ff2d55", "#0c1018"], ["MX NATIONAL", "#ffffff", "#ff2d55"], ["BOT RACING", "#0c1018", "#ffd23f"], ["40 GATE", "#ffffff", "#1d4ed8"],
  ["HOLESHOT", "#ffffff", "#0c1018"], ["DIRT LAB", "#111111", "#2bd96b"], ["RUTLINE OIL", "#ffd23f", "#111111"], ["BERM & CO", "#ffffff", "#7a2a9a"]];

export function buildFurniture(ctx) {
  const { renderer, scene, TG, r, LOW, edgeAt, heightAt, flats, pitExtra, PL, slope, out } = ctx;
  const { L, STEP, NS } = TG;
  const inFlat = (p, pad = 4) => flats.some((f) => Math.hypot(p.x - f.x, p.z - f.z) < f.r + pad);
  const inPitZone = (s, sg, pad = 2) => PL && sg === PL.sg && s > PL.entry - pad && s < PL.exit + pad;
  const gateZone = (s) => { if (ctx.SP) return false; const w = TG.wrap(s - (ctx.gateDs || 1)); return w > -11 && w < 1.5; };
  const res = { tvSpots: [], crowd: 0 };

  // ---------------------------------------------------------------- jump faces -> hay-bale zones
  const bales = [];
  {
    const zones = [];
    for (let i = 1; i < NS; i++) {
      if (!(slope[i] > 0.28 && slope[i - 1] <= 0.28)) continue;
      let j = i; while (j < i + 80 && slope[j % NS] > 0.03) j++;
      zones.push([i * STEP - 4, j * STEP + 1.5]);
    }
    res.baleZones = zones;
    for (const [a, b] of zones) for (const sg of [-1, 1]) for (let s = a; s < b; s += 1.18) {
      if (inPitZone(s, sg) || gateZone(s)) continue;
      const hw = TG.hwAt(s), y = TG.groundAt(s, sg * hw);
      bales.push({ p: TG.worldAt(s, sg * (hw + 0.42), y + 0.17), yaw: TG.headingAt(s) + (r() - 0.5) * 0.1, roll: (r() - 0.5) * 0.04 });
    }
    const inBale = (s) => zones.some(([a, b]) => s > a - 0.6 && s < b + 0.6);
    const straw = canvasTex(renderer, 128, 64, (g, w, h) => {
      g.fillStyle = "#c9a95c"; g.fillRect(0, 0, w, h);
      for (let k = 0; k < 900; k++) { const v = 150 + r() * 90; g.strokeStyle = `rgba(${v},${v * 0.82},${v * 0.45},0.7)`; g.lineWidth = 1; const x = r() * w, y = r() * h; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 4 + r() * 10, y + (r() - 0.5) * 3); g.stroke(); }
      g.strokeStyle = "rgba(60,50,30,0.6)"; g.lineWidth = 2; for (const x of [0.3, 0.7]) { g.beginPath(); g.moveTo(x * w, 0); g.lineTo(x * w, h); g.stroke(); }
    });
    if (bales.length) scene.add(instancedTiles(new THREE.BoxGeometry(1.1, 0.36, 0.48), new THREE.MeshStandardMaterial({ map: straw, roughness: 0.95 }), bales, { pitch: true }));

    // ------------------------------------------------------------ tuff blocks along both edges (white plastic, dirty), continuous,
    // a second row behind the lip on berm outsides, and stakes with banner tape just behind them (SPEC §22)
    const blocks = [], stakes = [], tape = { pos: [], col: [], idx: [] };
    const SPc = ctx.SP, Ls = SPc ? SPc.length : 0, Lx = L;
    let mergeSide = 1;
    if (SPc) { const q = TG.worldAt(SPc.merge_s, 0), p0 = TG.spurWorld(0, 0), h = TG.headingAt(SPc.merge_s); mergeSide = Math.sign(-Math.sin(h) * (p0.x - q.x) + Math.cos(h) * (-(p0.z - q.z))) || 1; }
    const nearMerge = (s, sg) => SPc && sg === mergeSide && TG.wrap(s - SPc.merge_s) > -34 && TG.wrap(s - SPc.merge_s) < 10;
    const last = {}, tcount = {};
    const cBase = new THREE.Color(), cDirt = new THREE.Color(0.45, 0.33, 0.22), cTapeA = new THREE.Color(0.95, 0.95, 0.9), cTapeB = new THREE.Color(0.88, 0.16, 0.16);
    const edgePoint = (s, sg, key) => {
      const hw = TG.hwAt(s), b = TG.bermAt(s), H = Math.abs(TG.bermHAt(s)), berm = b && sg * -Math.sign(b) > 0 && H > 0.5;
      const rows = berm ? [0.3, 0.85] : [0.3];
      for (const off of rows) {
        const y = TG.groundAt(s, sg * (hw + off)) + 0.15;
        const v = 0.78 + r() * 0.2, dirt = r();
        const c = r() < 0.05 ? new THREE.Color(0.95, 0.75, 0.12) : cBase.setRGB(v, v * 0.97, v * 0.92).clone().lerp(cDirt, dirt * dirt * 0.45);
        blocks.push({ p: TG.worldAt(s, sg * (hw + off), y), yaw: TG.headingAt(s) + (r() - 0.5) * 0.07, roll: (r() - 0.5) * 0.06, c });
      }
      // stakes and tape
      const dT = hw + (berm ? 1.15 : 0.75), yT = TG.groundAt(s, sg * dT);
      const n = (tcount[key] = (tcount[key] || 0) + 1);
      if (n % 4 === 1) stakes.push({ p: TG.worldAt(s, sg * dT, yT), yaw: TG.headingAt(s), s: 1 });
      const o = tape.pos.length / 3, col = Math.floor(n / 6) % 2 ? cTapeA : cTapeB;
      const p1 = TG.worldAt(s, sg * dT, yT + 0.78), p2 = TG.worldAt(s, sg * dT, yT + 0.95);
      tape.pos.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z); tape.col.push(col.r, col.g, col.b, col.r, col.g, col.b);
      if (last[key] != null) { const q = last[key]; tape.idx.push(q, q + 1, o, o, q + 1, o + 1); }
      last[key] = o;
    };
    for (let s = 0; s < Lx; s += 1.25) for (const sg of [-1, 1]) {
      const key = "L" + sg;
      if (inPitZone(s, sg, 0.5) || (!SPc && gateZone(s)) || inBale(s) || nearMerge(s, sg)) { last[key] = null; continue; }
      edgePoint(s, sg, key);
    }
    if (SPc) for (let x = (ctx.gateDs || 1) + 0.5; x < Ls - 9; x += 1.25) for (const sg of [-1, 1]) edgePoint(L + x, sg, "S" + sg);
    // a block with rounded long edges: a rounded-rectangle profile extruded 1.2 m (~50 triangles)
    const prof = new THREE.Shape(), W2 = 0.2, H2 = 0.19, R = 0.07;
    prof.moveTo(-W2 + R, -H2); prof.lineTo(W2 - R, -H2); prof.quadraticCurveTo(W2, -H2, W2, -H2 + R); prof.lineTo(W2, H2 - R); prof.quadraticCurveTo(W2, H2, W2 - R, H2);
    prof.lineTo(-W2 + R, H2); prof.quadraticCurveTo(-W2, H2, -W2, H2 - R); prof.lineTo(-W2, -H2 + R); prof.quadraticCurveTo(-W2, -H2, -W2 + R, -H2);
    const tb = new THREE.ExtrudeGeometry(prof, { depth: 1.2, bevelEnabled: false, curveSegments: 2 }).translate(0, 0, -0.6).rotateY(Math.PI / 2);
    tb.deleteAttribute("uv"); tb.computeVertexNormals();
    scene.add(instancedTiles(tb, new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0 }), blocks, { pitch: true }));
    if (stakes.length) scene.add(instancedTiles(new THREE.BoxGeometry(0.05, 1.2, 0.05).translate(0, 0.55, 0), new THREE.MeshStandardMaterial({ color: 0xe8e8e0, roughness: 0.7 }), stakes, { cast: false }));
    if (tape.idx.length) {
      const tg = new THREE.BufferGeometry();
      tg.setAttribute("position", new THREE.Float32BufferAttribute(tape.pos, 3)); tg.setAttribute("color", new THREE.Float32BufferAttribute(tape.col, 3));
      tg.setIndex(tape.idx); tg.computeVertexNormals();
      const tm = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.6 })); tm.frustumCulled = false; scene.add(tm);
    }
  }

  // ---------------------------------------------------------------- fencing: banner panels on posts (one mesh, an atlas)
  {
    const atlas = canvasTex(renderer, 1024, 1024, (g, w, h) => {
      BANNERS.forEach(([txt, fg, bg], i) => {
        const y = i * 128; g.fillStyle = bg; g.fillRect(0, y, w, 128);
        g.fillStyle = fg; g.font = "italic 900 84px 'Titillium Web', Arial, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(txt, w / 2, y + 66); g.fillRect(0, y + 118, w, 10); g.fillRect(0, y, w, 4);
        // grommets
        g.fillStyle = "rgba(200,200,200,0.9)"; for (const x of [10, w / 2, w - 10]) { g.beginPath(); g.arc(x, y + 12, 4, 0, 7); g.fill(); g.beginPath(); g.arc(x, y + 112, 4, 0, 7); g.fill(); }
      });
    }, { repeat: false });
    const pos = [], uvs = [], idx = [], posts = [];
    const OFF = 6.5, PANEL = 8, HGT = 0.95;
    for (const sg of [-1, 1]) {
      let panelStart = null, panel = 0, n0 = -1;
      for (let s = 0; s < L; s += 2) {
        const hw = TG.hwAt(s), d = sg * (hw + OFF + pitExtra(s, sg));
        const p = TG.worldAt(s, d); const ea = edgeAt(p.x, p.z);
        const ok = ea.e > OFF - 1.6 && s > 4 && s < L - 4 && !inFlat(p, 0);
        if (!ok) { panelStart = null; continue; }
        const y = heightAt(p.x, p.z);
        if (panelStart === null || s - panelStart >= PANEL) { panelStart = s; panel = Math.floor(r() * BANNERS.length); n0 = -1; posts.push({ p: new THREE.Vector3(p.x, y, p.z) }); }
        const u0 = (s - panelStart) / PANEL, u = sg < 0 ? 1 - u0 : u0, v0 = 1 - (panel + 1) / 8, v1 = 1 - panel / 8;
        const base = pos.length / 3;
        pos.push(p.x, y + 0.18, p.z, p.x, y + 0.18 + HGT, p.z);
        uvs.push(u, v0 + 0.004, u, v1 - 0.004);
        if (n0 >= 0) idx.push(n0, base, n0 + 1, n0 + 1, base, base + 1);
        n0 = base;
        if (u0 >= 0.75) {
          const s2 = s + 2, p2 = TG.worldAt(s2, sg * (TG.hwAt(s2) + OFF + pitExtra(s2, sg))), y2 = heightAt(p2.x, p2.z), b2 = pos.length / 3;
          pos.push(p2.x, y2 + 0.18, p2.z, p2.x, y2 + 0.18 + HGT, p2.z); uvs.push(sg < 0 ? 0 : 1, v0 + 0.004, sg < 0 ? 0 : 1, v1 - 0.004);
          idx.push(n0, b2, n0 + 1, n0 + 1, b2, b2 + 1); panelStart = null;
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2)); g.setIndex(idx); g.computeVertexNormals();
    const fence = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.55, side: THREE.DoubleSide }));
    fence.castShadow = true; fence.receiveShadow = true; scene.add(fence);
    const pg = new THREE.CylinderGeometry(0.035, 0.035, 1.35, 5).translate(0, 0.62, 0);
    scene.add(instanced(pg, new THREE.MeshStandardMaterial({ color: 0x9aa2ad, metalness: 0.6, roughness: 0.4 }), posts, { cast: false }));
  }

  // ---------------------------------------------------------------- spectators: fence rows, the banks, hillsides
  {
    const stand = [], sit = [], umbrellas = [];
    const cap = LOW ? 1200 : 3200, fenceCap = cap * 0.55;
    const zones = [[0, 250, 0.85], ...TG.T.sections.filter((s) => s.kind === "T").map((s) => [s.start - 25, s.end + 15, 0.55]),
      ...TG.T.sections.filter((s) => /double|step|whoop|triple|table|rhythm/i.test(s.label)).map((s) => [s.start, s.end, 0.5])];
    const faceTrack = (p, i) => Math.atan2(TG.T.x[i] - p.x, -TG.T.y[i] - p.z);
    for (const [a, b, dens] of zones) for (let s = a; s < b; s += 0.8) for (const sg of [-1, 1]) for (let row = 0; row < 3; row++) {
      if (r() > dens * (1 - row * 0.2) * 0.6) continue;
      const hw = TG.hwAt(s), d = sg * (hw + 8.0 + pitExtra(s, sg) + row * 0.95 + r() * 0.4), p = TG.worldAt(s + r() * 0.5, d);
      const ea = edgeAt(p.x, p.z);
      if (ea.e < 7.4 || inFlat(p)) continue;
      p.y = heightAt(p.x, p.z);
      stand.push({ p, yaw: faceTrack(p, ea.i) + (r() - 0.5) * 0.7 });
    }
    while (stand.length > fenceCap) stand.splice(Math.floor(r() * stand.length), 1);
    // banks and hillsides: clusters (families, groups) where the ground gives a view
    let tries = 0;
    while (stand.length + sit.length < cap && tries++ < 60000) {
      const s = r() * L, sg = r() < 0.5 ? -1 : 1, off = 10 + Math.pow(r(), 1.6) * 45;
      const p = TG.worldAt(s, sg * (TG.hwAt(s) + off + pitExtra(s, sg))), ea = edgeAt(p.x, p.z);
      if (ea.e < 9.5 || inFlat(p, 6)) continue;
      const cl = fbm(p.x * 0.025 + 3, p.z * 0.025 - 7, 3); if (cl < 0.56) continue;
      p.y = heightAt(p.x, p.z);
      if (p.y < TG.zAt(ea.i * STEP) - 1.5 && r() < 0.8) continue;   // prefer the slopes above the track
      const yaw = faceTrack(p, ea.i) + (r() - 0.5) * 0.6;
      if (r() < 0.45) sit.push({ p, yaw }); else stand.push({ p, yaw });
      if (r() < 0.05) { const q = p.clone(); q.x += (r() - 0.5) * 2; q.z += (r() - 0.5) * 2; q.y = heightAt(q.x, q.z); umbrellas.push({ p: q, yaw: r() * 6, c: SHIRTS[Math.floor(r() * SHIRTS.length)] }); }
    }
    if (stand.length) scene.add(makePeople(stand, r, { pose: "stand" }));
    if (sit.length) scene.add(makePeople(sit, r, { pose: "sit" }));
    res.crowd = stand.length + sit.length;
    if (umbrellas.length) {
      const ug = mergeGeometries([colored(new THREE.ConeGeometry(1.25, 0.45, 8, 1, true).translate(0, 2.15, 0), 0xffffff), colored(new THREE.CylinderGeometry(0.02, 0.02, 2.1, 4).translate(0, 1.05, 0), 0x333333)]);
      scene.add(instanced(ug, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }), umbrellas, { cast: true }));
    }
  }

  // ---------------------------------------------------------------- flag marshals before every jump face (blind side)
  {
    const posts = [], people = [], flags = [];
    for (const [a] of res.baleZones) {
      const s = a - 6; if (gateZone(s)) continue;
      let best = null;
      for (const sg of [-1, 1]) {
        if (inPitZone(s, sg, 4)) continue;
        const hw = TG.hwAt(s), p = TG.worldAt(s, sg * (hw + 2.3)), e = edgeAt(p.x, p.z).e;
        if (e > 1.5 && (!best || e > best.e)) best = { sg, p, e, hw };
      }
      if (!best) continue;
      const h = TG.headingAt(s), gy = Math.max(heightAt(best.p.x, best.p.z), TG.groundAt(s, best.sg * best.hw) - 0.3);
      best.p.y = gy; posts.push({ p: best.p.clone(), yaw: h });
      // facing the riders coming up to the jump, turned a little toward the track
      const pp = best.p.clone(); pp.y += 0.5; people.push({ p: pp, yaw: Math.atan2(-Math.cos(h), Math.sin(h)) + best.sg * 0.5, shirt: 0xff7a1a });
      const fp = new THREE.Vector3(0.26, 2.15, 0.05).applyAxisAngle(new THREE.Vector3(0, 1, 0), people.at(-1).yaw).add(pp);
      flags.push({ p: fp, yaw: people.at(-1).yaw });
    }
    if (posts.length) {
      const plat = mergeGeometries([colored(new THREE.BoxGeometry(1.0, 0.5, 1.0).translate(0, 0.25, 0), 0x4b535e), colored(new THREE.BoxGeometry(1.1, 0.05, 1.1).translate(0, 0.52, 0), 0xb8bec8)]);
      scene.add(instanced(plat, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.3 }), posts));
      scene.add(makePeople(people, r, { pose: "arms", cast: true }));
      const fg = mergeGeometries([colored(new THREE.CylinderGeometry(0.015, 0.015, 0.9, 4).translate(0, 0.25, 0), 0x333333), colored(new THREE.CylinderGeometry(0.045, 0.045, 0.5, 6).translate(0, 0.45, 0.0), 0xffd23f)]);
      scene.add(instanced(fg, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }), flags, { cast: false }));
    }
  }

  // ---------------------------------------------------------------- TV camera scaffolds (positions for the TV shots)
  {
    const spots = [];
    for (let s = 6, k = 0; s < L; s += 36, k++) {
      const kk = TG.kAt(s + 18), side = kk ? -Math.sign(kk) : (k % 2 ? 1 : -1), hw = TG.hwAt(s);
      for (const sg of [side, -side]) {
        if (inPitZone(s, sg, 12)) continue;
        const p = TG.worldAt(s, sg * (hw + 10.5 + pitExtra(s, sg))), ea = edgeAt(p.x, p.z);
        if (ea.e < 8 || inFlat(p, 2)) continue;
        const gy = heightAt(p.x, p.z), top = Math.max(gy, TG.zAt(s)) + 4.2 + (k % 3) * 1.4;
        spots.push({ s, side: sg, pos: new THREE.Vector3(p.x, top + 1.6, p.z), ground: gy, top, yaw: Math.atan2(TG.T.x[ea.i] - p.x, -TG.T.y[ea.i] - p.z) });
        break;
      }
    }
    res.tvSpots = spots;
    const steel = new THREE.MeshStandardMaterial({ color: 0xb4bac4, metalness: 0.65, roughness: 0.4 });
    const legs = [], braces = [], decks = [], ops = [];
    const unitLegs = mergeGeometries([[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]].map(([x, z]) => new THREE.CylinderGeometry(0.045, 0.045, 1, 5).translate(x, 0.5, z)));
    // one level of X bracing on the four sides (1.5 m)
    const xb = []; for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2; for (const sgn of [-1, 1]) xb.push(new THREE.CylinderGeometry(0.02, 0.02, 2.34, 4).rotateZ(sgn * Math.atan2(1.8, 1.5)).translate(0, 0.75, 0.9).rotateY(a)); xb.push(new THREE.CylinderGeometry(0.025, 0.025, 1.8, 4).rotateZ(Math.PI / 2).translate(0, 1.5, 0.9).rotateY(a)); }
    const brace = mergeGeometries(xb);
    // the scaffold stands 1.5 m behind the camera position (away from the track): the TV shot is taken from the
    // front edge of the deck, so the zoomed lens never looks into its own legs, braces or deck
    for (const sp of spots) {
      const c = new THREE.Vector3(0, 0, -1.5).applyAxisAngle(new THREE.Vector3(0, 1, 0), sp.yaw).add(sp.pos);
      const H = sp.top - sp.ground + 0.15;
      legs.push({ p: new THREE.Vector3(c.x, sp.ground - 0.15, c.z), yaw: sp.yaw, s: new THREE.Vector3(1, H, 1) });
      for (let y = 0; y + 1.5 <= H + 0.01; y += 1.5) braces.push({ p: new THREE.Vector3(c.x, sp.ground - 0.15 + y, c.z), yaw: sp.yaw });
      decks.push({ p: new THREE.Vector3(c.x, sp.top, c.z), yaw: sp.yaw });
      const op = new THREE.Vector3(0.75, 0.1, -0.75).applyAxisAngle(new THREE.Vector3(0, 1, 0), sp.yaw).add(new THREE.Vector3(c.x, sp.top, c.z));
      ops.push({ p: op, yaw: sp.yaw, shirt: 0x14181f });
    }
    if (spots.length) {
      scene.add(instanced(unitLegs, steel, legs), instanced(brace, steel, braces, { cast: false }));
      const deck = mergeGeometries([
        colored(new THREE.BoxGeometry(2.1, 0.12, 2.1).translate(0, 0.04, 0), 0x6b6f75),
        // (no railings: the TV shot is taken from the middle of this deck and pans all round)
        // camera on a tripod, a lens hood, the operator's umbrella
        colored(new THREE.CylinderGeometry(0.03, 0.12, 1.2, 4).translate(0.75, 0.62, -0.2), 0x222222),
        colored(new THREE.BoxGeometry(0.28, 0.3, 0.62).translate(0.75, 1.36, -0.1), 0x2a2d33),
        colored(new THREE.CylinderGeometry(0.1, 0.12, 0.42, 10).rotateX(Math.PI / 2).translate(0.75, 1.38, 0.4), 0x101010),
        colored(new THREE.CylinderGeometry(0.02, 0.02, 2.6, 4).translate(0.85, 1.3, -0.85), 0x333333),
        colored(new THREE.ConeGeometry(0.85, 0.35, 8, 1, true).translate(0.85, 2.6, -0.85), 0x1b2130),
      ]);
      scene.add(instanced(deck, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.3, side: THREE.DoubleSide }), decks));
      scene.add(makePeople(ops, r, { pose: "stand", cast: true }));
    }
  }

  // ---------------------------------------------------------------- portable light towers and feather flags
  {
    const towers = [];
    const tryAt = (s, sg, off) => { const p = TG.worldAt(s, sg * (TG.hwAt(s) + off + pitExtra(s, sg))), e = edgeAt(p.x, p.z).e; if (e > off - 2 && !inFlat(p, 1)) { p.y = heightAt(p.x, p.z); towers.push({ p, yaw: TG.headingAt(s) + r() * 0.4 }); } };
    for (const sc of TG.T.sections.filter((x) => x.kind === "T")) { const s = (sc.start + sc.end) / 2, k = TG.kAt(s); tryAt(s, k ? -Math.sign(k) : 1, 16); }
    for (const f of flats) if (f.worn > 0.7) for (const a of [0.3, 1.9, 3.5, 5.1]) { const p = new THREE.Vector3(f.x + Math.cos(a) * (f.r - 4), 0, f.z + Math.sin(a) * (f.r - 4)); p.y = heightAt(p.x, p.z); towers.push({ p, yaw: a }); }
    const lt = mergeGeometries([
      colored(new THREE.BoxGeometry(2.6, 1.0, 1.5).translate(0, 0.85, 0), 0xe7c21b),
      colored(new THREE.CylinderGeometry(0.33, 0.33, 0.25, 10).rotateX(Math.PI / 2).translate(0, 0.33, 0.8), 0x151515),
      colored(new THREE.CylinderGeometry(0.33, 0.33, 0.25, 10).rotateX(Math.PI / 2).translate(0, 0.33, -0.8), 0x151515),
      ...[[1.8, 1.2], [-1.8, 1.2], [1.8, -1.2], [-1.8, -1.2]].map(([x, z]) => colored(new THREE.BoxGeometry(Math.abs(x) * 0.9, 0.08, 0.08).translate(x * 0.5, 0.35, z * 0.4).rotateY(Math.atan2(z, x) * 0.2), 0x3a3a3a)),
      colored(new THREE.CylinderGeometry(0.08, 0.12, 8.6, 6).translate(0, 5.6, 0), 0xb9bec6),
      colored(new THREE.BoxGeometry(0.2, 0.2, 2.4).translate(0, 9.8, 0), 0x3a3a3a),
      ...[-0.9, -0.3, 0.3, 0.9].map((z) => colored(new THREE.BoxGeometry(0.22, 0.5, 0.5).translate(0.1, 10.15, z), 0xdedede)),
    ]);
    scene.add(instanced(lt, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3 }), towers));

    const flagsF = [];
    for (let s = 20; s < 240; s += 11) for (const sg of [-1, 1]) {
      const off = sg === (PL ? PL.sg : -1) ? null : 5.2; if (off == null) continue;
      const p = TG.worldAt(s, sg * (TG.hwAt(s) + off)); if (edgeAt(p.x, p.z).e < 3.5) continue;
      p.y = heightAt(p.x, p.z); flagsF.push({ p, yaw: TG.headingAt(s) + Math.PI, c: ["#ff2d55", "#ffd23f", "#1d4ed8", "#0c1018", "#2bd96b"][Math.floor(r() * 5)] });
    }
    const fl = new THREE.PlaneGeometry(0.85, 3.2, 1, 6); fl.translate(0.43, 2.4, 0);
    { const pa = fl.attributes.position; for (let i = 0; i < pa.count; i++) { const y = pa.getY(i), x = pa.getX(i); pa.setX(i, x * (0.6 + 0.4 * smooth(0.8, 2.6, y)) * (y > 3.4 ? 0.6 : 1)); pa.setZ(i, Math.sin(y * 0.9) * 0.08 * x); } fl.computeVertexNormals(); }
    const fpole = colored(new THREE.CylinderGeometry(0.02, 0.025, 4.1, 4).translate(0, 2.05, 0), 0x777777);
    const flm = mergeGeometries([colored(fl, 0xffffff), fpole]);
    if (flagsF.length) scene.add(instanced(flm, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }), flagsF));
  }
  return res;
}
