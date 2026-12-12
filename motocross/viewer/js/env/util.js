// Shared helpers for the environment modules: noise, canvas textures, PBR texture sets and GLB props (viewer/assets/),
// and instancing on the track's (s, d) frame.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

export const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export function hash2(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
export function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), u = x - xi, v = y - yi;
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
  return a + (b - a) * su + (c - a) * sv + (a - b - c + d) * su * sv;
}
export function fbm(x, y, oct = 4) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < oct; i++) { s += a * vnoise(x * f, y * f); f *= 2.03; a *= 0.5; } return s / (1 - Math.pow(0.5, oct)); }
// tiling value noise on the unit square (period p cells)
export function tnoise(u, v, p) {
  const x = u * p, y = v * p, xi = Math.floor(x), yi = Math.floor(y), fu = x - xi, fv = y - yi;
  const h = (a, b) => hash2(((a % p) + p) % p, ((b % p) + p) % p);
  const su = fu * fu * (3 - 2 * fu), sv = fv * fv * (3 - 2 * fv);
  const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
  return a + (b - a) * su + (c - a) * sv + (a - b - c + d) * su * sv;
}
// a small seeded generator per module, so adding props never shifts the app's own rnd() sequence
export function prng(seed) { let s = seed % 2147483647 || 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; }

let MAXANI = 8;
export function canvasTex(renderer, w, h, draw, { repeat = true, srgb = true, mips = true } = {}) {
  const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (!mips) { t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; }
  MAXANI = renderer.capabilities.getMaxAnisotropy();
  t.anisotropy = Math.min(8, MAXANI);
  return t;
}

// ---------------------------------------------------------------- assets (viewer/assets/, see CREDITS.md)
export const ASSETS = new URL("../../assets/", import.meta.url).href;
const texLoader = new THREE.TextureLoader();
const texCache = new Map();
export function tex(path, { srgb = false, repeat = true, ani = 8 } = {}) {
  const key = path + srgb;
  if (texCache.has(key)) return texCache.get(key);
  const t = texLoader.load(ASSETS + path);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = Math.min(ani, MAXANI);
  texCache.set(key, t);
  return t;
}
// a Poly Haven style set: <name>_diff (sRGB), <name>_nor (OpenGL normal), <name>_arm (R ao, G roughness, B metal)
export function pbr(name) { return { map: tex(`tex/${name}_diff.jpg`, { srgb: true }), normalMap: tex(`tex/${name}_nor.jpg`), arm: tex(`tex/${name}_arm.jpg`) }; }

const gltf = new GLTFLoader();
const glbCache = new Map();
// a GLB prop as one merged geometry per material: resolves to [{ geometry, material }] (or [] if it failed to load)
export function loadProp(name) {
  if (glbCache.has(name)) return glbCache.get(name);
  const p = new Promise((res) => {
    gltf.load(ASSETS + `models/${name}.glb`, (g) => {
      const parts = new Map();
      g.scene.updateMatrixWorld(true);
      g.scene.traverse((o) => {
        if (!o.isMesh) return;
        const geo = o.geometry.clone().applyMatrix4(o.matrixWorld);
        for (const k of Object.keys(geo.attributes)) if (!["position", "normal", "uv"].includes(k)) geo.deleteAttribute(k);
        const m = o.material;
        // no transmission (it costs a second render of the whole scene): plain see-through glass instead
        if (m.transmission > 0) { m.transmission = 0; m.transparent = true; m.opacity = 0.35; m.roughness = 0.1; }
        if (!parts.has(m)) parts.set(m, []); parts.get(m).push(geo);
      });
      const out = [];
      for (const [m, geos] of parts) out.push({ geometry: geos.length > 1 ? mergeSimple(geos) : geos[0], material: m });
      res(out);
    }, undefined, (e) => { console.warn("prop", name, "did not load:", e && e.message); res([]); });
  });
  glbCache.set(name, p);
  return p;
}
function mergeSimple(geos) {   // non-indexed merge of position/normal/uv
  const flat = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  const n = flat.reduce((a, g) => a + g.attributes.position.count, 0), out = new THREE.BufferGeometry();
  for (const [k, sz] of [["position", 3], ["normal", 3], ["uv", 2]]) {
    if (!flat.every((g) => g.attributes[k])) continue;
    const arr = new Float32Array(n * sz); let o = 0;
    for (const g of flat) { arr.set(g.attributes[k].array, o); o += g.attributes[k].array.length; }
    out.setAttribute(k, new THREE.BufferAttribute(arr, sz));
  }
  return out;
}
// place a loaded prop with instancing: mats = list of Matrix4; adds one InstancedMesh per material to `parent`
export function instanceProp(parent, name, mats, { cast = true, receive = true, tint = null } = {}) {
  if (!mats.length) return;
  loadProp(name).then((parts) => {
    for (const { geometry, material } of parts) {
      if (tint) { material.color.multiply(tint); }
      const im = new THREE.InstancedMesh(geometry, material, mats.length);
      mats.forEach((m, i) => im.setMatrixAt(i, m));
      im.castShadow = cast; im.receiveShadow = receive; im.computeBoundingSphere(); im.userData.env = 1;
      parent.add(im);
    }
  });
}

