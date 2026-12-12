// The outdoor national: sky, sun, terrain, the dirt track (with ruts and braking bumps from the wear snapshots),
// the start funnel and its 40-wide gate, tuff blocks, fencing with banners, spectators, trees, the pits and a big screen.
import * as THREE from "three";
import { Sky } from "three/addons/objects/Sky.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// ------------------------------------------------------------------ small helpers
let seed = 1234567;
export const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function hash2(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), u = x - xi, v = y - yi;
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
  return a + (b - a) * su + (c - a) * sv + (a - b - c + d) * su * sv;
}
function fbm(x, y, oct = 4) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < oct; i++) { s += a * vnoise(x * f, y * f); f *= 2.03; a *= 0.5; } return s / (1 - Math.pow(0.5, oct)); }

function canvasTex(renderer, w, h, draw, { repeat = true, srgb = true } = {}) {
  const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return t;
}
// a tangent-space normal map from a height function on a tiling canvas
function normalTex(renderer, size, heightAt, strength) {
  const hgt = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) hgt[y * size + x] = heightAt(x / size, y / size);
  return canvasTex(renderer, size, size, (g) => {
    const img = g.createImageData(size, size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const hL = hgt[y * size + ((x + size - 1) % size)], hR = hgt[y * size + ((x + 1) % size)];
      const hD = hgt[((y + size - 1) % size) * size + x], hU = hgt[((y + 1) % size) * size + x];
      let nx = (hL - hR) * strength, ny = (hD - hU) * strength, nz = 1; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
      const o = (y * size + x) * 4; img.data[o] = (nx * 0.5 + 0.5) * 255; img.data[o + 1] = (ny * 0.5 + 0.5) * 255; img.data[o + 2] = (nz * 0.5 + 0.5) * 255; img.data[o + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }, { srgb: false });
}
// tiling value noise on the unit square (period p cells)
function tnoise(u, v, p) {
  const x = u * p, y = v * p, xi = Math.floor(x), yi = Math.floor(y), fu = x - xi, fv = y - yi;
  const h = (a, b) => hash2(((a % p) + p) % p, ((b % p) + p) % p);
  const su = fu * fu * (3 - 2 * fu), sv = fv * fv * (3 - 2 * fv);
  const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
  return a + (b - a) * su + (c - a) * sv + (a - b - c + d) * su * sv;
}

// brand-neutral banner panels (fictional sponsors only)
const BANNERS = [["PITWALL", "#ff2d55", "#0c1018"], ["MX NATIONAL", "#ffffff", "#ff2d55"], ["BOT RACING", "#0c1018", "#ffd23f"], ["40 GATE", "#ffffff", "#1d4ed8"],
  ["HOLESHOT", "#ffffff", "#0c1018"], ["DIRT LAB", "#111", "#2bd96b"], ["RUTLINE OIL", "#ffd23f", "#111"], ["PITWALL", "#ffffff", "#ff2d55"]];

// ------------------------------------------------------------------ the world
export function buildWorld({ renderer, scene, TG, riders, gateDs = 1.0, pitLane = null }) {
  const { T, L, NS, STEP } = TG;
  const B = TG.bounds, MID = B.mid;
  const out = {};

  // ---------------------------------------------------------------- sky, sun, environment light, clouds
  const sky = new Sky(); sky.scale.setScalar(9000);
  const su = sky.material.uniforms;
  su.turbidity.value = 4.5; su.rayleigh.value = 1.6; su.mieCoefficient.value = 0.004; su.mieDirectionalG.value = 0.82;
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(50), THREE.MathUtils.degToRad(215));
  su.sunPosition.value.copy(sunDir);
  scene.add(sky);
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(6000, 48, 24), new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, sunDir: { value: sunDir.clone() }, uCover: { value: 0 }, uDark: { value: 0 } },
    vertexShader: "varying vec3 vDir; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vDir = w.xyz - cameraPosition; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader: `uniform float time; uniform vec3 sunDir; uniform float uCover; uniform float uDark; varying vec3 vDir;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
      float fb(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * vn(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }
      void main(){
        vec3 d = normalize(vDir); if (d.y < -0.02) discard;
        vec2 p = d.xz / (max(d.y, 0.0) + 0.08) * 1.3 + vec2(time * 0.004, time * 0.0015);
        float n = fb(p), cov = smoothstep(0.52 - 0.42 * uCover, 0.78 - 0.3 * uCover, n);
        // overcast (rain): a grey deck that reaches down to the horizon
        float deck = uCover * uCover * smoothstep(-0.02, 0.06, d.y);
        float a = max(cov * smoothstep(0.01, 0.16, d.y) * (0.92 + 0.08 * uCover), deck);
        if (a < 0.01) discard;
        float n2 = fb(p + sunDir.xz * 0.15), lit = clamp(1.0 - (n2 - n) * 4.0, 0.45, 1.15);
        vec3 col = mix(vec3(0.58, 0.63, 0.72), vec3(1.0, 0.98, 0.94), lit);
        col = mix(col, vec3(0.36, 0.39, 0.43) * (0.8 + 0.3 * n), uDark);
        gl_FragColor = vec4(col, a);
      }`,
    transparent: true, depthWrite: false, side: THREE.BackSide, fog: false,
  }));
  clouds.renderOrder = -1; clouds.userData.noAO = true; scene.add(clouds);
  out.clouds = clouds;
  {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene(); const sky2 = new Sky(); sky2.scale.setScalar(100);
    for (const k of ["turbidity", "rayleigh", "mieCoefficient", "mieDirectionalG", "sunPosition"]) sky2.material.uniforms[k].value = su[k].value;
    envScene.add(sky2);
    const g = new THREE.Mesh(new THREE.SphereGeometry(50, 16, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x3d4a2a, side: THREE.BackSide }));
    envScene.add(g);   // the ground half of the environment: green-brown bounce instead of a mirrored sky
    scene.environment = pmrem.fromScene(envScene, 0, 0.1, 1000).texture;
    pmrem.dispose();
  }
  scene.environmentIntensity = 0.9;
  const hemi = new THREE.HemisphereLight(0xbfd6ff, 0x4a5a2e, 0.55); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff0dc, 5.2);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  // tight box around the followed rider (aimSun)
  Object.assign(sun.shadow.camera, { left: -42, right: 42, top: 42, bottom: -42, near: 150, far: 450 });
  // shadow-only proxies (coarse track, far-LOD bikes): hidden, shown by the app only while the shadow map renders
  out.shadowOnly = [];
  sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);
  out.sun = sun; out.sunDir = sunDir;
  out.aimSun = (p) => { sun.position.copy(p).addScaledVector(sunDir, 300); sun.target.position.copy(p); };
  const fogCol = new THREE.Color(0xc9d6e4);
  scene.fog = new THREE.Fog(fogCol, 450, 3200);

  // ---------------------------------------------------------------- distance field to the track (for terrain, props)
  const M = 170, RES = 3;
  const X0 = B.x0 - M, Z0 = B.z0 - M, nx = Math.ceil((B.x1 + M - X0) / RES) + 1, nz = Math.ceil((B.z1 + M - Z0) / RES) + 1;
  const fd = new Float32Array(nx * nz).fill(1e9), fi = new Int32Array(nx * nz).fill(-1);
  for (let i = 0; i < NS; i += 2) {
    const px = T.x[i], pz = -T.y[i], R = T.width[i] / 2 + 70;
    const ix0 = Math.max(0, Math.floor((px - R - X0) / RES)), ix1 = Math.min(nx - 1, Math.ceil((px + R - X0) / RES));
    const iz0 = Math.max(0, Math.floor((pz - R - Z0) / RES)), iz1 = Math.min(nz - 1, Math.ceil((pz + R - Z0) / RES));
    for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
      const dx = X0 + ix * RES - px, dz = Z0 + iz * RES - pz, dd = dx * dx + dz * dz, c = iz * nx + ix;
      if (dd < fd[c]) { fd[c] = dd; fi[c] = i; }
    }
  }
  for (let c = 0; c < fd.length; c++) fd[c] = Math.sqrt(fd[c]);
  // distance beyond the track edge at (x, z) and the nearest centreline sample (nearest grid cell; fine for placement)
  function edgeAt(x, z) {
    const ix = Math.round((x - X0) / RES), iz = Math.round((z - Z0) / RES);
    if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) return { e: 1e9, i: -1 };
    const c = iz * nx + ix, i = fi[c];
    return i < 0 ? { e: 1e9, i } : { e: fd[c] - T.width[i] / 2, i };
  }
  out.edgeAt = edgeAt;

  // flat areas for the pits and the big screen (filled in before the terrain heights are computed)
  const flats = [];
  // v3 mechanics area (pit lane): a strip beside the start straight; props along that side keep clear of it
  const PL = pitLane && pitLane.exit > pitLane.entry ? { ...pitLane, sg: pitLane.side === "left" ? 1 : -1, off: pitLane.offset ?? 6, w: 5 } : null;
  const pitExtra = (s, sg) => (PL && sg === PL.sg && s > PL.entry - 8 && s < PL.exit + 8 ? PL.off + PL.w / 2 + 1.5 : 0);   // extra metres to push props out
  out.pitLane = PL;
  const farZ = TG.base.reduce((a, b) => a + b, 0) / NS;

  // ---------------------------------------------------------------- where the pits, grandstand and screen go
  // the pits: on the outside (right, d < 0) of the start straight, far enough from every part of the track
  const startHw = TG.hwAt(60);
  const paddock = [];
  for (let s = 10; s < 240; s += 9) for (let row = 0; row < 3; row++) {
    const d = -(startHw + 48 + row * 16);
    const p = TG.worldAt(s, d); const e = edgeAt(p.x, p.z).e;
    if (e > 30) paddock.push({ s, d, row, p });
  }
  if (paddock.length) {
    const c = paddock.reduce((a, q) => a.add(q.p), new THREE.Vector3()).multiplyScalar(1 / paddock.length);
    let r = 0; for (const q of paddock) r = Math.max(r, q.p.distanceTo(c));
    flats.push({ x: c.x, z: c.z, r: r + 12, h: TG.base[0] - 0.3 });
  }
  // the big screen: across the start straight from the pits, facing the gate
  let screenAt = null;
  for (const [s, dd] of [[150, 24], [110, 26], [190, 24], [70, 26], [150, -26]]) {
    const d = Math.sign(dd) * (TG.hwAt(s) + Math.abs(dd)), p = TG.worldAt(s, d);
    if (edgeAt(p.x, p.z).e > 16) { screenAt = { s, d, p }; break; }
  }
  if (screenAt) flats.push({ x: screenAt.p.x, z: screenAt.p.z, r: 10, h: TG.base[Math.round(screenAt.s / STEP) % NS] - 0.3 });

  // ---------------------------------------------------------------- terrain
  const H = new Float32Array(nx * nz), E = new Float32Array(nx * nz);
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const c = iz * nx + ix, x = X0 + ix * RES, z = Z0 + iz * RES, i = fi[c];
    const e = i < 0 ? 1e9 : fd[c] - T.width[i] / 2;
    E[c] = e;
    const bz = i < 0 ? farZ : TG.base[i];
    const wf = smooth(30, 170, e);
    let h = bz * (1 - wf) + farZ * wf;
    h += smooth(6, 90, e) * (fbm(x * 0.006 + 3.1, z * 0.006 - 1.7, 4) - 0.45) * 16;
    h += (fbm(x * 0.05, z * 0.05, 2) - 0.5) * 0.5 * smooth(2, 12, e);
    for (const f of flats) { const dd = Math.hypot(x - f.x, z - f.z); const w = 1 - smooth(f.r, f.r + 25, dd); h = h * (1 - w) + f.h * w; }
    // close to the track the ground sits just under the track's side slopes
    const nearH = bz - 0.4, w = smooth(2.5, 16, e);
    H[c] = nearH * (1 - w) + h * w;
  }
  function heightAt(x, z) {
    const fx = (x - X0) / RES, fz = (z - Z0) / RES;
    const ix = Math.max(0, Math.min(nx - 2, Math.floor(fx))), iz = Math.max(0, Math.min(nz - 2, Math.floor(fz)));
    const u = Math.min(1, Math.max(0, fx - ix)), v = Math.min(1, Math.max(0, fz - iz)), c = iz * nx + ix;
    return (H[c] * (1 - u) + H[c + 1] * u) * (1 - v) + (H[c + nx] * (1 - u) + H[c + nx + 1] * u) * v;
  }
  out.heightAt = heightAt;
  {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(nx * nz * 3), col = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2);
    const cA = new THREE.Color(0.2, 0.36, 0.11), cB = new THREE.Color(0.36, 0.45, 0.16), cW = new THREE.Color(0.42, 0.34, 0.22), cc = new THREE.Color();
    for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
      const c = iz * nx + ix, x = X0 + ix * RES, z = Z0 + iz * RES;
      pos[c * 3] = x; pos[c * 3 + 1] = H[c]; pos[c * 3 + 2] = z;
      uv[c * 2] = x / 7; uv[c * 2 + 1] = z / 7;
      const n = fbm(x * 0.02, z * 0.02, 3);
      cc.copy(cA).lerp(cB, smooth(0.35, 0.75, n));
      // mown stripes in the infield, worn grass near the track and in the pits
      if (E[c] > 10 && E[c] < 120) cc.multiplyScalar(0.94 + 0.08 * (Math.floor((x + z * 0.3) / 9) % 2));
      let worn = 1 - smooth(1.5, 7, E[c]);
      for (const f of flats) worn = Math.max(worn, 0.55 * (1 - smooth(f.r - 6, f.r + 6, Math.hypot(x - f.x, z - f.z))));
      cc.lerp(cW, worn * (0.7 + 0.3 * n));
      col[c * 3] = cc.r; col[c * 3 + 1] = cc.g; col[c * 3 + 2] = cc.b;
    }
    const idx = new Uint32Array((nx - 1) * (nz - 1) * 6); let k = 0;
    for (let iz = 0; iz < nz - 1; iz++) for (let ix = 0; ix < nx - 1; ix++) {
      const a = iz * nx + ix, b = a + 1, c = a + nx, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    const grassTex = canvasTex(renderer, 512, 512, (g, w, h) => {
      g.fillStyle = "#7f8f62"; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 26000; i++) {
        const x = rnd() * w, y = rnd() * h, l = 2 + rnd() * 6, v = 0.75 + rnd() * 0.5;
        g.strokeStyle = `rgba(${Math.round(150 * v)},${Math.round(175 * v)},${Math.round(110 * v)},0.55)`;
        g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rnd() - 0.5) * 2, y - l); g.stroke();
      }
    });
    const grassN = normalTex(renderer, 256, (u, v) => tnoise(u, v, 32) * 0.6 + tnoise(u, v, 64) * 0.4, 3);
    const mat = new THREE.MeshStandardMaterial({ map: grassTex, normalMap: grassN, normalScale: new THREE.Vector2(0.6, 0.6), vertexColors: true, roughness: 0.96, metalness: 0 });
    const terrain = new THREE.Mesh(geo, mat); terrain.receiveShadow = true; out.terrainMat = mat;
    scene.add(terrain);
    // the land beyond: a big ring at the terrain's edge height, fading into the haze
    const far = new THREE.Mesh(new THREE.RingGeometry(Math.hypot(nx, nz) * RES * 0.45, 7000, 64, 1), new THREE.MeshStandardMaterial({ color: 0x3e5626, roughness: 1 }));
    out.farMat = far.material;
    far.rotation.x = -Math.PI / 2; far.position.set(MID.x, farZ - 1.2, MID.z); far.receiveShadow = false; scene.add(far);
    // skirt so the ring meets the terrain rim
    const rim = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat); rim.visible = false;
  }

  // ---------------------------------------------------------------- track mesh (ruts and bumps applied from the wear grid)
  const NB = T.wear_bins || 17, ROWS = T.wear_rows || Math.ceil(L);
  const inner = []; for (let k = 0; k <= (NB - 1) * 2; k++) inner.push(-1 + k / (NB - 1));   // two columns per wear bin
  // columns: [kind, side, extra metres beyond the edge]
  const cols = [["side", -1, 3.2], ["shoulder", -1, 0.6], ...inner.map((u) => ["in", u, 0]), ["shoulder", 1, 0.6], ["side", 1, 3.2]];
  const nc = cols.length;
  const tPos = new Float32Array(NS * nc * 3), tCol = new Float32Array(NS * nc * 3), tUv = new Float32Array(NS * nc * 2);
  const baseY = new Float32Array(NS * nc), baseC = new Float32Array(NS * nc * 3), wearRow = new Int32Array(NS * nc), wearBin = new Float32Array(NS * nc);
  const tWet = new Float32Array(NS * nc);   // surface moisture per vertex (v3 wear grid), 0 = as before
  {
    const c = new THREE.Color();
    for (let i = 0; i < NS; i++) {
      const s = i * STEP, z = T.z[i], hw = T.width[i] / 2, k = T.kappa[i], h = T.heading[i];
      const nxv = -Math.sin(h), nyv = Math.cos(h);
      const eL = z + TG.bermLift(k, hw, hw), eR = z + TG.bermLift(k, hw, -hw);
      cols.forEach(([kind, sg, extra], j) => {
        const d = kind === "in" ? sg * hw : sg * (hw + extra);
        let y;
        if (kind === "in") y = z + TG.bermLift(k, hw, d);
        else { const e = sg > 0 ? eL : eR; y = kind === "shoulder" ? e - 0.05 : Math.min(e, TG.base[i]) - 0.45; }
        const v = i * nc + j, o = v * 3;
        tPos[o] = T.x[i] + nxv * d; tPos[o + 1] = y; tPos[o + 2] = -(T.y[i] + nyv * d);
        tUv[v * 2] = d / 4; tUv[v * 2 + 1] = s / 4;
        baseY[v] = y;
        const n = fbm(s * 0.08 + d * 0.2, d * 0.15, 3);
        if (kind === "in") {
          const berm = TG.bermLift(k, hw, d) > 0.05 ? 1.1 : 1;
          const edge = 1 - 0.1 * smooth(0.75, 1, Math.abs(sg));
          c.setRGB(0.6 * berm * edge, 0.43 * berm * edge, 0.3 * berm * edge).multiplyScalar(0.88 + 0.24 * n);
          wearRow[v] = Math.floor(s) % ROWS; wearBin[v] = (sg + 1) / 2 * (NB - 1);
        } else if (kind === "shoulder") { c.setRGB(0.5, 0.37, 0.25); wearRow[v] = -1; }
        else { c.setRGB(0.4, 0.34, 0.2).multiplyScalar(0.85 + 0.3 * n); wearRow[v] = -1; }
        baseC[o] = c.r; baseC[o + 1] = c.g; baseC[o + 2] = c.b;
        tCol[o] = c.r; tCol[o + 1] = c.g; tCol[o + 2] = c.b;
      });
    }
  }
  const tIdx = new Uint32Array(NS * (nc - 1) * 6);
  { let q = 0; for (let i = 0; i < NS; i++) { const a = i * nc, b = ((i + 1) % NS) * nc; for (let j = 0; j < nc - 1; j++) { tIdx[q++] = a + j; tIdx[q++] = b + j; tIdx[q++] = a + j + 1; tIdx[q++] = a + j + 1; tIdx[q++] = b + j; tIdx[q++] = b + j + 1; } } }
  const tGeo = new THREE.BufferGeometry();
  tGeo.setAttribute("position", new THREE.BufferAttribute(tPos, 3));
  tGeo.setAttribute("color", new THREE.BufferAttribute(tCol, 3));
  tGeo.setAttribute("uv", new THREE.BufferAttribute(tUv, 2));
  tGeo.setAttribute("aWet", new THREE.BufferAttribute(tWet, 1));
  tGeo.setIndex(new THREE.BufferAttribute(tIdx, 1));
  tGeo.computeVertexNormals();
  const dirtTex = canvasTex(renderer, 512, 512, (g, w, h) => {
    g.fillStyle = "#a08a74"; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 14000; i++) { const v = 110 + rnd() * 100; g.fillStyle = `rgba(${v},${v * 0.85},${v * 0.7},${0.2 + rnd() * 0.4})`; g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 3, 1 + rnd() * 3); }
    for (let i = 0; i < 260; i++) { const v = 150 + rnd() * 80; g.fillStyle = `rgba(${v},${v * 0.95},${v * 0.9},0.8)`; g.beginPath(); g.arc(rnd() * w, rnd() * h, 1 + rnd() * 2.5, 0, 7); g.fill(); }
    for (let i = 0; i < 50; i++) { g.strokeStyle = `rgba(50,34,22,${0.08 + rnd() * 0.1})`; g.lineWidth = 2 + rnd() * 6; const x = rnd() * w; g.beginPath(); g.moveTo(x, -10); g.bezierCurveTo(x + (rnd() - 0.5) * 30, h / 3, x + (rnd() - 0.5) * 30, 2 * h / 3, x, h + 10); g.stroke(); }
  });
  const dirtN = normalTex(renderer, 256, (u, v) => tnoise(u, v, 16) * 0.5 + tnoise(u, v, 48) * 0.35 + tnoise(u, v, 96) * 0.15, 5);
  const trackMat = new THREE.MeshStandardMaterial({ map: dirtTex, normalMap: dirtN, normalScale: new THREE.Vector2(0.9, 0.9), vertexColors: true, roughness: 0.93, metalness: 0 });
  // wet dirt: darker and glossier with moisture; heat: the dry line bakes lighter ("blue-groove")
  const wetU = { uHeat: { value: 0 }, uRainGloss: { value: 0 } };
  trackMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, wetU);
    sh.vertexShader = "attribute float aWet; varying float vWet;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n vWet = aWet;");
    sh.fragmentShader = "uniform float uHeat; uniform float uRainGloss; varying float vWet;\n" + sh.fragmentShader
      .replace("#include <color_fragment>", `#include <color_fragment>
        { float w = clamp(vWet, 0.0, 1.0);
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.6, 0.47, 0.36), smoothstep(0.1, 0.95, w));   // wet dirt: darker, browner
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.9, 0.94, 1.0), smoothstep(0.8, 1.0, w));   // standing water
          diffuseColor.rgb *= 1.0 + uHeat * 0.14 * (1.0 - smoothstep(0.04, 0.2, w)); }`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.55, smoothstep(0.35, 1.0, clamp(vWet, 0.0, 1.0)) * (0.75 + 0.25 * uRainGloss));`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
        normal = normalize(mix(normal, vNormal, 0.6 * smoothstep(0.4, 1.0, clamp(vWet, 0.0, 1.0))));   // mud fills the texture`);
  };
  trackMat.customProgramCacheKey = () => "mx-track-wet";
  // the full-detail track only receives shadows; a coarse shadow-only proxy casts them
  const trackMesh = new THREE.Mesh(tGeo, trackMat); trackMesh.receiveShadow = true; trackMesh.castShadow = false;
  scene.add(trackMesh);
  out.trackMesh = trackMesh;
  {
    const STR = 2, pc = [-1, -0.5, 0, 0.5, 1], rows = Math.ceil(NS / STR), pos = new Float32Array(rows * pc.length * 3), idx = [];
    for (let r = 0; r < rows; r++) {
      const i = Math.min(NS - 1, r * STR), z = T.z[i], hw = T.width[i] / 2, k = T.kappa[i], h = T.heading[i], nxv = -Math.sin(h), nyv = Math.cos(h);
      pc.forEach((u, j) => { const d = u * hw, o = (r * pc.length + j) * 3; pos[o] = T.x[i] + nxv * d; pos[o + 1] = z + TG.bermLift(k, hw, d) - 0.2; pos[o + 2] = -(T.y[i] + nyv * d); });
    }
    for (let r = 0; r < rows; r++) { const a = r * pc.length, b = ((r + 1) % rows) * pc.length; for (let j = 0; j < pc.length - 1; j++) idx.push(a + j, b + j, a + j + 1, a + j + 1, b + j, b + j + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setIndex(idx);
    const proxy = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })); proxy.castShadow = true; proxy.receiveShadow = false;
    proxy.visible = false; proxy.matrixAutoUpdate = false; scene.add(proxy); out.trackShadowProxy = proxy; out.shadowOnly.push(proxy);
  }
  // wear: rut grid and bump grid (Uint8, rows x bins); depth = v / 255 * 0.38 m, bumps = v / 255
  const wearState = { rut: new Float32Array(ROWS * NB), bump: new Float32Array(ROWS * NB) };
  out.wearState = wearState;
  wearState.moist = new Float32Array(ROWS * NB);
  out.applyWear = function (snap, keepRut = 1, keepBump = 1) {
    const R = wearState.rut, Bm = wearState.bump, Mo = wearState.moist;
    if (!snap) { R.fill(0); Bm.fill(0); }
    else for (let c = 0; c < R.length; c++) { R[c] = snap.rut[c] / 255 * 0.38 * keepRut; Bm[c] = snap.bump[c] / 255 * keepBump; }
    const hasM = !!(snap && snap.moisture);
    let mSum = 0;
    if (hasM) for (let c = 0; c < Mo.length; c++) { Mo[c] = snap.moisture[c] / 255; mSum += Mo[c]; } else Mo.fill(0);
    const mMean = hasM ? mSum / Mo.length : 0;
    wearState.moistMean = mMean;
    const lerpW = (G, row, b) => { const b0 = Math.floor(b), b1 = Math.min(NB - 1, b0 + 1), u = b - b0; return G[row * NB + b0] * (1 - u) + G[row * NB + b1] * u; };
    for (let v = 0; v < NS * nc; v++) {
      const row = wearRow[v], o = v * 3;
      if (row < 0) continue;
      const i = Math.floor(v / nc), s = i * STEP, fr = s - Math.floor(s), row2 = (row + 1) % ROWS, b = wearBin[v];
      const rut = lerpW(R, row, b) * (1 - fr) + lerpW(R, row2, b) * fr;
      const bump = lerpW(Bm, row, b) * (1 - fr) + lerpW(Bm, row2, b) * fr;
      const phase = Math.sin(s * (2 * Math.PI / 1.5) + b * 0.35);
      tPos[o + 1] = baseY[v] - rut * 0.9 + bump * 0.12 * (0.5 + 0.5 * phase);
      const dark = 1 - Math.min(0.5, rut / 0.38 * 0.55) - bump * 0.1 * (0.5 - 0.5 * phase);
      const churn = 1 - bump * 0.06;
      tCol[o] = baseC[o] * dark * churn; tCol[o + 1] = baseC[o + 1] * dark * churn; tCol[o + 2] = baseC[o + 2] * dark * churn * 0.97;
      // standing water collects in the ruts
      tWet[v] = hasM ? Math.min(1, lerpW(Mo, row, b) * (1 - fr) + lerpW(Mo, row2, b) * fr + rut * 0.8) : 0;
    }
    if (hasM) { for (let v = 0; v < NS * nc; v++) if (wearRow[v] < 0) tWet[v] = mMean * 0.85; }
    else tWet.fill(0);
    tGeo.attributes.aWet.needsUpdate = true;
    tGeo.attributes.position.needsUpdate = true; tGeo.attributes.color.needsUpdate = true;
    tGeo.computeVertexNormals();
  };
  out.wearHeight = (s, d) => {   // how much the wear lowers/raises the surface under (s, d), for posing the wheels
    const hw = TG.hwAt(s), row = Math.floor(TG.mod(s)) % ROWS, b = Math.round((Math.max(-1, Math.min(1, d / hw)) + 1) / 2 * (NB - 1));
    return -wearState.rut[row * NB + b] * 0.9 + wearState.bump[row * NB + b] * 0.06;
  };

  // ---------------------------------------------------------------- tuff blocks along both edges
  {
    const list = [];
    for (let s = 0; s < L; s += 1.25) for (const sg of [-1, 1]) list.push([s, sg]);
    const g = new THREE.BoxGeometry(1.2, 0.5, 0.5);
    const inst = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92 }), list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3(), col = new THREE.Color();
    list.forEach(([s, sg], n) => {
      const hw = TG.hwAt(s), k = TG.kAt(s), y = TG.zAt(s) + TG.bermLift(k, hw, sg * hw) + 0.18;
      TG.worldAt(s, sg * (hw + 0.35), y, p);
      e.set(0, TG.headingAt(s), (rnd() - 0.5) * 0.08); q.setFromEuler(e); m.compose(p, q, sc); inst.setMatrixAt(n, m);
      const v = 0.72 + rnd() * 0.16; inst.setColorAt(n, col.setRGB(v * 0.98, v * 0.88, v * 0.62));
    });
    inst.castShadow = true; inst.receiveShadow = true; scene.add(inst);
  }

  // ---------------------------------------------------------------- fencing with banner panels, posts
  {
    const atlas = canvasTex(renderer, 1024, 1024, (g, w, h) => {
      BANNERS.forEach(([txt, fg, bg], i) => {
        const y = i * 128; g.fillStyle = bg; g.fillRect(0, y, w, 128);
        g.fillStyle = fg; g.font = "italic 900 84px 'Titillium Web', Arial, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(txt, w / 2, y + 68); g.fillRect(0, y + 120, w, 8);
      });
    }, { repeat: false });
    const pos = [], uvs = [], idx = [], posts = [];
    const OFF = 6.5, PANEL = 8, HGT = 1.0;
    for (const sg of [-1, 1]) {
      let s = 0, panelStart = null, panel = 0, n0 = -1;
      for (s = 0; s < L; s += 2) {
        const hw = TG.hwAt(s), d = sg * (hw + OFF + pitExtra(s, sg));
        const p = TG.worldAt(s, d); const ea = edgeAt(p.x, p.z);
        const ok = ea.e > OFF - 1.6 && (s > 4 && s < L - 4);
        if (!ok) { panelStart = null; continue; }
        const y = heightAt(p.x, p.z);
        if (panelStart === null || s - panelStart >= PANEL) { panelStart = s; panel = Math.floor(rnd() * BANNERS.length); n0 = -1; posts.push([p.x, y, p.z]); }
        const u0 = (s - panelStart) / PANEL, u = sg < 0 ? 1 - u0 : u0, v0 = 1 - (panel + 1) / 8, v1 = 1 - panel / 8;
        const base = pos.length / 3;
        pos.push(p.x, y + 0.15, p.z, p.x, y + 0.15 + HGT, p.z);
        uvs.push(u, v0 + 0.004, u, v1 - 0.004);
        if (n0 >= 0) idx.push(n0, base, n0 + 1, n0 + 1, base, base + 1);
        n0 = base;
        if (u0 >= 0.75) { // close the panel at its end
          const s2 = s + 2, p2 = TG.worldAt(s2, sg * (TG.hwAt(s2) + OFF + pitExtra(s2, sg))), y2 = heightAt(p2.x, p2.z), b2 = pos.length / 3;
          pos.push(p2.x, y2 + 0.15, p2.z, p2.x, y2 + 0.15 + HGT, p2.z); uvs.push(sg < 0 ? 0 : 1, v0 + 0.004, sg < 0 ? 0 : 1, v1 - 0.004);
          idx.push(n0, b2, n0 + 1, n0 + 1, b2, b2 + 1); panelStart = null;
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2)); g.setIndex(idx); g.computeVertexNormals();
    const fence = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.7, side: THREE.DoubleSide }));
    fence.castShadow = true; fence.receiveShadow = true; scene.add(fence);
    const pg = new THREE.CylinderGeometry(0.04, 0.04, 1.3, 5); pg.translate(0, 0.65, 0);
    const pi = new THREE.InstancedMesh(pg, new THREE.MeshStandardMaterial({ color: 0x9aa2ad, metalness: 0.6, roughness: 0.4 }), posts.length);
    const m = new THREE.Matrix4(); posts.forEach(([x, y, z], n) => { m.makeTranslation(x, y, z); pi.setMatrixAt(n, m); }); scene.add(pi);
  }

  // ---------------------------------------------------------------- spectators along the fences (instanced)
  {
    const spots = [];
    const zones = [[0, 250, 0.9], ...T.sections.filter((s) => s.kind === "T").map((s) => [s.start - 25, s.end + 15, 0.75]),
      ...T.sections.filter((s) => /double|step|whoop|triple/i.test(s.label)).map((s) => [s.start, s.end, 0.5])];
    for (const [a, b, dens] of zones) for (let s = a; s < b; s += 0.75) for (const sg of [-1, 1]) for (let row = 0; row < 4; row++) {
      if (rnd() > dens * (1 - row * 0.15)) continue;
      const hw = TG.hwAt(s), d = sg * (hw + 8.2 + pitExtra(s, sg) + row * 0.95 + rnd() * 0.4), p = TG.worldAt(s + rnd() * 0.5, d);
      const ea = edgeAt(p.x, p.z);
      if (ea.e < 7.5) continue;
      let inFlat = false; for (const f of flats) if (Math.hypot(p.x - f.x, p.z - f.z) < f.r + 4) inFlat = true;
      if (inFlat) continue;
      spots.push([p.x, heightAt(p.x, p.z), p.z, TG.headingAt(s) + (sg > 0 ? -Math.PI / 2 : Math.PI / 2) + (rnd() - 0.5) * 0.6]);
    }
    const body = new THREE.BoxGeometry(0.4, 1.46, 0.25).translate(0, 0.73, 0);
    const head = new THREE.IcosahedronGeometry(0.12, 0).translate(0, 1.6, 0);
    const bm = new THREE.InstancedMesh(body, new THREE.MeshStandardMaterial({ roughness: 0.85 }), spots.length);
    const hm = new THREE.InstancedMesh(head, new THREE.MeshStandardMaterial({ roughness: 0.7 }), spots.length);
    const shirts = [0xff2d55, 0x3ec1ff, 0xff9f1a, 0x2bd96b, 0xffd23f, 0xf2f2f2, 0x2a3040, 0x1b4f9c, 0x111418, 0x7a2a9a, 0xd0d4dc, 0x9c3b22];
    const skins = [0xe0b090, 0xc58c63, 0x8d5a3b, 0xf0c8a8, 0x5c3a28];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), sc = new THREE.Vector3(), col = new THREE.Color();
    spots.forEach(([x, y, z, a], n) => {
      e.set(0, a, 0); q.setFromEuler(e); const hs = 0.92 + rnd() * 0.16; sc.set(1, hs, 1); p.set(x, y, z); m.compose(p, q, sc);
      bm.setMatrixAt(n, m); hm.setMatrixAt(n, m);
      bm.setColorAt(n, col.set(shirts[Math.floor(rnd() * shirts.length)])); hm.setColorAt(n, col.set(skins[Math.floor(rnd() * skins.length)]));
    });
    scene.add(bm, hm);
    out.crowd = spots.length;
  }

  // ---------------------------------------------------------------- trees (instanced), near and on the horizon
  {
    const trees = [];
    let tries = 0;
    while (trees.length < 1400 && tries++ < 30000) {
      const x = X0 + rnd() * (nx - 1) * RES, z = Z0 + rnd() * (nz - 1) * RES, ea = edgeAt(x, z);
      if (ea.e < 22) continue;
      const clump = fbm(x * 0.01 + 9, z * 0.01 - 4, 3);
      if (clump < 0.52 && rnd() > 0.08) continue;
      let bad = false; for (const f of flats) if (Math.hypot(x - f.x, z - f.z) < f.r + 10) bad = true;
      if (bad) continue;
      trees.push([x, heightAt(x, z), z, 0.7 + rnd() * 0.8, rnd() < 0.45]);
    }
    const R0 = Math.max(B.x1 - B.x0, B.z1 - B.z0) / 2 + M + 40;
    for (let k = 0; k < 900; k++) { const a = rnd() * Math.PI * 2, r = R0 + rnd() * 500; trees.push([MID.x + Math.cos(a) * r, farZ - 1.2, MID.z + Math.sin(a) * r, 1 + rnd() * 1.2, rnd() < 0.6]); }
    const trunk = new THREE.CylinderGeometry(0.18, 0.28, 3, 6).translate(0, 1.5, 0);
    const leafy = mergeGeometries([new THREE.IcosahedronGeometry(2.6, 0).translate(0, 5.2, 0), new THREE.IcosahedronGeometry(2.0, 0).translate(1.2, 4.2, 0.6), new THREE.IcosahedronGeometry(1.9, 0).translate(-1.1, 4.4, -0.7)]);
    const conifer = mergeGeometries([new THREE.ConeGeometry(2.3, 4.5, 8).translate(0, 4.2, 0), new THREE.ConeGeometry(1.7, 3.6, 8).translate(0, 6.4, 0), new THREE.ConeGeometry(1.0, 2.6, 8).translate(0, 8.2, 0)]);
    const decid = trees.filter((t) => !t.at(4)), conif = trees.filter((t) => t.at(4));
    const tm = new THREE.InstancedMesh(trunk, new THREE.MeshStandardMaterial({ color: 0x4a3626, roughness: 1 }), trees.length);
    const dm = new THREE.InstancedMesh(leafy, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true }), decid.length);
    const cm = new THREE.InstancedMesh(conifer, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true }), conif.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), sc = new THREE.Vector3(), col = new THREE.Color();
    trees.forEach(([x, y, z, s], n) => { e.set(0, rnd() * 6.3, 0); q.setFromEuler(e); sc.set(s, s * (0.9 + rnd() * 0.3), s); p.set(x, y - 0.2, z); m.compose(p, q, sc); tm.setMatrixAt(n, m); });
    let a = 0, b = 0;
    for (const [x, y, z, s, isC] of trees) {
      e.set(0, rnd() * 6.3, 0); q.setFromEuler(e); sc.set(s, s * (0.9 + rnd() * 0.3), s); p.set(x, y - 0.2, z); m.compose(p, q, sc);
      if (isC) { cm.setMatrixAt(a, m); cm.setColorAt(a++, col.setHSL(0.3 + rnd() * 0.05, 0.45, 0.16 + rnd() * 0.06)); }
      else { dm.setMatrixAt(b, m); dm.setColorAt(b++, col.setHSL(0.2 + rnd() * 0.09, 0.5, 0.22 + rnd() * 0.1)); }
    }
    for (const o of [tm, dm, cm]) { o.receiveShadow = true; scene.add(o); }
  }

  // ---------------------------------------------------------------- the pits: team tents, trucks, hospitality
  if (paddock.length) {
    const canopy = mergeGeometries([new THREE.ConeGeometry(2.4, 0.9, 4, 1).rotateY(Math.PI / 4).translate(0, 3.1, 0), new THREE.BoxGeometry(3.4, 0.3, 3.4).translate(0, 2.55, 0)]);
    const legs = mergeGeometries([[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]].map(([x, z]) => new THREE.CylinderGeometry(0.04, 0.04, 2.5, 5).translate(x, 1.25, z)));
    const truck = mergeGeometries([new THREE.BoxGeometry(12, 3.4, 2.5).translate(0, 2.2, 0), new THREE.BoxGeometry(2.4, 2.8, 2.45).translate(7.4, 1.9, 0)]);
    const n = riders.length;
    const cm = new THREE.InstancedMesh(canopy, new THREE.MeshStandardMaterial({ roughness: 0.6 }), n);
    const lm = new THREE.InstancedMesh(legs, new THREE.MeshStandardMaterial({ color: 0xcfd4dc, metalness: 0.5, roughness: 0.4 }), n);
    const tk = new THREE.InstancedMesh(truck, new THREE.MeshPhysicalMaterial({ roughness: 0.35, clearcoat: 0.6, metalness: 0.1 }), Math.ceil(n / 2));
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(1, 1, 1), col = new THREE.Color(), p = new THREE.Vector3();
    const slots = paddock.slice().sort((a, b) => a.row - b.row || a.s - b.s);
    for (let i = 0; i < n; i++) {
      const sl = slots[Math.floor(i / 2) % slots.length], off = (i % 2) * 4.2 - 2.1;
      const h = TG.headingAt(sl.s);
      TG.worldAt(sl.s + off, sl.d + 5, 0, p); p.y = heightAt(p.x, p.z);
      e.set(0, h, 0); q.setFromEuler(e); m.compose(p, q, sc);
      cm.setMatrixAt(i, m); lm.setMatrixAt(i, m); cm.setColorAt(i, col.set(riders[i].color));
      if (i % 2 === 0) {
        TG.worldAt(sl.s, sl.d - 1.5, 0, p); p.y = heightAt(p.x, p.z); m.compose(p, q, sc);
        tk.setMatrixAt(i / 2, m); tk.setColorAt(i / 2, col.set(riders[i].color).lerp(new THREE.Color(0xffffff), 0.15));
      }
    }
    for (const o of [cm, lm, tk]) { o.castShadow = true; o.receiveShadow = true; scene.add(o); }
    // bikes on stands under the tents would be nice; a row of pit boards instead (cheap)
  }

  // ---------------------------------------------------------------- start: gate pad, 40 gates that drop, finish gantry
  const gates = [];
  {
    const s0 = gateDs, h = TG.headingAt(s0), y0 = TG.zAt(s0);
    // concrete pad behind the gate
    const padLen = 7, pad = new THREE.Mesh(new THREE.BoxGeometry(padLen, 0.2, 42), new THREE.MeshStandardMaterial({ color: 0x8d8a83, roughness: 0.9 }));
    pad.position.copy(TG.worldAt(s0 - padLen / 2 - 0.6, 0, TG.zAt(s0 - 4) - 0.07)); pad.rotation.y = h; pad.receiveShadow = true; scene.add(pad);
    const steel = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, metalness: 0.7, roughness: 0.35 });
    const plateTex = canvasTex(renderer, 64, 64, (g) => { g.fillStyle = "#f2f2f2"; g.fillRect(0, 0, 64, 64); g.fillStyle = "#ff2d55"; g.fillRect(0, 50, 64, 14); }, { repeat: false });
    const plateMat = new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.5, metalness: 0.2 });
    const pg = new THREE.BoxGeometry(0.06, 0.52, 0.92).translate(0, 0.26, 0);
    for (let g = 0; g < 40; g++) {
      const d = 19.5 - g, piv = new THREE.Group();
      piv.position.copy(TG.worldAt(s0, d, y0 + 0.02)); piv.rotation.order = "YZX"; piv.rotation.y = h;
      const plate = new THREE.Mesh(pg, plateMat); plate.castShadow = true; piv.add(plate);
      scene.add(piv); gates.push(piv);
    }
    // the frame behind the gates
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 41), steel); bar.position.copy(TG.worldAt(s0 - 0.45, 0, y0 + 0.6)); bar.rotation.y = h; bar.castShadow = true; scene.add(bar);
    for (let d = -20; d <= 20; d += 4) { const leg = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.6, 0.1), steel); leg.position.copy(TG.worldAt(s0 - 0.45, d, y0 + 0.3)); scene.add(leg); }
    // gate numbers painted on the pad
    const numTex = canvasTex(renderer, 2048, 64, (g, w, hh) => { g.fillStyle = "rgba(0,0,0,0)"; g.clearRect(0, 0, w, hh); g.fillStyle = "#fff"; g.font = "700 40px Arial"; g.textAlign = "center"; for (let k = 0; k < 40; k++) g.fillText(String(k + 1), (k + 0.5) * w / 40, 46); }, { repeat: false });
    const nums = new THREE.Mesh(new THREE.PlaneGeometry(40, 1.2), new THREE.MeshStandardMaterial({ map: numTex, transparent: true, roughness: 0.9 }));
    nums.rotation.order = "YXZ"; nums.rotation.set(-Math.PI / 2, h - Math.PI / 2, 0);
    nums.rotation.set(0, 0, 0); nums.quaternion.setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)).premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), h + Math.PI / 2));
    nums.position.copy(TG.worldAt(s0 - 5.6, 0, TG.zAt(s0 - 5.6) + 0.05)); scene.add(nums);
    // lap line and the gantry over it (with the moto clock)
    const checker = canvasTex(renderer, 256, 32, (g) => { for (let x = 0; x < 32; x++) for (let y = 0; y < 4; y++) { g.fillStyle = (x + y) % 2 ? "#111" : "#f4f4f4"; g.fillRect(x * 8, y * 8, 8, 8); } }, { repeat: false });
    const lineS = 0.0, hw0 = TG.hwAt(lineS);
    const line = new THREE.Mesh(new THREE.PlaneGeometry(hw0 * 2, 0.8), new THREE.MeshStandardMaterial({ map: checker, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 }));
    line.quaternion.setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)).premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), h + Math.PI / 2));
    line.position.copy(TG.worldAt(lineS + 6, 0, TG.zAt(lineS + 6) + 0.04)); line.visible = false; scene.add(line);
    const truss = new THREE.MeshStandardMaterial({ color: 0x1b2130, metalness: 0.6, roughness: 0.45 });
    const gS = 14, gh = TG.headingAt(gS), ghw = TG.hwAt(gS) + 2.5, gy = TG.zAt(gS);
    for (const sg of [-1, 1]) { const tw = new THREE.Mesh(new THREE.BoxGeometry(1.2, 9, 1.2), truss); tw.position.copy(TG.worldAt(gS, sg * ghw, gy + 4.5)); tw.rotation.y = gh; tw.castShadow = true; scene.add(tw); }
    const banTex = canvasTex(renderer, 2048, 160, (g, w, hh) => {
      g.fillStyle = "#0c1018"; g.fillRect(0, 0, w, hh); g.fillStyle = "#ff2d55"; g.fillRect(0, hh - 14, w, 14);
      g.font = "italic 900 110px 'Titillium Web', Arial, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillStyle = "#fff"; g.fillText("PITWALL  MX  NATIONAL", w / 2, 76);
    }, { repeat: false });
    const ban = new THREE.Mesh(new THREE.BoxGeometry(0.8, 2.2, ghw * 2 + 1.2), [truss, truss, truss, truss, new THREE.MeshStandardMaterial({ map: banTex, emissive: 0xffffff, emissiveMap: banTex, emissiveIntensity: 0.15 }), new THREE.MeshStandardMaterial({ map: banTex })]);
    ban.position.copy(TG.worldAt(gS, 0, gy + 8.6)); ban.rotation.y = gh - Math.PI / 2 + Math.PI / 2; ban.castShadow = true; scene.add(ban);
    ban.rotation.y = gh + Math.PI;
  }
  out.dropGates = (t, gateAt) => {   // gates fall forward when the gate drops; up before it
    const a = Math.min(1, Math.max(0, (t - gateAt) / 0.35));
    for (const g of gates) g.rotation.z = -a * a * 1.45;
  };

  // ---------------------------------------------------------------- big screen (canvas texture, refreshed by the app)
  if (screenAt) {
    const W = 14, Hh = 7.9, c = document.createElement("canvas"); c.width = 1024; c.height = 576;
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const sp = screenAt.p, y = heightAt(sp.x, sp.z);
    const grp = new THREE.Group(); grp.position.set(sp.x, y, sp.z);
    // face the start straight and gate
    const look = TG.worldAt(screenAt.s - 60, 0); grp.lookAt(look.x, y, look.z);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(W + 0.8, Hh + 0.8, 0.6), new THREE.MeshStandardMaterial({ color: 0x14181f, metalness: 0.5, roughness: 0.5 }));
    frame.position.set(0, 4.5 + Hh / 2, 0); frame.castShadow = true; grp.add(frame);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(W, Hh), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
    scr.position.set(0, 4.5 + Hh / 2, 0.31); grp.add(scr);
    for (const x of [-W / 3, W / 3]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(0.6, 4.6, 0.6), frame.material); leg.position.set(x, 2.3, 0); leg.castShadow = true; grp.add(leg); }
    scene.add(grp);
    out.screen = { canvas: c, tex, group: grp };
  }

  // ---------------------------------------------------------------- TV camera towers (positions for the TV shots)
  {
    const spots = [];
    for (let s = 6, k = 0; s < L; s += 36, k++) {
      const kk = TG.kAt(s + 18), side = kk ? -Math.sign(kk) : (k % 2 ? 1 : -1), hw = TG.hwAt(s);
      for (const sg of [side, -side]) {
        const p = TG.worldAt(s, sg * (hw + 10.5 + pitExtra(s, sg))), ea = edgeAt(p.x, p.z);
        if (ea.e < 8) continue;
        const gy = heightAt(p.x, p.z), top = Math.max(gy, TG.zAt(s)) + 4.2 + (k % 3) * 1.4;
        spots.push({ s, side: sg, pos: new THREE.Vector3(p.x, top + 1.6, p.z), ground: gy, top });
        break;
      }
    }
    const legsG = mergeGeometries([[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]].map(([x, z]) => new THREE.CylinderGeometry(0.05, 0.05, 1, 4).translate(x, -0.5, z)));
    const mat = new THREE.MeshStandardMaterial({ color: 0xb8bec8, metalness: 0.6, roughness: 0.4 });
    const legs = new THREE.InstancedMesh(legsG, mat, spots.length), decks = new THREE.InstancedMesh(new THREE.BoxGeometry(2.1, 0.2, 2.1), mat, spots.length);
    const q = new THREE.Quaternion(), p = new THREE.Vector3(), m = new THREE.Matrix4();
    spots.forEach((sp, n) => {
      p.set(sp.pos.x, sp.top, sp.pos.z);
      legs.setMatrixAt(n, m.compose(p, q, new THREE.Vector3(1, sp.top - sp.ground + 0.3, 1)));
      decks.setMatrixAt(n, m.compose(p, q, new THREE.Vector3(1, 1, 1)));
    });
    legs.castShadow = decks.castShadow = true; scene.add(legs, decks);
    out.tvSpots = spots;
  }


  // ---------------------------------------------------------------- v3: the mechanics area (pit lane) beside the start straight
  if (PL) {
    const { entry, box, exit, sg, off, w } = PL, RAMP = Math.min(14, (exit - entry) / 3);
    // lane centre offset beyond the track edge: merges from the edge at the entry, back at the exit
    const offAt = (s) => off * smooth(entry, entry + RAMP, s) * (1 - smooth(exit - RAMP, exit, s));
    const pos = [], col = [], idx = [];
    const cConc = new THREE.Color(0.55, 0.54, 0.5), cLine = new THREE.Color(0.95, 0.95, 0.92), cSkirt = new THREE.Color(0.32, 0.3, 0.27);
    const ds = 1, nS = Math.ceil((exit - entry) / ds);
    for (let k = 0; k <= nS; k++) {
      const s = entry + k * ds, hw = TG.hwAt(s), c = hw + offAt(s), y = TG.zAt(s) + 0.02;
      const dIn = sg * Math.max(hw + 0.2, c - w / 2), dOut = sg * (c + w / 2);
      const pIn = TG.worldAt(s, dIn), pOut = TG.worldAt(s, dOut);
      const gIn = Math.min(y - 0.1, heightAt(pIn.x, pIn.z) - 0.2), gOut = Math.min(y - 0.1, heightAt(pOut.x, pOut.z) - 0.2);
      const line = (s - entry) % 6 < 3 && (Math.abs(s - entry) < 3 || Math.abs(s - exit) < 3) ? cLine : cConc;   // painted speed-limit lines
      pos.push(pIn.x, gIn, pIn.z, pIn.x, y, pIn.z, pOut.x, y, pOut.z, pOut.x, gOut, pOut.z);
      for (const cc of [cSkirt, line, line, cSkirt]) col.push(cc.r, cc.g, cc.b);
      if (k) { const a = (k - 1) * 4, b = k * 4; for (let j = 0; j < 3; j++) idx.push(a + j, b + j, a + j + 1, a + j + 1, b + j, b + j + 1); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals();
    const lane = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }));
    lane.receiveShadow = true; scene.add(lane);
    // the box: pop-up tent, a work stand, tyre stack and a sign board, on the far side of the lane
    const h = TG.headingAt(box), grp = new THREE.Group(), y0 = TG.zAt(box) + 0.02;
    grp.position.copy(TG.worldAt(box, sg * (TG.hwAt(box) + off + w / 2 + 2.2), y0)); grp.rotation.y = h; scene.add(grp);
    const tentM = new THREE.MeshStandardMaterial({ color: 0xff2d55, roughness: 0.6 }), steelM = new THREE.MeshStandardMaterial({ color: 0xcfd4dc, metalness: 0.5, roughness: 0.4 });
    const canopy = new THREE.Mesh(mergeGeometries([new THREE.ConeGeometry(3.1, 1.0, 4, 1).rotateY(Math.PI / 4).translate(0, 3.2, 0), new THREE.BoxGeometry(4.4, 0.32, 4.4).translate(0, 2.6, 0)]), tentM);
    const legs = new THREE.Mesh(mergeGeometries([[-2.1, -2.1], [2.1, -2.1], [-2.1, 2.1], [2.1, 2.1]].map(([x, z]) => new THREE.CylinderGeometry(0.05, 0.05, 2.6, 5).translate(x, 1.3, z))), steelM);
    const bench = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.9, 0.7).translate(0, 0.45, -sg * 1.4), new THREE.MeshStandardMaterial({ color: 0x1b2130, roughness: 0.6 }));
    const tyres = new THREE.Mesh(mergeGeometries([0, 1, 2, 3].map((k) => new THREE.TorusGeometry(0.33, 0.12, 6, 14).rotateX(Math.PI / 2).translate(1.6, 0.12 + k * 0.24, -sg * 0.2))), new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.9 }));
    const signTex = canvasTex(renderer, 512, 128, (c, W, Hh) => { c.fillStyle = "#0c1018"; c.fillRect(0, 0, W, Hh); c.fillStyle = "#ff2d55"; c.fillRect(0, Hh - 14, W, 14); c.fillStyle = "#fff"; c.font = "italic 900 54px 'Titillium Web', Arial, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText("MECHANICS AREA", W / 2, 56); }, { repeat: false });
    const sign = new THREE.Mesh(new THREE.BoxGeometry(4.2, 1.05, 0.08), [steelM, steelM, steelM, steelM, new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.6 }), new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.6 })]);
    sign.position.set(-2.6, 1.6, 0); sign.rotation.y = sg > 0 ? Math.PI / 2 : -Math.PI / 2;
    for (const o of [canopy, legs, bench, tyres, sign]) { o.castShadow = true; o.receiveShadow = true; grp.add(o); }
    // painted box on the lane
    const boxMark = new THREE.Mesh(new THREE.PlaneGeometry(6, w - 0.6), new THREE.MeshStandardMaterial({ color: 0xffd23f, roughness: 0.8, transparent: true, opacity: 0.55, polygonOffset: true, polygonOffsetFactor: -2 }));
    boxMark.position.copy(TG.worldAt(box, sg * (TG.hwAt(box) + off), y0 + 0.01));
    boxMark.quaternion.setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)).premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), h));
    boxMark.receiveShadow = true; scene.add(boxMark);
    PL.offAt = offAt;
  }

  // ---------------------------------------------------------------- v3 weather look: overcast 0..1 (rain), heat 0..1
  const base = { turb: su.turbidity.value, ray: su.rayleigh.value, mie: su.mieCoefficient.value, sunI: sun.intensity, sunC: sun.color.clone(), hemiI: hemi.intensity,
    hemiS: hemi.color.clone(), env: scene.environmentIntensity, fog: fogCol.clone(), near: scene.fog.near, far: scene.fog.far, terr: out.terrainMat.color.clone(), farC: out.farMat.color.clone() };
  const wx = { overcast: -1, heat: -1 };
  const cGrey = new THREE.Color(0x8b939c), cHaze = new THREE.Color(0xe3d6bf), cWarm = new THREE.Color(0xffe2bc), cSkyGrey = new THREE.Color(0xc4ccd6);
  out.setWeather = (overcast, heat) => {
    if (Math.abs(overcast - wx.overcast) < 0.004 && Math.abs(heat - wx.heat) < 0.004) return;
    wx.overcast = overcast; wx.heat = heat;
    const o = overcast, h = heat;
    su.turbidity.value = base.turb + o * 9 + h * 3; su.rayleigh.value = base.ray * (1 - 0.75 * o) * (1 - 0.3 * h); su.mieCoefficient.value = base.mie * (1 + 3 * o + 1.5 * h);
    clouds.material.uniforms.uCover.value = o; clouds.material.uniforms.uDark.value = o * 0.9;
    clouds.visible = true;
    sun.intensity = base.sunI * (1 - 0.8 * o) * (1 + 0.12 * h); sun.color.copy(base.sunC).lerp(cWarm, h * 0.6);
    hemi.intensity = base.hemiI * (1 + 0.6 * o); hemi.color.copy(base.hemiS).lerp(cSkyGrey, o);
    scene.environmentIntensity = base.env * (1 - 0.35 * o);
    fogCol.copy(base.fog).lerp(cGrey, o).lerp(cHaze, h * 0.7); scene.fog.color.copy(fogCol);
    scene.fog.near = base.near * (1 - 0.7 * o) * (1 - 0.4 * h); scene.fog.far = base.far * (1 - 0.72 * o) * (1 - 0.35 * h);
    out.terrainMat.color.copy(base.terr).multiplyScalar(1 - 0.22 * o).lerp(new THREE.Color(1, 0.93, 0.78), h * 0.25);
    out.farMat.color.copy(base.farC).multiplyScalar(1 - 0.3 * o).lerp(new THREE.Color(0.55, 0.52, 0.36), h * 0.35);
    wetU.uHeat.value = h; wetU.uRainGloss.value = o;
  };

  out.update = (time) => { clouds.material.uniforms.time.value = time; };
  return out;
}
