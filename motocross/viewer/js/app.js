// PITWALL MX National: event viewer. Loads viewer/events/<id>/ (SPEC.md §3) and plays the whole event:
// Qualifying -> Moto 1 -> Intermission -> Moto 2 -> Overall, as a broadcast (director, timing tower, telemetry, map).
// URL: ?event=<id> (default: newest in events/index.json), &phase=qualifying|moto1|intermission|moto2|overall,
//      &t=<seconds into the moto>, &cam=director|tv|side|chase|heli|onboard, &follow=<rider name>, &speed=1..32,
//      &quality=low (or &q=low: no AO, bloom or shadows)
// v3 (SPEC §5-12): weather (rain, overcast, heat, wet track), mud on the bikes, steam, DNF, the mechanics area, stamina.
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { listEvents, loadEvent } from "./event.js";
import { makeTrack } from "./trackgeo.js";
import { buildWorld, rnd } from "./world.js";
import { loadKit } from "./riders.js";
import { makeRain, weatherInfo } from "./weather.js";

const $ = (id) => document.getElementById(id);
const P = new URLSearchParams(location.search);
const app = $("app");
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const fmtT = (s) => { s = Math.max(0, s); const m = Math.floor(s / 60); return m + ":" + String(Math.floor(s % 60)).padStart(2, "0"); };
const fmtLap = (s) => (s == null ? "–" : Math.floor(s / 60) + ":" + (s % 60).toFixed(3).padStart(6, "0"));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const BOT_TXT = { basic: "make it go fast", careful: "rolls the jumps, brakes early", steady: "smooth and consistent", tuned: "plans jumps, flies the bike, rides berms", adaptive: "reads ruts, bumps and tyre; retunes between motos" };

// ------------------------------------------------------------------ load the event
const msg = (t) => { $("loadmsg").textContent = t; };
const list = await listEvents();
const evId = P.get("event") || (list[0] && list[0].id);
if (!evId) { msg("No events in viewer/events/ yet"); throw new Error("no events"); }
msg("Loading " + evId + "…");
let EV, MOTOS;
try { ({ ev: EV, motos: MOTOS } = await loadEvent(evId, (p) => { $("loadbar").style.width = Math.round(p * 100) + "%"; })); }
catch (e) { msg("Could not load event " + evId + ": " + e.message); throw e; }
msg("Building the track…");
await new Promise((r) => setTimeout(r, 30));
const RIDERS = EV.riders, N = RIDERS.length;
const byName = Object.fromEntries(RIDERS.map((r, i) => [r.name, i]));
const TG = makeTrack(EV.track), L = TG.L;
$("evname").innerHTML = `${esc(EV.track.name || "National")} · ${N} RIDERS · ${esc(EV.id)}${EV.mock ? " · <b>MOCK DATA</b>" : ""}`;

// ------------------------------------------------------------------ renderer + post (Pitwall style: ACES, GTAO, bloom, output)
const canvas = $("gl");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.72;
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.25, 14000);
// v3 mechanics area: lane offset beyond the track edge from where the data puts riders with flag 8 near the box
function pitLaneOf() {
  const pl = EV.pit_lane; if (!pl || pl.entry == null || pl.exit == null) return null;
  const sg = pl.side === "left" ? 1 : -1, box = pl.box ?? (pl.entry + pl.exit) / 2, offs = [];
  for (const m of MOTOS) {
    if (!m.has("flags")) continue;
    for (let i = 0; i < m.frames; i += 2) for (let r = 0; r < N; r++) {
      if (!(m.val(i, r, "flags") & 8)) continue;
      const s = m.val(i, r, "s"); if (Math.abs(s - box) > 25) continue;
      offs.push(sg * m.val(i, r, "d") - TG.hwAt(s));
      if (offs.length > 4000) break;
    }
  }
  offs.sort((a, b) => a - b);
  const med = offs.length ? offs[offs.length >> 1] : 6;
  return { entry: pl.entry, box, exit: pl.exit, side: pl.side || "right", offset: clamp(med, 3, 20) };
}
const world = buildWorld({ renderer, scene, TG, riders: RIDERS, pitLane: pitLaneOf() });
const WX = weatherInfo(EV);
const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: Math.min(4, renderer.capabilities.maxSamples || 4) });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
const ao = new GTAOPass(scene, camera, 1, 1);
ao.updateGtaoMaterial({ radius: 1.2, distanceExponent: 1.5, thickness: 2, distanceFallOff: 0.8, scale: 1.0, samples: 12 });
ao.updatePdMaterial({ lumaPhi: 8, depthPhi: 2.5, normalPhi: 4, radius: 8, rings: 3, samples: 16 });
ao.blendIntensity = 0.7;
{ const ov = ao.overrideVisibility.bind(ao); ao.overrideVisibility = () => { ov(); scene.traverse((o) => { if (o.isSprite || o.isPoints || o.userData.noAO) o.visible = false; }); }; }
// the AO pass renders the scene again (normals/depth): reuse the shadow map the main pass just drew
{ const r0 = ao.render.bind(ao); ao.render = (...a) => { const au = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false; r0(...a); renderer.shadowMap.autoUpdate = au; }; }
composer.addPass(ao);
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.3, 0.45, 2.4); composer.addPass(bloom);
composer.addPass(new OutputPass());
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, vig: { value: 0.28 } },
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `uniform sampler2D tDiffuse; uniform float vig; varying vec2 vUv;
    void main(){ vec4 c = texture2D(tDiffuse, vUv);
      c.rgb = mix(vec3(dot(c.rgb, vec3(0.299, 0.587, 0.114))), c.rgb, 1.08);            // a touch more saturation
      c.rgb = (c.rgb - 0.5) * 1.04 + 0.5;                                                  // and contrast
      float v = smoothstep(0.95, 0.25, length(vUv - 0.5)); c.rgb *= mix(1.0 - vig, 1.0, v);
      gl_FragColor = c; }`,
});
composer.addPass(grade);

// quality governor: AO goes first, then resolution steps down/up with the measured frame time
const gov = { ema: 16, at: 0, max: Math.min(window.devicePixelRatio || 1, 1.5), min: 0.6, low: P.get("q") === "low" || P.get("quality") === "low" };
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false); composer.setSize(w, h); camera.aspect = w / h;
  applyViewOffset(); camera.updateProjectionMatrix();
}
function govern(dt, now) {
  if (dt <= 0 || dt > 0.1 || document.hidden) return;
  gov.ema += (dt * 1000 - gov.ema) * 0.05;
  if (now - gov.at < 1500) return;
  const pr = renderer.getPixelRatio();
  if (gov.ema > 22 && ao.enabled) { ao.enabled = false; gov.at = now; return; }
  let next = pr;
  if (gov.ema > 22 && pr > gov.min) next = Math.max(gov.min, pr - 0.15);
  else if (gov.ema < 14 && pr < gov.max) next = Math.min(gov.max, pr + 0.15);
  else if (gov.ema < 12 && !ao.enabled && !gov.low && pr >= gov.max) { ao.enabled = true; gov.at = now; return; }
  if (next !== pr) { gov.at = now; renderer.setPixelRatio(next); resize(); }
  else gov.at = now - 1000;
}
function applyQuality() {
  ao.enabled = !gov.low; bloom.enabled = !gov.low; world.sun.castShadow = !gov.low;
  world.sun.shadow.mapSize.set(gov.low ? 1024 : 2048, gov.low ? 1024 : 2048);
  if (gov.low) renderer.setPixelRatio(Math.min(renderer.getPixelRatio(), 1));
}

// ------------------------------------------------------------------ bikes and riders
msg("Building the bikes…");
const KIT = await loadKit();
const rigs = RIDERS.map((r) => { const rig = KIT.make({ color: r.color, number: r.number, name: r.name }); rig.root.rotation.order = "YZX"; scene.add(rig.root); return rig; });
console.log("bike kit:", KIT.credits, KIT.external ? "(viewer/bike)" : "(fallback)");
// Shadows: only a far-LOD copy of each bike + rider casts (shadow-only: visible just while the shadow map renders);
// the detailed levels just receive. Rider skinned meshes get a padded bounding sphere so they can be frustum-culled.
{ const sm = renderer.shadowMap, r0 = sm.render.bind(sm);
  sm.render = (...a) => { const L = world.shadowOnly; for (const o of L) o.visible = true; r0(...a); for (const o of L) o.visible = false; }; }
const SKIN_PAD = 2.5;
function padSkinned(o) { if (!o.isSkinnedMesh) return; o.computeBoundingSphere(); o.boundingSphere.radius += SKIN_PAD; o.frustumCulled = true; }
function shadowProxies(rig) {
  const lods = []; rig.root.traverse((o) => { if (o.isLOD) lods.push(o); });
  for (const lod of lods) {
    lod.traverse((o) => { if (o.isMesh) o.castShadow = false; });
    const lo = lod.levels.at(-1)?.object; if (!lo) continue;
    const px = lo.clone(true);   // shares geometry, material (and the skeleton for skinned meshes)
    px.traverse((o) => { o.visible = true; if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; padSkinned(o); } });
    px.visible = false; lod.add(px); world.shadowOnly.push(px);   // LOD only toggles its levels; other children stay
  }
}
// Mud: every bike/rider material gets a mud-brown mix (uniform uMud 0..1 per rig) just before lighting
const MUD_SEEN = new Set(), MUD_ORIG = new WeakMap(), MUD_KEY = new WeakMap();
const MUD_COL = new THREE.Color(0.26, 0.17, 0.095);   // linear: a mid wet-mud brown
function mudMaterial(m, u) {
  if (MUD_SEEN.has(m)) {   // shared across rigs (fallback kit): own copy per rig
    const c = m.clone(); c.onBeforeCompile = MUD_ORIG.get(m); c.customProgramCacheKey = MUD_KEY.get(m); m = c;
  }
  const orig = m.onBeforeCompile, key0 = m.customProgramCacheKey, k0 = key0.call(m);
  MUD_ORIG.set(m, orig); MUD_KEY.set(m, key0);
  m.onBeforeCompile = (sh, r) => {
    orig.call(m, sh, r);
    sh.uniforms.uMud = u; sh.uniforms.uMudCol = { value: MUD_COL };
    if (!sh.fragmentShader.includes("#include <lights_physical_fragment>")) return;
    sh.fragmentShader = "uniform float uMud; uniform vec3 uMudCol;\n" + sh.fragmentShader.replace("#include <lights_physical_fragment>", `
      { float mk = uMud;
        diffuseColor.rgb = mix(diffuseColor.rgb, uMudCol * (0.8 + 0.4 * dot(diffuseColor.rgb, vec3(0.33))), clamp(mk, 0.0, 1.0));
        roughnessFactor = mix(roughnessFactor, 0.95, clamp(uMud * 1.2, 0.0, 1.0)); metalnessFactor *= 1.0 - clamp(uMud, 0.0, 1.0); }
      #include <lights_physical_fragment>`);
  };
  m.customProgramCacheKey = () => k0 + "|mud";
  m.needsUpdate = true;
  MUD_SEEN.add(m);
  return m;
}
function mudify(rig) {
  const u = { value: 0 }, map = new Map();
  rig.root.traverse((o) => {
    if (!o.isMesh) return;
    const one = (m) => { if (!m || !(m.isMeshStandardMaterial)) return m; if (!map.has(m)) map.set(m, mudMaterial(m, u)); return map.get(m); };
    o.material = Array.isArray(o.material) ? o.material.map(one) : one(o.material);
  });
  rig.mudU = u;
}
for (const rig of rigs) { rig.root.traverse((o) => { if (o.isSkinnedMesh) padSkinned(o); }); mudify(rig); shadowProxies(rig); }

