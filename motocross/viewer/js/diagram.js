// Bike + rider troubleshooting diagram for the followed rider's telemetry card (SPEC §19).
// A side-view line drawing of a 450 motocrosser and its rider (team colour accents) with a live callout per part:
// rider body (lean asked vs actual, stance, pump, fore/aft weight, stamina, arm pump), goggles (dirt, tear-offs),
// bars / front (steer, front brake, lateral grip), forks and shock (travel, bottoming), radiator (coolant, clog, mud),
// engine (rpm vs limiter, gear, throttle asked vs delivered, ECU trim), clutch, rear tyre (slip, wear, surface grip,
// compound). Parts light amber / red when they limit the bike, and a status line says what limits it most, in words.
// Reads the frame fields by name and shows only what the event has: v4 events have no clutch / slip / lean fields,
// those callouts show "-" and the diagnosis works from what is there (throttle, brake, rpm, coolant, susp, tyre ...).
const NS = "http://www.w3.org/2000/svg";
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const DEG = "°";
const R2D = 57.29578;
const pct = (v) => (v == null || !isFinite(v) ? "-" : Math.round(v * 100) + "%");
const num = (v) => (v == null || !isFinite(v) ? null : v);
const lerp = (a, b, k) => a + (b - a) * k;
const TRIM = ["FULL POWER", "COOL LEAN", "WET TRACTION"];
const COMPOUND = { hard: "HARD", intermediate: "INTER", soft_mud: "SOFT/MUD", paddle: "PADDLE" };
const TEAR = { tear_offs_20: 20, laminated_14: 14, roll_off: 40 };

// ------------------------------------------------------------------ geometry (bike drawn facing right, ground y = 190)
const RA = [138, 164], FA = [266, 164], SP = [186, 140], FT = [230, 70];   // rear axle, front axle, swingarm pivot, fork top
const SH_TOP = [196, 100], SH_BOT = [183, 136];                           // shock mounts
// rider joints: sitting / standing
const POSE = {
  sit: { hip: [176, 90], knee: [214, 108], foot: [186, 148], sh: [196, 52], head: [207, 35], elb: [214, 72], hand: [224, 60] },
  stand: { hip: [188, 72], knee: [208, 110], foot: [186, 148], sh: [213, 44], head: [225, 29], elb: [232, 64], hand: [224, 60] },
};
// the drawing sits in the middle of the 400 x 250 view, callouts around it
const BX = 19, BY = 14, BS = 0.92;
const vb = (p) => [BX + p[0] * BS, BY + p[1] * BS];

// callout boxes: [x, y, w, h], anchor on the part (bike coords), number of value lines
const CO = {
  rider: { box: [2, 2, 150, 70], at: [190, 70], title: "RIDER", lines: 3 },
  shock: { box: [2, 78, 92, 36], at: [189, 118], title: "SHOCK", lines: 1, bar: true },
  rtyre: { box: [2, 120, 118, 66], at: [124, 150], title: "REAR TYRE", lines: 3 },
  gog: { box: [296, 2, 102, 38], at: [217, 33], title: "GOGGLES", lines: 2 },
  front: { box: [296, 46, 102, 54], at: [226, 60], title: "BARS / FRONT", lines: 3 },
  fork: { box: [306, 106, 92, 36], at: [250, 126], title: "FORKS", lines: 1, bar: true },
  rad: { box: [296, 148, 102, 40], at: [242, 104], title: "RADIATOR", lines: 2 },
  engine: { box: [2, 194, 262, 54], at: [214, 112], title: "ENGINE", lines: 3, rpm: true },
  clutch: { box: [270, 194, 128, 54], at: [216, 140], title: "CLUTCH / BRAKES", lines: 3 },
};
const PART_OF = { rider: ["rider"], shock: ["shock"], rtyre: ["rtyre"], gog: ["gog"], front: ["front", "bars"], fork: ["fork"], rad: ["rad"], engine: ["engine"], clutch: ["clutch"] };

