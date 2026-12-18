"""Run a full outdoor motocross event (SPEC.md section 20) and write it for the viewer (section 3).

  python -I run_event.py                          # 24 entries: qualifying race (8 laps), top 11 -> main race (20 laps)
  python -I run_event.py --qual-laps 2 --main-laps 3 --id quick   # a short test event
  python -I run_event.py --entries 10 --grid 6    # smaller field (styles dealt round-robin)
  python -I run_event.py --solo tuned --laps 3    # one bot alone on the fresh track: lap times, crashes
  python -I run_event.py --weather storm          # clear | heat | rain | drying | storm | random (SPEC.md section 5)
  python -I run_event.py --track 7                # a generated outdoor national (seed 7); default: national

Run it at Idle priority (see SPEC house rules).

As a library (motocross/server.py, motocross/local.py): run(grid, out_dir, track=, weather=, ...) runs one event
for a given entry list. Each grid entry's "mod" is a bot: a house style module (wrapped in InProcBot) or a player's
sandboxed process (botproc.BotProc). The event's files go to out_dir; bots.json gets each player bot's errors and
printed lines (the server shows them to the bot's owner only).

Live (SPEC section 24): run(..., live=Live(dir)) paces the sim to the wall clock, appends frames to dir/<race>.bin as
they are made and keeps dir/state.json, header.json, doc.json up to date (see class Live and server.py).
"""
import argparse, collections, datetime, gc, importlib.util, json, os, random, shutil, sys, time

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "sim"))
import moto, track as trk  # noqa: E402
from weather import Weather  # noqa: E402

STYLES = ["basic", "careful", "steady", "tuned", "adaptive"]
COLORS = {"basic": ["#ff9f1a", "#ffb84d", "#ffd23f", "#e8890c"], "careful": ["#3ec1ff", "#7ee0ff", "#1f8fd6", "#a8ecff"],
          "steady": ["#4cd964", "#8be28f", "#2fae4a", "#b6f0b0"], "tuned": ["#ff2d55", "#ff6b81", "#d0103a", "#ff9aa9"],
          "adaptive": ["#c86bff", "#e0a8ff", "#9b3fe0", "#7b5cff"]}
CALLSIGNS = ["Ace", "Blaze", "Comet", "Dash", "Echo", "Flint", "Gale", "Hawk", "Iron", "Jet", "Kite", "Lynx",
             "Mako", "Nova", "Onyx", "Pike", "Quill", "Rook", "Sable", "Talon", "Umber", "Viper", "Wren", "Xeno",
             "Yarrow", "Zest", "Bolt", "Cinder", "Drift", "Ember", "Frost", "Grit", "Havoc", "Indigo", "Jolt",
             "Krait", "Loam", "Moss", "Nitro", "Orbit"]


