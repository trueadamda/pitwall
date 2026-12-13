// Sound for the MX replay viewer (Web Audio, all synthesized):
// - every bike's engine: a physically modelled 450 four-stroke single on the audio thread (bike-worklet.js), driven by
//   each rider's replay rpm, throttle, gear (shift cuts), rev-limiter bounce, wheelspin and roost; the followed rider
//   leads the mix, the field is placed in 3D (distance, Doppler through a delay line, air absorption, occlusion when
//   a hill is between bike and microphone), capped at a few voices (phones fewer);
// - the gate drop, crashes (impact, the rider tumbling, the bike sliding), landings (suspension thump, a clack when
//   it bottoms), the crowd (a bed that swells for passes, crashes, big air and the win), rain on the track, wind,
//   the generator in the mechanics area, PA chimes for the flags;
// - the microphone follows the camera: onboard sits on the bike (intake, chain and wind loud), trackside shots
//   put a mic near the action the way TV does, the helicopter hears the field from far away;
// - playback: paused = silent, 2-4x plays through, 8x and up mutes the engines and effects, slow-motion replays
//   play everything lower and slower.
// Browsers only allow audio after a tap/click/key: the context is built on the first gesture after sound is turned
// on. The setting (on/off, volumes) is kept in localStorage ("mx_sound"); sound is off until the user turns it on.
import { makeShared, Ambience, makeGenerator, SFX, placeAt, gainN } from "./synth.js";

export const FIELDS = ["rpm", "thr", "gear", "v", "lim", "air", "spin", "roost", "wet", "brk",
  "dist", "hh", "pan", "front", "vr", "detail", "prio", "seed", "slot", "occ", "onb", "on"];
const STRIDE = FIELDS.length, F = Object.fromEntries(FIELDS.map((k, i) => [k, i]));
const MAX_SLOTS = 16;
const MOBILE = matchMedia("(max-width: 760px), (pointer: coarse)").matches;
const VOICES = MOBILE ? { full: 3, total: 5 } : { full: 6, total: 10 };
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const clamp01 = (x) => clamp(x, 0, 1);
// how far from the followed rider the microphone sits for each camera shot (m); Infinity = at the camera
const MIC = { onboard: 0, chase: 8, front: 9, side: 9, close: 7, tv: 15, jump: 18, crash: 11, pit: 20, gate: 16, start: 24, heli: Infinity };
const DEFAULTS = { on: false, vol: 0.75, engines: 0.85, fx: 0.8, crowd: 0.6 };
const ICON = {
  on: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 7.5h3l4-3.5v12l-4-3.5H3z" fill="currentColor"/><path d="M13 7a4 4 0 0 1 0 6M15.2 4.8a7 7 0 0 1 0 10.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  off: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 7.5h3l4-3.5v12l-4-3.5H3z" fill="currentColor"/><path d="M13 7.5l5 5M18 7.5l-5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};

function seedOf(id) { let h = 2166136261; for (const ch of String(id)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) % 16777213 + 1; }