// ------------------------------------------------------------------ per-moto derived data: distance, finishes, lead changes
const SF = (m) => m.F.s;
for (const m of MOTOS) {
  const F = m.frames, cum = new Float32Array(F * N), fin = new Float64Array(N).fill(Infinity), finCum = new Float32Array(N), finLap = new Int32Array(N);
  const prev = new Float32Array(N), dnfT = new Float64Array(N).fill(Infinity);
  for (let r = 0; r < N; r++) { const s0 = m.val(0, r, "s"); prev[r] = s0; cum[r] = s0 > L / 2 ? s0 - L : s0; }
  for (let i = 1; i < F; i++) for (let r = 0; r < N; r++) {
    const s = m.val(i, r, "s"); cum[i * N + r] = cum[(i - 1) * N + r] + TG.wrap(s - prev[r]); prev[r] = s;
    const fl = m.val(i, r, "flags");
    if (fin[r] === Infinity && (fl & 4)) { fin[r] = i / m.hz; finCum[r] = cum[i * N + r]; finLap[r] = m.val(i, r, "lap"); }
    if (dnfT[r] === Infinity && (fl & 32)) dnfT[r] = i / m.hz;
  }
  m.cum = cum; m.fin = fin; m.finCum = finCum; m.finLap = finLap; m.dnfT = dnfT;
  m.v3 = ["coolant", "mud", "stamina", "goggles", "clog"].some((f) => m.has(f));
  m.leaderFin = Math.min(...fin);
  // lead changes (after the first lap), sampled every second
  const lc = []; let lead = -1;
  for (let i = Math.ceil((m.gateAt + 20) * m.hz); i < F; i += m.hz) {
    const t = i / m.hz; if (t >= m.leaderFin) break;
    let best = -1, bv = -1e9; for (let r = 0; r < N; r++) { const v = cum[i * N + r]; if (v > bv) { bv = v; best = r; } }
    if (lead >= 0 && best !== lead && bv > L * 0.6) lc.push({ t, rider: best, from: lead });
    lead = best;
  }
  m.leadChanges = lc;
  m.crashes = m.events.filter((e) => e.kind === "crash" || e.kind === "dnf");
  m.whiteT = (m.events.find((e) => e.kind === "white_flag") || {}).t ?? null;
}

// ------------------------------------------------------------------ sampling a moto at time t
const A = RIDERS.map(() => ({})), Bv = RIDERS.map(() => ({}));
const S = RIDERS.map((r, i) => ({ idx: i, info: r, pos: new THREE.Vector3(), yawW: 0 }));
function sample(m, t) {
  const f = clamp(t * m.hz, 0, m.frames - 1.0001), i = Math.floor(f), u = f - i;
  for (let r = 0; r < N; r++) {
    const a = m.row(i, r, A[r]), b = m.row(i + 1, r, Bv[r]), o = S[r];
    for (const k of m.fields) o[k] = a[k] + (b[k] - a[k]) * u;
    o.s = TG.mod(a.s + TG.wrap(b.s - a.s) * u);
    o.flags = a.flags; o.lap = a.lap; o.gear = a.gear;
    o.air = (a.flags & 1) !== 0; o.isDown = (a.flags & 2) !== 0 || a.down > 0; o.finished = t >= m.fin[r];
    o.inPit = (a.flags & 8) !== 0; o.steaming = (a.flags & 16) !== 0; o.dnf = t >= m.dnfT[r];
    o.cum = m.cum[i * N + r] * (1 - u) + m.cum[(i + 1) * N + r] * u;
    o.key = o.finished ? m.finCum[r] + 1e-3 * (1e4 - m.fin[r]) : t < m.gateAt ? -gateOf(m, r) : o.dnf ? -1e6 + m.cum[Math.floor(m.dnfT[r] * m.hz) * N + r] : o.cum;
    if (o.dnf) {   // retired: wheel the bike off to the side of the track over a few seconds, then park it there
      o.isDown = false; o.air = false; o.v = 0; o.throttle = 0; o.brake = 0; o.rpm = 0;
      const hw = TG.hwAt(o.s), sd = Math.sign(o.d) || 1, park = sd * Math.max(Math.abs(o.d), hw + 3.2), k = clamp((t - m.dnfT[r]) / 4, 0, 1);
      o.d += (park - o.d) * k * k * (3 - 2 * k); o.yaw = (o.yaw || 0) * (1 - k) + sd * 0.5 * k; o.roll = (o.roll || 0) * (1 - k) - sd * 0.12 * k; o.pitch = 0;
    }
    const off = Math.abs(o.d) > TG.hwAt(o.s) + 0.3;   // off the track (mechanics area, parked): no ruts under the wheels
    let g = TG.groundAt(o.s, o.d) + (off ? 0 : world.wearHeight(o.s, o.d));
    if (off && !o.inPit && Math.abs(o.d) > TG.hwAt(o.s) + 2.5) { TG.worldAt(o.s, o.d, 0, o.pos); g = world.heightAt(o.pos.x, o.pos.z); }
    o.ground = g;
    TG.worldAt(o.s, o.d, o.air ? Math.max(o.z, g) : g, o.pos);
    o.yawW = TG.headingAt(o.s) + (o.yaw || 0);
  }
  return S;
}
let ORDER = S.slice();
function rank(m, t) {
  ORDER = S.slice().sort((a, b) => b.key - a.key || a.idx - b.idx);
  ORDER.forEach((o, i) => { o.posn = i + 1; });
  return ORDER;
}
// time gap of rider o behind the leader (seconds), or laps down
function gapOf(m, o, t) {
  const ld = ORDER[0];
  if (o === ld) return null;
  if (o.finished && ld.finished) {
    const dl = m.finLap[ld.idx] - m.finLap[o.idx];
    return dl >= 1 ? { laps: dl } : { s: m.fin[o.idx] - m.fin[ld.idx] };
  }
  const dl = Math.floor((ld.cum - o.cum) / L);
  if (dl >= 1 && !ld.finished) return { laps: dl };
  // when was the leader where this rider is now?
  const cum = m.cum, target = o.cum, hz = m.hz;
  let lo = 0, hi = Math.min(m.frames - 1, Math.floor(t * hz) + 1);
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid * N + ld.idx] < target) lo = mid + 1; else hi = mid; }
  const j = lo, c1 = cum[j * N + ld.idx], c0 = j > 0 ? cum[(j - 1) * N + ld.idx] : c1;
  const tj = (j - (c1 > c0 ? (c1 - target) / (c1 - c0) : 0)) / hz;
  return { s: Math.max(0, t - tj) };
}

// ------------------------------------------------------------------ dust, mud spray and steam (one Points object each)
function makePuffs(color, MAXP, { alpha = 0.5, grav = 1.2, grow = 1.8 } = {}) {
  const pPos = new Float32Array(MAXP * 3), pA = new Float32Array(MAXP), pS = new Float32Array(MAXP), parts = [];
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3)); pGeo.setAttribute("aA", new THREE.BufferAttribute(pA, 1)); pGeo.setAttribute("aS", new THREE.BufferAttribute(pS, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 400 }, uColor: { value: new THREE.Color(color) }, uAlpha: { value: alpha } },
    vertexShader: "attribute float aA; attribute float aS; varying float vA; uniform float uScale; void main(){ vA = aA; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = aS * uScale / max(0.5, -mv.z); gl_Position = projectionMatrix * mv; }",
    fragmentShader: "uniform vec3 uColor; uniform float uAlpha; varying float vA; void main(){ vec2 c = gl_PointCoord - 0.5; float d = length(c); if (d > 0.5) discard; gl_FragColor = vec4(uColor, vA * (1.0 - d * 2.0) * uAlpha); }",
    transparent: true, depthWrite: false,
  });
  const pts = new THREE.Points(pGeo, mat); pts.frustumCulled = false; pts.userData.noAO = true; scene.add(pts);
  let n0 = MAXP;   // slots written last frame (so empty frames cost nothing)
  return {
    parts, mat, grav,
    puff(p, n, spread, up, size, life) {
      for (let k = 0; k < n && parts.length < MAXP; k++) parts.push({ x: p.x + (rnd() - 0.5) * 0.4, y: p.y + 0.15, z: p.z + (rnd() - 0.5) * 0.4, vx: (rnd() - 0.5) * spread, vy: rnd() * up, vz: (rnd() - 0.5) * spread, s: size * (0.6 + rnd() * 0.8), life, max: life });
    },
    step(dt) {
      const g = this.grav;
      for (const q of parts) { q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt; q.vy -= g * dt; q.vx *= 0.97; q.vz *= 0.97; q.life -= dt; q.s += dt * grow; }
      for (let i = parts.length - 1; i >= 0; i--) if (parts[i].life <= 0) parts.splice(i, 1);
      const n = Math.max(parts.length, n0); n0 = parts.length;
      for (let i = 0; i < n; i++) {
        const q = parts[i];
        if (q) { pPos[i * 3] = q.x; pPos[i * 3 + 1] = q.y; pPos[i * 3 + 2] = q.z; pA[i] = Math.min(1, (q.life / q.max) * 1.6); pS[i] = q.s; } else { pA[i] = 0; pS[i] = 0; }
      }
      pGeo.setDrawRange(0, parts.length);
      pGeo.attributes.position.needsUpdate = pGeo.attributes.aA.needsUpdate = pGeo.attributes.aS.needsUpdate = true;
    },
  };
}
const DUST_DRY = new THREE.Color(0xc2a17e), DUST_HOT = new THREE.Color(0xd9c3a0), DUST_WET = new THREE.Color(0x4a3524);
const dustFx = makePuffs(0xc2a17e, 3000), steamFx = makePuffs(0xf2f4f6, 600, { alpha: 0.55, grav: -0.6, grow: 1.4 });
const parts = { set length(v) { dustFx.parts.length = 0; steamFx.parts.length = 0; } };   // parts.length = 0 clears both
const puff = (...a) => dustFx.puff(...a);
function stepDust(dt) { dustFx.step(dt); steamFx.step(dt); }
const rain = makeRain(scene);
// wetness of the surface right now (0 dry .. 1 soaked) and how dusty: from the moisture grid, else the rain
const surf = { wet: 0, dust: 1 };

