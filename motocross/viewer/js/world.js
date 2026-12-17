// The outdoor national: sky, sun, terrain and the hills beyond, the dirt track (PBR dirt / mud, tyre-marked ruts and
// braking bumps from the wear snapshots), the start (concrete pad, 40-wide gate), the finish gantry and timing tower,
// tuff blocks / hay bales / banners, marshals, spectators, trees, light and TV towers, the mechanics area and paddock.
// Textures and props come from viewer/assets/ (CC0, see viewer/assets/CREDITS.md); everything else is generated here.
import * as THREE from "three";
import { Sky } from "three/addons/objects/Sky.js";
import { smooth, fbm, prng, pbr, tex, TILES } from "./env/util.js";
import { makeFoliage } from "./env/foliage.js";
import { buildStart } from "./env/start.js";
import { buildFurniture } from "./env/furniture.js";
import { buildPits } from "./env/pits.js";

// ------------------------------------------------------------------ small helpers
let seed = 1234567;
export const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// ------------------------------------------------------------------ the world
export function buildWorld({ renderer, scene, TG, riders, gateDs = 1.0, pitLane = null }) {
  const { T, L, NS, STEP } = TG;
  const B = TG.bounds, MID = B.mid;
  const out = {};
  const n0 = scene.children.length;
  const Q = new URLSearchParams(location.search), LOW = Q.get("q") === "low" || Q.get("quality") === "low";
  const r = prng(424242);   // the world's own sequence (the app's rnd() stays as it was)
  TILES.scale = LOW ? 1e4 : 1;

  // ---------------------------------------------------------------- sky, sun, environment light, clouds
  const sky = new Sky(); sky.scale.setScalar(9000);
  const su = sky.material.uniforms;
  su.turbidity.value = 3.2; su.rayleigh.value = 1.25; su.mieCoefficient.value = 0.0035; su.mieDirectionalG.value = 0.8;
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(46), THREE.MathUtils.degToRad(215));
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
        float n = fb(p), cov = smoothstep(0.55 - 0.45 * uCover, 0.8 - 0.3 * uCover, n);
        float deck = uCover * uCover * smoothstep(-0.02, 0.06, d.y);
        float a = max(cov * smoothstep(0.01, 0.16, d.y) * (0.92 + 0.08 * uCover), deck);
        if (a < 0.01) discard;
        float n2 = fb(p + sunDir.xz * 0.15), lit = clamp(1.0 - (n2 - n) * 4.0, 0.45, 1.15);
        vec3 col = mix(vec3(0.6, 0.65, 0.74), vec3(1.0, 0.98, 0.94), lit);
        col = mix(col, vec3(0.36, 0.39, 0.43) * (0.8 + 0.3 * n), uDark);
        gl_FragColor = vec4(col, a);
      }`,
    transparent: true, depthWrite: false, side: THREE.BackSide, fog: false,
  }));
  clouds.renderOrder = -1; clouds.userData.noAO = true; scene.add(clouds);
  out.clouds = clouds;
  // image-based light: the sky above, a green-brown landscape with a darker treeline band below the horizon
  {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene(); const sky2 = new Sky(); sky2.scale.setScalar(100);
    for (const k of ["turbidity", "rayleigh", "mieCoefficient", "mieDirectionalG", "sunPosition"]) sky2.material.uniforms[k].value = su[k].value;
    envScene.add(sky2);
    const g = new THREE.Mesh(new THREE.SphereGeometry(50, 16, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x46552f, side: THREE.BackSide }));
    const band = new THREE.Mesh(new THREE.CylinderGeometry(49, 49, 5, 24, 1, true), new THREE.MeshBasicMaterial({ color: 0x2c3b22, side: THREE.BackSide }));
    band.position.y = 1.5; envScene.add(g, band);
    scene.environment = pmrem.fromScene(envScene, 0, 0.1, 1000).texture;
    pmrem.dispose();
  }
  scene.environmentIntensity = 0.85;
  const hemi = new THREE.HemisphereLight(0xc4dbff, 0x4d5a33, 0.5); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1de, 5.4);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -42, right: 42, top: 42, bottom: -42, near: 150, far: 450 });
  out.shadowOnly = [];
  sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);
  out.sun = sun; out.sunDir = sunDir;
  out.aimSun = (p) => { sun.position.copy(p).addScaledVector(sunDir, 300); sun.target.position.copy(p); };
  const fogCol = new THREE.Color(0x92a6ba);
  scene.fog = new THREE.Fog(fogCol, 450, 7500);

  // ---------------------------------------------------------------- distance field to the track (for terrain, props)
  const M = 190, RES = 3;
  const X0 = B.x0 - M, Z0 = B.z0 - M, nx = Math.ceil((B.x1 + M - X0) / RES) + 1, nz = Math.ceil((B.z1 + M - Z0) / RES) + 1;
  const fd = new Float32Array(nx * nz).fill(1e9), fi = new Int32Array(nx * nz).fill(-1);
  const SP = TG.spur, SPP = SP && SP.P;       // the start fork (SPEC §21): its profile includes the 16 m pad behind the gate
  const fdS = SP ? new Float32Array(nx * nz).fill(1e9) : null, fiS = SP ? new Int32Array(nx * nz).fill(-1) : null;
  const paintField = (P, n, FD, FI) => {
    for (let i = 0; i < n; i += 2) {
      const px = P.x[i], pz = -P.y[i], R = P.width[i] / 2 + 70;
      const ix0 = Math.max(0, Math.floor((px - R - X0) / RES)), ix1 = Math.min(nx - 1, Math.ceil((px + R - X0) / RES));
      const iz0 = Math.max(0, Math.floor((pz - R - Z0) / RES)), iz1 = Math.min(nz - 1, Math.ceil((pz + R - Z0) / RES));
      for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
        const dx = X0 + ix * RES - px, dz = Z0 + iz * RES - pz, dd = dx * dx + dz * dz, c = iz * nx + ix;
        if (dd < FD[c]) { FD[c] = dd; FI[c] = i; }
      }
    }
    for (let c = 0; c < FD.length; c++) FD[c] = Math.sqrt(FD[c]);
  };
  paintField(TG.loop, NS, fd, fi);
  if (SP) paintField(SPP, SP.n, fdS, fiS);
  // distance beyond the track's edge at a grid cell: the loop's or the spur's, whichever is nearer (sp: true when the spur is)
  const edgeCell = (c) => {
    const i = fi[c], k = SP ? fiS[c] : -1;
    const eL = i < 0 ? 1e9 : fd[c] - T.width[i] / 2, eS = k < 0 ? 1e9 : fdS[c] - SPP.width[k] / 2;
    return eS < eL ? { e: eS, i, k, sp: true } : { e: eL, i, k, sp: false };
  };
  function edgeAt(x, z) {
    const ix = Math.round((x - X0) / RES), iz = Math.round((z - Z0) / RES);
    if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) return { e: 1e9, i: -1 };
    const r = edgeCell(iz * nx + ix);
    return r.e >= 1e9 ? { e: 1e9, i: r.i } : { e: r.e, i: r.i >= 0 ? r.i : 0, k: r.k, sp: r.sp };
  }
  out.edgeAt = edgeAt;

  // ---------------------------------------------------------------- the mechanics area (pit lane) and the paddock behind it
  // event.json pit_lane {entry, box, exit, side, offset?} (or track.pit_lane); without one the default lane is still built
  // (SPEC §9: right of the start straight, 15 / 60 / 115) so the paddock always has its lane
  const plSrc = pitLane || T.pit_lane || { entry: 15, box: 60, exit: 115, side: "right" };
  const PL = plSrc && plSrc.exit > plSrc.entry ? { ...plSrc, box: plSrc.box ?? (plSrc.entry + plSrc.exit) / 2, sg: plSrc.side === "left" ? 1 : -1, off: plSrc.offset ?? 6, w: 5 } : null;
  if (PL) { const RAMP = Math.min(14, (PL.exit - PL.entry) / 3); PL.ramp = RAMP; PL.offAt = (s) => PL.off * smooth(PL.entry, PL.entry + RAMP, s) * (1 - smooth(PL.exit - RAMP, PL.exit, s)); }
  // props on the pit side keep clear of the lane, its wall, the team boxes behind it
  const pitExtra = (s, sg) => (PL && sg === PL.sg && s > PL.entry - 10 && s < PL.exit + 10 ? PL.off + PL.w / 2 + 9 : 0);
  out.pitLane = pitLane ? PL : null;
  const farZ = TG.base.reduce((a, b) => a + b, 0) / NS;

  // flat areas (paddock, screen); `worn` = how much the ground there is bare dirt
  const flats = [];
  const paddock = [];
  {
    const sg = PL ? PL.sg : -1, s0 = PL ? PL.entry - 10 : 10, s1 = PL ? PL.exit + 60 : 240;
    for (let s = s0; s < s1; s += 4) for (let row = 0; row < 4; row++) {
      const d = sg * (TG.hwAt(s) + (PL ? PL.off + PL.w / 2 : 0) + 24 + row * 15);
      const p = TG.worldAt(s, d); const e = edgeAt(p.x, p.z).e;
      if (e > 20 + row * 2) paddock.push({ s, d, row, p });
    }
    if (paddock.length) {
      const c = paddock.reduce((a, q) => a.add(q.p), new THREE.Vector3()).multiplyScalar(1 / paddock.length);
      let rr = 0; for (const q of paddock) rr = Math.max(rr, q.p.distanceTo(c));
      flats.push({ x: c.x, z: c.z, r: rr + 8, h: TG.base[Math.round(Math.max(0, paddock[0].s) / STEP) % NS] - 0.3, worn: 0.85 });
    }
  }
  let screenAt = null;
  for (const [s, dd] of [[150, 26], [110, 28], [190, 26], [70, 28], [150, -28]]) {
    const d = Math.sign(dd) * (TG.hwAt(s) + Math.abs(dd) + pitExtra(s, Math.sign(dd))), p = TG.worldAt(s, d);
    if (edgeAt(p.x, p.z).e > 16) { screenAt = { s, d, p }; break; }
  }
  if (screenAt) flats.push({ x: screenAt.p.x, z: screenAt.p.z, r: 10, h: TG.base[Math.round(screenAt.s / STEP) % NS] - 0.3, worn: 0.5 });

  // ---------------------------------------------------------------- the land beyond: rolling hills up to a ridge line
  const XM = X0 + (nx - 1) * RES, ZM = Z0 + (nz - 1) * RES;
  const Rin = Math.min(MID.x - X0, XM - MID.x, MID.z - Z0, ZM - MID.z), Rout = Math.max(Math.hypot(MID.x - X0, MID.z - Z0), Math.hypot(XM - MID.x, ZM - MID.z), Math.hypot(MID.x - X0, ZM - MID.z), Math.hypot(XM - MID.x, MID.z - Z0));
  const R0 = Rout;
  const hillH = (a, rr) => {
    const t = smooth(Rin, Rin + 1000, rr), ca = Math.cos(a), sa = Math.sin(a);
    const ridge = 0.5 + 0.5 * fbm(ca * 2.2 + 11, sa * 2.2 - 4, 4);
    return farZ - 1.5 + t * (22 + 160 * ridge * ridge) * (0.75 + 0.5 * fbm(ca * rr * 0.004, sa * rr * 0.004, 3));
  };
  // ---------------------------------------------------------------- terrain
  const H = new Float32Array(nx * nz), E = new Float32Array(nx * nz);
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const c = iz * nx + ix, x = X0 + ix * RES, z = Z0 + iz * RES, ec = edgeCell(c);
    const e = ec.e;
    E[c] = e;
    const bz = e >= 1e9 ? farZ : ec.sp ? SPP.base[ec.k] : TG.base[ec.i];
    const wf = smooth(30, 170, e);
    let h = bz * (1 - wf) + farZ * wf;
    // spectator banks: the ground rises away from the track, rolling hills further out
    h += smooth(8, 60, e) * (1 - smooth(90, 170, e)) * (1.2 + 2.6 * fbm(x * 0.01 - 2.2, z * 0.01 + 5.3, 3));
    h += smooth(6, 90, e) * (fbm(x * 0.006 + 3.1, z * 0.006 - 1.7, 4) - 0.45) * 16;
    h += (fbm(x * 0.05, z * 0.05, 2) - 0.5) * 0.5 * smooth(2, 12, e);
    for (const f of flats) { const dd = Math.hypot(x - f.x, z - f.z); const w = 1 - smooth(f.r, f.r + 25, dd); h = h * (1 - w) + f.h * w; }
    { const db = Math.min(x - X0, XM - x, z - Z0, ZM - z), wb = 1 - smooth(0, 80, db); if (wb > 0) h = h * (1 - wb) + hillH(Math.atan2(z - MID.z, x - MID.x), Math.hypot(x - MID.x, z - MID.z)) * wb; }
    const nearH = bz - 0.4, w = smooth(2.5, 16, e);
    H[c] = nearH * (1 - w) + h * w;
  }
  // the pit lane sits on the ground beside the start straight: level the terrain under it
  if (PL) {
    for (let s = PL.entry; s <= PL.exit; s += 1.5) {
      const hw = TG.hwAt(s), y = TG.zAt(s) - 0.12;
      for (let dd = hw + 0.5; dd < hw + PL.offAt(s) + PL.w / 2 + 14; dd += 1.5) {
        const p = TG.worldAt(s, PL.sg * dd), ix = Math.round((p.x - X0) / RES), iz = Math.round((p.z - Z0) / RES);
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
          const c = (iz + a) * nx + ix + b; if (c < 0 || c >= H.length) continue;
          if (E[c] > 1) H[c] = Math.min(H[c], y) * 0.5 + y * 0.5;
        }
      }
    }
  }
  function heightAt(x, z) {
    const fx = (x - X0) / RES, fz = (z - Z0) / RES;
    const ix = Math.max(0, Math.min(nx - 2, Math.floor(fx))), iz = Math.max(0, Math.min(nz - 2, Math.floor(fz)));
    const u = Math.min(1, Math.max(0, fx - ix)), v = Math.min(1, Math.max(0, fz - iz)), c = iz * nx + ix;
    return (H[c] * (1 - u) + H[c + 1] * u) * (1 - v) + (H[c + nx] * (1 - u) + H[c + nx + 1] * u) * v;
  }
  out.heightAt = heightAt;

  // ground material: grass (Poly Haven "leafy grass") with large-scale variation, bare dirt where worn
  const GR = pbr("field"), DI = pbr("dirt"), MU = pbr("mud"), DRY = tex("tex/drygrass_diff.jpg", { srgb: true });
  const groundU = { uDry: { value: DRY }, uDirt: { value: DI.map }, uDirtN: { value: DI.normalMap }, uWetG: { value: 0 }, uHeatG: { value: 0 } };
  function groundMaterial() {
    const m = new THREE.MeshStandardMaterial({ map: GR.map, normalMap: GR.normalMap, roughnessMap: GR.arm, normalScale: new THREE.Vector2(0.9, 0.9), vertexColors: true, roughness: 1, metalness: 0 });
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, groundU);
      sh.vertexShader = "attribute float aWorn; varying float vWorn; varying vec2 vWp;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n vWorn = aWorn; vWp = (modelMatrix * vec4(position, 1.0)).xz;");
      sh.fragmentShader = "uniform sampler2D uDry; uniform sampler2D uDirt; uniform sampler2D uDirtN; uniform float uWetG; uniform float uHeatG; varying float vWorn; varying vec2 vWp;\n" +
        `float gh(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
         float gn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(gh(i), gh(i + vec2(1, 0)), f.x), mix(gh(i + vec2(0, 1)), gh(i + vec2(1, 1)), f.x), f.y); }\n` +
        sh.fragmentShader
        .replace("#include <map_fragment>", `
          // two scales of the grass, blended by noise, break up the tiling
          vec2 gu = vWp / 3.2, gu2 = vWp / 11.0;
          float bn = gn(vWp * 0.045) * 0.65 + gn(vWp * 0.17) * 0.35;
          // field grass (two scales against tiling), drier leafy patches by noise, parched in the heat
          vec3 gA = mix(texture2D(map, gu).rgb, texture2D(map, gu2 + 0.37).rgb, 0.35);
          vec3 gB = texture2D(uDry, vWp / 4.0).rgb;
          float dry = smoothstep(0.55, 0.85, bn + gn(vWp * 0.011) * 0.35) * 0.8 + uHeatG * 0.2;
          vec3 grass = mix(gA, gB, clamp(dry, 0.0, 0.9));
          grass *= mix(vec3(0.88, 0.94, 0.86), vec3(1.08, 1.04, 0.94), gn(vWp * 0.02));      // patches: lusher / drier
          grass = mix(grass, grass * vec3(1.1, 1.02, 0.8), uHeatG * 0.35);
          vec3 dirt = texture2D(uDirt, vWp / 2.6).rgb * vec3(0.95, 0.9, 0.86);
          float worn = smoothstep(0.0, 1.0, vWorn + (bn - 0.5) * 0.5);
          diffuseColor.rgb *= mix(grass, dirt, worn);
          diffuseColor.rgb *= mix(1.0, 0.72, uWetG * (0.4 + 0.6 * worn));`)
        .replace("#include <roughnessmap_fragment>", `float roughnessFactor = roughness * mix(0.86 + 0.14 * texture2D(roughnessMap, vWp / 3.2).g, 0.92, worn); roughnessFactor = mix(roughnessFactor, 0.6, uWetG * (0.3 + 0.5 * worn));`)
        .replace("#include <normal_fragment_maps>", THREE.ShaderChunk.normal_fragment_maps.replace("vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;",
          "vec3 mapN = mix(texture2D(normalMap, vWp / 3.2).xyz, texture2D(uDirtN, vWp / 2.6).xyz, worn) * 2.0 - 1.0;"));
    };
    m.customProgramCacheKey = () => "mx-ground";
    return m;
  }
  {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(nx * nz * 3), col = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2), worn = new Float32Array(nx * nz);
    const cc = new THREE.Color();
    for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
      const c = iz * nx + ix, x = X0 + ix * RES, z = Z0 + iz * RES;
      pos[c * 3] = x; pos[c * 3 + 1] = H[c]; pos[c * 3 + 2] = z;
      uv[c * 2] = x / 3.2; uv[c * 2 + 1] = z / 3.2;
      const n = fbm(x * 0.02, z * 0.02, 3);
      cc.setRGB(1, 1, 1).multiplyScalar(0.86 + 0.2 * n);
      // mown stripes in the infield
      if (E[c] > 10 && E[c] < 120) cc.multiplyScalar(0.95 + 0.08 * (Math.floor((x + z * 0.3) / 9) % 2));
      let w = 1 - smooth(1.0, 6, E[c]);
      for (const f of flats) w = Math.max(w, (f.worn ?? 0.55) * (1 - smooth(f.r - 8, f.r + 4, Math.hypot(x - f.x, z - f.z))));
      // foot paths and bare patches on the spectator banks
      w = Math.max(w, smooth(0.66, 0.8, fbm(x * 0.03 + 7, z * 0.03 - 3, 3)) * 0.8 * (1 - smooth(40, 80, E[c])) * smooth(7, 10, E[c]));
      worn[c] = w;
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
    geo.setAttribute("aWorn", new THREE.BufferAttribute(worn, 1));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    const mat = groundMaterial();
    const terrain = new THREE.Mesh(geo, mat); terrain.receiveShadow = true; out.terrainMat = mat;
    scene.add(terrain);
  }

  // the ring of hills starts under the terrain (sunk where the terrain covers it) and meets its edge
  {
    const NA = 160, NR = 26, pos = [], col = [], worn = [], idx = [];
    const cG = new THREE.Color(0.66, 0.72, 0.55), cF = new THREE.Color(0.2, 0.27, 0.17);
    for (let j = 0; j < NR; j++) {
      const rr = Rin * 0.7 + Math.pow(j / (NR - 1), 1.8) * 5400;
      for (let k = 0; k <= NA; k++) {
        const a = (k / NA) * Math.PI * 2, x = MID.x + Math.cos(a) * rr, z = MID.z + Math.sin(a) * rr;
        const inside = x > X0 + 2 && x < XM - 2 && z > Z0 + 2 && z < ZM - 2;
        pos.push(x, hillH(a, rr) - (inside ? 0.8 : 0) - 40 * (1 - smooth(Rin - 90, Rin - 30, rr)), z);
        const forest = smooth(0.4, 0.52, fbm(Math.cos(a) * 6 + rr * 0.002, Math.sin(a) * 6, 3)) * smooth(R0 + 150, R0 + 600, rr);
        const cc = cG.clone().lerp(cF, forest); col.push(cc.r, cc.g, cc.b); worn.push(0);
      }
    }
    for (let j = 0; j < NR - 1; j++) for (let k = 0; k < NA; k++) { const a = j * (NA + 1) + k, b = a + NA + 1; idx.push(a, a + 1, b, a + 1, b + 1, b); }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute("aWorn", new THREE.Float32BufferAttribute(worn, 1));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(pos.filter((_, i) => i % 3 !== 1).map((v) => v / 3.2), 2));
    g.setIndex(idx); g.computeVertexNormals();
    const far = new THREE.Mesh(g, groundMaterial()); far.receiveShadow = false; scene.add(far);
    out.farMat = far.material;
  }

  // ---------------------------------------------------------------- track mesh (ruts and bumps applied from the wear grid)
  const NB = T.wear_bins || 17, ROWS = T.wear_rows || Math.ceil(L);
  // start pad (SPEC §14, §16): no wear there; rendered as concrete behind the gate and hardpack in front of it. With a start fork
  // (SPEC §21) the pad is on the spur (below) and the loop has none.
  const sp = T.start_pad, padA = Array.isArray(sp) ? sp[0] : sp && typeof sp === "object" ? sp.start ?? sp.from ?? 0 : 0;
  const padB = Array.isArray(sp) ? sp[1] : sp && typeof sp === "object" ? sp.end ?? sp.to ?? 12 : 12;
  // how much wear shows at s: 0 on the pad (and 12 m behind it, where the bikes wait), fading in over 4 m after it
  const padK = SP ? () => 1 : (s) => { const w = TG.wrap(s - padA); return 1 - smooth(-13, -11, w) * (1 - smooth(padB - padA, padB - padA + 4, w)); };
  out.startPad = SP ? { from: gateDs - 9, to: gateDs, spur: true } : { from: padA, to: padB };
  // on the spur: hardpack / concrete up to just past the gate
  const spPad = (x) => 1 - smooth(gateDs + 1, gateDs + 12, x);

  const inner = []; for (let k = 0; k <= (NB - 1) * 2; k++) inner.push(-1 + k / (NB - 1));
  const cols = [["side", -1], ["mid", -1], ["shoulder", -1], ...inner.map((u) => ["in", u]), ["shoulder", 1], ["mid", 1], ["side", 1]];
  const nc = cols.length, NSP = SP ? SP.n : 0, NG = NS + NSP, NV = NG * nc;
  const tPos = new Float32Array(NV * 3), tCol = new Float32Array(NV * 3), tUv = new Float32Array(NV * 2);
  const baseY = new Float32Array(NV), baseC = new Float32Array(NV * 3), wearRow = new Int32Array(NV).fill(-1), wearBin = new Float32Array(NV), wearK = new Float32Array(NV);
  const tWet = new Float32Array(NV), tRut = new Float32Array(NV), tPack = new Float32Array(NV), tGrass = new Float32Array(NV);
  // jump faces (steep uphill), lips (crests after a face) and landings, from the profile itself
  const slope = new Float32Array(NS), lip = new Float32Array(NS);
  for (let i = 0; i < NS; i++) slope[i] = (T.z[(i + 1) % NS] - T.z[(i - 1 + NS) % NS]) / (2 * STEP);
  {
    const W = Math.round(1.5 / STEP);
    for (let i = 0; i < NS; i++) {
      let up = 0; for (let k = 1; k <= Math.round(4 / STEP); k++) up = Math.max(up, slope[(i - k + NS) % NS]);
      let isMax = T.z[i] - TG.base[i] > 0.4; for (let k = -W; k <= W && isMax; k++) if (T.z[(i + k + NS) % NS] > T.z[i] + 1e-4) isMax = false;
      if (isMax && up > 0.25) for (let k = -W * 2; k <= W; k++) lip[(i + k + NS) % NS] = Math.max(lip[(i + k + NS) % NS], 1 - Math.abs(k) / (W * 2 + 1));
    }
  }
  out.jumpFaces = [];
  for (let i = 1; i < NS; i++) if (slope[i] > 0.3 && slope[i - 1] <= 0.3) out.jumpFaces.push(i * STEP);
  {
    const c = new THREE.Color(), cPad = new THREE.Color(1.05, 0.98, 0.9);
    // one cross-section per sample of the loop (g < NS) and of the spur (g >= NS; flat, no wear)
    for (let g = 0; g < NG; g++) {
      const isSp = g >= NS, P = isSp ? SPP : TG.loop, i = isSp ? g - NS : g, step = P.step;
      const xs = (i - (isSp ? SP.pre : 0)) * step;        // spur: metres from the gate line
      const s = isSp ? xs : i * step, z = P.z[i], hw = P.width[i] / 2, h = P.heading[i];
      const nxv = -Math.sin(h), nyv = Math.cos(h);
      const sl = isSp ? 0 : slope[i], lp = isSp ? 0 : lip[i];
      const pk = smooth(0.12, 0.45, sl), land = smooth(0.15, 0.5, -sl) * 0.6, pad = isSp ? spPad(xs) : 1 - padK(s);
      const oc = { "-1": TG.outerCols(P, i, -1, hw), "1": TG.outerCols(P, i, 1, hw) };
      const hSide = (sg) => { const b = P.bermK[i]; return b && sg * -Math.sign(b) > 0 ? Math.abs(P.bermH[i]) : 0; };
      cols.forEach(([kind, sg], j) => {
        let d, y;
        if (kind === "in") { d = sg * hw; y = z + TG.liftI(P, i, hw, d); }
        else { const o = oc[sg][kind === "shoulder" ? 0 : kind === "mid" ? 1 : 2]; d = sg * (hw + o[0]); y = o[1]; }
        const v = g * nc + j, o = v * 3;
        tPos[o] = P.x[i] + nxv * d; tPos[o + 1] = y; tPos[o + 2] = -(P.y[i] + nyv * d);
        tUv[v * 2] = d; tUv[v * 2 + 1] = isSp ? 5000 + xs : s;     // metres: the shader scales them
        baseY[v] = y;
        const n = fbm(s * 0.06 + d * 0.2, d * 0.15, 3), n2 = fbm(s * 0.013, d * 0.05 + 3, 2);
        const tb = smooth(0.1, 0.6, kind === "in" ? 0 : hSide(sg));   // the back of a berm is bare dirt
        if (kind === "in") {
          const berm = TG.liftI(P, i, hw, d) > 0.05 ? 1.06 : 1;
          const edge = 1 - 0.12 * smooth(0.7, 1, Math.abs(sg));
          // loamy brown, a touch lighter where it's loose (lips), darker and packed on the faces and in the landings
          c.setRGB(0.98, 0.9, 0.82).multiplyScalar(berm * edge * (0.86 + 0.24 * n) * (0.92 + 0.16 * n2));
          c.multiplyScalar(1 - 0.16 * pk - 0.06 * land + 0.1 * lp);
          if (pad > 0) c.lerp(cPad, pad * 0.7);
          if (!isSp) { wearRow[v] = Math.floor(s) % ROWS; wearBin[v] = (sg + 1) / 2 * (NB - 1); wearK[v] = padK(s); }
          else tRut[v] = 0.2;
          tPack[v] = Math.max(pk, land * 0.6, pad) - lp * 0.6;
        } else if (kind === "shoulder") { c.setRGB(0.88, 0.8, 0.7).multiplyScalar(0.9 + 0.2 * n); tGrass[v] = 0.15 * (1 - tb); }
        else if (kind === "mid") { c.setRGB(0.9, 0.84, 0.75).multiplyScalar(0.88 + 0.25 * n); tGrass[v] = (0.4 + 0.2 * n) * (1 - 0.75 * tb); }
        else { c.setRGB(0.95, 0.95, 0.9).multiplyScalar(0.85 + 0.3 * n); tGrass[v] = (0.75 + 0.25 * n) * (1 - 0.5 * tb); }
        baseC[o] = c.r; baseC[o + 1] = c.g; baseC[o + 2] = c.b;
        tCol[o] = c.r; tCol[o + 1] = c.g; tCol[o + 2] = c.b;
      });
    }
  }
  const tIdx = new Uint32Array((NS + Math.max(0, NSP - 1)) * (nc - 1) * 6);
  {
    let q = 0;
    const strip = (g0, n, closed) => { for (let i = 0; i < (closed ? n : n - 1); i++) { const a = (g0 + i) * nc, b = (g0 + (i + 1) % n) * nc; for (let j = 0; j < nc - 1; j++) { tIdx[q++] = a + j; tIdx[q++] = b + j; tIdx[q++] = a + j + 1; tIdx[q++] = a + j + 1; tIdx[q++] = b + j; tIdx[q++] = b + j + 1; } } };
    strip(0, NS, true); if (SP) strip(NS, NSP, false);
  }
  const tGeo = new THREE.BufferGeometry();
  tGeo.setAttribute("position", new THREE.BufferAttribute(tPos, 3));
  tGeo.setAttribute("color", new THREE.BufferAttribute(tCol, 3));
  tGeo.setAttribute("uv", new THREE.BufferAttribute(tUv, 2));
  tGeo.setAttribute("aWet", new THREE.BufferAttribute(tWet, 1));
  tGeo.setAttribute("aRut", new THREE.BufferAttribute(tRut, 1));
  tGeo.setAttribute("aPack", new THREE.BufferAttribute(tPack, 1));
  tGeo.setAttribute("aGrass", new THREE.BufferAttribute(tGrass, 1));
  tGeo.setIndex(new THREE.BufferAttribute(tIdx, 1));
  tGeo.computeVertexNormals();
  // PBR dirt (Poly Haven "dirt"), mud (Poly Haven "brown mud 02") with moisture, grass on the side slopes;
  // tyre tracks in the worn lines, packed jump faces, bleached blue-groove in the heat
  const trackMat = new THREE.MeshStandardMaterial({ map: DI.map, normalMap: DI.normalMap, roughnessMap: DI.arm, normalScale: new THREE.Vector2(1.1, 1.1), vertexColors: true, roughness: 1, metalness: 0 });
  const wetU = { uHeat: { value: 0 }, uRainGloss: { value: 0 }, uMud: { value: MU.map }, uMudN: { value: MU.normalMap }, uGrass: { value: GR.map } };
  trackMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, wetU);
    sh.vertexShader = "attribute float aWet; attribute float aRut; attribute float aPack; attribute float aGrass; varying float vWet; varying float vRut; varying float vPack; varying float vGrass; varying vec2 vSD; varying vec2 vWp;\n" +
      sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n vWet = aWet; vRut = aRut; vPack = aPack; vGrass = aGrass; vSD = uv; vWp = (modelMatrix * vec4(position, 1.0)).xz;");
    sh.fragmentShader = "uniform float uHeat; uniform float uRainGloss; uniform sampler2D uMud; uniform sampler2D uMudN; uniform sampler2D uGrass; varying float vWet; varying float vRut; varying float vPack; varying float vGrass; varying vec2 vSD; varying vec2 vWp;\n" +
      `float th(float n){ return fract(sin(n) * 43758.5453); }
       float th2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
       float tn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(th2(i), th2(i + vec2(1, 0)), f.x), mix(th2(i + vec2(0, 1)), th2(i + vec2(1, 1)), f.x), f.y); }
       // tyre tracks: a few lines that wander slowly along the track, each with a knobby chevron print
       float tyre(vec2 sd){
         float m = 0.0;
         for (int k = 0; k < 4; k++) {
           float fk = float(k);
           float c = (th(fk * 7.13) - 0.5) * 1.6 + sin(sd.y * (0.05 + 0.03 * fk) + fk * 2.3) * 0.5 + sin(sd.y * 0.21 + fk) * 0.12;
           float dd = sd.x * 0.42 - c;  dd = dd - floor(dd + 0.5);   // repeats across the width
           float band = 1.0 - smoothstep(0.035, 0.06, abs(dd));
           float knob = step(0.45, fract(sd.y * 7.0 + abs(dd) * 30.0 + fk * 0.37));
           m = max(m, band * (0.55 + 0.45 * knob) * step(0.35, tn(vec2(sd.y * 0.08, fk * 3.1))));
         }
         return m;
       }\n` +
      sh.fragmentShader
      .replace("#include <map_fragment>", `
        vec2 tuv = vSD / 2.4;
        float wet = clamp(vWet, 0.0, 1.0), mudK = smoothstep(0.3, 0.85, wet);
        vec4 dA = texture2D(map, tuv), dB = texture2D(map, tuv * 0.31 + 0.5);
        float bn = tn(vSD * vec2(0.35, 0.12));
        vec3 dirt = mix(dA.rgb, dB.rgb, 0.35 + 0.3 * bn);
        vec3 mud = texture2D(uMud, tuv * 1.2).rgb * vec3(1.05, 0.95, 0.85);
        vec3 grass = texture2D(uGrass, vWp / 3.2).rgb * vec3(0.9, 0.85, 0.7);
        vec3 surf = mix(dirt, mud, mudK);
        surf = mix(surf, grass, clamp(vGrass - mudK * 0.3, 0.0, 1.0) * smoothstep(0.25, 0.6, tn(vWp * 0.4) + vGrass * 0.4));
        // macro variation: loamy / dusty patches, clods, a darker packed line where the bikes go
        float m1 = tn(vSD * vec2(0.55, 0.22)), m2 = tn(vSD * vec2(2.3, 1.2) + 5.0);
        float clod = smoothstep(0.74, 0.9, tn(vSD * vec2(8.0, 6.5) + 13.0)) * (1.0 - vGrass);
        float traffic = clamp(0.3 + vRut * 2.5, 0.0, 1.0) * (1.0 - clamp(vPack, 0.0, 1.0) * 0.5);
        surf *= (0.8 + 0.34 * m1 + 0.16 * (m2 - 0.5)) * (1.0 - 0.3 * clod * (1.0 - mudK * 0.7));
        surf *= vec3(1.1, 0.97, 0.84);
        diffuseColor.rgb *= surf * 1.3;
        float ty = tyre(vSD) * traffic * (1.0 - vGrass);
        diffuseColor.rgb *= 1.0 - 0.3 * ty;
        diffuseColor.rgb *= 1.0 - 0.12 * clamp(vRut * 3.0, 0.0, 1.0) * (1.0 - vGrass);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.5, 0.4, 0.31), smoothstep(0.1, 0.95, wet));       // wet: darker, browner
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.85, 0.88, 0.92), smoothstep(0.85, 1.0, wet));   // standing water
        diffuseColor.rgb *= 1.0 + uHeat * 0.16 * (1.0 - smoothstep(0.04, 0.2, wet)) * (0.5 + traffic);   // blue-groove line bakes lighter
        diffuseColor.rgb *= 1.0 - 0.08 * clamp(vPack, 0.0, 1.0);`)
      .replace("#include <roughnessmap_fragment>", `
        float roughnessFactor = roughness * mix(texture2D(roughnessMap, tuv).g, 0.85, 0.3);
        roughnessFactor -= 0.12 * clamp(vPack, 0.0, 1.0) + 0.1 * ty + uHeat * 0.08 * traffic;
        roughnessFactor = mix(roughnessFactor, 0.5, smoothstep(0.35, 1.0, wet) * (0.7 + 0.3 * uRainGloss));
        roughnessFactor = mix(roughnessFactor, 0.22, smoothstep(0.9, 1.0, wet) * uRainGloss * smoothstep(0.45, 0.7, tn(vSD * vec2(0.5, 0.3) + 9.0)));   // puddles`)
      .replace("#include <normal_fragment_maps>", THREE.ShaderChunk.normal_fragment_maps.replace("vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;",
        `vec3 mapN = mix(texture2D(normalMap, tuv).xyz, texture2D(uMudN, tuv * 1.2).xyz, mudK) * 2.0 - 1.0;
         mapN.xy *= 1.0 - 0.45 * clamp(vPack, 0.0, 1.0) - 0.7 * smoothstep(0.85, 1.0, wet);
         mapN.x += ty * 0.35 * sin(vSD.y * 44.0);
         mapN.xy += clod * vec2(tn(vSD * 9.0) - 0.5, tn(vSD * 9.0 + 3.0) - 0.5) * 1.5;`));
  };
  trackMat.customProgramCacheKey = () => "mx-track-pbr";
  trackMat.envMapIntensity = 0.65;
  const trackMesh = new THREE.Mesh(tGeo, trackMat); trackMesh.receiveShadow = true; trackMesh.castShadow = false;
  scene.add(trackMesh);
  out.trackMesh = trackMesh;
  {
    // a coarse copy of the track surface that casts the shadow (the real mesh only receives), loop and spur
    const pc = [-1, -0.5, 0, 0.5, 1], pos = [], idx = [];
    const add = (P, n, closed, STR) => {
      const rows = Math.ceil(n / STR), base0 = pos.length / 3;
      for (let rr = 0; rr < rows; rr++) {
        const i = Math.min(n - 1, rr * STR), z = P.z[i], hw = P.width[i] / 2, h = P.heading[i], nxv = -Math.sin(h), nyv = Math.cos(h);
        pc.forEach((u) => { const d = u * hw; pos.push(P.x[i] + nxv * d, z + TG.liftI(P, i, hw, d) - 0.2, -(P.y[i] + nyv * d)); });
      }
      for (let rr = 0; rr < (closed ? rows : rows - 1); rr++) { const a0 = base0 + rr * pc.length, b0 = base0 + ((rr + 1) % rows) * pc.length; for (let j = 0; j < pc.length - 1; j++) idx.push(a0 + j, b0 + j, a0 + j + 1, a0 + j + 1, b0 + j, b0 + j + 1); }
    };
    add(TG.loop, NS, true, 2); if (SP) add(SPP, SP.n, false, 2);
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    const proxy = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })); proxy.castShadow = true; proxy.receiveShadow = false;
    proxy.visible = false; proxy.matrixAutoUpdate = false; scene.add(proxy); out.trackShadowProxy = proxy; out.shadowOnly.push(proxy);
  }
  // wear: rut grid and bump grid (Uint8, rows x bins); depth = v / 255 * 0.38 m, bumps = v / 255
  const wearState = { rut: new Float32Array(ROWS * NB), bump: new Float32Array(ROWS * NB) };
  out.wearState = wearState;
  wearState.moist = new Float32Array(ROWS * NB);
  const rowPad = new Float32Array(ROWS); for (let rw = 0; rw < ROWS; rw++) rowPad[rw] = padK(rw + 0.5);
  out.applyWear = function (snap, keepRut = 1, keepBump = 1) {
    const R = wearState.rut, Bm = wearState.bump, Mo = wearState.moist;
    if (!snap) { R.fill(0); Bm.fill(0); }
    else for (let c = 0; c < R.length; c++) { const k = rowPad[Math.floor(c / NB)]; R[c] = snap.rut[c] / 255 * 0.38 * keepRut * k; Bm[c] = snap.bump[c] / 255 * keepBump * k; }
    const hasM = !!(snap && snap.moisture);
    let mSum = 0;
    if (hasM) for (let c = 0; c < Mo.length; c++) { Mo[c] = snap.moisture[c] / 255; mSum += Mo[c]; } else Mo.fill(0);
    const mMean = hasM ? mSum / Mo.length : 0;
    wearState.moistMean = mMean;
    const lerpW = (G, row, b) => { const b0 = Math.floor(b), b1 = Math.min(NB - 1, b0 + 1), u = b - b0; return G[row * NB + b0] * (1 - u) + G[row * NB + b1] * u; };
    for (let v = 0; v < NS * nc; v++) {
      const row = wearRow[v], o = v * 3;
      if (row < 0) continue;
      const i = Math.floor(v / nc), s = i * STEP, fr = s - Math.floor(s), row2 = (row + 1) % ROWS, b = wearBin[v], wk = wearK[v];
      const rut = (lerpW(R, row, b) * (1 - fr) + lerpW(R, row2, b) * fr) * wk;
      const bump = (lerpW(Bm, row, b) * (1 - fr) + lerpW(Bm, row2, b) * fr) * wk;
      const phase = Math.sin(s * (2 * Math.PI / 1.5) + b * 0.35);
      tPos[o + 1] = baseY[v] - rut * 0.9 + bump * 0.12 * (0.5 + 0.5 * phase);
      const dark = 1 - Math.min(0.42, rut / 0.38 * 0.5) - bump * 0.1 * (0.5 - 0.5 * phase);
      const churn = 1 - bump * 0.06;
      tCol[o] = baseC[o] * dark * churn; tCol[o + 1] = baseC[o + 1] * dark * churn; tCol[o + 2] = baseC[o + 2] * dark * churn * 0.97;
      tRut[v] = rut / 0.38 + bump * 0.5;
      tWet[v] = hasM ? Math.min(1, lerpW(Mo, row, b) * (1 - fr) + lerpW(Mo, row2, b) * fr + rut * 0.8) : 0;
    }
    if (hasM) { for (let v = 0; v < NV; v++) if (wearRow[v] < 0) tWet[v] = mMean * 0.85; }
    else tWet.fill(0);
    groundU.uWetG.value = mMean;
    tGeo.attributes.aWet.needsUpdate = true; tGeo.attributes.aRut.needsUpdate = true;
    tGeo.attributes.position.needsUpdate = true; tGeo.attributes.color.needsUpdate = true;
    tGeo.computeVertexNormals();
  };
  out.wearHeight = (s, d) => {   // how much the wear lowers/raises the surface under (s, d), for posing the wheels
    if (TG.onSpur(s)) return 0;   // the start straight has no wear
    const hw = TG.hwAt(s), row = Math.floor(TG.mod(s)) % ROWS, b = Math.round((Math.max(-1, Math.min(1, d / hw)) + 1) / 2 * (NB - 1));
    return (-wearState.rut[row * NB + b] * 0.9 + wearState.bump[row * NB + b] * 0.06) * rowPad[row];
  };

  // ---------------------------------------------------------------- everything built on and around the track
  const ctx = { renderer, scene, TG, SP, spPad, r, LOW, edgeAt, heightAt, flats, pitExtra, PL, paddock, riders, farZ, gateDs, slope, lip, padA, padB, out, MID, R0, hillH, X0, Z0, nx, nz, RES };
  const start = buildStart(ctx);
  out.dropGates = start.dropGates;
  const furn = buildFurniture(ctx);
  out.tvSpots = furn.tvSpots; out.crowd = furn.crowd;
  buildPits(ctx);

  // ---------------------------------------------------------------- trees: woods around the site, a treeline on the hills
  {
    const trees = [];
    let tries = 0;
    const nearN = LOW ? 700 : 1500;
    while (trees.length < nearN && tries++ < 40000) {
      const x = X0 + r() * (nx - 1) * RES, z = Z0 + r() * (nz - 1) * RES, ea = edgeAt(x, z);
      if (ea.e < 24) continue;
      const clump = fbm(x * 0.01 + 9, z * 0.01 - 4, 3);
      if (clump < 0.5 && r() > 0.06) continue;
      let bad = false; for (const f of flats) if (Math.hypot(x - f.x, z - f.z) < f.r + 12) bad = true;
      if (PL && bad === false) { const pe = edgeAt(x, z); if (pe.i >= 0 && pe.i * STEP > PL.entry - 30 && pe.i * STEP < PL.exit + 70 && pe.e < 90) bad = true; }
      if (bad) continue;
      const kind = clump > 0.62 ? (r() < 0.7 ? 1 : 0) : r() < 0.25 ? 2 : r() < 0.3 ? 1 : 0;
      trees.push({ x, y: heightAt(x, z), z, s: kind === 2 ? 0.8 + r() * 0.7 : 0.75 + r() * 0.65, kind, near: ea.e < 60 });
    }
    // the treeline: woods on the near hills (the hills' own colour says "forest" further out)
    const farN = LOW ? 900 : 3200;
    for (let k = 0, tr = 0; k < farN && tr < 40000; tr++) {
      const a = r() * Math.PI * 2, rr = R0 + 30 + Math.pow(r(), 1.3) * 1300;
      // woods where the hills are dark (forest), a scatter of hedgerow trees elsewhere
      if (fbm(Math.cos(a) * 6 + rr * 0.002, Math.sin(a) * 6, 3) < 0.38 && r() > 0.12) continue;
      trees.push({ x: MID.x + Math.cos(a) * rr, y: hillH(a, rr) - 0.5, z: MID.z + Math.sin(a) * rr, s: 1.3 + r() * 1.2, kind: r() < 0.5 ? 1 : 0, far: true });
      k++;
    }
    out.foliage = makeFoliage(renderer, scene, trees, { quality: LOW ? "low" : "high" });
  }

  // ---------------------------------------------------------------- big screen (canvas texture, refreshed by the app)
  if (screenAt) {
    const W = 14, Hh = 7.9, c = document.createElement("canvas"); c.width = 1024; c.height = 576;
    const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace;
    const sp2 = screenAt.p, y = heightAt(sp2.x, sp2.z);
    const grp = new THREE.Group(); grp.position.set(sp2.x, y, sp2.z);
    const look = TG.worldAt(screenAt.s - 60, 0); grp.lookAt(look.x, y, look.z);
    const frameM = new THREE.MeshStandardMaterial({ color: 0x14181f, metalness: 0.5, roughness: 0.5 });
    const frame = new THREE.Mesh(new THREE.BoxGeometry(W + 0.8, Hh + 0.8, 0.6), frameM);
    frame.position.set(0, 4.5 + Hh / 2, 0); frame.castShadow = true; grp.add(frame);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(W, Hh), new THREE.MeshBasicMaterial({ map: tx, toneMapped: false }));
    scr.position.set(0, 4.5 + Hh / 2, 0.31); grp.add(scr);
    // a trailer-mounted screen: truss legs, outriggers, the trailer under it
    for (const x of [-W / 3, W / 3]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(0.5, 4.6, 0.5), frameM); leg.position.set(x, 2.3, 0); leg.castShadow = true; grp.add(leg); }
    const trailer = new THREE.Mesh(new THREE.BoxGeometry(9, 1.1, 2.4), new THREE.MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.6, metalness: 0.4 }));
    trailer.position.set(0, 0.9, -0.6); trailer.castShadow = true; grp.add(trailer);
    for (const x of [-1.2, 1.2]) { const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.3, 14).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 })); wh.position.set(x, 0.4, -0.6 + 1.25); grp.add(wh); const w2 = wh.clone(); w2.position.z = -0.6 - 1.25; grp.add(w2); }
    scene.add(grp);
    out.screen = { canvas: c, tex: tx, group: grp };
  }

  // ---------------------------------------------------------------- weather look: overcast 0..1 (rain), heat 0..1
  const base = { turb: su.turbidity.value, ray: su.rayleigh.value, mie: su.mieCoefficient.value, sunI: sun.intensity, sunC: sun.color.clone(), hemiI: hemi.intensity,
    hemiS: hemi.color.clone(), env: scene.environmentIntensity, fog: fogCol.clone(), near: scene.fog.near, far: scene.fog.far, terr: out.terrainMat.color.clone(), farC: out.farMat.color.clone() };
  const wx = { overcast: -1, heat: -1 };
  const cGrey = new THREE.Color(0x8b939c), cHaze = new THREE.Color(0xe0d4bd), cWarm = new THREE.Color(0xffe0b8), cSkyGrey = new THREE.Color(0xc4ccd6);
  out.setWeather = (overcast, heat) => {
    if (Math.abs(overcast - wx.overcast) < 0.004 && Math.abs(heat - wx.heat) < 0.004) return;
    wx.overcast = overcast; wx.heat = heat;
    const o = overcast, h = heat;
    su.turbidity.value = base.turb + o * 9 + h * 4; su.rayleigh.value = base.ray * (1 - 0.75 * o) * (1 - 0.3 * h); su.mieCoefficient.value = base.mie * (1 + 3 * o + 1.8 * h);
    clouds.material.uniforms.uCover.value = o; clouds.material.uniforms.uDark.value = o * 0.9;
    sun.intensity = base.sunI * (1 - 0.8 * o) * (1 + 0.1 * h); sun.color.copy(base.sunC).lerp(cWarm, h * 0.55);
    hemi.intensity = base.hemiI * (1 + 0.6 * o); hemi.color.copy(base.hemiS).lerp(cSkyGrey, o);
    scene.environmentIntensity = base.env * (1 - 0.35 * o);
    fogCol.copy(base.fog).lerp(cGrey, o).lerp(cHaze, h * 0.7); scene.fog.color.copy(fogCol);
    scene.fog.near = base.near * (1 - 0.7 * o) * (1 - 0.45 * h); scene.fog.far = base.far * (1 - 0.72 * o) * (1 - 0.4 * h);
    out.terrainMat.color.copy(base.terr).multiplyScalar(1 - 0.2 * o);
    out.farMat.color.copy(base.farC).multiplyScalar(1 - 0.25 * o);
    groundU.uHeatG.value = h;
    wetU.uHeat.value = h; wetU.uRainGloss.value = o;
  };

  for (const o of scene.children.slice(n0)) o.traverse((x) => { x.userData.env = 1; });
  out.update = (time) => {
    clouds.material.uniforms.time.value = time;
    out.foliage && out.foliage.update(time);
    for (const f of out._tick || []) f(time);
  };
  return out;
}
