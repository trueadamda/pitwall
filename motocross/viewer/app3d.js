// PITWALL Supercross: 3D replay viewer (three.js, same version as the Pitwall site).
// Plays replays/race.json from run_race.py: a floodlit stadium, the track built from the sim's own height profile
// and banked berms, bikes that lean, pitch, fly and crash, a director that cuts between broadcast cameras.
import * as THREE from "three";

const $ = (id) => document.getElementById(id);
const rep = await (await fetch("replays/race.json", { cache: "no-store" })).json();
const T = rep.track, L = T.length, STEP = T.step, NS = T.x.length, HZ = rep.frame_hz, FR = rep.frames;
const T_END = FR[FR.length - 1][0], F = Object.fromEntries(rep.fields.map((f, i) => [f, i]));
const BERM_W = rep.berm ? rep.berm.width : 3, BERM_TAN = Math.tan(rep.berm ? rep.berm.bank : 0.436);
const wrap = (ds) => ((ds % L) + L * 1.5) % L - L / 2;
const mod = (s) => ((s % L) + L) % L;

// ------------------------------------------------------------------ track lookups
function idxf(s) { const f = mod(s) / STEP; const i = Math.floor(f) % NS; return [i, (i + 1) % NS, f - Math.floor(f)]; }
const lerpArr = (A, s) => { const [i, j, u] = idxf(s); return A[i] * (1 - u) + A[j] * u; };
const zAt = (s) => lerpArr(T.z, s), hwAt = (s) => lerpArr(T.width, s) / 2;
function headingAt(s) { const [i, j, u] = idxf(s); let a = T.heading[i], b = T.heading[j]; while (b - a > Math.PI) b -= 2 * Math.PI; while (b - a < -Math.PI) b += 2 * Math.PI; return a + (b - a) * u; }
const kAt = (s) => T.kappa[idxf(s)[0]];
function bermLift(k, hw, d) {   // how far the banked outer band of a turn rises above the track at offset d
  if (!k) return 0;
  const od = d * -Math.sign(k), start = hw - BERM_W;
  return od > start ? BERM_TAN * (Math.min(od, hw) - start) : 0;
}
function worldAt(s, d, up = 0) {   // track coords -> three.js (x, height, -y)
  const [i, j, u] = idxf(s), h = headingAt(s);
  const x = T.x[i] * (1 - u) + T.x[j] * u - Math.sin(h) * d, y = T.y[i] * (1 - u) + T.y[j] * u + Math.cos(h) * d;
  return new THREE.Vector3(x, up, -y);
}

// ------------------------------------------------------------------ renderer, scene, lights
const canvas = $("gl");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05070d);
scene.fog = new THREE.Fog(0x05070d, 140, 420);
const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.2, 1500);

scene.add(new THREE.HemisphereLight(0x5a6a90, 0x2a1a10, 0.9));
const key = new THREE.DirectionalLight(0xfff2dc, 2.2);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 1, far: 220 });
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.03;
scene.add(key, key.target);

// bounds of the track in world space
let bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9;
for (let i = 0; i < NS; i++) { bx0 = Math.min(bx0, T.x[i]); bx1 = Math.max(bx1, T.x[i]); bz0 = Math.min(bz0, -T.y[i]); bz1 = Math.max(bz1, -T.y[i]); }
const MID = new THREE.Vector3((bx0 + bx1) / 2, 0, (bz0 + bz1) / 2);

// ------------------------------------------------------------------ textures
function canvasTex(w, h, draw, repeat = true) {
  const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
let seed = 12345; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const dirtTex = canvasTex(512, 512, (g, w, h) => {
  g.fillStyle = "#8a7360"; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 9000; i++) { const v = 90 + rnd() * 90; g.fillStyle = `rgba(${v},${v * 0.82},${v * 0.66},${0.25 + rnd() * 0.35})`; g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 3, 1 + rnd() * 3); }
  for (let i = 0; i < 40; i++) { g.strokeStyle = `rgba(40,28,18,${0.12 + rnd() * 0.12})`; g.lineWidth = 2 + rnd() * 5; const x = rnd() * w; g.beginPath(); g.moveTo(x, 0); g.bezierCurveTo(x + (rnd() - 0.5) * 40, h / 3, x + (rnd() - 0.5) * 40, 2 * h / 3, x + (rnd() - 0.5) * 30, h); g.stroke(); }
});
const floorTex = canvasTex(256, 256, (g, w, h) => {
  g.fillStyle = "#4a3a2e"; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 3000; i++) { const v = 50 + rnd() * 50; g.fillStyle = `rgba(${v},${v * 0.8},${v * 0.65},0.5)`; g.fillRect(rnd() * w, rnd() * h, 2, 2); }
});
floorTex.repeat.set(40, 40);

