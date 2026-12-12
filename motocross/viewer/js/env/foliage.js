// Trees and bushes: alpha-tested leaf cards around a crown (normals pointing out of the crown, so it shades like a
// soft volume), a tapered trunk, gentle wind sway. Instanced: one draw call per kind for the whole site.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { canvasTex, prng } from "./util.js";

function leafTexture(renderer, conifer) {
  const r = prng(conifer ? 77 : 41);
  return canvasTex(renderer, 256, 256, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const n = conifer ? 900 : 420;
    for (let i = 0; i < n; i++) {
      // denser in the middle of the card, thinning toward the edges (soft silhouette)
      const a = r() * Math.PI * 2, rr = Math.pow(r(), 0.65) * w * 0.47, x = w / 2 + Math.cos(a) * rr, y = h / 2 + Math.sin(a) * rr;
      const v = 0.55 + r() * 0.45, edge = rr / (w * 0.47);
      g.save(); g.translate(x, y); g.rotate(r() * Math.PI * 2);
      if (conifer) {
        g.strokeStyle = `rgb(${Math.round(40 * v)},${Math.round(78 * v)},${Math.round(44 * v)})`; g.lineWidth = 2;
        g.beginPath(); g.moveTo(-7, 0); g.lineTo(7, 0); g.stroke();
      } else {
        const l = 6 + r() * 6 * (1 - edge * 0.4);
        g.fillStyle = `rgb(${Math.round((70 + 40 * r()) * v)},${Math.round((118 + 30 * r()) * v)},${Math.round(48 * v)})`;
        g.beginPath(); g.ellipse(0, 0, l, l * 0.5, 0, 0, Math.PI * 2); g.fill();
      }
      g.restore();
    }
    g.fillStyle = "#b08a68"; g.fillRect(0, h - 20, 20, 20);   // bark patch (opaque): the trunk's uv points here
    if (!conifer) { g.strokeStyle = "rgba(70,52,34,0.9)"; g.lineWidth = 2; for (let i = 0; i < 6; i++) { g.beginPath(); g.moveTo(w / 2, h / 2); g.lineTo(w / 2 + (r() - 0.5) * w * 0.8, h / 2 + (r() - 0.5) * h * 0.8); g.stroke(); } }
  }, { repeat: false });
}

// a crown of cards: centres around `c` in an ellipsoid (rx, ry), each card size `sz`; normals from the crown centre
function crown(r, c, rx, ry, cards, sz, droop = 0) {
  const geos = [];
  for (let i = 0; i < cards; i++) {
    const u = r() * 2 - 1, a = r() * Math.PI * 2, k = Math.pow(r(), 0.4), sq = Math.sqrt(1 - u * u);
    const p = new THREE.Vector3(Math.cos(a) * sq * rx * k, u * ry * k, Math.sin(a) * sq * rx * k).add(c);
    const g = new THREE.PlaneGeometry(sz * (0.8 + r() * 0.4), sz * (0.8 + r() * 0.4));
    { const uv = g.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setXY(k, 0.12 + uv.getX(k) * 0.88, 0.12 + uv.getY(k) * 0.88); }   // keep clear of the bark patch
    g.rotateX(-Math.PI / 2 + (r() - 0.5) * 1.6 - droop); g.rotateY(r() * Math.PI * 2); g.rotateZ((r() - 0.5) * 0.8);
    g.translate(p.x, p.y, p.z);
    // crown normals: blend of the card's own and the direction out of the crown (soft, volumetric shading)
    const pos = g.attributes.position, nor = g.attributes.normal, v = new THREE.Vector3(), cn = new THREE.Vector3();
    for (let j = 0; j < pos.count; j++) {
      v.fromBufferAttribute(pos, j).sub(c); v.y *= rx / ry; v.normalize(); v.y += 0.25;
      cn.fromBufferAttribute(nor, j).multiplyScalar(0.2).add(v).normalize(); nor.setXYZ(j, cn.x, cn.y, cn.z);
    }
    geos.push(g);
  }
  return geos;
}
function trunkGeo(h, r0, r1, seg = 6) { return new THREE.CylinderGeometry(r1, r0, h, seg, 1, true).translate(0, h / 2, 0); }
// bark and leaves as one geometry: the bark's uv sits on the opaque patch of the leaf atlas
function withBark(leaves, bark) {
  if (!bark) return leaves;
  const uv = bark.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setXY(k, 0.035, 0.035);
  return mergeGeometries([leaves, bark]);
}