// ------------------------------------------------------------------ pose the bikes from the samples
const prevAir = new Uint8Array(N), prevDown = new Uint8Array(N);
const tmpV = new THREE.Vector3();
function pose(dt, live) {
  for (const o of S) {
    const rig = rigs[o.idx];
    rig.root.position.copy(o.pos);
    // mud: 0 kg clean .. ~15 kg caked
    if (rig.mudU) rig.mudU.value = o.mud != null ? 0.95 * Math.pow(clamp(o.mud / 14, 0, 1), 0.6) : 0;
    if (o.isDown) {
      rig.root.rotation.set(0, o.yawW, 0);
      rig.setDown(true);
      if (live && !prevDown[o.idx]) puff(o.pos, 50, 8, 3.5, 2.2, 2.0);
    } else {
      rig.setDown(false);
      rig.root.rotation.set(-(o.roll || 0), o.yawW, o.pitch || 0);
      rig.setSuspension(o.susp_f ?? 0.3, o.susp_r ?? 0.3);
      rig.setAirborne(o.air);
      rig.setLean(clamp(-(o.roll || 0) * 0.35 - (o.yaw || 0) * 1.2, -1, 1), clamp((o.throttle || 0) * 0.45 - (o.brake || 0) * 0.6 - (o.air ? 0.25 : 0), -1, 1));
      if (rig.setSteer) rig.setSteer(clamp((o.steer || 0) * 0.32, -0.5, 0.5));
      const spin = (o.v || 0) * dt;
      rig.wheelFront.rotation.z -= spin / 0.37;
      rig.wheelRear.rotation.z -= spin / 0.36 * (1 + (o.air ? (o.throttle || 0) * 0.5 : 0));
      if (live && dt > 0) {
        const back = tmpV.set(-Math.cos(o.yawW) * 0.8, 0.05, Math.sin(o.yawW) * 0.8).add(o.pos);
        if (!o.air && (o.throttle || 0) > 0.5 && o.v > 5 && rnd() < 0.5 * surf.dust * Math.min(1, dt * 60)) puff(back, 1, 2.5, 2.4 * (1 - 0.6 * surf.wet), (0.8 + o.v * 0.04) * (1 - 0.45 * surf.wet), 1.0);
        if (prevAir[o.idx] && !o.air) puff(o.pos, Math.round(18 * (0.35 + 0.65 * surf.dust)), 6, 2.2, 1.3, 1.1);
      }
      if (o.steaming && live && dt > 0 && rnd() < Math.min(1, dt * 25)) {   // steam from the radiators
        rig.root.updateMatrixWorld();
        steamFx.puff(rig.root.localToWorld(tmpV.set(0.42, 0.72, (rnd() - 0.5) * 0.3)), 1, 0.8, 1.6, 0.5, 1.4);
      }
    }
    prevAir[o.idx] = o.air ? 1 : 0; prevDown[o.idx] = o.isDown ? 1 : 0;
  }
}
// static poses for the non-moto phases
function poseStatic(m, t) { sample(m, t); rank(m, t); pose(0, false); }

// ------------------------------------------------------------------ cameras and the director
const CAMS = [["director", "Director"], ["tv", "TV"], ["side", "Side"], ["chase", "Chase"], ["heli", "Heli"], ["onboard", "Onboard"]];
let camMode = P.get("cam") || "director", followPick = P.get("follow") && byName[P.get("follow")] != null ? String(byName[P.get("follow")]) : "auto";
const dir = { target: 0, shot: "tv", until: 0, why: "the leader", cue: null, spot: null, since: 0 };
let cut = true, orbit = null;
const pick = (a) => a[Math.floor(Math.random() * a.length)];
function cuesFor(m) {
  const c = [];
  for (const e of m.events) {
    const r = byName[e.rider]; if (r == null) continue;
    if (e.kind === "crash") c.push({ from: e.t - 2.4, to: e.t + 3.6, rider: r, prio: 5, why: "crash", shots: ["tv", "side", "tv", "heli"] });
    else if (e.kind === "dnf") c.push({ from: e.t - 2.0, to: e.t + 5.0, rider: r, prio: 5, why: "DNF", shots: ["tv", "side", "chase"] });
    else if (e.kind === "steam") c.push({ from: e.t - 1.0, to: e.t + 4.0, rider: r, prio: 3, why: "steaming", shots: ["chase", "side", "tv"] });
    else if (e.kind === "pit_in") c.push({ from: e.t - 2.0, to: e.t + 5.0, rider: r, prio: 3, why: "pit stop", shots: ["tv", "heli", "side"] });
    else if (e.kind === "air") c.push({ from: e.t - 2.6, to: e.t + 1.0, rider: r, prio: 3, why: "big air", shots: ["side", "tv", "side"] });
    else if (e.kind === "scrub") c.push({ from: e.t - 2.2, to: e.t + 0.8, rider: r, prio: 2, why: "scrub", shots: ["side", "tv"] });
    else if (e.kind === "pass_lead") c.push({ from: e.t - 4, to: e.t + 3, rider: r, prio: 4, why: "lead change", shots: ["tv", "heli", "chase"] });
    else if (e.kind === "white_flag") c.push({ from: e.t - 2, to: e.t + 4, rider: r, prio: 3, why: "white flag", shots: ["tv"] });
    else if (e.kind === "finish" && (e.pos || 99) <= 3) c.push({ from: e.t - (e.pos === 1 ? 7 : 3), to: e.t + (e.pos === 1 ? 5 : 2), rider: r, prio: 6, why: e.pos === 1 ? "the win" : "P" + e.pos, shots: ["tv", "side"] });
  }
  for (const lc of m.leadChanges) if (!c.some((x) => x.why === "lead change" && Math.abs(x.from + 4 - lc.t) < 3)) c.push({ from: lc.t - 4, to: lc.t + 3, rider: lc.rider, prio: 4, why: "lead change", shots: ["tv", "heli", "chase"] });
  return c.sort((a, b) => a.from - b.from);
}
function setShot(s) { if (s !== dir.shot) cut = true; dir.shot = s; dir.spot = null; }
function direct(m, t) {
  if (followPick !== "auto") dir.target = +followPick;
  const manual = camMode !== "director";
  // the start: gate shot, then the pack into turn 1
  if (t < m.gateAt - 0.2) { if (!manual) setShot("gate"); if (followPick === "auto") dir.target = ORDER[0].idx; dir.why = "30-second board"; dir.until = 0; return; }
  if (t < m.gateAt + 14) { if (!manual) setShot(t < m.gateAt + 5 ? "start" : "heli"); if (followPick === "auto") { dir.target = ORDER[0].idx; dir.why = "the holeshot"; } dir.until = m.gateAt + 14; return; }
  if (dir.cue && t < dir.cue.to && t >= dir.cue.from - 0.5) return;
  dir.cue = null;
  if (followPick === "auto") {
    const live = m.cues.filter((c) => t >= c.from && t < c.from + 0.6 && !(S[c.rider].isDown && c.why !== "crash") && !(S[c.rider].dnf && c.why !== "DNF")).sort((a, b) => b.prio - a.prio)[0];
    if (live && (live.prio >= 4 || t >= dir.until - 2)) {
      if (dir.target !== live.rider) strapFor(live.rider, live.why);
      dir.target = live.rider; dir.cue = live; dir.why = live.why + " · " + RIDERS[live.rider].name; dir.until = live.to; if (!manual) setShot(pick(live.shots)); return;
    }
  }
  if (t < dir.until) return;
  if (followPick === "auto") {
    const run = ORDER.filter((o) => !o.isDown && !o.finished && !o.dnf && !o.inPit);
    let best = null;
    for (let i = 1; i < Math.min(run.length, 12); i++) { const g = gapOf(m, run[i], t); if (g && g.s != null && g.s - (gapOf(m, run[i - 1], t)?.s || 0) < 0.6) { best = { r: run[i], p: run[i].posn - 1 }; break; } }
    // lapping traffic: the leader closing on a lapped rider
    const ld = run[0]; let lap = null;
    if (ld) for (const o of run) if (o !== ld && ld.cum - o.cum > L * 0.9) { const ds = TG.wrap(o.s - ld.s); if (ds > 0 && ds < 30) { lap = o; break; } }
    const roll = Math.random();
    let nt = ld ? ld.idx : 0, why = "the leader", shots = ["tv", "chase", "heli", "side", "tv"];
    if (best && roll < 0.55) { nt = best.r.idx; why = "battle for P" + best.p; shots = ["chase", "tv", "tv", "heli", "side"]; }
    else if (lap && roll < 0.75) { nt = ld.idx; why = "lapping traffic"; shots = ["tv", "chase", "heli"]; }
    else if (roll > 0.85 && run.length > 6) { const o = run[2 + Math.floor(Math.random() * Math.min(10, run.length - 3))]; nt = o.idx; why = "P" + o.posn; shots = ["chase", "tv", "side"]; }
    if (nt !== dir.target) strapFor(nt, why);
    dir.target = nt; dir.why = why; if (!manual) setShot(pick(shots));
  } else if (!manual) setShot(pick(["tv", "chase", "heli", "side", "tv"]));
  dir.until = t + 6 + Math.random() * 4;
}
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), want = new THREE.Vector3(), look = new THREE.Vector3();
const fwd = new THREE.Vector3(), left = new THREE.Vector3();
let shake = 0;
function placeCamera(m, t, dt) {
  const o = S[dir.target], shot = camMode === "director" ? dir.shot : camMode;
  const p = tmpV.copy(o.pos); p.y += 1.0;
  fwd.set(Math.cos(o.yawW), 0, -Math.sin(o.yawW)); left.set(-Math.sin(o.yawW), 0, -Math.cos(o.yawW));
  look.copy(p); let fov = 40, snap = cut, k = 4;
  if (shot === "tv") {
    if (!dir.spot || TG.wrap(o.s - dir.spot.s) > 20 || TG.wrap(dir.spot.s - o.s) > 75) {
      let best = null; for (const sp of world.tvSpots) { const ds = TG.wrap(sp.s - o.s); if (ds > -6 && ds < 55 && (!best || ds < TG.wrap(best.s - o.s))) best = sp; }
      dir.spot = best || world.tvSpots[0]; snap = true;
    }
    want.copy(dir.spot.pos); look.addScaledVector(fwd, 1.5);
    shake += dt; want.x += Math.sin(shake * 1.3) * 0.05; want.y += Math.sin(shake * 1.7) * 0.04;
    fov = clamp(2 * Math.atan(4.2 / want.distanceTo(p)) * 57.3, 6, 46); k = 100;
  } else if (shot === "side") {
    const hw = TG.hwAt(o.s), side = TG.kAt(o.s) ? -Math.sign(TG.kAt(o.s)) : 1;
    TG.worldAt(o.s + 5, side * (hw + 4.5), 0, want); want.y = Math.max(world.heightAt(want.x, want.z), TG.groundAt(o.s + 5, side * hw)) + 1.4;
    look.addScaledVector(fwd, 2.5); fov = 42; k = 5;
  } else if (shot === "chase") {
    want.copy(p).addScaledVector(fwd, -7.5); want.y += 2.4; look.addScaledVector(fwd, 6); fov = 52; k = 4.5;
  } else if (shot === "heli") {
    const a = t * 0.05;
    want.copy(p).addScaledVector(fwd, -20 * Math.cos(a)).addScaledVector(left, 22 + 6 * Math.sin(a)); want.y += 30; fov = 32; k = 1.8;
  } else if (shot === "onboard") {
    const head = tmpV.copy(o.pos).add(new THREE.Vector3(0, 1.82, 0)).addScaledVector(fwd, 0.32);
    want.copy(head); look.copy(head).addScaledVector(fwd, 10); look.y += Math.sin(o.pitch || 0) * 10 - 0.9; fov = 74; k = 100; snap = true;
  } else if (shot === "gate") {
    const g0 = TG.worldAt(-4, -24, TG.zAt(0) + 2.2), g1 = TG.worldAt(1, 8, TG.zAt(0) + 0.6);
    const a = clamp((t - (m.gateAt - 10)) / 10, 0, 1);
    want.copy(g0).lerp(TG.worldAt(-6, -10, TG.zAt(0) + 3.2), a); look.copy(g1); fov = 38; k = 1.5;
  } else if (shot === "start") {
    const lead = ORDER[0];
    want.copy(TG.worldAt(lead.s + 30, TG.hwAt(lead.s + 30) + 10, TG.zAt(lead.s + 30) + 9)); look.copy(lead.pos); look.y += 1; fov = 46; k = 3;
  }
  // stay above the ground
  const gy = world.heightAt(want.x, want.z) + 1.0; if (want.y < gy) want.y = gy;
  if (snap) { camPos.copy(want); camLook.copy(look); cut = false; }
  else { camPos.lerp(want, Math.min(1, dt * k)); camLook.lerp(look, Math.min(1, dt * 7)); }
  camera.position.copy(camPos); camera.lookAt(camLook);
  if (Math.abs(camera.fov - fov) > 0.05) { camera.fov += (fov - camera.fov) * Math.min(1, snap ? 1 : dt * 3); camera.updateProjectionMatrix(); }
  world.aimSun(o.pos);
  const lbl = { tv: "TV", side: "SIDE", chase: "CHASE", heli: "HELI", onboard: "ONBOARD", gate: "GATE", start: "START" }[shot] || shot.toUpperCase();
  $("camlabel").textContent = "CAMERA · " + lbl + (camMode === "director" ? " · DIRECTOR: " + dir.why.toUpperCase() : "");
}
// slow orbit for the qualifying / intermission / overall screens
function placeOrbit(t, dt) {
  const o = orbit;
  const a = o.a0 + t * o.speed;
  want.set(o.c.x + Math.cos(a) * o.r, o.c.y + o.h, o.c.z + Math.sin(a) * o.r);
  const gy = world.heightAt(want.x, want.z) + 2; if (want.y < gy) want.y = gy;
  if (cut) { camPos.copy(want); cut = false; } else camPos.lerp(want, Math.min(1, dt * 2));
  camera.position.copy(camPos); camera.lookAt(o.c); camera.fov = o.fov; camera.updateProjectionMatrix();
  world.aimSun(o.c);
}
let viewOffset = 0;
function applyViewOffset() {
  const w = window.innerWidth, h = window.innerHeight;
  if (viewOffset) camera.setViewOffset(w, h, -w * viewOffset, 0, w, h); else camera.clearViewOffset();
}

