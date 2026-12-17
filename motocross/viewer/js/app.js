// PITWALL MX National: event viewer. Loads viewer/events/<id>/ (SPEC.md §3) and plays the whole event as a broadcast
// (director, timing tower, telemetry, map). v6 events (SPEC §20): Qualifying race (8 laps, everyone) -> Break (highlights,
// gate pick of the top 11) -> Main race (20 laps) -> Podium. Older events: Qualifying -> Moto 1 -> Intermission -> Moto 2 -> Overall.
// With a motocross server (window.MX_API) and nothing in ?event=, the default is LIVE (SPEC §24): /api/live is polled, frames are
// appended and played a few seconds behind the live edge.
// URL: ?event=<id> (default: live if the server is live, else newest in events/index.json), &live=0 (never live),
//      &phase=qualifying|break|main|podium (v6) or qualifying|moto1|intermission|moto2|overall,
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
import { listEvents, loadEvent, loadLive, liveInfo, isV6, LIVE_CAPABLE } from "./event.js";
import { makeTrack } from "./trackgeo.js";
import { buildWorld, rnd } from "./world.js";
import { loadKit } from "./riders.js";
import { makeRain, weatherInfo } from "./weather.js";
import { createDust } from "./dust.js";
import { makeBodies } from "./body.js";
import { makeCockpit } from "./onboard.js";
import { makeDiagram, tearOffs } from "./diagram.js";
import { makeSound } from "./audio/index.js";

const $ = (id) => document.getElementById(id);
const P = new URLSearchParams(location.search);
const app = $("app");
// inside the Pitwall site (/motocross iframes /mx/?embed=1): the site's top bar replaces the viewer's logo row
const EMBED = P.get("embed") === "1" || window.top !== window;
if (EMBED) app.classList.add("embed");
const ICON = {
  play: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.6v10.8L13 8z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.4" y="2.6" width="3.3" height="10.8" rx="1" fill="currentColor"/><rect x="9.3" y="2.6" width="3.3" height="10.8" rx="1" fill="currentColor"/></svg>',
  sun: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="4" fill="currentColor"/><g stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M10 1.5v2.2M10 16.3v2.2M1.5 10h2.2M16.3 10h2.2M4 4l1.6 1.6M14.4 14.4 16 16M4 16l1.6-1.6M14.4 5.6 16 4"/></g></svg>',
  cloud: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 15.5h9a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.6 1.2 2.9 2.9 0 0 0 .2 5.8z" fill="currentColor"/></svg>',
  rain: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 11.5h9a3.3 3.3 0 0 0 .4-6.6 4.8 4.8 0 0 0-9.3 1.1 2.75 2.75 0 0 0 .2 5.5z" fill="currentColor"/><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M6.5 14l-1 3M10.5 14l-1 3M14.5 14l-1 3"/></g></svg>',
};
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const fmtT = (s) => { s = Math.max(0, s); const m = Math.floor(s / 60); return m + ":" + String(Math.floor(s % 60)).padStart(2, "0"); };
const fmtLap = (s) => (s == null ? "-" : Math.floor(s / 60) + ":" + (s % 60).toFixed(3).padStart(6, "0"));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// text that comes from the sim (event text, section labels): drop decorative symbols (separators, arrows, emoji)
const clean = (s) => String(s ?? "").replace(/\s*[\u00b7\u2022]\s*/g, ", ").replace(/[\u00b7\u2022\u2013\u2014\u2190-\u21ff\u2500-\u27bf\u2b00-\u2bff\u{1f000}-\u{1faff}\ufe0f\u00d7]/gu, (c) => (c === "\u2013" || c === "\u2014" ? "-" : c === "\u00d7" ? "x" : " ")).replace(/\s{2,}/g, " ").trim();
// a visual separator between parts of a line (CSS, not a character) and a line joined with it
const DV = '<i class="dv"></i>';
const J = (...a) => a.filter((x) => x != null && x !== "").map((x) => esc(clean(x))).join(DV);
const DEG = "\u00b0";
const BOT_TXT = { basic: "make it go fast", careful: "rolls the jumps, brakes early", steady: "smooth and consistent", tuned: "plans jumps, flies the bike, rides berms", adaptive: "reads ruts, bumps and tyre; retunes between motos" };

// ------------------------------------------------------------------ load the event
const msg = (t) => { $("loadmsg").textContent = t; };
const prog = (p) => { $("loadbar").style.width = Math.round(p * 100) + "%"; };
let EV, MOTOS, LIVE = null;   // LIVE = the live feed (js/event.js Live) while following the server's live event
if (LIVE_CAPABLE && !P.get("event") && P.get("live") !== "0") {
  const info = await liveInfo();
  if (info.active) {
    msg("Joining the live event " + info.event);
    try { LIVE = await loadLive(info, prog); EV = LIVE.ev; MOTOS = LIVE.motos; if (!EV.track || !EV.riders) throw new Error("the live event has no track yet"); }
    catch (e) { console.warn("live:", e); LIVE = null; }
  }
}
// the live event has no race yet (the server is counting down to it): wait for the first one
while (LIVE && !LIVE.motos.length) {
  const nx = LIVE.info.next && LIVE.info.next.at ? Math.max(0, Math.round((LIVE.info.next.at - Date.now()) / 1000)) : null;
  msg("Waiting for the next event" + (nx != null ? ", starts in " + fmtT(nx) : ""));
  await new Promise((r) => setTimeout(r, 1000));
  const info = await LIVE.poll();
  if (info && info.event !== EV.id) { const u = new URL(location.href); u.search = ""; location.replace(u.href); await new Promise(() => {}); }
}
if (!LIVE) {
  const list = await listEvents();
  const evId = P.get("event") || (list[0] && list[0].id);
  if (!evId) { msg("No events in viewer/events/ yet"); throw new Error("no events"); }
  msg("Loading " + evId);
  try { ({ ev: EV, motos: MOTOS } = await loadEvent(evId, prog)); }
  catch (e) { msg("Could not load event " + evId + ": " + e.message); throw e; }
}
const V6 = !!LIVE || isV6(EV);
const RACE_IDS = V6 ? ["qualifying", "main"] : ["moto1", "moto2"];
const LIVE_DELAY = 3.0;   // seconds behind the live edge
msg("Building the track");
await new Promise((r) => setTimeout(r, 30));
const RIDERS = EV.riders, N = RIDERS.length;
const byName = Object.fromEntries(RIDERS.map((r, i) => [r.name, i]));
const TG = makeTrack(EV.track), L = TG.L;
// SPEC §21: a rider on the start spur has s >= L (x metres from the gate = s - L); at x = spur.length it joins the loop at merge_s
const SPUR = EV.track.spur && EV.track.spur.length ? { Ls: EV.track.spur.length, sm: EV.track.spur.merge_s ?? 0 } : null;
const onSpur = (s) => TG.onSpur(s);   // js/trackgeo.js: unroll(s) is continuous across the spur->loop jump, adv(s, ds) moves along the track
const motoOf = (id) => MOTOS.find((m) => m.id === id);
const raceLabel = (m) => ({ qualifying: V6 ? "QUALIFYING" : "QUALIFYING", main: "MAIN RACE", moto1: "MOTO 1", moto2: "MOTO 2" }[m.id] || String(m.id).toUpperCase());
const nPresent = (m) => (m ? m.present.length : N);
const evTitle = () => J(EV.track.name || "National", (V6 ? "" : (EV.motos[0]?.riders || N) + " RIDERS"), EV.id) + (EV.mock || /^mock/.test(EV.id) ? DV + "<b>MOCK DATA</b>" : "");
$("evname").innerHTML = evTitle();
// a rider's livery (SPEC §24) wins over the plain team colour / number; old events have only color and number
for (const r of RIDERS) { const lv = r.livery; if (lv) { if (lv.primary) r.color = lv.primary; if (lv.number != null) r.number = lv.number; } }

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
  const pl = EV.pit_lane || EV.track.pit_lane; if (!pl || pl.entry == null || pl.exit == null) return null;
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
const world = buildWorld({ renderer, scene, TG, riders: RIDERS, pitLane: pitLaneOf(), gateDs: SPUR ? 0.5 : 1.0 });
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
msg("Building the bikes");
const KIT = await loadKit();
const rigs = RIDERS.map((r) => { const rig = KIT.make({ color: r.color, number: r.number, name: r.name, livery: r.livery || null }); rig.root.rotation.order = "YZX"; scene.add(rig.root); return rig; });
window.MX_KIT = KIT;   // the livery editor (site.js) reuses the bike kit for its preview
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
// v4 crash bodies: the rider leaves the bike (js/body.js)
const BODIES = makeBodies({ scene, rigs, groundAt: (s, d, x, z) => groundAt(s, d, x, z) });
let cutBodies = true;   // the next pose() snaps the bodies (after a seek)

// ------------------------------------------------------------------ per-moto derived data: distance, finishes, lead changes
// Incremental (derive(m) continues from the last frame it saw), so a live race that grows can be derived as it comes in.
// cum = distance along the lap since the finish line (negative before the first crossing; on the start spur it counts up
// from the gate), indexed [frame * N + event rider]; riders that are not in the race have -1e9.
const SF = (m) => m.F.s;
function derive(m) {
  const F = m.frames;
  if (!m.cum) {
    Object.assign(m, { cum: new Float32Array(0), cap: 0, dN: 0, fin: new Float64Array(N).fill(Infinity), finCum: new Float32Array(N), finLap: new Int32Array(N), dnfT: new Float64Array(N).fill(Infinity),
      prevS: new Float32Array(N), leadChanges: [], lcLead: -1, lcI: Math.ceil((m.gateAt + 20) * m.hz), leaderFin: Infinity });
    m.v3 = ["coolant", "mud", "stamina", "goggles", "clog"].some((f) => m.has(f));
  }
  if (F > m.cap) {   // grow the cum buffer
    const cap = Math.max(F, Math.ceil(m.cap * 1.5), 1024), nc = new Float32Array(cap * N).fill(-1e9);
    nc.set(m.cum); m.cum = nc; m.cap = cap;
  }
  const cum = m.cum, prev = m.prevS;
  if (m.dN === 0 && F > 0) {
    for (const r of m.present) { const s0 = m.val(0, r, "s"); prev[r] = s0; cum[r] = onSpur(s0) ? TG.unroll(s0) - L : s0 > L / 2 ? s0 - L : s0; }
    m.dN = 1;
  }
  for (let i = m.dN; i < F; i++) for (const r of m.present) {
    const s = m.val(i, r, "s"), p = prev[r];
    let dq;
    if (onSpur(s) || onSpur(p)) dq = TG.unroll(s) - TG.unroll(p);   // on the start spur, or merging into the loop
    else dq = TG.wrap(s - p);
    cum[i * N + r] = cum[(i - 1) * N + r] + dq; prev[r] = s;
    const fl = m.val(i, r, "flags");
    if (m.fin[r] === Infinity && (fl & 4)) { m.fin[r] = i / m.hz; m.finCum[r] = cum[i * N + r]; m.finLap[r] = m.val(i, r, "lap"); m.leaderFin = Math.min(m.leaderFin, m.fin[r]); }
    if (m.dnfT[r] === Infinity && (fl & 32)) m.dnfT[r] = i / m.hz;
  }
  if (F > m.dN) m.dN = F;
  // lead changes (after the first lap), sampled every second
  for (; m.lcI < F; m.lcI += m.hz) {
    const t = m.lcI / m.hz; if (t >= m.leaderFin) break;
    let best = -1, bv = -1e9; for (const r of m.present) { const v = cum[m.lcI * N + r]; if (v > bv) { bv = v; best = r; } }
    if (m.lcLead >= 0 && best !== m.lcLead && bv > L * 0.6) m.leadChanges.push({ t, rider: best, from: m.lcLead });
    m.lcLead = best;
  }
  m.crashes = m.events.filter((e) => e.kind === "crash" || e.kind === "dnf");
  m.whiteT = (m.events.find((e) => e.kind === "white_flag") || {}).t ?? null;
}
for (const m of MOTOS) derive(m);

// ------------------------------------------------------------------ sampling a moto at time t
// Frames are 10 Hz: positions and angles are interpolated with a Catmull-Rom spline through four frames (smooth speed,
// no corners at the frames), angles the short way round (tumbling bodies are wrapped to +-pi), discrete fields
// (flags, lap, gear, rstate) from the frame at or before t. A jump between frames (remount, retirement) falls back to
// linear so the spline never overshoots.
const A = RIDERS.map(() => ({})), Bv = RIDERS.map(() => ({})), A0 = RIDERS.map(() => ({})), B1 = RIDERS.map(() => ({}));
const S = RIDERS.map((r, i) => ({ idx: i, info: r, pos: new THREE.Vector3(), yawW: 0, body: null }));
const ANG = new Set(["pitch", "roll", "yaw", "rpitch", "rroll", "ryaw"]);
const SPL = { s: 25, d: 2.5, z: 2.5, pitch: 1.2, roll: 1.2, yaw: 1.2, rs: 25, rd: 2.5, rz: 2.5, rpitch: 3.2, rroll: 3.2, ryaw: 3.2, susp_f: 1, susp_r: 1, steer: 2, v: 30, throttle: 2, brake: 2 };
const wrapPi = (x) => x - Math.round(x / (2 * Math.PI)) * 2 * Math.PI;
function cr(p0, p1, p2, p3, u, jump) {   // Catmull-Rom; p0/p3 replaced by the near point when a neighbour jumps
  if (Math.abs(p2 - p1) > jump) return u < 0.5 ? p1 : p2;
  if (Math.abs(p1 - p0) > jump) p0 = p1 - (p2 - p1);
  if (Math.abs(p3 - p2) > jump) p3 = p2 + (p2 - p1);
  const u2 = u * u, u3 = u2 * u;
  return 0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}
