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
  constructor(meta, frames, wear, nRiders) {
    this.meta = meta;
    this.id = meta.id;
    this.hz = meta.hz || 10;
    this.N = meta.riders || nRiders;
    this.fields = meta.fields;
    this.nf = meta.fields.length;
    this.F = Object.fromEntries(meta.fields.map((f, i) => [f, i]));
    this.inv = meta.scale.map((s) => 1 / s);
    this.data = frames;
    this.frames = Math.min(meta.frames || 1e12, Math.floor(frames.length / (this.N * this.nf)));
    this.duration = (this.frames - 1) / this.hz;
    this.gateAt = meta.gate_at || 0;
    this.clockEnd = meta.clock_end ?? this.gateAt + 1800;
    this.events = (meta.events || []).slice().sort((a, b) => a.t - b.t);
    this.results = meta.results || [];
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
  has(f) { return f in this.F; }
  // rain (0..1) at time t: the frame field if present, else event.json weather.rain_timeline for this moto
  rainAt(t) {
    if (this.has("rain")) return this.val(Math.max(0, Math.min(this.frames - 1, Math.round(t * this.hz))), 0, "rain");
    const tl = this.rainTimeline; if (!tl || !tl.length) return 0;
    if (t <= tl[0][0]) return tl[0][1];
    for (let k = 1; k < tl.length; k++) if (t < tl[k][0]) { const [a, ra] = tl[k - 1], [b, rb] = tl[k]; return ra + (rb - ra) * (t - a) / (b - a); }
    return tl.at(-1)[1];
  }
  // raw value of field f for rider r at frame i (decoded)
  val(i, r, f) { const j = this.F[f]; return j === undefined ? undefined : this.data[(i * this.N + r) * this.nf + j] * this.inv[j]; }
  // decoded row of one rider at frame i into obj (fields by name)
  row(i, r, obj) {
    const o = (i * this.N + r) * this.nf;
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
    const mo = new Moto(m, int16LE(fb), wb, ev.riders.length);
    mo.rainTimeline = ev.weather && ev.weather.rain_timeline ? ev.weather.rain_timeline[m.id] || null : null;
    motos.push(mo);
  }
  return { ev, motos };
}
