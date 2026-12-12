// Onboard camera cockpit: what the rider sees over the bars. A small first-person rig parented to the followed bike's
// chassis (so it leans, pitches and bounces with the suspension exactly like the bike): handlebar with crossbar pad,
// grips, clutch and brake levers, perches, master cylinder, top clamp and fork tops, the back of the front number
// plate, front fender, tank top and shrouds in the team colour, and the rider's gloved hands wrapped on the grips with
// the forearms running back to the elbows. Bars, levers and hands turn with the steering (about the steering axis,
// rake ~24 deg). While it is shown the bike's own body (static bars, plates) and the rider mesh are hidden.
// Frame: bikeModel.js chassis, +X forward, +Y up, +Z rider's right, metres.
import * as THREE from "three";

const AX = new THREE.Vector3(-0.4016, 0.9158, 0).normalize();   // fork axis (points up and back)
const PIVOT = new THREE.Vector3(0.405, 1.09, 0);                   // on the steering axis at the top clamp
const GRIP = 0.315;                                                // grip centre |z|

function tubeAlong(pts, r, seg = 40, radial = 10) {
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), seg, r, radial, false);
}
function cyl(a, b, r0, r1 = r0, seg = 14) {
  const v = new THREE.Vector3().subVectors(b, a), g = new THREE.CylinderGeometry(r1, r0, v.length(), seg, 1);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.clone().normalize()));
  const m = a.clone().addScaledVector(v, 0.5); g.translate(m.x, m.y, m.z); return g;
}
function rbox(w, h, d, r = 0.01) {   // rounded box
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r); s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h); s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  const g = new THREE.ExtrudeGeometry(s, { depth: d - 2 * r, bevelEnabled: true, bevelThickness: r, bevelSize: r * 0.6, bevelSegments: 3, curveSegments: 4 });
  g.translate(0, 0, -(d - 2 * r) / 2); return g;
}
const V = (x, y, z) => new THREE.Vector3(x, y, z);

