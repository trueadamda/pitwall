// Event loading and decoding (SPEC.md §3). An event is viewer/events/<id>/event.json plus, per moto, an Int16 frame
// file ([frame][rider][field], value = round(x * scale), little-endian) and a Uint8 wear file (per snapshot the rut
// grid [rows][bins] as depth / 0.38 * 255, then the bump grid as bump * 255, then (v3, wear.grids) moisture * 255).
// v3 frame fields (coolant, mud, stamina, goggles, clog, rain) and flag bits (8 pit, 16 steaming, 32 DNF) are read by name.

// Where events come from: the motocross server (window.MX_API, set by /config.js on the deployed site:
// GET /api/events, /api/events/<id>/<file>, SPEC §18) or, with no server configured, the local folder
// events/index.json + events/<id>/... (tools/serve.py generates the index from viewer/events/).
const MX = String((typeof window !== "undefined" && window.MX_API) || "").replace(/\/$/, "");
export const SOURCE = MX ? "server" : "local";

function normEvent(e) {
  if (typeof e === "string") return { id: e };
  const o = { ...e };
  o.id = String(o.id ?? o.event ?? o.name ?? "");
  if (o.track && typeof o.track === "object") o.track = o.track.name || "";
  if (o.weather && typeof o.weather === "object") o.weather = o.weather.preset || "";
  if (o.winner && typeof o.winner === "object") o.winner = o.winner.name || o.winner.user || "";
  return o;
}
async function localIndex() {
  try {
    const r = await fetch("events/index.json", { cache: "no-store" });
    if (!r.ok) return [];
    const j = await r.json();
    return (j.events || j).map(normEvent);
  } catch { return []; }
}
// newest first: [{id, created, track, weather, winner, ...}]
export async function listEvents() {
  if (MX) {
    try {
      const r = await fetch(MX + "/api/events", { cache: "no-store" });
      if (r.ok) { const j = await r.json(); return (Array.isArray(j) ? j : j.events || []).map(normEvent).filter((e) => e.id); }
    } catch {}
  }
  return localIndex();
}
// base URL of an event's files
export function eventBase(id) {
  return MX ? `${MX}/api/events/${encodeURIComponent(id)}/` : `events/${encodeURIComponent(id)}/`;
}
// event.json alone (results pages)
export async function loadEventJson(id) {
  const r = await fetch(eventBase(id) + "event.json", { cache: "no-store" });
  if (!r.ok) throw new Error("event " + id + ": " + r.status);
  return r.json();
}

async function bin(url, onProgress) {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(url + ": " + r.status);
  const total = +r.headers.get("Content-Length") || 0;
  if (!r.body || !total || !onProgress) return r.arrayBuffer();
  const reader = r.body.getReader(), buf = new Uint8Array(total);
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf.set(value, got); got += value.length; onProgress(got / total);
  }
  return buf.buffer;
}

// little-endian check: Int16Array uses the platform byte order; every browser platform in use is little-endian,
// but convert if not so the files decode exactly as the spec says
const LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
function int16LE(buf) {
  if (LE) return new Int16Array(buf);
  const dv = new DataView(buf), out = new Int16Array(buf.byteLength / 2);
  for (let i = 0; i < out.length; i++) out[i] = dv.getInt16(i * 2, true);
  return out;
}

