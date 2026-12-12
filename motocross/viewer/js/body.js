// Crashed riders off the bike (SPEC §14/§15): the rider's own body is posed procedurally from the replay's rider-body
// fields (rs, rd, rz, rstate, rpitch, rroll, ryaw). rstate: 0 riding, 1 ejected (airborne), 2 tumbling/sliding,
// 3 lying, 4 walking back, 5 lifting the bike, 6 remounting.
//
// The rider mesh of the bike rig (viewer/bike/bikeModel.js: rig.rider, a skinned CC_Base skeleton) is moved out of the
// bike into a scene-level group while the rider is off, then handed back to the rig on remount. Limbs are placed with
// two-bone IK toward targets in the body's own frame (X = facing, Y = head, Z = right), from a small set of pose
// parameters that blend smoothly from one state to the next (flail in the air, tuck while tumbling, sprawl when lying,
// a walk cycle, bent over lifting the bike, a leg swung over to remount). The body's orientation is a quaternion that
// eases toward the state's target: the sim's tumble spin in the air, a log-roll along the ground while sliding, flat on
// the front or back when lying, upright facing the walking direction. After posing, the body is lifted so no limb is
// under the ground, and when standing the feet are put on it.
import * as THREE from "three";

const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), _w = new THREE.Vector3();
const wpos = (o, v = new THREE.Vector3()) => o.getWorldPosition(v);
function rotateWorld(bone, q) {   // apply world-space rotation q to bone
  bone.getWorldQuaternion(_q2); bone.parent.getWorldQuaternion(_q);
  bone.quaternion.copy(_q.invert().multiply(q).multiply(_q2)); bone.updateMatrixWorld(true);
}
function aim(bone, childNow, target) {
  const p = wpos(bone, _w);
  const from = childNow.clone().sub(p).normalize(), to = target.clone().sub(p).normalize();
  if (from.lengthSq() < 1e-8 || to.lengthSq() < 1e-8) return;
  rotateWorld(bone, new THREE.Quaternion().setFromUnitVectors(from, to));
}
function ik2(b1, b2, b3, target, pole) {
  const a = wpos(b1), b = wpos(b2), c = wpos(b3);
  const l1 = a.distanceTo(b), l2 = b.distanceTo(c);
  const d = target.clone().sub(a), len = THREE.MathUtils.clamp(d.length(), Math.abs(l1 - l2) + 1e-3, (l1 + l2) * 0.999); d.normalize();
  const x = (l1 * l1 - l2 * l2 + len * len) / (2 * len), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  const pd = pole.clone().sub(a); pd.addScaledVector(d, -pd.dot(d)); if (pd.lengthSq() < 1e-8) pd.set(0, 1, 0); pd.normalize();
  const mid = a.clone().addScaledVector(d, x).addScaledVector(pd, h);
  aim(b1, b, mid);
  aim(b2, wpos(b3), a.clone().addScaledVector(d, len));
}
const lerp = (a, b, k) => a + (b - a) * k;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---- pose parameters: bend (forward, rad), lean (sideways), look (head up), arms/legs per side {f, u, s, r}:
// direction in the body frame (forward, up, outward) and reach (fraction of the limb's length)
const P = (bend, arm, leg, extra = {}) => ({ bend, lean: 0, look: 0.5, aL: { ...arm }, aR: { ...arm }, lL: { ...leg }, lR: { ...leg }, ...extra });
const SEATED = P(0.85, { f: 0.85, u: -0.3, s: 0.38, r: 0.86 }, { f: 0.6, u: -0.75, s: 0.16, r: 0.72 });
function copyP(o, p) {
  o.bend = p.bend; o.lean = p.lean; o.look = p.look;
  for (const k of ["aL", "aR", "lL", "lR"]) Object.assign(o[k], p[k]);
  return o;
}
function blendP(o, p, k) {
  o.bend = lerp(o.bend, p.bend, k); o.lean = lerp(o.lean, p.lean, k); o.look = lerp(o.look, p.look, k);
  for (const l of ["aL", "aR", "lL", "lR"]) for (const c of ["f", "u", "s", "r"]) o[l][c] = lerp(o[l][c], p[l][c], k);
}
// target pose for a state at animation time t (s); w = walk phase (rad); prog = 0..1 progress of lifting/remounting
function targetPose(st, t, w, prog, seed, out) {
  const ph = seed * 6.283;
  if (st === 1) {   // thrown: arms and legs out, flailing
    const fl = (k, a) => Math.sin(t * 9 + ph + k) * a;
    copyP(out, P(0.15 + fl(0, 0.2), { f: 0.25, u: 0.55, s: 0.95, r: 0.95 }, { f: 0.25, u: -0.95, s: 0.45, r: 0.88 }));
    out.aL.u += fl(1, 0.45); out.aR.u += fl(2.4, 0.45); out.aL.f += fl(3, 0.3); out.aR.f += fl(4.1, 0.3);
    out.lL.f += fl(5, 0.4); out.lR.f -= fl(5, 0.4);
    out.look = 0.2;
  } else if (st === 2) {   // tumbling: tucked, hands to the head
    copyP(out, P(1.0, { f: 0.65, u: 0.55, s: 0.25, r: 0.58 }, { f: 0.9, u: -0.35, s: 0.18, r: 0.55 }));
    out.lL.f += Math.sin(t * 7 + ph) * 0.15; out.aR.s += Math.sin(t * 6 + ph) * 0.2;
    out.look = 0;
  } else if (st === 3) {   // lying: sprawled, a slow stir now and then
    const stir = Math.max(0, Math.sin(t * 1.3 + ph)) * 0.12;
    copyP(out, P(0.05, { f: 0.12, u: 0.3, s: 0.95, r: 0.98 }, { f: 0.05, u: -1, s: 0.28, r: 0.98 }));
    out.aR.u += stir; out.lL.f += stir * 0.8; out.look = 0.1;
  } else if (st === 4) {   // walking back: a walk cycle, a bit stooped and tired
    const sw = Math.sin(w), lift = 0.07;
    copyP(out, P(0.16, { f: 0, u: -0.95, s: 0.14, r: 0.97 }, { f: 0, u: -1, s: 0.07, r: 0.985 }));
    out.lL.f = 0.32 * sw; out.lR.f = -0.32 * sw;
    out.lL.r -= lift * Math.max(0, Math.cos(w)); out.lR.r -= lift * Math.max(0, -Math.cos(w));
    out.aL.f = -0.32 * sw; out.aR.f = 0.32 * sw;
    out.look = 0.25;
  } else if (st === 5) {   // lifting the bike: bent over, hands down on the bars, legs braced; straightens as it comes up
    copyP(out, P(lerp(1.25, 0.55, prog), { f: 0.85, u: lerp(-0.85, -0.5, prog), s: 0.3, r: 0.95 }, { f: 0.22, u: -1, s: 0.26, r: lerp(0.84, 0.95, prog) }));
    out.lL.f = 0.4; out.lR.f = -0.12;
    out.look = 0.6;
  } else if (st === 6) {   // remounting: right leg swings over the seat, then seated
    const k = clamp(prog * 1.6, 0, 1), up = Math.sin(Math.PI * clamp(prog * 1.4, 0, 1));
    copyP(out, P(lerp(0.4, 0.8, k), { f: 0.85, u: -0.35, s: 0.36, r: 0.88 }, { f: 0.1, u: -1, s: 0.1, r: 0.96 }));
    out.lR.s = 0.1 + 0.9 * up; out.lR.u = -1 + 0.8 * up; out.lR.f = 0.1 + 0.3 * up;
    blendP(out, SEATED, clamp((prog - 0.55) / 0.45, 0, 1));
  } else copyP(out, SEATED);
  return out;
}