/** makeSound({ app, controls, world, TG, riders, revLimitOf(r) }) -> { frame(st), cut(), state, A } */
export function makeSound({ app, controls, world, TG, riders, revLimitOf }) {
  const prefs = (() => { try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem("mx_sound") || "{}")); } catch { return { ...DEFAULTS }; } })();
  const save = () => { try { localStorage.setItem("mx_sound", JSON.stringify(prefs)); } catch {} };
  let A = null, building = null, lastState = { phase: null, playing: false, rate: 1 };
  const R = riders.map((r, i) => ({ seed: seedOf(r.name || i), slot: -1, g: 0, d: null, vr: 0, occ: 0, occAt: 0, air: false, airT: 0, down: false, rstate: 0, tumbleAt: 0, slideAt: 0, bodyPrev: null, bottom: false, steam: false }));
  const freeSlots = Array.from({ length: MAX_SLOTS }, (_, i) => MAX_SLOTS - 1 - i);
  let mic = null, prevT = null, prevM = null, cutNext = true, crowdLvl = 0;

  // ---------------------------------------------------------------- the audio graph (built on a user gesture)
  function build() {
    if (A || building) return building;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    const ctx = new Ctx({ latencyHint: "interactive" });
    const sh = makeShared(ctx);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.25;
    const master = gainN(ctx, 0);
    master.connect(comp); comp.connect(ctx.destination);
    const bus = () => { const g = gainN(ctx, 1); g.connect(master); return g; };
    const buses = { engines: bus(), fx: bus(), amb: bus() };
    const conv = ctx.createConvolver(); conv.buffer = sh.reverb;
    const verb = gainN(ctx, 1), verbOut = gainN(ctx, 0.35);
    verb.connect(conv); conv.connect(verbOut); verbOut.connect(master);
    A = { ctx, sh, master, buses, verb, comp, pf: 1, fleet: null, simple: null, gen: null };
    A.amb = new Ambience(A);
    const PL = world.pitLane;
    if (PL) {
      const sg = PL.sg ?? (PL.side === "left" ? 1 : -1), off = PL.off ?? PL.offset ?? 6, box = PL.box ?? (PL.entry + PL.exit) / 2;
      const p = TG.worldAt(box + 6, sg * (TG.hwAt(box) + off + 9), 0); p.y = world.heightAt(p.x, p.z) + 0.8;
      A.gen = makeGenerator(A, p.x, p.y, p.z);
    }
    ctx.onstatechange = paint;
    building = (async () => {
      try {
        if (!ctx.audioWorklet || typeof AudioWorkletNode === "undefined") throw new Error("no AudioWorklet");
        await ctx.audioWorklet.addModule(new URL("./bike-worklet.js", import.meta.url));
        const node = new AudioWorkletNode(ctx, "mx-bikes", { numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [2, 2] });
        const send = gainN(ctx, 0.45);
        node.connect(buses.engines, 0); node.connect(send, 1); send.connect(verb);
        A.fleet = node;
      } catch (e) {
        console.warn("bike engine worklet unavailable, using a simple engine for the followed rider", e);
        A.simple = simpleVoice(A);
      }
      mix(); return A;
    })();
    mix();
    return building;
  }
  function mix() {
    if (!A) return;
    const t = A.ctx.currentTime, b = A.buses, st = lastState;
    const moto = st.phase === "moto" || st.phase === "reel";
    const live = prefs.on && !document.hidden && (!moto || st.playing);
    const fast = moto && st.rate >= 8;
    A.master.gain.setTargetAtTime(live ? prefs.vol : 0, t, 0.06);
    b.engines.gain.setTargetAtTime(moto && !fast ? prefs.engines * 0.62 : 0, t, 0.08);
    b.fx.gain.setTargetAtTime(moto && !fast ? prefs.fx * 0.9 : 0, t, 0.08);
    b.amb.gain.setTargetAtTime(prefs.crowd * (fast ? 0.5 : 1), t, 0.2);
    clearTimeout(mix.sus);
    if (!live) mix.sus = setTimeout(() => { if (A && A.ctx.state === "running" && !(prefs.on && !document.hidden && (!moto || lastState.playing))) A.ctx.suspend().then(paint); }, 350);
    else if (A.ctx.state !== "running") A.ctx.resume().then(paint).catch(() => {});
    paint();
  }

  // ---------------------------------------------------------------- the button, the mixer, the first-gesture hint
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "sndbtn"; btn.setAttribute("aria-haspopup", "dialog");
  if (controls) controls.appendChild(btn); else { btn.classList.add("float"); app.appendChild(btn); }
  const pop = document.createElement("div");
  pop.className = "sndpop glass"; pop.hidden = true; pop.setAttribute("role", "dialog"); pop.setAttribute("aria-label", "Sound");
  const ROWS = [["vol", "Volume"], ["engines", "Engines"], ["fx", "Effects"], ["crowd", "Crowd"]];
  pop.innerHTML = `<h4>SOUND<label><input type="checkbox" data-on> On</label></h4>
    ${ROWS.map(([k, n]) => `<div class="r"><span>${n}</span><input type="range" min="0" max="100" data-k="${k}" aria-label="${n}"><b></b></div>`).join("")}
    <p class="st"></p><p>Engines follow each rider's revs, throttle and gears; the followed rider leads. Sound mutes at 8x and faster. M toggles sound.</p>`;
  app.appendChild(pop);
  const hint = document.createElement("button");
  hint.type = "button"; hint.className = "sndhint"; hint.hidden = true;
  app.appendChild(hint);
  const onBox = pop.querySelector("[data-on]"), stEl = pop.querySelector(".st");
  function paint() {
    const running = !!(A && A.ctx.state === "running");
    const st = lastState, moto = st.phase === "moto" || st.phase === "reel";
    const waiting = prefs.on && !running && (!moto || st.playing) && !document.hidden;
    const html = (prefs.on ? ICON.on : ICON.off) + "<span>" + (prefs.on ? "Sound" : "Sound off") + "</span>";
    if (btn._h !== html) { btn.innerHTML = html; btn._h = html; }
    btn.classList.toggle("on", prefs.on); btn.classList.toggle("waiting", waiting);
    btn.title = waiting ? "Sound is on: click anywhere to start it" : prefs.on ? "Sound on (M to mute). Click for volume." : "Turn sound on (M)";
    btn.setAttribute("aria-label", prefs.on ? "Sound settings (on)" : "Sound settings (off)");
    onBox.checked = prefs.on;
    for (const r of pop.querySelectorAll("input[type=range]")) { const v = Math.round(prefs[r.dataset.k] * 100); if (+r.value !== v) r.value = v; r.nextElementSibling.textContent = v; }
    stEl.textContent = !prefs.on ? "Off" : waiting ? "Click or tap anywhere to start it." : moto && st.rate >= 8 ? "Muted at " + st.rate + "x: slow down to hear the bikes." : moto && !st.playing ? "Paused" : "On";
    hint.hidden = !(waiting && !hintGone);
    hint.textContent = "Sound is on: click anywhere to start it";
  }
  let hintGone = false;
  function setOn(v) {
    prefs.on = v; save();
    if (v) build();
    mix(); paint();
  }
  btn.onclick = (e) => {
    e.stopPropagation();
    if (!prefs.on && pop.hidden) { setOn(true); openPop(); return; }   // first click: sound on (a gesture) + the mixer
    if (pop.hidden) openPop(); else pop.hidden = true;
  };
  function openPop() {
    pop.hidden = false;
    const r = btn.getBoundingClientRect(), w = 250;
    pop.style.left = clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8) + "px";
    if (r.top > innerHeight / 2) { pop.style.top = ""; pop.style.bottom = innerHeight - r.top + 8 + "px"; } else { pop.style.bottom = ""; pop.style.top = r.bottom + 8 + "px"; }
    paint();
  }
  onBox.onchange = () => setOn(onBox.checked);
  pop.addEventListener("input", (e) => { const r = e.target.closest("input[type=range]"); if (!r) return; prefs[r.dataset.k] = +r.value / 100; save(); mix(); });
  document.addEventListener("pointerdown", (e) => { if (!pop.hidden && !pop.contains(e.target) && e.target !== btn && !btn.contains(e.target)) pop.hidden = true; }, true);
  hint.onclick = () => { hintGone = true; paint(); };
  const gesture = () => { if (prefs.on) { build(); mix(); } };
  for (const ev of ["pointerdown", "keydown", "touchend"]) window.addEventListener(ev, gesture, true);
  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" && e.target.type !== "range" || e.target.tagName === "SELECT") return;
    if (e.key === "m" || e.key === "M") setOn(!prefs.on);
    if (e.key === "Escape") pop.hidden = true;
  });
  document.addEventListener("visibilitychange", mix);
  paint();

  // ---------------------------------------------------------------- per frame
  const tmp = { x: 0, y: 0, z: 0 };
  let packAt = 0;
  /** st: { phase: "moto"|"reel"|"screen", playing, rate, S, target, shot, camera, m, t, wet, rain, cut } */
  function frame(st) {
    const changed = st.phase !== lastState.phase || st.playing !== lastState.playing || st.rate !== lastState.rate;
    lastState = st;
    if (changed) mix();
    if (!A || A.ctx.state !== "running") { prevT = st.t; prevM = st.m; return; }
    const now = performance.now();
    const moto = st.phase === "moto" || st.phase === "reel";
    A.pf = moto && st.rate < 1 ? 0.55 + 0.45 * st.rate : 1;
    const t = A.ctx.currentTime;
    const L = placeMic(st);
    // ambience: crowd bed, swells decay; rain; wind (up high = more)
    crowdLvl *= Math.exp(-(st.dt || 0.016) / 2.5);
    const hUp = clamp01((L.y - (world.heightAt(L.x, L.z) || 0) - 4) / 30);
    A.amb.set(moto ? 0.05 + crowdLvl * 0.05 : 0.035, st.rain || 0, 0.02 + 0.06 * hUp);
    if (A.gen) A.gen.set(0.5);
    if (!moto) { if (A.fleet) A.fleet.port.postMessage({ t: "mute" }); if (A.simple) A.simple.set(null); prevT = st.t; return; }
    if (now - packAt < 28 && !st.cut && !cutNext) { events(st, L, t); return; }
    const dtw = packAt ? Math.min(0.1, (now - packAt) / 1000) : 0.03; packAt = now;
    engines(st, L, dtw, t);
    events(st, L, t);
  }

  function placeMic(st) {
    const cam = st.camera, m = cam.matrixWorld.elements;
    const L = { x: m[12], y: m[13], z: m[14], fx: -m[8], fy: -m[9], fz: -m[10], ux: m[4], uy: m[5], uz: m[6] };
    const o = st.S && st.S[st.target];
    const maxD = MIC[st.shot] ?? 14;
    if (o && (st.phase === "moto" || st.phase === "reel") && isFinite(maxD)) {
      const fx = (o.off && o.body ? o.body.x : o.pos.x), fy = o.pos.y + 1, fz = (o.off && o.body ? o.body.z : o.pos.z);
      const dx = L.x - fx, dy = L.y - fy, dz = L.z - fz, d = Math.hypot(dx, dy, dz);
      if (d > maxD && d > 0.01) { const k = maxD / d; L.x = fx + dx * k; L.y = fy + dy * k; L.z = fz + dz * k; }
    }
    L.onboard = st.shot === "onboard";
    L.cut = !!st.cut || cutNext || !mic || Math.hypot(L.x - mic.x, L.y - mic.y, L.z - mic.z) > 12;
    cutNext = false;
    mic = L;
    const l = A.ctx.listener, t = A.ctx.currentTime;
    if (l.positionX) {
      const set = (p, v) => (L.cut ? p.setValueAtTime(v, t) : p.setTargetAtTime(v, t, 0.02));
      set(l.positionX, L.x); set(l.positionY, L.y); set(l.positionZ, L.z);
      set(l.forwardX, L.fx); set(l.forwardY, L.fy); set(l.forwardZ, L.fz); set(l.upX, L.ux); set(l.upY, L.uy); set(l.upZ, L.uz);
    } else { l.setPosition(L.x, L.y, L.z); l.setOrientation(L.fx, L.fy, L.fz, L.ux, L.uy, L.uz); }
    return L;
  }

  // a hill between the bike and the microphone: sample the terrain along the line of sight
  function occlusion(L, p) {
    let worst = 0;
    for (let k = 1; k <= 6; k++) {
      const u = k / 7, x = L.x + (p.x - L.x) * u, z = L.z + (p.z - L.z) * u, y = L.y + (p.y + 0.8 - L.y) * u;
      const h = world.heightAt(x, z);
      if (h > y) worst = Math.max(worst, h - y);
    }
    return clamp01(worst / 2.5);
  }

  function engines(st, L, dt, t) {
    const S = st.S, rx = L.fy * L.uz - L.fz * L.uy, ry = L.fz * L.ux - L.fx * L.uz, rz = L.fx * L.uy - L.fy * L.ux;
    const fast = st.rate >= 8, pf = A.pf;
    // who gets a voice: the followed rider, then the loudest (close, on the gas)
    const scored = [];
    for (const o of S) {
      const run = !o.dnf && !o.off && (o.rpm || 0) > 400;
      if (!run && o.idx !== st.target) continue;
      const d = Math.hypot(o.pos.x - L.x, o.pos.y - L.y, o.pos.z - L.z);
      if (o.idx !== st.target && d > 450) continue;
      scored.push([o.idx === st.target ? 1e9 : (0.35 + clamp01(o.throttle || 0)) / Math.max(4, d), o.idx, d]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    const pick = scored.slice(0, fast ? 0 : VOICES.total);
    const want = new Map(pick.map(([, i, d], k) => [i, { k, d }]));
    const a = new Float32Array(Math.max(1, pick.length) * STRIDE), ev = [], free = [];
    let n = 0;
    for (const r of R.keys()) {
      const m = R[r], w = want.get(r);
      if (!w) { if (m.slot >= 0) { free.push(m.slot); freeSlots.push(m.slot); m.slot = -1; m.d = null; } continue; }
      if (m.slot < 0) { if (!freeSlots.length) continue; m.slot = freeSlots.pop(); m.fresh = true; m.d = null; }
      const o = S[r];
      const p = o.pos, px = p.x - L.x, py = p.y + 0.6 - L.y, pz = p.z - L.z;
      const d = Math.max(0.4, Math.hypot(px, py, pz)), ux = px / d, uy = py / d, uz = pz / d;
      if (m.d != null && !L.cut && dt > 0) m.vr += (clamp((d - m.d) / dt, -150, 150) - m.vr) * Math.min(1, dt * 6); else m.vr = 0;
      m.d = d;
      const nowMs = performance.now();
      if (nowMs - m.occAt > 220 || L.cut) { m.occAt = nowMs; m.occT = L.onboard && r === st.target ? 0 : occlusion(L, p); }
      const run = !o.dnf && !o.off && (o.rpm || 0) > 400;
      const thr = clamp01(o.throttle || 0) * (o.clutch != null ? 1 - 0.6 * clamp01(o.clutch) : 1);
      const revLim = revLimitOf(r);
      const lim = (o.lim != null ? (o.lim & 1) : 0) || (o.rpm || 0) >= revLim - 60 ? 1 : 0;
      const slip = o.slip != null ? clamp01(o.slip) : o.lim != null && (o.lim & 2) ? 0.35 : 0;
      const roost = !o.air && (o.v || 0) > 2 ? clamp01(thr * (0.35 + 1.6 * slip) * clamp01((o.v || 0) / 8)) : 0;
      const gear = o.gear || 0;
      if (!m.fresh && run && gear !== m.g && m.g > 0 && gear > 0) ev.push([m.slot, gear > m.g ? (thr > 0.3 ? 1 : 0) : -1]);
      m.g = gear;
      const onb = L.onboard && r === st.target;
      const o2 = n * STRIDE;
      a[o2 + F.rpm] = (o.rpm || 0) * pf; a[o2 + F.thr] = o.isDown ? 0 : thr; a[o2 + F.gear] = gear; a[o2 + F.v] = (o.v || 0) * pf;
      a[o2 + F.lim] = lim; a[o2 + F.air] = o.air ? 1 : 0; a[o2 + F.spin] = slip; a[o2 + F.roost] = roost; a[o2 + F.wet] = st.wet || 0;
      a[o2 + F.brk] = clamp01(o.brake || 0);
      a[o2 + F.dist] = d; a[o2 + F.hh] = Math.max(0.1, L.y - p.y) * 0.6;
      a[o2 + F.pan] = clamp(ux * rx + uy * ry + uz * rz, -1, 1); a[o2 + F.front] = ux * L.fx + uy * L.fy + uz * L.fz;
      a[o2 + F.vr] = m.vr; a[o2 + F.detail] = w.k < VOICES.full || r === st.target ? 2 : 1;
      a[o2 + F.prio] = r === st.target ? 1 : L.onboard ? 0.55 : 0.72;
      a[o2 + F.seed] = m.seed; a[o2 + F.slot] = m.slot; a[o2 + F.occ] = m.occT || 0; a[o2 + F.onb] = onb ? 1 : 0; a[o2 + F.on] = run ? 1 : 0;
      m.fresh = false; n++;
      if (A.simple && r === st.target) A.simple.set(run ? { rpm: (o.rpm || 0) * pf, thr, d, lim } : null);
    }
    if (A.fleet) A.fleet.port.postMessage({ t: "f", n, a, ev, free, snap: !!L.cut }, [a.buffer]);
  }

  // ---------------------------------------------------------------- one-shots from the replay
  const nearEnough = (p, L, r = 140) => Math.hypot(p.x - L.x, p.y - L.y, p.z - L.z) < r;
  function events(st, L, t) {
    const m = st.m, T = st.t;
    const jumped = prevM !== m || prevT == null || T < prevT || T - prevT > 1.5 || st.cut;
    const from = prevT; prevT = T; prevM = m;
    if (jumped || !st.playing || st.rate >= 8 || !m) { syncRiders(st, true); return; }
    // the gate
    if (from < m.gateAt && T >= m.gateAt) {
      const g = TG.worldAt(1, 0, TG.zAt(1) + 0.5);
      SFX.gateSlam(A, t, placeAt(A, g.x, g.y, g.z, 14), 14);
      SFX.crowd(A, t + 0.2, 1.1); crowdLvl = 1;
    }
    for (const e of m.events) {
      if (e.t <= from) continue; if (e.t > T) break;
      const k = e.kind;
      if (k === "crash") { SFX.crowd(A, t + 0.15, 0.9, "gasp"); crowdLvl = Math.max(crowdLvl, 0.8); }
      else if (k === "pass_lead") { SFX.crowd(A, t, 0.7); crowdLvl = Math.max(crowdLvl, 0.7); }
      else if (k === "air") { const sec = +(String(e.text || "").match(/([\d.]+)\s*s/) || [])[1] || 1.4; if (sec > 1.3) { SFX.crowd(A, t, clamp((sec - 1.1) * 0.8, 0.3, 1)); crowdLvl = Math.max(crowdLvl, 0.5); } }
      else if (k === "finish" && e.pos === 1) { SFX.chime(A, t, "big"); SFX.crowd(A, t + 0.2, 1.4); crowdLvl = 1.4; }
      else if (k === "white_flag" || k === "clock") SFX.chime(A, t, "soft");
      else if (k === "rain" && !(/stop|dry|ease/i.test(e.text || "")) && (e.rain == null || e.rain > 0.05)) SFX.thunder(A, t);
    }
    for (const p of m.passes || []) { if (p.t > from && p.t <= T && p.pos <= 6) { SFX.crowd(A, t, 0.35 + (6 - p.pos) * 0.06); crowdLvl = Math.max(crowdLvl, 0.4); } }
    syncRiders(st, false, L, t);
  }

  function syncRiders(st, quiet, L, t) {
    const now = performance.now();
    for (const o of st.S) {
      const m = R[o.idx], p = o.pos;
      if (!quiet && L) {
        const near = o.idx === st.target || nearEnough(p, L);
        // landing: a thump scaled by how long it flew; a clack when the suspension bottoms
        if (m.air && !o.air && !o.isDown && near) {
          const air = (now - m.airT) / 1000 * (st.rate || 1);
          const bottom = (o.susp_f || 0) > 0.93 || (o.susp_r || 0) > 0.93;
          if (air > 0.25) SFX.landing(A, t, clamp01(air / 1.6), bottom, placeAt(A, p.x, p.y + 0.3, p.z));
        } else if (!o.air && !o.isDown && near && o.idx === st.target) {
          const b = (o.susp_f || 0) > 0.95 || (o.susp_r || 0) > 0.95;
          if (b && !m.bottom) SFX.landing(A, t, 0.4, true, placeAt(A, p.x, p.y + 0.3, p.z));
          m.bottom = b;
        }
        // a crash: the bike hits the ground
        if (!m.down && o.isDown && near) SFX.crash(A, t, clamp01((o.v || 8) / 22), placeAt(A, p.x, p.y + 0.3, p.z, 10));
        // the rider tumbling (v4 bodies): a thud when he lands, then while he rolls
        const bp = o.body;
        if (o.off && bp && near) {
          if (m.rstate === 1 && o.rstate === 2) SFX.tumble(A, t, 0.9, placeAt(A, bp.x, bp.y, bp.z));
          else if (o.rstate === 2 && now > m.tumbleAt) {
            const mv = m.bodyPrev ? Math.hypot(bp.x - m.bodyPrev.x, bp.z - m.bodyPrev.z) : 0;
            if (mv > 0.03) { SFX.tumble(A, t, clamp01(mv * 6), placeAt(A, bp.x, bp.y, bp.z)); m.tumbleAt = now + (180 + Math.random() * 220) / Math.max(0.3, st.rate || 1); }
          }
          // the bike sliding along on its own
          if ((o.v || 0) > 2 && o.rstate <= 3 && now > m.slideAt) { SFX.scrape(A, t, clamp01((o.v || 0) / 15), placeAt(A, p.x, p.y + 0.2, p.z)); m.slideAt = now + 110 / Math.max(0.3, st.rate || 1); }
        }
        if (o.steaming && !m.steam && near) SFX.steam(A, t, placeAt(A, p.x, p.y + 0.8, p.z));
      }
      if (o.air && !m.air) m.airT = now;
      m.air = o.air; m.down = o.isDown; m.rstate = o.rstate || 0; m.steam = !!o.steaming;
      m.bodyPrev = o.body ? { x: o.body.x, z: o.body.z } : null;
    }
  }

  return {
    frame,
    /** a seek / camera cut: no Doppler sweep, no one-shots for the jump */
    cut() { cutNext = true; prevT = null; },
    get A() { return A; }, prefs, setOn,
  };
}

// ---------------------------------------------------------------- fallback (no AudioWorklet): one simple voice
function simpleVoice(A) {
  const ctx = A.ctx, N = 40, re = new Float32Array(N + 1), im = new Float32Array(N + 1);
  for (let k = 1; k <= N; k++) { const a = (k === 1 ? 1 : k === 2 ? 0.8 : 0.6 / Math.pow(k, 0.7)) * (0.7 + 0.3 * Math.sin(k * 1.7)); re[k] = a; }
  const o = ctx.createOscillator(); o.setPeriodicWave(ctx.createPeriodicWave(re, im)); o.frequency.value = 15; o.start();
  const sh = ctx.createWaveShaper(), c = new Float32Array(1024); for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; c[i] = Math.tanh(2.5 * x); } sh.curve = c;
  const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 900;
  const g = gainN(ctx, 0); o.connect(sh); sh.connect(lp); lp.connect(g); g.connect(A.buses.engines);
  return {
    set(p) {
      const t = ctx.currentTime;
      if (!p) { g.gain.setTargetAtTime(0, t, 0.1); return; }
      o.frequency.setTargetAtTime(p.rpm / 120, t, 0.03);
      lp.frequency.setTargetAtTime(500 + 3500 * p.thr * Math.min(1, p.rpm / 11000), t, 0.05);
      g.gain.setTargetAtTime((0.12 + 0.25 * p.thr) * Math.min(1.5, 10 / Math.max(3, p.d)), t, 0.05);
    },
  };
}