export class Moto {
  // meta: the race entry of event.json (fields, scale, hz, gate_at, events, results ...); frames: Int16Array (may be empty and
  // grow with append() for a live race); nRiders: riders in the event; map: optional frame slot -> event rider index
  // (meta.rider_idx / meta.rider_map; the main race of a v6 event has 11 of the 24 riders in its frames).
  constructor(meta, frames, wear, nRiders, map = null) {
    this.meta = meta;
    this.id = meta.id;
    this.hz = meta.hz || 10;
    this.N = meta.riders || nRiders;          // riders in the frame file
    this.NR = nRiders;                         // riders in the event
    this.map = map && map.length === this.N ? map : Array.from({ length: this.N }, (_, i) => i);
    this.slot = new Int16Array(nRiders).fill(-1);
    this.map.forEach((r, k) => { if (r >= 0 && r < nRiders) this.slot[r] = k; });
    this.present = this.map.filter((r) => r >= 0 && r < nRiders);
    this.fields = meta.fields;
    this.nf = meta.fields.length;
    this.F = Object.fromEntries(meta.fields.map((f, i) => [f, i]));
    this.inv = meta.scale.map((s) => 1 / s);
    this.fixed = !meta.live;                   // a finished race has a fixed frame count
    this.data = frames; this.len = frames.length;
    this.frames = 0; this.duration = 0;
    this.#count();
    this.laps = meta.laps ?? null;
    this.gateAt = meta.gate_at || 0;
    this.clockEnd = meta.clock_end ?? (meta.laps != null ? Infinity : this.gateAt + 1800);
    this.setMeta(meta);
    // wear snapshots
    this.wear = null;
    if (wear && meta.wear) {
      // SPEC v3: wear.grids lists the grids per snapshot (["rut","bump"] in v2, + "moisture" in v3)
      const w = meta.wear, cells = w.rows * w.bins, grids = w.grids || ["rut", "bump"], G = grids.length;
      const snaps = Math.min(w.snaps || 1e9, Math.floor(wear.length / (G * cells)));
      const list = [];
      for (let k = 0; k < snaps; k++) {
        const t = w.times ? w.times[k] : (w.t0 ?? this.gateAt) + k * (w.every || 60);
        const snap = { t };
        grids.forEach((g, j) => { snap[g] = wear.subarray((G * k + j) * cells, (G * k + j + 1) * cells); });
        list.push(snap);
      }
      this.hasMoisture = grids.includes("moisture");
      this.wear = { rows: w.rows, bins: w.bins, snaps: list };
    }
  }
  #count() {
    const per = this.N * this.nf;
    this.frames = Math.floor(this.len / per);
    if (this.fixed && this.meta.frames) this.frames = Math.min(this.meta.frames, this.frames);
    this.duration = Math.max(0, (this.frames - 1) / this.hz);
  }
  // live: append raw frames (Int16Array of whole frames) to the end
  append(arr) {
    if (!arr || !arr.length) return 0;
    if (this.len + arr.length > this.data.length) {
      const nd = new Int16Array(Math.max(this.len + arr.length, Math.ceil(this.data.length * 1.5), 65536));
      nd.set(this.data.subarray(0, this.len)); this.data = nd;
    }
    this.data.set(arr, this.len); this.len += arr.length;
    const before = this.frames; this.#count();
    return this.frames - before;
  }
  // events / results / gates (the live server refreshes them as the race goes on)
  setMeta(meta) {
    this.meta = meta;
    this.events = (meta.events || []).slice().sort((a, b) => a.t - b.t);
    this.results = meta.results || [];
    if (meta.laps != null) this.laps = meta.laps;
    if (meta.gate_at != null) this.gateAt = meta.gate_at;
    this.done = meta.live ? meta.finished === true : true;
  }
  has(f) { return f in this.F; }
  // rain (0..1) at time t: the frame field if present, else event.json weather.rain_timeline for this moto
  rainAt(t) {
    if (this.has("rain") && this.frames) return this.val(Math.max(0, Math.min(this.frames - 1, Math.round(t * this.hz))), this.present[0] ?? 0, "rain");
    const tl = this.rainTimeline; if (!tl || !tl.length) return 0;
    if (t <= tl[0][0]) return tl[0][1];
    for (let k = 1; k < tl.length; k++) if (t < tl[k][0]) { const [a, ra] = tl[k - 1], [b, rb] = tl[k]; return ra + (rb - ra) * (t - a) / (b - a); }
    return tl.at(-1)[1];
  }
  // raw value of field f for rider r at frame i (decoded)
  // r = event rider index; undefined when the rider is not in this race's frames
  val(i, r, f) { const j = this.F[f], k = this.slot[r]; return j === undefined || k < 0 ? undefined : this.data[(i * this.N + k) * this.nf + j] * this.inv[j]; }
  // decoded row of one rider at frame i into obj (fields by name)
  row(i, r, obj) {
    const o = (i * this.N + this.slot[r]) * this.nf;
    for (let j = 0; j < this.nf; j++) obj[this.fields[j]] = this.data[o + j] * this.inv[j];
    return obj;
  }
  wearAt(t) {   // newest snapshot at or before t
    if (!this.wear) return null;
    const s = this.wear.snaps;
    let best = s[0];
    for (const w of s) if (w.t <= t + 1e-6) best = w;
    return best;
  }
}

