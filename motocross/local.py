"""Test a motocross bot at home, exactly as the server runs it (its own sandboxed process), faster than real time:

    python -m motocross.local my_bot.py [--track N|national] [--weather clear|heat|rain|drying|storm|random]
                                        [--laps 2] [--qual-laps 3] [--main-laps 5] [--entries 12] [--solo] [--id NAME]

1. Solo: your bot alone on the fresh track for --laps laps: lap times, crashes, errors and printed lines.
2. Event (skipped with --solo): your bot + house bots (--entries in all): a qualifying race of --qual-laps laps for
   everyone, then the top 11 race the --main-laps main race (SPEC section 20), faster than real time.
   To watch races live in real time instead: python -m motocross.server --local --quick (motocross/deploy/INSTALL.md). The replay goes to motocross/viewer/events/<id>/, where the local viewer finds it:
   python -I motocross/tools/serve.py 8793, then http://127.0.0.1:8793/mx/?event=<id>
"""
import argparse
import datetime
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import run_event as RE          # noqa: E402
from botproc import BotProc     # noqa: E402

moto, trk, Weather = RE.moto, RE.trk, RE.Weather


def show_log(bot):
    rep = bot.report()
    if rep["errors"]:
        print("\n  errors (last %d):" % len(rep["errors"]))
        for e in rep["errors"]:
            print("   [%s t=%.1f%s] %s" % (e["phase"], e["t"], " x%d" % e["n"] if e["n"] > 1 else "",
                                         e["text"].rstrip().replace("\n", "\n      ")))
    if rep["output"]:
        print("\n  printed (last %d lines):" % len(rep["output"]))
        for o in rep["output"]:
            print("   [%s t=%.1f] %s" % (o["phase"], o["t"], o["text"]))
    print("\n  drive(): %s ms per tick on average (incl. the process hop), slowest %.1f ms, %d ticks coasted%s"
          % (rep["avg_ms"], rep["max_ms"], rep["coasted"], ", DISABLED" if rep["disabled"] else ""))


def solo(code, name, a):
    track = trk.make_track(a.track)
    course = moto.Course(track)
    course.wx = wx = Weather(a.weather, course.wn, course.NL, seed=a.seed, minutes=a.minutes)
    info = moto.track_info(track)
    print("%s: %.0f m, weather %s (%.0f C)" % (track.name, track.length, wx.preset, wx.ambient))
    bot = BotProc(name, code, owner=name, course=course)
    try:
        bot.init(info, dict(moto.PARAMS))
        st = moto.clean_setup(RE.call(bot, "setup", dict(phase="qualifying", name=name, track=info, params=moto.PARAMS,
                                                          minutes=a.minutes, weather=wx.info("qualifying", 0.0, 60 * a.minutes))))
        print("setup: %s" % st)
        r = moto.Rider(name, bot, "#fff", 1, 20, 0.0, st, "player")
        r.fresh_moto(1.0, wx.ambient)
        race = RE.ParallelRace(course, [r], mode="qual", phase="qualifying", laps=a.laps, wear=False, record=False)
        t0 = time.time()
        race.run(max_t=a.laps * 600)
        print("\nSOLO %d laps: %s  best %s  crashes %d%s  (%.0f s simulated in %.1f s)"
              % (a.laps, ["%.2f" % x for x in r.lap_times], "%.2f" % r.best_lap if r.best_lap else "-", r.crashes,
                 " DNF" if r.dnf else "", race.t, time.time() - t0))
        for e in race.events:
            if e["kind"] in ("crash", "dnf", "penalty", "steam", "pit_in", "pit_out"):
                print("  %7.1f %-8s %s" % (e["t"], e["kind"], e["text"]))
        show_log(bot)
    finally:
        bot.close()


def event(code, name, a):
    eid = a.id or "local-" + datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    out = os.path.join(HERE, "viewer", "events", eid)
    house = RE.make_grid(max(0, a.entries - 1), RE.STYLES)
    for i, g in enumerate(house):
        g["mod"] = RE.InProcBot(RE.load_bot(g["bot"], i))
    bot = BotProc(name, code, owner=name)
    grid = [dict(name=name, bot="player", owner=name, color="#ffffff", number=1, mod=bot,
                 livery=dict(primary="#ffffff", secondary="#222222", accent="#ff2d55", number=1, plate="#ffffff",
                             pattern="stripes", kit_primary="#ffffff", kit_secondary="#222222"))] + house
    print("\nEVENT %s: you + %d house bots, qualifying race %d laps, main race %d laps" % (
        eid, len(house), a.qual_laps, a.main_laps))
    ev = RE.run(grid, out, track=a.track, weather=a.weather, seed=a.seed, qual_laps=a.qual_laps,
                main_laps=a.main_laps, n_grid=min(11, a.entries), eid=eid, echo=a.verbose)
    q = next(x for x in ev["qualifying"] if x["name"] == name)
    print("qualifying race: P%d of %d, %d laps, best lap %s%s" % (q["order"], len(ev["qualifying"]), q["laps"], q["best_lap"],
                                                                 "" if q["qualified"] else " (did not make the main race)"))
    for mo in ev["motos"]:
        x = next((x for x in mo["results"] if x["name"] == name), None)
        if x:
            print("%s race: P%d  laps %d  best %s  crashes %d%s" % (mo["id"], x["pos"], x["laps"], x["best_lap"],
                                                                   x["crashes"], " DNF" if x["dnf"] else ""))
    print("main race result (AMA points):")
    for row in ev["points"]:
        print("  %2d %-18s %-8s Q%-2d main P%-2d = %2d%s" % (row["overall"], row["name"], row["bot"], row["qualifying"],
                                                          row["main"], row["total"], "   <- you" if row["name"] == name else ""))
    show_log(bot)
    print("\nreplay: %s  (%.0f s)\n  python -I motocross/tools/serve.py 8793   ->  http://127.0.0.1:8793/mx/?event=%s"
          % (out, ev["wall_seconds"], eid))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("script")
    ap.add_argument("--track", default="national", help="national or a seed (the server uses random seeds)")
    ap.add_argument("--weather", default="clear")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--laps", type=int, default=2)
    ap.add_argument("--minutes", type=float, default=4.0, help="weather clock of the solo laps")
    ap.add_argument("--qual-laps", type=int, default=3)
    ap.add_argument("--main-laps", type=int, default=5)
    ap.add_argument("--entries", type=int, default=12)
    ap.add_argument("--solo", action="store_true", help="solo laps only, no event")
    ap.add_argument("--id")
    ap.add_argument("--verbose", "-v", action="store_true")
    a = ap.parse_args(argv)
    with open(a.script, encoding="utf-8") as f:
        code = f.read()
    name = "you"
    solo(code, name, a)
    if not a.solo:
        event(code, name, a)


if __name__ == "__main__":
    main()
