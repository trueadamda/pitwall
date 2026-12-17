// PITWALL Motocross: the site around the replay viewer (the same model as the rally's site, rally/web/rally.js).
// Top bar: the site's tabs (Motocross = the viewer, Results, Your bot, MX API, and the other PITWALL sites), the event
// picker and your account. Results, Your bot and My livery open as modals over the viewer (#results, #standings, #bot, #livery).
// Two servers (window.* from /config.js):
//   MX_API       the motocross server (motocross/server.py, SPEC section 18): events, standings, your bot. Empty = no
//                server (local dev): events come from events/ and "Your bot" explains how to test at home.
//   PITWALL_API  the Grand Prix server: accounts (POST /api/login, /api/signup, GET /api/me). The token is kept in
//                localStorage "pw_token", the same key the Grand Prix and the rally use.
import * as C from "/js/ui/components.js";
import { esc } from "/js/fmt.js";
import { listEvents, loadEventJson, liveInfo } from "/js/event.js";

const $ = (s, el = document) => el.querySelector(s);
const trim = (u) => String(u || "").replace(/\/$/, "");
const API = trim(window.PITWALL_API);                                        // accounts
const MX = trim(window.MX_API);                                               // the motocross server
const GP = trim(window.PITWALL_SITE || "https://pitwalls.vercel.app");        // the Grand Prix site
const RALLY = trim(window.RALLY_SITE || "https://pitwalls-rally.vercel.app"); // the rally site
const ACCOUNTS = !!API;
const MX_COLOR = "#ff2d55";

// ---------------------------------------------------------------- network
const token = () => { try { return localStorage.getItem("pw_token"); } catch { return null; } };
const setToken = (t) => { try { t ? localStorage.setItem("pw_token", t) : localStorage.removeItem("pw_token"); } catch {} };
async function call(base, path, body) {
  const h = {};
  if (body != null) h["Content-Type"] = "application/json";
  if (token()) h.Authorization = "Bearer " + token();
  const r = await fetch(base + path, { method: body != null ? "POST" : "GET", headers: h, body: body != null ? JSON.stringify(body) : undefined, cache: "no-store" });
  const ct = r.headers.get("Content-Type") || "";
  const j = ct.includes("json") ? await r.json() : await r.text();
  if (!r.ok) throw new Error((j && j.error) || (typeof j === "string" && j.length < 200 && j) || r.statusText || "HTTP " + r.status);
  return j;
}
const gp = (path, body) => call(API, path, body);       // accounts
const mx = (path, body) => call(MX, path, body);        // motocross server

// ---------------------------------------------------------------- formatting (plain words, no decorative symbols)
const fmtLap = (s) => (s == null || !isFinite(s) ? "-" : Math.floor(s / 60) + ":" + (s % 60).toFixed(3).padStart(6, "0"));
const fmtTime = (s) => (s == null || !isFinite(s) ? "-" : Math.floor(s / 60) + ":" + (s % 60).toFixed(1).padStart(4, "0"));
function when(c) {
  if (c == null || c === "") return "";
  let d = typeof c === "number" ? new Date(c < 1e12 ? c * 1000 : c) : new Date(c);
  if (isNaN(d)) return String(c);
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
const cap = (s) => (s ? String(s)[0].toUpperCase() + String(s).slice(1) : "");
const WX_ICON = { clear: C.icon.sun, heat: C.icon.sun, rain: C.icon.rain, storm: C.icon.rain, drying: C.icon.cloud };
const WX_NAME = { clear: "Clear", heat: "Heat", rain: "Rain", storm: "Storm", drying: "Drying" };
const wx = (w) => (w ? `<span class="mxs-wx">${WX_ICON[w] || C.icon.cloud}${esc(WX_NAME[w] || cap(w))}</span>` : "");
const EXT = '<svg class="mxs-ext" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 16 16 8M10 8h6v6"/></svg>';
const lines = (x) => (x == null ? [] : Array.isArray(x) ? x : String(x).split("\n")).map((l) =>
  typeof l === "string" ? l : Array.isArray(l) ? l.join(" ") : l && typeof l === "object"
    ? (l.phase ? PH[l.phase] || l.phase : "") + (l.t != null ? ` ${(+l.t).toFixed(1)} s: ` : l.phase ? ": " : "") + (l.text ?? l.line ?? l.msg ?? l.error ?? JSON.stringify(l)) + (l.n > 1 ? `  (x${l.n})` : "")
    : String(l));
const PH = { qualifying: "Qualifying", moto1: "Moto 1", moto2: "Moto 2", test: "Test" };

// ---------------------------------------------------------------- state
const S = { user: null, my: null, events: null, current: new URLSearchParams(location.search).get("event"), live: false };
window.__mxsite = S;

// ---------------------------------------------------------------- top bar: site tabs
const NAV = [
  ["/", "Motocross", "live"], ["/#results", "Results", "results"], ["/#bot", "Your bot", "bot"], ["/docs/", "MX API", "docs"],
  [GP + "/", "Grand Prix", "ext"], [RALLY + "/", "Rally", "ext"],
];
const nav = $("#nav");
nav.innerHTML = NAV.map(([h, n, k]) => `<a href="${esc(h)}" data-nav="${k}"${k === "ext" ? ' rel="noopener"' : ""}>${esc(n)}${k === "ext" ? EXT : ""}</a>`).join("");
function markNav() {
  const k = location.hash.startsWith("#bot") ? "bot" : /^#(results|standings)/.test(location.hash) ? "results" : "live";   // #livery opens over the viewer
  nav.querySelectorAll("a").forEach((a) => { if (a.dataset.nav === k) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
}
nav.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-nav]"); if (!a) return;
  const k = a.dataset.nav;
  if (k === "results" || k === "bot") { e.preventDefault(); go("#" + k); }
  else if (k === "live" && location.pathname === "/") { e.preventDefault(); closeModal(); clearHash(); }
});
// one site modal at a time; closing it (Esc, the scrim, Close) drops the #hash so the tab can be opened again
let CUR = null, swapping = false;
function modal(html, opts) {
  const m = C.modal(html, { ...opts, onClose: () => { if (CUR === m) CUR = null; if (!swapping) clearHash(); opts.onClose && opts.onClose(); } });
  CUR = m;
  return m;
}
function closeModal() { if (!CUR) return; swapping = true; try { CUR.close(); } finally { swapping = false; } }
const clearHash = () => { if (location.hash) history.replaceState(history.state, "", location.pathname + location.search); markNav(); };
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }

// keys typed into the site's modals, menus and fields are not the viewer's shortcuts (space = pause, C, L, H, Q ...)
document.addEventListener("keydown", (e) => { if (e.target.closest && e.target.closest(".scrim, .topbar, textarea, input, select")) e.stopPropagation(); });

// ---------------------------------------------------------------- top bar: event picker
const evpick = $("#evpick");
async function paintPicker() {
  const list = S.events || (S.events = await listEvents());
  const lv = MX ? await liveInfo() : { active: false };
  S.liveInfo = lv;
  if (!list.length && !lv.active) { evpick.innerHTML = ""; return; }
  const cur = S.live ? { id: S.current, track: S.liveTrack || "Live", live: true } : list.find((e) => e.id === S.current) || (S.current ? { id: S.current } : lv.active ? { id: lv.event, live: true, track: "Live" } : list[0]);
  const label = cur.track || cur.id;
  const livePill = '<span class="mxs-live"><i></i>LIVE</span>';
  evpick.innerHTML = `<button aria-haspopup="true" aria-expanded="false" title="Pick an event to watch">${cur.live ? livePill : ""}<span>${esc(label)}</span>${cur.live ? "" : wx(cur.weather)}${cur.live ? "" : `<span class="muted">${esc(when(cur.created))}</span>`}${C.icon.chevronD}</button>
    <div class="menu__list glass" hidden role="menu">${lv.active ? `<a role="menuitem" href="/"${cur.live ? ' aria-current="true"' : ""}><span>${livePill} Watch live</span><span></span><small>${esc(["Now: " + (lv.phase === "next" ? "next event soon" : lv.phase || "racing"), lv.event].filter(Boolean).join(", "))}</small></a>` : ""}${list.slice(0, 30).map((e, i) => `<a role="menuitem" href="/?event=${encodeURIComponent(e.id)}"${!cur.live && e.id === cur.id ? ' aria-current="true"' : ""}>
      <span>${esc(e.track || e.id)}${i === 0 && !lv.active ? ' <span class="faint">(latest)</span>' : ""}</span>${wx(e.weather)}
      <small>${esc([when(e.created), e.winner ? "won by " + e.winner : "", e.id].filter(Boolean).join(", "))}</small></a>`).join("")}
      <hr><button role="menuitem" data-results>All results</button></div>`;
  const btn = $("button", evpick), menu = $(".menu__list", evpick);
  btn.addEventListener("click", () => { menu.hidden = !menu.hidden; btn.setAttribute("aria-expanded", String(!menu.hidden)); });
  $("[data-results]", menu).addEventListener("click", () => { menu.hidden = true; go("#results"); });
}
// the viewer says which event it opened (and whether it is the live one)
addEventListener("mx:event", (e) => {
  S.current = e.detail.id; S.live = !!e.detail.live; S.liveTrack = window.MX && window.MX.EV && window.MX.EV.track ? window.MX.EV.track.name : "";
  paintPicker();
});
setInterval(() => { if (!document.hidden && !evpick.querySelector(".menu__list:not([hidden])")) paintPicker(); }, 20000);
// the viewer keeps ?event= in the URL once it has loaded one
addEventListener("popstate", () => { S.current = new URLSearchParams(location.search).get("event"); });

