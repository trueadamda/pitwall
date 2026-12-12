"""Run a supercross race between bot files and write a replay for the viewer.

  python -I run_race.py                       # 6 riders: 2 x basic, careful, tuned; 4 laps -> viewer/replays/race.json
  python -I run_race.py --solo tuned --laps 3 # one bot alone, prints lap times and crashes
"""
import argparse, collections, importlib.util, json, os, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "sim"))
import moto, track as trk  # noqa: E402

COLORS = {"basic": ["#ff9f1a", "#ffd23f"], "careful": ["#3ec1ff", "#7ee0ff"], "tuned": ["#ff2d55", "#c86bff"]}


def load_bot(name, tag):
    """Each rider gets its own copy of the module, like Pitwall's one process per bot."""
    path = os.path.join(HERE, "bots", name + ".py")
    spec = importlib.util.spec_from_file_location("bot_%s_%s" % (name, tag), path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--solo")
    ap.add_argument("--laps", type=int, default=4)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--out", default=os.path.join(HERE, "viewer", "replays", "race.json"))
    ap.add_argument("--riders", default="tuned,careful,basic,tuned,careful,basic")
    a = ap.parse_args()
    track = trk.Track()
    names = [a.solo] if a.solo else a.riders.split(",")
    count = collections.Counter()
    entries = []
    for nm in names:
        count[nm] += 1
        entries.append(("%s#%d" % (nm, count[nm]), load_bot(nm, count[nm]), COLORS.get(nm, ["#fff", "#ccc"])[(count[nm] - 1) % 2]))
    race = moto.Race(track, entries, laps=a.laps, seed=a.seed)
    t0 = time.time()
    results = race.run()
    took = time.time() - t0
    crashes = collections.Counter((e["rider"], e["text"]) for e in race.events if e["kind"] == "crash")
    print("sim %.1f s of racing in %.1f s" % (race.t, took))
    for r in results:
        print("P%d %-10s finished %-7s laps %d best %-6s crashes %d %s" % (
            r["pos"], r["name"], r["finished"], r["laps"], r["best_lap"], r["crashes"], r["errors"] or ""))
    for (who, why), n in sorted(crashes.items()):
        print("   crash  %-10s %-24s x%d" % (who, why, n))
    sc = collections.Counter(e["rider"] for e in race.events if e["kind"] == "scrub")
    if sc:
        print("   scrubs", dict(sc))
    if not a.solo:
        os.makedirs(os.path.dirname(a.out), exist_ok=True)
        rep = dict(track=track.geometry(every=0.5), riders=[dict(name=r.name, color=r.color, bot=r.name.split("#")[0]) for r in race.riders],
                   frame_hz=20, laps=a.laps, gate_at=race.gate_at, frames=race.frames, events=race.events, results=results,
                   fields=["x", "y", "z", "s", "d", "pitch", "lean", "v", "air", "down", "lap", "throttle", "brake", "psi"],
                   berm=dict(width=trk.BERM_W, bank=trk.BERM_BANK))
        with open(a.out, "w") as f:
            json.dump(rep, f, separators=(",", ":"))
        print("replay:", a.out, "%.1f MB" % (os.path.getsize(a.out) / 1e6))


if __name__ == "__main__":
    main()