// ------------------------------------------------------------------ track mesh
// Cross-section per sample: floor, side slope, shoulder (tuff blocks), 13 columns across the riding surface.
(function buildTrack() {
  const inner = [];
  for (let k = 0; k <= 12; k++) inner.push(-1 + (2 * k) / 12);
  const cols = [["floor", -1, 4.5], ["side", -1, 2.0], ["edge", -1, 0.7], ...inner.map((c) => ["in", c, 0]), ["edge", 1, 0.7], ["side", 1, 2.0], ["floor", 1, 4.5]];
  const nc = cols.length;
  const pos = new Float32Array(NS * nc * 3), col = new Float32Array(NS * nc * 3), uv = new Float32Array(NS * nc * 2);
  const c = new THREE.Color();
  for (let i = 0; i < NS; i++) {
    const s = i * STEP, z = T.z[i], hw = T.width[i] / 2, k = T.kappa[i], h = T.heading[i];
    const nx = -Math.sin(h), ny = Math.cos(h);
    const edgeL = z + bermLift(k, hw, hw), edgeR = z + bermLift(k, hw, -hw);
    cols.forEach(([kind, sg, extra], j) => {
      const d = kind === "in" ? sg * hw : sg * (hw + extra);
      let y;
      if (kind === "in") y = z + bermLift(k, hw, d);
      else { const e = sg > 0 ? edgeL : edgeR; y = kind === "edge" ? e : kind === "side" ? e * 0.5 : -0.02; }
      const o = (i * nc + j) * 3;
      pos[o] = T.x[i] + nx * d; pos[o + 1] = y; pos[o + 2] = -(T.y[i] + ny * d);
      uv[(i * nc + j) * 2] = d / 5; uv[(i * nc + j) * 2 + 1] = s / 5;
      // dirt: darker in the ruts near the middle, lighter on the berm, darker on the side slopes
      const rut = kind === "in" ? 0.92 + 0.08 * Math.abs(Math.sin(sg * 6.0 + s * 0.05)) : 1;
      const berm = kind === "in" && bermLift(k, hw, d) > 0.05 ? 1.12 : 1;
      if (kind === "in") c.setRGB(0.62 * rut * berm, 0.43 * rut * berm, 0.29 * rut * berm);
      else if (kind === "edge") c.setRGB(0.55, 0.38, 0.26);
      else if (kind === "side") c.setRGB(0.42, 0.29, 0.2);
      else c.setRGB(0.34, 0.25, 0.18);
      col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
    });
  }
  const idx = [];
  for (let i = 0; i < NS; i++) {
    const a = i * nc, b = ((i + 1) % NS) * nc;
    for (let j = 0; j < nc - 1; j++) { idx.push(a + j, b + j, a + j + 1, a + j + 1, b + j, b + j + 1); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: dirtTex, vertexColors: true, roughness: 0.97, metalness: 0, side: THREE.DoubleSide }));
  mesh.receiveShadow = true;
  scene.add(mesh);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(bx1 - bx0 + 140, bz1 - bz0 + 140), new THREE.MeshStandardMaterial({ map: floorTex, color: 0x6b5442, roughness: 1 }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(MID.x, -0.05, MID.z); floor.receiveShadow = true;
  scene.add(floor);

  // tuff blocks along both edges
  const blocks = [];
  for (let s = 0; s < L; s += 1.3) for (const sg of [-1, 1]) blocks.push([s, sg]);
  const bg = new THREE.BoxGeometry(1.15, 0.5, 0.55);
  const inst = new THREE.InstancedMesh(bg, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }), blocks.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3(1, 1, 1);
  blocks.forEach(([s, sg], n) => {
    const hw = hwAt(s), d = sg * (hw + 0.45), k = kAt(s), p = worldAt(s, d, zAt(s) + bermLift(k, hw, sg * hw) + 0.25);
    e.set(0, headingAt(s), 0); q.setFromEuler(e); m.compose(p, q, sc); inst.setMatrixAt(n, m);
    const v = 0.78 + rnd() * 0.12; inst.setColorAt(n, new THREE.Color(v, v * 0.92, v * 0.7));
  });
  inst.castShadow = true; inst.receiveShadow = true;
  scene.add(inst);
})();

// ------------------------------------------------------------------ start gate, finish line, section boards
const checker = canvasTex(256, 64, (g, w, h) => { for (let x = 0; x < 16; x++) for (let y = 0; y < 4; y++) { g.fillStyle = (x + y) % 2 ? "#111" : "#f4f4f4"; g.fillRect(x * 16, y * 16, 16, 16); } }, false);
(function startArea() {
  const hw = hwAt(0), h = headingAt(0);
  const line = new THREE.Mesh(new THREE.PlaneGeometry(1.2, hw * 2), new THREE.MeshStandardMaterial({ map: checker, roughness: 0.8 }));
  line.rotation.set(-Math.PI / 2, 0, h + Math.PI / 2); line.position.copy(worldAt(0, 0, zAt(0) + 0.03)); line.receiveShadow = true;
  scene.add(line);
  // finish gantry with a checkered banner
  const post = new THREE.MeshStandardMaterial({ color: 0x1c2230, roughness: 0.6, metalness: 0.4 });
  for (const sg of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.4, 6.5, 0.4), post); p.position.copy(worldAt(0, sg * (hw + 1.4), 3.25)); p.castShadow = true; scene.add(p); }
  const ban = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.3, hw * 2 + 3.2), [post, post, post, post, new THREE.MeshStandardMaterial({ map: checker }), new THREE.MeshStandardMaterial({ map: checker })]);
  ban.position.copy(worldAt(0, 0, 6)); ban.rotation.y = h; ban.castShadow = true; scene.add(ban);
  // the start gate: a row of drop-down gates just behind the line
  const gateMat = new THREE.MeshStandardMaterial({ color: 0xd8dde6, metalness: 0.6, roughness: 0.35 });
  for (let k = -5; k <= 5; k++) { const gt = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.5, 0.9), gateMat); gt.position.copy(worldAt(-1.2, k * 0.92, 0.25)); gt.rotation.y = h; gt.userData.gate = true; scene.add(gt); }
})();
function labelBoard(text, w = 6) {
  const tex = canvasTex(512, 96, (g, W, H) => { g.fillStyle = "#0c1018"; g.fillRect(0, 0, W, H); g.fillStyle = "#ff2d55"; g.fillRect(0, 0, 12, H); g.fillStyle = "#fff"; g.font = "900 54px 'Titillium Web', sans-serif"; g.fillText(text.toUpperCase(), 32, 68); }, false);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 96 / 512), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }));
  return m;
}
for (const sec of T.sections) {
  if (sec.kind !== "S") continue;
  const s = sec.start + 3, hw = hwAt(s), b = labelBoard(sec.label.split("·")[0].trim());
  b.position.copy(worldAt(s, -(hw + 3.2), 2.2)); b.rotation.y = headingAt(s) - Math.PI / 2 + 0.5; scene.add(b);
  const leg = new THREE.Mesh(new THREE.BoxGeometry(0.15, 2, 0.15), new THREE.MeshStandardMaterial({ color: 0x222833 })); leg.position.copy(worldAt(s, -(hw + 3.2), 1)); scene.add(leg);
}