// ---------------------------------------------------------------- instancing
// build an InstancedMesh from a list of { p: Vector3, yaw, s: scale (number or Vector3), c: Color|hex }
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(), _c = new THREE.Color();
export function instanced(geo, mat, list, { cast = true, receive = true, pitch = false } = {}) {
  const im = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
  im.count = list.length;
  list.forEach((it, i) => {
    _e.set(pitch ? it.pitch || 0 : 0, it.yaw || 0, it.roll || 0, "YXZ"); _q.setFromEuler(_e);
    if (it.s == null) _s.set(1, 1, 1); else if (typeof it.s === "number") _s.setScalar(it.s); else _s.copy(it.s);
    im.setMatrixAt(i, _m.compose(it.p, _q, _s));
    if (it.c != null) im.setColorAt(i, _c.set(it.c));
  });
  im.castShadow = cast; im.receiveShadow = receive;
  im.computeBoundingSphere();
  return im;
}
// the same, split into square tiles so each tile is frustum-culled on its own (main and shadow passes); returns a Group
export const TILES = { scale: 1 };   // world.js sets scale huge on ?quality=low (no shadow pass: fewer, bigger meshes)
export function instancedTiles(geo, mat, list, opts = {}, tile = 400) {
  tile *= TILES.scale;
  const grp = new THREE.Group(), b = new Map();
  for (const it of list) { const k = Math.floor(it.p.x / tile) + ":" + Math.floor(it.p.z / tile); if (!b.has(k)) b.set(k, []); b.get(k).push(it); }
  for (const L of b.values()) grp.add(instanced(geo, mat, L, opts));
  return grp;
}
// a box that shows `mat`'s texture on its two ±x faces and one dark texel (u, v) everywhere else: one draw call
export function bannerBox(w, h, d, u = 0.002, v = 0.5) {
  const g = new THREE.BoxGeometry(w, h, d), uv = g.attributes.uv, n = g.attributes.normal;
  for (let i = 0; i < uv.count; i++) if (Math.abs(n.getX(i)) < 0.5) uv.setXY(i, u, v);
  g.clearGroups();
  return g;
}
export function matOf(p, yaw = 0, s = 1) { _e.set(0, yaw, 0); _q.setFromEuler(_e); _s.setScalar(s); return new THREE.Matrix4().compose(p, _q, _s); }

// geometry helpers: vertex-coloured parts merged into one geometry (one draw call, instance colour multiplies)
export function colored(geo, hex) {
  const g = geo.index ? geo.toNonIndexed() : geo, n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute("color", new THREE.BufferAttribute(a, 3));
  if (!g.attributes.uv) g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  return g;
}