// ---------------------------------------------------------------- top bar: account
const acct = $("#acct");
function paintAcct() {
  if (!ACCOUNTS) { acct.innerHTML = `<span class="chip chip--ghost" title="No account server configured (local development): Your bot explains how to test at home">Local</span>`; return; }
  if (!S.user) {
    acct.innerHTML = `<button class="btn btn--ghost btn--sm" data-a="signup">Sign up</button><button class="btn btn--primary btn--sm" data-a="login">Log in</button>`;
    return;
  }
  acct.innerHTML = `<div class="menu"><button class="acct glass" data-a="menu" aria-haspopup="true" aria-expanded="false"><i style="background:${S.my?.entered ? MX_COLOR : "var(--text-2)"}"></i>${esc(S.user)}${C.icon.chevronD}</button>
    <div class="menu__list glass" hidden role="menu">
      <button role="menuitem" data-a="bot">My motocross bot</button><button role="menuitem" data-a="livery">My livery</button><button role="menuitem" data-a="results">Results</button><a role="menuitem" href="/docs/">MX API</a>
      <hr><a role="menuitem" href="${esc(GP)}/">Grand Prix</a><a role="menuitem" href="${esc(RALLY)}/">Rally</a><hr><button role="menuitem" data-a="logout">Log out</button></div></div>`;
}
acct.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-a]"); if (!b) return;
  const list = $(".menu__list", acct);
  if (list && b.dataset.a !== "menu") list.hidden = true;
  switch (b.dataset.a) {
    case "login": return openLogin(false);
    case "signup": return openLogin(true);
    case "menu": list.hidden = !list.hidden; b.setAttribute("aria-expanded", String(!list.hidden)); return;
    case "bot": return go("#bot");
    case "livery": return go("#livery");
    case "results": return go("#results");
    case "logout": await gp("/api/logout", {}).catch(() => {}); setToken(null); S.user = null; S.my = null; paintAcct(); return;
  }
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".menu")) { const l = $(".menu__list", acct); if (l) l.hidden = true; }
  if (!e.target.closest("#evpick")) { const l = $(".menu__list", evpick); if (l) l.hidden = true; }
});

async function refreshMe() {
  if (!ACCOUNTS || !token()) { S.user = null; return paintAcct(); }
  try {
    const me = await gp("/api/me");
    if (!me.user) setToken(null);
    S.user = me.user || null;
  } catch { /* offline: keep the token, try again later */ }
  paintAcct();
  if (S.user && MX) mx("/api/my").then((m) => { S.my = m; paintAcct(); }, () => {});
}

function openLogin(signup = false, then = null) {
  if (!ACCOUNTS) return openLocal();
  const m = modal(`<form class="acct" novalidate>
    <div class="modal__h"><h2></h2></div>
    <label class="field">Username<input class="input" name="user" autocomplete="username" spellcheck="false" autocapitalize="off" maxlength="16" required></label>
    <label class="field">Password<input class="input" name="pass" type="password" required></label>
    <label class="field" data-su>Confirm password<input class="input" name="pass2" type="password" autocomplete="new-password"></label>
    <p class="muted" data-su style="margin:0;font-size:13px">The same account as the Grand Prix and the rally. 3 to 16 letters, numbers or _, and a password of 8 or more characters.</p>
    <p class="err" hidden></p>
    <div class="modal__actions"><button type="button" class="btn btn--ghost" data-close>Cancel</button><button type="submit" class="btn btn--primary"></button></div>
    <p class="muted" style="margin:0;font-size:13px"><span data-sw></span> <a href="#" data-toggle></a></p></form>`, { label: "Log in" });
  const f = $("form", m.el);
  const set = (on) => {
    signup = on;
    $("h2", f).textContent = on ? "Create an account" : "Log in";
    f.querySelectorAll("[data-su]").forEach((x) => { x.hidden = !on; });
    $('[type="submit"]', f).textContent = on ? "Sign up" : "Log in";
    f.pass.autocomplete = on ? "new-password" : "current-password";
    $("[data-sw]", f).textContent = on ? "Have an account?" : "New here?";
    $("[data-toggle]", f).textContent = on ? "Log in" : "Sign up";
  };
  set(signup);
  f.user.focus();
  $("[data-close]", f).addEventListener("click", m.close);
  $("[data-toggle]", f).addEventListener("click", (e) => { e.preventDefault(); set(!signup); });
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $(".err", f);
    try {
      if (signup && f.pass.value !== f.pass2.value) throw new Error("Passwords don't match");
      const j = await gp(signup ? "/api/signup" : "/api/login", { user: f.user.value, password: f.pass.value });
      setToken(j.token); S.user = j.user;
      paintAcct(); refreshMe();
      if (then) { swapping = true; try { m.close(); } finally { swapping = false; } then(); }
      else { m.close(); C.toast(`Logged in as ${j.user}. Open Your bot to enter the next event.`); }
    } catch (x) { err.hidden = false; err.textContent = x.message; }
  });
}

// ---------------------------------------------------------------- results (modal): events, one event, season standings
const team = (color, name, sub) => `<div class="team" style="${C.teamStyle(color || "#8b93a5")}"><i class="tick"></i><div><b>${esc(name)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</div></div>`;
function openResults(tab = "events", eventId = null) {
  const m = modal(`<div class="mxs-rs"><div class="modal__h"><h2>Motocross results</h2><button class="btn btn--icon" data-close aria-label="Close">${C.icon.close}</button></div>
    <div class="tabs" role="tablist">${[["events", "Events"], ["standings", "Season standings"]].map(([k, n]) => `<button role="tab" data-r="${k}" aria-selected="${k === tab}">${n}</button>`).join("")}</div>
    <div class="mxs-rs__body" id="rsbody"><div class="empty">Loading</div></div></div>`, { wide: true, label: "Motocross results" });
  $("[data-close]", m.el).addEventListener("click", m.close);
  const body = $("#rsbody", m.el);
  const tabs = [...m.el.querySelectorAll("[data-r]")];
  const show = (k, id = null) => {
    tab = k; tabs.forEach((x) => x.setAttribute("aria-selected", String(x.dataset.r === k)));
    history.replaceState(history.state, "", location.pathname + location.search + (k === "standings" ? "#standings" : id ? "#results/" + encodeURIComponent(id) : "#results"));
    (k === "standings" ? paintStandings : id ? paintEvent : paintEvents)(body, id, show, m);
  };
  tabs.forEach((b) => b.addEventListener("click", () => show(b.dataset.r)));
  show(tab, eventId);
}