// ------------------------------------------------------------------ HUD: timing tower
const ROW_H = 21;
const rowsEl = $("rows");
const rowEls = RIDERS.map((r, i) => {
  const d = document.createElement("div"); d.className = "row"; d.dataset.i = i;
  d.innerHTML = `<span class="p"></span><span class="c" style="background:${r.color}"></span><span class="n"><em>${r.number}</em>${esc(r.name.toUpperCase())}<small>${esc(r.bot)}</small></span><span class="g r"></span><span class="ty r"></span>`;
  rowsEl.appendChild(d); return { el: d, p: d.children[0], g: d.children[3], ty: d.children[4], last: "" };
});
{ const spacer = document.createElement("div"); spacer.style.height = N * ROW_H + "px"; rowsEl.appendChild(spacer); }
rowsEl.addEventListener("click", (e) => { const row = e.target.closest(".row"); if (row) setFollow(row.dataset.i); });
let towerAt = 0;
function hudTower(m, t) {
  const now = performance.now(); if (now - towerAt < 200) return; towerAt = now;
  for (const o of ORDER) {
    const R = rowEls[o.idx], gp = gapOf(m, o, t);
    let g, cls = "g r";
    if (o.dnf && !o.finished) { g = "DNF"; cls += " dnf"; }
    else if (o.inPit && !o.finished) { g = "PIT"; cls += " pit"; }
    else if (o.isDown && !o.finished) { g = "DOWN"; cls += " down"; }
    else if (o.posn === 1) { g = o.finished ? "WINNER" : t < m.gateAt ? "GATE " + (gateOf(m, o.idx) + 1) : "LAP " + (o.lap + 1); cls += o.finished ? " fin" : ""; }
    else if (gp && gp.laps) { g = "+" + gp.laps + (gp.laps > 1 ? " LAPS" : " LAP"); cls += " lap"; }
    else g = t < m.gateAt ? "GATE " + (gateOf(m, o.idx) + 1) : "+" + (gp ? gp.s.toFixed(1) : "0.0");
    const ty = o.tire != null ? Math.round(o.tire * 100) : null;
    const key = o.posn + g + ty + (o.idx === dir.target) + o.finished + o.dnf;
    if (key === R.last) continue; R.last = key;
    R.el.style.transform = `translateY(${(o.posn - 1) * ROW_H}px)`;
    R.p.textContent = o.posn; R.g.textContent = g; R.g.className = cls;
    R.ty.textContent = ty == null ? "" : ty + "%"; R.ty.style.color = ty == null ? "" : ty < 45 ? "#ff6b7f" : ty < 70 ? "#ffb44a" : "#9fe0b4";
    R.el.classList.toggle("on", o.idx === dir.target); R.el.classList.toggle("down", o.isDown && !o.finished); R.el.classList.toggle("fin", o.finished);
    R.el.classList.toggle("dnf", !!o.dnf && !o.finished);
  }
}
function gateOf(m, r) {
  const gates = m.meta.gates;
  if (gates && gates[RIDERS[r].name] != null) return gates[RIDERS[r].name];
  return Math.round(19.5 - (m.val(0, r, "d") || 0));   // gate k sits at d = 19.5 - k
}

// ------------------------------------------------------------------ HUD: banner, lower third
let bannerEv = null, bannerAt = -9;
const PRI = { crash: 4, dnf: 4, finish: 3, pass_lead: 3, white_flag: 3, clock: 3, rain: 3, pit_in: 2, steam: 2, yellow: 2, air: 2, pit_out: 1, penalty: 1, scrub: 1 };
function hudBanner(m, t) {
  for (const e of m.events) {
    if (e.t > t) break;
    if (e.t < t - 0.25 || e === bannerEv) continue;
    const pr = PRI[e.kind]; if (!pr) continue;
    if (e.kind === "finish" && (e.pos || 99) > 3) continue;
    if (bannerEv && t - bannerAt < 1.8 && pr < (PRI[bannerEv.kind] || 0)) continue;
    bannerEv = e; bannerAt = t;
    const dry = e.kind === "rain" && (/stop|dry|ease/i.test(e.text || "") || (e.rain != null && e.rain < 0.05));
    const k = { crash: ["CRASH", ""], air: ["BIG AIR", "air"], finish: [e.pos === 1 ? "WINNER" : "FINISH", "fin"], scrub: ["SCRUB", "scrub"], pass_lead: ["NEW LEADER", "lead"], white_flag: ["WHITE FLAG", "fin"], clock: ["30:00", "flag"],
      dnf: ["DNF", "dnf"], steam: ["STEAM", "steam"], pit_in: ["PIT IN", "pit"], pit_out: ["PIT OUT", "pit"], penalty: ["PENALTY", "pen"], rain: [dry ? "DRY" : "RAIN", "rain"], yellow: ["YELLOW FLAG", "yel"] }[e.kind];
    const rn = e.rider ? `<b>${esc(String(e.rider).toUpperCase())}</b> · ` : "";
    const raw = String(e.text || "");
    const txt = !e.rider || e.kind === "pass_lead" || e.kind === "clock" || e.kind === "white_flag" ? esc(raw.toUpperCase()) : rn + esc(raw.replace(/^[^:]+: /, "").toUpperCase());
    $("banner").innerHTML = `<span class="k ${k[1]}">${k[0]}</span><span class="t">${txt}</span>`;
  }
  $("banner").classList.toggle("in", !!bannerEv && t - bannerAt < 3.4 && t >= bannerAt);
}
let strapAt = -1e9;
function strapFor(r, why) {
  const o = S[r], info = RIDERS[r];
  const el = $("strap"); el.style.setProperty("--c", info.color);
  el.innerHTML = `<span class="pn">P${o.posn || "-"}</span><span class="bd"><b>${esc(info.name.toUpperCase())} <span style="opacity:.6">#${info.number}</span></b><small>${esc(info.bot.toUpperCase())} BOT · ${esc(String(why).toUpperCase())}</small></span>`;
  strapAt = performance.now();
}
function hudStrap() { $("strap").classList.toggle("in", performance.now() - strapAt < 3500 && camMode === "director"); }

// ------------------------------------------------------------------ HUD: clock and flags
function hudClock(m, t) {
  const lead = ORDER[0], el = $("clock");
  const ph = m.id === "moto2" ? "MOTO 2" : "MOTO 1";
  let tm, fl = "", flc = "";
  if (t < m.gateAt) { tm = "30:00"; fl = "GATE " + (m.gateAt - t).toFixed(1); flc = "gate"; }
  else if (t < m.clockEnd) { tm = fmtT(m.clockEnd - t); }
  else {
    tm = "0:00";
    if (t >= m.leaderFin) { fl = "FINISH"; flc = "cheq"; }
    else if (m.whiteT != null && t >= m.whiteT) { fl = "WHITE FLAG · LAST LAP"; flc = "white"; }
    else { fl = "+2 LAPS"; flc = "extra"; }
  }
  el.children[0].textContent = ph + (t >= m.gateAt ? " · LAP " + Math.max(1, (m.finLap[lead.idx] && lead.finished ? m.finLap[lead.idx] : lead.lap + 1)) : "");
  el.children[1].textContent = tm;
  el.children[2].textContent = fl; el.children[2].className = "fl " + flc;
}