// ------------------------------------------------------------------ stadium: stands, crowd, LED boards, floodlights
(function stadium() {
  const M = 26, x0 = bx0 - M, x1 = bx1 + M, z0 = bz0 - M, z1 = bz1 + M;
  const standMat = new THREE.MeshStandardMaterial({ color: 0x1a1f2b, roughness: 0.9 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x232a3a, roughness: 0.8 });
  const ROWS = 16, RISE = 0.85, DEPTH = 1.1;
  const sides = [[x0, z0, x1, z0, 0], [x1, z0, x1, z1, 1], [x1, z1, x0, z1, 2], [x0, z1, x0, z0, 3]];
  const people = [];
  const ledTex = canvasTex(2048, 128, (g, W, H) => {
    g.fillStyle = "#06080e"; g.fillRect(0, 0, W, H);
    for (let k = 0; k < 4; k++) { const x = k * 512; g.fillStyle = k % 2 ? "#ff2d55" : "#0c1220"; g.fillRect(x, 0, 512, H);
      g.font = "italic 900 64px 'Titillium Web', sans-serif"; g.fillStyle = k % 2 ? "#fff" : "#ff2d55"; g.fillText(k % 2 ? "SUPERCROSS" : "PITWALL", x + 40, 86); }
  });
  for (const [ax, az, bxx, bzz, side] of sides) {
    const len = Math.hypot(bxx - ax, bzz - az), dirx = (bxx - ax) / len, dirz = (bzz - az) / len;
    const outx = dirz, outz = -dirx;   // away from the track
    const ang = Math.atan2(-dirz, dirx);
    for (let r = 0; r < ROWS; r++) {
      const off = 2 + r * DEPTH, hgt = 1.2 + r * RISE;
      const step = new THREE.Mesh(new THREE.BoxGeometry(len + 2 * off, hgt, DEPTH), r % 2 ? standMat : seatMat);
      step.position.set((ax + bxx) / 2 + outx * off, hgt / 2, (az + bzz) / 2 + outz * off); step.rotation.y = ang; step.receiveShadow = true;
      scene.add(step);
      for (let p = -len / 2 - off + 0.6; p < len / 2 + off - 0.6; p += 0.62) if (rnd() < 0.86) people.push([(ax + bxx) / 2 + dirx * p + outx * (off + 0.2), hgt + 0.35, (az + bzz) / 2 + dirz * p + outz * (off + 0.2), ang]);
    }
    // back wall + roof edge
    const off = 2 + ROWS * DEPTH, top = 1.2 + ROWS * RISE;
    const wall = new THREE.Mesh(new THREE.BoxGeometry(len + 2 * off + 4, top + 8, 1), standMat);
    wall.position.set((ax + bxx) / 2 + outx * (off + 1), (top + 8) / 2, (az + bzz) / 2 + outz * (off + 1)); wall.rotation.y = ang; scene.add(wall);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(len + 2 * off + 4, 1.2, 12), new THREE.MeshStandardMaterial({ color: 0x0d1018 }));
    roof.position.set((ax + bxx) / 2 + outx * (off - 4), top + 8, (az + bzz) / 2 + outz * (off - 4)); roof.rotation.y = ang; scene.add(roof);
    // LED board along the front of the stand
    const t = ledTex.clone(); t.needsUpdate = true; t.repeat.set(len / 40, 1);
    const led = new THREE.Mesh(new THREE.PlaneGeometry(len + 3, 1.1), new THREE.MeshBasicMaterial({ map: t }));
    led.position.set((ax + bxx) / 2 + outx * 1.2, 0.7, (az + bzz) / 2 + outz * 1.2); led.rotation.y = ang + Math.PI; scene.add(led);
    side;
  }
  // the crowd: one instanced mesh, shirts in team colours and stadium greys, a few phone lights
  const body = new THREE.BoxGeometry(0.42, 0.7, 0.32);
  const crowd = new THREE.InstancedMesh(body, new THREE.MeshLambertMaterial({ color: 0xffffff }), people.length);
  const shirts = [0xff2d55, 0x3ec1ff, 0xff9f1a, 0x2bd96b, 0xc86bff, 0xffd23f, 0xe6e6e6, 0x2a3040, 0x3a4458, 0x151a24, 0x5a6478];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  people.forEach(([x, y, z, a], i) => {
    e.set(0, a, 0); q.setFromEuler(e); const s = 0.9 + rnd() * 0.25; m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(1, s, 1)); crowd.setMatrixAt(i, m);
    crowd.setColorAt(i, new THREE.Color(rnd() < 0.02 ? 0xffffff : shirts[Math.floor(rnd() * shirts.length)]));
  });
  scene.add(crowd);
  // floodlight masts at the corners, aimed at the middle of the floor
  const mastMat = new THREE.MeshStandardMaterial({ color: 0x2a3140, metalness: 0.5, roughness: 0.5 });
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff6e0 });
  for (const [x, z] of [[x0 - 8, z0 - 8], [x1 + 8, z0 - 8], [x1 + 8, z1 + 8], [x0 - 8, z1 + 8], [MID.x, z0 - 10], [MID.x, z1 + 10]]) {
    const H = 34;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.8, H, 10), mastMat); mast.position.set(x, H / 2, z); scene.add(mast);
    const head = new THREE.Group(); head.position.set(x, H + 1.5, z); head.lookAt(MID.x, 0, MID.z); scene.add(head);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) { const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.1, 0.3), lampMat); lamp.position.set((c - 2) * 1.3, (r - 1) * 1.3, 0); head.add(lamp); }
    const spot = new THREE.SpotLight(0xfff1dc, 260, 0, 0.55, 0.65, 1.1);
    spot.position.set(x, H + 1, z); spot.target.position.copy(MID); scene.add(spot, spot.target);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: 0xfff1d8, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    glow.position.set(x, H + 1.5, z); glow.scale.set(22, 22, 1); scene.add(glow);
  }
})();
function glowTex() {
  return canvasTex(128, 128, (g, w, h) => { const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, "rgba(255,250,235,1)"); gr.addColorStop(0.2, "rgba(255,240,210,0.6)"); gr.addColorStop(1, "rgba(255,240,210,0)"); g.fillStyle = gr; g.fillRect(0, 0, w, h); }, false);
}