async function paintEvents(body, _id, show) {
  try {
    const list = S.events = await listEvents();
    body.innerHTML = list.length ? `<p class="mxs-sub">${MX ? "Every event the server has run, newest first." : "Events in this computer's events folder (local mode), newest first."} Pick one for its results, or watch it.</p>
      <div class="table-wrap"><table class="tbl tbl--compact"><tr><th class="l">When</th><th class="l">Event</th><th class="l">Weather</th><th class="l">Winner</th><th></th></tr>
      ${list.map((e) => `<tr data-ev="${esc(e.id)}"><td class="l">${esc(when(e.created))}</td><td class="l"><b>${esc(e.track || e.id)}</b> <span class="faint">${esc(e.track ? e.id : "")}</span></td>
        <td class="l">${wx(e.weather)}</td><td class="l">${esc(e.winner || "")}${e.winner_owner ? ` <span class="faint">${esc(e.winner_owner)}</span>` : ""}</td><td><a class="btn btn--sm btn--ghost" href="/?event=${encodeURIComponent(e.id)}">Watch</a></td></tr>`).join("")}</table></div>`
      : `<div class="empty">No events yet.${MX ? " The first one runs soon." : " Run one with <code>python -I motocross/run_event.py</code>."}</div>`;
    body.querySelectorAll("tr[data-ev]").forEach((tr) => tr.addEventListener("click", (e) => { if (!e.target.closest("a")) show("events", tr.dataset.ev); }));
  } catch (e) { body.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

async function paintEvent(body, id, show) {
  body.innerHTML = `<div class="empty">Loading ${esc(id)}</div>`;
  try {
    const ev = await loadEventJson(id);
    const R = Object.fromEntries((ev.riders || []).map((r) => [r.name, r]));
    const own = (name) => (S.user && (R[name]?.user === S.user || R[name]?.owner === S.user) ? ' class="own"' : "");
    const who = (name, extra) => { const r = R[name] || {}; return `<td class="l">${team(r.color, name, [r.user || r.owner || r.bot, extra].filter(Boolean).join(", "))}</td>`; };
    const pts = (ev.points || []).slice().sort((a, b) => (a.overall || 99) - (b.overall || 99));
    const motoTable = (mo) => `<div class="table-wrap"><table class="tbl tbl--compact"><tr><th class="c">#</th><th class="l">Rider</th><th>Laps</th><th>Best lap</th><th>Time</th><th>Gap</th><th>Crashes</th></tr>
      ${(mo.results || []).map((r) => `<tr${own(r.name)}><td class="pos">${r.dnf ? C.chip("DNF", "alert") : esc(r.pos ?? "")}</td>${who(r.name)}<td>${esc(r.laps ?? "")}</td><td>${fmtLap(r.best_lap)}</td>
        <td>${r.finished === false && !r.dnf ? '<span class="faint">running</span>' : fmtTime(r.time)}</td><td>${r.gap != null ? "+" + (+r.gap).toFixed(1) : ""}</td><td>${r.crashes || ""}</td></tr>`).join("")}</table></div>`;
    const w = ev.weather?.preset;
    body.innerHTML = `<div class="mxs-row mxs-back"><button class="btn btn--sm btn--ghost" data-back>${C.icon.chevronL}All events</button><span class="topbar__sp"></span><a class="btn btn--sm btn--primary" href="/?event=${encodeURIComponent(id)}">Watch this event</a></div>
      <h3 style="margin-top:var(--s-2)">${esc(ev.track?.name || id)}</h3>
      <p class="mxs-sub">${esc([when(ev.created), id, (ev.riders || []).length + " riders", ev.track?.length ? (ev.track.length / 1000).toFixed(2) + " km lap" : ""].filter(Boolean).join(", "))} ${wx(w)}</p>
      ${pts.length ? `<h3>Overall</h3><div class="table-wrap"><table class="tbl tbl--compact"><tr><th class="c">#</th><th class="l">Rider</th><th>Moto 1</th><th>Moto 2</th><th>Points</th></tr>
        ${pts.map((p) => `<tr${own(p.name)}><td class="pos">${esc(p.overall ?? "")}</td>${who(p.name)}<td>${p.moto1 ? "P" + esc(p.moto1) + ` <span class="faint">(${esc(p.moto1_pts ?? 0)})</span>` : "-"}</td>
          <td>${p.moto2 ? "P" + esc(p.moto2) + ` <span class="faint">(${esc(p.moto2_pts ?? 0)})</span>` : "-"}</td><td class="big">${esc(p.total ?? "")}</td></tr>`).join("")}</table></div>` : ""}
      ${(ev.motos || []).map((mo, i) => `<h3>${mo.id === "moto2" ? "Moto 2" : mo.id === "moto1" ? "Moto 1" : "Moto " + (i + 1)}</h3>${motoTable(mo)}`).join("")}
      ${(ev.qualifying || []).length ? `<h3>Qualifying</h3><p class="mxs-sub">Two laps alone on a fresh track. The best lap sets the gate pick order; the top ${esc((ev.motos?.[0]?.riders) || 12)} race the motos.</p>
        <div class="table-wrap"><table class="tbl tbl--compact"><tr><th class="c">#</th><th class="l">Rider</th><th>Best lap</th><th>Gate</th><th>Crashes</th></tr>
        ${ev.qualifying.slice().sort((a, b) => (a.order || 99) - (b.order || 99)).map((q) => `<tr${own(q.name)}><td class="pos">${esc(q.order ?? "")}</td>${who(q.name, q.qualified === false ? "did not qualify" : "")}<td>${fmtLap(q.best_lap)}</td><td>${q.qualified === false ? "" : esc(q.gate ?? "")}</td><td>${q.crashes || ""}</td></tr>`).join("")}</table></div>` : ""}`;
    $("[data-back]", body).addEventListener("click", () => show("events"));
  } catch (e) { body.innerHTML = `<button class="btn btn--sm btn--ghost" data-back>${C.icon.chevronL}All events</button><p class="err">${esc(e.message)}</p>`; $("[data-back]", body).addEventListener("click", () => show("events")); }
}

async function paintStandings(body) {
  body.innerHTML = `<div class="empty">Loading</div>`;
  try {
    let rows, note;
    if (MX) {
      const j = await mx("/api/standings");
      const arr = Array.isArray(j) ? j : j.standings || j.players || j.riders || j.drivers || [];
      rows = arr.map((r) => ({ name: r.owner || r.user || r.name || r.player, house: !!r.house, bot: r.bot, points: r.points ?? r.pts ?? r.total ?? 0, events: r.events ?? r.starts ?? "",
        wins: r.overall_wins ?? r.wins ?? "", best: r.best ?? r.best_finish ?? "" }));
      note = `${j.season ? esc(j.season) + ". " : ""}${j.events != null && !Array.isArray(j.events) ? esc(j.events) + " events. " : ""}Every event scores AMA moto points (25, 22, 20, 18, 16, 15 ... down to 1 for 20th) in each moto; the season adds them up per player.`;
    } else {
      const list = S.events = await listEvents();
      const acc = new Map();
      for (const e of list) for (const p of e.points || []) {
        const k = p.user || p.name; const a = acc.get(k) || { name: k, points: 0, events: 0, wins: 0, best: 99 };
        a.points += p.total || 0; a.events++; if (p.overall === 1) a.wins++; a.best = Math.min(a.best, p.overall || 99); acc.set(k, a);
      }
      rows = [...acc.values()].map((a) => ({ ...a, best: a.best < 99 ? "P" + a.best : "" }));
      note = `Local mode: the events in this computer's events folder (${list.length}), added up per rider. On the server this is the season, per player.`;
    }
    rows.sort((a, b) => b.points - a.points);
    body.innerHTML = `<p class="mxs-sub">${note}</p>` + (rows.length ? `<div class="table-wrap"><table class="tbl tbl--compact"><tr><th class="c">#</th><th class="l">${MX ? "Player" : "Rider"}</th><th>Events</th><th>Wins</th><th>Best</th><th>Points</th></tr>
      ${rows.map((r, i) => `<tr${r.name === S.user ? ' class="own"' : ""}><td class="pos">${i + 1}</td><td class="l"><b>${esc(r.name)}</b>${r.house ? ` <span class="faint">house bot${r.bot ? ", " + esc(r.bot) : ""}</span>` : ""}</td><td>${esc(r.events)}</td><td>${esc(r.wins)}</td><td>${esc(typeof r.best === "number" ? "P" + r.best : r.best)}</td><td class="big">${esc(r.points)}</td></tr>`).join("")}</table></div>`
      : `<div class="empty">No points yet.</div>`);
  } catch (e) { body.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

// ---------------------------------------------------------------- your bot
// the example bot from the MX API page (tested: two clean laps in clear, rain and heat); the server's /api/template wins
const STARTER = `# PITWALL Motocross bot (API "mx3"). The full reference is on the MX API page.
import math

API = "mx3"
P = {}                                   # physics constants, filled in by init()


def init(track, params):
    P.update(params)                     # g, mu, lean_max, steer_lean, direct_steer, gear_top ...


def setup(ctx):
    w = ctx["weather"]
    wet = w["moisture_mean"] > 0.5 or w["forecast_trend"] == "rain_incoming"
    return {
        "tire_compound": "soft_mud" if wet else "intermediate",
        "radiator_protection": "rubber_covers" if wet else "none",
        "cooling_package": "high_pressure_cap" if w["ambient_c"] > 30 else "standard",
        "suspension_stiffness": 0.6,
    }


def gate_pick(ctx):
    # turn 1 is a left, and left is +d: the free gate with the highest d is the most inside one
    return max(ctx["gates"], key=lambda g: g["d"])["index"]


def drive(state):
    me, mem = state["me"], state["mem"]
    seen = [p for p in state["ahead"] if p is not None]     # dirty goggles hide the far end
    out = {}
    if not state["go"]:                                      # on the gate: revs up, clutch in, launch on the drop
        return {"throttle": 0.6, "clutch": 1.0}
    if me["crash_state"] or not seen:                        # on the ground (or blind): wait
        return {}
    v = me["speed"]

    if me["airborne"]:                                       # match the bike to the slope we'll land on
        land = seen[min(len(seen) - 1, int(v * 0.5))]["slope"]
        err = math.atan(land) - me["pitch"]                  # > 0: the nose is too low
        return {"throttle": 0.6 if err > 0.1 else 0.0, "rear_brake": 0.6 if err < -0.1 else 0.0,
                "rider_lean_x": -2 * me["roll"]}

    # steering: the lean this curve needs, plus a correction back to the middle (d = 0)
    vv = max(v, 3.0)
    look = max(4.0, 0.6 * vv)
    k = seen[min(3, len(seen) - 1)]["curvature"]
    k_cmd = k + 2.0 * (math.atan2(0.0 - me["d"], look) - me["yaw"]) / look
    lean = math.atan(k_cmd * vv * vv / P["g"])
    lean_cap = math.atan(0.85 * P["mu"] * me["surface_grip"])          # never ask for more lean than the grip
    lean = max(-lean_cap, min(lean_cap, lean))
    if v > P["cs_v0"] + P["cs_span"]:
        steer = -lean / (P["lean_max"] * P["steer_lean"])   # at speed the bars counter-steer
    else:
        steer = k_cmd / P["direct_steer"]                    # at walking pace they point the front wheel

    # speed: the slowest thing coming up (curves, jump faces), braking at ~60% of the grip
    mu = P["mu"] * me["surface_grip"] * (1 - P["grip_tire"] * (1 - me["tire_grip"]))
    decel = 0.6 * mu * P["g"]
    target = 32.0
    for p in seen[1:70]:
        limit = None
        if p["curvature"]:
            limit = 0.88 * math.sqrt(mu * P["g"] / abs(p["curvature"]))
        elif p["slope"] > 0.15:
            limit = 7.0                                      # roll the jumps (fast and safe comes later)
        if limit is not None:
            target = min(target, math.sqrt(limit ** 2 + 2 * decel * max(0.0, p["ds"] - 2)))
    if v < target - 0.5:
        out.update(throttle=1.0)
    elif v > target + 0.3:
        out.update(front_brake=min(1.0, (v - target) / 3), rear_brake=0.3)
    else:
        out.update(throttle=0.4)
    if abs(me["roll"]) > 0.2 and out.get("front_brake", 0) > 0.25:  # leaned over: a hard front brake washes out
        out["front_brake"] = 0.25
    if me["slip_ratio"] > 0.1:                               # wheelspin: ease off
        out["throttle"] = out.get("throttle", 0) * 0.6
    out["steer"] = max(-1.0, min(1.0, steer))

    # the rest of the bike
    if me["goggle_dirt_pct"] > 0.4 and me["tear_offs_remaining"] > 0:
        out["clear_vision"] = not mem.get("pulled")          # a rising edge pulls one tear-off
        mem["pulled"] = out["clear_vision"]
    if me["coolant_temp_c"] > me["boil_c"] - 10:
        out["ecu_trim_mode"] = "cool_lean"
    return out
`;

function openLocal() {
  const m = modal(`<div class="mxs-local"><div class="modal__h"><h2>Your bot</h2><button class="btn btn--icon" data-close aria-label="Close">${C.icon.close}</button></div>
    <p>This copy of the site has no motocross server behind it (local mode), so there are no accounts and no entries here. Write your bot and test it at home with the same simulator the server runs:</p>
    <pre>python -m motocross.local my_bot.py                       # solo laps, then a 4-minute event against the house bots
python -m motocross.local my_bot.py --track 7 --weather rain
python -I motocross/tools/serve.py 8793                   # then watch it here: the replay shows up in the event picker</pre>
    <p>On the live site, log in with your Grand Prix account, open <b>Your bot</b>, paste the script, press <b>Test</b> for a quick solo lap on the next event's track, then <b>Enter</b>. Your bot then rides every event until you withdraw it.</p>
    <p>A starter script (it rides clean laps; making it fast is up to you):</p><pre>${esc(STARTER)}</pre>
    <div class="modal__actions"><a class="btn btn--ghost" href="/docs/#local">Testing at home</a><a class="btn btn--primary" href="/docs/">Read the MX API</a></div></div>`, { wide: true, label: "Your bot" });
  $("[data-close]", m.el).addEventListener("click", m.close);
}

async function openBot() {
  await meReady;
  if (!MX || !ACCOUNTS) return openLocal();
  if (!S.user) return openLogin(false, openBot);
  let my;
  try { my = S.my = await mx("/api/my"); } catch (e) { C.toastErr(e); return clearHash(); }
  let entered = !!my.entered;
  let code = my.script || my.code;
  if (!code) { try { code = await template(); } catch { code = STARTER; } }
  const m = modal(`<div class="ed mxs-ed" style="${C.teamStyle(MX_COLOR)}">
    <div class="modal__h"><h2>mx/${esc(S.user)}</h2><span class="muted ed__status"></span></div>
    <p class="muted ed__note"></p>
    <div class="mxs-ed__info" id="edinfo"></div>
    <div class="ed__body"><pre class="ed__gutter" aria-hidden="true"></pre><textarea class="ed__code" spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="Bot script"></textarea></div>
    <div class="mxs-test" id="edtest" hidden></div>
    <pre class="ed__log" aria-label="Your bot's errors and print output"></pre>
    <p class="err" hidden></p>
    <div class="modal__actions"><label class="btn btn--ghost">Upload .py<input type="file" accept=".py,text/x-python,text/plain" hidden></label><button class="btn btn--ghost" data-tpl>Load the starter script</button><button class="btn btn--ghost" data-livery>Livery</button><button class="btn btn--ghost" data-stop hidden>Withdraw</button>
      <span class="mxs-grow"></span><button class="btn" data-close>Close</button><button class="btn" data-test>Test</button><button class="btn btn--team" data-deploy></button></div></div>`,
    { wide: true, label: "Your motocross bot" });
  const ed = $(".ed__code", m.el), gut = $(".ed__gutter", m.el), status = $(".ed__status", m.el), err = $(".err", m.el), logEl = $(".ed__log", m.el), testEl = $("#edtest", m.el);
  const paintEntered = () => {
    $(".ed__note", m.el).innerHTML = (entered ? "Your bot is entered: it rides every event until you withdraw it. Deploying saves the script for the next event."
      : "Not entered yet. Edit the script, press <b>Test</b> for a quick solo lap on the next event's track, then <b>Enter</b>: your bot joins the next event.")
      + ` One script per player: <code>drive(state)</code>, plus optional <code>init</code>, <code>setup</code> and <code>gate_pick</code>. <a href="/docs/">MX API</a>`;
    $("[data-deploy]", m.el).textContent = entered ? "Deploy" : "Enter next event";
    $("[data-deploy]", m.el).title = entered ? "Save the script (Ctrl+S)" : "Save the script and enter (Ctrl+S)";
    $("[data-stop]", m.el).hidden = !entered;
  };
  paintEntered();
  const sync = () => { gut.textContent = Array.from({ length: ed.value.split("\n").length }, (_, i) => i + 1).join("\n"); gut.scrollTop = ed.scrollTop; };
  ed.value = code; sync(); ed.focus(); ed.setSelectionRange(0, 0);
  ed.addEventListener("input", sync);
  ed.addEventListener("scroll", () => { gut.scrollTop = ed.scrollTop; });
  const fail = (x) => { status.textContent = ""; err.hidden = false; err.textContent = x.message || String(x); };
  const deploy = async () => {
    status.textContent = "saving"; err.hidden = true;
    try {
      await mx("/api/bot", { code: ed.value });
      status.textContent = "saved " + new Date().toLocaleTimeString();
      C.toast(entered ? "Deployed: the next event uses this script" : "Entered: your bot rides the next event");
      entered = true; paintEntered(); poll(true);
    } catch (x) { fail(x); }
  };
  const test = async () => {
    const b = $("[data-test]", m.el); b.disabled = true; err.hidden = true;
    testEl.hidden = false; testEl.innerHTML = `<b>Testing</b><span>One lap alone on the next event's track. This takes a few seconds.</span>`;
    try { paintTest(await mx("/api/test", { code: ed.value })); }
    catch (x) { testEl.innerHTML = `<b>The test did not run</b><pre>${esc(x.message)}</pre>`; }
    b.disabled = false;
  };
  const paintTest = (r) => {
    const lapT = r.lap_time ?? r.lap ?? r.best_lap ?? r.time;
    const crashes = Array.isArray(r.crashes) ? r.crashes.length : r.crashes;
    const errs = lines(r.errors ?? r.error);
    const out = lines(r.output ?? r.log ?? r.prints);
    const rid = r.replay ?? r.replay_id ?? r.event ?? r.id;
    const crashTxt = (r.crash_events || []).map((e) => `${(+e.t).toFixed(1)} s  ${e.text || e.kind}`);
    testEl.innerHTML = `<div class="kv3"><span><small>Lap</small><b>${r.finished === false || lapT == null ? "did not finish" : fmtLap(lapT)}</b></span><span><small>Crashes</small><b>${esc(crashes ?? 0)}</b></span>
      <span><small>Errors</small><b>${errs.length}</b></span>${r.track ? `<span><small>Track</small><b>${esc(typeof r.track === "object" ? r.track.name || "" : r.track)}</b></span>` : ""}${r.weather ? `<span><small>Weather</small><b>${esc(cap(typeof r.weather === "object" ? r.weather.preset : r.weather))}</b></span>` : ""}
      ${rid ? `<span style="margin-left:auto;justify-content:center"><a class="btn btn--sm" href="/?event=${encodeURIComponent(rid)}&phase=moto1" target="_blank" rel="noopener">Watch the test</a></span>` : ""}</div>
      ${crashTxt.length ? `<pre style="color:var(--text-2)">${esc(crashTxt.join("\n"))}</pre>` : ""}${errs.length ? `<pre>${esc(errs.slice(-20).join("\n"))}</pre>` : ""}${out.length ? `<pre style="color:var(--text-2)">${esc(out.slice(-20).join("\n"))}</pre>` : ""}`;
  };
  ed.addEventListener("keydown", (e) => {
    if (e.key === "Tab") { e.preventDefault(); ed.setRangeText("    ", ed.selectionStart, ed.selectionEnd, "end"); sync(); }
    else if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); deploy(); }
  });
  $("[data-deploy]", m.el).addEventListener("click", deploy);
  $("[data-test]", m.el).addEventListener("click", test);
  $("[data-close]", m.el).addEventListener("click", m.close);
  $("[data-livery]", m.el).addEventListener("click", () => openLivery(true));   // on top of the editor, so the script is not lost
  $("[data-tpl]", m.el).addEventListener("click", async () => {
    if (ed.value.trim() && !confirm("Replace the script in the editor with the starter script?")) return;
    try { ed.value = await template(); sync(); } catch (e) { C.toastErr(e); }
  });
  $("[data-stop]", m.el).addEventListener("click", async () => {
    try { await mx("/api/stop", {}); entered = false; paintEntered(); C.toast("Withdrawn: your bot skips the next event"); poll(true); } catch (e) { C.toastErr(e); }
  });
  $('input[type="file"]', m.el).addEventListener("change", async (e) => {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    ed.value = await f.text(); sync(); status.textContent = "loaded " + f.name + " (not saved yet)";
  });
  const show = () => {
    const my = S.my || {};
    if (my.entered != null && my.entered !== entered) { entered = !!my.entered; paintEntered(); }
    const le = my.last_event || my.last || null;
    const res = le && (le.results || le.result || null);
    const bits = [];
    bits.push(`<span><b>${entered ? "Entered" : "Not entered"}</b></span>`);
    const nx = my.next;
    if (nx && (nx.at || nx.at_iso)) bits.push(`<span>Next event <b>${esc(when(nx.at || nx.at_iso))}</b>${nx.track ? ", " + (/^\d+$/.test(String(nx.track)) ? "track " : "") + esc(typeof nx.track === "object" ? nx.track.name || "" : nx.track) : ""}${nx.weather ? ", " + esc(WX_NAME[nx.weather] || nx.weather) : ""}</span>`);
    if (my.running) bits.push(`<span>An event is running now</span>`);
    if (le) {
      const id = le.id || le.event;
      const pos = (k) => (res[k] != null ? (typeof res[k] === "object" ? res[k].pos ?? res[k].position : res[k]) : null);
      const parts = res ? [["qualifying", "qualifying"], ["moto1", "Moto 1"], ["moto2", "Moto 2"], ["overall", "overall"]].map(([k, n]) => (pos(k) != null ? `${n} P${esc(pos(k))}` : "")).filter(Boolean) : [];
      if (res && (res.points != null || res.total != null)) parts.push(`${esc(res.points ?? res.total)} points`);
      if (res && res.qualified === false) parts.push("did not qualify for the motos");
      if (le.coasted) parts.push(`coasted ${esc(le.coasted)} ticks`);
      bits.push(`<span>Last event${id ? ` <a href="/?event=${encodeURIComponent(id)}">${esc(le.track?.name || le.track || id)}</a>` : ""}: <b>${parts.join(", ") || "no result"}</b></span>`);
    }
    $("#edinfo", m.el).innerHTML = bits.join("");
    const errs = lines(my.errors), out = lines(my.output ?? my.log ?? my.prints);
    const all = [...errs.map((l) => "[error] " + l), ...out];
    logEl.classList.toggle("err", errs.length > 0 && !out.length);
    const txt = all.join("\n") || "Your bot's errors and print() output from its last event show up here (the last 20 lines).";
    if (logEl.textContent !== txt) { logEl.textContent = txt; logEl.scrollTop = logEl.scrollHeight; }
  };
  let timer = 0;
  async function poll(now) {
    clearTimeout(timer);
    if (!document.body.contains(m.el)) return;
    if (now !== false) { try { S.my = await mx("/api/my"); } catch {} }
    show();
    timer = setTimeout(poll, document.hidden ? 15000 : 4000);
  }
  poll(false);
}
async function template() {
  const t = await mx("/api/template");
  return typeof t === "string" ? t : t.code || t.template || t.script || STARTER;
}

// ---------------------------------------------------------------- livery (SPEC section 24): js/livery.js, loaded on demand
let meReady = Promise.resolve();   // the first account lookup (so a #hash route on load does not ask a logged-in user to log in)
async function openLivery(stacked = false) {
  await meReady;
  if (ACCOUNTS && MX && !S.user) return openLogin(false, () => openLivery(stacked));
  try {
    const L = await import("/js/livery.js");
    await L.openLivery({ C, modal, mx, user: S.user, canSave: !!(MX && ACCOUNTS), stacked });
  } catch (e) { C.toastErr(e); if (!stacked) clearHash(); }
}

// ---------------------------------------------------------------- hash routes
function route() {
  const h = decodeURIComponent(location.hash);
  markNav();
  if (!/^#(bot|results|standings|livery)/.test(h)) return;
  closeModal();
  if (h === "#bot") openBot();
  else if (h === "#livery") openLivery();
  else if (h === "#standings") openResults("standings");
  else if (h.startsWith("#results/")) openResults("events", h.slice(9));
  else openResults("events");
}
addEventListener("hashchange", route);

// ---------------------------------------------------------------- boot
paintAcct();
meReady = refreshMe();
paintPicker();
route();
