"""Run a full outdoor motocross event (SPEC.md section 1) and write it for the viewer (section 3).

  python -I run_event.py                          # 24 entries qualify, the top 12 race two 30:00 + 2 motos -> viewer/events/<id>/
  python -I run_event.py --minutes 3 --id quick   # a short test event
  python -I run_event.py --riders 10 --minutes 5  # smaller grid (styles dealt round-robin)
  python -I run_event.py --solo tuned --laps 3    # one bot alone on the fresh track: lap times, crashes
  python -I run_event.py --weather storm          # clear | heat | rain | drying | storm | random (SPEC.md section 5)
  python -I run_event.py --track 7                # a generated outdoor national (seed 7); default: national

Run it at Idle priority (see SPEC house rules).

As a library (motocross/server.py, motocross/local.py): run(grid, out_dir, track=, weather=, ...) runs one event
for a given entry list. Each grid entry's "mod" is a bot: a house style module (wrapped in InProcBot) or a player's
sandboxed process (botproc.BotProc). The event's files go to out_dir; bots.json gets each player bot's errors and
printed lines (the server shows them to the bot's owner only).
"""
import argparse, collections, datetime, gc, importlib.util, json, os, sys, time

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


def make_grid(n, styles):
    riders = []
    used = set()
    for i in range(n):
        st = styles[i % len(styles)]
        name = "%s %s" % (CALLSIGNS[i % len(CALLSIGNS)], st.capitalize())
        while name in used:
            name += "+"
        used.add(name)
        riders.append(dict(name=name, bot=st, number=[11, 7, 23, 4, 92, 15, 38, 51, 64, 77][i % 10] + 100 * (i // 10),
                           color=COLORS[st][(i // len(styles)) % 4]))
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
    free = list(range(40))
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


def run_moto(course, entries, mid, phase, minutes, log):
    riders = []
    for e in entries:
        r = e["rider"]
        r.reset(gate_d(e["gate"]))
        r.gate, r.crashes, r.best_lap, r.lap_times, r.log = e["gate"], 0, None, [], []
        r.mem = {}
        r.yellows_hit = set()
        riders.append(r)
    race = ParallelRace(course, riders, mode="moto", phase=phase, clock=minutes * 60.0, extra_laps=2,
                     gate_at=3.0, wear=True, record=True, wear_every=60.0, weather=course.wx)
    t0 = time.time()

    def progress(rc):
        ldr = rc.order()[0]
        log("   %s t=%5.0f s  leader %s lap %d  wall %.0f s" % (mid, rc.t, ldr.name, ldr.lap + 1, time.time() - t0))
    res = race.run(max_t=minutes * 60 + 900, progress=progress)
    took = time.time() - t0
    return race, res, took


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--riders", "--entries", dest="riders", type=int, default=24)   # everyone qualifies
    ap.add_argument("--grid", type=int, default=12)                                   # the top ones race the motos
    ap.add_argument("--minutes", type=float, default=30.0)
    ap.add_argument("--id")
    ap.add_argument("--styles", default=",".join(STYLES))
    ap.add_argument("--solo")
    ap.add_argument("--laps", type=int, default=2)
    ap.add_argument("--weather", default="clear")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--track", default="national")   # national | <int seed>: a generated outdoor national
    a = ap.parse_args()
    if a.solo:
        return solo(a)
    eid = a.id or datetime.datetime.now().strftime("%Y%m%d-%H%M")
    grid = make_grid(a.riders, a.styles.split(","))
    for i, g in enumerate(grid):
        g["mod"] = InProcBot(load_bot(g["bot"], i))
    run(grid, os.path.join(HERE, "viewer", "events", eid), track=a.track, weather=a.weather, seed=a.seed,
        minutes=a.minutes, n_grid=a.grid, eid=eid)


def run(grid, out_dir, track="national", weather="clear", seed=1, minutes=30.0, n_grid=12, eid=None, echo=True,
        extra=None):
    """One event: grid = [{name, bot (style label), color, number, mod (InProcBot | botproc.BotProc), owner?}].
    Everyone qualifies, the top n_grid race the two motos. Writes event.json, moto*.bin, moto*_wear.bin, run.log and
    bots.json (player bots' logs) to out_dir. Returns the event dict (as written, without the track geometry)."""
    t_start = time.time()
    eid = eid or os.path.basename(os.path.normpath(out_dir))
    os.makedirs(out_dir, exist_ok=True)
    logf = open(os.path.join(out_dir, "run.log"), "w")

    def log(msg):
        if echo:
            print(msg, flush=True)
        logf.write(msg + "\n"); logf.flush()

    try:
        return _run(grid, out_dir, track, weather, seed, minutes, n_grid, eid, log, t_start, extra or {})
    finally:
        logf.close()
        for g in grid:
            m = g.get("mod")
            if getattr(type(m), "PLAYER", False):
                m.close()


def _run(grid, out_dir, track_id, weather, seed, minutes, n_grid, eid, log, t_start, extra):
    class A:          # the old argparse namespace, for the code below
        pass
    a = A()
    a.track, a.weather, a.seed, a.minutes, a.grid = track_id, weather, seed, minutes, n_grid
    track = trk.make_track(a.track)
    course = moto.Course(track)
    course.wx = wx = Weather(a.weather, course.wn, course.NL, seed=a.seed, minutes=a.minutes)
    info = moto.track_info(track)
    gc.collect()
    gc.freeze()          # the course's ~10^6 look-ahead objects never die: keep the GC from rescanning them (long pauses)
    log("event %s: %d riders, %.0f-minute motos, track %.0f m, weather %s (%.0f C)" % (
        eid, len(grid), a.minutes, track.length, wx.preset, wx.ambient))
    for line in track.describe():
        log(line)
    wx_ctx = lambda ph: wx.info(ph, 0.0, a.minutes * 60.0)
    entries = []
    for i, g in enumerate(grid):
        mod = g["mod"]
        if getattr(type(mod), "PLAYER", False):  # a player's process: it keeps a copy of the look-ahead rows
            mod.course = course
        call(mod, "init", info, dict(moto.PARAMS))
        e = dict(g)
        e["setup1"] = moto.clean_setup(call(mod, "setup", dict(phase="qualifying", name=g["name"], track=info,
                                                               params=moto.PARAMS, minutes=a.minutes,
                                                               weather=wx_ctx("moto1"))))
        e["rider"] = moto.Rider(g["name"], mod, g["color"], g["number"], 20, 0.0, e["setup1"], g["bot"])
        entries.append(e)

    # ---------------- qualifying: everyone alone on the fresh track (run together, invisible to each other)
    t0 = time.time()
    qriders = [e["rider"] for e in entries]
    for r in qriders:
        r.reset(0.0)
        r.fresh_moto(1.0, wx.ambient)
    q = ParallelRace(course, qriders, mode="qual", phase="qualifying", laps=2, gate_at=3.0, wear=False, record=False)
    q.run(max_t=900)
    order = sorted(range(len(entries)), key=lambda i: entries[i]["rider"].best_lap or 9e9)
    qual = []
    for pos, i in enumerate(order, 1):
        r = entries[i]["rider"]
        entries[i]["qual_pos"], entries[i]["best_lap_q"] = pos, r.best_lap
        entries[i]["qual_laps"], entries[i]["qual_crashes"] = list(r.lap_times), r.crashes
    log("qualifying done in %.0f s" % (time.time() - t0))
    everyone = entries
    entries = [everyone[i] for i in order[:a.grid]]          # the fastest qualifiers race the motos
    pick_gates(entries, list(range(len(entries))), "moto1",
               dict(qualifying=[dict(name=everyone[i]["name"], best_lap=everyone[i]["best_lap_q"]) for i in order]))
    for pos, i in enumerate(order, 1):
        e = everyone[i]
        made = pos <= a.grid
        qual.append(dict(name=e["name"], bot=e["bot"], best_lap=None if e["best_lap_q"] is None else round(e["best_lap_q"], 2),
                         laps=e["qual_laps"], crashes=e["qual_crashes"], order=pos, gate=e.get("gate") if made else None,
                         qualified=made, setup=e["setup1"], color=e["color"], number=e["number"]))
        log("  Q%-2d %-18s %-8s best %s  %s" % (pos, e["name"], e["bot"], qual[-1]["best_lap"],
                                                "gate %d" % e["gate"] if made else "did not qualify"))

    # ---------------- moto 1
    for e in entries:
        r = e["rider"]
        r.apply_setup(e["setup1"])
        r.fresh_moto(1.0, wx.ambient)
    motos = []
    race1, res1, took1 = run_moto(course, entries, "moto1", "moto1", a.minutes, log)
    motos.append(write_moto(out_dir, "moto1", race1, res1, entries))
    report(log, "Moto 1", race1, res1, took1)
    wear1 = course.summary()

    # ---------------- intermission
    course.groom(0.85, 0.6)
    wx.intermission(40.0, wx.rain_at("moto2", 0.0, a.minutes * 60.0))
    wear_after = course.summary()
    by_name = {r["name"]: r for r in res1}
    for e in entries:
        r = e["rider"]
        mine = by_name[e["name"]]
        ctx = dict(phase="moto2", name=e["name"], track=info, params=moto.PARAMS, minutes=a.minutes,
                   moto1=[dict(pos=x["pos"], name=x["name"], laps=x["laps"], best_lap=x["best_lap"], crashes=x["crashes"])
                          for x in res1],
                   me=dict(mine, setup=e["setup1"]), wear=wear_after, weather=wx_ctx("moto2"),
                   moisture=[[round(float(x), 3) for x in row] for row in wx.m],
                   rut=[[round(x, 3) for x in row] for row in course.rut],
                   rough=[[round(x, 3) for x in row] for row in course.bump])
        st = call(e["mod"], "setup", ctx)
        e["setup2"] = moto.clean_setup(st) if st is not None else e["setup1"]
        depth = 1.0 - r.stamina_min           # how deep Moto 1 drained the tank
        r.apply_setup(e["setup2"])
        r.fresh_moto(1.0 - 0.15 * depth, wx.ambient)
    order2 = [next(i for i, e in enumerate(entries) if e["name"] == x["name"]) for x in res1]
    pick_gates(entries, order2, "moto2", dict(moto1=[x["name"] for x in res1]))
    race2, res2, took2 = run_moto(course, entries, "moto2", "moto2", a.minutes, log)
    motos.append(write_moto(out_dir, "moto2", race2, res2, entries))
    report(log, "Moto 2", race2, res2, took2)

    # ---------------- points
    pos1 = {x["name"]: x["pos"] for x in res1}
    pos2 = {x["name"]: x["pos"] for x in res2}
    pts = lambda p: moto.AMA[p - 1] if p <= 20 else 0
    table = [dict(name=e["name"], bot=e["bot"], moto1=pos1[e["name"]], moto1_pts=pts(pos1[e["name"]]),
                  moto2=pos2[e["name"]], moto2_pts=pts(pos2[e["name"]])) for e in entries]
    for row in table:
        row["total"] = row["moto1_pts"] + row["moto2_pts"]
    table.sort(key=lambda r: (-r["total"], r["moto2"]))
    for i, row in enumerate(table, 1):
        row["overall"] = i

    ev = dict(id=eid, created=datetime.datetime.now().isoformat(timespec="seconds"),
              track_id=str(a.track), track_name=track.name, seed=a.seed, **extra,
              track=dict(track.geometry(every=0.5), outdoor=True),
              riders=[dict(name=e["name"], bot=e["bot"], color=e["color"], number=e["number"],
                          **({"owner": e["owner"]} if e.get("owner") else {})) for e in entries],
              qualifying=qual, setups=dict(moto1={e["name"]: e["setup1"] for e in entries},
                                           moto2={e["name"]: e["setup2"] for e in entries}),
              motos=motos, points=table, wear_summary=dict(moto1_end=wear1, moto2_start=wear_after, moto2_end=course.summary()),
              minutes=a.minutes, sim_seconds=round(time.time() - t_start, 1),
              weather=dict(wx.describe(), rain_timeline=dict(moto1=race1.rain_timeline, moto2=race2.rain_timeline)),
              pit_lane=dict(course.pit_lane))
    with open(os.path.join(out_dir, "event.json"), "w") as f:
        json.dump(ev, f, separators=(",", ":"))
    bots = [dict(e["mod"].report(), qualified=e.get("qual_pos", 99) <= a.grid) for e in everyone
            if getattr(type(e["mod"]), "PLAYER", False)]
    with open(os.path.join(out_dir, "bots.json"), "w") as f:
        json.dump({"id": eid, "bots": bots}, f, separators=(",", ":"))
    log("\nOVERALL")
    for row in table:
        log("  %2d %-18s %-8s %2d (%2d) + %2d (%2d) = %2d" % (row["overall"], row["name"], row["bot"], row["moto1"],
                                                              row["moto1_pts"], row["moto2"], row["moto2_pts"], row["total"]))
    by_style = collections.defaultdict(list)
    for row in table:
        by_style[row["bot"]].append(row["total"])
    log("points by style: " + ", ".join("%s %.1f" % (k, sum(v) / len(v)) for k, v in
                                        sorted(by_style.items(), key=lambda kv: -sum(kv[1]) / len(kv[1]))))
    log("event written to %s in %.0f s" % (out_dir, time.time() - t_start))
    ev.pop("track", None)
    ev["wall_seconds"] = round(time.time() - t_start, 1)
    return ev


def write_moto(out_dir, mid, race, res, entries):
    with open(os.path.join(out_dir, mid + ".bin"), "wb") as f:
        if sys.byteorder != "little":
            race.frames.byteswap()
        race.frames.tofile(f)
    with open(os.path.join(out_dir, mid + "_wear.bin"), "wb") as f:
        for snap in race.wear_snaps:
            f.write(snap)
    return dict(id=mid, file=mid + ".bin", hz=moto.FRAME_HZ, frames=race.n_frames, riders=len(race.riders),
                fields=moto.FIELDS, scale=moto.SCALE, t0=round(1.0 / moto.FRAME_HZ, 3), gate_at=race.gate_at,
                clock_end=round(race.gate_at + race.clock, 2), finish_lap=race.finish_lap,
                gates={e["name"]: e["gate"] for e in entries}, events=race.events, results=res,
                wear=dict(file=mid + "_wear.bin", every=race.wear_every, t0=race.gate_at, rows=race.c.wn,
                          bins=race.c.NL, snaps=len(race.wear_snaps), rut_scale=255 / moto.RUT_MAX, bump_scale=255,
                          grids=["rut", "bump", "moisture"], moisture_scale=255))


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
