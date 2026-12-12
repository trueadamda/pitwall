// Low-poly people (spectators, flag marshals, mechanics): one instanced mesh for all of them. Each vertex belongs to a
// part (fixed colour, shirt = instance colour, skin, trousers: per-instance attributes), so a crowd is one draw call.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { TILES } from "./util.js";

const SKINS = [0xe8b896, 0xc68c63, 0x8d5a3b, 0xf1cdb0, 0x5c3a28, 0xd9a57c];
const PANTS = [0x2b3a55, 0x1d2433, 0x3d4a5e, 0x575046, 0x22201d, 0x6b6250, 0x334b6e, 0x7d7f84];
export const SHIRTS = [0xff2d55, 0x3ec1ff, 0xff9f1a, 0x2bd96b, 0xffd23f, 0xf2f2f2, 0x2a3040, 0x1b4f9c, 0x111418, 0x7a2a9a, 0xd0d4dc, 0x9c3b22, 0x0d7a5f, 0xe2e2d8, 0x444b55];

function part(geo, kind, hex = 0xffffff) {
  const g = geo.index ? geo.toNonIndexed() : geo, n = g.attributes.position.count;
  const c = new THREE.Color(hex), col = new Float32Array(n * 3), k = new Float32Array(n).fill(kind);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(col, 3)); g.setAttribute("aPart", new THREE.BufferAttribute(k, 1));
  g.deleteAttribute("uv");
  return g;
}
const box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
// pose: "stand" | "arms" (one arm raised: flag / pit board) | "sit"
const cyl = (rt, rb, h, seg, x, y, z, sz = 1, open = true) => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open).scale(1, 1, sz).translate(x, y, z);
function personGeo(pose) {
  // ~110 triangles: two legs, a tapered torso, arms, head, cap with a peak
  const P = [], sit = pose === "sit";
  if (sit) for (const x of [-0.1, 0.1]) { P.push(part(new THREE.CylinderGeometry(0.075, 0.07, 0.45, 5).rotateX(Math.PI / 2).translate(x, 0.45, 0.2), 3)); P.push(part(cyl(0.065, 0.06, 0.45, 5, x, 0.22, 0.42), 3)); }
  else for (const x of [-0.1, 0.1]) P.push(part(cyl(0.085, 0.065, 0.86, 5, x, 0.43, 0), 3));
  const hip = sit ? 0.45 : 0.84;
  P.push(part(cyl(0.24, 0.19, 0.64, 6, 0, hip + 0.32, 0, 0.58, false), 1));          // torso
  const head = new THREE.IcosahedronGeometry(0.12, 0); head.scale(0.92, 1.1, 0.98); head.translate(0, hip + 0.8, 0);
  P.push(part(head, 2));
  P.push(part(new THREE.ConeGeometry(0.13, 0.1, 6, 1, true).translate(0, hip + 0.91, 0), 1));   // cap
  P.push(part(new THREE.BoxGeometry(0.18, 0.02, 0.11).translate(0, hip + 0.87, 0.12), 1));      // peak
  for (const sx of [-1, 1]) {
    const x = sx * 0.27;
    if (pose === "arms" && sx > 0) P.push(part(cyl(0.05, 0.045, 0.62, 4, x, hip + 0.92, 0.03), 1));
    else P.push(part(cyl(0.055, 0.045, 0.6, 4, x, hip + 0.3, 0.01).rotateZ(-sx * 0.06), 1));
  }
  return mergeGeometries(P);
}

let MAT = null;
function material() {
  if (MAT) return MAT;
  MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
  MAT.onBeforeCompile = (sh) => {
    sh.vertexShader = "attribute float aPart; attribute vec3 iSkin; attribute vec3 iPants;\n" + sh.vertexShader.replace("#include <color_vertex>", `
      vColor.rgb = color.rgb;
      #ifdef USE_INSTANCING_COLOR
        if (aPart > 0.5 && aPart < 1.5) vColor.rgb = color * instanceColor;
      #endif
      if (aPart > 1.5 && aPart < 2.5) vColor.rgb = iSkin;
      if (aPart > 2.5) vColor.rgb = iPants;`);
  };
  MAT.customProgramCacheKey = () => "mx-people";
  return MAT;
}

const GEO = {};
// list: [{ p: Vector3, yaw, shirt?, s? }], rnd: a generator; returns an Object3D (not added to a scene). Big lists are
// split into tiles, each its own instanced mesh, so whole groups off screen are culled.
export function makePeople(list, rnd, opts = {}, tile = 300) {
  tile *= TILES.scale;
  if (list.length < 400) return makeOne(list, rnd, opts);
  const grp = new THREE.Group(), b = new Map();
  for (const it of list) { const k = Math.floor(it.p.x / tile) + ":" + Math.floor(it.p.z / tile); if (!b.has(k)) b.set(k, []); b.get(k).push(it); }
  for (const L of b.values()) grp.add(makeOne(L, rnd, opts));
  return grp;
}
function makeOne(list, rnd, { pose = "stand", cast = false } = {}) {
  const geo = (GEO[pose] ||= personGeo(pose)).clone(), n = Math.max(1, list.length);
  const skin = new Float32Array(n * 3), pants = new Float32Array(n * 3), c = new THREE.Color();
  const im = new THREE.InstancedMesh(geo, material(), n); im.count = list.length;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3();
  list.forEach((it, i) => {
    e.set(0, it.yaw || 0, 0); q.setFromEuler(e); const h = (it.s || 1) * (0.92 + rnd() * 0.16); sc.set(it.s || 1, h, it.s || 1);
    im.setMatrixAt(i, m.compose(it.p, q, sc));
    im.setColorAt(i, c.set(it.shirt ?? SHIRTS[Math.floor(rnd() * SHIRTS.length)]));
    c.set(SKINS[Math.floor(rnd() * SKINS.length)]); skin.set([c.r, c.g, c.b], i * 3);
    c.set(it.pants ?? PANTS[Math.floor(rnd() * PANTS.length)]); pants.set([c.r, c.g, c.b], i * 3);
  });
  geo.setAttribute("iSkin", new THREE.InstancedBufferAttribute(skin, 3));
  geo.setAttribute("iPants", new THREE.InstancedBufferAttribute(pants, 3));
  im.castShadow = cast; im.receiveShadow = true; im.computeBoundingSphere();
  return im;
}