function bikeSVG(num) {
  const ring = (c, r, cls, extra = "") => `<circle class="${cls}" cx="${c[0]}" cy="${c[1]}" r="${r}" ${extra}/>`;
  const spokes = (c, r) => Array.from({ length: 8 }, (_, k) => { const a = (k / 8) * Math.PI * 2; return `M${c[0] + Math.cos(a) * 4},${c[1] + Math.sin(a) * 4}L${c[0] + Math.cos(a + 0.5) * r},${c[1] + Math.sin(a + 0.5) * r}`; }).join("");
  return `
  <g class="bike" transform="translate(${BX},${BY}) scale(${BS})">
    <line class="gnd" x1="70" y1="190" x2="320" y2="190"/>
    <g class="pt" data-part="rtyre">
      ${ring(RA, 25, "tyre")}${ring(RA, 23, "knob")}${ring(RA, 17, "rim")}<path class="spk" d="${spokes(RA, 17)}"/>${ring(RA, 8, "disc rdisc")}
      <path class="spin" d="M${RA[0] - 30},${RA[1] - 8} A31 31 0 0 1 ${RA[0] - 14},${RA[1] - 28} M${RA[0] - 32},${RA[1] + 6} A33 33 0 0 0 ${RA[0] - 26},${RA[1] + 20}"/>
    </g>
    <g class="pt" data-part="ftyre">${ring(FA, 26, "tyre")}${ring(FA, 24, "knob")}${ring(FA, 18, "rim")}<path class="spk" d="${spokes(FA, 18)}"/>${ring(FA, 10, "disc fdisc")}</g>
    <path class="sw" d="M${SP[0]},${SP[1]} L${RA[0]},${RA[1]}"/>
    <path class="chain" d="M198,141 L${RA[0]},${RA[1] - 9} M198,151 L${RA[0]},${RA[1] + 9}"/>
    <path class="frame" d="M232,82 L204,92 L190,104 L186,140 M238,100 L222,150 L196,156 L186,140"/>
    <g class="pt" data-part="shock"><path class="shbody" d="M${SH_TOP[0]},${SH_TOP[1]} L${SH_BOT[0]},${SH_BOT[1]}"/><path class="spring" d=""/></g>
    <g class="pt" data-part="engine">
      <path class="eng" d="M206,100 L224,95 L232,122 L212,128 Z"/>
      <path class="eng" d="M203,92 L223,87 L228,99 L207,104 Z"/><path class="fins" d="M209,104 L226,99 M210,109 L228,104 M212,115 L230,110 M213,121 L231,116"/>
      <ellipse class="eng" cx="206" cy="141" rx="17" ry="13"/>
    </g>
    <g class="pt" data-part="clutch">${ring([216, 141], 8.5, "cover")}<circle class="dotc" cx="216" cy="141" r="2"/></g>
    <path class="exh" d="M227,103 C238,114 224,126 204,125 L180,116"/>
    <path class="muf" d="M182,109 L122,98 L120,110 L178,121 Z"/>
    <g class="pt" data-part="rad"><path class="radc" d="M229,86 L251,92 L246,122 L227,118 Z"/><path class="louv" d="M233,92 L248,96 M232,99 L247,103 M231,106 L246,110 M230,113 L245,117"/>
      <path class="steam" d="M238,84 q-4,-6 0,-11 q4,-5 0,-10 M246,86 q-4,-6 0,-11 q4,-5 0,-10"/></g>
    <path class="seat" d="M128,98 L206,86 L210,92 L132,104 Z"/>
    <path class="white" d="M92,100 L140,96 L162,101 L140,104 L96,106 Z"/>
    <path class="team" d="M142,104 L180,98 L176,121 L150,124 Z"/><text class="pnum" x="161" y="116">${num}</text>
    <g class="pt" data-part="fork">
      <path class="fup" d=""/><path class="fst" d=""/><path class="flug" d=""/>
      <path class="clamp" d="M${FT[0] - 5},${FT[1]} L${FT[0] + 6},${FT[1] + 2} M${FT[0] - 2},${FT[1] + 10} L${FT[0] + 9},${FT[1] + 12}"/>
    </g>
    <path class="white" d="M246,126 L300,119 L296,127 L256,134 Z"/>
    <path class="team" d="M239,62 L257,70 L251,94 L234,86 Z"/><text class="pnum f" x="246" y="83">${num}</text>
    <g class="pt" data-part="bars"><path class="bar" d="M${FT[0]},${FT[1]} L226,58 M214,57 L232,59"/><path class="lever" d="M231,58 L242,63"/></g>
    <rect class="peg" x="180" y="146" width="10" height="4" rx="1"/>
    <g class="pt" data-part="rider">
      <path class="leg" d=""/><path class="boot" d=""/><path class="torso" d=""/><path class="arm" d=""/>
    </g>
    <g class="pt" data-part="gog"><circle class="helmet" r="11"/><path class="visor" d=""/><rect class="goggle" width="8" height="5" rx="2"/></g>
  </g>`;
}

