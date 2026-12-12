// PITWALL Supercross prototype viewer: plays a replay written by run_race.py.
// Side-on broadcast view under stadium lights, a director camera, timing tower, track map, banners, telemetry.
(async function () {
  const cv = document.getElementById("c"), g = cv.getContext("2d");
  const W = 1280, H = 720, SC = 24, CX = 470, DEPTH = 5.5;   // px per metre, rider's screen x, px of depth per metre across
  const rep = window.REPLAY || await (await fetch("replays/race.json")).json();
  const T = rep.track, L = T.length, HZ = rep.frame_hz, N = rep.riders.length;
  const FR = rep.frames, T_END = FR[FR.length - 1][0];
  const F = Object.fromEntries(rep.fields.map((f, i) => [f, i]));
  const font = (w, s, it = "") => `${it} ${w} ${s}px "Titillium Web", system-ui, sans-serif`.trim();
  const wrap = (ds) => ((ds % L) + L * 1.5) % L - L / 2;

  // ---------------------------------------------------------------- replay sampling
  function zAt(s) { const f = ((s % L) + L) % L / T.step, i = Math.floor(f) % T.z.length, j = (i + 1) % T.z.length, u = f - Math.floor(f); return T.z[i] * (1 - u) + T.z[j] * u; }
  function hwAt(s) { const i = Math.floor((((s % L) + L) % L) / T.step) % T.width.length; return T.width[i] / 2; }
  function kAt(s) { const i = Math.floor((((s % L) + L) % L) / T.step) % T.kappa.length; return T.kappa[i]; }
  function sample(t) {
    const f = Math.max(0, Math.min(FR.length - 1.001, t * HZ)), i = Math.floor(f), u = f - i;
    const a = FR[i][1], b = FR[i + 1][1];
    return a.map((ra, k) => {
      const rb = b[k], o = {};
      for (const [name, j] of Object.entries(F)) o[name] = ra[j] + (rb[j] - ra[j]) * u;
      o.s = ra[F.s] + wrap(rb[F.s] - ra[F.s]) * u; o.s = ((o.s % L) + L) % L;
      o.air = ra[F.air]; o.down = ra[F.down]; o.lap = ra[F.lap];
      o.idx = k; o.info = rep.riders[k]; o.dist = o.lap * L + o.s;
      return o;
    });
  }
  const finishT = {}; for (const e of rep.events) if (e.kind === "finish" && finishT[e.rider] == null) finishT[e.rider] = e.t;
  function order(rs, t) {
    return [...rs].sort((a, b) => {
      const fa = finishT[a.info.name] != null && finishT[a.info.name] <= t, fb = finishT[b.info.name] != null && finishT[b.info.name] <= t;
      if (b.lap !== a.lap) return b.lap - a.lap;
      if (fa && fb) return finishT[a.info.name] - finishT[b.info.name];
      if (fa !== fb) return fa ? -1 : 1;
      return b.dist - a.dist;
    });
  }

  // ---------------------------------------------------------------- director
  const byName = Object.fromEntries(rep.riders.map((r, i) => [r.name, i]));
  const cues = [];   // moments worth cutting to, known ahead (it's a replay)
  for (const e of rep.events) {
    if (e.kind === "crash") cues.push({ from: e.t - 1.7, to: e.t + 2.6, rider: byName[e.rider], prio: 3, why: e.text });
    if (e.kind === "air") { const air = parseFloat((e.text.match(/([\d.]+) s/) || [])[1] || 1); cues.push({ from: e.t - air - 0.6, to: e.t + 0.8, rider: byName[e.rider], prio: 2, why: "big air" }); }
  }
  const dir = { target: 0, until: 0, why: "leader", cue: null };
  function direct(rs, t) {
    if (follow !== "director") { dir.target = +follow; dir.why = "your pick"; return; }
    if (dir.cue && t < dir.cue.to) return;
    dir.cue = null;
    const live = cues.filter((c) => t >= c.from && t < c.from + 0.4 && rs[c.rider].down <= 0).sort((a, b) => b.prio - a.prio)[0];
    if (live) { dir.target = live.rider; dir.cue = live; dir.why = live.why; dir.until = live.to; return; }
    if (t < dir.until) return;
    const ord = order(rs, t).filter((r) => r.down <= 0);
    let best = null;
    for (let i = 1; i < Math.min(ord.length, 5); i++) {
      const gap = ord[i - 1].dist - ord[i].dist;
      if (gap < 14 && (!best || gap < best.gap)) best = { gap, r: ord[i], p: i + 1 };
    }
    if (best && Math.random() < 0.8) { dir.target = best.r.idx; dir.why = "battle for P" + (best.p - 1); }
    else { dir.target = ord[0] ? ord[0].idx : 0; dir.why = "the leader"; }
    dir.until = t + 6 + Math.random() * 3;
  }

  // ---------------------------------------------------------------- camera
  const cam = { s: 0, z: 0, target: -1 };
  function moveCam(rs, dt) {
    const r = rs[dir.target];
    if (cam.target !== dir.target) { cam.s = r.s; cam.z = r.z; cam.target = dir.target; flashCut = 1; }
    cam.s = ((cam.s + wrap(r.s - cam.s) * Math.min(1, dt * 8)) % L + L) % L;
    cam.z += (Math.max(zAt(r.s), r.z * 0.75) - cam.z) * Math.min(1, dt * 3);
  }
  let flashCut = 0;
  const sx = (s) => CX + wrap(s - cam.s) * SC;
  const gy = () => 545 + cam.z * SC;
  const sy = (z, d) => gy() - z * SC - d * DEPTH;

  // ---------------------------------------------------------------- drawing: scenery
  const crowd = []; { let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; for (let i = 0; i < 900; i++) crowd.push([rnd() * 2600, rnd(), rnd()]); }
  function scenery() {
    const sky = g.createLinearGradient(0, 0, 0, H); sky.addColorStop(0, "#04060c"); sky.addColorStop(0.55, "#111a2e"); sky.addColorStop(1, "#1a1410");
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    const par = cam.s * 2.2;
    // floodlight towers and beams
    for (let k = 0; k < 4; k++) {
      const x = ((k * 520 - par * 0.35) % 2080 + 2080) % 2080 - 300;
      g.fillStyle = "rgba(255,248,220,0.05)"; g.beginPath(); g.moveTo(x, 40); g.lineTo(x - 260, H); g.lineTo(x + 260, H); g.closePath(); g.fill();
      g.fillStyle = "#1e2433"; g.fillRect(x - 3, 40, 6, 200);
      g.fillStyle = "#fff8dc"; for (let i = 0; i < 4; i++) g.fillRect(x - 22 + i * 11, 34, 8, 8);
      g.shadowColor = "#fff8dc"; g.shadowBlur = 30; g.fillRect(x - 22, 34, 41, 8); g.shadowBlur = 0;
    }
    // grandstand with the crowd
    const top = gy() - 230;
    g.fillStyle = "#0b0f19"; g.fillRect(0, top, W, 200);
    for (const [cx, cy, c] of crowd) {
      const x = ((cx - par * 0.6) % 2600 + 2600) % 2600 - 100;
      if (x < -5 || x > W + 5) continue;
      g.fillStyle = c > 0.97 ? "#fff" : c > 0.6 ? "#3a4560" : c > 0.3 ? "#2a3248" : "#5a3240";
      g.fillRect(x, top + 14 + cy * 150, 3, 3);
    }
    g.fillStyle = "#121826"; g.fillRect(0, top + 180, W, 24);
    g.font = font(900, 18, "italic"); g.fillStyle = "rgba(255,45,85,0.75)";
    for (let k = 0; k < 6; k++) { const x = ((k * 330 - par * 0.6) % 1980 + 1980) % 1980 - 200; g.fillText("PITWALL SUPERCROSS", x, top + 198); }
  }
  function terrain() {
    const pts = [];
    for (let dx = -22; dx <= 36; dx += 0.5) { const s = cam.s + dx, z = zAt(s), hw = hwAt(s); pts.push([CX + dx * SC, z, hw, s]); }
    // far edge to near edge: the track surface seen from slightly above
    g.beginPath();
    pts.forEach(([x, z, hw], i) => { const y = sy(z, hw); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    for (let i = pts.length - 1; i >= 0; i--) { const [x, z, hw] = pts[i]; g.lineTo(x, sy(z, -hw)); }
    g.closePath();
    const top = g.createLinearGradient(0, gy() - 140, 0, gy() + 30); top.addColorStop(0, "#8a5a36"); top.addColorStop(1, "#6b4428");
    g.fillStyle = top; g.fill();
    // berms: the outer band of a turn, banked, a bit lighter
    for (const [x, z, hw, s] of pts) {
      const k = kAt(s); if (!k) continue;
      const out = k > 0 ? -1 : 1, y1 = sy(z, out * hw), y2 = sy(z, out * (hw - 3));
      g.fillStyle = "rgba(205,150,95,0.35)"; g.fillRect(x - 6, Math.min(y1, y2), 12, Math.abs(y2 - y1));
    }
    // the front face of the dirt down to the bottom of the screen
    g.beginPath();
    pts.forEach(([x, z, hw], i) => { const y = sy(z, -hw); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.lineTo(pts[pts.length - 1][0], H); g.lineTo(pts[0][0], H); g.closePath();
    const face = g.createLinearGradient(0, gy() - 60, 0, H); face.addColorStop(0, "#4f3220"); face.addColorStop(1, "#1d120b");
    g.fillStyle = face; g.fill();
    // ruts / texture lines along the surface
    g.strokeStyle = "rgba(40,24,14,0.35)"; g.lineWidth = 1;
    for (const off of [-0.6, -0.2, 0.25, 0.65]) { g.beginPath(); pts.forEach(([x, z, hw], i) => { const y = sy(z, off * hw); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke(); }
    // tuff blocks on the near edge
    g.fillStyle = "#c9b98a";
    for (const [x, z, hw, s] of pts) if (Math.abs(((s % 3) + 3) % 3) < 0.5) g.fillRect(x - 6, sy(z, -hw) - 2, 12, 7);
    // section markers
    for (const sec of T.sections) {
      const dx = wrap(sec.start - cam.s);
      if (dx < -20 || dx > 34) continue;
      const x = CX + dx * SC, y = sy(zAt(sec.start), hwAt(sec.start));
      g.fillStyle = "#c8ccd6"; g.fillRect(x - 1, y - 70, 2, 70);
      g.font = font(700, 14); const w = g.measureText(sec.label.toUpperCase()).width + 16;
      g.fillStyle = "rgba(9,11,15,0.8)"; g.fillRect(x, y - 72, w, 22); g.fillStyle = "#fff"; g.fillText(sec.label.toUpperCase(), x + 8, y - 56);
    }
    // start / finish line
    { const dx = wrap(0 - cam.s); if (dx > -20 && dx < 34) { const x = CX + dx * SC; for (let i = 0; i < 10; i++) { g.fillStyle = i % 2 ? "#fff" : "#111"; g.fillRect(x - 4, sy(0, 5 - i), 8, DEPTH); } } }
  }

  // ---------------------------------------------------------------- drawing: bikes
  const dust = [];
  function bike(r, x, y, focus) {
    const c = r.info.color, pitch = r.pitch;
    // shadow on the ground under the bike
    const ground = sy(zAt(r.s), r.d), hgt = Math.max(0, r.z - zAt(r.s));
    g.fillStyle = `rgba(0,0,0,${0.35 / (1 + hgt * 0.4)})`; g.beginPath(); g.ellipse(x, ground, 26 / (1 + hgt * 0.15), 5, 0, 0, Math.PI * 2); g.fill();
    g.save(); g.translate(x, y); g.rotate(-pitch);
    const m = SC;
    const wheel = (wx) => { g.strokeStyle = "#0b0b0b"; g.lineWidth = 4; g.beginPath(); g.arc(wx * m, -0.34 * m, 0.33 * m, 0, Math.PI * 2); g.stroke(); g.strokeStyle = "#555"; g.lineWidth = 1; g.beginPath(); g.arc(wx * m, -0.34 * m, 0.18 * m, 0, Math.PI * 2); g.stroke(); };
    wheel(-0.72); wheel(0.74);
    g.strokeStyle = "#9aa3b2"; g.lineWidth = 3;
    g.beginPath(); g.moveTo(0.74 * m, -0.34 * m); g.lineTo(0.48 * m, -1.15 * m); g.stroke();                         // forks
    g.beginPath(); g.moveTo(-0.72 * m, -0.34 * m); g.lineTo(-0.05 * m, -0.55 * m); g.stroke();                      // swingarm
    g.fillStyle = c;                                                                                                // bodywork
    g.beginPath(); g.moveTo(-0.95 * m, -0.95 * m); g.lineTo(-0.2 * m, -0.92 * m); g.lineTo(0.35 * m, -1.1 * m); g.lineTo(0.55 * m, -1.05 * m);
    g.lineTo(0.3 * m, -0.6 * m); g.lineTo(-0.25 * m, -0.55 * m); g.closePath(); g.fill();
    g.fillStyle = "#16181d"; g.fillRect(-0.18 * m, -0.78 * m, 0.42 * m, 0.24 * m);                                // engine
    g.fillStyle = "#fff"; g.beginPath(); g.moveTo(0.42 * m, -1.12 * m); g.lineTo(0.62 * m, -1.18 * m); g.lineTo(0.56 * m, -0.92 * m); g.closePath(); g.fill(); // plate
    // rider: knees bent, attack position; stands up a little in the air
    const up = r.air ? 0.12 : 0;
    g.strokeStyle = "#20242c"; g.lineWidth = 6; g.lineCap = "round";
    g.beginPath(); g.moveTo(-0.05 * m, -0.62 * m); g.lineTo(0.12 * m, -(0.98 + up) * m); g.lineTo(-0.22 * m, -(1.25 + up) * m); g.stroke();  // leg
    g.strokeStyle = c; g.lineWidth = 8;
    g.beginPath(); g.moveTo(-0.22 * m, -(1.25 + up) * m); g.lineTo(0.08 * m, -(1.78 + up) * m); g.stroke();                               // torso
    g.lineWidth = 5; g.beginPath(); g.moveTo(0.08 * m, -(1.7 + up) * m); g.lineTo(0.5 * m, -1.22 * m); g.stroke();                       // arm
    g.fillStyle = c; g.beginPath(); g.arc(0.2 * m, -(1.98 + up) * m, 0.2 * m, 0, Math.PI * 2); g.fill();                                 // helmet
    g.fillStyle = "#0b0b0b"; g.fillRect(0.24 * m, -(2.02 + up) * m, 0.16 * m, 0.08 * m);                                                // goggles
    g.restore();
    if (focus || Math.abs(x - CX) < 420) tag(r, x, y - 2.5 * SC, focus);
  }
  function crashed(r, x, y, t) {
    g.save(); g.translate(x, y);
    g.fillStyle = "rgba(0,0,0,0.35)"; g.beginPath(); g.ellipse(0, 2, 30, 5, 0, 0, Math.PI * 2); g.fill();
    g.rotate(-0.12);
    g.strokeStyle = "#0b0b0b"; g.lineWidth = 4; g.beginPath(); g.ellipse(-0.7 * SC, -4, 0.33 * SC, 0.12 * SC, 0, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.ellipse(0.7 * SC, -4, 0.33 * SC, 0.12 * SC, 0, 0, Math.PI * 2); g.stroke();
    g.fillStyle = r.info.color; g.fillRect(-0.9 * SC, -12, 1.5 * SC, 8);
    g.restore();
    // rider sprawled a couple of metres on
    g.fillStyle = r.info.color; g.beginPath(); g.arc(x + 2.3 * SC, y - 5, 0.2 * SC, 0, Math.PI * 2); g.fill();
    g.strokeStyle = r.info.color; g.lineWidth = 7; g.lineCap = "round"; g.beginPath(); g.moveTo(x + 2.1 * SC, y - 4); g.lineTo(x + 1.2 * SC, y - 2); g.stroke();
    tag(r, x, y - 2.2 * SC, false, "DOWN " + r.down.toFixed(1));
  }
  let tagsUsed = [];   // name tags placed this frame, so overlapping ones stack upward
  function tag(r, x, y, focus, extra) {
    const txt = r.info.name.toUpperCase() + (extra ? " · " + extra : "");
    g.font = font(700, focus ? 15 : 12); const w = g.measureText(txt).width + 14;
    for (let k = 0; k < 6 && tagsUsed.some(([tx, ty, tw]) => Math.abs(tx - x) < (tw + w) / 2 + 4 && Math.abs(ty - y) < 22); k++) y -= 22;
    tagsUsed.push([x, y, w]);
    g.fillStyle = focus ? "rgba(9,11,15,0.92)" : "rgba(9,11,15,0.6)"; g.fillRect(x - w / 2, y - 18, w, focus ? 22 : 18);
    g.fillStyle = r.info.color; g.fillRect(x - w / 2, y - 18, 3, focus ? 22 : 18);
    g.fillStyle = "#fff"; g.fillText(txt, x - w / 2 + 8, y - (focus ? 2 : 4));
  }
  function effects(rs, prev, dt) {
    for (const r of rs) {
      if (r.down > 0) continue;
      const x = sx(r.s), y = sy(r.z, r.d);
      if (!r.air && r.throttle > 0.6 && r.v > 4 && Math.random() < 0.8) dust.push({ x: x - 0.8 * SC, y: y - 4, vx: -60 - Math.random() * 60, vy: -40 - Math.random() * 50, life: 0.6, max: 0.6, r: 3 + Math.random() * 3 });
      const p = prev && prev[r.idx];
      if (p && p.air && !r.air) for (let i = 0; i < 16; i++) dust.push({ x: x + (Math.random() - 0.5) * 30, y, vx: (Math.random() - 0.5) * 140, vy: -30 - Math.random() * 60, life: 0.9, max: 0.9, r: 4 + Math.random() * 5 });
      if (p && p.down <= 0 && r.down > 0) for (let i = 0; i < 30; i++) dust.push({ x, y, vx: (Math.random() - 0.3) * 220, vy: -40 - Math.random() * 120, life: 1.3, max: 1.3, r: 5 + Math.random() * 7 });
    }
    for (const p of dust) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 120 * dt; p.vx *= 0.97; p.life -= dt; }
    while (dust.length && dust[0].life <= 0) dust.shift();
    for (const p of dust) { if (p.life <= 0) continue; g.fillStyle = `rgba(160,120,85,${0.45 * p.life / p.max})`; g.beginPath(); g.arc(p.x, p.y, p.r * (1.6 - p.life / p.max), 0, Math.PI * 2); g.fill(); }
  }

  // ---------------------------------------------------------------- overlays
  const mapBox = { x: W - 270, y: 62, w: 250, h: 170 };
  const mb = (() => { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; T.x.forEach((x, i) => { a = Math.min(a, x); b = Math.min(b, T.y[i]); c = Math.max(c, x); d = Math.max(d, T.y[i]); }); const s = Math.min((mapBox.w - 30) / (c - a), (mapBox.h - 30) / (d - b)); return { a, b, c, d, s }; })();
  const mxy = (x, y) => [mapBox.x + 15 + (x - mb.a) * mb.s, mapBox.y + mapBox.h - 15 - (y - mb.b) * mb.s];
  function minimap(rs) {
    g.fillStyle = "rgba(9,11,15,0.78)"; g.fillRect(mapBox.x, mapBox.y, mapBox.w, mapBox.h);
    g.strokeStyle = "#6b4428"; g.lineWidth = 7; g.lineJoin = "round"; g.beginPath();
    T.x.forEach((x, i) => { const [px, py] = mxy(x, T.y[i]); i ? g.lineTo(px, py) : g.moveTo(px, py); }); g.closePath(); g.stroke();
    g.strokeStyle = "#a8774f"; g.lineWidth = 2; g.stroke();
    for (const f of T.features) { const i = Math.floor(((f.start + f.end) / 2) / T.step) % T.x.length; const [px, py] = mxy(T.x[i], T.y[i]); g.fillStyle = "#e0b080"; g.fillRect(px - 2, py - 2, 4, 4); }
    for (const r of rs) { const [px, py] = mxy(r.x, r.y); g.fillStyle = r.down > 0 ? "#666" : r.info.color; g.beginPath(); g.arc(px, py, r.idx === dir.target ? 6 : 4, 0, Math.PI * 2); g.fill(); if (r.idx === dir.target) { g.strokeStyle = "#fff"; g.lineWidth = 2; g.stroke(); } }
    g.font = font(700, 12); g.fillStyle = "#8b93a5"; g.fillText(T.name.toUpperCase() + " · " + Math.round(L) + " M", mapBox.x + 10, mapBox.y + 16);
  }
  function tower(rs, t) {
    const ord = order(rs, t), x = 20, y0 = 84, rowH = 30, lead = ord[0];
    g.fillStyle = "rgba(9,11,15,0.82)"; g.fillRect(x, y0 - 30, 250, 34 + rowH * ord.length);
    g.font = font(700, 13); g.fillStyle = "#8b93a5"; g.fillText("POS   RIDER", x + 12, y0 - 10);
    ord.forEach((r, i) => {
      const y = y0 + i * rowH, fin = finishT[r.info.name] != null && finishT[r.info.name] <= t;
      if (r.idx === dir.target) { g.fillStyle = "rgba(255,255,255,0.08)"; g.fillRect(x, y, 250, rowH); }
      g.fillStyle = "#fff"; g.font = font(900, 16); g.fillText(String(i + 1), x + 14, y + 21);
      g.fillStyle = r.info.color; g.fillRect(x + 38, y + 6, 4, 18);
      g.fillStyle = r.down > 0 ? "#8b93a5" : "#fff"; g.font = font(700, 15); g.fillText(r.info.name.toUpperCase(), x + 50, y + 21);
      g.font = font(700, 13); g.textAlign = "right";
      let right;
      if (fin) right = "FIN";
      else if (r.down > 0) { g.fillStyle = "#ff2d3f"; right = "DOWN"; }
      else if (i === 0) right = "LAP " + Math.min(rep.laps, r.lap + 1);
      else if (r.lap < lead.lap - (lead.s < r.s ? 1 : 0)) right = "+1 LAP";
      else right = "+" + ((lead.dist - r.dist) / Math.max(lead.v, 9)).toFixed(1);
      g.fillStyle = right === "DOWN" ? "#ff2d3f" : "#c8ccd6"; g.fillText(right, x + 238, y + 21); g.textAlign = "left";
    });
  }
  let banner = null;
  function banners(t) {
    for (const e of rep.events) {
      if (e.t > t || e.t < t - 0.12 || (banner && banner.e === e)) continue;
      const key = { crash: "CRASH", air: "BIG AIR", scrub: "SCRUB", finish: "FINISH", sketchy: "MOMENT" }[e.kind];
      if (!key || (e.kind === "scrub" && banner && banner.e.kind !== "scrub" && t - banner.at < 2)) continue;
      const text = e.kind === "crash" ? e.rider.toUpperCase() + " · " + e.text : e.text.toUpperCase();
      if (!banner || banner.prio <= ({ crash: 3, finish: 3, air: 2 }[e.kind] || 1) || t - banner.at > 1.5) banner = { e, key, text, at: t, prio: { crash: 3, finish: 3, air: 2 }[e.kind] || 1 };
    }
    if (!banner || t - banner.at > 3.2 || t < banner.at) { banner = banner && t < banner.at ? null : banner; if (!banner || t - banner.at > 3.2) return; }
    const a = Math.min(1, (t - banner.at) / 0.25, (3.2 - (t - banner.at)) / 0.3);
    g.globalAlpha = Math.max(0, a);
    g.font = font(900, 20); const kw = g.measureText(banner.key).width + 36; g.font = font(700, 20); const tw = g.measureText(banner.text).width + 36;
    const x = (W - kw - tw) / 2, y = 64;
    g.fillStyle = banner.e.kind === "crash" ? "#ff2d3f" : banner.e.kind === "finish" ? "#fff" : "#ff9f1a"; g.fillRect(x, y, kw, 44);
    g.fillStyle = "rgba(9,11,15,0.9)"; g.fillRect(x + kw, y, tw, 44);
    g.fillStyle = banner.e.kind === "finish" ? "#000" : "#fff"; g.font = font(900, 20); g.fillText(banner.key, x + 18, y + 29);
    g.fillStyle = "#fff"; g.font = font(700, 20); g.fillText(banner.text, x + kw + 18, y + 29);
    g.globalAlpha = 1;
  }
  function header(rs, t) {
    const ord = order(rs, t), lap = Math.min(rep.laps, ord[0].lap + 1);
    g.font = font(900, 26, "italic"); g.fillStyle = "#fff"; g.fillText("PIT", 20, 38);
    const w = g.measureText("PIT").width, w2 = g.measureText("WALL").width; g.fillStyle = "#ff2d55"; g.fillText("WALL", 20 + w, 38);
    g.font = font(700, 14); g.fillStyle = "#c8ccd6"; g.fillText("SUPERCROSS · PROTOTYPE", 20 + w + w2 + 14, 36);
    const done = finishT[ord[0].info.name] != null && finishT[ord[0].info.name] <= t;
    const txt = done ? "CHEQUERED FLAG" : t < rep.gate_at ? "GATE DROPS IN " + (rep.gate_at - t).toFixed(1) : "LAP " + lap + " / " + rep.laps;
    g.font = font(900, 18); const tw = g.measureText(txt).width + 30;
    g.fillStyle = "rgba(9,11,15,0.85)"; g.fillRect((W - tw) / 2, 16, tw, 34); g.fillStyle = "#fff"; g.fillText(txt, (W - tw) / 2 + 15, 40);
    g.font = font(700, 13); g.fillStyle = "#8b93a5"; g.textAlign = "right"; g.fillText("CAMERA · " + (follow === "director" ? "DIRECTOR: " + dir.why.toUpperCase() : "LOCKED"), W - 20, 40); g.textAlign = "left";
  }
  function telemetry(r) {
    const x = 20, y = H - 128;
    g.fillStyle = "rgba(9,11,15,0.82)"; g.fillRect(x, y, 330, 108);
    g.fillStyle = r.info.color; g.fillRect(x, y, 4, 108);
    g.font = font(900, 18); g.fillStyle = "#fff"; g.fillText(r.info.name.toUpperCase(), x + 16, y + 26);
    g.font = font(700, 12); g.fillStyle = "#8b93a5"; g.fillText((r.info.bot + " bot").toUpperCase(), x + 16, y + 44);
    g.font = font(900, 40); g.fillStyle = "#fff"; g.fillText(String(Math.round(r.v * 3.6)), x + 16, y + 92);
    g.font = font(700, 13); g.fillStyle = "#8b93a5"; g.fillText("KM/H", x + 88, y + 92);
    const bar = (lbl, v, col, yy) => { g.fillStyle = "#8b93a5"; g.fillText(lbl, x + 150, yy + 10); g.fillStyle = "rgba(255,255,255,0.12)"; g.fillRect(x + 214, yy, 100, 10); g.fillStyle = col; g.fillRect(x + 214, yy, 100 * v, 10); };
    bar("THROTTLE", r.throttle, "#2bd96b", y + 52); bar("BRAKE", r.brake, "#ff2d3f", y + 70);
    g.fillStyle = r.air ? "#ff9f1a" : "#8b93a5"; g.font = font(700, 13);
    g.fillText(r.down > 0 ? "DOWN" : r.air ? "AIRBORNE · PITCH " + Math.round(r.pitch * 57.3) + "°" : "LEAN " + Math.abs(Math.round(r.lean * 57.3)) + "°", x + 150, y + 100);
  }
  function results(t) {
    if (t < T_END - 0.05) return;
    g.fillStyle = "rgba(5,7,11,0.88)"; g.fillRect(W / 2 - 300, 150, 600, 70 + 34 * rep.results.length);
    g.font = font(900, 24); g.fillStyle = "#fff"; g.fillText("RESULTS", W / 2 - 270, 190);
    rep.results.forEach((r, i) => {
      const y = 230 + i * 34, info = rep.riders[byName[r.name]];
      g.fillStyle = "#fff"; g.font = font(900, 18); g.fillText(String(r.pos), W / 2 - 270, y);
      g.fillStyle = info.color; g.fillRect(W / 2 - 240, y - 16, 4, 20);
      g.fillStyle = "#fff"; g.font = font(700, 18); g.fillText(r.name.toUpperCase(), W / 2 - 226, y);
      g.fillStyle = "#c8ccd6"; g.font = font(700, 15);
      g.fillText(r.laps + " laps · best " + (r.best_lap ? r.best_lap.toFixed(2) + " s" : "-") + " · " + r.crashes + " crashes", W / 2 - 40, y);
    });
  }

  // ---------------------------------------------------------------- loop + controls
  let t = 0, playing = true, speed = 1, follow = "director", last = performance.now(), prev = null;
  const ui = { play: document.getElementById("play"), seek: document.getElementById("seek"), time: document.getElementById("time"), speed: document.getElementById("speed"), follow: document.getElementById("follow"), marks: document.getElementById("marks") };
  rep.riders.forEach((r, i) => { const o = document.createElement("option"); o.value = String(i); o.textContent = r.name; ui.follow.appendChild(o); });
  for (const e of rep.events) if (e.kind === "crash") { const m = document.createElement("i"); m.style.left = (100 * e.t / T_END) + "%"; m.title = e.rider + ": " + e.text; ui.marks.appendChild(m); }
  ui.play.onclick = () => { playing = !playing; ui.play.textContent = playing ? "Pause" : "Play"; if (playing && t >= T_END) t = 0; };
  ui.seek.oninput = () => { t = ui.seek.value / 1000 * T_END; dir.until = 0; dir.cue = null; dust.length = 0; prev = null; };
  ui.speed.onchange = () => { speed = +ui.speed.value; };
  ui.follow.onchange = () => { follow = ui.follow.value; dir.until = 0; dir.cue = null; };
  window.addEventListener("keydown", (e) => { if (e.key === " ") { ui.play.onclick(); e.preventDefault(); } });

  function render(dt) {
    const rs = sample(t);
    direct(rs, t); moveCam(rs, dt);
    scenery(); terrain();
    const vis = rs.filter((r) => wrap(r.s - cam.s) > -24 && wrap(r.s - cam.s) < 38).sort((a, b) => b.d - a.d);
    effects(rs, prev, dt);
    tagsUsed = [];
    const focusR = vis.find((r) => r.idx === dir.target);   // the followed rider's tag gets first place
    if (focusR) tagsUsed.push([sx(focusR.s), sy(focusR.z, focusR.d) - 2.5 * SC - 22, 120]);
    for (const r of vis) { const x = sx(r.s), y = sy(r.z, r.d); r.down > 0 ? crashed(r, x, sy(zAt(r.s), r.d), t) : bike(r, x, y, r.idx === dir.target); }
    if (flashCut > 0) { g.fillStyle = `rgba(255,255,255,${flashCut * 0.25})`; g.fillRect(0, 0, W, H); flashCut = Math.max(0, flashCut - dt * 5); }
    tower(rs, t); minimap(rs); telemetry(rs[dir.target]); header(rs, t); banners(t); results(t);
    prev = rs;
  }
  let offline = false;   // the video tools render frame by frame themselves
  function loop(now) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (offline) { requestAnimationFrame(loop); return; }
    if (playing) { t = Math.min(T_END, t + dt * speed); if (t >= T_END) { playing = false; ui.play.textContent = "Play"; } }
    render(playing ? dt * speed : 0.0001);
    ui.time.textContent = Math.floor(t / 60) + ":" + (t % 60).toFixed(1).padStart(4, "0");
    if (document.activeElement !== ui.seek) ui.seek.value = String(Math.round(1000 * t / T_END));
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
  window.VIEW = {
    get t() { return t; }, set t(v) { t = v; dir.until = 0; dir.cue = null; dust.length = 0; prev = null; },
    play(p) { playing = p; }, canvas: cv, rep, render, director: dir, get playing() { return playing; },
    // frame-by-frame control for the video tools
    offline(on) { offline = on; playing = !on; },
    follow(v) { follow = v; dir.until = 0; dir.cue = null; },
    advance(dt) { t = Math.min(T_END, t + dt); render(dt); },
    end: T_END,
  };
})();
