// Event loading and decoding (SPEC.md §3). An event is viewer/events/<id>/event.json plus, per moto, an Int16 frame
// file ([frame][rider][field], value = round(x * scale), little-endian) and a Uint8 wear file (per snapshot the rut
// grid [rows][bins] as depth / 0.38 * 255, then the bump grid as bump * 255).

export async function listEvents() {
  try {
    const r = await fetch("events/index.json", { cache: "no-store" });
    if (!r.ok) return [];
    const j = await r.json();
    return (j.events || j).map((e) => (typeof e === "string" ? { id: e } : e));
  } catch { return []; }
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
      const w = meta.wear, cells = w.rows * w.bins, snaps = Math.min(w.snaps || 1e9, Math.floor(wear.length / (2 * cells)));
      const list = [];
      for (let k = 0; k < snaps; k++) {
        const t = w.times ? w.times[k] : this.gateAt + k * (w.every || 60);
        list.push({ t, rut: wear.subarray(2 * k * cells, (2 * k + 1) * cells), bump: wear.subarray((2 * k + 1) * cells, (2 * k + 2) * cells) });
      }
      this.wear = { rows: w.rows, bins: w.bins, snaps: list };
    }
  }
  has(f) { return f in this.F; }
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
  const base = `events/${encodeURIComponent(id)}/`;
  const ev = await (await fetch(base + "event.json", { cache: "no-store" })).json();
  const motos = [];
  const parts = ev.motos.length * 2;
  let done = 0;
  for (const m of ev.motos) {
    const fb = await bin(base + m.file, (p) => onProgress((done + p) / parts));
    done++;
    let wb = null;
    if (m.wear && m.wear.file) { try { wb = new Uint8Array(await bin(base + m.wear.file)); } catch (e) { console.warn("wear", e); } }
    done++; onProgress(done / parts);
    motos.push(new Moto(m, int16LE(fb), wb, ev.riders.length));
  }
  return { ev, motos };
}