// ------------------------------------------------------------------ bikes and riders
function limb(a, b, r, mat) {   // a capsule-ish cylinder from point a to point b
  const v = new THREE.Vector3().subVectors(b, a), len = v.length();
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 8), mat);
  m.position.copy(a).addScaledVector(v, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.normalize());
  m.castShadow = true;
  return m;
}
const V3 = (x, y, z = 0) => new THREE.Vector3(x, y, z);
function makeBike(color, num) {
  const g = new THREE.Group();
  const plastic = new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.05 });
  const black = new THREE.MeshStandardMaterial({ color: 0x111215, roughness: 0.8 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x9aa3b2, metalness: 0.8, roughness: 0.3 });
  const gold = new THREE.MeshStandardMaterial({ color: 0xd4a640, metalness: 0.8, roughness: 0.35 });
  const wheels = [];
  for (const [x, r] of [[-0.7, 0.33], [0.74, 0.35]]) {
    const w = new THREE.Group(); w.position.set(x, r, 0);
    const tyre = new THREE.Mesh(new THREE.TorusGeometry(r - 0.06, 0.07, 10, 28), black); tyre.castShadow = true;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(r - 0.12, 0.018, 6, 28), gold);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.16, 10), metal); hub.rotation.x = Math.PI / 2;
    w.add(tyre, rim, hub);
    for (let k = 0; k < 6; k++) { const sp = new THREE.Mesh(new THREE.BoxGeometry(0.012, (r - 0.12) * 2, 0.01), metal); sp.rotation.z = (k * Math.PI) / 6; w.add(sp); }
    g.add(w); wheels.push(w);
  }
  g.add(limb(V3(-0.7, 0.33, 0.07), V3(-0.02, 0.55, 0.07), 0.035, metal), limb(V3(-0.7, 0.33, -0.07), V3(-0.02, 0.55, -0.07), 0.035, metal));   // swingarm
  g.add(limb(V3(0.74, 0.35, 0.08), V3(0.47, 1.18, 0.08), 0.034, gold), limb(V3(0.74, 0.35, -0.08), V3(0.47, 1.18, -0.08), 0.034, gold));     // forks
  const engine = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.36, 0.28), new THREE.MeshStandardMaterial({ color: 0x2a2d33, metalness: 0.6, roughness: 0.4 })); engine.position.set(0.02, 0.62, 0); engine.castShadow = true; g.add(engine);
  const pipe = limb(V3(0.2, 0.75, 0.12), V3(-0.55, 0.92, 0.18), 0.05, metal); g.add(pipe);
  const tank = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.24, 0.36), plastic); tank.position.set(0.18, 1.0, 0); tank.rotation.z = -0.12; tank.castShadow = true; g.add(tank);
  const shroud = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.32, 0.46), plastic); shroud.position.set(0.33, 0.9, 0); shroud.rotation.z = -0.5; g.add(shroud);
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.09, 0.26), black); seat.position.set(-0.28, 1.08, 0); seat.rotation.z = 0.05; g.add(seat);
  const rear = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.06, 0.26), plastic); rear.position.set(-0.86, 1.08, 0); rear.rotation.z = 0.28; g.add(rear);
  const side = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.24, 0.3), plastic); side.position.set(-0.45, 0.93, 0); g.add(side);
  const ffender = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.04, 0.16), plastic); ffender.position.set(0.92, 0.82, 0); ffender.rotation.z = -0.25; g.add(ffender);
  const plateTex = canvasTex(128, 128, (c, w, h) => { c.fillStyle = "#f4f4f4"; c.fillRect(0, 0, w, h); c.fillStyle = "#111"; c.font = "900 84px 'Titillium Web', sans-serif"; c.textAlign = "center"; c.fillText(String(num), w / 2, 98); }, false);
  const plate = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.3, 0.3), [plastic, plastic, plastic, plastic, new THREE.MeshStandardMaterial({ map: plateTex }), new THREE.MeshStandardMaterial({ map: plateTex })]);
  plate.position.set(0.58, 1.12, 0); plate.rotation.z = -0.35; plate.rotation.y = Math.PI / 2; g.add(plate);
  g.add(limb(V3(0.47, 1.25, -0.36), V3(0.47, 1.25, 0.36), 0.018, black));   // handlebar
  // rider in the attack position
  const rider = new THREE.Group();
  const kit = new THREE.MeshStandardMaterial({ color, roughness: 0.75 });
  const pants = new THREE.MeshStandardMaterial({ color: 0x1b1f28, roughness: 0.8 });
  const boots = new THREE.MeshStandardMaterial({ color: 0xe8e8e8, roughness: 0.6 });
  for (const z of [0.17, -0.17]) {
    rider.add(limb(V3(-0.22, 1.28, z * 0.8), V3(0.18, 1.05, z), 0.085, pants));   // thigh
    rider.add(limb(V3(0.18, 1.05, z), V3(0.0, 0.62, z * 1.05), 0.075, boots));     // shin + boot
    rider.add(limb(V3(0.2, 1.68, z * 1.2), V3(0.42, 1.38, z * 1.6), 0.055, kit));  // upper arm
    rider.add(limb(V3(0.42, 1.38, z * 1.6), V3(0.47, 1.26, z * 2.0), 0.05, kit));  // forearm
  }
  rider.add(limb(V3(-0.2, 1.3, 0), V3(0.22, 1.7, 0), 0.17, kit));   // torso
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), new THREE.MeshStandardMaterial({ color, roughness: 0.3, metalness: 0.1 }));
  helmet.position.set(0.36, 1.9, 0); helmet.castShadow = true; rider.add(helmet);
  const peak = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.03, 0.2), kit); peak.position.set(0.5, 1.98, 0); peak.rotation.z = -0.25; rider.add(peak);
  const goggles = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.07, 0.24), new THREE.MeshStandardMaterial({ color: 0x111, metalness: 0.9, roughness: 0.1 })); goggles.position.set(0.5, 1.9, 0); rider.add(goggles);
  g.add(rider);
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  // the rider after a crash, lying in the dirt
  const fallen = new THREE.Group();
  fallen.add(limb(V3(0, 0.18, 0), V3(0.6, 0.18, 0.1), 0.17, kit));
  fallen.add(limb(V3(0, 0.15, 0.12), V3(-0.8, 0.12, 0.3), 0.08, pants), limb(V3(0, 0.15, -0.12), V3(-0.75, 0.12, -0.25), 0.08, pants));
  const fh = helmet.clone(); fh.position.set(0.82, 0.18, 0.1); fallen.add(fh);
  fallen.visible = false;
  const wrapper = new THREE.Group(); wrapper.add(g); wrapper.rotation.order = "YZX";
  return { root: wrapper, bike: g, rider, wheels, fallen };
}
const riders = rep.riders.map((r, i) => {
  const b = makeBike(r.color, i + 1 + (r.bot === "tuned" ? 0 : 10 * (r.bot === "careful" ? 1 : 2)));
  scene.add(b.root, b.fallen);
  return { ...b, info: r, idx: i };
});