function calloutSVG(id, c) {
  const [x, y, w, h] = c.box;
  let s = `<g class="co" data-co="${id}"><path class="ld" d=""/><circle class="lp" r="2"/><rect class="cb" x="${x}" y="${y}" width="${w}" height="${h}" rx="4"/>`;
  s += `<text class="ct" x="${x + 6}" y="${y + 11}">${c.title}</text>`;
  if (c.bar) s += `<rect class="trk" x="${x + 6}" y="${y + 18}" width="${w - 44}" height="6" rx="3"/><rect class="trv" x="${x + 6}" y="${y + 18}" width="0" height="6" rx="3"/><text class="cv" data-l="0" x="${x + w - 6}" y="${y + 26}" text-anchor="end"></text>`;
  else for (let i = 0; i < c.lines; i++) s += `<text class="cv" data-l="${i}" x="${x + 6}" y="${y + 24 + i * 12.5}"></text>`;
  if (c.rpm) s += `<rect class="trk" x="${x + 150}" y="${y + 5}" width="${w - 158}" height="7" rx="3"/><rect class="rpmb" x="${x + 150}" y="${y + 5}" width="0" height="7" rx="3"/><rect class="revl" x="${x + 150}" y="${y + 3}" width="2" height="11"/>`;
  if (id === "rider") s += `<g class="gauge" transform="translate(${x + w - 22},${y + 40})"><path class="garc" d="M-19,0 A19 19 0 0 1 19,0"/><line class="g0" x1="0" y1="2" x2="0" y2="-21"/><line class="gask" x1="0" y1="0" x2="0" y2="-19"/><line class="gact" x1="0" y1="0" x2="0" y2="-19"/><line class="ggnd" x1="-21" y1="0" x2="21" y2="0"/><text class="gl" x="0" y="10" text-anchor="middle">REAR VIEW</text></g>`;
  return s + "</g>";
}