// ------------------------------------------------------------------ HUD: telemetry of the followed rider
const tele = $("tele");
tele.innerHTML = `<div class="hd"><span class="num"></span><span class="nm"></span><span class="ps"></span></div><div class="bot"></div>
  <div class="main"><div><div class="spd">0<small>KM/H</small></div><span class="gear">N</span></div>
  <div><div class="rpmv" style="font-size:10px;color:var(--muted);font-weight:700;letter-spacing:1.5px">RPM <b style="color:#fff">0</b></div><div class="rpm"><b></b></div>
  <div class="bars"><div class="vb"><i><b style="--b:#2bd96b"></b></i>THROTTLE</div><div class="vb"><i><b style="--b:#3ec1ff"></b></i>CLUTCH</div><div class="vb"><i><b style="--b:#ff2d3f"></b></i>BRAKES</div></div></div></div>
  <div class="facts"><div><b class="f-lean">0°</b><small>LEAN</small></div><div><b class="f-pitch">0°</b><small>PITCH</small></div><div><b class="f-tyre">–</b><small>TYRE</small></div><div><b class="f-temp">–</b><small>ENGINE</small></div><div><b class="f-fuel">–</b><small>FUEL</small></div></div>
  <div class="facts v3x"><div><b class="f-cool">–</b><small>COOLANT</small></div><div><b class="f-mud">–</b><small>MUD</small></div><div><b class="f-gog">–</b><small>GOGGLES</small></div><div><b class="f-clog">–</b><small>RAD CLOG</small></div></div>
  <div class="stam v3x"><small>STAMINA</small><i><b></b></i><em>–</em></div>
  <div class="state"></div>`;
const TE = { num: tele.querySelector(".num"), nm: tele.querySelector(".nm"), ps: tele.querySelector(".ps"), bot: tele.querySelector(".bot"), spd: tele.querySelector(".spd"), gear: tele.querySelector(".gear"),
  rpmv: tele.querySelector(".rpmv b"), rpm: tele.querySelector(".rpm b"), bars: [...tele.querySelectorAll(".vb b")], lean: tele.querySelector(".f-lean"), pitch: tele.querySelector(".f-pitch"),
  tyre: tele.querySelector(".f-tyre"), temp: tele.querySelector(".f-temp"), fuel: tele.querySelector(".f-fuel"), state: tele.querySelector(".state"),
  cool: tele.querySelector(".f-cool"), mud: tele.querySelector(".f-mud"), gog: tele.querySelector(".f-gog"), clog: tele.querySelector(".f-clog"), stam: tele.querySelector(".stam b"), stamv: tele.querySelector(".stam em") };
let teleAt = 0, teleWho = -1;
function hudTele(m, t) {
  const now = performance.now(); if (now - teleAt < 66) return; teleAt = now;
  const o = S[dir.target], info = RIDERS[o.idx];
  if (teleWho !== o.idx) { teleWho = o.idx; tele.style.setProperty("--c", info.color); TE.num.textContent = info.number; TE.nm.textContent = info.name.toUpperCase(); TE.bot.textContent = info.bot + " bot · " + (BOT_TXT[info.bot] || ""); }
  TE.ps.textContent = "P" + o.posn;
  TE.spd.firstChild.nodeValue = Math.round((o.v || 0) * 3.6);
  TE.gear.textContent = o.isDown ? "–" : (o.gear || "N");
  const rpm = o.rpm || 0; TE.rpmv.textContent = Math.round(rpm / 100) * 100; TE.rpm.style.width = clamp(rpm / 14000, 0, 1) * 100 + "%";
  TE.rpm.style.setProperty("--w", TE.rpm.parentElement.clientWidth + "px");
  const bar = (b, v) => { b.style.height = (v == null ? 0 : clamp(v, 0, 1) * 100) + "%"; };
  bar(TE.bars[0], o.throttle); bar(TE.bars[1], o.clutch); bar(TE.bars[2], o.brake);
  TE.bars[1].parentElement.style.opacity = o.clutch == null ? 0.3 : 1;
  TE.lean.textContent = Math.round(Math.abs(o.roll || 0) * 57.3) + "°" + ((o.roll || 0) > 0.05 ? "L" : (o.roll || 0) < -0.05 ? "R" : "");
  TE.pitch.textContent = Math.round((o.pitch || 0) * 57.3) + "°";
  const pc = (v) => (v == null ? "–" : Math.round(v * 100) + "%");
  TE.tyre.textContent = pc(o.tire); TE.tyre.className = "f-tyre" + (o.tire < 0.45 ? " hot" : o.tire < 0.7 ? " warn" : "");
  TE.temp.textContent = o.temp == null ? "–" : Math.round(o.temp * 100) + "%"; TE.temp.className = "f-temp" + (o.temp > 1 ? " hot" : o.temp > 0.85 ? " warn" : "");
  TE.fuel.textContent = pc(o.fuel); TE.fuel.className = "f-fuel" + (o.fuel < 0.12 ? " hot" : o.fuel < 0.25 ? " warn" : "");
  tele.classList.toggle("v3", !!m.v3);
  if (m.v3) {   // v3: cooling, mud, vision, stamina
    const c = o.coolant;
    TE.cool.textContent = c == null ? "–" : Math.round(c) + "°C"; TE.cool.nextElementSibling.textContent = o.steaming ? "STEAM" : "COOLANT";
    TE.cool.nextElementSibling.className = o.steaming ? "hot" : "";
    TE.cool.className = "f-cool" + (o.steaming ? " hot steam" : c > 110 ? " warn" : "");
    TE.mud.textContent = o.mud == null ? "–" : o.mud.toFixed(1) + " KG"; TE.mud.className = "f-mud" + (o.mud > 10 ? " hot" : o.mud > 5 ? " warn" : "");
    TE.gog.textContent = pc(o.goggles); TE.gog.className = "f-gog" + (o.goggles > 0.7 ? " hot" : o.goggles > 0.4 ? " warn" : "");
    TE.clog.textContent = pc(o.clog); TE.clog.className = "f-clog" + (o.clog > 0.6 ? " hot" : o.clog > 0.3 ? " warn" : "");
    const stv = o.stamina;
    TE.stam.style.width = (stv == null ? 0 : clamp(stv, 0, 1) * 100) + "%";
    TE.stam.style.background = stv == null ? "" : stv < 0.3 ? "var(--alert)" : stv < 0.55 ? "var(--amber)" : "var(--green)";
    TE.stamv.textContent = stv == null ? "–" : Math.round(stv * 100) + "%";
  }
  let st = "", sc = "state";
  if (o.finished) st = "FINISHED · P" + o.posn;
  else if (o.dnf) { st = "DNF · OUT OF THE MOTO"; sc += " down"; }
  else if (o.inPit) { st = "MECHANICS AREA · LAP " + (o.lap + 1); sc += " air"; }
  else if (o.isDown) { st = "DOWN · " + Math.max(0, o.down || 0).toFixed(1) + " S"; sc += " down"; }
  else if (o.air) { st = "AIRBORNE · " + Math.max(0, o.z - TG.zAt(o.s)).toFixed(1) + " M UP"; sc += " air"; }
  else st = TG.section(o.s).label.toUpperCase() + " · LAP " + (o.lap + 1);
  TE.state.textContent = st; TE.state.className = sc;
}

