// Bikes and riders. Uses viewer/bike/bikeModel.js (SPEC §4) when it exists; otherwise a procedural fallback kit
// with the same interface: make({color, number, name, livery}) -> { root, wheelFront, wheelRear, fork, setSuspension(f, r),
// setLean(x, y), setAirborne(b), setDown(b), lod } (+X forward, +Y up, ground contact at y = 0, wheelbase 1.48 m).
// livery (SPEC §24) = { primary, secondary, accent, plate, number, pattern, kit: { jersey, pants, helmet, gloves } }: the fallback
// kit uses the primary colour, the plate colour and the number (the bike kit in viewer/bike draws all of it).
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export async function loadKit() {
  try {
    const head = await fetch("bike/bikeModel.js", { method: "HEAD", cache: "no-store" });
    if (head.ok) {
      const mod = await import("../bike/bikeModel.js");
      const kit = await mod.loadBikeKit(THREE);
      if (kit && kit.make) return { ...kit, external: true };
    }
  } catch (e) { console.warn("bikeModel.js failed, using the fallback bikes", e); }
  return fallbackKit();
}

// ------------------------------------------------------------------ procedural fallback
const V = (x, y, z = 0) => new THREE.Vector3(x, y, z);
function tube(a, b, r, seg = 8) {   // cylinder from a to b
  const v = new THREE.Vector3().subVectors(b, a), len = v.length();
  const g = new THREE.CylinderGeometry(r, r, len, seg, 1);
  const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), v.clone().normalize());
  g.applyQuaternion(q); const m = a.clone().addScaledVector(v, 0.5); g.translate(m.x, m.y, m.z);
  return g;
}
function box(w, h, d, x, y, z, rz = 0, ry = 0, rx = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, "YZX")));
  g.translate(x, y, z); return g;
}
function rbox(w, h, d, x, y, z, rz = 0, r = 0.04) {   // a softer box: a scaled sphere-ish blob for plastics and pads
  const g = new THREE.SphereGeometry(0.5, 12, 8); g.scale(w, h, d);
  const b = new THREE.BoxGeometry(w - r * 2, h, d - r * 2);
  const m = mergeGeometries([g.toNonIndexed(), b.toNonIndexed()]);
  m.applyMatrix4(new THREE.Matrix4().makeRotationZ(rz)); m.translate(x, y, z); return m;
}
function sphere(r, x, y, z, sx = 1, sy = 1, sz = 1, seg = 14) { const g = new THREE.SphereGeometry(r, seg, Math.round(seg * 0.7)); g.scale(sx, sy, sz); g.translate(x, y, z); return g; }

// a part list -> one geometry with vertex colours; colour "team" / "team2" (darker) / "team3" (lighter) per rider
function bake(parts, team) {
  const tc = new THREE.Color(team), t2 = tc.clone().multiplyScalar(0.55), t3 = tc.clone().lerp(new THREE.Color(1, 1, 1), 0.55);
  const gs = parts.map(([g, c]) => {
    const n = g.index ? g.toNonIndexed() : g.clone();
    const col = c === "team" ? tc : c === "team2" ? t2 : c === "team3" ? t3 : new THREE.Color(c);
    const arr = new Float32Array(n.attributes.position.count * 3);
    for (let i = 0; i < arr.length; i += 3) { arr[i] = col.r; arr[i + 1] = col.g; arr[i + 2] = col.b; }
    n.setAttribute("color", new THREE.BufferAttribute(arr, 3));
    for (const k of Object.keys(n.attributes)) if (!["position", "normal", "color"].includes(k)) n.deleteAttribute(k);
    return n;
  });
  return mergeGeometries(gs);
}