def load_bot(name, tag):
    """Each rider gets its own copy of the module, like Pitwall's one process per bot."""
    path = os.path.join(HERE, "bots", name + ".py")
    spec = importlib.util.spec_from_file_location("bot_%s_%s" % (name, tag), path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class InProcBot:
    """A trusted bot module (the house styles) run inside this process, with the same two-stage drive() as
    botproc.BotProc so ParallelRace can run it next to player bots (stage 1 replays the last answer)."""

    def __init__(self, mod):
        self.mod, self.stage, self.last = mod, 0, {}

    def __getattr__(self, k):          # API, init, setup, gate_pick, __name__ ... come from the module
        return getattr(self.mod, k)

    def drive(self, state):
        if self.stage == 1:
            return self.last
        self.last = {}
        out = self.mod.drive(state)
        self.last = out if isinstance(out, dict) else {}
        return out


class ParallelRace(moto.Race):
    """moto.Race with player bots that think at the same time: each bot_tick runs twice. Pass 1 sends every player
    process its state (and replays every bot's last answer, which is what is applied already); pass 2 collects the
    answers. The states are the same in both passes (nothing moves in between), so the bots see exactly what the
    plain Race would show them; only the wall time changes. Used when two or more player bots are on track."""

    def bot_tick(self):
        bots = [r.bot for r in self.riders]
        live = sum(1 for b in bots if getattr(b, "proc", None) is not None and not getattr(b, "dead", True))
        if live < 2 or not all(hasattr(b, "stage") for b in bots):
            return super().bot_tick()
        try:
            for b in bots:
                b.stage = 1
            super().bot_tick()
            for b in bots:
                b.stage = 2
            super().bot_tick()
        finally:
            for b in bots:
                b.stage = 0


def call(mod, fn, *a, default=None):
    f = getattr(mod, fn, None)
    if f is None:
        return default
    try:
        return f(*a)
    except Exception as e:      # a broken hook falls back to the default, like a missing one
        print("   %s.%s failed: %r" % (mod.__name__, fn, e))
        return default


def gate_d(g):
    """Gate 0 is the inside of Turn 1 (a left: +d)."""
    return 19.5 - g


PATTERNS = ["solid", "stripes", "split", "chevron", "camo", "fade"]
GATES = 40                       # start gates 0..39 (gate_d)
AVG_SPEED = 26.0                 # m/s, only for estimating how long a race takes (weather clock, schedule)
GATE_AT_BATCH, GATE_AT_LIVE = 3.0, 10.0
WEAR_EVERY = 60.0


def est_minutes(track_length, laps):
    return laps * track_length / AVG_SPEED / 60.0


def _shade(hexcol, f):
    """#rrggbb scaled by f (<1 darker, >1 lighter)"""
    c = [max(0, min(255, int(int(hexcol[i:i + 2], 16) * f + (255 * (f - 1) if f > 1 else 0)))) for i in (1, 3, 5)]
    return "#%02x%02x%02x" % tuple(c)


def house_livery(i, style, color, number):
    """A generated livery for a house bot (players pick their own: server.py /api/livery)."""
    return dict(primary=color, secondary=_shade(color, 0.45), accent=["#ffffff", "#111111", "#f5f500"][(i + len(style)) % 3],
                number=number, plate=["#ffffff", "#f5f500", "#111111"][i % 3], pattern=PATTERNS[(i * 5 + len(style)) % len(PATTERNS)],
                kit_primary=_shade(color, 0.7), kit_secondary=["#ffffff", "#222222"][i % 2])


def make_grid(n, styles):
    riders = []
    used = set()
    for i in range(n):
        st = styles[i % len(styles)]
        name = "%s %s" % (CALLSIGNS[i % len(CALLSIGNS)], st.capitalize())
        while name in used:
            name += "+"
        used.add(name)
        number = [11, 7, 23, 4, 92, 15, 38, 51, 64, 77][i % 10] + 100 * (i // 10)
        color = COLORS[st][(i // len(styles)) % 4]
        riders.append(dict(name=name, bot=st, number=number, color=color, livery=house_livery(i, st, color, number)))
    return riders


def solo(args):
    track = trk.make_track(args.track)
    print("\n".join(track.describe()))
    course = moto.Course(track)
    course.wx = wx = Weather(args.weather, course.wn, course.NL, seed=args.seed, minutes=args.minutes)
    info = moto.track_info(track)
    mod = load_bot(args.solo, 1)
    call(mod, "init", info, dict(moto.PARAMS))
    st = call(mod, "setup", dict(phase="qualifying", name="Solo", track=info, params=moto.PARAMS,
                                 weather=wx.info("qualifying", 0.0, 60 * args.minutes)))
    r = moto.Rider("Solo " + args.solo, mod, "#fff", 1, 20, 0.0, st, args.solo)
    r.fresh_moto(1.0, wx.ambient)
    race = ParallelRace(course, [r], mode="qual", phase="qualifying", laps=args.laps, wear=False, record=False)
    t0 = time.time()
    race.run(max_t=args.laps * 400)
    print("%s [%s]: laps %s  best %.2f  crashes %d  sim %.0f s in %.1f s  tire %.3f fuel %.3f coolant %.1f C "
          "mud %.1f kg stamina %.2f%s %s" % (args.solo, wx.preset, r.lap_times, r.best_lap or 0, r.crashes, race.t,
                                            time.time() - t0, r.tire, r.fuel, r.coolant, r.mud, r.stamina,
                                            " DNF" if r.dnf else "", r.log))
    for e in race.events:
        print("  %7.1f %-6s %s" % (e["t"], e["kind"], e["text"]))


def pick_gates(entries, order, phase, extra):
    free = list(range(GATES))
    for pos, i in enumerate(order, 1):
        e = entries[i]
        ctx = dict(phase=phase, name=e["name"], position=pos, free=list(free),
                   gates=[dict(index=g, d=gate_d(g)) for g in free], turn1="left", **extra)
        g = call(e["mod"], "gate_pick", ctx)
        try:
            g = int(g)
        except (TypeError, ValueError):
            g = None
        if g not in free:
            g = free[0]
        free.remove(g)
        e["gate"] = g


# ====================================================================== running one race
def drive_race(race, max_t, after_done, pump=None, progress=None):
    """moto.Race.run() with a hook after every frame (the live loop appends the frame and paces to the wall clock)."""
    dt = 1.0 / moto.PHYS_HZ
    k = 0
    bot_every = moto.PHYS_HZ / moto.BOT_HZ
    frame_every = moto.PHYS_HZ // moto.FRAME_HZ
    wear_every = moto.PHYS_HZ // moto.WEAR_HZ
    next_bot = 0.0
    next_snap = race.gate_at
    race.bot_tick()
    while race.t < max_t:
        if k >= next_bot:
            race.bot_tick()
            next_bot += bot_every
        race.step(dt)
        k += 1
        if race.wear_on and k % wear_every == 0:
            race.wear_tick()
        if k % moto.PHYS_HZ == 0:
            race.weather_tick()
        if race.record and k % frame_every == 0:
            race.frame()
            if pump:
                pump(race)
        if race.wear_on and race.record and race.t >= next_snap:
            race.wear_snaps.append(race.c.snapshot_bytes())
            next_snap += race.wear_every
        race._clock_check()
        if k % (moto.PHYS_HZ * 60) == 0 and progress:
            progress(race)
        if all(r.finished is not None or r.dnf for r in race.riders):
            break
        if race.done_at is not None and race.t > race.done_at + after_done:
            break
    if race.wear_on and race.record:
        race.wear_snaps.append(race.c.snapshot_bytes())
    res = race.results()
    if pump:
        pump(race, final=True)
    return res


def run_race(course, entries, mid, laps, est_min, gate_at, log, live, make_meta):
    """One race of `laps` laps (first to finish them; the others finish when they next cross the line). Cap: the
    leader's laps + 2.5 minutes for the field (the rest are classified by laps and distance), and at most
    laps * 260 s + 4 minutes in all."""
    riders = []
    for e in entries:
        r = e["rider"]
        r.gate = e["gate"]
        r.reset(gate_d(e["gate"]))
        r.crashes, r.best_lap, r.lap_times, r.log = 0, None, [], []
        r.mem = {}
        r.yellows_hit = set()
        riders.append(r)
    race = ParallelRace(course, riders, mode="laps", phase=mid, laps=laps, clock=est_min * 60.0, gate_at=gate_at,
                        wear=True, record=True, wear_every=WEAR_EVERY, weather=course.wx)
    t0 = time.time()
    if live:
        live.begin_race(mid, race, lambda res, final: make_meta(mid, race, res, entries, final))

    def progress(rc):
        ldr = rc.order()[0]
        log("   %s t=%5.0f s  leader %s lap %d  wall %.0f s" % (mid, rc.t, ldr.name, ldr.lap + 1, time.time() - t0))
    res = drive_race(race, gate_at + laps * 260.0 + 240.0, 150.0, pump=live.pump if live else None, progress=progress)
    return race, res, time.time() - t0


def race_meta(out_dir, mid, race, res, entries, final=True, write=True):
    """The per-race block of event.json (as before: file, frames, fields, scale, events, results, wear ...). With
    write=True also writes <mid>.bin / <mid>_wear.bin (batch runs; the live loop appends them as it goes)."""
    if write:
        with open(os.path.join(out_dir, mid + ".bin"), "wb") as f:
            fr = race.frames
            if sys.byteorder != "little":
                fr.byteswap()
            fr.tofile(f)
        with open(os.path.join(out_dir, mid + "_wear.bin"), "wb") as f:
            for snap in race.wear_snaps:
                f.write(snap)
    return dict(id=mid, file=mid + ".bin", hz=moto.FRAME_HZ, frames=race.n_frames, riders=len(race.riders),
                rider_order=[r.name for r in race.riders], laps=race.laps, phase=race.phase, done=bool(final), finished=bool(final),
                fields=moto.FIELDS, scale=moto.SCALE, t0=round(1.0 / moto.FRAME_HZ, 3), gate_at=race.gate_at,
                clock_end=None, finish_lap=race.laps,
                gates={e["name"]: e["gate"] for e in entries}, events=list(race.events), results=res,
                wear=dict(file=mid + "_wear.bin", every=race.wear_every, t0=race.gate_at, rows=race.c.wn,
                          bins=race.c.NL, snaps=len(race.wear_snaps), rut_scale=255 / moto.RUT_MAX, bump_scale=255,
                          grids=["rut", "bump", "moisture"], moisture_scale=255))


write_moto = lambda out_dir, mid, race, res, entries: race_meta(out_dir, mid, race, res, entries, True, True)


# ====================================================================== the live recorder
class Live:
    """Real-time recorder of one event at a time (SPEC section 24), used by run(live=...) in the event's process.
    Everything lives in `dir` (the server's DATA_DIR/live); the HTTP server only reads these files:

      state.json   small, rewritten every ~0.5 s (atomic): GET /api/live
      header.json  static part of the event (track geometry, riders with livery ...), written once per event
      doc.json     dynamic part (races so far with events + live results, qualifying, setups ...), every ~2 s
      <race>.bin   Int16 frames, append-only, whole frames per write (race = "qualifying" | "main")
      <race>_wear.bin   wear snapshots (rut, bump, moisture grids), append-only

    pump() is called after every frame: it sleeps until the wall clock reaches the frame's time, then (every FLUSH
    frames) appends the new frames and updates the counters. The pacing drift is monitored: lag_s in state.json,
    a log line when the sim falls more than 2 s behind (it then runs unpaced until it has caught up)."""

    FLUSH = 5

    def __init__(self, directory, break_s=150.0, podium_s=180.0, log=print, nxt=None, speed=1.0, gate_at=GATE_AT_LIVE):
        self.dir = directory
        os.makedirs(directory, exist_ok=True)
        self.break_s, self.podium_s, self.log, self.speed, self.gate_at = break_s, podium_s, log, speed, gate_at
        old = self._load("state.json")
        self.st = dict(live=True, event=None, phase="idle", race=None, t=0.0, header=int(old.get("header", 0)), doc=0,
                       races={}, order=[], leader_lap=0, phase_started=time.time(), phase_ends_at=None, lag_s=0.0,
                       max_lag_s=0.0, next=nxt, speed=speed, pid=os.getpid())
        self.metas, self.extra, self.rec = {}, {}, None
        self.last_state = self.last_doc = 0.0
        self.last_warn = 0.0
        self.busy = self.last_t = None
        self.start_at = None             # wall time to start racing (the worker prepares first)

    # ------------------------------------------------------------ files
    def _load(self, name):
        try:
            with open(os.path.join(self.dir, name), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    def _save(self, name, obj):
        p = os.path.join(self.dir, name)
        tmp = "%s.%d.tmp" % (p, os.getpid())          # (the next event's worker may start while this one ends)
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(obj, f, separators=(",", ":"))
        os.replace(tmp, p)

    def write_state(self):
        if self.st.get("event") is None:
            return              # still waiting to start: the previous event's podium owns state.json until then
        if self._load("state.json").get("header", 0) > self.st["header"]:
            return                                   # the next event has taken over
        self.st["updated"] = time.time()
        self._save("state.json", self.st)
        self.last_state = time.time()

    def write_doc(self):
        motos = list(self.metas.values())
        rc = self.rec
        if rc and not rc["done"]:
            motos.append(rc["meta_fn"](rc["race"].results(), False))
        self.st["doc"] += 1
        self._save("doc.json", dict(self.extra, motos=motos, doc_version=self.st["doc"]))
        self.last_doc = time.time()

    # ------------------------------------------------------------ the event
    def begin_event(self, eid, header, expect_s=None):
        for fn in os.listdir(self.dir):
            if fn.endswith((".bin", ".json")) and fn != "state.json":
                try:
                    os.remove(os.path.join(self.dir, fn))
                except OSError:
                    pass
        self.metas, self.extra, self.rec = {}, {}, None
        self.st["header"] = max(self.st["header"], int(self._load("state.json").get("header", 0))) + 1
        self.st.update(event=eid, phase="qualifying", race="qualifying", t=0.0, races={}, order=[], leader_lap=0,
                       phase_started=time.time(), phase_ends_at=None, lag_s=0.0, max_lag_s=0.0, doc=0)
        self._save("header.json", dict(header, header_version=self.st["header"]))
        self.write_doc()
        self.write_state()

    def set_next_at(self, at):
        if self.st.get("next"):
            self.st["next"] = dict(self.st["next"], at=at, at_iso=datetime.datetime.fromtimestamp(
                at, datetime.timezone.utc).isoformat(timespec="seconds"), estimated=True)

    def set_next(self, nxt):
        self.st["next"] = nxt
        self.write_state()

    def set_extra(self, **kw):
        self.extra.update(kw)
        self.write_doc()

    def set_phase(self, phase, race=None, ends_at=None):
        self.st.update(phase=phase, race=race, phase_started=time.time(), phase_ends_at=ends_at)
        self.write_state()

    def wait_until(self, when):
        """Sleep (real time) until `when`, keeping state.json fresh."""
        while True:
            rem = when - time.time()
            if rem <= 0:
                break
            time.sleep(min(1.0, rem))
            self.write_state()

    # ------------------------------------------------------------ one race
    def begin_race(self, mid, race, meta_fn):
        stride = len(race.riders) * len(moto.FIELDS)
        fb = open(os.path.join(self.dir, mid + ".bin"), "wb")
        fw = open(os.path.join(self.dir, mid + "_wear.bin"), "wb")
        self.rec = dict(mid=mid, race=race, meta_fn=meta_fn, fb=fb, fw=fw, flushed=0, snaps=0, stride=stride, done=False,
                        wall0=time.time(), sim_busy=0.0, events=0)
        self.last_t = time.time()
        self.busy = 0.0
        self.st["races"][mid] = dict(frames=0, wear=0, hz=moto.FRAME_HZ, riders=len(race.riders), frame_bytes=stride * 2,
                                     wear_bytes=3 * race.c.wn * race.c.NL, gate_at=race.gate_at, laps=race.laps,
                                     wall0=self.rec["wall0"], done=False, events=0, t=0.0)
        self.st.update(phase="qualifying" if mid == "qualifying" else "main", race=mid, t=0.0, order=[],
                       phase_started=time.time(), phase_ends_at=None)
        self.write_doc()
        self.write_state()

    def pump(self, race, final=False):
        rec = self.rec
        if rec is None or rec["race"] is not race:
            return
        n = race.n_frames
        if not final and n - rec["flushed"] < self.FLUSH:
            return
        now = time.time()
        self.busy += now - self.last_t
        target = rec["wall0"] + race.t / self.speed
        lag = now - target
        if lag < 0:
            time.sleep(-lag)
            lag = 0.0
        self.st["lag_s"] = round(lag, 2)
        self.st["max_lag_s"] = round(max(self.st["max_lag_s"], lag), 2)
        if lag > 2.0 and now - self.last_warn > 20:
            self.log("   live: sim is %.1f s behind the wall clock (t=%.0f s, %s)" % (lag, race.t, rec["mid"]))
            self.last_warn = now
        if n > rec["flushed"]:
            if n and len(race.frames) != n * rec["stride"]:
                rec["stride"] = len(race.frames) // n          # (a frame carries more/less fields than moto.FIELDS)
                self.st["races"][rec["mid"]]["frame_bytes"] = rec["stride"] * 2
            chunk = race.frames[rec["flushed"] * rec["stride"]:n * rec["stride"]]
            if sys.byteorder != "little":
                chunk.byteswap()
            rec["fb"].write(chunk.tobytes())
            rec["fb"].flush()
            rec["flushed"] = n
        while rec["snaps"] < len(race.wear_snaps):
            snap = race.wear_snaps[rec["snaps"]]
            rec["fw"].write(snap)
            rec["snaps"] += 1
            self.st["races"][rec["mid"]]["wear_bytes"] = len(snap)
        rec["fw"].flush()
        s = self.st["races"][rec["mid"]]
        s.update(frames=rec["flushed"], wear=rec["snaps"], t=round(race.t, 2), events=len(race.events))
        self.st["t"] = round(race.t, 2)
        try:
            order = race.order()
            self.st["order"] = [r.name for r in order]
            self.st["leader_lap"] = order[0].lap if order else 0
        except Exception:
            pass
        self.write_state()
        if final or (time.time() - self.last_doc > 2.0):
            self.write_doc()
        self.last_t = time.time()

    def end_race(self, mid, race, meta):
        rec = self.rec
        self.pump(race, final=True)
        for k in ("fb", "fw"):
            rec[k].close()
        rec["done"] = True
        self.metas[mid] = meta
        s = self.st["races"][mid]
        s.update(done=True, frames=meta["frames"], wear=meta["wear"]["snaps"])
        wall = time.time() - rec["wall0"]
        self.log("   %s paced: %.0f s sim in %.0f s wall (compute %.0f s = %.1fx real time), max lag %.1f s"
                 % (mid, race.t, wall, self.busy, race.t / max(self.busy, 1e-6), self.st["max_lag_s"]))
        self.rec = None
        self.write_doc()
        self.write_state()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--entries", "--riders", dest="entries", type=int, default=24)    # everyone races the qualifying race
    ap.add_argument("--grid", type=int, default=11)                                    # the top ones race the main race
    ap.add_argument("--qual-laps", type=int, default=8)
    ap.add_argument("--main-laps", type=int, default=20)
    ap.add_argument("--minutes", type=float, default=30.0, help="legacy: only the weather clock of --solo")
    ap.add_argument("--id")
    ap.add_argument("--styles", default=",".join(STYLES))
    ap.add_argument("--solo")
    ap.add_argument("--laps", type=int, default=2, help="laps of --solo")
    ap.add_argument("--weather", default="clear")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--track", default="national")   # national | <int seed>: a generated outdoor national
    a = ap.parse_args()
    if a.solo:
        return solo(a)
    eid = a.id or datetime.datetime.now().strftime("%Y%m%d-%H%M")
    grid = make_grid(min(a.entries, GATES), a.styles.split(","))
    for i, g in enumerate(grid):
        g["mod"] = InProcBot(load_bot(g["bot"], i))
    run(grid, os.path.join(HERE, "viewer", "events", eid), track=a.track, weather=a.weather, seed=a.seed,
        qual_laps=a.qual_laps, main_laps=a.main_laps, n_grid=a.grid, eid=eid)


def run(grid, out_dir, track="national", weather="clear", seed=1, qual_laps=8, main_laps=20, n_grid=11, eid=None,
        echo=True, extra=None, live=None, on_done=None):
    """One event: grid = [{name, bot (style label), color, number, livery, mod (InProcBot | botproc.BotProc),
    owner?}]. Everyone races the qualifying race (qual_laps, random gates), the top n_grid race the main race
    (main_laps, gates picked in qualifying order). Writes event.json, qualifying.bin, main.bin, *_wear.bin, run.log
    and bots.json (player bots' logs) to out_dir. Returns the event dict (as written, without the track geometry).
    live: a Live recorder (real-time pacing, see above); on_done(ev, out_dir) runs when the files are written, before
    the podium break."""
    t_start = time.time()
    eid = eid or os.path.basename(os.path.normpath(out_dir))
    os.makedirs(out_dir, exist_ok=True)
    logf = open(os.path.join(out_dir, "run.log"), "w")

    def log(msg):
        if echo:
            print(msg, flush=True)
        logf.write(msg + "\n"); logf.flush()

    try:
        return _run(grid, out_dir, track, weather, seed, qual_laps, main_laps, n_grid, eid, log, t_start, extra or {},
                    live, on_done)
    finally:
        logf.close()
        for g in grid:
            m = g.get("mod")
            if getattr(type(m), "PLAYER", False):
                m.close()


def _result_row(x, e, qualified, qgate, mgate):
    return dict(name=e["name"], bot=e["bot"], order=x["pos"], laps=x["laps"], time=x["time"], gap=x["gap"],
                best_lap=x["best_lap"], crashes=x["crashes"], finished=x["finished"], dnf=x["dnf"],
                lap_times=x["lap_times"], gate=qgate, main_gate=mgate, qualified=qualified, setup=e["setup1"],
                color=e["color"], number=e["number"], livery=e.get("livery"),
                **({"owner": e["owner"]} if e.get("owner") else {}))


def _run(grid, out_dir, track_id, weather, seed, qual_laps, main_laps, n_grid, eid, log, t_start, extra, live, on_done):
    track = trk.make_track(track_id)
    course = moto.Course(track)
    q_est, m_est = est_minutes(track.length, qual_laps), est_minutes(track.length, main_laps)
    course.wx = wx = Weather(weather, course.wn, course.NL, seed=seed, minutes=m_est)
    info = moto.track_info(track)
    n_grid = max(1, min(n_grid, len(grid)))
    gate_at = live.gate_at if live else GATE_AT_BATCH
    gc.collect()
    gc.freeze()          # the course's ~10^6 look-ahead objects never die: keep the GC from rescanning them (long pauses)
    log("event %s: %d riders, qualifying race %d laps, top %d -> main race %d laps, track %.0f m, weather %s (%.0f C)" % (
        eid, len(grid), qual_laps, n_grid, main_laps, track.length, wx.preset, wx.ambient))
    for line in track.describe():
        log(line)
    entries = []
    for i, g in enumerate(grid):
        mod = g["mod"]
        if getattr(type(mod), "PLAYER", False):  # a player's process: it keeps a copy of the look-ahead rows
            mod.course = course
        call(mod, "init", info, dict(moto.PARAMS))
        e = dict(g)
        e["setup1"] = moto.clean_setup(call(mod, "setup", dict(
            phase="qualifying", name=g["name"], track=info, params=moto.PARAMS, minutes=q_est, laps=qual_laps,
            grid=n_grid, entries=len(grid), weather=wx.info("qualifying", 0.0, m_est * 60.0))))
        e["rider"] = moto.Rider(g["name"], mod, g["color"], g["number"], 20, 0.0, e["setup1"], g["bot"])
        entries.append(e)
    rider_rows = [dict(name=e["name"], bot=e["bot"], color=e["color"], number=e["number"], livery=e.get("livery"),
                       **({"owner": e["owner"]} if e.get("owner") else {})) for e in entries]
    created = datetime.datetime.now().isoformat(timespec="seconds")
    header = dict(id=eid, created=created, format="v6", track_id=str(track_id), track_name=track.name, seed=seed, **extra,
                  track=dict(track.geometry(every=0.5), outdoor=True), riders=rider_rows, qual_laps=qual_laps,
                  main_laps=main_laps, grid=n_grid, weather=wx.describe(), pit_lane=dict(course.pit_lane),
                  est_minutes=dict(qualifying=round(q_est, 1), main=round(m_est, 1)))
    if live:
        if live.start_at:
            live.wait_until(live.start_at)
        live.begin_event(eid, header)
        live.set_next_at(time.time() + gate_at + q_est * 60 + live.break_s + gate_at + m_est * 60 + live.podium_s)

    # ---------------- the qualifying race: everyone, random gate draw
    rng = random.Random(seed * 31 + 7)
    for e, g in zip(entries, rng.sample(range(GATES), len(entries))):
        e["gate"] = g
    for e in entries:
        e["rider"].fresh_moto(1.0, wx.ambient)
    meta = lambda mid, race, res, ents, final: race_meta(out_dir, mid, race, res, ents, final, write=False)
    raceq, resq, tookq = run_race(course, entries, "qualifying", qual_laps, q_est, gate_at, log, live, meta)
    metaq = race_meta(out_dir, "qualifying", raceq, resq, entries, True, write=live is None)
    if live:
        live.end_race("qualifying", raceq, metaq)
    report(log, "Qualifying race", raceq, resq, tookq)
    wear_q = course.summary()

    # ---------------- classification: not DNF and at least one lap first, then by result
    by_name = {e["name"]: e for e in entries}
    elig = [x for x in resq if not x["dnf"] and x["laps"] >= 1]
    chosen = [x["name"] for x in elig[:n_grid]]
    chosen += [x["name"] for x in resq if x["name"] not in chosen][:n_grid - len(chosen)]
    qual = [_result_row(x, by_name[x["name"]], x["name"] in chosen, by_name[x["name"]]["gate"], None) for x in resq]
    main_entries = [by_name[x["name"]] for x in resq if x["name"] in chosen]       # in qualifying order
    for row in qual:
        log("  Q%-2d %-18s %-8s laps %2d  %s  %s" % (row["order"], row["name"], row["bot"], row["laps"],
                                                   row["time"] if row["time"] is not None else "-",
                                                   "qualified" if row["qualified"] else "did not qualify"))
    setups_q = {e["name"]: e["setup1"] for e in entries}
    if live:
        live.set_extra(qualifying=qual, setups=dict(qualifying=setups_q))
        live.set_phase("break", "main", ends_at=time.time() + live.break_s)
    t_break = time.time()

    # ---------------- the break: results, the track is groomed and weathers, setups, gate pick
    course.groom(0.85, 0.6)
    wx.intermission(25.0, wx.rain_at("main", 0.0, m_est * 60.0))
    wear_after = course.summary()
    qlist = [dict(pos=x["pos"], name=x["name"], laps=x["laps"], time=x["time"], gap=x["gap"], best_lap=x["best_lap"],
                  crashes=x["crashes"], dnf=x["dnf"]) for x in resq]
    moisture = [[round(float(x), 3) for x in row] for row in wx.m]
    for e in main_entries:
        mine = next(x for x in resq if x["name"] == e["name"])
        ctx = dict(phase="main", name=e["name"], track=info, params=moto.PARAMS, minutes=m_est, laps=main_laps,
                   qualifying=qlist, moto1=qlist, qualified=chosen, me=dict(mine, setup=e["setup1"]), wear=wear_after,
                   weather=wx.info("main", 0.0, m_est * 60.0), moisture=moisture,
                   rut=[[round(x, 3) for x in row] for row in course.rut],
                   rough=[[round(x, 3) for x in row] for row in course.bump])
        st = call(e["mod"], "setup", ctx)
        e["setup2"] = moto.clean_setup(st) if st is not None else e["setup1"]
        depth = 1.0 - e["rider"].stamina_min           # how deep the qualifying race drained the tank
        e["rider"].apply_setup(e["setup2"])
        e["rider"].fresh_moto(1.0 - 0.15 * depth, wx.ambient)
    pick_gates(main_entries, list(range(len(main_entries))), "main",
               dict(qualifying=[x["name"] for x in resq], laps=main_laps))
    for row in qual:
        row["main_gate"] = by_name[row["name"]]["gate"] if row["qualified"] else None
    main_gate = {e["name"]: e["gate"] for e in main_entries}
    setups_m = {e["name"]: e["setup2"] for e in main_entries}
    if live:
        live.set_extra(qualifying=qual, setups=dict(qualifying=setups_q, main=setups_m),
                       main_grid=dict(order=[e["name"] for e in main_entries], gates=main_gate, laps=main_laps))
        live.wait_until(t_break + live.break_s)

    # ---------------- the main race
    raceM, resM, tookM = run_race(course, main_entries, "main", main_laps, m_est, gate_at, log, live, meta)
    metaM = race_meta(out_dir, "main", raceM, resM, main_entries, True, write=live is None)
    if live:
        live.end_race("main", raceM, metaM)
        live.set_phase("podium", None, ends_at=time.time() + live.podium_s)
    report(log, "Main race", raceM, resM, tookM)

    # ---------------- points: AMA scale by main-race position
    pos_q = {x["name"]: x["pos"] for x in resq}
    pos_m = {x["name"]: x["pos"] for x in resM}
    pts = lambda p: moto.AMA[p - 1] if p <= 20 else 0
    table = [dict(name=e["name"], bot=e["bot"], qualifying=pos_q[e["name"]], main=pos_m[e["name"]],
                  main_pts=pts(pos_m[e["name"]]), total=pts(pos_m[e["name"]]), gate=e["gate"],
                  **({"owner": e["owner"]} if e.get("owner") else {})) for e in main_entries]
    table.sort(key=lambda r: (r["main"], r["qualifying"]))
    for i, row in enumerate(table, 1):
        row["overall"] = i
    bots = [dict(e["mod"].report(), qualified=e["name"] in chosen) for e in entries
            if getattr(type(e["mod"]), "PLAYER", False)]
    ev = dict(header, qualifying=qual, setups=dict(qualifying=setups_q, main=setups_m),
              main_riders=[e["name"] for e in main_entries], motos=[metaq, metaM], points=table,
              wear_summary=dict(qualifying_end=wear_q, main_start=wear_after, main_end=course.summary()),
              sim_seconds=round(time.time() - t_start, 1),
              weather=dict(wx.describe(), rain_timeline=dict(qualifying=raceq.rain_timeline, main=raceM.rain_timeline)))
    if live:
        for mid in ("qualifying", "main"):
            for fn in (mid + ".bin", mid + "_wear.bin"):
                shutil.copyfile(os.path.join(live.dir, fn), os.path.join(out_dir, fn))
    with open(os.path.join(out_dir, "event.json"), "w") as f:
        json.dump(ev, f, separators=(",", ":"))
    with open(os.path.join(out_dir, "bots.json"), "w") as f:
        json.dump({"id": eid, "bots": bots}, f, separators=(",", ":"))
    log("\nOVERALL (main race, AMA points)")
    for row in table:
        log("  %2d %-18s %-8s Q%-2d main P%-2d  %2d pts" % (row["overall"], row["name"], row["bot"], row["qualifying"],
                                                          row["main"], row["total"]))
    by_style = collections.defaultdict(list)
    for row in table:
        by_style[row["bot"]].append(row["total"])
    log("points by style: " + ", ".join("%s %.1f" % (k, sum(v) / len(v)) for k, v in
                                        sorted(by_style.items(), key=lambda kv: -sum(kv[1]) / len(kv[1]))))
    log("event written to %s in %.0f s" % (out_dir, time.time() - t_start))
    ev.pop("track", None)
    ev["wall_seconds"] = round(time.time() - t_start, 1)
    for e in entries:                       # the bots are done (their logs are saved): free their processes now
        if getattr(type(e["mod"]), "PLAYER", False):
            e["mod"].close()
    if on_done:
        on_done(ev, out_dir)
    if live:
        live.write_state()
        live.wait_until(live.st["phase_ends_at"])
    return ev


def report(log, title, race, res, took):
    log("%s: %.0f s simulated in %.0f s wall, leader %d laps" % (title, race.t, took, res[0]["laps"]))
    for x in res:
        lt = [t for t in x["lap_times"][1:]] or x["lap_times"]
        avg = sum(lt) / len(lt) if lt else 0
        log("  P%-2d %-18s %-8s laps %2d  best %-7s avg %6.2f  crashes %2d  tire %.2f coolant %5.1f C lvl %.2f "
            "mud %4.1f kg stam %.2f (min %.2f) pen %2.0f%s %s" % (
                x["pos"], x["name"], x["bot"], x["laps"], x["best_lap"], avg, x["crashes"], x["tire"], x["coolant_c"],
                x["coolant_level"], x["mud_kg"], x["stamina"], x["stamina_min"], x["penalty_unserved"],
                " DNF" if x["dnf"] else "", x["errors"] or ""))
    why = collections.Counter((x["rider"].split(" ")[-1] if x["rider"] else "", x.get("why")) for x in race.events
                              if x["kind"] == "crash")
    log("  crashes by style/cause: " + ", ".join("%s %s x%d" % (k[0], k[1], n) for k, n in why.most_common(25)))
    kinds = collections.Counter(x["kind"] for x in race.events)
    log("  events: " + ", ".join("%s %d" % kv for kv in sorted(kinds.items())))


if __name__ == "__main__":
    main()