/** Build the diagram inside `host` (the telemetry card). -> { el, update(o, ctx), setRider(info), open } */
export function makeDiagram(host) {
  const wrap = document.createElement("div");
  wrap.className = "dg";
  let open = true;
  const PHONE = matchMedia("(max-width: 760px)");
  try { const v = localStorage.getItem("mx_diag"); open = v == null ? !PHONE.matches : v !== "0"; } catch {}
  wrap.innerHTML = `<button class="dg-hd" type="button" aria-expanded="${open}" title="Bike and rider diagnostics: why the bike isn't doing what the bot asked"><span>BIKE DIAGNOSTICS</span><em class="dg-mini"></em><i class="chev"></i></button>
    <div class="dg-body"><svg class="dg-svg" viewBox="0 0 400 250" role="img" aria-label="Bike and rider diagram with live telemetry per part"></svg><div class="dg-st"><i></i><span></span></div></div>`;
  host.appendChild(wrap);
  const svg = wrap.querySelector("svg"), hd = wrap.querySelector(".dg-hd"), st = wrap.querySelector(".dg-st"), mini = wrap.querySelector(".dg-mini");
  const setOpen = (v) => {
    open = v; wrap.classList.toggle("closed", !open); hd.setAttribute("aria-expanded", String(open));
    host.classList.toggle("dgopen", open);
    try { localStorage.setItem("mx_diag", open ? "1" : "0"); } catch {}
  };
  hd.onclick = () => setOpen(!open);
  // phones: the drawing alone (callouts hidden by CSS), cropped to the bike
  const fitView = () => svg.setAttribute("viewBox", PHONE.matches ? "95 18 210 170" : "0 0 400 250");
  PHONE.addEventListener?.("change", fitView); fitView();
  setOpen(open);

  let built = null;
  function build(info) {
    svg.innerHTML = Object.entries(CO).map(([id, c]) => calloutSVG(id, c)).join("") + bikeSVG(info.number ?? "");
    const q = (s) => svg.querySelector(s);
    const parts = {}; svg.querySelectorAll(".pt").forEach((g) => { parts[g.dataset.part] = g; });
    const cos = {};
    for (const [id, c] of Object.entries(CO)) {
      const g = svg.querySelector(`[data-co="${id}"]`);
      const [x, y, w, h] = c.box, [ax, ay] = vb(c.at);
      // leader: from the nearest point of the box edge to the part
      const ex = clamp(ax, x, x + w), ey = clamp(ay, y, y + h);
      const sx = ax < x ? x : ax > x + w ? x + w : ex, sy = ay < y ? y : ay > y + h ? y + h : ey;
      g.querySelector(".ld").setAttribute("d", `M${sx},${sy} L${ax},${ay}`);
      const lp = g.querySelector(".lp"); lp.setAttribute("cx", ax); lp.setAttribute("cy", ay);
      cos[id] = { g, v: [...g.querySelectorAll(".cv")], trv: g.querySelector(".trv"), trw: c.box[2] - 44, rpmb: g.querySelector(".rpmb"), revl: g.querySelector(".revl"), box: c.box, last: [] };
    }
    built = {
      parts, cos,
      leg: q(".leg"), boot: q(".boot"), torso: q(".torso"), arm: q(".arm"), helmet: q(".helmet"), visor: q(".visor"), goggle: q(".goggle"),
      fup: q(".fup"), fst: q(".fst"), flug: q(".flug"), spring: q(".spring"),
      gask: q(".gask"), gact: q(".gact"), lvl: {},
    };
  }

  function setRider(info) {
    wrap.style.setProperty("--tc", info.color || "#ff2d55");
    build(info);
  }

  // ---------------------------------------------------------------- drawing per update
  function drawRider(stance, ly, air) {
    const B = built, k = clamp(stance, 0, 1), f = clamp(ly, -1, 1) * 7;
    const P = {};
    for (const j of Object.keys(POSE.sit)) P[j] = [lerp(POSE.sit[j][0], POSE.stand[j][0], k), lerp(POSE.sit[j][1], POSE.stand[j][1], k)];
    // fore/aft: hips and upper body move, hands and feet stay on the bike
    P.hip[0] += f * 0.6; P.sh[0] += f; P.head[0] += f; P.elb[0] += f * 0.5; P.knee[0] += f * 0.3;
    if (air) { P.hip[1] -= 3; P.sh[1] -= 2; P.head[1] -= 2; }
    const pt = (p) => p[0].toFixed(1) + "," + p[1].toFixed(1);
    B.leg.setAttribute("d", `M${pt(P.hip)} L${pt(P.knee)} L${pt(P.foot)}`);
    B.boot.setAttribute("d", `M${pt([P.foot[0] - 4, P.foot[1] - 9])} L${pt(P.foot)} L${pt([P.foot[0] + 8, P.foot[1]])}`);
    B.torso.setAttribute("d", `M${pt(P.hip)} L${pt(P.sh)}`);
    B.arm.setAttribute("d", `M${pt(P.sh)} L${pt(P.elb)} L${pt(P.hand)}`);
    B.helmet.setAttribute("cx", P.head[0]); B.helmet.setAttribute("cy", P.head[1]);
    B.visor.setAttribute("d", `M${pt([P.head[0] + 2, P.head[1] - 10])} L${pt([P.head[0] + 15, P.head[1] - 8])}`);
    B.goggle.setAttribute("x", P.head[0] + 3); B.goggle.setAttribute("y", P.head[1] - 4);
  }
  function drawSusp(sf, sr) {
    const B = built, L = Math.hypot(FA[0] - FT[0], FA[1] - FT[1]), ux = (FA[0] - FT[0]) / L, uy = (FA[1] - FT[1]) / L;
    const at = (k) => [FT[0] + ux * L * k, FT[1] + uy * L * k];
    const e = 0.5 + 0.3 * clamp(sf ?? 0.3, 0, 1);   // the outer tube slides down the stanchion as the fork compresses
    const p = (a) => a[0].toFixed(1) + "," + a[1].toFixed(1);
    B.fup.setAttribute("d", `M${p(at(0.02))} L${p(at(e))}`);
    B.fst.setAttribute("d", `M${p(at(e))} L${p(at(0.88))}`);
    B.flug.setAttribute("d", `M${p(at(0.86))} L${p(at(1.0))}`);
    // shock spring: coils between 25% and (85% - compression) of the shock
    const sx = SH_BOT[0] - SH_TOP[0], sy = SH_BOT[1] - SH_TOP[1], sl = Math.hypot(sx, sy), nx = -sy / sl, ny = sx / sl;
    const a0 = 0.12 + 0.3 * clamp(sr ?? 0.3, 0, 1), a1 = 0.86, n = 7;
    let d = "";
    for (let i = 0; i <= n * 2; i++) {
      const k = a0 + (a1 - a0) * (i / (n * 2)), w = i === 0 || i === n * 2 ? 0 : (i % 2 ? 5 : -5);
      d += (i ? "L" : "M") + (SH_TOP[0] + sx * k + nx * w).toFixed(1) + "," + (SH_TOP[1] + sy * k + ny * w).toFixed(1);
    }
    B.spring.setAttribute("d", d);
  }
  function gaugeNeedle(el, a) {   // a = roll (rad), + = leaning left: the top of the bike goes left (rear view)
    if (a == null || !isFinite(a)) { el.style.display = "none"; return; }
    el.style.display = "";
    const r = 19, c = clamp(a, -1.4, 1.4);
    el.setAttribute("x2", (-Math.sin(c) * r).toFixed(1)); el.setAttribute("y2", (-Math.cos(c) * r).toFixed(1));
  }
  function setLines(id, lines, lvls) {
    const C = built.cos[id];
    for (let i = 0; i < C.v.length; i++) {
      const s = lines[i] ?? "";
      if (C.last[i] !== s) { C.v[i].textContent = s; C.last[i] = s; }
      const cls = "cv" + (lvls && lvls[i] === 2 ? " hot" : lvls && lvls[i] === 1 ? " warn" : s === "" || /^-|n\/a/.test(s) ? " na" : "");
      if (C.v[i].getAttribute("class") !== cls) C.v[i].setAttribute("class", cls);
    }
  }
  function setLevel(id, lvl) {
    const B = built;
    if (B.lvl[id] === lvl) return; B.lvl[id] = lvl;
    B.cos[id].g.setAttribute("class", "co" + (lvl === 2 ? " hot" : lvl === 1 ? " warn" : ""));
    for (const p of PART_OF[id]) if (B.parts[p]) B.parts[p].setAttribute("class", "pt" + (lvl === 2 ? " hot" : lvl === 1 ? " warn" : ""));
  }

  /** o: the followed rider's sample (app.js S[i]); ctx: { has(f), setup, tear: {used, total}, ambient } */
  function update(o, ctx) {
    if (!built || !open) { if (built && !open) { const d = diagnose(o, ctx); paintStatus(d.status); } return; }
    const d = diagnose(o, ctx);
    drawRider(d.stance ?? (o.air ? 1 : 0), d.ly ?? 0, o.air);
    drawSusp(o.susp_f, o.susp_r);
    gaugeNeedle(built.gact, o.roll); gaugeNeedle(built.gask, d.want);
    for (const [id, c] of Object.entries(d.co)) { setLines(id, c.lines, c.lv); setLevel(id, c.lvl); }
    const sc = built.cos.shock, fc = built.cos.fork;
    sc.trv.setAttribute("width", (clamp(o.susp_r ?? 0, 0, 1) * sc.trw).toFixed(1));
    fc.trv.setAttribute("width", (clamp(o.susp_f ?? 0, 0, 1) * fc.trw).toFixed(1));
    const ec = built.cos.engine, rw = ec.box[2] - 158, rmax = 14000;
    ec.rpmb.setAttribute("width", (clamp((o.rpm || 0) / rmax, 0, 1) * rw).toFixed(1));
    ec.rpmb.setAttribute("class", "rpmb" + (d.co.engine.limiter ? " lim" : ""));
    ec.revl.setAttribute("x", (ec.box[0] + 150 + clamp(d.revLimit / rmax, 0, 1) * rw - 1).toFixed(1));
    built.parts.ftyre.setAttribute("class", "pt" + (d.co.front.lvl === 2 ? " hot" : d.co.front.lvl === 1 ? " warn" : "") + (d.fb > 0.05 ? " braking" : ""));
    built.parts.rtyre.setAttribute("class", "pt" + (d.co.rtyre.lvl === 2 ? " hot" : d.co.rtyre.lvl === 1 ? " warn" : "") + (d.spinning ? " spinning" : "") + (d.rb > 0.05 ? " braking" : ""));
    built.parts.rad.classList.toggle("steaming", !!o.steaming);
    paintStatus(d.status);
  }
  let stKey = "";
  function paintStatus(s) {
    const key = s.lvl + s.text;
    if (key === stKey) return; stKey = key;
    st.className = "dg-st l" + s.lvl; st.children[1].textContent = s.text;
    mini.textContent = s.lvl > 0 ? s.short || "" : ""; mini.className = "dg-mini l" + s.lvl;
  }
  return { el: wrap, update, setRider, get open() { return open; } };
}