// ------------------------------------------------------------------ HUD: track map
const mapC = $("map"), mg = mapC.getContext("2d");
const B = TG.bounds;
const mb = (() => { const s = Math.min((mapC.width - 40) / (B.x1 - B.x0), (mapC.height - 40) / (B.z1 - B.z0)); return { s, ox: (mapC.width - (B.x1 - B.x0) * s) / 2, oz: (mapC.height - (B.z1 - B.z0) * s) / 2 }; })();
const mxy = (x, z) => [mb.ox + (x - B.x0) * mb.s, mb.oz + (z - B.z0) * mb.s];
const mapBase = document.createElement("canvas"); mapBase.width = mapC.width; mapBase.height = mapC.height;
{
  const g = mapBase.getContext("2d"), T = TG.T; g.lineJoin = "round"; g.lineCap = "round";
  g.beginPath(); for (let i = 0; i < TG.NS; i += 2) { const [x, y] = mxy(T.x[i], -T.y[i]); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath();
  g.strokeStyle = "rgba(0,0,0,0.6)"; g.lineWidth = 16; g.stroke(); g.strokeStyle = "#6a4a30"; g.lineWidth = 11; g.stroke(); g.strokeStyle = "#c79a6c"; g.lineWidth = 4; g.stroke();
  for (const f of T.features) { const i = Math.floor((f.start + f.end) / 2 / TG.STEP) % TG.NS; const [x, y] = mxy(T.x[i], -T.y[i]); g.fillStyle = "#ffe0b0"; g.beginPath(); g.arc(x, y, 2.5, 0, 7); g.fill(); }
  const [x0, y0] = mxy(T.x[0], -T.y[0]); const h0 = T.heading[0];
  g.save(); g.translate(x0, y0); g.rotate(-h0); g.fillStyle = "#fff"; g.fillRect(-2, -12, 4, 24); g.restore();
}
let mapAt = 0;
function hudMap() {
  const now = performance.now(); if (now - mapAt < 33) return; mapAt = now;
  mg.clearRect(0, 0, mapC.width, mapC.height); mg.drawImage(mapBase, 0, 0);
  for (let k = ORDER.length - 1; k >= 0; k--) {
    const o = ORDER[k], [x, y] = mxy(o.pos.x, o.pos.z), on = o.idx === dir.target;
    mg.fillStyle = o.dnf ? "#5a606c" : o.isDown ? "#ff2d3f" : o.info.color; mg.beginPath(); mg.arc(x, y, on ? 8 : 5, 0, 7); mg.fill();
    mg.lineWidth = on ? 3 : 1.2; mg.strokeStyle = on ? "#fff" : "rgba(0,0,0,0.7)"; mg.stroke();
    if (o.posn <= 3 || on) { mg.fillStyle = "#fff"; mg.font = "700 13px 'Titillium Web', sans-serif"; mg.fillText(on ? o.info.name.toUpperCase() : String(o.posn), x + 9, y - 6); }
  }
}

// ------------------------------------------------------------------ name tags over the bikes
const tagsEl = $("tags");
const tags = RIDERS.map((r) => { const d = document.createElement("div"); d.className = "tag"; d.style.setProperty("--c", r.color); d.innerHTML = `<b>${r.number}</b><span>${esc(r.name.toUpperCase())}</span>`; tagsEl.appendChild(d); return { el: d, vis: false, txt: d.children[1] }; });
const proj = new THREE.Vector3();
function hudTags() {
  const w = canvas.clientWidth, h = canvas.clientHeight, onboard = (camMode === "director" ? dir.shot : camMode) === "onboard";
  for (const o of S) {
    const tg = tags[o.idx];
    proj.copy(o.pos); proj.y += o.isDown ? 1.2 : 2.4;
    const dist = proj.distanceTo(camera.position);
    proj.project(camera);
    const vis = !onboard && proj.z < 1 && dist < 85 && Math.abs(proj.x) < 1.05 && Math.abs(proj.y) < 1.05;
    if (vis !== tg.vis) { tg.el.style.display = vis ? "flex" : "none"; tg.vis = vis; }
    if (!vis) continue;
    tg.el.style.transform = `translate(${((proj.x + 1) / 2) * w}px, ${((1 - proj.y) / 2) * h}px) translate(-50%, -100%)`;
    tg.el.classList.toggle("on", o.idx === dir.target); tg.el.classList.toggle("down", o.isDown);
  }
}
tagsEl.querySelectorAll(".tag").forEach((t) => { t.style.left = "0"; t.style.top = "0"; });

// ------------------------------------------------------------------ the big screen in the infield
let screenAt = 0;
function updateScreen(m, t, title) {
  const sc = world.screen; if (!sc) return;
  const now = performance.now(); if (now - screenAt < 1000) return; screenAt = now;
  const g = sc.canvas.getContext("2d"), W = sc.canvas.width, H = sc.canvas.height;
  g.fillStyle = "#06080d"; g.fillRect(0, 0, W, H);
  g.fillStyle = "#ff2d55"; g.fillRect(0, 0, W, 70);
  g.fillStyle = "#fff"; g.font = "italic 900 46px 'Titillium Web', Arial"; g.textBaseline = "middle"; g.fillText("PITWALL MX", 26, 37);
  g.font = "900 40px 'Titillium Web', Arial"; g.textAlign = "right"; g.fillText(title, W - 26, 37); g.textAlign = "left";
  if (!m) { g.font = "900 64px 'Titillium Web', Arial"; g.fillText(title, 40, 300); sc.tex.needsUpdate = true; return; }
  const top = ORDER.slice(0, 10);
  top.forEach((o, i) => {
    const y = 104 + i * 46;
    g.fillStyle = i % 2 ? "#0c1018" : "#10151f"; g.fillRect(20, y - 20, W - 40, 44);
    g.fillStyle = "#fff"; g.font = "900 32px 'Titillium Web', Arial"; g.fillText(String(i + 1), 34, y + 2);
    g.fillStyle = o.info.color; g.fillRect(88, y - 14, 8, 32);
    g.fillStyle = "#fff"; g.fillText(o.info.name.toUpperCase(), 112, y + 2);
    const gp = gapOf(m, o, t); g.textAlign = "right"; g.fillStyle = "#c8ccd6";
    g.fillText(o.dnf ? "DNF" : o.inPit ? "PIT" : o.isDown ? "DOWN" : i === 0 ? "LEADER" : gp && gp.laps ? "+" + gp.laps + " LAP" : "+" + (gp ? gp.s.toFixed(1) : "0.0"), W - 34, y + 2); g.textAlign = "left";
  });
  sc.tex.needsUpdate = true;
}

// ------------------------------------------------------------------ playback controls
let PHASE = null, MI = 0, t = 0, playing = true, speed = +(P.get("speed") || 1), last = performance.now();
const SPEEDS = [1, 2, 4, 8, 16, 32];
const playBtn = $("play"), seekEl = $("seek");
for (const s of SPEEDS) { const b = document.createElement("button"); b.textContent = s + "×"; b.dataset.s = s; b.onclick = () => setSpeed(s); $("speeds").appendChild(b); }
function setSpeed(s) { speed = s; [...$("speeds").children].forEach((b) => b.classList.toggle("on", +b.dataset.s === s)); }
setSpeed(SPEEDS.includes(speed) ? speed : 1);
function setPlaying(p) { playing = p; playBtn.textContent = p ? "❚❚" : "▶"; }
function curMoto() { return MOTOS[MI]; }
function seek(v) { const m = curMoto(); t = clamp(v, 0, m.duration); dir.until = 0; dir.cue = null; cut = true; parts.length = 0; bannerEv = null; prevAir.fill(0); prevDown.fill(1); syncWear(true); }
playBtn.onclick = () => { if (!playing && t >= curMoto().duration) seek(0); setPlaying(!playing); };
seekEl.oninput = () => seek((seekEl.value / 10000) * curMoto().duration);
$("nextCrash").onclick = () => { const e = curMoto().crashes.find((c) => c.t > t + 4); if (e) { seek(e.t - 3.5); setPlaying(true); } };
$("nextLead").onclick = () => { const e = curMoto().leadChanges.find((c) => c.t > t + 5); if (e) { seek(e.t - 5); setPlaying(true); } };
const camWrap = $("cams");
for (const [id, label] of CAMS) { const b = document.createElement("button"); b.textContent = label; b.dataset.cam = id; b.onclick = () => setCam(id); camWrap.appendChild(b); }
function setCam(id) { camMode = id; dir.until = 0; cut = true; [...camWrap.children].forEach((x) => x.classList.toggle("on", x.dataset.cam === id)); }
setCam(CAMS.some(([c]) => c === camMode) ? camMode : "director");
const followSel = $("follow");
RIDERS.map((r, i) => [r, i]).sort((a, b) => a[0].name.localeCompare(b[0].name)).forEach(([r, i]) => { const o = document.createElement("option"); o.value = String(i); o.textContent = `#${r.number} ${r.name} (${r.bot})`; followSel.appendChild(o); });
followSel.value = followPick;
followSel.onchange = () => setFollow(followSel.value);
function setFollow(v) { followPick = v; followSel.value = v; dir.until = 0; dir.cue = null; cut = true; if (v !== "auto") strapFor(+v, "followed"); }
function buildMarks(m) {
  const mk = $("marks"); mk.innerHTML = "";
  const add = (tt, cls, title) => { const i = document.createElement("i"); i.className = cls; i.style.left = (100 * tt / m.duration) + "%"; i.title = title; mk.appendChild(i); };
  for (const e of m.crashes) add(e.t, e.kind === "dnf" ? "dnf" : "", `${fmtT(e.t)} ${e.kind}: ${e.rider} (${e.text})`);
  for (const e of m.events) if (e.kind === "pit_in") add(e.t, "pit", `${fmtT(e.t)} pit stop: ${e.rider}`); else if (e.kind === "rain") add(e.t, "rain", `${fmtT(e.t)} ${e.text || "rain"}`);
  for (const e of m.leadChanges) add(e.t, "lead", `${fmtT(e.t)} lead change: ${RIDERS[e.rider].name}`);
  add(m.clockEnd, "clock", "30:00: clock out");
  if (m.whiteT != null) add(m.whiteT, "flag", "white flag");
  if (isFinite(m.leaderFin)) add(m.leaderFin, "flag", "chequered flag");
}
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "SELECT" || e.target.tagName === "INPUT" && e.target.type !== "range") return;
  if (!PHASE || !PHASE.startsWith("moto")) return;
  if (e.key === " ") { playBtn.onclick(); e.preventDefault(); }
  const n = "123456".indexOf(e.key); if (n >= 0) camWrap.children[n].click();
  if (e.key === "ArrowRight") seek(t + 10 * Math.max(1, speed / 4)); if (e.key === "ArrowLeft") seek(t - 10 * Math.max(1, speed / 4));
  if (e.key === "c" || e.key === "C") $("nextCrash").click(); if (e.key === "l" || e.key === "L") $("nextLead").click();
  if (e.key === "h" || e.key === "H") app.classList.toggle("clean");
  if (e.key === "q" || e.key === "Q") { gov.low = !gov.low; applyQuality(); }
});

// ------------------------------------------------------------------ wear on the track
let wearKey = "";
function syncWear(force) {
  let key, snap = null, kr = 1, kb = 1;
  if (PHASE === "qualifying") key = "fresh";
  else if (PHASE === "intermission") {
    const m2 = MOTOS[1], m1 = MOTOS[0];
    if (m2 && m2.wear) { snap = m2.wear.snaps[0]; key = "m2-0"; } else if (m1 && m1.wear) { snap = m1.wear.snaps.at(-1); kr = 0.85; kb = 0.6; key = "m1-groomed"; }
  } else if (PHASE === "overall") { const m = MOTOS.at(-1); if (m.wear) { snap = m.wear.snaps.at(-1); key = m.id + "-end"; } }
  else { const m = curMoto(); snap = m.wearAt(t); key = m.id + ":" + (snap ? snap.t : "none"); }
  if (!force && key === wearKey) return;
  if (key === wearKey) return;
  wearKey = key; world.applyWear(snap, kr, kb);
}

// ------------------------------------------------------------------ phases
const PHASES = [["qualifying", "Qualifying"], ["moto1", "Moto 1"], ["intermission", "Intermission"], ["moto2", "Moto 2"], ["overall", "Overall"]].filter(([id]) => id !== "moto2" && id !== "intermission" || MOTOS.length > 1);
const visited = new Set();
const nav = $("phases");
PHASES.forEach(([id, label], i) => {
  if (i) { const s = document.createElement("span"); s.className = "sep"; nav.appendChild(s); }
  const b = document.createElement("button"); b.dataset.p = id; b.innerHTML = `<i></i>${label.toUpperCase()}`; b.onclick = () => setPhase(id); nav.appendChild(b);
});
const motoT = {};
function setPhase(id, opts = {}) {
  if (PHASE && PHASE.startsWith("moto")) motoT[PHASE] = t;
  if (PHASE) visited.add(PHASE);
  PHASE = id; app.dataset.phase = id;
  [...nav.querySelectorAll("button")].forEach((b) => { b.classList.toggle("on", b.dataset.p === id); b.classList.toggle("done", visited.has(b.dataset.p) && b.dataset.p !== id); });
  const panel = $("panel");
  cut = true; parts.length = 0; screenAt = 0;
  if (id.startsWith("moto")) {
    MI = id === "moto2" ? 1 : 0;
    const m = curMoto();
    m.cues = m.cues || cuesFor(m);
    panel.hidden = true; viewOffset = 0; applyViewOffset(); camera.updateProjectionMatrix();
    buildMarks(m);
    t = opts.t != null ? clamp(opts.t, 0, m.duration) : motoT[id] ?? Math.max(0, m.gateAt - 9);
    dir.until = 0; dir.cue = null; bannerEv = null; prevDown.fill(1); prevAir.fill(0);
    for (const r of rowEls) r.last = "";
    setPlaying(opts.play ?? true);
    syncWear(true);
  } else {
    setPlaying(false);
    panel.hidden = false; panel.scrollTop = 0;
    viewOffset = 0.28; applyViewOffset(); camera.updateProjectionMatrix();
    if (id === "qualifying") { renderQualifying(panel); poseStatic(MOTOS[0], 0); orbit = { c: TG.worldAt(-2, 4, TG.zAt(0) + 0.8), r: 30, h: 9, speed: 0.05, a0: 2.2, fov: 42 }; }
    if (id === "intermission") { renderIntermission(panel); const m = MOTOS[1] || MOTOS[0]; poseStatic(m, 0); orbit = { c: B.mid.clone().setY(TG.zAt(0) + 4), r: Math.max(B.x1 - B.x0, B.z1 - B.z0) * 0.62, h: 150, speed: 0.025, a0: 0.5, fov: 40 }; }
    if (id === "overall") { renderOverall(panel); const m = MOTOS.at(-1); poseStatic(m, m.duration); orbit = { c: TG.worldAt(14, 0, TG.zAt(14) + 3), r: 42, h: 13, speed: 0.04, a0: 4.0, fov: 46 }; }
    wearKey = ""; syncWear(true);
  }
  const u = new URL(location.href); u.searchParams.set("phase", id); u.searchParams.set("event", EV.id); history.replaceState(null, "", u);
}