// ------------------------------------------------------------------ dust
const MAXP = 2200;
const pPos = new Float32Array(MAXP * 3), pA = new Float32Array(MAXP), pS = new Float32Array(MAXP);
const parts = [];
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
pGeo.setAttribute("aA", new THREE.BufferAttribute(pA, 1));
pGeo.setAttribute("aS", new THREE.BufferAttribute(pS, 1));
const pMat = new THREE.ShaderMaterial({
  uniforms: { uScale: { value: 400 }, uColor: { value: new THREE.Color(0xb08a66) } },
  vertexShader: "attribute float aA; attribute float aS; varying float vA; uniform float uScale; void main(){ vA=aA; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_PointSize=aS*uScale/max(0.5,-mv.z); gl_Position=projectionMatrix*mv; }",
  fragmentShader: "uniform vec3 uColor; varying float vA; void main(){ vec2 c=gl_PointCoord-0.5; float d=length(c); if(d>0.5) discard; gl_FragColor=vec4(uColor, vA*(1.0-d*2.0)*0.55); }",
  transparent: true, depthWrite: false,
});
const dust = new THREE.Points(pGeo, pMat); dust.frustumCulled = false; scene.add(dust);
function puff(p, n, spread, up, size, life) {
  for (let k = 0; k < n && parts.length < MAXP; k++) parts.push({ x: p.x, y: p.y + 0.2, z: p.z, vx: (rnd() - 0.5) * spread, vy: rnd() * up, vz: (rnd() - 0.5) * spread, s: size * (0.6 + rnd() * 0.8), life, max: life });
}
function stepDust(dt) {
  for (const q of parts) { q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt; q.vy -= 1.5 * dt; q.vx *= 0.96; q.vz *= 0.96; q.life -= dt; q.s += dt * 1.6; }
  for (let i = parts.length - 1; i >= 0; i--) if (parts[i].life <= 0) parts.splice(i, 1);
  for (let i = 0; i < MAXP; i++) {
    const q = parts[i];
    if (q) { pPos[i * 3] = q.x; pPos[i * 3 + 1] = Math.max(q.y, 0.05); pPos[i * 3 + 2] = q.z; pA[i] = Math.min(1, q.life / q.max * 1.6); pS[i] = q.s; } else { pA[i] = 0; pS[i] = 0; }
  }
  pGeo.attributes.position.needsUpdate = pGeo.attributes.aA.needsUpdate = pGeo.attributes.aS.needsUpdate = true;
}

// ------------------------------------------------------------------ replay sampling
function sample(t) {
  const f = Math.max(0, Math.min(FR.length - 1.001, t * HZ)), i = Math.floor(f), u = f - i;
  const a = FR[i][1], b = FR[i + 1][1];
  return a.map((ra, k) => {
    const rb = b[k], o = {};
    for (const [nm, j] of Object.entries(F)) o[nm] = ra[j] + (rb[j] - ra[j]) * u;
    o.s = mod(ra[F.s] + wrap(rb[F.s] - ra[F.s]) * u);
    o.air = ra[F.air]; o.down = ra[F.down]; o.lap = ra[F.lap];
    o.idx = k; o.info = rep.riders[k]; o.dist = o.lap * L + o.s;
    o.ground = zAt(o.s) + bermLift(kAt(o.s), hwAt(o.s), o.d);
    o.pos = worldAt(o.s, o.d, o.air ? Math.max(o.z, o.ground) : o.ground);
    o.yaw = headingAt(o.s) + (o.psi || 0);
    return o;
  });
}
const finishT = {}; for (const e of rep.events) if (e.kind === "finish" && finishT[e.rider] == null) finishT[e.rider] = e.t;
const isFin = (r, t) => finishT[r.info.name] != null && finishT[r.info.name] <= t;
function order(rs, t) {
  return [...rs].sort((a, b) => {
    if (b.lap !== a.lap) return b.lap - a.lap;
    const fa = isFin(a, t), fb = isFin(b, t);
    if (fa && fb) return finishT[a.info.name] - finishT[b.info.name];
    if (fa !== fb) return fa ? -1 : 1;
    return b.dist - a.dist;
  });
}