const DOWN_TXT = { 1: "THROWN OFF", 2: "TUMBLING", 3: "DOWN", 4: "WALKING BACK", 5: "LIFTING THE BIKE", 6: "REMOUNTING" };
// start spur (SPEC §21): s >= L is on the spur; to interpolate across the merge, loop values are written as a continuation of
// the spur (L + Ls + distance past the merge point), then converted back
// to interpolate across the merge, s values are unrolled (continuous), then converted back to the spur (s >= L) or the loop
const spurOut = (v) => (v >= SPUR.sm ? TG.mod(v) : L + SPUR.Ls + (v - SPUR.sm));
function sample(m, t) {
  const f = clamp(t * m.hz, 0, Math.max(0, m.frames - 1.0001)), i = Math.floor(f), u = f - i;
  const i0 = Math.max(0, i - 1), i3 = Math.min(m.frames - 1, i + 2), i2 = Math.min(m.frames - 1, i + 1);
  const v4 = m.has("rstate");
  for (let r = 0; r < N; r++) {
    const o = S[r];
    if (m.slot[r] < 0 || !m.frames) {   // not in this race (the main race has the top 11 of the 24)
      if (!o.absent) { o.absent = true; o.dnf = true; o.isDown = false; o.off = false; o.air = false; o.finished = false; o.v = 0; o.throttle = 0; o.brake = 0; o.rpm = 0; o.key = -2e9; o.cum = -1e9; o.posn = 0; }
      continue;
    }
    o.absent = false;
    const a = m.row(i, r, A[r]), b = m.row(i2, r, Bv[r]), a0 = m.row(i0, r, A0[r]), b1 = m.row(i3, r, B1[r]);
    for (const k of m.fields) {
      const J = SPL[k];
      if (J === undefined) { o[k] = a[k] + (b[k] - a[k]) * u; continue; }
      let p0 = a0[k], p1 = a[k], p2 = b[k], p3 = b1[k];
      if (k === "s" || k === "rs") {
        if (SPUR && (TG.onSpur(p0) || TG.onSpur(p1) || TG.onSpur(p2) || TG.onSpur(p3))) { o[k] = spurOut(cr(TG.unroll(p0), TG.unroll(p1), TG.unroll(p2), TG.unroll(p3), u, J)); continue; }
        p0 = p1 + TG.wrap(p0 - p1); p2 = p1 + TG.wrap(p2 - p1); p3 = p2 + TG.wrap(p3 - p2);
      }
      else if (ANG.has(k)) { p0 = p1 + wrapPi(p0 - p1); p2 = p1 + wrapPi(p2 - p1); p3 = p2 + wrapPi(p3 - p2); }
      o[k] = cr(p0, p1, p2, p3, u, J);
    }
    if (!onSpur(o.s)) o.s = TG.mod(o.s);
    if (v4 && !onSpur(o.rs)) o.rs = TG.mod(o.rs);
    o.flags = a.flags; o.lap = a.lap; o.gear = a.gear;
    if (a.lim !== undefined) o.lim = a.lim; if (a.trim !== undefined) o.trim = a.trim;   // v5 bit fields: from the frame, not interpolated
    if (v4) { o.rstate = a.rstate; if (a.rstate > 0 && b.rstate === 0) o.rstate = u > 0.5 ? 0 : a.rstate; if (a.rstate === 0 && b.rstate > 0 && u > 0.5) o.rstate = b.rstate; }
    else o.rstate = 0;
    o.air = (a.flags & 1) !== 0; o.isDown = (a.flags & 2) !== 0 || a.down > 0 || o.rstate > 0; o.finished = t >= m.fin[r];
    o.off = o.rstate > 0;   // v4: rider and bike apart (s, d, z, pitch, roll, yaw are the bike's)
    o.inPit = (a.flags & 8) !== 0; o.steaming = (a.flags & 16) !== 0; o.dnf = t >= m.dnfT[r];
    o.cum = m.cum[i * N + r] * (1 - u) + m.cum[i2 * N + r] * u;
    o.key = o.finished ? m.finCum[r] + 1e-3 * (1e4 - m.fin[r]) : t < m.gateAt ? -gateOf(m, r) : o.dnf ? -1e6 + m.cum[Math.floor(m.dnfT[r] * m.hz) * N + r] : o.cum;
    if (o.dnf) {   // retired: wheel the bike off to the side of the track over a few seconds, then park it there
      o.isDown = false; o.off = false; o.rstate = 0; o.air = false; o.v = 0; o.throttle = 0; o.brake = 0; o.rpm = 0;
      const hw = TG.hwAt(o.s), sd = Math.sign(o.d) || 1, park = sd * Math.max(Math.abs(o.d), hw + 3.2), k = clamp((t - m.dnfT[r]) / 4, 0, 1);
      o.d += (park - o.d) * k * k * (3 - 2 * k); o.yaw = (o.yaw || 0) * (1 - k) + sd * 0.5 * k; o.roll = (o.roll || 0) * (1 - k) - sd * 0.12 * k; o.pitch = 0;
    }
    const off = !onSpur(o.s) && Math.abs(o.d) > TG.hwAt(o.s) + 0.3;   // off the track (mechanics area, parked): no ruts under the wheels
    let g = TG.groundAt(o.s, o.d) + (off || onSpur(o.s) ? 0 : world.wearHeight(o.s, o.d));
    if (off && !o.inPit && Math.abs(o.d) > TG.hwAt(o.s) + 2.5) { TG.worldAt(o.s, o.d, 0, o.pos); g = world.heightAt(o.pos.x, o.pos.z); }
    o.ground = g;
    TG.worldAt(o.s, o.d, o.air || o.off ? Math.max(o.z, g) : g, o.pos);
    o.yawW = TG.headingAt(o.s) + (o.yaw || 0);
  }
  return S;
}
// ground height under a point (track surface with wear on it, terrain off it) for the rider bodies
function groundAt(s, d, x, z) {
  const hw = TG.hwAt(s);
  if (Math.abs(d) <= hw + 0.3) return TG.groundAt(s, d) + world.wearHeight(s, d);
  if (Math.abs(d) <= hw + 2.5) return TG.groundAt(s, Math.sign(d) * hw);
  return world.heightAt(x, z);
}
let ORDER = S.slice();
function rank(m, t) {
  ORDER = S.filter((o) => !o.absent).sort((a, b) => b.key - a.key || a.idx - b.idx);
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
// dust and roost behind the bikes (js/dust.js, SPEC §23); dustFx below stays for crash / body dust
const dustSys = createDust(scene, TG, { sunDir: world.sunDir, heat: WX.heat, quality: gov.low ? "low" : "high" });
const dustFx = makePuffs(0xc2a17e, 3000), steamFx = makePuffs(0xf2f4f6, 600, { alpha: 0.55, grav: -0.6, grow: 1.4 });
const parts = { set length(v) { dustFx.parts.length = 0; steamFx.parts.length = 0; dustSys.reset(); } };   // parts.length = 0 clears both
const puff = (...a) => dustFx.puff(...a);
function stepDust(dt, simDt = dt) {
  dustFx.step(dt); steamFx.step(dt);
  const mo = world.wearState.moist, hasM = wearHasMoisture(), nb = EV.track.wear_bins || 17, rows = EV.track.wear_rows || Math.ceil(L);
  const moistAt = (o) => { if (!hasM || !mo || onSpur(o.s)) return surf.wet; const row = Math.floor(TG.mod(o.s)) % rows, hw = TG.hwAt(o.s), b = Math.round((clamp(o.d / hw, -1, 1) + 1) / 2 * (nb - 1)); return mo[row * nb + b] ?? surf.wet; };
  dustSys.update(simDt, S.map((o) => (o.absent || o.off || o.isDown || o.dnf ? null : { x: o.pos.x, y: o.pos.y, z: o.pos.z, vx: Math.cos(o.yawW) * (o.v || 0), vz: -Math.sin(o.yawW) * (o.v || 0), speed: o.v || 0, onGround: !o.air, moisture: moistAt(o), dust: o.dust, slip: o.slip })), camera);
}
const rain = makeRain(scene);
// wetness of the surface right now (0 dry .. 1 soaked) and how dusty: from the moisture grid, else the rain
const surf = { wet: 0, dust: 1 };

// ------------------------------------------------------------------ pose the bikes from the samples
const prevAir = new Uint8Array(N), prevDown = new Uint8Array(N);
const tmpV = new THREE.Vector3();
function pose(dt, live) {
  for (const o of S) {
    const rig = rigs[o.idx];
    if (rig.root.visible === !!o.absent) rig.root.visible = !o.absent;
    if (o.absent) { if (BODIES.isOff(o.idx)) BODIES.update(o.idx, o, TG, dt, true); prevAir[o.idx] = 0; prevDown[o.idx] = 0; continue; }
    rig.root.position.copy(o.pos);
    // mud: 0 kg clean .. ~15 kg caked
    if (rig.mudU) rig.mudU.value = o.mud != null ? 0.95 * Math.pow(clamp(o.mud / 14, 0, 1), 0.6) : 0;
    if (o.off && BODIES.ok) {   // v4: the bike slides, tumbles and lies on its side on its own; the rider is a body
      rig.setDown(false);
      const roll = o.roll || 0;
      rig.root.position.y += 0.24 * Math.abs(Math.sin(roll)) * (o.z - o.ground < 0.4 ? 1 : 0.5);   // lying on bars and pegs, not through them
      rig.root.rotation.set(-roll, o.yawW, o.pitch || 0);
      rig.setSuspension(0.05, 0.05);
      const spin = (o.v || 0) * dt;
      rig.wheelFront.rotation.z -= spin / 0.37; rig.wheelRear.rotation.z -= spin / 0.36 + (o.rstate <= 2 ? dt * 6 : 0);
      const onBody = BODIES.update(o.idx, o, TG, dt, cutBodies);
      if (onBody) o.body = BODIES.hipOf(o.idx, o.body || new THREE.Vector3());
      if (live && !prevDown[o.idx]) puff(o.pos, 40, 7, 3, 2.0, 1.8);
      if (live && dt > 0 && o.rstate <= 2 && o.body) {   // dust where the body hits and slides
        const hgt = o.body.y - o.ground;
        if (hgt < 0.6 && rnd() < Math.min(1, dt * 30) * surf.dust) puff(o.body, 1, 2.5, 1.2, 1.1, 1.0);
        if (o.v > 2 && rnd() < Math.min(1, dt * 20) * surf.dust) puff(o.pos, 1, 2, 1, 1, 0.9);
      }
    } else if (o.isDown) {
      BODIES.update(o.idx, o, TG, dt, true); o.body = null;
      rig.root.rotation.set(0, o.yawW, 0);
      rig.setDown(true);
      if (live && !prevDown[o.idx]) puff(o.pos, 50, 8, 3.5, 2.2, 2.0);
    } else {
      if (BODIES.isOff(o.idx)) BODIES.update(o.idx, o, TG, dt, true);
      o.body = null;
      rig.setDown(false);
      rig.root.rotation.set(-(o.roll || 0), o.yawW, o.pitch || 0);
      rig.setSuspension(o.susp_f ?? 0.3, o.susp_r ?? 0.3);
      rig.setAirborne(o.air);
      rig.setLean(clamp(-(o.roll || 0) * 0.35 - (o.yaw || 0) * 1.2, -1, 1), clamp((o.throttle || 0) * 0.45 - (o.brake || 0) * 0.6 - (o.air ? 0.25 : 0), -1, 1));
      if (rig.setSteer) rig.setSteer(clamp((o.steer || 0) * 0.32, -0.5, 0.5));
      const spin = (o.v || 0) * dt;
      rig.wheelFront.rotation.z -= spin / 0.37;
      rig.wheelRear.rotation.z -= spin / 0.36 * (1 + (o.air ? (o.throttle || 0) * 0.5 : 0));
      if (o.steaming && live && dt > 0 && rnd() < Math.min(1, dt * 25)) {   // steam from the radiators
        rig.root.updateMatrixWorld();
        steamFx.puff(rig.root.localToWorld(tmpV.set(0.42, 0.72, (rnd() - 0.5) * 0.3)), 1, 0.8, 1.6, 0.5, 1.4);
      }
    }
    prevAir[o.idx] = o.air ? 1 : 0; prevDown[o.idx] = o.isDown ? 1 : 0;
  }
  cutBodies = false;
}
// static poses for the non-moto phases
function poseStatic(m, t) { sample(m, t); rank(m, t); pose(0, false); }

// ------------------------------------------------------------------ cameras and the director
// Shots: tv (trackside, telephoto), side, chase, heli, onboard (over the bars, js/onboard.js), front (tracking vehicle
// ahead, looking back), close (low trackside close-up), jump (side-on at the next jump), crash (slow orbit around a
// crash, rider body and bike in frame), pit (the mechanics area), gate / start (the start).
// The director follows cues (crashes and pile-ups, riders hit on the ground, big air, scrubs, passes and lead changes,
// pit stops, DNFs, steam, the flags), battles (gap under 0.8 s), riders lining up a jump, lapped traffic; after a big
// crash it shows an instant replay from another angle at half speed (director mode, 1x/2x only), then goes back live.
const CAMS = [["director", "Director"], ["tv", "TV"], ["side", "Side"], ["chase", "Chase"], ["front", "Front"], ["heli", "Heli"], ["onboard", "Onboard"], ["pit", "Pit lane"]];
let camMode = P.get("cam") || "director", followPick = P.get("follow") && byName[P.get("follow")] != null ? String(byName[P.get("follow")]) : "auto";
const dir = { target: 0, shot: "tv", until: 0, why: "the leader", cue: null, spot: null, since: 0, replay: null, lastReplay: -1e9, other: -1, jumpF: null };
let cut = true, orbit = null;
const pick = (a) => a[Math.floor(Math.random() * a.length)];
// severity of a crash at time tc for rider r: speed before it, how high the body flew (v4)
function crashInfo(m, r, tc) {
  const i = clamp(Math.round(tc * m.hz), 1, m.frames - 1);
  let v = 0; for (let k = Math.max(0, i - 6); k <= i; k++) v = Math.max(v, m.val(k, r, "v") || 0);
  let h = 0;
  if (m.has("rstate")) for (let k = i; k < Math.min(m.frames, i + 30); k++) { if (m.val(k, r, "rstate") === 1) h = Math.max(h, m.val(k, r, "rz") - m.val(k, r, "z")); }
  return { v, h };
}
// crash events grouped into incidents (pile-ups): same place, within 2 s
function incidentsOf(m) {
  if (m.incidents && m.fixed) return m.incidents;
  const out = [];
  for (const e of m.events) {
    if (e.kind !== "crash" && e.kind !== "hit") continue;
    const r = byName[e.rider]; if (r == null) continue;
    let g = out.find((x) => e.t - x.t1 <= 2.0 && (e.s == null || x.s == null || Math.abs(TG.wrap(e.s - x.s)) < 30));
    if (!g) { g = { t0: e.t, t1: e.t, s: e.s, riders: [], events: [], why: [] }; out.push(g); }
    g.t1 = e.t; g.events.push(e);
    if (e.kind === "crash" && !g.riders.includes(r)) g.riders.push(r);
    if (e.victim != null && byName[e.victim] != null && !g.riders.includes(byName[e.victim])) g.riders.push(byName[e.victim]);
    if (e.why) g.why.push(clean(e.why));
  }
  for (const g of out) {
    let v = 0, h = 0, lead = g.riders[0];
    for (const r of g.riders) { const ci = crashInfo(m, r, g.t0); if (ci.v > v) { v = ci.v; lead = r; } h = Math.max(h, ci.h); }
    g.v = v; g.h = h; g.lead = lead;
    const hard = g.why.some((w) => /LANDED ON|MID-AIR|RAN OVER|NOSE-DIVE|CASED|OVERJUMP/i.test(w));
    g.score = 2 + 3 * Math.pow(g.riders.length, 1.25) + v / 4 + h * 2.5 + (hard ? 2.5 : 0) + (g.events.some((e) => e.kind === "hit") ? 1.5 : 0);
  }
  return (m.incidents = out);
}
// on-track passes, sampled every 0.5 s (not caused by the other rider crashing or pitting); incremental for live races
function passesOf(m) {
  const st = m.passSt || (m.passSt = { out: [], prev: null, i: Math.ceil((m.gateAt + 12) * m.hz) });
  if (m.passes && m.fixed) return m.passes;
  const out = st.out, step = Math.max(1, Math.round(m.hz / 2)), cum = m.cum, P = m.present;
  const busy = (i, r) => { const f = m.val(i, r, "flags"); return (f & (2 | 8 | 32)) !== 0 || (m.has("rstate") && m.val(i, r, "rstate") > 0); };
  for (; st.i < m.frames; st.i += step) {
    const i = st.i, t = i / m.hz; if (t >= m.leaderFin) break;
    const ord = P.slice().sort((a, b) => cum[i * N + b] - cum[i * N + a]);
    const rk = new Int16Array(N); ord.forEach((r, k) => { rk[r] = k; });
    const prev = st.prev;
    if (prev) for (const r of P) {
      if (rk[r] !== prev[r] - 1 || busy(i, r)) continue;
      const v = ord[rk[r] + 1]; if (v == null || prev[v] !== rk[r] || busy(i, v)) continue;
      if (Math.abs(cum[i * N + r] - cum[i * N + v]) > 25) continue;
      out.push({ t, rider: r, victim: v, pos: rk[r] + 1 });
    }
    st.prev = rk;
  }
  return (m.passes = out);
}
function cuesFor(m) {
  const c = [];
  for (const g of incidentsOf(m)) {
    const n = g.riders.length, big = n >= 3 || g.score >= 12;
    c.push({ from: g.t0 - 2.2, to: g.t1 + 3.4, t: g.t0, rider: g.lead, others: g.riders, prio: n >= 2 ? 6 : 5, why: n >= 3 ? "pile-up" : n === 2 ? "riders down" : "crash",
      shots: ["tv", "side", "tv", "close"], shot2: "crash", switchAt: g.t0 + 0.9, replay: big, score: g.score });
  }
  for (const e of m.events) {
    const r = byName[e.rider]; if (r == null) continue;
    if (e.kind === "dnf") c.push({ from: e.t - 2.0, to: e.t + 5.0, t: e.t, rider: r, prio: 5, why: "DNF", shots: ["tv", "side", "chase"] });
    else if (e.kind === "steam") c.push({ from: e.t - 1.0, to: e.t + 4.0, t: e.t, rider: r, prio: 3, why: "steaming", shots: ["chase", "close", "tv"] });
    else if (e.kind === "pit_in") c.push({ from: e.t - 1.5, to: e.t + 7.0, t: e.t, rider: r, prio: 4, why: "pit stop", shots: ["pit"] });
    else if (e.kind === "air") c.push({ from: e.t - 2.8, to: e.t + 1.2, t: e.t, rider: r, prio: 3, why: "big air", shots: ["jump", "side", "jump"] });
    else if (e.kind === "scrub") c.push({ from: e.t - 2.2, to: e.t + 0.8, t: e.t, rider: r, prio: 2, why: "scrub", shots: ["jump", "side"] });
    else if (e.kind === "pass_lead") c.push({ from: e.t - 4, to: e.t + 3, t: e.t, rider: r, prio: 4, why: "lead change", shots: ["tv", "heli", "chase", "front"] });
    else if (e.kind === "white_flag") c.push({ from: e.t - 2, to: e.t + 4, t: e.t, rider: r, prio: 3, why: "last lap", shots: ["tv", "front"] });
    else if (e.kind === "finish" && (e.pos || 99) <= 3) c.push({ from: e.t - (e.pos === 1 ? 7 : 3), to: e.t + (e.pos === 1 ? 5 : 2), t: e.t, rider: r, prio: 7, why: e.pos === 1 ? "the win" : "P" + e.pos, shots: ["tv", "side"] });
  }
  for (const lc of m.leadChanges) if (!c.some((x) => x.why === "lead change" && Math.abs(x.from + 4 - lc.t) < 3)) c.push({ from: lc.t - 4, to: lc.t + 3, t: lc.t, rider: lc.rider, prio: 4, why: "lead change", shots: ["tv", "heli", "chase"] });
  for (const p of passesOf(m)) if (p.pos <= 6 && p.pos > 1) c.push({ from: p.t - 3, to: p.t + 2, t: p.t, rider: p.rider, others: [p.rider, p.victim], prio: 3, why: "pass for P" + p.pos, shots: ["chase", "front", "tv", "close"] });
  return c.sort((a, b) => a.from - b.from);
}
function setShot(s) { if (s !== dir.shot) cut = true; dir.shot = s; dir.spot = null; dir.jumpF = null; }
function canReplay() { return camMode === "director" && followPick === "auto" && speed <= 2 && playing && !reel.on; }
function direct(m, t) {
  if (dir.replay) return;
  if (followPick !== "auto") dir.target = +followPick;
  const manual = camMode !== "director";
  // the start: gate shot, then the pack into turn 1
  if (t < m.gateAt - 0.2) { if (!manual) setShot("gate"); if (followPick === "auto") dir.target = ORDER[0].idx; dir.why = "30-second board"; dir.until = 0; return; }
  if (t < m.gateAt + 12) { if (!manual) setShot(t < m.gateAt + 5 ? "start" : "heli"); if (followPick === "auto") { dir.target = ORDER[0].idx; dir.why = "the holeshot"; } dir.until = m.gateAt + 12; return; }
  const cue = dir.cue;
  if (cue && t < cue.to && t >= cue.from - 0.5) {
    if (cue.shot2 && !cue.switched && t >= cue.switchAt && !manual) { cue.switched = true; setShot(cue.shot2); }
    return;
  }
  if (cue && t >= cue.to && cue.replay && canReplay() && t - dir.lastReplay > 50) {   // instant replay of a big crash
    dir.lastReplay = t; dir.cue = null;
    dir.replay = { back: t, from: cue.t - 1.4, to: cue.t + 3.2, rider: cue.rider };
    dir.target = cue.rider; dir.why = "replay"; setShot(pick(["side", "close", "crash"]));
    return "replay";
  }
  dir.cue = null;
  if (followPick === "auto") {
    const live = (m.cues || (m.cues = cuesFor(m))).filter((c) => t >= c.from && t < c.from + 0.6 && !(S[c.rider].isDown && !/crash|pile|down/.test(c.why)) && !(S[c.rider].dnf && c.why !== "DNF")).sort((a, b) => b.prio - a.prio)[0];
    if (live && (live.prio >= 4 || t >= dir.until - 2)) {
      live.switched = false;
      dir.target = live.rider; dir.cue = live; dir.why = live.why; dir.until = live.to; if (!manual) setShot(pick(live.shots));
      if (live.others && live.others.length === 2 && /pass/.test(live.why)) strapDuo(live.others[0], live.others[1], live.why);
      else strapFor(live.rider, live.why, live.others && live.others.length > 2 ? live.others.length + " RIDERS DOWN" : null);
      return;
    }
  }
  if (t < dir.until) return;
  if (followPick === "auto") {
    const run = ORDER.filter((o) => !o.isDown && !o.finished && !o.dnf && !o.inPit);
    // the closest battle near the front (gap to the rider ahead under 0.8 s)
    let best = null;
    for (let i = 1; i < Math.min(run.length, 12); i++) {
      const g = gapOf(m, run[i], t), g0 = gapOf(m, run[i - 1], t);
      if (g && g.s != null && g.s - (g0?.s || 0) < 0.8) { const gap = g.s - (g0?.s || 0); if (!best || run[i].posn < best.r.posn) best = { r: run[i], a: run[i - 1], p: run[i].posn - 1, gap }; }
    }
    // lapping traffic: the leader closing on a lapped rider
    const ld = run[0]; let lap = null;
    if (ld) for (const o of run) if (o !== ld && ld.cum - o.cum > L * 0.9) { const ds = TG.wrap(o.s - ld.s); if (ds > 0 && ds < 30) { lap = o; break; } }
    const roll = Math.random();
    let nt = ld ? ld.idx : 0, why = "the leader", shots = ["tv", "chase", "heli", "side", "front", "close", "tv"], duo = null;
    if (best && roll < 0.6) { nt = best.r.idx; why = "battle for P" + best.p; shots = ["chase", "front", "tv", "close", "side", "onboard"]; duo = best; }
    else if (lap && roll < 0.75) { nt = ld.idx; why = "lapping traffic"; shots = ["tv", "chase", "heli"]; }
    else if (roll > 0.82 && run.length > 4) { const o = run[1 + Math.floor(Math.random() * Math.min(8, run.length - 2))]; nt = o.idx; why = "P" + o.posn; shots = ["chase", "tv", "side", "onboard", "close"]; }
    // a jump coming up for the chosen rider: the jump camera
    const o = S[nt], jf = nextJump(o.s, 70);
    if (jf && jf.ds > 25 && Math.random() < 0.45) { shots = ["jump"]; if (why === "the leader") why = "the leader at the " + jumpName(jf.f); }
    if (duo) strapDuo(duo.a.idx, duo.r.idx, why, duo.gap); else if (nt !== dir.target) strapFor(nt, why);
    dir.target = nt; dir.why = why; if (!manual) setShot(pick(shots));
  } else if (!manual) setShot(pick(["tv", "chase", "heli", "side", "front", "close", "onboard"]));
  dir.until = t + (dir.shot === "onboard" ? 7 : 5) + Math.random() * 4;
}
function featureIn(a, b) { for (const f of TG.T.features || []) if (TG.wrap(f.end - a) > 0 && TG.wrap(f.start - b) < 0 && TG.wrap(f.start - a) < b - a + 40) return true; return false; }
function nextJump(s, within) {
  let best = null;
  for (const f of TG.T.features || []) { const ds = TG.wrap(f.start - TG.loopS(s)); if (ds > -3 && ds < within && (!best || ds < best.ds)) best = { f, ds }; }
  return best;
}
const jumpName = (f) => { const sc = TG.section((f.start + f.end) / 2); return clean(sc.label).toLowerCase().replace(/^.*,\s*/, "") || "jump"; };
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), want = new THREE.Vector3(), look = new THREE.Vector3();
const fwd = new THREE.Vector3(), left = new THREE.Vector3(), focus = new THREE.Vector3(), camUp = new THREE.Vector3(0, 1, 0);
let shake = 0, orbitA = 0;
// onboard cockpit (one, moved to whichever bike is followed)
const COCK = rigs.map(() => null);
let cockOn = -1;
function cockpitFor(i) {
  if (cockOn === i) return COCK[i];
  if (cockOn >= 0) cockpitOff();
  const rig = rigs[i]; if (!rig.chassis) return null;
  if (!COCK[i]) COCK[i] = makeCockpit({ color: RIDERS[i].color });
  rig.chassis.add(COCK[i].root);
  const body = rig.chassis.getObjectByName("body"); if (body) body.visible = false;
  if (rig.rider && rig.rider.parent && !BODIES.isOff(i)) rig.rider.visible = false;
  cockOn = i; return COCK[i];
}
function cockpitOff() {
  if (cockOn < 0) return;
  const rig = rigs[cockOn], c = COCK[cockOn];
  if (c) c.root.removeFromParent();
  const body = rig.chassis.getObjectByName("body"); if (body) body.visible = true;
  if (rig.rider) rig.rider.visible = true;
  cockOn = -1;
}
const headY = { v: 0, has: false };
function placeCamera(m, t, dt) {
  const o = S[dir.target];
  let shot = reel.on || camMode === "director" ? dir.shot : camMode;
  if (shot === "onboard" && (o.off || o.isDown)) shot = "crash";
  if (shot === "close" && (!dir.spot || !dir.spot.close) && featureIn(TG.adv(o.s, -6), TG.adv(o.s, 40))) shot = "chase";   // a jump face would hide the rider
  if (shot !== "onboard") cockpitOff();
  // what to frame: the bike, or between bike and rider when they are apart
  focus.copy(o.pos); focus.y += 1.0;
  let spread = 0;
  if (o.off && o.body) { focus.lerp(o.body, o.rstate <= 3 ? 0.6 : 0.4); spread = o.body.distanceTo(o.pos); }
  const p = focus;
  fwd.set(Math.cos(o.yawW), 0, -Math.sin(o.yawW)); left.set(-Math.sin(o.yawW), 0, -Math.cos(o.yawW));
  if (o.off) { const h = TG.headingAt(o.s); fwd.set(Math.cos(h), 0, -Math.sin(h)); left.set(-Math.sin(h), 0, -Math.cos(h)); }
  look.copy(p); let fov = 40, snap = cut, k = 4, up = 0;
  const frameW = 4.2 + spread * 1.2;
  if (shot === "tv") {
    if (!dir.spot || TG.wrap(o.s - dir.spot.s) > 20 || TG.wrap(dir.spot.s - o.s) > 75) {
      let best = null; for (const sp of world.tvSpots) { const ds = TG.wrap(sp.s - TG.loopS(o.s)); if (ds > -6 && ds < 55 && (!best || ds < TG.wrap(best.s - TG.loopS(o.s)))) best = sp; }
      dir.spot = best || world.tvSpots[0]; snap = true;
    }
    want.copy(dir.spot.pos); look.addScaledVector(fwd, o.off ? 0 : 1.5);
    shake += dt; want.x += Math.sin(shake * 1.3) * 0.05; want.y += Math.sin(shake * 1.7) * 0.04;
    fov = clamp(2 * Math.atan(frameW / want.distanceTo(p)) * 57.3, 5, 46); k = 100;
  } else if (shot === "close") {   // low, close to the track edge, ahead of the rider, panning as it goes by
    if (!dir.spot || !dir.spot.close || TG.wrap(o.s - dir.spot.s) > 12) {
      const s0 = TG.adv(o.s, 22 + Math.random() * 10), sd = Math.random() < 0.5 ? 1 : -1;
      const pp = TG.worldAt(s0, sd * (TG.hwAt(s0) + 2.2), 0); pp.y = Math.max(world.heightAt(pp.x, pp.z), TG.groundAt(s0, sd * TG.hwAt(s0))) + 0.7;
      dir.spot = { s: s0, pos: pp, close: true }; snap = true;
    }
    want.copy(dir.spot.pos); look.addScaledVector(fwd, 0.6);
    fov = clamp(2 * Math.atan(frameW * 0.7 / want.distanceTo(p)) * 57.3, 8, 55); k = 100;
  } else if (shot === "side") {
    const hw = TG.hwAt(o.s), side = TG.kAt(o.s) ? -Math.sign(TG.kAt(o.s)) : 1;
    const s5 = TG.adv(o.s, 5); TG.worldAt(s5, side * (hw + 4.5 + spread * 0.5), 0, want); want.y = Math.max(world.heightAt(want.x, want.z), TG.groundAt(s5, side * hw)) + 1.4;
    look.addScaledVector(fwd, o.off ? 0 : 2.5); fov = 42 + spread; k = 5;
  } else if (shot === "chase") {
    want.copy(p).addScaledVector(fwd, -7.5); want.y += 2.4; look.addScaledVector(fwd, 6); fov = 52; k = 4.5;
  } else if (shot === "front") {   // tracking vehicle ahead, looking back at the rider
    want.copy(p).addScaledVector(fwd, 10).addScaledVector(left, 2.2); want.y += featureIn(TG.loopS(o.s), TG.adv(o.s, 16)) ? 4 : 1.2;
    look.addScaledVector(fwd, -1.5); fov = 34; k = 3.2;
  } else if (shot === "heli") {
    const a = t * 0.05;
    want.copy(p).addScaledVector(fwd, -20 * Math.cos(a)).addScaledVector(left, 22 + 6 * Math.sin(a)); want.y += 30; fov = 32; k = 1.8;
  } else if (shot === "jump") {   // side-on at the jump, wide enough for take-off to landing
    if (!dir.jumpF) {
      const j = nextJump(TG.adv(o.s, -8), 90); if (j) {
        const f = j.f, mid = (f.start + f.end) / 2, sd = TG.kAt(mid) ? -Math.sign(TG.kAt(mid)) : 1, hw = TG.hwAt(mid);
        const pp = TG.worldAt(mid - 4, sd * (hw + 14), 0); pp.y = Math.max(world.heightAt(pp.x, pp.z), TG.zAt(mid)) + 1.2 + (f.peak || 2) * 0.6;
        dir.jumpF = { f, pos: pp, mid }; snap = true;
      }
    }
    if (dir.jumpF && TG.wrap(o.s - dir.jumpF.f.end) < 25) {
      want.copy(dir.jumpF.pos); fov = clamp(2 * Math.atan(9 / want.distanceTo(p)) * 57.3, 18, 60); k = 100;
    } else { want.copy(p).addScaledVector(fwd, -7.5); want.y += 2.4; look.addScaledVector(fwd, 6); fov = 52; k = 4.5; }
  } else if (shot === "crash") {   // slow orbit around the incident, low
    orbitA += dt * 0.22;
    const r = 7 + spread * 0.6, a = orbitA;
    want.copy(p).addScaledVector(fwd, Math.cos(a) * r).addScaledVector(left, Math.sin(a) * r + 2); want.y += 1.8 + spread * 0.2;
    look.y -= 0.4; fov = 46; k = 2.5;
  } else if (shot === "pit") {
    const PL = world.pitLane;
    if (PL) {
      const sg = PL.sg ?? (PL.side === "left" ? 1 : -1), off = PL.off ?? 6, box = PL.box ?? (PL.entry + PL.exit) / 2;
      TG.worldAt(box + 24, sg * (TG.hwAt(box) + off + 10), 0, want); want.y = world.heightAt(want.x, want.z) + 4.5;
      const boxP = TG.worldAt(box, sg * (TG.hwAt(box) + off), 0); boxP.y = world.heightAt(boxP.x, boxP.z) + 1;
      look.copy(o.inPit ? p : boxP); fov = o.inPit ? clamp(2 * Math.atan(8 / want.distanceTo(look)) * 57.3, 14, 50) : 44; k = 100;
    } else { want.copy(p).addScaledVector(fwd, -7.5); want.y += 2.4; fov = 52; }
  } else if (shot === "onboard") {
    const ck = cockpitFor(o.idx), rig = rigs[o.idx];
    if (ck) {
      ck.update({ steer: clamp((o.steer || 0) * 0.32, -0.5, 0.5), lean: -(o.roll || 0), brake: o.brake || 0, throttle: o.throttle || 0 });
      rig.root.updateMatrixWorld(true);
      const ly = clamp((o.throttle || 0) * 0.45 - (o.brake || 0) * 0.6, -1, 1);
      const head = rig.chassis.localToWorld(new THREE.Vector3(-0.08 + 0.06 * ly, o.air ? 1.68 : 1.64, 0));
      // the rider's legs soak the bumps: the head follows the chassis loosely up and down
      if (!headY.has || cut) { headY.v = head.y; headY.has = true; } else headY.v += (head.y - headY.v) * Math.min(1, dt * 14);
      head.y = headY.v * 0.7 + head.y * 0.3;
      const cq = rig.chassis.getWorldQuaternion(new THREE.Quaternion());
      const f = new THREE.Vector3(1, -0.4, 0).normalize().applyQuaternion(cq);
      const bu = new THREE.Vector3(0, 1, 0).applyQuaternion(cq);
      camUp.set(0, 1, 0).lerp(bu, 0.55).normalize();
      want.copy(head); look.copy(head).addScaledVector(f, 10); fov = 76; k = 100; snap = true; up = 1;
    } else {
      const head = tmpV.copy(o.pos).add(new THREE.Vector3(0, 1.82, 0)).addScaledVector(fwd, 0.32);
      want.copy(head); look.copy(head).addScaledVector(fwd, 10); look.y += Math.sin(o.pitch || 0) * 10 - 0.9; fov = 74; k = 100; snap = true;
    }
  } else if (shot === "gate") {
    const g0 = TG.worldAt(-4, -24, TG.zAt(0) + 2.2), g1 = TG.worldAt(1, 8, TG.zAt(0) + 0.6);
    const a = clamp((t - (m.gateAt - 10)) / 10, 0, 1);
    want.copy(g0).lerp(TG.worldAt(-6, -10, TG.zAt(0) + 3.2), a); look.copy(g1); fov = 38; k = 1.5;
  } else if (shot === "start") {
    const lead = ORDER[0];
    { const s30 = TG.adv(lead.s, 30); want.copy(TG.worldAt(s30, TG.hwAt(s30) + 10, TG.zAt(s30) + 9)); } look.copy(lead.pos); look.y += 1; fov = 46; k = 3;
  }
  if (!up) camUp.set(0, 1, 0);
  // stay above the ground
  const gy = world.heightAt(want.x, want.z) + (shot === "onboard" ? -5 : shot === "close" ? 0.5 : 1.0); if (want.y < gy) want.y = gy;
  if (snap) { camPos.copy(want); camLook.copy(look); cut = false; }
  else { camPos.lerp(want, Math.min(1, dt * k)); camLook.lerp(look, Math.min(1, dt * 7)); }
  camera.position.copy(camPos); camera.up.copy(camUp); camera.lookAt(camLook);
  if (Math.abs(camera.fov - fov) > 0.05) { camera.fov += (fov - camera.fov) * Math.min(1, snap ? 1 : dt * 3); camera.updateProjectionMatrix(); }
  camera.near = shot === "onboard" ? 0.05 : 0.25; camera.updateProjectionMatrix();
  world.aimSun(o.pos);
  const lbl = { tv: "TV", side: "SIDE", chase: "CHASE", front: "FRONT", close: "CLOSE-UP", heli: "HELI", onboard: "ONBOARD", gate: "GATE", start: "START", jump: "JUMP CAM", crash: "CRASH CAM", pit: "PIT LANE" }[shot] || shot.toUpperCase();
  const cl = J("CAMERA " + lbl, camMode === "director" ? "DIRECTOR: " + (dir.replay ? "REPLAY" : dir.why).toUpperCase() : "");
  if (cl !== camLabelH) { $("camlabel").innerHTML = cl; camLabelH = cl; }
  curShot = shot;
  return shot;
}
let camLabelH = "", curShot = "tv";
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
let ROW_H = 21, towerN = -1;   // rows are bigger when few riders race (11 in the v6 main race, 12 in old motos)
function setTowerSize(n) {
  if (n === towerN) return; towerN = n; ROW_H = n <= 16 ? 26 : 21;
  $("tower").style.setProperty("--rows", n); $("tower").style.setProperty("--rowh", ROW_H + "px");
  app.classList.toggle("few", n <= 16);
  spacer.style.height = n * ROW_H + "px";
  for (const r of rowEls) r.last = "";
}
const rowsEl = $("rows");
const rowEls = RIDERS.map((r, i) => {
  const d = document.createElement("div"); d.className = "row"; d.dataset.i = i;
  d.innerHTML = `<span class="p"></span><span class="c" style="background:${r.color}"></span><span class="n"><em>${r.number}</em>${esc(r.name.toUpperCase())}<small>${esc(r.bot)}</small></span><span class="g r"></span><span class="ty r"></span>`;
  rowsEl.appendChild(d); return { el: d, p: d.children[0], g: d.children[3], ty: d.children[4], last: "" };
});
const spacer = document.createElement("div"); rowsEl.appendChild(spacer);
rowsEl.addEventListener("click", (e) => { const row = e.target.closest(".row"); if (row) setFollow(row.dataset.i); });
let towerAt = 0;
function hudTower(m, t) {
  const now = performance.now(); if (now - towerAt < 200) return; towerAt = now;
  setTowerSize(ORDER.length);
  for (const o of S) { const R = rowEls[o.idx], h = !!o.absent; if (R.hidden !== h) { R.hidden = h; R.el.style.display = h ? "none" : ""; } }
  for (const o of ORDER) {
    const R = rowEls[o.idx], gp = gapOf(m, o, t);
    let g, cls = "g r";
    if (o.dnf && !o.finished) { g = "DNF"; cls += " dnf"; }
    else if (o.inPit && !o.finished) { g = "PIT"; cls += " pit"; }
    else if (o.isDown && !o.finished) { g = o.rstate >= 5 ? "REMOUNT" : o.rstate === 4 ? "WALKING" : "DOWN"; cls += " down"; }
    else if (o.posn === 1) { g = o.finished ? "WINNER" : t < m.gateAt ? "GATE " + (gateOf(m, o.idx) + 1) : "LAP " + Math.min(m.laps || 999, o.lap + 1); cls += o.finished ? " fin" : ""; }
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
const PRI = { hit: 4, crash: 4, dnf: 4, finish: 3, pass_lead: 3, white_flag: 3, clock: 3, rain: 3, pit_in: 2, steam: 2, yellow: 2, air: 2, pit_out: 1, penalty: 1, scrub: 1 };
function hudBanner(m, t) {
  for (const e of m.events) {
    if (e.t > t) break;
    if (e.t < t - 0.25 || e === bannerEv) continue;
    const pr = PRI[e.kind]; if (!pr) continue;
    if (e.kind === "finish" && (e.pos || 99) > 3) continue;
    if (bannerEv && t - bannerAt < 1.8 && pr < (PRI[bannerEv.kind] || 0)) continue;
    bannerEv = e; bannerAt = t;
    const dry = e.kind === "rain" && (/stop|dry|ease/i.test(e.text || "") || (e.rain != null && e.rain < 0.05));
    const k = { hit: ["HIT", ""], crash: ["CRASH", ""], air: ["BIG AIR", "air"], finish: [e.pos === 1 ? "WINNER" : "FINISH", "fin"], scrub: ["SCRUB", "scrub"], pass_lead: ["NEW LEADER", "lead"], white_flag: ["WHITE FLAG", "fin"], clock: ["30:00", "flag"],
      dnf: ["DNF", "dnf"], steam: ["STEAM", "steam"], pit_in: ["PIT IN", "pit"], pit_out: ["PIT OUT", "pit"], penalty: ["PENALTY", "pen"], rain: [dry ? "DRY" : "RAIN", "rain"], yellow: ["YELLOW FLAG", "yel"] }[e.kind];
    const raw = clean(e.text || "");
    const txt = !e.rider || e.kind === "pass_lead" || e.kind === "clock" || e.kind === "white_flag" || e.kind === "hit" ? esc(raw.toUpperCase())
      : `<b>${esc(clean(e.rider).toUpperCase())}</b>` + DV + esc(raw.replace(/^[^:]+: /, "").replace(new RegExp("^" + String(e.rider).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*", "i"), "").toUpperCase());
    $("banner").innerHTML = `<span class="k ${k[1]}">${k[0]}</span><span class="t">${txt}</span>`;
  }
  $("banner").classList.toggle("in", !!bannerEv && t - bannerAt < 3.4 && t >= bannerAt);
}
let strapAt = -1e9;
// lower thirds: one rider (position, name, number, bot style, why the camera is on them, a fact) or a battle (two riders and the gap)
function riderFact(r) {
  const m = curMoto(), o = S[r]; if (!m) return "";
  const nCr = m.crashes.filter((e) => e.rider === RIDERS[r].name && e.t <= t).length;
  const g = gapOf(m, o, t);
  return [o.posn > 1 && g && g.s != null ? "+" + g.s.toFixed(1) + " S TO THE LEAD" : o.posn === 1 ? "LEADING" : "", nCr ? nCr + (nCr > 1 ? " CRASHES" : " CRASH") : ""].filter(Boolean).join(", ");
}
function strapFor(r, why, extra = null) {
  const o = S[r], info = RIDERS[r];
  const el = $("strap"); el.className = "strap"; el.style.setProperty("--c", info.color);
  el.innerHTML = `<span class="pn">P${o.posn || "-"}</span><span class="bd"><b>${esc(info.name.toUpperCase())} <span style="opacity:.6">#${info.number}</span></b><small>${J(info.bot.toUpperCase() + " BOT", String(why).toUpperCase())}</small><span class="ln">${esc(extra || riderFact(r))}</span></span>`;
  strapAt = performance.now();
}
function strapDuo(a, b, why, gap = null) {
  const A = RIDERS[a], Bi = RIDERS[b];
  const el = $("strap"); el.className = "strap duo"; el.style.setProperty("--c", A.color); el.style.setProperty("--c2", Bi.color);
  const gp = gap != null ? gap : Math.abs((S[a].cum - S[b].cum) / Math.max(5, S[b].v || 10));
  el.innerHTML = `<span class="pn">P${S[a].posn}</span><span class="bd"><b>${esc(A.name.toUpperCase())}</b><small>${esc(A.bot.toUpperCase())} BOT</small></span>` +
    `<span class="gap">${gp.toFixed(1)} S</span><span class="pn b">P${S[b].posn}</span><span class="bd"><b>${esc(Bi.name.toUpperCase())}</b><small>${J(Bi.bot.toUpperCase() + " BOT", String(why).toUpperCase())}</small></span>`;
  strapAt = performance.now();
}
function hudStrap() { $("strap").classList.toggle("in", performance.now() - strapAt < 4000 && camMode === "director" && !dir.replay); }

// ------------------------------------------------------------------ HUD: clock and flags
function hudClock(m, t) {
  const lead = ORDER[0], el = $("clock");
  const ph = raceLabel(m);
  let tm, fl = "", flc = "";
  const lapNow = lead ? Math.max(1, Math.min(m.laps || 999, m.finLap[lead.idx] && lead.finished ? m.finLap[lead.idx] : lead.lap + 1)) : 1;
  if (m.laps != null) {   // v6: a race of N laps, no clock (SPEC §20): LAP x / N, white flag on the last lap, chequered flag at the end
    if (t < m.gateAt) { tm = "LAP 0 / " + m.laps; fl = "GATE " + Math.max(0, m.gateAt - t).toFixed(1); flc = "gate"; }
    else {
      tm = "LAP " + lapNow + " / " + m.laps;
      if (t >= m.leaderFin) { fl = "FINISH"; flc = "cheq"; }
      else if (lead && lead.lap + 1 >= m.laps) { fl = "WHITE FLAG"; flc = "white"; }
    }
    el.children[0].textContent = ph; el.classList.add("laps");
  } else {
    if (t < m.gateAt) { tm = "30:00"; fl = "GATE " + (m.gateAt - t).toFixed(1); flc = "gate"; }
    else if (t < m.clockEnd) { tm = fmtT(m.clockEnd - t); }
    else {
      tm = "0:00";
      if (t >= m.leaderFin) { fl = "FINISH"; flc = "cheq"; }
      else if (m.whiteT != null && t >= m.whiteT) { fl = "LAST LAP"; flc = "white"; }
      else { fl = "+2 LAPS"; flc = "extra"; }
    }
    el.children[0].textContent = ph + (t >= m.gateAt ? "  LAP " + lapNow : ""); el.classList.remove("laps");
  }
  el.children[1].textContent = tm;
  el.children[2].textContent = fl; el.children[2].className = "fl " + flc;
}

// ------------------------------------------------------------------ HUD: telemetry of the followed rider
const tele = $("tele");
tele.innerHTML = `<div class="hd"><span class="num"></span><span class="nm"></span><span class="ps"></span></div><div class="bot"></div>
  <div class="main"><div><div class="spd">0<small>KM/H</small></div><span class="gear">N</span></div>
  <div><div class="rpmv" style="font-size:10px;color:var(--muted);font-weight:700;letter-spacing:1.5px">RPM <b style="color:#fff">0</b></div><div class="rpm"><b></b></div>
  <div class="bars"><div class="vb"><i><b style="--b:#2bd96b"></b></i>THROTTLE</div><div class="vb"><i><b style="--b:#3ec1ff"></b></i>CLUTCH</div><div class="vb"><i><b style="--b:#ff2d3f"></b></i>BRAKES</div></div></div></div>
  <div class="facts"><div><b class="f-lean">0</b><small>LEAN</small></div><div><b class="f-pitch">0</b><small>PITCH</small></div><div><b class="f-tyre">-</b><small>TYRE</small></div><div><b class="f-temp">-</b><small>ENGINE</small></div><div><b class="f-fuel">-</b><small>FUEL</small></div></div>
  <div class="facts v3x"><div><b class="f-cool">-</b><small>COOLANT</small></div><div><b class="f-mud">-</b><small>MUD</small></div><div><b class="f-gog">-</b><small>GOGGLES</small></div><div><b class="f-clog">-</b><small>RAD CLOG</small></div></div>
  <div class="stam v3x"><small>STAMINA</small><i><b></b></i><em>-</em></div>
  <div class="state"></div>`;
const TE = { num: tele.querySelector(".num"), nm: tele.querySelector(".nm"), ps: tele.querySelector(".ps"), bot: tele.querySelector(".bot"), spd: tele.querySelector(".spd"), gear: tele.querySelector(".gear"),
  rpmv: tele.querySelector(".rpmv b"), rpm: tele.querySelector(".rpm b"), bars: [...tele.querySelectorAll(".vb b")], lean: tele.querySelector(".f-lean"), pitch: tele.querySelector(".f-pitch"),
  tyre: tele.querySelector(".f-tyre"), temp: tele.querySelector(".f-temp"), fuel: tele.querySelector(".f-fuel"), state: tele.querySelector(".state"),
  cool: tele.querySelector(".f-cool"), mud: tele.querySelector(".f-mud"), gog: tele.querySelector(".f-gog"), clog: tele.querySelector(".f-clog"), stam: tele.querySelector(".stam b"), stamv: tele.querySelector(".stam em") };
let teleAt = 0, teleWho = -1;
// v5 (SPEC §19): the bike + rider troubleshooting diagram under the numbers (js/diagram.js)
const DIAG = makeDiagram(tele);
function setupOf(m, r) {
  const nm = RIDERS[r].name, ss = EV.setups || {};
  return (ss[m.id] || {})[nm] || (ss.moto1 || {})[nm] || ((EV.qualifying || []).find((q) => q.name === nm) || {}).setup || {};
}
function hudTele(m, t) {
  const now = performance.now(); if (now - teleAt < 66) return; teleAt = now;
  const o = S[dir.target], info = RIDERS[o.idx];
  if (teleWho !== o.idx) { teleWho = o.idx; tele.style.setProperty("--c", info.color); TE.num.textContent = info.number; TE.nm.textContent = info.name.toUpperCase(); TE.bot.innerHTML = J(info.bot + " bot", BOT_TXT[info.bot] || ""); DIAG.setRider(info); }
  { const su = setupOf(m, o.idx);
    DIAG.update(o, { has: (f) => m.has(f), setup: su, tear: tearOffs(m, o.idx, t, su), downTxt: (DOWN_TXT[o.rstate] || "down").toLowerCase() }); }
  TE.ps.textContent = "P" + o.posn;
  TE.spd.firstChild.nodeValue = Math.round((o.v || 0) * 3.6);
  TE.gear.textContent = o.isDown ? "-" : (o.gear || "N");
  const rpm = o.rpm || 0; TE.rpmv.textContent = Math.round(rpm / 100) * 100; TE.rpm.style.width = clamp(rpm / 14000, 0, 1) * 100 + "%";
  TE.rpm.style.setProperty("--w", TE.rpm.parentElement.clientWidth + "px");
  const bar = (b, v) => { b.style.height = (v == null ? 0 : clamp(v, 0, 1) * 100) + "%"; };
  bar(TE.bars[0], o.throttle); bar(TE.bars[1], o.clutch); bar(TE.bars[2], o.brake);
  TE.bars[1].parentElement.style.opacity = o.clutch == null ? 0.3 : 1;
  TE.lean.textContent = Math.round(Math.abs(o.roll || 0) * 57.3) + DEG + ((o.roll || 0) > 0.05 ? "L" : (o.roll || 0) < -0.05 ? "R" : "");
  TE.pitch.textContent = Math.round((o.pitch || 0) * 57.3) + DEG;
  const pc = (v) => (v == null ? "-" : Math.round(v * 100) + "%");
  TE.tyre.textContent = pc(o.tire); TE.tyre.className = "f-tyre" + (o.tire < 0.45 ? " hot" : o.tire < 0.7 ? " warn" : "");
  TE.temp.textContent = o.temp == null ? "-" : Math.round(o.temp * 100) + "%"; TE.temp.className = "f-temp" + (o.temp > 1 ? " hot" : o.temp > 0.85 ? " warn" : "");
  TE.fuel.textContent = pc(o.fuel); TE.fuel.className = "f-fuel" + (o.fuel < 0.12 ? " hot" : o.fuel < 0.25 ? " warn" : "");
  tele.classList.toggle("v3", !!m.v3);
  if (m.v3) {   // v3: cooling, mud, vision, stamina
    const c = o.coolant;
    TE.cool.textContent = c == null ? "-" : Math.round(c) + DEG + "C"; TE.cool.nextElementSibling.textContent = o.steaming ? "STEAM" : "COOLANT";
    TE.cool.nextElementSibling.className = o.steaming ? "hot" : "";
    TE.cool.className = "f-cool" + (o.steaming ? " hot steam" : c > 110 ? " warn" : "");
    TE.mud.textContent = o.mud == null ? "-" : o.mud.toFixed(1) + " KG"; TE.mud.className = "f-mud" + (o.mud > 10 ? " hot" : o.mud > 5 ? " warn" : "");
    TE.gog.textContent = pc(o.goggles); TE.gog.className = "f-gog" + (o.goggles > 0.7 ? " hot" : o.goggles > 0.4 ? " warn" : "");
    TE.clog.textContent = pc(o.clog); TE.clog.className = "f-clog" + (o.clog > 0.6 ? " hot" : o.clog > 0.3 ? " warn" : "");
    const stv = o.stamina;
    TE.stam.style.width = (stv == null ? 0 : clamp(stv, 0, 1) * 100) + "%";
    TE.stam.style.background = stv == null ? "" : stv < 0.3 ? "var(--alert)" : stv < 0.55 ? "var(--amber)" : "var(--green)";
    TE.stamv.textContent = stv == null ? "-" : Math.round(stv * 100) + "%";
  }
  let st = "", sc = "state";
  if (o.finished) st = J("FINISHED", "P" + o.posn);
  else if (o.dnf) { st = J("DNF", "OUT OF THE RACE"); sc += " down"; }
  else if (o.inPit) { st = J("MECHANICS AREA", "LAP " + (o.lap + 1)); sc += " air"; }
  else if (o.isDown) { st = J(DOWN_TXT[o.rstate] || "DOWN", Math.max(0, o.down || 0).toFixed(1) + " S"); sc += " down"; }
  else if (o.air) { st = J("AIRBORNE", Math.max(0, o.z - TG.zAt(o.s)).toFixed(1) + " M UP"); sc += " air"; }
  else st = J(onSpur(o.s) ? "START STRAIGHT" : TG.section(o.s).label.toUpperCase(), "LAP " + (o.lap + 1));
  if (TE.state._h !== st) { TE.state.innerHTML = st; TE.state._h = st; } TE.state.className = sc;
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
  // the mechanics area (pit lane): a yellow lane beside the start straight with a PIT tag at the box
  const PL = world.pitLane;
  if (PL) {
    const sg = PL.sg ?? (PL.side === "left" ? 1 : -1), off = PL.off ?? 6, box = PL.box ?? (PL.entry + PL.exit) / 2, v = new THREE.Vector3();
    g.beginPath();
    for (let s = PL.entry; s <= PL.exit; s += 2) { const k = clamp(Math.min(s - PL.entry, PL.exit - s) / 12, 0, 1); TG.worldAt(s, sg * (TG.hwAt(s) + off * k), 0, v); const [x, y] = mxy(v.x, v.z); s === PL.entry ? g.moveTo(x, y) : g.lineTo(x, y); }
    g.strokeStyle = "rgba(0,0,0,0.6)"; g.lineWidth = 7; g.stroke(); g.strokeStyle = "#ffd23f"; g.lineWidth = 3.5; g.stroke();
    TG.worldAt(box, sg * (TG.hwAt(box) + off + 14), 0, v); const [bx, by] = mxy(v.x, v.z);
    g.font = "900 14px 'Titillium Web', Arial, sans-serif"; const w = g.measureText("PIT").width + 10;
    g.fillStyle = "#ffd23f"; g.beginPath(); g.roundRect(bx - w / 2, by - 9, w, 18, 4); g.fill();
    g.fillStyle = "#000"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("PIT", bx, by + 1); g.textAlign = "left"; g.textBaseline = "alphabetic";
  }
}
let mapAt = 0;
function hudMap() {
  const now = performance.now(); if (now - mapAt < 33) return; mapAt = now;
  mg.clearRect(0, 0, mapC.width, mapC.height); mg.drawImage(mapBase, 0, 0);
  for (let k = ORDER.length - 1; k >= 0; k--) {
    const o = ORDER[k], [x, y] = mxy(o.pos.x, o.pos.z), on = o.idx === dir.target;
    mg.fillStyle = o.dnf ? "#5a606c" : o.isDown ? "#ff2d3f" : o.info.color; mg.beginPath(); mg.arc(x, y, on ? 8 : 6, 0, 7); mg.fill();
    if (o.inPit) { mg.lineWidth = 2.5; mg.strokeStyle = "#ffd23f"; mg.beginPath(); mg.arc(x, y, (on ? 8 : 6) + 3, 0, 7); mg.stroke(); }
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
    if (o.off && o.body) { proj.copy(o.body); proj.y += 1.0; } else { proj.copy(o.pos); proj.y += o.isDown ? 1.2 : 2.4; }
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
const isRace = (p) => !!p && (p.startsWith("moto") || p === "main" || (V6 && p === "qualifying"));
for (const s of SPEEDS) { const b = document.createElement("button"); b.textContent = s + "x"; b.dataset.s = s; b.onclick = () => setSpeed(s); $("speeds").appendChild(b); }
function setSpeed(s) { speed = s; [...$("speeds").children].forEach((b) => b.classList.toggle("on", +b.dataset.s === s)); }
setSpeed(SPEEDS.includes(speed) ? speed : 1);
function setPlaying(p) { playing = p; playBtn.innerHTML = p ? ICON.pause : ICON.play; playBtn.setAttribute("aria-label", p ? "Pause" : "Play"); }
function curMoto() { return MOTOS[MI]; }
function resetView() { SND.cut(); cut = true; cutBodies = true; parts.length = 0; bannerEv = null; prevAir.fill(0); prevDown.fill(1); syncWear(true); }
// the live edge of a race (seconds) and whether the race is still coming in
const edgeOf = (m) => Math.max(0, (m.frames - 1) / m.hz);
const racing = (m) => !!LIVE && !!m && !m.fixed && !m.done;
function seek(v, user = true) {
  const m = curMoto(); dir.replay = null; t = clamp(v, 0, m.duration); dir.until = 0; dir.cue = null; resetView();
  if (user && LIVE) live.follow = !racing(m) ? live.follow : edgeOf(m) - t < LIVE_DELAY + 5 && PHASE === live.view;
}
playBtn.onclick = () => { const m = curMoto(); if (!playing && t >= m.duration && !racing(m)) seek(0); setPlaying(!playing); };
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
  const dur = Math.max(1, m.duration);
  const add = (tt, cls, title) => { const i = document.createElement("i"); i.className = cls; i.style.left = (100 * tt / dur) + "%"; i.title = title; mk.appendChild(i); };
  for (const e of m.crashes) add(e.t, e.kind === "dnf" ? "dnf" : "", `${fmtT(e.t)} ${e.kind}: ${e.rider} (${e.text})`);
  for (const e of m.events) if (e.kind === "pit_in") add(e.t, "pit", `${fmtT(e.t)} pit stop: ${e.rider}`); else if (e.kind === "rain") add(e.t, "rain", `${fmtT(e.t)} ${e.text || "rain"}`);
  for (const e of m.leadChanges) add(e.t, "lead", `${fmtT(e.t)} lead change: ${RIDERS[e.rider].name}`);
  if (isFinite(m.clockEnd)) add(m.clockEnd, "clock", "30:00: clock out");
  if (m.whiteT != null) add(m.whiteT, "flag", "white flag");
  if (isFinite(m.leaderFin)) add(m.leaderFin, "flag", "chequered flag");
}
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "SELECT" || e.target.tagName === "INPUT" && e.target.type !== "range") return;
  if (!isRace(PHASE)) return;
  if (e.key === " ") { playBtn.onclick(); e.preventDefault(); }
  const n = "12345678".indexOf(e.key); if (n >= 0) camWrap.children[n].click();
  if (e.key === "ArrowRight") seek(t + 10 * Math.max(1, speed / 4)); if (e.key === "ArrowLeft") seek(t - 10 * Math.max(1, speed / 4));
  if (e.key === "c" || e.key === "C") $("nextCrash").click(); if (e.key === "l" || e.key === "L") $("nextLead").click();
  if (e.key === "h" || e.key === "H") app.classList.toggle("clean");
  if (e.key === "q" || e.key === "Q") { gov.low = !gov.low; applyQuality(); }
});

// ------------------------------------------------------------------ live (SPEC §24)
// Poll /api/live about once a second, append the new frames, play LIVE_DELAY seconds behind the live edge. "follow" = the
// viewer shows the server's current phase at the live edge; scrubbing back or opening another phase shows REPLAY until you jump
// back to live. The server's phase changes (break, main race, podium, next event) are followed while following.
const live = { follow: true, view: null, info: LIVE ? LIVE.info : null, polling: false, fails: 0, other: null, reloading: false };
function viewOf(info) {   // the viewer phase of a server phase
  const ph = info.phase;
  if (!V6) return ph === "main" ? "moto2" : "qualifying";
  return ph === "next" ? "podium" : ph || "qualifying";
}
if (LIVE) live.view = viewOf(live.info);
const liveBadge = $("livebadge"), jumpBtn = $("jumplive");
function paintLive() {
  if (!liveBadge) return;
  const on = !!LIVE;
  liveBadge.hidden = !on && !live.other;
  if (!on) { liveBadge.className = "livebadge other"; liveBadge.innerHTML = live.other ? `<a href="/">LIVE NOW</a>` : ""; jumpBtn.hidden = true; return; }
  const m = curMoto(), rac = isRace(PHASE) && racing(m);
  const key = live.follow + "|" + PHASE;
  if (liveBadge._k !== key) {
    liveBadge._k = key;
    liveBadge.className = "livebadge " + (live.follow ? "on" : "off");
    liveBadge.innerHTML = live.follow ? "<i></i>LIVE" : "<i></i>REPLAY";
  }
  jumpBtn.hidden = live.follow;
  if (rac && live.follow) { const lag = (edgeOf(m) - t); liveBadge.title = "about " + lag.toFixed(0) + " s behind the live edge"; }
}
jumpBtn && (jumpBtn.onclick = () => jumpToLive());
function jumpToLive() {
  if (!LIVE) return;
  live.follow = true;
  const sv = viewOf(live.info);
  setPhase(sv, { live: true, play: true });
}
function onLive(info) {
  live.info = info;
  for (const m of LIVE.motos) { if (!m.cum || m.frames > m.dN || m.events !== m.evSeen) { derive(m); m.evSeen = m.events; } }
  const sv = viewOf(info);
  if (live.view !== sv) {
    const prevView = live.view; live.view = sv;
    // a finished race gets its final caches (clips, passes, incidents) once the server has moved on
    for (const m of LIVE.motos) if (!m.fixed && ((m.id === "qualifying" && sv !== "qualifying") || (m.id === "main" && (sv === "podium")))) { derive(m); m.fixed = true; m.done = true; m.incidents = m.passes = m.passSt = m.clips = m.cues = null; }
    if (PHASE && live.follow && PHASE !== sv) setPhase(sv, { live: true, play: true });
    else if (!live.follow && prevView === PHASE && isRace(PHASE) === false) { /* stays on the screen the viewer chose */ }
  }
  if (PHASE === "podium") paintNext();
  const m = curMoto();
  if (isRace(PHASE) && racing(m)) {
    if (!(performance.now() - liveMarksAt < 5000)) { liveMarksAt = performance.now(); m.cues = cuesFor(m); buildMarks(m); }
  }
}
let liveMarksAt = 0;
async function livePoll() {
  if (!LIVE || live.polling || live.reloading) return;
  live.polling = true;
  try {
    const info = await LIVE.poll();
    if (!info) { if (++live.fails > 5) { live.follow = false; } return; }
    live.fails = 0;
    if (info.event !== EV.id) {   // the next event: new track, weather and riders: reload into it
      live.reloading = true; const u = new URL(location.href); u.search = ""; location.replace(u.href); return;
    }
    onLive(info);
  } catch (e) { live.fails++; console.warn("live poll", e); }
  finally { live.polling = false; }
}
// without live (an old event, or ?event=): is the server live right now? then a LIVE NOW button leads there
async function checkLiveNow() {
  if (!LIVE_CAPABLE || LIVE) return;
  const info = await liveInfo(); const was = live.other; live.other = info.active ? info : null;
  if (!!was !== !!live.other) paintLive();
}

// ------------------------------------------------------------------ wear on the track
let wearKey = "";
function syncWear(force) {
  let key, snap = null, kr = 1, kb = 1;
  const last2 = MOTOS.at(-1);
  if (PHASE === "qualifying" && !V6) key = "fresh";
  else if (PHASE === "intermission" || PHASE === "break") {
    const m2 = V6 ? motoOf("main") : MOTOS[1], m1 = V6 ? motoOf("qualifying") : MOTOS[0];
    if (m2 && m2.wear) { snap = m2.wear.snaps[0]; key = "m2-0"; } else if (m1 && m1.wear) { snap = m1.wear.snaps.at(-1); kr = 0.85; kb = 0.6; key = "m1-groomed"; } else key = "none";
  } else if (PHASE === "overall" || PHASE === "podium") { const m = last2; if (m && m.wear) { snap = m.wear.snaps.at(-1); key = m.id + "-end"; } else key = "none"; }
  else { const m = curMoto(); snap = m.wearAt(t); key = m.id + ":" + (snap ? snap.t : "none"); }
  if (reel.on) { snap = reel.m.wearAt(reel.t); key = reel.m.id + ":" + (snap ? snap.t : "none"); kr = 1; kb = 1; }
  if (!force && key === wearKey) return;
  if (key === wearKey) return;
  wearKey = key; world.applyWear(snap, kr, kb);
}

// ------------------------------------------------------------------ phases
const PHASES = V6 ? [["qualifying", "Qualifying"], ["break", "Break"], ["main", "Main race"], ["podium", "Podium"]]
  : [["qualifying", "Qualifying"], ["moto1", "Moto 1"], ["intermission", "Intermission"], ["moto2", "Moto 2"], ["overall", "Overall"]].filter(([id]) => id !== "moto2" && id !== "intermission" || MOTOS.length > 1);
const visited = new Set();
const nav = $("phases");
PHASES.forEach(([id, label], i) => {
  if (i) { const s = document.createElement("span"); s.className = "sep"; nav.appendChild(s); }
  const b = document.createElement("button"); b.dataset.p = id; b.innerHTML = `<i></i>${label.toUpperCase()}`; b.onclick = () => userPhase(id); nav.appendChild(b);
});
// what exists so far (live: later phases are not available yet)
function phaseAvailable(id) {
  if (!LIVE) return true;
  const o = ["qualifying", "break", "main", "podium"], k = o.indexOf(id), cur = o.indexOf(live.view || "qualifying");
  return k <= cur && (id !== "main" || !!motoOf("main"));
}
function paintPhases() { [...nav.querySelectorAll("button")].forEach((b) => { b.disabled = !phaseAvailable(b.dataset.p); }); }
function userPhase(id) {
  if (!phaseAvailable(id)) return;
  const wantLive = !!LIVE && id === live.view;
  setPhase(id, { live: wantLive });
  if (LIVE) live.follow = wantLive;
}
const motoT = {};
const raceMotoOf = (id) => (V6 ? motoOf(id) : id === "moto2" ? MOTOS[1] : id === "moto1" ? MOTOS[0] : null);
function setPhase(id, opts = {}) {
  if (PHASE && isRace(PHASE)) motoT[PHASE] = t;
  if (reel.on) { reel.done = null; endReel(); }
  dir.replay = null; $("replayTag").hidden = true; cockpitOff();
  if (PHASE) visited.add(PHASE);
  PHASE = id; app.dataset.phase = id; app.dataset.race = isRace(id) ? "1" : "0";
  [...nav.querySelectorAll("button")].forEach((b) => { b.classList.toggle("on", b.dataset.p === id); b.classList.toggle("done", visited.has(b.dataset.p) && b.dataset.p !== id); });
  paintPhases();
  const panel = $("panel");
  cut = true; cutBodies = true; parts.length = 0; screenAt = 0;
  if (isRace(id)) {
    MI = Math.max(0, MOTOS.indexOf(raceMotoOf(id)));
    const m = curMoto();
    derive(m);
    m.cues = m.cues || cuesFor(m);
    panel.hidden = true; viewOffset = 0; applyViewOffset(); camera.updateProjectionMatrix();
    buildMarks(m);
    if (opts.t != null) t = clamp(opts.t, 0, m.duration);
    else if (LIVE && opts.live && racing(m)) t = Math.max(0, edgeOf(m) - LIVE_DELAY);   // join the live edge
    else t = motoT[id] ?? Math.max(0, m.gateAt - 9);
    dir.until = 0; dir.cue = null; bannerEv = null; prevDown.fill(1); prevAir.fill(0);
    for (const r of rowEls) r.last = "";
    setPlaying(opts.play ?? true);
    syncWear(true);
  } else {
    setPlaying(false);
    panel.hidden = false; panel.scrollTop = 0;
    viewOffset = 0.28; applyViewOffset(); camera.updateProjectionMatrix();
    if (id === "qualifying") { renderQualifying(panel); poseStatic(MOTOS[0], 0); orbit = { c: TG.worldAt(-2, 4, TG.zAt(0) + 0.8), r: 30, h: 9, speed: 0.05, a0: 2.2, fov: 42 }; }
    const screen = () => {
      panel.hidden = false; panel.scrollTop = 0; viewOffset = 0.28; applyViewOffset(); camera.updateProjectionMatrix(); cut = true; cutBodies = true;
      if (id === "intermission") { renderIntermission(panel); const m = MOTOS[1] || MOTOS[0]; poseStatic(m, 0); orbit = { c: B.mid.clone().setY(TG.zAt(0) + 4), r: Math.max(B.x1 - B.x0, B.z1 - B.z0) * 0.62, h: 150, speed: 0.025, a0: 0.5, fov: 40 }; }
      if (id === "break") { renderBreak(panel); const m = motoOf("main") || motoOf("qualifying"); poseStatic(m, 0); orbit = { c: TG.worldAt(-2, 4, TG.zAt(0) + 0.8), r: 34, h: 11, speed: 0.04, a0: 2.2, fov: 42 }; }
      if (id === "overall") { renderOverall(panel); const m = MOTOS.at(-1); poseStatic(m, m.duration); orbit = { c: TG.worldAt(14, 0, TG.zAt(14) + 3), r: 42, h: 13, speed: 0.04, a0: 4.0, fov: 46 }; }
      if (id === "podium") { renderPodium(panel); const m = motoOf("main") || MOTOS.at(-1); poseStatic(m, Math.max(0, m.duration)); orbit = { c: TG.worldAt(14, 0, TG.zAt(14) + 3), r: 42, h: 13, speed: 0.04, a0: 4.0, fov: 46 }; }
      wearKey = ""; syncWear(true);
    };
    if (id === "qualifying") { wearKey = ""; syncWear(true); }
    else if (opts.reel === false) screen();
    else if (id === "break") startReel(motoOf("qualifying"), "QUALIFYING HIGHLIGHTS", screen);
    else if (id === "podium") startReel(motoOf("main") || MOTOS.at(-1), "MAIN RACE HIGHLIGHTS", screen);
    else startReel(id === "intermission" ? MOTOS[0] : MOTOS.at(-1), id === "intermission" ? "MOTO 1 HIGHLIGHTS" : (MOTOS.length > 1 ? "MOTO 2" : "MOTO 1") + " HIGHLIGHTS", screen);
  }
  if (!LIVE) { const u = new URL(location.href); u.searchParams.set("phase", id); u.searchParams.set("event", EV.id); history.replaceState(null, "", u); }
  if (EMBED) try { parent.postMessage({ mx: "phase", phase: id, event: EV.id }, "*"); } catch {}
}

// ------------------------------------------------------------------ phase screens
function riderCell(name) {
  const q = (EV.qualifying || []).find((e) => e.name === name) || {};
  const r = RIDERS[byName[name]] || { color: q.color || "#888", number: q.number ?? "", bot: q.bot || "" };
  return `<span class="sw" style="background:${r.color}"></span><span class="num">${r.number}</span><b>${esc(name)}</b>`;
}
const NG = 40;   // gates across the start funnel (SPEC §1); the 12 moto riders pick from them
function gateDiagram(gates, orderNames, NGv = NG) {
  const cells = [];
  const byGate = {}; for (const [nm, g] of Object.entries(gates)) byGate[g] = nm;
  for (let g = 0; g < NGv; g++) {
    const nm = byGate[g], r = nm != null ? RIDERS[byName[nm]] : null, pickN = nm != null ? orderNames.indexOf(nm) + 1 : 0;
    cells.push(`<div title="${nm ? esc(nm) + ", pick " + pickN : "gate " + (g + 1) + " empty"}" style="${r ? `background:linear-gradient(180deg, ${r.color}, ${r.color}88)` : ""}"><b>${pickN || ""}</b><span>${g + 1}</span></div>`);
  }
  return `<div class="gatepick" style="grid-template-columns:repeat(${NGv}, 1fr)">${cells.join("")}</div><div class="gatenote"><span>INSIDE: GATE 1 (TURN 1 IS A LEFT)</span><span>NUMBER = PICK ORDER</span><span>OUTSIDE: GATE ${NGv}</span></div>`;
}
function renderQualifying(el) {
  const q = (EV.qualifying || []).slice().sort((a, b) => a.order - b.order), pole = q[0] ? q[0].best_lap : 0;
  const made = (e) => e.qualified !== false && (e.qualified === true || byName[e.name] != null);
  const gates = {}; for (const e of q) if (made(e) && e.gate != null) gates[e.name] = e.gate;
  const nIn = q.filter(made).length, cutAt = q.findIndex((e) => !made(e));
  el.innerHTML = `<h2>QUALIFYING <span>/</span> GATE PICK</h2><div class="sub">${q.length} bots, each alone on a fresh track, standing start, 2 laps. ${nIn < q.length ? "The fastest " + nIn + " race the motos and pick" : "Best lap sets the order to pick"} a gate.</div>
    ${gateDiagram(gates, q.filter(made).map((e) => e.name))}
    <table class="t"><thead><tr><th>#</th><th>RIDER</th><th>BOT</th><th class="r">BEST LAP</th><th class="r">GAP</th><th class="r">GATE</th><th class="r">TUNE</th></tr></thead><tbody>
    ${q.map((e, i) => { const st = e.setup || {}; const ecu = st.ecu_map || {}; const ok = made(e);
      const bot = (RIDERS[byName[e.name]] || {}).bot || e.bot || "";
      return `<tr class="${i === 0 ? "p1" : ""}${ok ? "" : " dnq"}${i === cutAt ? " cut" : ""}"><td><b>${e.order}</b></td><td>${riderCell(e.name)}</td><td class="bot">${esc(bot)}</td><td class="r"><b>${fmtLap(e.best_lap)}</b></td><td class="r">${e.best_lap == null ? "NO TIME" : i ? "+" + (e.best_lap - pole).toFixed(3) : "POLE"}</td><td class="r"><b>${ok && e.gate != null ? e.gate + 1 : "DNQ"}</b></td><td class="r" style="color:var(--muted)">${J(ecu.rev_limiter ? (ecu.rev_limiter / 1000).toFixed(1) + "k" : "", "susp " + (st.suspension_stiffness ?? "-"), "gear " + (st.gear_ratio ?? "-"))}</td></tr>`; }).join("")}
    </tbody></table>
    <div class="btnrow"><button class="btn" id="goM1">Watch Moto 1</button></div>`;
  $("goM1").onclick = () => setPhase("moto1", { t: Math.max(0, MOTOS[0].gateAt - 9) });
}
function spark(a, b) {   // torque curve sparkline: moto 1 (grey) vs moto 2 (red)
  const W = 74, H = 22, pts = (c) => c.map((v, i) => `${(i / (c.length - 1)) * W},${H - 2 - v * (H - 4)}`).join(" ");
  return `<svg class="spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><polyline points="${pts(a)}" fill="none" stroke="#6b7488" stroke-width="1.5"/>${b ? `<polyline points="${pts(b)}" fill="none" stroke="#ff2d55" stroke-width="1.5"/>` : ""}</svg>`;
}
function delta(a, b, digits = 2, unit = "") {
  if (a == null || b == null) return `<span class="chg same">-</span>`;
  const d = b - a, eps = digits === 0 ? 0.5 : 0.005;
  if (Math.abs(d) < eps) return `<span class="chg same">${(+b).toFixed(digits)}${unit}</span>`;
  return `${(+a).toFixed(digits)} <i class="to"></i> <span class="chg ${d > 0 ? "up" : "dn"}">${(+b).toFixed(digits)}${unit}</span>`;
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
      <td>${ea.torque_curve ? spark(ea.torque_curve, JSON.stringify(ea.torque_curve) !== JSON.stringify(eb.torque_curve) ? eb.torque_curve : null) : "-"}</td>
      <td class="r">${delta(ea.throttle_response, eb.throttle_response)}</td><td class="r">${delta(ea.engine_braking, eb.engine_braking)}</td>
      <td class="r">${delta(ea.rev_limiter, eb.rev_limiter, 0)}</td><td class="r">${delta(a.suspension_stiffness, b.suspension_stiffness)}</td><td class="r">${delta(a.gear_ratio, b.gear_ratio)}</td></tr>`;
  });
  el.innerHTML = `<h2>INTERMISSION <span>/</span> SETUP CHANGES</h2><div class="sub">Track crew grooms (bumps down 40%, ruts down 15%). Fresh rear tyre, fuel and a cool engine. ${changed} of ${res.length} bots changed their setup for Moto 2.</div>
    <div class="heatbar"><span>TRACK WEAR</span><button data-h="rut">RUTS</button><button data-h="bump">BRAKING BUMPS</button><span class="lg"><span>NONE</span><i id="heatlg"></i><span id="heatmax">DEEP</span></span></div>
    <canvas id="heat" class="heat" width="1300" height="560"></canvas>
    <div class="stats" id="wearstats"></div>
    <h3>SETUPS: MOTO 1 TO MOTO 2 (in Moto 1 finishing order)</h3>
    <table class="t"><thead><tr><th>M1</th><th>RIDER</th><th>BOT</th><th>TORQUE CURVE</th><th class="r">THR. RESPONSE</th><th class="r">ENG. BRAKING</th><th class="r">REV LIMIT</th><th class="r">SUSPENSION</th><th class="r">GEARING</th></tr></thead><tbody>${rows.join("")}</tbody></table>
    <div class="btnrow"><button class="btn" id="goM2">Watch Moto 2</button><button class="btn ghost" id="hlM1">Moto 1 highlights</button><button class="btn ghost" id="backM1">Moto 1 results</button></div>`;
  $("hlM1").onclick = () => setPhase("intermission");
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
  const worst = secs[0] ? secs[0].sc.label : "-";
  $("wearstats").innerHTML = `<div><b>${(rs / rut.length / 255 * 38).toFixed(1)} cm</b><small>average rut (end of Moto 1)</small></div><div><b>${(rmax / 255 * 38).toFixed(0)} cm</b><small>deepest rut</small></div>
    <div><b>${(100 * bumpy / bump.length).toFixed(1)}%</b><small>of the track bumpy</small></div><div><b>${esc(worst)}</b><small>most worn section (${heatMode === "rut" ? "ruts" : "bumps"})</small></div>`;
}
function renderOverall(el) {
  const pts = (EV.points || []).slice().sort((a, b) => a.overall - b.overall);
  const pod = [pts[1], pts[0], pts[2]].map((p, k) => p ? `<div class="p${[2, 1, 3][k]}" style="--c:${RIDERS[byName[p.name]]?.color || "#888"}"><em>${[2, 1, 3][k]}</em><b>${esc(p.name.toUpperCase())}</b><small>${J((RIDERS[byName[p.name]]?.bot || "").toUpperCase() + " BOT", p.total + " PTS", p.moto1 + "-" + p.moto2)}</small></div>` : "<div></div>").join("");
  // bot-style standings: average points per style
  const st = {}; for (const p of pts) { const b = RIDERS[byName[p.name]]?.bot || "?"; (st[b] = st[b] || []).push(p.total); }
  const styles = Object.entries(st).map(([b, a]) => [b, a.reduce((x, y) => x + y, 0) / a.length, Math.max(...a)]).sort((a, b) => b[1] - a[1]);
  el.innerHTML = `<h2>OVERALL <span>/</span> AMA POINTS</h2><div class="sub">25, 22, 20, 18, 16, 15 down to 1 point for P1 to P20 in each moto. A tie goes to the better Moto 2 finish.</div>
    <div class="podium">${pod}</div>
    <div class="cols"><div><h3>BY BOT STYLE (AVERAGE POINTS)</h3><table class="t"><thead><tr><th>STYLE</th><th class="r">AVG</th><th class="r">BEST</th><th></th></tr></thead><tbody>
      ${styles.map(([b, avg, best]) => `<tr><td><b style="text-transform:uppercase">${esc(b)}</b></td><td class="r">${avg.toFixed(1)}</td><td class="r">${best}</td><td style="width:45%"><i style="display:block;height:8px;border-radius:4px;background:var(--red);width:${(avg / (styles[0][1] || 1)) * 100}%"></i></td></tr>`).join("")}</tbody></table></div>
      <div><h3>MOTO WINNERS</h3><table class="t"><tbody>${MOTOS.map((m) => { const w = m.results[0]; return w ? `<tr><td>${m.id.toUpperCase().replace("MOTO", "MOTO ")}</td><td>${riderCell(w.name)}</td><td class="r">${w.time != null ? fmtT(w.time) : ""}</td><td class="r">${w.laps} laps</td></tr>` : ""; }).join("")}</tbody></table></div></div>
    <h3 style="margin-top:14px">OVERALL</h3>
    <table class="t"><thead><tr><th>POS</th><th>RIDER</th><th>BOT</th><th class="r">MOTO 1</th><th class="r">PTS</th><th class="r">MOTO 2</th><th class="r">PTS</th><th class="r">TOTAL</th></tr></thead><tbody>
    ${pts.map((p, i) => `<tr class="${i === 0 ? "p1" : ""}"><td><b>${p.overall}</b></td><td>${riderCell(p.name)}</td><td class="bot">${esc(RIDERS[byName[p.name]]?.bot || "")}</td><td class="r">${p.moto1}</td><td class="r">${p.moto1_pts}</td><td class="r">${p.moto2 ?? "-"}</td><td class="r">${p.moto2_pts ?? "-"}</td><td class="r"><b>${p.total}</b></td></tr>`).join("")}
    </tbody></table>
    <div class="btnrow"><button class="btn ghost" id="hlLast">${MOTOS.length > 1 ? "Moto 2" : "Moto 1"} highlights</button><button class="btn ghost" id="again">Watch again from qualifying</button></div>`;
  $("hlLast").onclick = () => setPhase("overall");
  $("again").onclick = () => { for (const k in motoT) delete motoT[k]; visited.clear(); setPhase("qualifying"); };
}

// ------------------------------------------------------------------ v6 screens: break (gate pick of the top 11) and podium
const AMA = [25, 22, 20, 18, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
const fmtRace = (x) => (x == null || !isFinite(x) ? "-" : Math.floor(x / 60) + ":" + (x % 60).toFixed(1).padStart(4, "0"));
function gapTxt(r) { return r.gap == null ? "" : r.laps_down ? "+" + r.laps_down + " L" : "+" + (+r.gap).toFixed(1); }
function renderBreak(el) {
  const qm = motoOf("qualifying"), mm = motoOf("main");
  const res = qm ? qm.results : [], q = (EV.qualifying || []).slice().sort((a, b) => (a.order ?? a.pos ?? 99) - (b.order ?? b.pos ?? 99));
  const gridN = mm ? mm.present.length : (EV.grid || EV.main_riders || q.filter((e) => e.qualified).length || 11);
  const rows = (q.length ? q : res).map((e, i) => ({ name: e.name, pos: e.order ?? e.pos ?? i + 1, qualified: e.qualified != null ? e.qualified : i < gridN, gate: e.gate ?? (mm && mm.meta.gates ? mm.meta.gates[e.name] : null) }));
  const rBy = Object.fromEntries(res.map((r) => [r.name, r]));
  const gates = {}; for (const r of rows) if (r.qualified && r.gate != null) gates[r.name] = r.gate;
  const NGv = Math.max(24, ...Object.values(gates).map((g) => g + 1), (mm && mm.meta.gate_count) || 0);
  const picks = rows.filter((r) => r.qualified).map((r) => r.name);
  const cutAt = rows.findIndex((r) => !r.qualified);
  const nQ = rows.length || N, laps = qm ? qm.laps : 8, mlaps = mm ? mm.laps : 20;
  el.innerHTML = `<h2>BREAK <span>/</span> GATE PICK</h2><div class="sub">${nQ} riders raced ${laps || "the"} laps of qualifying. The top ${gridN} pick their gates, in finishing order, for the ${mlaps || ""}-lap main race.</div>
    ${picks.length ? gateDiagram(gates, picks, NGv) : ""}
    <table class="t"><thead><tr><th>#</th><th>RIDER</th><th>BOT</th><th class="r">LAPS</th><th class="r">TIME</th><th class="r">GAP</th><th class="r">BEST LAP</th><th class="r">GATE</th></tr></thead><tbody>
    ${rows.map((e, i) => { const r = rBy[e.name] || {}, bot = (RIDERS[byName[e.name]] || {}).bot || "";
      return `<tr class="${i === 0 ? "p1" : ""}${e.qualified ? "" : " dnq"}${i === cutAt ? " cut" : ""}"><td><b>${e.pos}</b></td><td>${riderCell(e.name)}</td><td class="bot">${esc(bot)}</td><td class="r">${r.laps ?? ""}</td><td class="r">${r.dnf ? "DNF" : fmtRace(r.time)}</td><td class="r">${gapTxt(r)}</td><td class="r">${fmtLap(r.best_lap)}</td><td class="r"><b>${e.qualified && e.gate != null ? e.gate + 1 : e.qualified ? "" : "OUT"}</b></td></tr>`; }).join("")}
    </tbody></table>
    <div class="btnrow">${mm ? `<button class="btn" id="goMain">Watch the main race</button>` : `<span class="nextnote" id="goMainWait">The main race starts shortly</span>`}<button class="btn ghost" id="hlQ">Qualifying highlights</button><button class="btn ghost" id="backQ">Qualifying race</button></div>`;
  if (mm) $("goMain").onclick = () => userPhase("main");
  $("hlQ").onclick = () => { setPhase("break"); if (LIVE) live.follow = live.view === "break"; };
  $("backQ").onclick = () => { setPhase("qualifying", { t: Math.max(0, (qm ? qm.duration : 0) - 1), play: false }); if (LIVE) live.follow = false; };
}
function renderPodium(el) {
  const mm = motoOf("main") || MOTOS.at(-1);
  const res = (mm ? mm.results : []).slice().sort((a, b) => (a.pos ?? 99) - (b.pos ?? 99));
  const ptsBy = Object.fromEntries((EV.points || []).map((p) => [p.name, p]));
  const ptOf = (r) => { const p = ptsBy[r.name]; const v = p ? (p.main_pts ?? p.points ?? p.total) : null; return v != null ? v : r.pos <= 20 ? AMA[r.pos - 1] : 0; };
  const qpos = Object.fromEntries((EV.qualifying || []).map((e) => [e.name, e.order ?? e.pos]));
  const top = res.slice(0, 3), by = (k) => top[k];
  const pod = [by(1), by(0), by(2)].map((p, k) => p ? `<div class="p${[2, 1, 3][k]}" style="--c:${RIDERS[byName[p.name]]?.color || "#888"}"><em>${[2, 1, 3][k]}</em><b>${esc(p.name.toUpperCase())}</b><small>${J((RIDERS[byName[p.name]]?.bot || "").toUpperCase() + " BOT", ptOf(p) + " PTS", p.time != null ? fmtRace(p.time) : "")}</small></div>` : "<div></div>").join("");
  const st = {}; for (const r of res) { const b = RIDERS[byName[r.name]]?.bot || "?"; (st[b] = st[b] || []).push(ptOf(r)); }
  const styles = Object.entries(st).map(([b, a]) => [b, a.reduce((x, y) => x + y, 0) / a.length, Math.max(...a)]).sort((a, b) => b[1] - a[1]);
  el.innerHTML = `<h2>PODIUM <span>/</span> RESULTS</h2><div class="sub">${mm ? raceLabel(mm) + ", " + (mm.laps || "") + " laps. " : ""}25, 22, 20, 18, 16, 15 down to 1 point for P1 to P20 by main race position.</div>
    <div class="podium">${pod}</div>
    <div class="cols"><div><h3>BY BOT STYLE (AVERAGE POINTS)</h3><table class="t"><thead><tr><th>STYLE</th><th class="r">AVG</th><th class="r">BEST</th><th></th></tr></thead><tbody>
      ${styles.map(([b, avg, best]) => `<tr><td><b style="text-transform:uppercase">${esc(b)}</b></td><td class="r">${avg.toFixed(1)}</td><td class="r">${best}</td><td style="width:45%"><i style="display:block;height:8px;border-radius:4px;background:var(--red);width:${(avg / (styles[0][1] || 1)) * 100}%"></i></td></tr>`).join("")}</tbody></table></div>
      <div id="nextev"></div></div>
    <h3 style="margin-top:14px">MAIN RACE RESULTS</h3>
    <table class="t"><thead><tr><th>POS</th><th>RIDER</th><th>BOT</th><th class="r">QUAL</th><th class="r">LAPS</th><th class="r">TIME</th><th class="r">GAP</th><th class="r">BEST LAP</th><th class="r">PTS</th></tr></thead><tbody>
    ${res.map((r, i) => `<tr class="${i === 0 ? "p1" : ""}"><td><b>${r.dnf ? "DNF" : r.pos}</b></td><td>${riderCell(r.name)}</td><td class="bot">${esc(RIDERS[byName[r.name]]?.bot || "")}</td><td class="r">${qpos[r.name] ?? ""}</td><td class="r">${r.laps ?? ""}</td><td class="r">${fmtRace(r.time)}</td><td class="r">${gapTxt(r)}</td><td class="r">${fmtLap(r.best_lap)}</td><td class="r"><b>${ptOf(r)}</b></td></tr>`).join("")}
    </tbody></table>
    <div class="btnrow"><button class="btn ghost" id="hlLast">Main race highlights</button>${LIVE ? "" : `<button class="btn ghost" id="again">Watch again from qualifying</button>`}</div>`;
  $("hlLast").onclick = () => { setPhase("podium"); if (LIVE) live.follow = live.view === "podium"; };
  const ag = $("again"); if (ag) ag.onclick = () => { for (const k in motoT) delete motoT[k]; visited.clear(); setPhase("qualifying"); };
  paintNext(true);
}
// the next event: countdown, track and weather preview (live; the server's /api/live "next")
let nextKey = "";
function paintNext(force) {
  const el = $("nextev"); if (!el) return;
  const nx = LIVE && live.info.next;
  if (!nx) { if (el.innerHTML) el.innerHTML = ""; nextKey = ""; return; }
  const secs = nx.at ? Math.max(0, Math.round((nx.at - Date.now()) / 1000)) : null;
  const tr = nx.track || {}, wx = nx.weather || {}, key = [tr.name, tr.seed, wx.preset].join("|");
  if (force || key !== nextKey || !el.firstChild) {
    nextKey = key;
    el.innerHTML = `<h3>NEXT EVENT</h3><div class="nextev"><div class="nx-t"><b id="nxcount">${secs != null ? fmtT(secs) : ""}</b><small>${secs != null ? "UNTIL THE NEXT EVENT" : ""}</small></div>
      <div class="nx-i"><b>${esc((tr.name || "New track").toUpperCase())}</b><small>${J(wx.preset ? String(wx.preset).toUpperCase() : "", wx.ambient_c != null ? Math.round(wx.ambient_c) + DEG + "C" : "", tr.length ? (tr.length / 1000).toFixed(2) + " KM LAP" : "")}</small></div>
      <canvas id="nxmap" width="260" height="170"></canvas></div>`;
    drawNextMap($("nxmap"), tr);
  } else { const c = $("nxcount"); if (c && secs != null) c.textContent = fmtT(secs); }
}
function drawNextMap(c, tr) {
  if (!c) return; const g = c.getContext("2d"); g.clearRect(0, 0, c.width, c.height);
  const X = tr.x, Y = tr.y; if (!X || !Y || !X.length) { g.fillStyle = "#8a93a6"; g.font = "700 13px 'Titillium Web', sans-serif"; g.fillText("TRACK MAP AT THE START", 14, 90); return; }
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (let i = 0; i < X.length; i++) { x0 = Math.min(x0, X[i]); x1 = Math.max(x1, X[i]); y0 = Math.min(y0, Y[i]); y1 = Math.max(y1, Y[i]); }
  const sc = Math.min((c.width - 24) / (x1 - x0 || 1), (c.height - 24) / (y1 - y0 || 1)), ox = (c.width - (x1 - x0) * sc) / 2, oy = (c.height - (y1 - y0) * sc) / 2;
  g.beginPath(); for (let i = 0; i < X.length; i += 2) { const px = ox + (X[i] - x0) * sc, py = c.height - (oy + (Y[i] - y0) * sc); i ? g.lineTo(px, py) : g.moveTo(px, py); } g.closePath();
  g.lineJoin = "round"; g.strokeStyle = "rgba(0,0,0,0.6)"; g.lineWidth = 9; g.stroke(); g.strokeStyle = "#c79a6c"; g.lineWidth = 4; g.stroke();
}
setInterval(() => { if (PHASE === "podium" && LIVE) paintNext(); }, 500);

// ------------------------------------------------------------------ highlight reel (intermission: Moto 1, overall: Moto 2)
// The best moments of the moto, a few seconds before to a few after each, chronological, the win last: crashes and
// pile-ups (scored by riders involved, speed, how far the rider flew, landing on / running over someone), riders hit
// on the ground, the biggest air, lead changes, pit stops, DNFs and steam. Crashes and big air run at half speed
// around the moment. Captions as lower thirds, a clip list to jump around, Skip goes to the next screen.
const reel = { on: false, m: null, clips: [], k: 0, t: 0, title: "", done: null, shotK: 0 };
const names = (rs) => rs.map((r) => RIDERS[r].name.toUpperCase());
const listNames = (a) => (a.length <= 2 ? a.join(" AND ") : a.slice(0, -1).join(", ") + " AND " + a.at(-1));
function clipsFor(m) {
  if (m.clips) return m.clips;
  const cand = [], secOf = (s) => (s == null ? "" : clean(TG.section(s).label).toUpperCase());
  const lapAt = (r, tt) => (m.val(clamp(Math.round(tt * m.hz), 0, m.frames - 1), r, "lap") || 0) + 1;
  for (const g of incidentsOf(m)) {
    const n = g.riders.length, nm = names(g.riders);
    const why = g.why[0] ? g.why[0].toUpperCase() : "";
    cand.push({ t: g.t0, t0: g.t0 - 3.2, t1: g.t1 + 4.2, rider: g.lead, score: g.score + (g.t0 < m.gateAt + 30 ? 2 : 0),
      kind: n >= 3 ? "PILE-UP" : n === 2 ? "TANGLE" : "CRASH", col: "var(--alert)",
      title: n >= 3 ? n + " RIDERS DOWN" : listNames(nm), sub: J(n >= 3 ? listNames(nm) : why, secOf(g.s), "LAP " + lapAt(g.lead, g.t0), g.v > 1 ? Math.round(g.v * 3.6) + " KM/H" : "", g.h > 1.2 ? "THROWN " + g.h.toFixed(1) + " M HIGH" : ""),
      slow: [g.t0 - 0.6, g.t1 + 2.6], shots: [[0, pick(["tv", "side"])], [g.t0 - 0.4 - (g.t0 - 3.2), pick(["close", "side", "tv"])], [g.t0 + 1.6 - (g.t0 - 3.2), "crash"]] });
  }
  for (const e of m.events) {
    const r = byName[e.rider]; if (r == null) continue;
    const nm = RIDERS[r].name.toUpperCase();
    if (e.kind === "air") {
      const sec = +(String(e.text || "").match(/([\d.]+)\s*s/) || [])[1] || 1.5;
      cand.push({ t: e.t, t0: e.t - 3.6, t1: e.t + 1.8, rider: r, score: 2 + 4 * Math.max(0, sec - 1.3), kind: "BIG AIR", col: "var(--amber)", lt: true,
        title: nm, sub: J(sec.toFixed(1) + " S IN THE AIR", secOf(e.s)), slow: [e.t - 2.4, e.t + 0.4], shots: [[0, "jump"]] });
    } else if (e.kind === "scrub") cand.push({ t: e.t, t0: e.t - 3, t1: e.t + 1.4, rider: r, score: 1.6, kind: "SCRUB", col: "#3ec1ff", title: nm, sub: J("LOW AND FAST OVER THE JUMP", secOf(e.s)), slow: [e.t - 1.8, e.t + 0.2], shots: [[0, "jump"]] });
    else if (e.kind === "pass_lead" && e.t > m.gateAt + 15) cand.push({ t: e.t, t0: e.t - 5, t1: e.t + 3, rider: r, score: 5 + (e.t > m.clockEnd ? 2 : 0), kind: "NEW LEADER", col: "#ffd23f", lt: true, title: nm, sub: J("TAKES THE LEAD", "LAP " + lapAt(r, e.t)), shots: [[0, "chase"], [2.5, "tv"]] });
    else if (e.kind === "pit_in") cand.push({ t: e.t, t0: e.t - 2, t1: e.t + 8, rider: r, score: 3.5, kind: "PIT STOP", col: "#ffd23f", lt: true, title: nm, sub: J("INTO THE MECHANICS AREA", "LAP " + lapAt(r, e.t)), shots: [[0, "pit"]] });
    else if (e.kind === "dnf") cand.push({ t: e.t, t0: e.t - 3, t1: e.t + 4, rider: r, score: 5, kind: "OUT", col: "#3a404c", title: nm, sub: clean(String(e.text || "").replace(/^[^:]+:\s*/, "")).toUpperCase() || "RETIRES", shots: [[0, "tv"], [3, "close"]] });
    else if (e.kind === "steam") cand.push({ t: e.t, t0: e.t - 1.5, t1: e.t + 3.5, rider: r, score: 2.2, kind: "BOILING OVER", col: "#e8edf2", lt: true, title: nm, sub: "STEAM FROM THE RADIATORS", shots: [[0, "close"]] });
  }
  for (const p of passesOf(m)) if (p.pos <= 3) cand.push({ t: p.t, t0: p.t - 3.5, t1: p.t + 2, rider: p.rider, score: 3.2 - p.pos * 0.3, kind: "PASS", col: "#2bd96b", lt: true, title: names([p.rider, p.victim]).join(" PASSES "), sub: J("FOR P" + p.pos, secOf(S[p.rider].s)), shots: [[0, "chase"], [2.2, "front"]] });
  cand.sort((a, b) => b.score - a.score);
  const pickd = [];
  const crashy = (c) => c.kind === "PILE-UP" || c.kind === "TANGLE" || c.kind === "CRASH";
  for (const c of cand) {   // at most 5 crashes, so the air, the passes and the pit stops get a look in
    if (pickd.length >= 9) break;
    if (crashy(c) && pickd.filter(crashy).length >= 5) continue;
    if (pickd.some((x) => c.t0 < x.t1 + 1 && c.t1 > x.t0 - 1)) continue;
    pickd.push(c);
  }
  pickd.sort((a, b) => a.t - b.t);
  const win = m.events.find((e) => e.kind === "finish" && e.pos === 1);
  if (win && byName[win.rider] != null) pickd.push({ t: win.t, t0: win.t - 6, t1: win.t + 3, rider: byName[win.rider], score: 99, kind: "WINNER", col: "#fff", lt: true, title: win.rider.toUpperCase(), sub: J("WINS " + raceLabel(m), (m.results[0]?.laps ? m.results[0].laps + " LAPS" : "")), shots: [[0, "tv"], [4, "side"]] });
  return (m.clips = pickd);
}
function startReel(m, title, done) {
  const clips = clipsFor(m); if (!clips.length) { done(); return; }
  Object.assign(reel, { on: true, m, clips, k: -1, title, done });
  app.classList.add("reeling"); $("reel").hidden = false; $("panel").hidden = true;
  viewOffset = 0; applyViewOffset(); camera.updateProjectionMatrix();
  m.cues = m.cues || cuesFor(m);
  $("reelTitle").textContent = title;
  $("reelList").innerHTML = clips.map((c, i) => `<li data-k="${i}"><span><b>${esc(c.kind)}</b><small>${esc(c.title)}</small></span><i>${fmtT(c.t - m.gateAt)}</i></li>`).join("");
  $("reelList").onclick = (e) => { const li = e.target.closest("li"); if (li) reelClip(+li.dataset.k); };
  $("reelNext").onclick = () => reelClip(reel.k + 1);
  $("reelSkip").onclick = () => endReel();
  reelClip(0);
}
function reelClip(k) {
  if (k >= reel.clips.length) { endReel(); return; }
  reel.k = k; const c = reel.clips[k]; SND.cut();
  reel.t = Math.max(0, c.t0); reel.shotK = -1;
  cut = true; cutBodies = true; parts.length = 0; bannerEv = null; prevAir.fill(0); prevDown.fill(1); dir.cue = null; dir.replay = null;
  dir.target = c.rider; dir.why = c.kind.toLowerCase();
  [...$("reelList").children].forEach((li, i) => { li.classList.toggle("on", i === k); li.classList.toggle("done", i < k); });
  $("reelCount").textContent = "CLIP " + (k + 1) + " OF " + reel.clips.length;
  const cap = $("reelCap"); cap.style.setProperty("--c", c.col);
  cap.innerHTML = `<span class="k${c.lt ? " lt" : ""}">${esc(c.kind)}</span><span class="t"><b>${esc(c.title)}</b><small>${c.sub || ""}</small></span>`;
  cap.classList.remove("in"); void cap.offsetWidth; cap.classList.add("in");
  syncWear(true);
}
function endReel() {
  if (!reel.on) return;
  reel.on = false; app.classList.remove("reeling"); $("reel").hidden = true; $("replayTag").hidden = true;
  cockpitOff();
  const d = reel.done; reel.done = null; if (d) d();
}
function reelFrame(dt) {
  const c = reel.clips[reel.k], m = reel.m;
  const slow = c.slow && reel.t >= c.slow[0] && reel.t <= c.slow[1];
  $("reelSlow").hidden = !slow; reel.slow = slow;
  const sdt = dt * (slow ? 0.45 : 1);
  reel.t = Math.min(m.duration, reel.t + sdt);
  // shots inside the clip
  let sk = 0; for (let i = 0; i < c.shots.length; i++) if (reel.t - c.t0 >= c.shots[i][0]) sk = i;
  if (sk !== reel.shotK) { reel.shotK = sk; setShot(c.shots[sk][1]); }
  dir.target = c.rider;
  sample(m, reel.t); rank(m, reel.t);
  pose(sdt, true);
  placeCamera(m, reel.t, dt);
  stepDust(sdt);
  world.dropGates(reel.t, m.gateAt);
  syncWear(false);
  hudTags(); hudMap();
  if (reel.t >= c.t1 || reel.t >= m.duration) reelClip(reel.k + 1);
}

// ------------------------------------------------------------------ weather (v3): sky, fog, light, rain, dust colour
const wxNow = { rain: 0, overcast: -1 };
function weatherRain() {
  if (!WX.has && !MOTOS.some((m) => m.has("rain")) || !MOTOS.length) return 0;
  if (reel.on) return reel.m.rainAt(reel.t);
  if (isRace(PHASE)) return curMoto().rainAt(t);
  if (PHASE === "qualifying") return MOTOS[0].rainAt(MOTOS[0].gateAt);
  if (PHASE === "intermission" || PHASE === "break") { const m = (V6 ? motoOf("main") : MOTOS[1]) || MOTOS[0]; return m.rainAt(m.gateAt); }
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
  dustSys.setWeather({ heat: WX.heat, sunColor: world.sun.color, wind: [1.6, 0.7] });
  hudWeather(r);
}
function wearHasMoisture() { return MOTOS.some((m) => m.hasMoisture); }
const wxEl = $("wx");
let wxKey = "";
function hudWeather(r) {
  if (!wxEl) return;
  if (!WX.has) { if (!wxEl.hidden) wxEl.hidden = true; return; }
  const pr = (WX.preset || "clear").toUpperCase(), wet = r > 0.05;
  const icon = wet ? ICON.rain : WX.preset === "heat" || WX.preset === "clear" ? ICON.sun : ICON.cloud;
  const key = pr + Math.round(r * 100) + wet;
  if (key === wxKey) return; wxKey = key; wxEl.hidden = false;
  wxEl.className = "wx glass " + (wet ? "wet" : WX.preset === "heat" ? "hot" : "");
  wxEl.innerHTML = `<i>${icon}</i><b>${esc(pr)}</b>${WX.ambient != null ? `<span>${Math.round(WX.ambient)}${DEG}C</span>` : ""}<span class="rn">RAIN ${Math.round(r * 100)}%</span>`;
}

// ------------------------------------------------------------------ main loop
// sound (off until the user turns it on; needs a click / key press to start: browser autoplay rules)
const SND = makeSound({ app, controls: $("controls"), world, TG, riders: RIDERS,
  revLimitOf: (r) => { const m = reel.on ? reel.m : curMoto() || MOTOS[0], su = setupOf(m, r); return ((su.ecu_map || {}).rev_limiter || 12500) - (S[r].trim === 1 ? 800 : 0); } });
window.addEventListener("resize", resize); resize();
applyQuality();
let wall = 0;
const prof = { js: 0, render: 0, frame: 0 };
function frame(now) {
  requestAnimationFrame(frame);
  const t0 = performance.now();
  const dt = Math.min(0.1, (now - last) / 1000), rdt = Math.min(0.5, (now - last) / 1000); last = now; wall += dt;
  govern(dt, now);
  world.update(wall);
  updateWeather(dt, playing || reel.on || !isRace(PHASE) ? dt : 0);
  if (reel.on) reelFrame(dt);
  else if (isRace(PHASE)) {
    const m = curMoto();
    if (m.frames > m.dN) derive(m);
    const rac = racing(m), lag = rac ? edgeOf(m) - t : 0;
    let sdt = playing ? dt * speed : 0;
    if (rac && live.follow && !dir.replay) {   // live: about LIVE_DELAY behind the edge, easing back to it if the feed stalls or bunches up
      const rate = lag > LIVE_DELAY + 3 ? 1.6 : lag > LIVE_DELAY + 1 ? 1.15 : lag < LIVE_DELAY - 1.5 ? 0.6 : lag < 0.8 ? 0 : 1;
      sdt = playing ? rdt * rate : 0;   // real elapsed time: a slow machine must not fall behind the live feed
    }
    if (dir.replay) {   // instant replay: half speed, then back to where the live action was
      sdt = playing ? dt * 0.5 : 0; t = Math.min(m.duration, t + sdt);
      if (t >= dir.replay.to) { t = dir.replay.back; dir.replay = null; dir.until = 0; resetView(); }
    } else if (playing) { t = Math.min(rac ? Math.max(0, edgeOf(m) - 0.35) : m.duration, t + sdt); if (t >= m.duration && !rac) setPlaying(false); }
    if (LIVE && rac && !dir.replay) {   // following or replaying: REPLAY until back near the edge
      if (live.follow && lag > LIVE_DELAY + 12) { if (playing) { t = Math.max(0, edgeOf(m) - LIVE_DELAY); resetView(); } else live.follow = false; }   // a stalled client resyncs; a paused one is replaying
      else if (!live.follow && playing && lag < LIVE_DELAY + 4 && PHASE === live.view) live.follow = true;
    }
    $("replayTag").hidden = !dir.replay;
    sample(m, t); rank(m, t);
    if (direct(m, t) === "replay") { t = dir.replay.from; resetView(); sample(m, t); rank(m, t); }
    pose(sdt, playing && (speed <= 8 || !!dir.replay));
    placeCamera(m, t, dt);
    stepDust(playing ? dt * Math.min(speed, 4) : 0, sdt);
    world.dropGates(t, m.gateAt);
    syncWear(false);
    hudTower(m, t); hudBanner(m, t); hudTele(m, t); hudMap(); hudTags(); hudClock(m, t); hudStrap();
    updateScreen(m, t, m.laps != null ? raceLabel(m) + "  LAP " + Math.min(m.laps, (ORDER[0] ? ORDER[0].lap : 0) + 1) + "/" + m.laps
      : (m.id === "moto2" ? "MOTO 2" : "MOTO 1") + "  " + (t < m.clockEnd ? fmtT(Math.min(1800, m.clockEnd - Math.max(t, m.gateAt))) : "+2"));
    $("time").textContent = fmtT(t);
    if (document.activeElement !== seekEl) seekEl.value = String(Math.round(10000 * t / Math.max(0.1, m.duration)));
  } else if (PHASE) {
    cockpitOff();
    placeOrbit(wall, dt);
    world.dropGates(PHASE === "overall" || PHASE === "podium" ? 1e9 : -1e9, 0);
    stepDust(dt);
    updateScreen(null, 0, { qualifying: "GATE PICK", intermission: "INTERMISSION", overall: "OVERALL", break: "GATE PICK", podium: "PODIUM" }[PHASE]);
  }
  if (LIVE) paintLive();
  dustFx.mat.uniforms.uScale.value = steamFx.mat.uniforms.uScale.value = renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
  // sound: engines, the field, one-shots, ambience (js/audio/index.js)
  { const moto = isRace(PHASE);
    SND.frame({ dt, phase: reel.on ? "reel" : moto ? "moto" : "screen", playing: reel.on || (moto && playing), rate: reel.on ? (reel.slow ? 0.45 : 1) : dir.replay ? 0.5 : speed,
      S, target: dir.target, shot: reel.on || moto ? curShot : "heli", camera, m: reel.on ? reel.m : moto ? curMoto() : null, t: reel.on ? reel.t : t, wet: surf.wet, rain: wxNow.rain }); }
  const t1 = performance.now();
  composer.render(dt);
  const t2 = performance.now();
  prof.js += (t1 - t0 - prof.js) * 0.1; prof.render += (t2 - t1 - prof.render) * 0.1; prof.frame += (dt * 1000 - prof.frame) * 0.1;
}
// an event without a qualifying session (e.g. a player's quick test run) starts at its first moto
const startPhase = LIVE ? live.view : PHASES.some(([p]) => p === P.get("phase")) ? P.get("phase")
  : V6 ? "qualifying" : (EV.qualifying && EV.qualifying.length ? "qualifying" : "moto1");
setPhase(startPhase, { t: P.get("t") != null ? +P.get("t") : undefined, play: P.get("pause") ? false : undefined, live: !!LIVE, reel: LIVE && LIVE.info.phase === "next" ? false : undefined });
if (LIVE) { setInterval(livePoll, 1000); document.addEventListener("visibilitychange", () => { if (!document.hidden) livePoll(); }); }
else { checkLiveNow(); setInterval(checkLiveNow, 15000); }
window.dispatchEvent(new CustomEvent("mx:event", { detail: { id: EV.id, live: !!LIVE } }));
requestAnimationFrame((n) => { last = n; frame(n); $("loading").classList.add("gone"); });
window.MX = { LIVE, live, SND, prof, get t() { return t; }, reel, clipsFor, startReel, endReel, reelClip, seek, setPhase, setPlaying, setCam, setFollow, setSpeed, camera, scene, renderer, world, dir, MOTOS, EV, S, get ORDER() { return ORDER; }, gov, ao, KIT };