export function makeCockpit({ color = "#e10600" } = {}) {
  const team = new THREE.Color(color);
  const M = {
    team: new THREE.MeshPhysicalMaterial({ color: team, roughness: 0.38, clearcoat: 0.8, clearcoatRoughness: 0.2 }),
    white: new THREE.MeshPhysicalMaterial({ color: 0xf0f0ec, roughness: 0.42, clearcoat: 0.6 }),
    alu: new THREE.MeshStandardMaterial({ color: 0xb8bec6, roughness: 0.32, metalness: 0.85 }),
    anod: new THREE.MeshStandardMaterial({ color: 0x23252a, roughness: 0.4, metalness: 0.6 }),
    gold: new THREE.MeshStandardMaterial({ color: 0xc89b3c, roughness: 0.3, metalness: 0.8 }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.95 }),
    pad: new THREE.MeshStandardMaterial({ color: team.clone().multiplyScalar(0.6), roughness: 0.85 }),
    glove: new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.8 }),
    gloveTop: new THREE.MeshStandardMaterial({ color: team.clone().lerp(new THREE.Color(0.02, 0.02, 0.025), 0.45), roughness: 0.75 }),
    sleeve: new THREE.MeshStandardMaterial({ color: team.clone().multiplyScalar(0.8), roughness: 0.9, side: THREE.DoubleSide }),
    cuff: new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.8 }),
    tyre: new THREE.MeshStandardMaterial({ color: 0x161616, roughness: 0.95 }),
  };
  const root = new THREE.Group(); root.name = "cockpit";
  const add = (parent, g, m) => { const o = new THREE.Mesh(g, m); o.castShadow = false; o.receiveShadow = true; parent.add(o); return o; };

  // ---- chassis-fixed: tank top, shrouds, seat front, radiator tops
  { const tank = add(root, rbox(0.46, 0.09, 0.24, 0.035), M.team); tank.position.set(0.1, 0.99, 0); tank.rotation.z = -0.12; }
  for (const sd of [-1, 1]) {
    const sh = add(root, rbox(0.36, 0.2, 0.05, 0.02), M.team); sh.position.set(0.3, 0.92, sd * 0.175); sh.rotation.set(sd * 0.12, sd * -0.12, -0.5);
    const lv = add(root, rbox(0.2, 0.08, 0.02, 0.008), M.white); lv.position.set(0.33, 0.95, sd * 0.205); lv.rotation.set(sd * 0.14, sd * -0.1, -0.45);
  }
  { const seat = add(root, rbox(0.3, 0.06, 0.22, 0.03), M.rubber); seat.position.set(-0.17, 1.0, 0); seat.rotation.z = 0.04; }

  // ---- steering: everything that turns with the bars
  const steer = new THREE.Group(); steer.position.copy(PIVOT); root.add(steer);
  const S = new THREE.Group(); S.position.copy(PIVOT).negate(); steer.add(S);   // children in chassis coords
  // top clamp, bar mounts, fork tops
  { const tc = add(S, rbox(0.09, 0.03, 0.27, 0.012), M.anod); tc.position.copy(PIVOT).add(V(0, 0.005, 0)); tc.rotation.z = Math.atan2(-AX.x, AX.y); }
  for (const sd of [-1, 1]) {
    const top = PIVOT.clone().add(V(0.0, 0.03, sd * 0.11));
    add(S, cyl(top.clone().addScaledVector(AX, -0.33), top, 0.026, 0.026), M.gold);
    add(S, cyl(top, top.clone().addScaledVector(AX, 0.018), 0.022, 0.018), M.anod);
    const mount = add(S, rbox(0.05, 0.05, 0.045, 0.01), M.anod); mount.position.copy(PIVOT).add(V(-0.012, 0.045, sd * 0.045)); mount.rotation.z = Math.atan2(-AX.x, AX.y);
  }
  // handlebar: low in the clamps, sweeping up and back to the grips
  const barPts = [];
  for (const z of [-0.41, -0.33, -0.2, -0.1, 0, 0.1, 0.2, 0.33, 0.41]) {
    const a = Math.abs(z);
    barPts.push(V(0.398 - 0.21 * Math.max(0, a - 0.05) ** 1.2, 1.155 + 0.24 * Math.max(0, a - 0.08) ** 1.1 - 0.12 * Math.max(0, a - 0.33) ** 2, z));
  }
  add(S, tubeAlong(barPts, 0.0143, 60), M.alu);
  { const pad = add(S, rbox(0.045, 0.045, 0.16, 0.018), M.pad); pad.position.set(0.392, 1.172, 0); pad.rotation.z = -0.2; }
  const barAt = (z) => { const c = new THREE.CatmullRomCurve3(barPts); let best = 0, bd = 9; for (let k = 0; k <= 200; k++) { const p = c.getPoint(k / 200); const d = Math.abs(p.z - z); if (d < bd) { bd = d; best = k / 200; } } return c.getPoint(best); };
  const grips = [];
  for (const sd of [-1, 1]) {
    const g0 = barAt(sd * 0.245), g1 = barAt(sd * 0.405);
    add(S, cyl(g0, g1, 0.0175, 0.0175, 16), M.rubber);
    add(S, cyl(g1, g1.clone().add(V(0, 0, sd * 0.012)), 0.019, 0.016), M.anod);   // bar-end
    grips.push(barAt(sd * GRIP));
    // perch, lever, adjuster; clutch on the left, front brake on the right
    const pc = barAt(sd * 0.215);
    const perch = add(S, rbox(0.045, 0.04, 0.03, 0.008), sd > 0 ? M.anod : M.alu); perch.position.copy(pc).add(V(0.012, 0.004, 0));
    const pivot = pc.clone().add(V(0.035, -0.005, sd * 0.01)), tip = pc.clone().add(V(0.072, -0.045, sd * 0.175));
    add(S, cyl(pivot, pivot.clone().lerp(tip, 0.45).add(V(0.004, 0.004, 0)), 0.0085, 0.0075, 8), M.alu);
    add(S, cyl(pivot.clone().lerp(tip, 0.45).add(V(0.004, 0.004, 0)), tip, 0.0075, 0.006, 8), M.alu);
    add(S, new THREE.SphereGeometry(0.008, 8, 6).translate(tip.x, tip.y, tip.z), M.alu);
    if (sd > 0) {   // master cylinder + reservoir, throttle housing
      const mc = add(S, rbox(0.05, 0.035, 0.05, 0.008), M.anod); mc.position.copy(pc).add(V(0.005, 0.035, -0.035));
      add(S, cyl(barAt(0.235), barAt(0.255), 0.024, 0.024, 14), M.anod);
    } else {
      add(S, cyl(barAt(-0.235), barAt(-0.25), 0.021, 0.021, 12), M.anod);   // hot-start / switch
    }
  }
  // front number plate (seen from behind) and the front fender beyond it
  { const g = new THREE.Group(); g.position.set(0.5, 1.03, 0); g.rotation.z = 0.42; S.add(g);
    const pl = add(g, rbox(0.24, 0.2, 0.012, 0.03), M.team); pl.rotation.y = Math.PI / 2; }
  { const fe = add(S, rbox(0.62, 0.02, 0.15, 0.008), M.white); fe.position.set(0.82, 0.83, 0); fe.rotation.z = -0.12; }
  { const ty = add(S, new THREE.TorusGeometry(0.31, 0.05, 10, 40), M.tyre); ty.position.set(0.75, 0.35, 0); }

  // ---- hands: gloves wrapped on the grips (in the steering group), forearms to fixed elbows (chassis)
  const hands = [];
  for (const [k, sd] of [[0, -1], [1, 1]]) {
    const gp = grips[k], h = new THREE.Group(); h.position.copy(gp); S.add(h);
    const back = add(h, rbox(0.085, 0.026, 0.08, 0.012), M.gloveTop); back.position.set(-0.018, 0.03, 0); back.rotation.z = -0.3;
    const knuckle = add(h, rbox(0.024, 0.02, 0.078, 0.009), M.glove); knuckle.position.set(0.022, 0.026, 0); knuckle.rotation.z = -0.9;
    for (let f = 0; f < 4; f++) {   // fingers around the grip (axis = Z), from the top forward and under
      const z = sd * (-0.033 + f * 0.022) * -1, arc = new THREE.TorusGeometry(0.03, 0.0095 - f * 0.0006, 8, 16, Math.PI * 1.15);
      arc.rotateZ(-Math.PI * 0.62); const fm = add(h, arc, M.glove); fm.position.set(0.002, 0.0, z);
    }
    const thumb = add(h, cyl(V(-0.03, -0.012, -sd * 0.04), V(0.012, -0.026, -sd * 0.05), 0.011, 0.0095, 8), M.glove);
    add(h, cyl(V(-0.055, 0.036, 0), V(-0.095, 0.05, 0), 0.03, 0.034, 14), M.cuff);
    // forearm: sleeve from the wrist (moves with the bars) to the elbow (chassis), rebuilt per frame by orientation
    const arm = add(root, new THREE.CylinderGeometry(0.044, 0.035, 1, 16, 1, true), M.sleeve);
    const wristLocal = V(-0.095, 0.05, 0);
    const elbow = V(-0.02, 1.36, sd * 0.47);
    hands.push({ h, arm, wristLocal, elbow, side: sd, thumb });
  }

  const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0);
  let st = 0;
  function update({ steer: s = 0, lean = 0, brake = 0, throttle = 0 } = {}) {
    st += (s - st) * 0.5;
    steer.setRotationFromAxisAngle(AX, -st);
    root.updateMatrixWorld(true);
    for (const H of hands) {
      // wrist in chassis coords (through the steering), elbow pushed out by lean into the turn
      _a.copy(H.wristLocal); H.h.localToWorld(_a); root.worldToLocal(_a);
      _b.copy(H.elbow); _b.y += 0.02 * Math.sign(lean) * H.side; _b.x += 0.03 * (throttle - brake);
      const d = _b.clone().sub(_a), len = d.length();
      H.arm.position.copy(_a).addScaledVector(d, 0.5);
      H.arm.quaternion.copy(_q.setFromUnitVectors(Y, d.normalize()));
      H.arm.scale.set(1, len, 1);
      // the right hand rolls the throttle a little
      if (H.side > 0) H.h.rotation.z = -0.15 * throttle;
      else H.h.rotation.z = 0;
    }
  }
  update();
  return { root, update, steerGroup: steer };
}