// ------------------------------------------------------------------ the diagnosis (pure: testable without a DOM)
/** -> { co: {id: {lines, lv, lvl}}, status: {lvl, text, short}, stance, ly, want, revLimit, ... } */
export function diagnose(o, ctx = {}) {
  const has = ctx.has || ((f) => o[f] != null);
  const g = (f) => (has(f) ? num(o[f]) : null);
  const setup = ctx.setup || {}, ecu = setup.ecu_map || {};
  const trim = g("trim") != null ? Math.round(g("trim")) : null;
  const lim = g("lim") != null ? Math.round(g("lim")) : null;
  const thr = g("throttle"), brk = g("brake"), steer = g("steer"), rpm = g("rpm") ?? 0, gear = g("gear");
  const clutch = g("clutch"), fb = g("fbrake"), rb = g("rbrake"), lx = g("lean_x"), ly = g("lean_y");
  const stance = g("stance"), pump = g("pump"), slip = g("slip"), grip = g("grip"), lat = g("lat"), want = g("want_lean");
  const roll = num(o.roll) ?? 0, cool = g("coolant"), mud = g("mud"), clog = g("clog"), gog = g("goggles"), stam = g("stamina"), tire = g("tire");
  const air = !!o.air, down = !!o.isDown, v = o.v || 0, riding = !down && !o.dnf && !o.inPit && !o.finished;
  const boil = setup.cooling_package === "high_pressure_cap" ? 128 : 115;
  const revLimit = (ecu.rev_limiter || 12500) - (trim === 1 ? 800 : 0);
  const issues = [];   // [severity 1..2, priority (higher first), text, short]
  const add = (lvl, pr, text, short) => issues.push({ lvl, pr, text, short });

  // ---- engine: rpm vs limiter, throttle asked vs delivered
  const onLimiter = lim != null ? (lim & 1) !== 0 : rpm >= revLimit - 120;
  const spinBit = lim != null ? (lim & 2) !== 0 : slip != null && slip > 0.3 && !air;
  const heatBit = lim != null ? (lim & 4) !== 0 : cool != null && cool > 110;
  const armPump = lim != null && (lim & 8) !== 0;
  const heatF = cool != null && cool > 110 ? 1 - 0.35 * clamp((cool - 110) / (boil - 110), 0, 1) : 1;
  let deliv = thr == null ? null : thr * (clutch != null ? 1 - clamp(clutch, 0, 1) : 1) * heatF * (onLimiter ? 0.45 : 1)
    * (trim === 1 && rpm > 0.7 * revLimit ? 0.85 : trim === 2 ? 0.92 : 1) * (spinBit && slip != null ? 1 - clamp(slip, 0, 0.9) * 0.6 : 1);
  if (air && deliv != null) deliv = null;   // in the air the throttle only spins the rear wheel
  const cuts = [onLimiter && "LIMITER", heatBit && "HEAT CUT", spinBit && "WHEELSPIN"].filter(Boolean);
  const engLvl = heatBit && cool != null && cool >= boil - 2 ? 2 : onLimiter || heatBit || (spinBit && slip > 0.45) ? 1 : 0;
  const thrTxt = thr == null ? "THROTTLE -" : "THROTTLE " + pct(thr) + (deliv != null && thr > 0.05 && deliv < thr - 0.05 ? "  >  " + pct(deliv) + " DRIVE" : air ? "  (AIR: REVS ONLY)" : "");
  const engine = {
    lines: [
      (gear ? "GEAR " + gear + "  " : "") + Math.round(rpm).toLocaleString("en-US") + " / " + revLimit.toLocaleString("en-US") + " RPM",
      thrTxt,
      [trim != null ? "ECU " + (TRIM[trim] || trim) : "", cuts.length ? cuts.join(" + ") : ""].filter(Boolean).join("  ") || (thr != null && thr > 0.9 && !air ? "FULL GAS" : ""),
    ],
    lv: [onLimiter ? 1 : 0, deliv != null && thr > 0.05 && deliv < thr - 0.15 ? 1 : 0, cuts.length ? engLvl || 1 : 0], lvl: engLvl, limiter: onLimiter,
  };
  if (riding && onLimiter && !air) add(1, 50, `On the rev limiter: ${Math.round(rpm).toLocaleString("en-US")} rpm${gear ? " in gear " + gear : ""}, ignition cutting`, "LIMITER");
  if (riding && onLimiter && air) add(1, 12, `Revving on the limiter in the air: throttle pitches the nose up`, "LIMITER");

  // ---- radiator / coolant
  const steam = !!o.steaming;
  const radLvl = steam || (cool != null && cool >= boil - 1) || (clog != null && clog > 0.6) || (mud != null && mud > 10) ? 2
    : (cool != null && cool > 108) || (clog != null && clog > 0.3) || (mud != null && mud > 5) ? 1 : 0;
  const rad = {
    lines: [cool == null ? "COOLANT -" : Math.round(cool) + DEG + "C / BOIL " + boil + (steam ? "  STEAM" : heatBit ? "  CUT" : ""),
      "CLOG " + pct(clog) + "  MUD " + (mud == null ? "-" : mud.toFixed(1) + " KG")],
    lv: [steam || (cool != null && cool >= boil - 1) ? 2 : cool != null && cool > 108 ? 1 : 0, (clog != null && clog > 0.6) || (mud != null && mud > 10) ? 2 : (clog != null && clog > 0.3) || (mud != null && mud > 5) ? 1 : 0],
    lvl: radLvl,
  };
  if (riding && steam) add(2, 95, `Boiling over: coolant ${Math.round(cool ?? boil)}${DEG}C, losing coolant (seizes when it runs out)`, "STEAM");
  else if (riding && heatBit && cool != null) add(cool >= boil - 2 ? 2 : 1, 85, `Power cut: coolant ${Math.round(cool)}${DEG}C (ECU pulls power above 110${DEG}C, ${Math.round((1 - heatF) * 100)}% now)`, "HEAT CUT");
  if (riding && clog != null && clog > 0.5) add(1, 30, `Radiator ${pct(clog)} clogged: it cools less, coolant will climb`, "RAD CLOG");
  if (riding && mud != null && mud > 8) add(1, 22, `${mud.toFixed(1)} kg of mud on the bike: heavier, softer suspension, clogging radiator`, "MUD");

  // ---- rear tyre
  const spinning = riding && !air && ((slip != null && slip > 0.2 && (thr ?? 0) > 0.2) || spinBit);
  const comp = COMPOUND[setup.tire_compound] || (setup.tire_compound ? String(setup.tire_compound).toUpperCase() : null);
  const rtLvl = spinning && slip != null && slip > 0.45 ? 2 : spinning || (tire != null && tire < 0.45) ? (tire != null && tire < 0.3 ? 2 : 1) : (tire != null && tire < 0.7) || (grip != null && grip < 0.8) ? 1 : 0;
  const rtyre = {
    lines: [slip == null ? "SLIP -" : "SLIP " + pct(slip) + (spinning ? "  SPIN" : air ? "  (AIR)" : ""),
      "LIFE " + pct(tire) + (tire != null ? "  WEAR " + Math.round((1 - tire) * 100) + "%" : ""),
      (grip == null ? "GRIP -" : "GRIP x" + grip.toFixed(2)) + (comp ? "  " + comp : "")],
    lv: [spinning ? (slip > 0.45 ? 2 : 1) : 0, tire != null && tire < 0.45 ? 2 : tire != null && tire < 0.7 ? 1 : 0, grip != null && grip < 0.8 ? 1 : 0],
    lvl: rtLvl,
  };
  if (spinning) add(slip != null && slip > 0.45 ? 2 : 1, 80, `Wheelspin: rear tyre slipping ${pct(slip ?? 0.3)}, drive cut`, "WHEELSPIN");
  if (riding && tire != null && tire < 0.45) add(tire < 0.3 ? 2 : 1, 28, `Rear tyre worn: ${pct(tire)} grip left`, "TYRE WORN");
  if (riding && grip != null && grip < 0.8) add(1, 20, `Slippery surface: grip x${grip.toFixed(2)}${comp ? " on the " + comp.toLowerCase() + " tyre" : ""}`, "LOW GRIP");

  // ---- bars / front
  const fbr = fb ?? brk;
  const wash = riding && !air && lat != null && lat >= 0.99;
  const frLvl = wash ? 2 : riding && !air && lat != null && lat > 0.88 ? 1 : 0;
  const front = {
    lines: [steer == null ? "STEER -" : "STEER " + (steer >= 0 ? "+" : "") + steer.toFixed(2),
      (fb != null ? "F BRAKE " : "BRAKE ") + pct(fbr),
      lat == null ? "LAT GRIP -" : "LAT GRIP " + pct(lat) + (wash ? "  WASH" : "")],
    lv: [0, fb != null && fb > 0.6 && lat != null && lat > 0.9 ? 1 : 0, wash ? 2 : frLvl],
    lvl: frLvl,
  };
  if (wash) add(2, 90, fbr != null && fbr > 0.5 ? `Front brake ${pct(fbr)} but grip-limited: lateral grip ${pct(lat)}, front washing out` : `Front washing out: lateral grip ${pct(lat)}`, "FRONT WASH");
  else if (frLvl === 1 && fbr != null && fbr > 0.6) add(1, 40, `Front brake ${pct(fbr)} at the grip limit: lateral ${pct(lat)}`, "FRONT LIMIT");

  // ---- suspension
  const sf = num(o.susp_f), sr = num(o.susp_r);
  const fork = { lines: [sf == null ? "-" : pct(sf) + (sf > 0.95 ? " BOTTOM" : "")], lv: [sf != null && sf > 0.95 ? 2 : sf != null && sf > 0.85 ? 1 : 0], lvl: sf != null && sf > 0.95 ? 2 : sf != null && sf > 0.85 ? 1 : 0 };
  const shock = { lines: [sr == null ? "-" : pct(sr) + (sr > 0.95 ? " BOTTOM" : "")], lv: [sr != null && sr > 0.95 ? 2 : sr != null && sr > 0.85 ? 1 : 0], lvl: sr != null && sr > 0.95 ? 2 : sr != null && sr > 0.85 ? 1 : 0 };
  if (riding && ((sf != null && sf > 0.95) || (sr != null && sr > 0.95))) add(1, 45, `${sf > 0.95 && sr > 0.95 ? "Both ends" : sf > 0.95 ? "Forks" : "Shock"} bottomed out: stand up and soak it, or stiffen / add preload`, "BOTTOMED");

  // ---- rider: lean asked vs actual, stance, pump, stamina, arm pump
  const lag = want != null && riding && !air ? Math.abs(want - roll) : 0;
  const side = (a) => (Math.abs(a) > 0.05 ? (a > 0 ? "L" : "R") : "");
  const leanTxt = "LEAN " + Math.round(Math.abs(roll) * R2D) + DEG + side(roll) + (want != null ? "  ASKED " + Math.round(Math.abs(want) * R2D) + DEG + side(want) : "");
  const stTxt = stance == null ? (air ? "AUTO (AIR)" : "STANCE -") : (stance > 0.6 ? "STAND" : stance < 0.4 ? "SIT" : "HALF") + (pump != null ? "  PUMP " + pct(pump) : "") + (ly != null ? "  " + (ly > 0.15 ? "FWD" : ly < -0.15 ? "BACK" : "MID") : "");
  const stamLvl = stam != null && stam < 0.3 ? 2 : stam != null && stam < 0.55 ? 1 : 0;
  const riderLvl = Math.max(stamLvl, armPump ? 1 : 0, lag > 0.26 ? 1 : 0);
  const rider = {
    lines: [leanTxt, stTxt, "STAMINA " + pct(stam) + (armPump ? "  ARM PUMP" : "")],
    lv: [lag > 0.26 ? 1 : 0, 0, Math.max(stamLvl, armPump ? 1 : 0)], lvl: riderLvl,
  };
  if (lag > 0.14) add(1, lag > 0.26 ? 60 : 35, `Lean lagging: asked ${Math.round(Math.abs(want) * R2D)}${DEG}, at ${Math.round(Math.abs(roll) * R2D)}${DEG} (lean has inertia: ask earlier)`, "LEAN LAG");
  if (riding && armPump) add(1, 42, "Arm pump: brakes and clutch get imprecise, more wash-outs", "ARM PUMP");
  if (riding && stam != null && stam < 0.3) add(2, 55, `Rider exhausted: stamina ${pct(stam)}, lean, stance and pump respond slower`, "TIRED");
  else if (riding && stam != null && stam < 0.45) add(1, 18, `Stamina ${pct(stam)}: sit on smooth ground to recover`, "STAMINA");

  // ---- goggles
  const tear = ctx.tear;
  const gogLvl = gog != null && gog > 0.7 ? 2 : gog != null && gog > 0.4 ? 1 : 0;
  const gogC = { lines: ["DIRT " + pct(gog), tear && tear.total ? (tear.total - tear.used) + " OF " + tear.total + " LEFT" : tear && tear.used ? tear.used + " PULLED" : "TEAR-OFFS -"], lv: [gogLvl, tear && tear.total && tear.total - tear.used <= 2 ? 1 : 0], lvl: gogLvl };
  if (riding && gog != null && gog > 0.5) add(gogLvl || 1, 25, `Goggles ${pct(gog)} dirty: the track ahead reads noisy / blind, pull a tear-off`, "GOGGLES");

  // ---- clutch and brakes
  const clutchCut = riding && !air && clutch != null && clutch > 0.3 && (thr ?? 0) > 0.4 && v > 3;
  const clutch_ = {
    lines: [clutch == null ? "CLUTCH -" : "CLUTCH " + pct(clutch) + (clutch > 0.9 ? " IN" : clutch < 0.05 ? " OUT" : " SLIP"),
      fb != null ? "FRONT " + pct(fb) : "BRAKE " + pct(brk), rb != null ? "REAR " + pct(rb) : ""],
    lv: [clutchCut ? 1 : 0, 0, 0], lvl: clutchCut ? 1 : 0,
  };
  if (clutchCut) add(1, 48, `Clutch pulled ${pct(clutch)} on the gas: drive cut to ${pct(deliv ?? 0)}`, "CLUTCH");
  if (riding && !air && v > 3 && (thr ?? 0) > 0.6 && (fbr ?? 0) > 0.4) add(1, 26, `Throttle ${pct(thr)} and brake ${pct(fbr)} together: they fight each other`, "THR+BRAKE");

  // ---- the status line: the biggest limiter now
  let status;
  if (o.dnf) status = { lvl: 2, text: "Out of the moto (DNF)", short: "DNF" };
  else if (o.finished) status = { lvl: 0, text: "Finished: cooling down", short: "" };
  else if (down) status = { lvl: 2, text: "Crashed: " + (ctx.downTxt || "down") + (o.down > 0 ? ", riding again in " + o.down.toFixed(1) + " s" : ""), short: "DOWN" };
  else if (o.inPit) status = { lvl: 0, text: "In the mechanics area", short: "PIT" };
  else {
    issues.sort((a, b) => b.lvl - a.lvl || b.pr - a.pr);
    const top = issues[0];
    if (top) status = { lvl: top.lvl, text: top.text + (issues.length > 1 ? "  (+" + (issues.length - 1) + " more)" : ""), short: top.short };
    else if (air) status = { lvl: 0, text: "Airborne: throttle lifts the nose, rear brake drops it, lean rolls the bike", short: "" };
    else status = { lvl: 0, text: "No limits: the bike is doing what the bot asks", short: "" };
  }
  return {
    co: { engine, rad, rtyre, front, fork, shock, rider, gog: gogC, clutch: clutch_ },
    status, issues, stance, ly: ly ?? (thr != null ? (thr * 0.45 - (brk || 0) * 0.6) : 0), want, revLimit, spinning, fb: fbr ?? 0, rb: rb ?? 0,
  };
}

/** Tear-offs used by rider r up to time t: count the sudden drops in goggle dirt (cached per moto). */
export function tearOffs(m, r, t, setup) {
  const total = TEAR[(setup || {}).vision_system] ?? null;
  if (!m.has("goggles")) return { used: 0, total };
  m._tear = m._tear || {};
  let drops = m._tear[r];
  if (!drops) {
    drops = [];
    let prev = m.val(0, r, "goggles");
    for (let i = 1; i < m.frames; i++) { const gv = m.val(i, r, "goggles"); if (prev - gv > 0.12 && !(m.has("flags") && m.val(i, r, "flags") & 8)) drops.push(i / m.hz); prev = gv; }
    m._tear[r] = drops;
  }
  let used = 0; for (const d of drops) if (d <= t) used++;
  return { used, total };
}
