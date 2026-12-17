// The start: a concrete pad behind a 40-wide steel gate (one instanced mesh; the plates drop forward), gate numbers,
// the starter's stand, and the finish: chequered line, a lattice-truss gantry with a banner, a timing tower that shows
// the running order (read from the app's MX.ORDER once a second).
import * as THREE from "three";
import { canvasTex, pbr, instanced, colored, bannerBox } from "./util.js";
import { makePeople } from "./people.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export function trussTexture(renderer) {   // a lattice side: chords and diagonals, transparent between (alpha-tested)
  return canvasTex(renderer, 128, 128, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.strokeStyle = "#fff"; g.lineCap = "square";
    g.lineWidth = 14; g.beginPath(); g.moveTo(7, 0); g.lineTo(7, h); g.moveTo(w - 7, 0); g.lineTo(w - 7, h); g.stroke();
    g.lineWidth = 7; g.beginPath(); g.moveTo(7, 0); g.lineTo(w - 7, h / 2); g.lineTo(7, h); g.moveTo(7, h / 2); g.lineTo(w - 7, h / 2); g.stroke();
  }, { repeat: true, srgb: true });
}
export function trussMaterial(renderer, color = 0xc9ced6) {
  const t = trussTexture(renderer);
  return new THREE.MeshStandardMaterial({ color, map: t, alphaTest: 0.5, side: THREE.DoubleSide, metalness: 0.6, roughness: 0.4 });
}
// a square truss of length len along local Y (0..len), section w; uv repeats per section
export function trussGeo(len, w = 0.42) {
  const g = new THREE.BoxGeometry(w, len, w, 1, 1, 1).translate(0, len / 2, 0), uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) { const y = g.attributes.position.getY(i); if (Math.abs(g.attributes.normal.getY(i)) < 0.5) uv.setY(i, y / w); }
  return g;
}