// ------------------------------------------------------------------ cameras and the director
const byName = Object.fromEntries(rep.riders.map((r, i) => [r.name, i]));
const cues = [];
for (const e of rep.events) {
  if (e.kind === "crash") cues.push({ from: e.t - 1.8, to: e.t + 2.8, rider: byName[e.rider], prio: 3, why: e.text, shots: ["tv", "side"] });
  if (e.kind === "air") { const air = parseFloat((e.text.match(/([\d.]+) s/) || [])[1] || 1); cues.push({ from: e.t - air - 0.8, to: e.t + 1.0, rider: byName[e.rider], prio: 2, why: "big air", shots: ["side", "tv", "heli"] }); }
}
// trackside TV camera spots, every 32 m on alternating sides (outside of the turns)
const tvSpots = [];
for (let s = 0, k = 0; s < L; s += 32, k++) {
  const kk = kAt(s), side = kk ? -Math.sign(kk) : (k % 2 ? 1 : -1), hw = hwAt(s);
  tvSpots.push({ s, pos: worldAt(s, side * (hw + 11), zAt(s) + 5.5) });
}
const CAMS = [["director", "Director"], ["tv", "TV"], ["side", "Side"], ["chase", "Chase"], ["heli", "Heli"], ["onboard", "Onboard"]];
let camMode = "director", followPick = "auto";
const dir = { target: 0, shot: "tv", until: 0, why: "the leader", cue: null, spot: null };
const pick = (a) => a[Math.floor(Math.random() * a.length)];
function direct(rs, t) {
  if (followPick !== "auto") dir.target = +followPick;
  const manual = camMode !== "director";
  if (dir.cue && t < dir.cue.to) return;
  dir.cue = null;
  if (followPick === "auto") {
    const live = cues.filter((c) => t >= c.from && t < c.from + 0.5 && rs[c.rider].down <= 0).sort((a, b) => b.prio - a.prio)[0];
    if (live) { dir.target = live.rider; dir.cue = live; dir.why = live.why; dir.until = live.to; if (!manual) setShot(pick(live.shots)); return; }
  }
  if (t < dir.until) return;
  if (followPick === "auto") {
    const ord = order(rs, t).filter((r) => r.down <= 0 && !isFin(r, t));
    let best = null;
    for (let i = 1; i < Math.min(ord.length, 5); i++) { const gap = ord[i - 1].dist - ord[i].dist; if (gap < 16 && (!best || gap < best.gap)) best = { gap, r: ord[i], p: i }; }
    if (best && Math.random() < 0.75) { dir.target = best.r.idx; dir.why = "battle for P" + best.p; if (!manual) setShot(pick(["chase", "tv", "tv", "heli"])); }
    else { const lead = ord[0] || order(rs, t)[0]; dir.target = lead.idx; dir.why = "the leader"; if (!manual) setShot(pick(["tv", "chase", "heli", "side", "tv"])); }
  } else if (!manual) setShot(pick(["tv", "chase", "heli", "side"]));
  dir.until = t + 5 + Math.random() * 3;
}
function setShot(s) { if (s !== dir.shot) cut = true; dir.shot = s; dir.spot = null; }
let cut = true;
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), tmp = new THREE.Vector3();
function placeCamera(rs, dt) {
  const r = rs[dir.target], shot = camMode === "director" ? dir.shot : camMode;
  const p = r.pos.clone(); p.y += 1.0;
  const fwd = new THREE.Vector3(Math.cos(r.yaw), 0, -Math.sin(r.yaw)), left = new THREE.Vector3(-Math.sin(r.yaw), 0, -Math.cos(r.yaw));
  let want = new THREE.Vector3(), look = p.clone(), fov = 40, snap = cut, k = 4;
  if (shot === "tv") {
    // nearest spot a bit ahead of the rider; change spot once the rider is past it
    if (!dir.spot || wrap(r.s - dir.spot.s) > 14 || wrap(dir.spot.s - r.s) > 60) {
      dir.spot = tvSpots.reduce((best, sp) => { const ds = wrap(sp.s - r.s); return ds > -4 && ds < 40 && (!best || ds < wrap(best.s - r.s)) ? sp : best; }, null) || tvSpots[0];
      snap = true;
    }
    want.copy(dir.spot.pos); look.addScaledVector(fwd, 2);
    fov = THREE.MathUtils.clamp(2 * Math.atan(5.5 / want.distanceTo(p)) * 57.3, 9, 48); k = 100;
  } else if (shot === "side") {
    const hw = hwAt(r.s); want = worldAt(r.s + 3, -(hw + 12), Math.max(zAt(r.s), r.pos.y - 1) + 2.4); look.addScaledVector(fwd, 3); fov = 44; k = 6;
  } else if (shot === "chase") {
    want.copy(p).addScaledVector(fwd, -7.5).add(V3(0, 2.6, 0)); look.addScaledVector(fwd, 5); fov = 50; k = 5;
  } else if (shot === "heli") {
    want.copy(p).addScaledVector(fwd, -18).addScaledVector(left, 16).add(V3(0, 26, 0)); fov = 36; k = 2.5;
  } else if (shot === "onboard") {
    const head = r.pos.clone().add(V3(0, 1.95, 0)).addScaledVector(fwd, 0.25);
    want.copy(head); look.copy(head).addScaledVector(fwd, 10).add(V3(0, Math.sin(r.pitch) * 10 - 0.8, 0)); fov = 72; k = 100; snap = true;
  }
  if (snap) { camPos.copy(want); camLook.copy(look); cut = false; }
  else { camPos.lerp(want, Math.min(1, dt * k)); camLook.lerp(look, Math.min(1, dt * 8)); }
  camera.position.copy(camPos); camera.lookAt(camLook);
  if (Math.abs(camera.fov - fov) > 0.05) { camera.fov += (fov - camera.fov) * Math.min(1, snap ? 1 : dt * 3); camera.updateProjectionMatrix(); }
  key.position.copy(r.pos).add(V3(28, 55, 18)); key.target.position.copy(r.pos);
  pMat.uniforms.uScale.value = renderer.domElement.height / (2 * Math.tan(camera.fov * Math.PI / 360));
  $("camlabel").textContent = "CAMERA · " + shot.toUpperCase() + (camMode === "director" ? " · DIRECTOR: " + dir.why.toUpperCase() : "");
}

// ------------------------------------------------------------------ pose the bikes
const prevState = [];
function poseRiders(rs, dt, t) {
  for (const r of rs) {
    const b = riders[r.idx], pr = prevState[r.idx];
    if (r.down > 0) {
      b.root.position.copy(r.pos); b.root.rotation.set(1.45 * (r.idx % 2 ? 1 : -1), r.yaw + 0.4, 0); b.root.position.y += 0.35;
      b.rider.visible = false; b.fallen.visible = true;
      b.fallen.position.copy(r.pos).add(new THREE.Vector3(Math.cos(r.yaw), 0, -Math.sin(r.yaw)).multiplyScalar(2.4)); b.fallen.rotation.y = r.yaw + 1.1;
      if (pr && pr.down <= 0) puff(r.pos, 60, 9, 4, 2.2, 1.8);
    } else {
      b.rider.visible = true; b.fallen.visible = false;
      b.root.position.copy(r.pos);
      b.root.rotation.set(-r.lean, r.yaw, r.pitch);
      // the rider tucks in the air, stands a bit taller through the whoops
      b.rider.position.y = r.air ? 0.05 : 0;
      for (const w of b.wheels) w.rotation.z -= (r.v * dt) / 0.33;
      const rear = r.pos.clone().add(new THREE.Vector3(-Math.cos(r.yaw) * 0.8, 0.1, Math.sin(r.yaw) * 0.8));
      if (!r.air && r.throttle > 0.55 && r.v > 5 && rnd() < 0.55) puff(rear, 1, 2.5, 2.2, 0.9 + r.v * 0.04, 0.9);
      if (pr && pr.air && !r.air) puff(r.pos, 22, 6, 2.2, 1.4, 1.1);
    }
    prevState[r.idx] = { air: r.air, down: r.down };
  }
  // start gates drop when the race starts
  scene.traverse((o) => { if (o.userData.gate) o.rotation.z = t > rep.gate_at ? -1.4 : 0; });
}