function fallbackKit() {
  const paint = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.36, metalness: 0.0, clearcoat: 1, clearcoatRoughness: 0.12 });
  const matte = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.45 });
  const cloth = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 });
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.92 });
  const DARK = 0x1a1b1f, ALU = 0xb9c0c9, GOLD = 0xd6a23e, BLACK = 0x0d0d0f, WHITE = 0xf1f1f1;

  // --- static templates (positions only); colours baked per rider
  const HEAD = V(0.43, 1.0), RAKE = Math.atan2(0.32, 0.63);           // steering head and rake (27°)
  const chassisPaint = [
    [rbox(0.52, 0.2, 0.3, 0.14, 0.97, 0, -0.1), "team"],                            // tank
    [rbox(0.34, 0.36, 0.08, 0.33, 0.86, 0.17, -0.55), "team"], [rbox(0.34, 0.36, 0.08, 0.33, 0.86, -0.17, -0.55), "team"],   // shrouds
    [rbox(0.62, 0.05, 0.22, -0.84, 1.09, 0, 0.22), "team"],                        // rear fender
    [rbox(0.36, 0.22, 0.05, -0.47, 0.92, 0.155, 0.05), WHITE], [rbox(0.36, 0.22, 0.05, -0.47, 0.92, -0.155, 0.05), WHITE],   // side plates
    [rbox(0.2, 0.12, 0.06, -0.05, 0.38, 0.13, 0), "team3"], [rbox(0.2, 0.12, 0.06, -0.05, 0.38, -0.13, 0), "team3"],          // engine covers
  ];
  const chassisMatte = [
    [rbox(0.72, 0.08, 0.25, -0.33, 1.06, 0, 0.04), BLACK],                          // seat
    [tube(HEAD, V(0.16, 0.42), 0.028), ALU], [tube(HEAD, V(-0.18, 0.86, 0.06), 0.03), ALU], [tube(HEAD, V(-0.18, 0.86, -0.06), 0.03), ALU],
    [tube(V(-0.18, 0.86, 0.06), V(-0.12, 0.47, 0.06), 0.03), ALU], [tube(V(-0.18, 0.86, -0.06), V(-0.12, 0.47, -0.06), 0.03), ALU],
    [tube(V(-0.18, 0.88, 0.07), V(-0.7, 1.0, 0.07), 0.016), ALU], [tube(V(-0.18, 0.88, -0.07), V(-0.7, 1.0, -0.07), 0.016), ALU],  // subframe
    [box(0.4, 0.34, 0.24, 0.04, 0.55, 0, 0.05), 0x2b2e34], [box(0.18, 0.2, 0.18, 0.13, 0.78, 0, -0.35), 0x3a3e46],               // engine, head
    [rbox(0.22, 0.3, 0.05, 0.31, 0.79, 0.12, -0.5, 0.02), 0x2a2d33], [rbox(0.22, 0.3, 0.05, 0.31, 0.79, -0.12, -0.5, 0.02), 0x2a2d33],  // radiators
    [tube(V(0.27, 0.74, 0.08), V(0.33, 0.52, 0.16), 0.025), 0x8f7d6a], [tube(V(0.33, 0.52, 0.16), V(-0.05, 0.62, 0.18), 0.025), 0x8f7d6a],
    [tube(V(-0.05, 0.62, 0.18), V(-0.38, 0.85, 0.17), 0.03), 0x8f7d6a], [tube(V(-0.38, 0.87, 0.17), V(-0.78, 1.0, 0.16), 0.055, 12), ALU],   // exhaust
    [tube(V(-0.14, 0.86), V(-0.27, 0.55), 0.035), GOLD], [tube(V(-0.14, 0.86), V(-0.27, 0.55), 0.05, 10), 0xd04020],                       // shock + spring
    [tube(V(-0.02, 0.42, 0.24), V(-0.02, 0.42, 0.13), 0.022), ALU], [tube(V(-0.02, 0.42, -0.24), V(-0.02, 0.42, -0.13), 0.022), ALU],  // pegs
  ];
  // front assembly, built in the steering pivot's frame (local Y = steering axis, origin at the steering head)
  const FORKLEN = 0.707;
  const frontPaint = [[rbox(0.62, 0.04, 0.17, 0.2, -0.32, 0, -0.18), "team"], [rbox(0.08, 0.3, 0.3, 0.1, 0.12, 0, -0.35), WHITE]];   // fender, number plate
  const frontMatte = [
    [box(0.08, 0.05, 0.3, 0, 0.02, 0), ALU], [box(0.08, 0.05, 0.3, 0, -0.14, 0), ALU],          // triple clamps
    [tube(V(0, 0.06, 0.1), V(0, -0.42, 0.1), 0.026), GOLD], [tube(V(0, 0.06, -0.1), V(0, -0.42, -0.1), 0.026), GOLD],   // upper tubes
    [tube(V(0, 0.2, -0.38), V(0, 0.2, 0.38), 0.012), BLACK], [box(0.04, 0.16, 0.05, 0, 0.1, 0), ALU],      // bars
    [tube(V(0, 0.2, 0.3), V(0, 0.2, 0.4), 0.02), BLACK], [tube(V(0, 0.2, -0.3), V(0, 0.2, -0.4), 0.02), BLACK],
  ];
  const lowerMatte = [[tube(V(0, -0.3, 0.1), V(0, -FORKLEN + 0.02, 0.1), 0.033), 0x2b2b30], [tube(V(0, -0.3, -0.1), V(0, -FORKLEN + 0.02, -0.1), 0.033), 0x2b2b30]];
  function wheelGeo(r) {   // tyre (with knobs), rim, hub, spokes, disc
    const tyre = new THREE.TorusGeometry(r - 0.065, 0.068, 10, 36);
    const knobs = []; for (let k = 0; k < 40; k++) { const a = (k / 40) * Math.PI * 2; for (const z of [-0.035, 0.035]) knobs.push(box(0.03, 0.025, 0.03, Math.cos(a + (z > 0 ? 0.08 : 0)) * (r - 0.003), Math.sin(a + (z > 0 ? 0.08 : 0)) * (r - 0.003), z, a + Math.PI / 2)); }
    const tyreG = mergeGeometries([tyre.toNonIndexed(), ...knobs.map((g) => g.toNonIndexed())]);
    const parts = [[new THREE.TorusGeometry(r - 0.13, 0.016, 6, 36), BLACK], [new THREE.CylinderGeometry(0.045, 0.045, 0.16, 12).rotateX(Math.PI / 2), ALU],
      [new THREE.CylinderGeometry(0.11, 0.11, 0.008, 20).rotateX(Math.PI / 2).translate(0, 0, 0.065), 0x9aa1aa]];
    for (let k = 0; k < 16; k++) { const a = (k / 16) * Math.PI * 2, z = k % 2 ? 0.05 : -0.05; parts.push([tube(V(Math.cos(a) * 0.04, Math.sin(a) * 0.04, z), V(Math.cos(a + 0.3) * (r - 0.14), Math.sin(a + 0.3) * (r - 0.14), z * 0.3), 0.003, 3), ALU]); }
    return { tyreG, rimParts: parts };
  }
  const WF = wheelGeo(0.37), WR = wheelGeo(0.36);
  const rimF = bake(WF.rimParts, 0), rimR = bake(WR.rimParts, 0);
  const swingMatte = [[tube(V(0, 0, 0.08), V(-0.62, -0.12, 0.08), 0.03), ALU], [tube(V(0, 0, -0.08), V(-0.62, -0.12, -0.08), 0.03), ALU], [box(0.5, 0.05, 0.02, -0.3, -0.05, 0.12, -0.19), BLACK]];
  // rider in the attack position (seated-forward), in bike coordinates
  function riderParts() {
    const P = [];
    for (const s of [1, -1]) {
      const z = 0.17 * s;
      P.push([tube(V(-0.25, 1.14, z * 0.75), V(0.12, 0.98, z * 1.05), 0.075), "pants"]);   // thigh
      P.push([tube(V(0.12, 0.98, z * 1.05), V(-0.02, 0.58, z * 1.25), 0.062), "pants"]);   // shin
      P.push([box(0.28, 0.2, 0.11, 0.0, 0.5, z * 1.3, 0.25), WHITE]);                       // boot
      P.push([box(0.2, 0.06, 0.12, 0.05, 0.43, z * 1.3, 0), 0x22252b]);
      P.push([tube(V(0.02, 1.55, z * 1.15), V(0.23, 1.33, z * 1.6), 0.052), "team"]);      // upper arm
      P.push([tube(V(0.23, 1.33, z * 1.6), V(0.36, 1.18, z * 2.1), 0.045), "team"]);       // forearm
      P.push([sphere(0.045, 0.37, 1.17, z * 2.15), 0x202228]);                              // glove
    }
    P.push([tube(V(-0.2, 1.17), V(0.05, 1.55), 0.15, 12), "team"]);                       // torso
    P.push([sphere(0.16, -0.2, 1.16, 0, 1.1, 0.8, 1.2), "pants"]);                         // hips
    P.push([rbox(0.24, 0.3, 0.33, 0.06, 1.42, 0, -0.75), "team2"]);                         // chest protector / jersey front
    P.push([tube(V(0.05, 1.55), V(0.12, 1.66), 0.06), 0x202228]);                           // neck brace
    return P;
  }
  const riderKitT = riderParts();
  const helmetT = [[sphere(0.155, 0.2, 1.8, 0, 1.12, 1, 0.95, 16), "team"], [box(0.24, 0.025, 0.2, 0.35, 1.9, 0, -0.32), "team3"],
    [rbox(0.16, 0.1, 0.12, 0.36, 1.72, 0, -0.4), "team"]];
  const goggleT = [[box(0.04, 0.07, 0.2, 0.33, 1.81, 0), 0x0b0c10], [box(0.01, 0.075, 0.24, 0.3, 1.81, 0), 0xff9f1a]];
  // far LOD: a handful of boxes, one draw call
  function farParts() {
    return [[box(1.0, 0.25, 0.3, -0.05, 0.95, 0, -0.05), "team"], [box(0.45, 0.35, 0.25, 0.05, 0.6, 0), DARK], [tube(HEAD, V(0.74, 0.37), 0.04, 5), GOLD],
      [new THREE.CylinderGeometry(0.37, 0.37, 0.12, 12).rotateX(Math.PI / 2).translate(0.74, 0.37, 0), 0x151515], [new THREE.CylinderGeometry(0.36, 0.36, 0.14, 12).rotateX(Math.PI / 2).translate(-0.74, 0.36, 0), 0x151515],
      [tube(V(-0.2, 1.17), V(0.05, 1.55), 0.16, 6), "team"], [sphere(0.17, 0.2, 1.8, 0, 1.1, 1, 1, 6), "team"],
      [tube(V(-0.25, 1.14, 0.15), V(0.0, 0.55, 0.2), 0.08, 5), 0x2a2d35], [tube(V(-0.25, 1.14, -0.15), V(0.0, 0.55, -0.2), 0.08, 5), 0x2a2d35],
      [tube(V(0.02, 1.55, 0.2), V(0.36, 1.18, 0.35), 0.05, 5), "team"], [tube(V(0.02, 1.55, -0.2), V(0.36, 1.18, -0.35), 0.05, 5), "team"]];
  }
  // the rider lying in the dirt after a crash (root coordinates, beside the bike)
  function fallenParts() {
    const P = [[tube(V(1.1, 0.16, 0.9), V(1.6, 0.18, 1.1), 0.15, 10), "team"], [sphere(0.16, 1.82, 0.18, 1.2, 1.1, 1, 1), "team"],
      [tube(V(1.1, 0.12, 1.0), V(0.4, 0.1, 1.25), 0.075), "pants"], [tube(V(1.1, 0.12, 0.8), V(0.45, 0.1, 0.65), 0.075), "pants"],
      [tube(V(1.5, 0.12, 0.95), V(1.6, 0.1, 0.5), 0.05), "team"], [tube(V(1.5, 0.12, 1.25), V(1.9, 0.1, 1.55), 0.05), "team"]];
    return P;
  }
  function plateTex(number, color, plate = "#f4f4f4") {
    const c = document.createElement("canvas"); c.width = 128; c.height = 128; const g = c.getContext("2d");
    g.fillStyle = plate; g.fillRect(0, 0, 128, 128); g.fillStyle = color; g.fillRect(0, 0, 128, 14);
    g.fillStyle = "#111"; g.font = `900 ${String(number).length > 2 ? 62 : 82}px 'Titillium Web', Arial, sans-serif`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(String(number), 64, 72);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }

  function make({ color, number, name, livery }) {
    if (livery) { color = livery.primary || color; if (livery.number != null) number = livery.number; }
    const pantsCol = new THREE.Color(color).multiplyScalar(0.35).getHex();
    const sub = (P) => P.map(([g, c]) => [g, c === "pants" ? pantsCol : c]);
    const root = new THREE.Group(); root.name = "rig:" + name;
    const body = new THREE.Group(); root.add(body);            // laid down by setDown
    const lod = new THREE.LOD(); body.add(lod);
    const near = new THREE.Group(), chassis = new THREE.Group(); near.add(chassis);
    const mesh = (g, m, cast = true) => { const o = new THREE.Mesh(g, m); o.castShadow = cast; o.receiveShadow = true; return o; };
    chassis.add(mesh(bake(chassisPaint, color), paint), mesh(bake(chassisMatte, color), matte));
    const plMat = new THREE.MeshStandardMaterial({ map: plateTex(number, color, livery && livery.plate), roughness: 0.5 });
    for (const s of [1, -1]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.19), plMat); p.position.set(-0.47, 0.93, s * 0.183); p.rotation.y = s > 0 ? 0 : Math.PI; p.rotation.z = 0.05 * s; chassis.add(p); }
    // front: steering pivot at the head, tilted back by the rake; lowers slide along it; wheel at the bottom
    const steerTilt = new THREE.Group(); steerTilt.position.copy(HEAD); steerTilt.rotation.z = RAKE; chassis.add(steerTilt);
    const steer = new THREE.Group(); steerTilt.add(steer);
    steer.add(mesh(bake(frontPaint, color), paint), mesh(bake(frontMatte, color), matte));
    const fp = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.24), plMat); fp.position.set(0.145, 0.12, 0); fp.rotation.set(0, Math.PI / 2, -0.35 + RAKE * 0); steer.add(fp);
    const fork = new THREE.Group(); steer.add(fork);
    fork.add(mesh(bake(lowerMatte, color), matte));
    const wheelFront = new THREE.Group(); wheelFront.position.set(0, -FORKLEN, 0); wheelFront.rotation.z = -RAKE; fork.add(wheelFront);
    wheelFront.add(mesh(WF.tyreG, tyreMat), mesh(rimF, matte, false));
    // rear: swingarm pivot, wheel at the end
    const swing = new THREE.Group(); swing.position.set(-0.12, 0.48, 0); chassis.add(swing);
    swing.add(mesh(bake(swingMatte, color), matte));
    const wheelRear = new THREE.Group(); wheelRear.position.set(-0.62, -0.12, 0); swing.add(wheelRear);
    wheelRear.add(mesh(WR.tyreG, tyreMat), mesh(rimR, matte, false));
    // rider
    const rider = new THREE.Group(); chassis.add(rider);
    rider.add(mesh(bake(sub(riderKitT), color), cloth), mesh(bake(helmetT, color), paint), mesh(bake(goggleT, color), matte, false));
    lod.addLevel(near, 0);
    const far = mesh(bake(sub(farParts()), color), cloth); lod.addLevel(far, 55);
    const fallen = mesh(bake(sub([...fallenParts(), ...helmetT.slice(0, 1).map(([g, c]) => [g.clone().translate(1.62, -1.62, 1.2), c])]), color), cloth);
    fallen.visible = false; root.add(fallen);
    let down = false, air = false, lx = 0, ly = 0;
    const applyRider = () => {
      rider.position.set(ly * 0.1 + (air ? 0.02 : 0), air ? 0.07 : 0, -lx * 0.13);
      rider.rotation.set(-lx * 0.22, 0, -ly * 0.12 - (air ? 0.05 : 0));
    };
    return {
      root, wheelFront, wheelRear, fork, lod: true,
      setSuspension(f, r) {
        f = Math.min(1, Math.max(0, f)); r = Math.min(1, Math.max(0, r));
        fork.position.y = (f - 0.3) * 0.22;
        swing.rotation.z = (r - 0.3) * 0.32;
        chassis.position.y = -((f + r) / 2 - 0.3) * 0.16;
      },
      setLean(x, y) { lx = Math.max(-1, Math.min(1, x)); ly = Math.max(-1, Math.min(1, y)); applyRider(); },
      setAirborne(b) { if (b !== air) { air = b; applyRider(); } },
      setSteer(a) { steer.rotation.y = a; },
      setDown(b) {
        if (b === down) return; down = b;
        body.rotation.x = b ? -1.42 : 0; body.position.y = b ? 0.32 : 0; body.position.z = 0;
        rider.visible = !b; fallen.visible = b;
      },
    };
  }
  return { make, credits: "Procedural fallback bikes (viewer/js/riders.js)", external: false };
}