// flat on the ground: head toward `yaw` (world, three.js Y rotation, 0 = +X), rolled `roll` about the head axis
// (0 = face down)
function flatQuat(yaw, roll, out) {
  const head = _v.set(Math.cos(yaw), 0, -Math.sin(yaw));
  const face = new THREE.Vector3(0, -1, 0).applyAxisAngle(head, roll);
  const z = new THREE.Vector3().crossVectors(face, head);
  return out.setFromRotationMatrix(new THREE.Matrix4().makeBasis(face, head, z));
}

export function makeBodies({ scene, rigs, groundAt }) {
  const bodies = rigs.map((rig) => setup(rig));
  function setup(rig) {
    const rider = rig.rider;
    if (!rider || !rig.chassis) return null;
    const bonesAll = []; rider.traverse((o) => { if (o.isBone) bonesAll.push(o); });
    const B = (p) => bonesAll.find((b) => b.name.includes(p));
    const hipB = B("CC_Base_Hip");
    if (!hipB) return null;
    // rest pose: setDown(true) puts every bone back to its rest rotation (bikeModel pose()), snapshot it, then ride again
    rig.setDown(true);
    const rest = bonesAll.map((b) => b.quaternion.clone());
    rider.updateMatrixWorld(true);
    const hipRest = rider.worldToLocal(hipB.getWorldPosition(new THREE.Vector3()));
    rig.setDown(false);
    const bones = {
      hip: hipB, waist: B("CC_Base_Waist"), sp1: B("CC_Base_Spine01"), sp2: B("CC_Base_Spine02"), neck: B("CC_Base_NeckTwist01"), head: B("CC_Base_Head"),
      L: { up: B("CC_Base_L_Upperarm"), fo: B("CC_Base_L_Forearm"), ha: B("CC_Base_L_Hand"), th: B("CC_Base_L_Thigh"), ca: B("CC_Base_L_Calf"), ft: B("CC_Base_L_Foot"), to: B("CC_Base_L_ToeBase") },
      R: { up: B("CC_Base_R_Upperarm"), fo: B("CC_Base_R_Forearm"), ha: B("CC_Base_R_Hand"), th: B("CC_Base_R_Thigh"), ca: B("CC_Base_R_Calf"), ft: B("CC_Base_R_Foot"), to: B("CC_Base_R_ToeBase") },
    };
    for (const s of ["L", "R"]) for (const k of ["up", "fo", "ha", "th", "ca", "ft"]) if (!bones[s][k]) return null;
    const group = new THREE.Group(); group.name = "riderBody:" + (rig.name || ""); group.visible = false; scene.add(group);
    const inner = new THREE.Group(); group.add(inner);   // vertical ground fix-up
    // limb lengths (rest)
    const len = (a, b, c) => wpos(a).distanceTo(wpos(b)) + wpos(b).distanceTo(wpos(c));
    rider.updateMatrixWorld(true);
    const armLen = len(bones.L.up, bones.L.fo, bones.L.ha), legLen = len(bones.L.th, bones.L.ca, bones.L.ft);
    const low = [bones.head, bones.L.ha, bones.R.ha, bones.L.ft, bones.R.ft, bones.L.to, bones.R.to, bones.hip, bones.sp2, bones.L.ca, bones.R.ca, bones.L.fo, bones.R.fo].filter(Boolean);
    const feet = [bones.L.ft, bones.R.ft, bones.L.to, bones.R.to].filter(Boolean);
    return { rig, rider, bonesAll, rest, hipRest, bones, group, inner, armLen, legLen, low, feet,
      off: false, st: 0, stT: 0, q: new THREE.Quaternion(), pos: new THREE.Vector3(), lift: 0, walk: 0, lastPos: new THREE.Vector3(),
      pose: copyP(P(0, {}, {}), SEATED), tmpPose: P(0, {}, {}), lieRoll: 0, seed: Math.random(), prog: 0 };
  }
  function detach(b) {
    if (b.off) return;
    b.off = true; b.group.visible = true;
    b.inner.add(b.rider);
    b.rider.rotation.set(0, 0, 0); b.rider.position.copy(b.hipRest).negate();
  }
  function attach(b) {
    if (!b.off) return;
    b.off = false; b.group.visible = false;
    const rig = b.rig;
    rig.chassis.add(b.rider);   // bikeModel's pose() moves it back onto its seat mount and re-poses it
    rig.setAirborne(true); rig.setAirborne(false);
  }
  function applyPose(b) {
    const { bones, pose } = b;
    for (let i = 0; i < b.bonesAll.length; i++) b.bonesAll[i].quaternion.copy(b.rest[i]);
    b.group.updateMatrixWorld(true);
    const toW = (x, y, z) => new THREE.Vector3(x, y, z).transformDirection(b.group.matrixWorld);
    const X = toW(1, 0, 0), Y = toW(0, 1, 0), Z = toW(0, 0, 1);
    const sp = [[bones.waist, 0.3], [bones.sp1, 0.35], [bones.sp2, 0.35]];
    for (const [bn, k] of sp) if (bn) {
      rotateWorld(bn, new THREE.Quaternion().setFromAxisAngle(Z, -pose.bend * k));
      if (pose.lean) rotateWorld(bn, new THREE.Quaternion().setFromAxisAngle(X, pose.lean * k));
    }
    if (bones.neck) rotateWorld(bones.neck, new THREE.Quaternion().setFromAxisAngle(Z, pose.bend * 0.45 * pose.look));
    if (bones.head) rotateWorld(bones.head, new THREE.Quaternion().setFromAxisAngle(Z, pose.bend * 0.3 * pose.look));
    for (const [s, side] of [["L", -1], ["R", 1]]) {
      const bb = bones[s], a = pose["a" + s], l = pose["l" + s];
      const sh = wpos(bb.up);
      const dA = new THREE.Vector3().addScaledVector(X, a.f).addScaledVector(Y, a.u).addScaledVector(Z, side * a.s).normalize();
      const tA = sh.clone().addScaledVector(dA, b.armLen * a.r);
      const poleA = sh.clone().addScaledVector(X, -0.35).addScaledVector(Y, -0.25).addScaledVector(Z, side * 0.6);
      ik2(bb.up, bb.fo, bb.ha, tA, poleA);
      const hp = wpos(bb.th);
      const dL = new THREE.Vector3().addScaledVector(X, l.f).addScaledVector(Y, l.u).addScaledVector(Z, side * l.s).normalize();
      const tL = hp.clone().addScaledVector(dL, b.legLen * l.r);
      const poleL = hp.clone().addScaledVector(X, 1).addScaledVector(Z, side * 0.15);
      ik2(bb.th, bb.ca, bb.ft, tL, poleL);
      if (bb.to) aim(bb.ft, wpos(bb.to), wpos(bb.ft).addScaledVector(X, 0.15).addScaledVector(Y, -0.06));
    }
  }
  // o: the sample (rs, rd, rz, rstate, rpitch, rroll, ryaw + the bike's s, d, yawW ...); TG; dt (s of replay time,
  // 0 when paused); snap: no easing (after a seek)
  function update(i, o, TG, dt, snap) {
    const b = bodies[i]; if (!b) return false;
    const st = Math.round(o.rstate || 0);
    if (st <= 0) { if (b.off) attach(b); b.st = 0; return false; }
    let fresh = false;
    if (!b.off) { detach(b); fresh = true; copyP(b.pose, SEATED); b.lift = 0; }
    if (st !== b.st) { b.stT = 0; if (st === 3) b.lieRoll = Math.round((o.rroll || 0) / Math.PI) * Math.PI; }
    b.st = st; b.stT += dt;
    const kq = (rate) => (snap ? 1 : 1 - Math.exp(-rate * Math.max(dt, 0)));
    // ---- where: the body's reference point (hip height in the air; the sim puts it on the ground otherwise)
    const head = TG.headingAt(o.rs);
    TG.worldAt(o.rs, o.rd, 0, _v);
    const gy = groundAt(o.rs, o.rd, _v.x, _v.z);
    const want = _v.clone(); want.y = Math.max(o.rz, gy);
    // progress of lifting (the bike's roll back to upright) and remounting (rz climbs 0.6 m onto the bike)
    if (st === 5) b.prog = clamp(1 - Math.abs(o.roll || 0) / 1.4, 0, 1);
    else if (st === 6) b.prog = clamp((o.rz - gy) / 0.6, 0, 1);
    else b.prog = 0;
    if (st === 6) {   // climbing on: toward the seat over the bike
      const by = TG.headingAt(o.s) + (o.yaw || 0), seat = TG.worldAt(o.s, o.d, 0, new THREE.Vector3());
      seat.y = groundAt(o.s, o.d, seat.x, seat.z);
      const k = b.prog; want.lerp(seat, 0.5 + 0.5 * k); want.y = seat.y + 0.2 + 0.85 * k;
      want.x -= Math.cos(by) * 0.2 * k; want.z += Math.sin(by) * 0.2 * k;
    }
    if (snap || fresh) { b.pos.copy(want); b.lastPos.copy(want); }
    else b.pos.lerp(want, kq(st <= 2 ? 30 : 10));
    // walk phase from the distance walked
    const moved = Math.hypot(b.pos.x - b.lastPos.x, b.pos.z - b.lastPos.z); b.lastPos.copy(b.pos);
    if (st === 4) b.walk += moved / 0.62 * Math.PI;
    // ---- orientation
    const qT = new THREE.Quaternion();
    const yawW = head + (o.ryaw || 0);
    const hgt = o.rz - gy;
    if (st === 1 || st === 2) {
      const qs = new THREE.Quaternion().setFromEuler(new THREE.Euler(-(o.rroll || 0), yawW, o.rpitch || 0, "YZX"));
      if (st === 2 || hgt < 0.9) {   // on the ground: log-roll along it, head first
        const qf = flatQuat(yawW, o.rroll || 0, new THREE.Quaternion());
        qs.slerp(qf, clamp(1 - hgt / 0.9, 0, 1) * (st === 2 ? 1 : 0.6));
      }
      qT.copy(qs);
    } else if (st === 3) flatQuat(yawW, b.lieRoll, qT);
    else {
      let fy = yawW;
      if (st === 6) fy = TG.headingAt(o.s) + (o.yaw || 0);
      qT.setFromEuler(new THREE.Euler(0, fy, 0, "YZX"));
    }
    if (snap || fresh) b.q.copy(qT); else b.q.slerp(qT, kq(st <= 2 ? 22 : st === 3 ? 5 : 7));
    // ---- pose
    targetPose(st, b.stT + (b.seed * 10), b.walk, b.prog, b.seed, b.tmpPose);
    if (snap) copyP(b.pose, b.tmpPose); else blendP(b.pose, b.tmpPose, kq(st === 1 ? 7 : st === 2 ? 8 : 4));
    b.group.position.copy(b.pos); b.group.quaternion.copy(b.q);
    b.inner.position.set(0, 0, 0);
    b.group.updateMatrixWorld(true);
    applyPose(b);
    // ---- ground: nothing under it; standing states put the feet on it
    let mn = Infinity; for (const bn of b.low) mn = Math.min(mn, wpos(bn, _w).y);
    let mf = Infinity; for (const bn of b.feet) mf = Math.min(mf, wpos(bn, _w).y);
    const margin = 0.09;
    let lift = Math.max(0, gy + margin - mn);
    if (st >= 4 && st <= 5) lift = gy + 0.06 - mf;
    if (st === 6) lift = Math.max(lift, 0);
    b.lift = snap ? lift : b.lift + (lift - b.lift) * kq(14);
    if (b.lift < lift - 0.25) b.lift = lift - 0.25;   // never sink far
    // world up -> inner (body-local) vector
    const up = _w.set(0, b.lift, 0).applyQuaternion(_q.copy(b.q).invert());
    b.inner.position.copy(up);
    b.group.updateMatrixWorld(true);
    return true;
  }
  // world position of the body's hip (for cameras and tags)
  function hipOf(i, out) { const b = bodies[i]; if (!b || !b.off) return null; return wpos(b.bones.hip, out); }
  function isOff(i) { const b = bodies[i]; return !!(b && b.off); }
  return { update, hipOf, isOff, ok: bodies.some(Boolean), bodies };
}