// ------------------------------------------------------------------ HUD: tower, banner, telemetry, map, name tags
const ui = { tower: $("tower"), banner: $("banner"), tele: $("tele"), lap: $("lap"), map: $("map"), results: $("results") };
let towerAt = 0;
function hudTower(rs, t) {
  if (performance.now() - towerAt < 140) return; towerAt = performance.now();
  const ord = order(rs, t), lead = ord[0];
  ui.tower.innerHTML = `<div class="h"><span>POS · RIDER</span><span>GAP</span></div>` + ord.map((r, i) => {
    let g;
    if (isFin(r, t)) g = "FIN";
    else if (r.down > 0) g = "DOWN";
    else if (i === 0) g = "LAP " + Math.min(rep.laps, r.lap + 1);
    else if (lead.dist - r.dist > L * 0.98) g = "+1 LAP";
    else g = "+" + ((lead.dist - r.dist) / Math.max(lead.v, 9)).toFixed(1);
    return `<div class="row${r.idx === dir.target ? " on" : ""}${r.down > 0 ? " down" : ""}" data-i="${r.idx}"><span class="p">${i + 1}</span><span class="c" style="background:${r.info.color}"></span><span class="n">${r.info.name.toUpperCase()}<small>${r.info.bot.toUpperCase()}</small></span><span class="g${g === "DOWN" ? " down" : ""}">${g}</span></div>`;
  }).join("");
  const lapNow = Math.min(rep.laps, lead.lap + 1);
  ui.lap.textContent = isFin(lead, t) ? "CHEQUERED FLAG" : t < rep.gate_at ? "GATE DROPS IN " + Math.max(0, rep.gate_at - t).toFixed(1) : `LAP ${lapNow} / ${rep.laps}`;
}
ui.tower.addEventListener("click", (e) => { const row = e.target.closest(".row"); if (!row) return; followPick = row.dataset.i; ui.follow.value = followPick; dir.until = 0; dir.cue = null; cut = true; });
let bannerEv = null, bannerAt = -9;
function hudBanner(t) {
  for (const e of rep.events) {
    if (e.t > t || e.t < t - 0.15 || e === bannerEv) continue;
    const pr = { crash: 3, finish: 3, air: 2, scrub: 1 }[e.kind];
    if (!pr) continue;
    if (bannerEv && t - bannerAt < 1.6 && pr < ({ crash: 3, finish: 3, air: 2, scrub: 1 }[bannerEv.kind] || 0)) continue;
    bannerEv = e; bannerAt = t;
    const k = { crash: ["CRASH", ""], air: ["BIG AIR", "air"], finish: ["FINISH", "fin"], scrub: ["SCRUB", "scrub"] }[e.kind];
    const txt = e.kind === "crash" ? `${e.rider.toUpperCase()} · ${e.text}` : e.text.replace(/^[^:]+: /, e.rider.toUpperCase() + " · ").toUpperCase();
    ui.banner.innerHTML = `<span class="k ${k[1]}">${k[0]}</span><span class="t">${txt}</span>`;
  }
  ui.banner.classList.toggle("in", bannerEv && t - bannerAt < 3.2 && t >= bannerAt);
}
function hudTele(r) {
  const state = r.down > 0 ? `<span class="state down">DOWN · ${r.down.toFixed(1)} S</span>` : r.air ? `<span class="state air">AIRBORNE · PITCH ${Math.round(r.pitch * 57.3)}°</span>` : `<span class="state">LEAN ${Math.abs(Math.round(r.lean * 57.3))}° · ${(r.info.bot === "tuned" ? "TUNED" : r.info.bot === "careful" ? "CAREFUL" : "BASIC")} BOT</span>`;
  ui.tele.style.setProperty("--c", r.info.color);
  ui.tele.innerHTML = `<div class="nm">${r.info.name.toUpperCase()}</div><div class="bot">${{ tuned: "plans jumps · flies the bike · rides berms", careful: "rolls the jumps · brakes early", basic: "“make it go fast”" }[r.info.bot] || ""}</div>
    <div class="grid"><div class="spd">${Math.round(r.v * 3.6)}<small>KM/H</small></div>
    <div class="bar">THROTTLE<i><b style="width:${Math.round(r.throttle * 100)}%;--b:#2bd96b"></b></i></div>
    <div class="bar">BRAKE<i><b style="width:${Math.round(r.brake * 100)}%;--b:#ff2d3f"></b></i></div>${state}</div>`;
}
const mg = ui.map.getContext("2d");
const mb = (() => { const s = Math.min((ui.map.width - 40) / (bx1 - bx0), (ui.map.height - 40) / (bz1 - bz0)); return { s, ox: (ui.map.width - (bx1 - bx0) * s) / 2, oz: (ui.map.height - (bz1 - bz0) * s) / 2 }; })();
const mxy = (x, z) => [mb.ox + (x - bx0) * mb.s, mb.oz + (z - bz0) * mb.s];
function hudMap(rs) {
  const g = mg; g.clearRect(0, 0, ui.map.width, ui.map.height);
  g.lineJoin = "round";
  g.beginPath(); for (let i = 0; i < NS; i += 2) { const [x, y] = mxy(T.x[i], -T.y[i]); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath();
  g.strokeStyle = "#5a3a24"; g.lineWidth = 14; g.stroke(); g.strokeStyle = "#b07d52"; g.lineWidth = 4; g.stroke();
  for (const f of T.features) { const i = Math.floor((f.start + f.end) / 2 / STEP) % NS; const [x, y] = mxy(T.x[i], -T.y[i]); g.fillStyle = "#f0c890"; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill(); }
  { const [x, y] = mxy(T.x[0], -T.y[0]); g.fillStyle = "#fff"; g.fillRect(x - 2, y - 9, 4, 18); }
  for (const r of rs) {
    const [x, y] = mxy(r.pos.x, r.pos.z), on = r.idx === dir.target;
    g.fillStyle = r.down > 0 ? "#555" : r.info.color; g.beginPath(); g.arc(x, y, on ? 9 : 6.5, 0, 7); g.fill();
    if (on) { g.strokeStyle = "#fff"; g.lineWidth = 3; g.stroke(); }
  }
}
const tagLayer = document.createElement("div"); tagLayer.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:hidden"; $("app").insertBefore(tagLayer, $("tower"));
const tags = riders.map((b) => { const d = document.createElement("div"); d.style.cssText = `position:absolute;transform:translate(-50%,-100%);font:700 12px 'Titillium Web',sans-serif;letter-spacing:.5px;padding:2px 8px 2px 10px;background:rgba(9,11,15,.75);border-left:3px solid ${b.info.color};border-radius:3px;white-space:nowrap;color:#fff`; d.textContent = b.info.name.toUpperCase(); tagLayer.appendChild(d); return d; });
function hudTags(rs) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  for (const r of rs) {
    const el = tags[r.idx], p = r.pos.clone().add(V3(0, 2.5, 0)), dist = p.distanceTo(camera.position);
    p.project(camera);
    const vis = p.z < 1 && dist < 70 && Math.abs(p.x) < 1.1 && Math.abs(p.y) < 1.1 && !(camMode === "onboard" || (camMode === "director" && dir.shot === "onboard")) || false;
    el.style.display = vis ? "block" : "none";
    if (!vis) continue;
    el.style.left = ((p.x + 1) / 2 * w) + "px"; el.style.top = ((1 - p.y) / 2 * h) + "px";
    el.style.fontSize = r.idx === dir.target ? "14px" : "11px";
    el.style.opacity = r.idx === dir.target ? "1" : "0.8";
    el.textContent = r.info.name.toUpperCase() + (r.down > 0 ? " · DOWN" : "");
  }
}
function hudResults(t) {
  const show = t >= T_END - 0.05;
  if (show === !ui.results.hidden) return;
  ui.results.hidden = !show;
  if (!show) return;
  ui.results.innerHTML = `<h2>RESULTS</h2>` + rep.results.map((r) => {
    const info = rep.riders[byName[r.name]];
    return `<div class="r"><b>${r.pos}</b><span class="c" style="background:${info.color}"></span><b>${r.name.toUpperCase()}</b><span>${r.laps} laps · best ${r.best_lap ? r.best_lap.toFixed(2) + " s" : "–"}</span><span>${r.crashes} crash${r.crashes === 1 ? "" : "es"}</span></div>`;
  }).join("") + `<button id="again">Watch again</button>`;
  $("again").onclick = () => seek(0, true);
}