function deciduous(seed) {
  const r = prng(seed), leaves = [], bark = [trunkGeo(4.2, 0.28, 0.16)];
  // main crown + 3-4 sub-crowns
  leaves.push(...crown(r, new THREE.Vector3(0, 6.2, 0), 2.6, 2.1, 22, 2.6));
  for (let k = 0; k < 4; k++) {
    const a = r() * Math.PI * 2, d = 1.2 + r() * 0.8, c = new THREE.Vector3(Math.cos(a) * d, 4.6 + r() * 2.2, Math.sin(a) * d);
    leaves.push(...crown(r, c, 1.6, 1.3, 7, 2.0));
    const bb = new THREE.CylinderGeometry(0.06, 0.12, 2.4, 4, 1, true).translate(0, 1.2, 0).rotateZ(-Math.cos(a) * 0.9).rotateX(Math.sin(a) * 0.9).translate(0, 3.4, 0);
    bark.push(bb);
  }
  return { leaves: mergeGeometries(leaves), bark: mergeGeometries(bark) };
}
function conifer(seed) {
  const r = prng(seed), leaves = [], bark = [trunkGeo(9.5, 0.24, 0.06)];
  for (let k = 0; k < 7; k++) {
    const y = 1.6 + k * 1.15, rad = 2.5 * (1 - k / 8) + 0.35;
    leaves.push(...crown(r, new THREE.Vector3(0, y, 0), rad, 0.5, 7 - Math.floor(k / 3), rad * 1.25, 0.35));
  }
  leaves.push(...crown(r, new THREE.Vector3(0, 9.9, 0), 0.4, 0.8, 3, 1.1));
  return { leaves: mergeGeometries(leaves), bark: mergeGeometries(bark) };
}
// far trees (the treeline on the hills): a dozen cards and a 4-sided trunk, ~30 triangles
function farTree(seed, conif) {
  const r = prng(seed);
  if (conif) return { leaves: mergeGeometries([...crown(r, new THREE.Vector3(0, 3.6, 0), 1.9, 0.9, 5, 3.0, 0.3), ...crown(r, new THREE.Vector3(0, 6.6, 0), 1.1, 1.2, 5, 2.4, 0.2), ...crown(r, new THREE.Vector3(0, 9.0, 0), 0.4, 0.6, 2, 1.3)]), bark: trunkGeo(5, 0.22, 0.1, 4) };
  return { leaves: mergeGeometries(crown(r, new THREE.Vector3(0, 5.8, 0), 2.7, 2.2, 12, 3.4)), bark: trunkGeo(4.4, 0.26, 0.14, 4) };
}
function bush(seed) {
  const r = prng(seed);
  return { leaves: mergeGeometries(crown(r, new THREE.Vector3(0, 0.75, 0), 1.3, 0.75, 9, 1.5)), bark: null };
}

// trees: [{ x, y, z, s, kind: 0 deciduous | 1 conifer | 2 bush, near }]
export function makeFoliage(renderer, scene, trees, { quality = "high" } = {}) {
  const uTime = { value: 0 };
  const sway = (sh) => {
    sh.uniforms.uTime = uTime;
    sh.vertexShader = "uniform float uTime;\n" + sh.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float ph = instanceMatrix[3].x * 0.31 + instanceMatrix[3].z * 0.17;
        float w = max(0.0, transformed.y - 1.5) * 0.012;
        transformed.x += sin(uTime * 1.3 + ph) * w * (1.0 + 0.4 * sin(uTime * 3.1 + ph * 2.0));
        transformed.z += cos(uTime * 1.1 + ph * 1.3) * w * 0.6;
      #endif`);
  };
  const leafMat = (conif) => {
    const m = new THREE.MeshStandardMaterial({ map: leafTexture(renderer, conif), alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.82, metalness: 0 });
    m.onBeforeCompile = sway; m.customProgramCacheKey = () => "mx-leaf";
    return m;
  };
  const barkMat = new THREE.MeshStandardMaterial({ color: 0x4f3f31, roughness: 0.95 });
  const kinds = [deciduous(11), deciduous(29), conifer(5), bush(3), farTree(17, false), farTree(23, true)].map((k) => ({ leaves: withBark(k.leaves, k.bark), bark: null }));
  const mats = [leafMat(false), leafMat(true)];
  const r = prng(901), group = new THREE.Group();
  // instances are split into tiles (so the main and the shadow pass can cull them) and into casters (t.near: close
  // enough to the track to throw a shadow into the followed rider's shadow box) and the rest
  const TILE = 400, buckets = new Map();
  let cx = 0, cz = 0; for (const t of trees) { cx += t.x / trees.length; cz += t.z / trees.length; }
  for (const t of trees) {
    const ki = t.far ? (t.kind === 1 ? 5 : 4) : t.kind === 1 ? 2 : t.kind === 2 ? 3 : (Math.floor(t.x / 400 + t.z / 300) & 1);   // the two deciduous shapes by area
    // casters by tile; the rest (no shadow pass) by quadrant around the site
    const cast = t.near && quality !== "low";
    const key = ki + ":" + (cast ? "c:" + Math.floor(t.x / TILE) + ":" + Math.floor(t.z / TILE) : "q:" + (t.x > cx ? 1 : 0) + (t.z > cz ? 1 : 0));
    if (!buckets.has(key)) buckets.set(key, { ki, near: !!t.near, list: [] });
    buckets.get(key).list.push(t);
  }
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), sc = new THREE.Vector3(), col = new THREE.Color();
  for (const { ki, near, list: L } of buckets.values()) {
    const k = kinds[ki], conif = ki === 2 || ki === 5;
    const lm = new THREE.InstancedMesh(k.leaves, mats[conif ? 1 : 0], L.length);
    const bm = k.bark ? new THREE.InstancedMesh(k.bark, barkMat, L.length) : null;
    L.forEach((t, i) => {
      e.set(0, r() * 6.3, 0); q.setFromEuler(e); sc.set(t.s, t.s * (0.88 + r() * 0.3), t.s); p.set(t.x, t.y - 0.15, t.z); m.compose(p, q, sc);
      lm.setMatrixAt(i, m); if (bm) bm.setMatrixAt(i, m);
      const hue = conif ? 0.3 + r() * 0.04 : 0.2 + r() * 0.08, lit = conif ? 0.5 + r() * 0.2 : 0.62 + r() * 0.3;
      lm.setColorAt(i, col.setHSL(hue, conif ? 0.35 : 0.45, lit * 0.5));
    });
    for (const o of [lm, bm]) { if (!o) continue; o.castShadow = near && quality !== "low"; o.receiveShadow = true; o.computeBoundingSphere(); group.add(o); }
  }
  scene.add(group);
  return { group, update(t) { uTime.value = t; } };
}