// event rider index of each frame slot of a race: meta.rider_idx / rider_map (indices into event.riders), or meta.names
// (rider names in frame order); else, when the race has fewer riders than the event (v6 main race: the top 11 of the
// qualifying race), the qualified riders in qualifying order; else the first N riders
export function riderMap(ev, meta) {
  const n = meta.riders || ev.riders.length, byName = new Map(ev.riders.map((r, i) => [r.name, i]));
  const idx = meta.rider_idx || meta.rider_map || meta.idx || meta.rider_order;   // indices or names, in frame order
  if (Array.isArray(idx) && idx.length === n) return idx.map((x) => (typeof x === "string" ? byName.get(x) ?? -1 : x));
  const nm = meta.names || meta.rider_names;
  if (Array.isArray(nm) && nm.length === n) return nm.map((x) => byName.get(x) ?? -1);
  if (n >= ev.riders.length) return null;
  const q = (ev.qualifying || []).filter((e) => e.qualified !== false && byName.has(e.name)).sort((a, b) => (a.order ?? 99) - (b.order ?? 99)).map((e) => byName.get(e.name));
  if (q.length >= n) return q.slice(0, n);
  return Array.from({ length: n }, (_, i) => i);
}
export const isV6 = (ev) => ev.format === "v6" || (ev.motos || []).some((m) => m.id === "main");

export async function loadEvent(id, onProgress = () => {}) {
  const base = eventBase(id);
  const ev = await loadEventJson(id);
  const motos = [];
  const parts = ev.motos.length * 2;
  let done = 0;
  for (const m of ev.motos) {
    const fb = await bin(base + m.file, (p) => onProgress((done + p) / parts));
    done++;
    let wb = null;
    if (m.wear && m.wear.file) { try { wb = new Uint8Array(await bin(base + m.wear.file)); } catch (e) { console.warn("wear", e); } }
    done++; onProgress(done / parts);
    const mo = new Moto(m, int16LE(fb), wb, ev.riders.length, riderMap(ev, m));
    mo.rainTimeline = ev.weather && ev.weather.rain_timeline ? ev.weather.rain_timeline[m.id] || null : null;
    motos.push(mo);
  }
  return { ev, motos };
}

// ------------------------------------------------------------------ live (SPEC section 24)
// GET /api/live           -> { live, event, phase, race, t, hz, frames: {<race>: n} | n, next: {...}, server_time }
// GET /api/live/event     -> the event.json so far (riders with livery, track, weather, motos[] headers of the races started
//                            so far with their events / results, qualifying after the qualifying race, points after the main)
// GET /api/live/frames?race=<id>&from=<frame> -> raw Int16 frames from that frame on (same layout as the race's .bin)
// Names are read loosely (event / id, phase aliases, frames as an object or a number for the current race).
export const LIVE_CAPABLE = !!MX;
const PHASE_ALIAS = { qualifying: "qualifying", qual: "qualifying", quali: "qualifying", break: "break", gate_pick: "break", gatepick: "break", intermission: "break",
  main: "main", podium: "podium", results: "podium", overall: "podium", countdown: "next", next: "next", between: "next", idle: "next", waiting: "next", pre: "next", grid: "next" };