export function buildStart(ctx) {
  const { renderer, scene, TG, SP, gateDs: s0, heightAt, r, out, PL } = ctx;
  // the gate stands on the start fork's own straight (x = metres from the gate line, SPEC §21), else on the loop at s = gateDs
  const G = SP ? { w: (x, d, up) => TG.spurWorld(x, d, up), h: (x) => TG.spurHeading(x), z: (x) => TG.spurZ(x), hw: (x) => TG.spurHw(x) }
    : { w: (x, d, up) => TG.worldAt(x, d, up), h: (x) => TG.headingAt(x), z: (x) => TG.zAt(x), hw: (x) => TG.hwAt(x) };
  const h = G.h(s0), y0 = G.z(s0), GHW = G.hw(s0), NGATE = Math.max(4, Math.min(40, Math.floor(GHW * 2 - 0.4)));   // plates that fit
  const gd = (k) => (NGATE / 2 - 0.5) - k;
  const C = pbr("concrete");
  const yawQ = (yaw) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  const flatQ = (yaw) => new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)).premultiply(yawQ(yaw));

  // ---------------------------------------------------------------- concrete pad behind the gate, following the track
  {
    const sA = s0 - 9, sB = s0 - 0.12, HW = Math.min(21.6, GHW + 0.4), ns = 10, nd = 12, pos = [], uv = [], idx = [];
    for (let i = 0; i <= ns; i++) for (let j = 0; j <= nd; j++) {
      const s = sA + (sB - sA) * i / ns, d = -HW + 2 * HW * j / nd, p = G.w(s, d, G.z(s) + 0.05);
      pos.push(p.x, p.y, p.z); uv.push(d / 2.5, s / 2.5);
    }
    for (let i = 0; i < ns; i++) for (let j = 0; j < nd; j++) { const a = i * (nd + 1) + j, b = a + nd + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    // a front lip and side faces so the slab has thickness
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.MeshStandardMaterial({ map: C.map, normalMap: C.normalMap, roughnessMap: C.arm, color: new THREE.Color(1.5, 1.47, 1.4), roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const pad = new THREE.Mesh(g, m); pad.receiveShadow = true; scene.add(pad);
    const lip = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.16, HW * 2), m); lip.position.copy(G.w(sB - 0.05, 0, G.z(sB) - 0.02)); lip.rotation.y = h; lip.receiveShadow = true; scene.add(lip);
    // white lane lines between the gates, painted on the pad
    const numTex = canvasTex(renderer, 2048, 96, (c, w, hh) => {
      // lane lines only: painted digits read as a garbled strip from the low TV / gate cameras
      c.clearRect(0, 0, w, hh); c.fillStyle = "rgba(255,255,255,0.85)";
      for (let k = 0; k <= 40; k++) c.fillRect(k * w / 40 - 2, 0, 4, hh);
    }, { repeat: false });
    const nums = new THREE.Mesh(new THREE.PlaneGeometry(40, 1.5), new THREE.MeshStandardMaterial({ map: numTex, transparent: true, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    // +x of the strip = gate 1 side: gate k sits at d = 19.5 - k
    nums.quaternion.copy(flatQ(h - Math.PI / 2)); nums.position.copy(G.w(s0 - 3.2, 0, G.z(s0 - 3.2) + 0.07)); nums.receiveShadow = true; scene.add(nums);
  }

  // ---------------------------------------------------------------- the gate: 40 grated steel plates (instanced), hinged at the front
  const grate = canvasTex(renderer, 128, 64, (c, w, hh) => {
    c.fillStyle = "#e8e9ea"; c.fillRect(0, 0, w, hh); c.clearRect(0, 0, 0, 0);
    c.globalCompositeOperation = "destination-out";
    for (let x = 10; x < w - 8; x += 9) for (let y = 12; y < hh - 16; y += 9) c.fillRect(x, y, 6, 6);
    c.globalCompositeOperation = "source-over"; c.fillStyle = "#c81e3c"; c.fillRect(0, hh - 12, w, 12);
  }, { repeat: false });
  const plateMat = new THREE.MeshStandardMaterial({ map: grate, alphaTest: 0.5, side: THREE.DoubleSide, metalness: 0.55, roughness: 0.45 });
  const plateGeo = new THREE.PlaneGeometry(0.94, 0.52).rotateY(Math.PI / 2).translate(0, 0.26, 0);
  const pivots = [];
  for (let g = 0; g < NGATE; g++) pivots.push(G.w(s0, gd(g), y0 + 0.03));
  const plates = new THREE.InstancedMesh(plateGeo, plateMat, NGATE); plates.castShadow = true; plates.receiveShadow = true;
  const pm = new THREE.Matrix4(), pq = new THREE.Quaternion(), pe = new THREE.Euler(0, 0, 0, "YZX"), one = new THREE.Vector3(1, 1, 1);
  const setGate = (a) => { pe.set(0, h, -a * a * 1.45, "YZX"); pq.setFromEuler(pe); pivots.forEach((p, i) => plates.setMatrixAt(i, pm.compose(p, pq, one))); plates.instanceMatrix.needsUpdate = true; };
  setGate(0); plates.computeBoundingSphere(); plates.boundingSphere.radius += 2; scene.add(plates);
  let lastA = -1;
  const dropGates = (t, gateAt) => { const a = Math.min(1, Math.max(0, (t - gateAt) / 0.35)); if (a !== lastA) { lastA = a; setGate(a); } };
  // the mechanism: a low steel beam behind the plates along the whole gate, hinge posts, end frames
  {
    const steel = new THREE.MeshStandardMaterial({ color: 0x8e979f, metalness: 0.7, roughness: 0.38 });
    const parts = [new THREE.BoxGeometry(0.34, 0.22, NGATE + 1.2).translate(-0.3, 0.11, 0)];
    for (let k = 0; k <= NGATE; k++) parts.push(new THREE.BoxGeometry(0.12, 0.3, 0.06).translate(-0.12, 0.15, gd(k) + 0.5));
    for (const z of [-NGATE / 2 - 0.9, NGATE / 2 + 0.9]) parts.push(new THREE.BoxGeometry(0.6, 1.1, 0.2).translate(-0.3, 0.55, z));
    const mech = new THREE.Mesh(mergeGeometries(parts), steel);
    mech.position.copy(G.w(s0, 0, y0)); mech.rotation.y = h; mech.castShadow = true; mech.receiveShadow = true; scene.add(mech);
  }
  // the starter's stand at the inside end of the gate, with the 30-second board
  {
    const side = 1, d = side * (NGATE / 2 + 3.2), p = G.w(s0 - 1.5, d), gy = Math.max(heightAt(p.x, p.z), y0 - 0.5);
    const st = new THREE.Mesh(mergeGeometries([colored(new THREE.BoxGeometry(1.6, 1.2, 1.6).translate(0, 0.6, 0), 0x3a4049), colored(new THREE.BoxGeometry(1.7, 0.08, 1.7).translate(0, 1.24, 0), 0x9aa3ad)]),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    st.position.set(p.x, gy, p.z); st.rotation.y = h; st.castShadow = true; scene.add(st);
    const starter = makePeople([{ p: new THREE.Vector3(p.x, gy + 1.28, p.z), yaw: h - Math.PI / 2, shirt: 0xf2f2f2 }], r, { pose: "arms", cast: true });
    scene.add(starter);
    const bt = canvasTex(renderer, 128, 128, (c, w, hh) => { c.fillStyle = "#f4f4f4"; c.fillRect(0, 0, w, hh); c.fillStyle = "#111"; c.font = "900 64px Arial"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText("30", w / 2, hh / 2); }, { repeat: false });
    const board = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.55), new THREE.MeshStandardMaterial({ map: bt, side: THREE.DoubleSide, roughness: 0.7 }));
    board.position.set(p.x, gy + 3.05, p.z); board.rotation.y = h - Math.PI / 2; board.translateX(0.3); scene.add(board);
  }

  // ---------------------------------------------------------------- finish: chequered line, gantry with banner, timing tower
  const gS = SP ? 0.5 : 14, gh = TG.headingAt(gS), ghw = TG.hwAt(gS) + 2.6, gy = TG.zAt(gS);
  {
    const checker = canvasTex(renderer, 512, 32, (g) => { for (let x = 0; x < 64; x++) for (let y = 0; y < 4; y++) { g.fillStyle = (x + y) % 2 ? "#151515" : "#f4f4f4"; g.fillRect(x * 8, y * 8, 8, 8); } }, { repeat: false });
    const hw0 = TG.hwAt(gS);
    const line = new THREE.Mesh(new THREE.PlaneGeometry(hw0 * 2, 0.9), new THREE.MeshStandardMaterial({ map: checker, roughness: 0.85, transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
    line.quaternion.copy(flatQ(gh + Math.PI / 2)); line.position.copy(TG.worldAt(gS, 0, gy + 0.04)); line.receiveShadow = true; scene.add(line);
    const truss = trussMaterial(renderer, 0x2a313d), H = 8.2;
    const legs = mergeGeometries([trussGeo(H, 0.6).translate(0, 0, -ghw), trussGeo(H, 0.6).translate(0, 0, ghw), trussGeo(ghw * 2 + 0.6, 0.6).rotateX(Math.PI / 2).translate(0, H, -ghw - 0.3)]);
    const gantry = new THREE.Mesh(legs, truss); gantry.position.copy(TG.worldAt(gS, 0, gy)); gantry.rotation.y = gh; gantry.castShadow = true; scene.add(gantry);
    const banTex = canvasTex(renderer, 2048, 192, (g, w, hh) => {
      g.fillStyle = "#0c1018"; g.fillRect(0, 0, w, hh); g.fillStyle = "#ff2d55"; g.fillRect(0, hh - 16, w, 16); g.fillRect(0, 0, w, 6);
      for (let x = 0; x < 12; x++) for (let y = 0; y < 2; y++) { g.fillStyle = (x + y) % 2 ? "#fff" : "#111"; g.fillRect(14 + x * 14, 40 + y * 14, 14, 14); g.fillRect(w - 182 + x * 14, 40 + y * 14, 14, 14); }
      g.font = "italic 900 118px 'Titillium Web', Arial, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillStyle = "#fff"; g.fillText("PITWALL  MX  NATIONAL", w / 2, 92);
    }, { repeat: false });
    const banM = new THREE.MeshStandardMaterial({ map: banTex, roughness: 0.6, emissive: 0xffffff, emissiveMap: banTex, emissiveIntensity: 0.12 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x1b2130, roughness: 0.5, metalness: 0.5 });
    const ban = new THREE.Mesh(bannerBox(0.3, 2.1, ghw * 2 - 0.4, 0.003, 0.2), banM);
    ban.position.copy(TG.worldAt(gS, 0, gy + H - 0.5)); ban.rotation.y = gh; ban.castShadow = true; scene.add(ban);
    // flagman's platform under the gantry (opposite the pits)
    const fs = -(PL ? PL.sg : -1), fp = TG.worldAt(gS - 2, fs * (TG.hwAt(gS) + 1.4)), fy = Math.max(heightAt(fp.x, fp.z), gy - 0.3);
    const plat = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.2, 1.4).translate(0, 0.6, 0), new THREE.MeshStandardMaterial({ color: 0x2a313d, roughness: 0.6, metalness: 0.4 }));
    plat.position.set(fp.x, fy, fp.z); plat.rotation.y = gh; plat.castShadow = true; scene.add(plat);
    scene.add(makePeople([{ p: new THREE.Vector3(fp.x, fy + 1.2, fp.z), yaw: gh + Math.PI / 2 * -fs, shirt: 0xf4f4f4 }], r, { pose: "arms", cast: true }));
    const chk2 = canvasTex(renderer, 64, 48, (g) => { for (let x = 0; x < 8; x++) for (let y = 0; y < 6; y++) { g.fillStyle = (x + y) % 2 ? "#151515" : "#f4f4f4"; g.fillRect(x * 8, y * 8, 8, 8); } }, { repeat: false });
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.6), new THREE.MeshStandardMaterial({ map: chk2, side: THREE.DoubleSide, roughness: 0.8 }));
    flag.position.set(fp.x, fy + 3.45, fp.z); flag.rotation.y = gh; scene.add(flag);
  }
  // timing tower: a pylon beside the finish (the side away from the pits) with the top 10 by number, lit
  {
    const side = -(PL ? PL.sg : -1), tS = gS + 34, d = side * (TG.hwAt(tS) + 13), p = TG.worldAt(tS, d), gyy = heightAt(p.x, p.z);
    const W = 256, Hc = 1024, c = document.createElement("canvas"); c.width = W; c.height = Hc;
    const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = 4;
    const draw = (rows, lap) => {
      const g = c.getContext("2d"); g.fillStyle = "#05070b"; g.fillRect(0, 0, W, Hc);
      g.fillStyle = "#ff2d55"; g.fillRect(0, 0, W, 96); g.fillStyle = "#fff"; g.font = "900 54px Arial"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(lap ? "LAP " + lap : "PITWALL", W / 2, 50);
      for (let i = 0; i < 10; i++) {
        const y = 120 + i * 89; g.fillStyle = i % 2 ? "#0b0f16" : "#111723"; g.fillRect(8, y, W - 16, 82);
        g.fillStyle = "#ffd23f"; g.font = "900 52px Arial"; g.textAlign = "left"; g.fillText(String(i + 1), 22, y + 44);
        const rr = rows[i]; if (!rr) continue;
        g.fillStyle = rr.color || "#fff"; g.fillRect(96, y + 14, 8, 54);
        g.fillStyle = "#fff"; g.textAlign = "right"; g.font = "900 58px Arial"; g.fillText(String(rr.number), W - 24, y + 44);
      }
      tx.needsUpdate = true;
    };
    draw([], 0);
    const grp = new THREE.Group(); grp.position.set(p.x, gyy, p.z);
    const look = TG.worldAt(tS - 30, 0); grp.lookAt(look.x, gyy, look.z);
    const body = new THREE.MeshStandardMaterial({ color: 0x151a22, roughness: 0.5, metalness: 0.5 });
    const pylon = new THREE.Mesh(new THREE.BoxGeometry(2.3, 9.6, 0.7).translate(0, 4.8, 0), body); pylon.castShadow = true; grp.add(pylon);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 8.0), new THREE.MeshBasicMaterial({ map: tx, toneMapped: false })); scr.position.set(0, 5.4, 0.36); grp.add(scr);
    const base = new THREE.Mesh(new THREE.BoxGeometry(3, 0.4, 1.6).translate(0, 0.2, 0), body); grp.add(base);
    scene.add(grp);
    let at = 0;
    (out._tick ||= []).push((time) => {
      if (time - at < 1) return; at = time;
      const MX = window.MX; if (!MX || !MX.ORDER || !MX.EV) return;
      try {
        const R = MX.EV.riders, ord = MX.ORDER.slice(0, 10).map((o) => R[o.idx]).filter(Boolean);
        const lead = MX.ORDER[0]; draw(ord.map((x) => ({ number: x.number, color: x.color })), lead && lead.lap != null ? lead.lap + 1 : 0);
      } catch (e) { /* the app is between phases */ }
    });
    out.timingTower = { canvas: c, tex: tx, group: grp };
  }
  return { dropGates };
}