// ------------------------------------------------------------------ controls and the loop
let t = 0, playing = true, speed = 1, last = performance.now();
ui.follow = $("follow");
rep.riders.forEach((r, i) => { const o = document.createElement("option"); o.value = String(i); o.textContent = r.name; ui.follow.appendChild(o); });
ui.follow.onchange = () => { followPick = ui.follow.value; dir.until = 0; dir.cue = null; cut = true; };
const camWrap = $("cams");
for (const [id, label] of CAMS) { const b = document.createElement("button"); b.textContent = label; b.dataset.cam = id; b.className = id === camMode ? "on" : ""; b.onclick = () => { camMode = id; dir.until = 0; cut = true; [...camWrap.children].forEach((x) => x.classList.toggle("on", x.dataset.cam === id)); }; camWrap.appendChild(b); }
for (const e of rep.events) if (e.kind === "crash") { const m = document.createElement("i"); m.style.left = (100 * e.t / T_END) + "%"; m.title = `${e.rider}: ${e.text}`; $("marks").appendChild(m); }
const playBtn = $("play"), seekEl = $("seek");
function setPlaying(p) { playing = p; playBtn.textContent = p ? "❚❚" : "▶"; }
function seek(v, play) { t = v; dir.until = 0; dir.cue = null; cut = true; parts.length = 0; prevState.length = 0; bannerEv = null; if (play) setPlaying(true); }
playBtn.onclick = () => { if (!playing && t >= T_END) seek(0); setPlaying(!playing); };
seekEl.oninput = () => seek(seekEl.value / 1000 * T_END);
$("speed").onchange = (e) => { speed = +e.target.value; };
window.addEventListener("keydown", (e) => {
  if (e.key === " ") { playBtn.onclick(); e.preventDefault(); }
  const n = "123456".indexOf(e.key); if (n >= 0) camWrap.children[n].click();
  if (e.key === "ArrowRight") seek(Math.min(T_END, t + 5)); if (e.key === "ArrowLeft") seek(Math.max(0, t - 5));
});
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize); resize();

function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (playing) { t = Math.min(T_END, t + dt * speed); if (t >= T_END) setPlaying(false); }
  const sdt = playing ? dt * speed : 0;
  const rs = sample(t);
  direct(rs, t);
  poseRiders(rs, sdt, t);
  placeCamera(rs, dt);
  stepDust(sdt);
  renderer.render(scene, camera);
  hudTower(rs, t); hudBanner(t); hudTele(rs[dir.target]); hudMap(rs); hudTags(rs); hudResults(t);
  $("time").textContent = Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
  if (document.activeElement !== seekEl) seekEl.value = String(Math.round(1000 * t / T_END));
  requestAnimationFrame(frame);
}
requestAnimationFrame((n) => { last = n; frame(n); $("loading").classList.add("gone"); });
window.SX = { get t() { return t; }, seek, setPlaying, camera, scene, renderer, dir, setCam: (m) => [...camWrap.children].find((b) => b.dataset.cam === m).click() };