export function normLive(j) {
  if (!j || typeof j !== "object") return { active: false };
  const id = j.event ?? j.event_id ?? j.id ?? (j.live && j.live.event) ?? null;
  const ph = PHASE_ALIAS[String(j.phase ?? j.state ?? "").toLowerCase()] || (id ? "next" : null);
  const race = j.race ?? (ph === "qualifying" || ph === "main" ? ph : null);
  let frames = j.frames ?? j.frames_available ?? {};
  if (typeof frames === "number") frames = race ? { [race]: frames } : {};
  const nxt = j.next || j.next_event || null;
  const skew = j.server_time != null ? (+j.server_time < 1e12 ? +j.server_time * 1000 : +j.server_time) - Date.now() : 0;
  const at = (v) => (v == null ? null : typeof v === "number" ? (v < 1e12 ? v * 1000 : v) - skew : new Date(v).getTime() - skew);
  const next = nxt ? { ...nxt, at: at(nxt.at ?? nxt.starts_at ?? nxt.start), in: nxt.in ?? nxt.seconds ?? null, track: typeof nxt.track === "object" ? nxt.track : { name: nxt.track }, weather: typeof nxt.weather === "object" ? nxt.weather : { preset: nxt.weather } } : null;
  if (next && next.at == null && next.in != null) next.at = Date.now() + next.in * 1000;
  return { active: j.live !== false && !!id, event: id, phase: ph, race, t: j.t ?? j.time ?? null, frames, hz: j.hz || 10, next, phaseEnds: at(j.phase_ends ?? j.until ?? j.ends_at), raw: j };
}
export async function liveInfo() {
  if (!MX) return { active: false };
  try {
    const r = await fetch(MX + "/api/live", { cache: "no-store" });
    if (!r.ok) return { active: false };
    return normLive(await r.json());
  } catch { return { active: false }; }
}
export async function liveEventJson() {
  const r = await fetch(MX + "/api/live/event", { cache: "no-store" });
  if (!r.ok) throw new Error("live event: " + r.status);
  return r.json();
}
export async function liveFrames(race, from) {
  const r = await fetch(`${MX}/api/live/frames?race=${encodeURIComponent(race)}&from=${from}`, { cache: "no-store" });
  if (!r.ok) throw new Error("live frames: " + r.status);
  return int16LE(await r.arrayBuffer());
}
function liveMeta(m) { return { ...m, live: true }; }
// the live event as Moto objects (frames fetched so far); keep it growing with Live.poll()
export async function loadLive(info, onProgress = () => {}) {
  const ev = await liveEventJson();
  const live = new Live(ev, info);
  let k = 0;
  for (const m of live.pending()) { await live.addRace(m); onProgress(++k / Math.max(1, (ev.motos || []).length)); }
  return live;
}
export class Live {
  constructor(ev, info) { this.ev = ev; this.info = info; this.motos = []; this.rev = 0; this.lastHeader = 0; this.version = 0; }
  pending() { return (this.ev.motos || []).filter((m) => m.fields && m.scale && !this.motos.some((x) => x.id === m.id)); }
  async addRace(meta) {
    const ev = this.ev, mo = new Moto(liveMeta(meta), new Int16Array(0), null, ev.riders.length, riderMap(ev, meta));
    mo.rainTimeline = ev.weather && ev.weather.rain_timeline ? ev.weather.rain_timeline[meta.id] || null : null;
    const have = this.info.frames[meta.id] ?? 0;
    if (have > 0) { try { mo.append(await liveFrames(meta.id, 0)); } catch (e) { console.warn(e); } }
    this.motos.push(mo); this.version++;
    return mo;
  }
  // one poll: the status, new frames, and (every few seconds, or when the phase changed) the header
  async poll() {
    const info = await liveInfo(); if (!info.active) return null;
    const changedEvent = info.event !== this.info.event;
    const phaseChanged = info.phase !== this.info.phase;
    this.info = info;
    if (changedEvent) return info;
    const now = performance.now();
    if (phaseChanged || now - this.lastHeader > 4000) {
      this.lastHeader = now;
      try {
        const ev = await liveEventJson();
        Object.assign(this.ev, ev, { riders: ev.riders || this.ev.riders });
        for (const meta of ev.motos || []) {
          const mo = this.motos.find((x) => x.id === meta.id);
          if (mo) { mo.setMeta(liveMeta({ ...meta, finished: meta.finished ?? (meta.results || []).length > 0 })); if (ev.weather?.rain_timeline) mo.rainTimeline = ev.weather.rain_timeline[meta.id] || mo.rainTimeline; }
        }
        for (const meta of this.pending()) await this.addRace(meta);
      } catch (e) { console.warn(e); }
    }
    for (const mo of this.motos) {
      const avail = info.frames[mo.id]; if (avail == null || avail <= mo.frames) continue;
      try { const got = await liveFrames(mo.id, mo.frames); mo.append(got); } catch (e) { console.warn(e); }
    }
    return info;
  }
}