// ------------------------------------------------------------------ phase screens
function riderCell(name) {
  const r = RIDERS[byName[name]] || { color: "#888", number: "?", bot: "" };
  return `<span class="sw" style="background:${r.color}"></span><span class="num">${r.number}</span><b>${esc(name)}</b>`;
}
function gateDiagram(gates, orderNames) {
  const cells = [];
  const byGate = {}; for (const [nm, g] of Object.entries(gates)) byGate[g] = nm;
  for (let g = 0; g < 40; g++) {
    const nm = byGate[g], r = nm != null ? RIDERS[byName[nm]] : null, pickN = nm != null ? orderNames.indexOf(nm) + 1 : 0;
    cells.push(`<div title="${nm ? esc(nm) + " · pick " + pickN : "gate " + (g + 1) + " empty"}" style="${r ? `background:linear-gradient(180deg, ${r.color}, ${r.color}88)` : ""}"><b>${pickN || ""}</b><span>${g + 1}</span></div>`);
  }
  return `<div class="gatepick">${cells.join("")}</div><div class="gatenote"><span>◀ INSIDE · GATE 1 (TURN 1 IS A LEFT)</span><span>NUMBER = PICK ORDER</span><span>OUTSIDE · GATE 40 ▶</span></div>`;
}
function renderQualifying(el) {
  const q = (EV.qualifying || []).slice().sort((a, b) => a.order - b.order), pole = q[0] ? q[0].best_lap : 0;
  const gates = {}; for (const e of q) gates[e.name] = e.gate;
  el.innerHTML = `<h2>QUALIFYING <span>·</span> GATE PICK</h2><div class="sub">Each bot alone on a fresh track, standing start, 2 laps. Best lap sets the order to pick a gate.</div>
    ${gateDiagram(gates, q.map((e) => e.name))}
    <table class="t"><thead><tr><th>#</th><th>RIDER</th><th>BOT</th><th class="r">BEST LAP</th><th class="r">GAP</th><th class="r">GATE</th><th class="r">TUNE</th></tr></thead><tbody>
    ${q.map((e, i) => { const r = RIDERS[byName[e.name]] || {}; const st = e.setup || {}; const ecu = st.ecu_map || {};
      return `<tr class="${i === 0 ? "p1" : ""}"><td><b>${e.order}</b></td><td>${riderCell(e.name)}</td><td class="bot">${esc(r.bot || "")}</td><td class="r"><b>${fmtLap(e.best_lap)}</b></td><td class="r">${i ? "+" + (e.best_lap - pole).toFixed(3) : "POLE"}</td><td class="r"><b>${e.gate + 1}</b></td><td class="r" style="color:var(--muted)">${ecu.rev_limiter ? (ecu.rev_limiter / 1000).toFixed(1) + "k · " : ""}susp ${st.suspension_stiffness ?? "–"} · gear ${st.gear_ratio ?? "–"}</td></tr>`; }).join("")}
    </tbody></table>
    <div class="btnrow"><button class="btn" id="goM1">Watch Moto 1 ▶</button></div>`;
  $("goM1").onclick = () => setPhase("moto1", { t: Math.max(0, MOTOS[0].gateAt - 9) });
}
function spark(a, b) {   // torque curve sparkline: moto 1 (grey) vs moto 2 (red)
  const W = 74, H = 22, pts = (c) => c.map((v, i) => `${(i / (c.length - 1)) * W},${H - 2 - v * (H - 4)}`).join(" ");
  return `<svg class="spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><polyline points="${pts(a)}" fill="none" stroke="#6b7488" stroke-width="1.5"/>${b ? `<polyline points="${pts(b)}" fill="none" stroke="#ff2d55" stroke-width="1.5"/>` : ""}</svg>`;
}
function delta(a, b, digits = 2, unit = "") {
  if (a == null || b == null) return `<span class="chg same">–</span>`;
  const d = b - a, eps = digits === 0 ? 0.5 : 0.005;
  if (Math.abs(d) < eps) return `<span class="chg same">${(+b).toFixed(digits)}${unit}</span>`;
  return `${(+a).toFixed(digits)} → <span class="chg ${d > 0 ? "up" : "dn"}">${(+b).toFixed(digits)}${unit}</span>`;
}
let heatMode = "rut";
function renderIntermission(el) {
  const m1 = MOTOS[0], s1 = (EV.setups || {}).moto1 || {}, s2 = (EV.setups || {}).moto2 || {};
  const res = m1.results.length ? m1.results : ORDER.map((o, i) => ({ pos: i + 1, name: o.info.name }));
  let changed = 0;
  const rows = res.map((r) => {
    const a = s1[r.name] || {}, b = s2[r.name] || {}, ea = a.ecu_map || {}, eb = b.ecu_map || {};
    const ch = JSON.stringify(a) !== JSON.stringify(b); if (ch) changed++;
    const info = RIDERS[byName[r.name]] || {};
    return `<tr style="${ch ? "" : "opacity:.55"}"><td><b>${r.pos}</b></td><td>${riderCell(r.name)}</td><td class="bot">${esc(info.bot || "")}</td>
      <td>${ea.torque_curve ? spark(ea.torque_curve, JSON.stringify(ea.torque_curve) !== JSON.stringify(eb.torque_curve) ? eb.torque_curve : null) : "–"}</td>
      <td class="r">${delta(ea.throttle_response, eb.throttle_response)}</td><td class="r">${delta(ea.engine_braking, eb.engine_braking)}</td>
      <td class="r">${delta(ea.rev_limiter, eb.rev_limiter, 0)}</td><td class="r">${delta(a.suspension_stiffness, b.suspension_stiffness)}</td><td class="r">${delta(a.gear_ratio, b.gear_ratio)}</td></tr>`;
  });
  el.innerHTML = `<h2>INTERMISSION <span>·</span> SETUP CHANGES</h2><div class="sub">Track crew grooms (bumps × 0.6, ruts × 0.85). Fresh rear tyre, fuel and a cool engine. ${changed} of ${res.length} bots changed their setup for Moto 2.</div>
    <div class="heatbar"><span>TRACK WEAR</span><button data-h="rut">RUTS</button><button data-h="bump">BRAKING BUMPS</button><span class="lg"><span>NONE</span><i id="heatlg"></i><span id="heatmax">DEEP</span></span></div>
    <canvas id="heat" class="heat" width="1300" height="560"></canvas>
    <div class="stats" id="wearstats"></div>
    <h3>SETUPS · MOTO 1 → MOTO 2 (in Moto 1 finishing order)</h3>
    <table class="t"><thead><tr><th>M1</th><th>RIDER</th><th>BOT</th><th>TORQUE CURVE</th><th class="r">THR. RESPONSE</th><th class="r">ENG. BRAKING</th><th class="r">REV LIMIT</th><th class="r">SUSPENSION</th><th class="r">GEARING</th></tr></thead><tbody>${rows.join("")}</tbody></table>
    <div class="btnrow"><button class="btn" id="goM2">Watch Moto 2 ▶</button><button class="btn ghost" id="backM1">◀ Moto 1 results</button></div>`;
  $("goM2").onclick = () => setPhase("moto2", { t: Math.max(0, MOTOS[1].gateAt - 9) });
  $("backM1").onclick = () => { setPhase("moto1", { t: MOTOS[0].duration - 1, play: false }); };
  el.querySelectorAll(".heatbar button").forEach((b) => { b.onclick = () => { heatMode = b.dataset.h; drawHeat(); }; });
  drawHeat();
}
function wearSnapForHeat() {
  const m1 = MOTOS[0];
  if (!m1.wear) return null;
  const end = m1.wear.snaps.at(-1);
  return { end, rows: m1.wear.rows, bins: m1.wear.bins };
}
function drawHeat() {
  const c = $("heat"); if (!c) return;
  document.querySelectorAll(".heatbar button").forEach((b) => b.classList.toggle("on", b.dataset.h === heatMode));
  const g = c.getContext("2d"), W = c.width, H = c.height; g.clearRect(0, 0, W, H);
  const ws = wearSnapForHeat();
  const sc = Math.min((W - 60) / (B.x1 - B.x0), (H - 60) / (B.z1 - B.z0)), ox = (W - (B.x1 - B.x0) * sc) / 2, oz = (H - (B.z1 - B.z0) * sc) / 2;
  const P2 = (v) => [ox + (v.x - B.x0) * sc, oz + (v.z - B.z0) * sc];
  // track underlay
  const T = TG.T; g.lineJoin = "round"; g.beginPath(); for (let i = 0; i < TG.NS; i += 2) { const [x, y] = P2({ x: T.x[i], z: -T.y[i] }); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath();
  g.strokeStyle = "#2a241f"; g.lineWidth = 15 * sc + 6; g.stroke();
  const ramp = heatMode === "rut" ? [[0, [70, 52, 38]], [0.3, [150, 90, 40]], [0.65, [235, 120, 30]], [1, [255, 40, 60]]] : [[0, [60, 60, 50]], [0.3, [190, 170, 40]], [0.7, [230, 110, 200]], [1, [140, 60, 255]]];
  const colAt = (v) => { v = clamp(v, 0, 1); for (let k = 1; k < ramp.length; k++) if (v <= ramp[k][0]) { const [a, ca] = ramp[k - 1], [b, cb] = ramp[k], u = (v - a) / (b - a); return `rgb(${ca.map((x, j) => Math.round(x + (cb[j] - x) * u)).join(",")})`; } return "rgb(255,40,60)"; };
  $("heatlg").style.background = `linear-gradient(90deg, ${[0, 0.25, 0.5, 0.75, 1].map(colAt).join(",")})`;
  if (!ws) { g.fillStyle = "#888"; g.font = "20px sans-serif"; g.fillText("No wear data in this event", 30, 40); return; }
  const { end, rows, bins } = ws, grid = heatMode === "rut" ? end.rut : end.bump;
  let mx = 1; for (let k = 0; k < grid.length; k++) mx = Math.max(mx, grid[k]);
  const norm = heatMode === "rut" ? Math.max(40, mx) : Math.max(60, mx);
  $("heatmax").textContent = heatMode === "rut" ? (norm / 255 * 0.38 * 100).toFixed(0) + " CM" : Math.round(norm / 255 * 100) + "%";
  const v = new THREE.Vector3();
  const px = Math.max(1.6, sc * 1.1);
  for (let r = 0; r < rows; r++) {
    const s = r + 0.5, hw = TG.hwAt(s);
    for (let b = 0; b < bins; b++) {
      const val = grid[r * bins + b] / norm; if (val < 0.03) continue;
      TG.worldAt(s, (b / (bins - 1) * 2 - 1) * hw * 0.95, 0, v); const [x, y] = P2(v);
      g.fillStyle = colAt(val); g.fillRect(x - px / 2, y - px / 2, px, px);
    }
  }
  // section labels where wear is worst
  const secs = TG.T.sections.map((sc_) => { let sum = 0, n = 0; for (let r = Math.floor(sc_.start); r < Math.min(rows, sc_.end); r++) for (let b = 0; b < bins; b++) { sum += grid[r * bins + b]; n++; } return { sc: sc_, mean: n ? sum / n : 0 }; }).sort((a, b) => b.mean - a.mean);
  g.font = "700 15px 'Titillium Web', sans-serif";
  secs.slice(0, 4).forEach(({ sc: s_ }) => { const mid = (s_.start + s_.end) / 2; TG.worldAt(mid, TG.hwAt(mid) + 10, 0, v); const [x, y] = P2(v); g.fillStyle = "rgba(0,0,0,0.6)"; const tw = g.measureText(s_.label.toUpperCase()).width; g.fillRect(x - 4, y - 14, tw + 8, 19); g.fillStyle = "#fff"; g.fillText(s_.label.toUpperCase(), x, y); });
  // stats
  const rut = end.rut, bump = end.bump; let rs = 0, rmax = 0, bumpy = 0;
  for (let k = 0; k < rut.length; k++) { rs += rut[k]; rmax = Math.max(rmax, rut[k]); if (bump[k] > 76) bumpy++; }
  const worst = secs[0] ? secs[0].sc.label : "–";
  $("wearstats").innerHTML = `<div><b>${(rs / rut.length / 255 * 38).toFixed(1)} cm</b><small>average rut (end of Moto 1)</small></div><div><b>${(rmax / 255 * 38).toFixed(0)} cm</b><small>deepest rut</small></div>
    <div><b>${(100 * bumpy / bump.length).toFixed(1)}%</b><small>of the track bumpy</small></div><div><b>${esc(worst)}</b><small>most worn section (${heatMode === "rut" ? "ruts" : "bumps"})</small></div>`;
}
function renderOverall(el) {
  const pts = (EV.points || []).slice().sort((a, b) => a.overall - b.overall);
  const pod = [pts[1], pts[0], pts[2]].map((p, k) => p ? `<div class="p${[2, 1, 3][k]}" style="--c:${RIDERS[byName[p.name]]?.color || "#888"}"><em>${[2, 1, 3][k]}</em><b>${esc(p.name.toUpperCase())}</b><small>${esc(RIDERS[byName[p.name]]?.bot || "")} BOT · ${p.total} PTS · ${p.moto1}-${p.moto2}</small></div>` : "<div></div>").join("");
  // bot-style standings: average points per style
  const st = {}; for (const p of pts) { const b = RIDERS[byName[p.name]]?.bot || "?"; (st[b] = st[b] || []).push(p.total); }
  const styles = Object.entries(st).map(([b, a]) => [b, a.reduce((x, y) => x + y, 0) / a.length, Math.max(...a)]).sort((a, b) => b[1] - a[1]);
  el.innerHTML = `<h2>OVERALL <span>·</span> AMA POINTS</h2><div class="sub">25-22-20-18-16-15 … 1 for P1–P20 in each moto. Tie → better Moto 2 finish.</div>
    <div class="podium">${pod}</div>
    <div class="cols"><div><h3>BY BOT STYLE (AVERAGE POINTS)</h3><table class="t"><thead><tr><th>STYLE</th><th class="r">AVG</th><th class="r">BEST</th><th></th></tr></thead><tbody>
      ${styles.map(([b, avg, best]) => `<tr><td><b style="text-transform:uppercase">${esc(b)}</b></td><td class="r">${avg.toFixed(1)}</td><td class="r">${best}</td><td style="width:45%"><i style="display:block;height:8px;border-radius:4px;background:var(--red);width:${(avg / (styles[0][1] || 1)) * 100}%"></i></td></tr>`).join("")}</tbody></table></div>
      <div><h3>MOTO WINNERS</h3><table class="t"><tbody>${MOTOS.map((m) => { const w = m.results[0]; return w ? `<tr><td>${m.id.toUpperCase().replace("MOTO", "MOTO ")}</td><td>${riderCell(w.name)}</td><td class="r">${w.time != null ? fmtT(w.time) : ""}</td><td class="r">${w.laps} laps</td></tr>` : ""; }).join("")}</tbody></table></div></div>
    <h3 style="margin-top:14px">OVERALL</h3>
    <table class="t"><thead><tr><th>POS</th><th>RIDER</th><th>BOT</th><th class="r">MOTO 1</th><th class="r">PTS</th><th class="r">MOTO 2</th><th class="r">PTS</th><th class="r">TOTAL</th></tr></thead><tbody>
    ${pts.map((p, i) => `<tr class="${i === 0 ? "p1" : ""}"><td><b>${p.overall}</b></td><td>${riderCell(p.name)}</td><td class="bot">${esc(RIDERS[byName[p.name]]?.bot || "")}</td><td class="r">${p.moto1}</td><td class="r">${p.moto1_pts}</td><td class="r">${p.moto2 ?? "–"}</td><td class="r">${p.moto2_pts ?? "–"}</td><td class="r"><b>${p.total}</b></td></tr>`).join("")}
    </tbody></table>
    <div class="btnrow"><button class="btn ghost" id="again">↺ Watch again from qualifying</button></div>`;
  $("again").onclick = () => { for (const k in motoT) delete motoT[k]; visited.clear(); setPhase("qualifying"); };
}

// ------------------------------------------------------------------ weather (v3): sky, fog, light, rain, dust colour
const wxNow = { rain: 0, overcast: -1 };
function weatherRain() {
  if (!WX.has && !MOTOS.some((m) => m.has("rain"))) return 0;
  if (PHASE && PHASE.startsWith("moto")) return curMoto().rainAt(t);
  if (PHASE === "qualifying") return MOTOS[0].rainAt(MOTOS[0].gateAt);
  if (PHASE === "intermission") { const m = MOTOS[1] || MOTOS[0]; return m.rainAt(m.gateAt); }
  const m = MOTOS.at(-1); return m.rainAt(m.duration);
}
function updateWeather(dt, animDt) {
  const r = weatherRain(), target = WX.overcast(r);
  wxNow.rain = r;
  wxNow.overcast = wxNow.overcast < 0 || Math.abs(target - wxNow.overcast) > 0.35 ? target : wxNow.overcast + (target - wxNow.overcast) * Math.min(1, dt * 0.8);
  world.setWeather(wxNow.overcast, WX.heat);
  const ws = world.wearState;
  surf.wet = ws.moistMean != null && wearHasMoisture() ? ws.moistMean : Math.min(1, r * 0.9 + (WX.preset === "rain" ? 0.6 : WX.preset === "drying" ? 0.3 : 0));
  surf.dust = Math.pow(1 - clamp((surf.wet - 0.2) / 0.6, 0, 1), 2) * (1 + 0.7 * WX.heat);
  dustFx.mat.uniforms.uColor.value.copy(DUST_DRY).lerp(DUST_HOT, WX.heat).lerp(DUST_WET, clamp((surf.wet - 0.25) / 0.5, 0, 1));
  dustFx.mat.uniforms.uAlpha.value = 0.5 + 0.12 * WX.heat;
  rain.update(camera, r, animDt);
  hudWeather(r);
}
function wearHasMoisture() { return MOTOS.some((m) => m.hasMoisture); }
const wxEl = $("wx");
let wxKey = "";
function hudWeather(r) {
  if (!wxEl) return;
  if (!WX.has) { if (!wxEl.hidden) wxEl.hidden = true; return; }
  const pr = (WX.preset || "clear").toUpperCase(), wet = r > 0.05;
  const icon = wet ? "\u2602" : WX.preset === "heat" ? "\u2600" : WX.preset === "clear" ? "\u2600" : "\u2601";
  const key = pr + Math.round(r * 100) + wet;
  if (key === wxKey) return; wxKey = key; wxEl.hidden = false;
  wxEl.className = "wx glass " + (wet ? "wet" : WX.preset === "heat" ? "hot" : "");
  wxEl.innerHTML = `<i>${icon}</i><b>${esc(pr)}</b>${WX.ambient != null ? `<span>${Math.round(WX.ambient)}\u00b0C</span>` : ""}<span class="rn">RAIN ${Math.round(r * 100)}%</span>`;
}

// ------------------------------------------------------------------ main loop
window.addEventListener("resize", resize); resize();
applyQuality();
let wall = 0;
const prof = { js: 0, render: 0, frame: 0 };
function frame(now) {
  requestAnimationFrame(frame);
  const t0 = performance.now();
  const dt = Math.min(0.1, (now - last) / 1000); last = now; wall += dt;
  govern(dt, now);
  world.update(wall);
  updateWeather(dt, playing || !(PHASE && PHASE.startsWith("moto")) ? dt : 0);
  if (PHASE && PHASE.startsWith("moto")) {
    const m = curMoto();
    if (playing) { t = Math.min(m.duration, t + dt * speed); if (t >= m.duration) setPlaying(false); }
    const sdt = playing ? dt * speed : 0;
    sample(m, t); rank(m, t);
    direct(m, t);
    pose(sdt, playing && speed <= 8);
    placeCamera(m, t, dt);
    stepDust(playing ? dt * Math.min(speed, 4) : 0);
    world.dropGates(t, m.gateAt);
    syncWear(false);
    hudTower(m, t); hudBanner(m, t); hudTele(m, t); hudMap(); hudTags(); hudClock(m, t); hudStrap();
    updateScreen(m, t, (m.id === "moto2" ? "MOTO 2" : "MOTO 1") + " · " + (t < m.clockEnd ? fmtT(Math.min(1800, m.clockEnd - Math.max(t, m.gateAt))) : "+2"));
    $("time").textContent = fmtT(t);
    if (document.activeElement !== seekEl) seekEl.value = String(Math.round(10000 * t / m.duration));
  } else if (PHASE) {
    placeOrbit(wall, dt);
    world.dropGates(PHASE === "overall" ? 1e9 : -1e9, 0);
    stepDust(dt);
    updateScreen(null, 0, { qualifying: "GATE PICK", intermission: "INTERMISSION", overall: "OVERALL" }[PHASE]);
  }
  dustFx.mat.uniforms.uScale.value = steamFx.mat.uniforms.uScale.value = renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
  const t1 = performance.now();
  composer.render(dt);
  const t2 = performance.now();
  prof.js += (t1 - t0 - prof.js) * 0.1; prof.render += (t2 - t1 - prof.render) * 0.1; prof.frame += (dt * 1000 - prof.frame) * 0.1;
}
const startPhase = PHASES.some(([p]) => p === P.get("phase")) ? P.get("phase") : "qualifying";
setPhase(startPhase, { t: P.get("t") != null ? +P.get("t") : undefined, play: P.get("pause") ? false : undefined });
requestAnimationFrame((n) => { last = n; frame(n); $("loading").classList.add("gone"); });
window.MX = { prof, get t() { return t; }, seek, setPhase, setPlaying, setCam, setFollow, setSpeed, camera, scene, renderer, world, dir, MOTOS, EV, S, get ORDER() { return ORDER; }, gov, ao, KIT };
