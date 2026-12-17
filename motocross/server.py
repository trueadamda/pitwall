"""The motocross server (SPEC.md sections 18, 20, 24): live outdoor nationals with player bots. Its own app, like the
rally: its own process and service, its own data dir and site (motocross/viewer/). Players keep their Grand Prix
account: the site logs in against the main server, and this server checks each Bearer token with the main
server's GET /api/me (PITWALL_MAIN_API). `--local` needs no main server (dev login "dev").

* One script per player at DATA_DIR/bots/<user>.py (POST /api/bot), picked up at the start of each event.
* Events run back to back, LIVE (sim time = wall time, like the rally): qualifying race (PITWALL_MX_QUAL_LAPS, 8 laps,
  everyone, random gates) -> break (PITWALL_MX_BREAK s: results, gate pick) -> main race (PITWALL_MX_MAIN_LAPS, 20
  laps, the top PITWALL_MX_GRID=11 in qualifying order) -> podium (PITWALL_MX_PODIUM s) -> the next event on a new
  track seed and weather (drawn ahead: GET /api/events -> "next"). 24 entries (PITWALL_MX_ENTRIES): players + house bots.
* Each event runs in its own worker process (`server.py --live-event spec.json`, started ~1 minute before the
  previous podium ends so the track and the bots are ready), which hosts each player's script in its own sandboxed
  process (motocross/botproc.py) and writes DATA_DIR/live/ while racing (state.json, header.json, doc.json,
  <race>.bin appended per frame batch). A finished event becomes a replay in DATA_DIR/events/<id>/ (event.json
  "v6", qualifying.bin, main.bin, wear files, bots.json: each player bot's errors and printed lines, owner only).
* Season standings (AMA points by main-race position) in DATA_DIR/standings.json.

HTTP API (CORS open; /mx/api/<x> is an alias of /api/<x>):
  GET  /api/health  /api/events  /api/events/<id>/<file>  /api/standings  /api/template  /api/params
  live: GET /api/live  /api/live/event[?light=1]  /api/live/frames?race=&from=  /api/live/wear?race=&from=
  with a token:  GET /api/my   POST /api/bot {code}   POST /api/stop   POST /api/test {code?}
                 GET/POST /api/livery
  admins:        GET /api/admin   POST /api/admin/run (end the current event now, the next one starts)
  --local also:  POST /api/login /api/signup, GET /api/me (a "dev" account, admin)

Run it:  python -m motocross.server [--local [--quick]]   (HOST=127.0.0.1 PORT=18768, data in ./data/motocross,
                                                           PITWALL_MAIN_API=http://127.0.0.1:8765)
"""
import gzip
import hashlib
import json
import os
import random
import re
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

LOCAL = "--local" in sys.argv or os.environ.get("PITWALL_MX_LOCAL") == "1"
if LOCAL:                       # your own machine: dev login, own data dir, shorter breaks (all overridable by env)
    os.environ["PITWALL_MX_LOCAL"] = "1"
    os.environ.setdefault("PITWALL_DATA", os.path.join(ROOT, "data", "motocross-local"))
    os.environ.setdefault("PITWALL_MX_BREAK", "45")
    os.environ.setdefault("PITWALL_MX_PODIUM", "45")
    if "--quick" in sys.argv:
        for k, v in (("PITWALL_MX_QUAL_LAPS", "2"), ("PITWALL_MX_MAIN_LAPS", "3"), ("PITWALL_MX_BREAK", "20"),
                     ("PITWALL_MX_PODIUM", "20")):
            os.environ.setdefault(k, v)
DATA_DIR = os.path.abspath(os.environ.get("PITWALL_DATA") or os.path.join(ROOT, "data", "motocross"))
MAIN_DATA = os.environ.get("PITWALL_MAIN_DATA") or os.path.dirname(DATA_DIR)
BOTS = os.path.join(DATA_DIR, "bots")
OFF = os.path.join(DATA_DIR, "withdrawn")
EVENTS = os.path.join(DATA_DIR, "events")
TESTS = os.path.join(DATA_DIR, "tests")
JOBS = os.path.join(DATA_DIR, "jobs")
LIVE = os.path.join(DATA_DIR, "live")
LIVERY = os.path.join(DATA_DIR, "livery")
STANDINGS = os.path.join(DATA_DIR, "standings.json")
INDEX = os.path.join(DATA_DIR, "events.json")
NEXT = os.path.join(DATA_DIR, "next.json")
PORT = int(os.environ.get("PORT", "18768"))
MAIN_API = (os.environ.get("PITWALL_MAIN_API") or "http://127.0.0.1:8765").rstrip("/")
QUAL_LAPS = max(1, int(os.environ.get("PITWALL_MX_QUAL_LAPS", "8")))
MAIN_LAPS = max(1, int(os.environ.get("PITWALL_MX_MAIN_LAPS", "20")))
BREAK_S = max(5.0, float(os.environ.get("PITWALL_MX_BREAK", "150")))       # qualifying -> main
PODIUM_S = max(5.0, float(os.environ.get("PITWALL_MX_PODIUM", "180")))     # main -> next event
PREP_LEAD = 60.0                          # the next event's worker starts this long before the podium ends
ENTRIES = min(40, int(os.environ.get("PITWALL_MX_ENTRIES", "24")))
GRID = int(os.environ.get("PITWALL_MX_GRID", "11"))
MINUTES = 30.0                            # weather clock handed to bots' tests (not used for the live races)
KEEP = int(os.environ.get("PITWALL_MX_KEEP", "144"))                 # events kept on disk (~15 MB each)
TEST_EVERY = float(os.environ.get("PITWALL_MX_TEST_EVERY", "60"))    # seconds between one player's tests
TEST_MAX_S = 240.0                                                   # wall limit of one test
TEST_ADMIN = os.environ.get("PITWALL_MX_TEST_ADMIN") == "1"          # loopback requests are admin (local testing only)
SEASON = os.environ.get("PITWALL_MX_SEASON", "1")
TEMPLATE = os.path.join(ROOT, "examples", "mx_bot.py")
NAME_RE = re.compile(r"^[a-z0-9_\-]{1,32}$")
ID_RE = re.compile(r"^[A-Za-z0-9_\-]{1,64}$")
FILE_RE = re.compile(r"^(event\.json|bots\.json|(qualifying|main|moto[12])(_wear)?\.bin)$")
MAX_CODE = 200_000
WEATHER = [("clear", 50), ("heat", 14), ("drying", 14), ("rain", 12), ("storm", 10)]
AMA = [25, 22, 20, 18, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
PLAYER_COLORS = ["#ffffff", "#f5f500", "#00e5ff", "#ff5ef7", "#b2ff59", "#ff8a65", "#82b1ff", "#ffd180", "#a7ffeb",
                 "#ea80fc", "#ccff90", "#ff80ab", "#80d8ff", "#ffe57f", "#cfd8dc", "#f4ff81"]

PATTERNS = ["solid", "stripes", "split", "chevron", "camo", "fade"]
HEX_RE = re.compile(r"^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$")
STATE = {"running": None, "started": None, "proc": None, "last_error": None}
LOCK = threading.RLock()


# ---------------------------------------------------------------- small file helpers
def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, separators=(",", ":"))
    os.replace(tmp, path)


def now_iso(t=None):
    return datetime.fromtimestamp(t or time.time(), timezone.utc).isoformat(timespec="seconds")


def player_look(user):
    h = int(hashlib.sha256(user.encode()).hexdigest(), 16)
    return PLAYER_COLORS[h % len(PLAYER_COLORS)], 2 + h // 97 % 997


# ---------------------------------------------------------------- the live loop (supervisor)
def draw_next():
    rng = random.Random()
    w = rng.choices([w for w, _ in WEATHER], [p for _, p in WEATHER])[0]
    return {"track": str(rng.randint(1, 99999)), "weather": w, "seed": rng.randint(1, 10 ** 6)}


def next_event():
    """the upcoming event's draw (kept in next.json, so /api/test rides the same track)"""
    with LOCK:
        nx = load_json(NEXT, None)
        if not isinstance(nx, dict) or "track" not in nx:
            nx = draw_next()
            save_json(NEXT, nx)
        return nx


def take_next():
    """the draw of the event that starts now; the one after it is drawn (and shown on the site) at once"""
    with LOCK:
        nx = next_event()
        save_json(NEXT, draw_next())
        return nx


def live_state():
    st = load_json(os.path.join(LIVE, "state.json"), None)
    return st if isinstance(st, dict) else None


def entered():
    try:
        return sorted(fn[:-3] for fn in os.listdir(BOTS) if fn.endswith(".py") and NAME_RE.match(fn[:-3]))
    except OSError:
        return []


def spawn_event(start_at):
    """start the worker of the next event; it prepares (track, bots) and starts racing at start_at"""
    nx = take_next()
    eid = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    players = []
    for user in entered():
        try:
            with open(os.path.join(BOTS, user + ".py"), encoding="utf-8") as f:
                code = f.read()
        except OSError:
            continue
        if len(code) <= MAX_CODE:
            players.append({"user": user, "code": code})
    spec = {"id": eid, "out": os.path.join(EVENTS, eid), "track": nx["track"], "weather": nx["weather"],
            "seed": nx["seed"], "qual_laps": QUAL_LAPS, "main_laps": MAIN_LAPS,
            "entries": ENTRIES, "grid": GRID, "players": players, "start_at": start_at, "next": next_event()}
    os.makedirs(JOBS, exist_ok=True)
    sp = os.path.join(JOBS, eid + ".json")
    save_json(sp, spec)
    logf = open(os.path.join(JOBS, eid + ".log"), "w")
    p = subprocess.Popen([sys.executable, "-u", os.path.abspath(__file__), "--live-event", sp], stdout=logf,
                         stderr=subprocess.STDOUT, cwd=ROOT, env=dict(os.environ, OPENBLAS_NUM_THREADS="1"))
    logf.close()
    print("mx: event %s worker started (pid %d): %d players, track %s, %s, %d+%d laps, racing at %s" % (
        eid, p.pid, len(players), nx["track"], nx["weather"], spec["qual_laps"], spec["main_laps"],
        now_iso(start_at)), flush=True)
    return eid, p


def supervisor():
    """Events back to back: when the running one reaches its podium, the next worker is started so that it is ready
    when the podium ends. A crashed worker is replaced after a few seconds."""
    cur = spawn_event(time.time())
    prepped = None
    while True:
        try:
            eid, p = cur
            STATE.update(running=eid, proc=p, started=time.time())
            while p.poll() is None:
                st = live_state()
                if (prepped is None and st and st.get("event") == eid and st.get("phase") == "podium"
                        and (st.get("phase_ends_at") or 0) - time.time() <= PREP_LEAD):
                    prepped = spawn_event(max(time.time(), st["phase_ends_at"]))
                time.sleep(1.0)
            rc = p.returncode
            if rc != 0 and not STATE.get("admin_skip"):
                STATE["last_error"] = "event %s worker failed (exit %s): see %s" % (eid, rc, os.path.join(JOBS, eid + ".log"))
                print("mx: " + STATE["last_error"], flush=True)
                shutil.rmtree(os.path.join(EVENTS, eid + ".tmp"), ignore_errors=True)
                time.sleep(5.0)
            STATE["admin_skip"] = False
            try:
                os.remove(os.path.join(JOBS, eid + ".json"))
            except OSError:
                pass
            cur, prepped = (prepped or spawn_event(time.time())), None
        except Exception:
            traceback.print_exc()
            time.sleep(5.0)
            cur, prepped = spawn_event(time.time()), None


# ---------------------------------------------------------------- after an event
def add_to_index(summ):
    with LOCK:
        idx = load_json(INDEX, {"events": []})
        idx["events"] = [e for e in idx["events"] if e.get("id") != summ["id"]]
        idx["events"].insert(0, {k: summ.get(k) for k in ("id", "created", "track", "track_id", "weather", "winner",
                                                          "riders", "players", "qual_laps", "main_laps", "wall_seconds")})
        save_json(INDEX, idx)


def add_to_standings(summ):
    with LOCK:
        st = load_json(STANDINGS, {})
        if st.get("season") != SEASON:
            st = {"season": SEASON, "events": 0, "riders": {}}
        st["events"] = st.get("events", 0) + 1
        st["updated"] = now_iso()
        st["last_event"] = summ["id"]
        rows = st["riders"]
        for r in summ["standings_rows"]:
            key = r["owner"] or r["name"]
            row = rows.setdefault(key, {"name": r["owner"] or r["name"], "owner": r["owner"], "house": not r["owner"],
                                        "bot": r["bot"], "points": 0, "events": 0, "motos": 0, "moto_wins": 0,
                                        "overall_wins": 0, "podiums": 0, "best": None})
            row["events"] += 1
            row["points"] += r["points"]
            row["motos"] += r["motos"]
            row["moto_wins"] += r["moto_wins"]
            if r.get("overall") == 1:
                row["overall_wins"] += 1
            if r.get("overall") and r["overall"] <= 3:
                row["podiums"] += 1
            if r.get("overall") and (row["best"] is None or r["overall"] < row["best"]):
                row["best"] = r["overall"]
            row["last"] = {"event": summ["id"], "overall": r.get("overall"), "points": r["points"]}
        save_json(STANDINGS, st)


def standings():
    st = load_json(STANDINGS, {"season": SEASON, "events": 0, "riders": {}})
    table = sorted(st.get("riders", {}).values(), key=lambda r: (-r["points"], -r["overall_wins"], r["name"]))
    for i, r in enumerate(table, 1):
        r["pos"] = i
    return {"season": st.get("season", SEASON), "events": st.get("events", 0), "updated": st.get("updated"),
            "points": "AMA by main-race position: " + ", ".join(map(str, AMA)), "riders": table}


def prune():
    idx = load_json(INDEX, {"events": []})
    keep = {e["id"] for e in idx["events"][:KEEP]}
    for eid in os.listdir(EVENTS) if os.path.isdir(EVENTS) else []:
        if ID_RE.match(eid) and eid not in keep and os.path.isdir(os.path.join(EVENTS, eid)) and not eid.endswith(".tmp"):
            shutil.rmtree(os.path.join(EVENTS, eid), ignore_errors=True)
    if len(idx["events"]) > KEEP:
        idx["events"] = idx["events"][:KEEP]
        save_json(INDEX, idx)
    now = time.time()                                   # test replays: a day
    for tid in os.listdir(TESTS) if os.path.isdir(TESTS) else []:
        p = os.path.join(TESTS, tid)
        if now - os.path.getmtime(p) > 86400:
            shutil.rmtree(p, ignore_errors=True)


# ---------------------------------------------------------------- livery (SPEC section 24)
def default_livery(user, number=None):
    color, num = player_look(user)
    dark = "#%02x%02x%02x" % tuple(int(int(color[i:i + 2], 16) * 0.4) for i in (1, 3, 5))
    return {"primary": color, "secondary": dark, "accent": "#111111", "number": number or num, "plate": "#ffffff",
            "pattern": "solid", "kit_primary": color, "kit_secondary": "#222222"}


def load_livery(user):
    liv = load_json(os.path.join(LIVERY, user + ".json"), None)
    return liv if isinstance(liv, dict) else None


def taken_numbers(exclude=None):
    out = {}
    try:
        names = os.listdir(LIVERY)
    except OSError:
        return out
    for fn in names:
        if fn.endswith(".json") and fn[:-5] != exclude:
            liv = load_json(os.path.join(LIVERY, fn), {})
            if isinstance(liv.get("number"), int):
                out[liv["number"]] = fn[:-5]
    return out


LIVERY_COLORS = ("primary", "secondary", "accent", "plate", "kit_primary", "kit_secondary")


def check_livery(data, user):
    """-> (livery, None) or (None, error). Strict: only known keys, #rgb/#rrggbb colours, number 1..999 (an int),
    a known pattern; missing keys keep the current value (or the default)."""
    allowed = set(LIVERY_COLORS) | {"number", "pattern"}
    extra = sorted(set(data) - allowed)
    if extra:
        return None, "unknown field(s): %s" % ", ".join(str(x) for x in extra[:5])
    liv = dict(load_livery(user) or default_livery(user))
    for k in LIVERY_COLORS:
        if k in data:
            v = data[k]
            if not isinstance(v, str) or not HEX_RE.match(v):
                return None, "%s must be a hex colour like #ff8800" % k
            if len(v) == 4:
                v = "#" + "".join(c * 2 for c in v[1:])
            liv[k] = v.lower()
    if "number" in data:
        n = data["number"]
        if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= 999:
            return None, "number must be a whole number from 1 to 999"
        liv["number"] = n
    if "pattern" in data:
        if data["pattern"] not in PATTERNS:
            return None, "pattern must be one of: " + ", ".join(PATTERNS)
        liv["pattern"] = data["pattern"]
    return {k: liv[k] for k in sorted(allowed)}, None


def livery_view(user):
    saved = load_livery(user)
    return {"user": user, "saved": saved is not None, "livery": saved or default_livery(user), "patterns": PATTERNS,
            "taken": sorted(taken_numbers(user))}


# ---------------------------------------------------------------- the worker (a separate process per event / test)
def _grid(players, n_entries):
    import run_event as RE
    from botproc import BotProc
    n_entries = min(n_entries, 40)
    if len(players) > n_entries:
        random.shuffle(players)
        players = players[:n_entries]
    saved = {p["user"]: load_livery(p["user"]) for p in players}
    used = {l["number"] for l in saved.values() if l}
    grid = []
    for p in players:
        liv = saved[p["user"]]
        if liv is None:                      # no livery yet: the generated one, with a number nobody has
            liv = default_livery(p["user"])
            while liv["number"] in used:
                liv["number"] = liv["number"] % 999 + 1
            used.add(liv["number"])
        grid.append(dict(name=p["user"], bot="player", owner=p["user"], color=liv["primary"], number=liv["number"],
                         livery=liv, mod=BotProc(p["user"], p["code"], owner=p["user"], data_dir=MAIN_DATA)))
    house = RE.make_grid(max(0, n_entries - len(players)), RE.STYLES)
    for i, g in enumerate(house):
        while g["number"] in used:
            g["number"] = g["number"] % 999 + 1
        used.add(g["number"])
        g["livery"]["number"] = g["number"]
        g["mod"] = RE.InProcBot(RE.load_bot(g["bot"], i))
    return grid + house


def _track_ok(track):
    """the track id to use: the drawn seed, else the next few seeds (some seeds have no layout), else the national"""
    import track as trk_mod  # noqa: F401  (sim/track.py, on the path once run_event is imported)
    cands = [str(track)]
    if str(track).isdigit():
        cands += [str(int(track) + k) for k in range(1, 6)]
    for c in cands + ["national"]:
        try:
            trk_mod.make_track(c)
            return c
        except Exception:
            traceback.print_exc()
    return "national"


def job_live_event(spec_path):
    """one event, live: prepare (track, bots), wait for start_at, race in real time, save the replay, podium."""
    import run_event as RE
    spec = load_json(spec_path, None)
    try:
        os.remove(spec_path)                # it holds players' code
    except OSError:
        pass
    signal.signal(signal.SIGTERM, lambda *a: sys.exit(1))      # run()'s finally closes the bots' processes
    out, eid = spec["out"], spec["id"]
    tmp = out + ".tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    track = _track_ok(spec["track"])
    grid = _grid(spec["players"], spec["entries"])
    owners = {g["name"]: g.get("owner") for g in grid}
    nx = spec.get("next") or {}
    live = RE.Live(LIVE, break_s=BREAK_S, podium_s=PODIUM_S, log=lambda m: print(m, flush=True),
                   nxt={k: nx.get(k) for k in ("track", "weather", "seed", "qual_laps", "main_laps")})
    live.start_at = spec.get("start_at")

    def done(ev, out_dir):                  # the replay is complete: gzip, index, standings (the podium follows)
        for mid in ("qualifying", "main", "qualifying_wear", "main_wear"):     # replays are stored gzipped (~3x smaller)
            p = os.path.join(out_dir, mid + ".bin")
            if os.path.exists(p):
                with open(p, "rb") as f, gzip.open(p + ".gz", "wb", 6) as g:
                    shutil.copyfileobj(f, g)
                os.remove(p)
        pts = {r["name"]: r for r in ev["points"]}
        rows = []
        for q in ev["qualifying"]:
            r = pts.get(q["name"])
            rows.append({"name": q["name"], "owner": owners.get(q["name"]), "bot": q["bot"],
                         "points": r["total"] if r else 0, "overall": r["overall"] if r else None,
                         "motos": 1 if r else 0, "moto_wins": 1 if r and r["main"] == 1 else 0,
                         "qualified": q["qualified"]})
        winner = ev["points"][0]["name"] if ev["points"] else None
        summ = {"id": eid, "created": ev["created"], "track": ev.get("track_name"), "track_id": track,
                "weather": spec["weather"], "winner": winner, "winner_owner": owners.get(winner),
                "riders": len(grid), "players": [p["user"] for p in spec["players"]],
                "qual_laps": spec["qual_laps"], "main_laps": spec["main_laps"],
                "wall_seconds": ev.get("wall_seconds"), "standings_rows": rows}
        save_json(os.path.join(out_dir, "summary.json"), summ)
        shutil.rmtree(out, ignore_errors=True)
        os.replace(out_dir, out)
        add_to_index(summ)
        add_to_standings(summ)
        prune()
        print("mx: event %s saved" % eid, flush=True)

    RE.run(grid, tmp, track=track, weather=spec["weather"], seed=spec["seed"], qual_laps=spec["qual_laps"],
           main_laps=spec["main_laps"], n_grid=spec["grid"], eid=eid, extra={"season": SEASON}, live=live, on_done=done)
    return 0


def job_test(spec_path):
    """one player bot alone, standing start, 1 lap on the next event's track -> a small replay + a summary (stdout)"""
    import run_event as RE
    from botproc import BotProc
    moto, trk, Weather = RE.moto, RE.trk, RE.Weather
    spec = load_json(spec_path, None)
    out = spec["out"]
    os.makedirs(out, exist_ok=True)
    track = trk.make_track(_track_ok(spec["track"]))
    course = moto.Course(track)
    course.wx = wx = Weather(spec["weather"], course.wn, course.NL, seed=spec["seed"], minutes=spec["minutes"])
    info = moto.track_info(track)
    user = spec["user"]
    lv = load_livery(user) or default_livery(user)
    color, num = lv["primary"], lv["number"]
    bot = BotProc(user, spec["code"], owner=user, course=course, data_dir=MAIN_DATA)
    t0 = time.time()
    try:
        bot.init(info, dict(moto.PARAMS))
        st = moto.clean_setup(RE.call(bot, "setup", dict(phase="qualifying", name=user, track=info, params=moto.PARAMS,
                                                          minutes=spec["minutes"], weather=wx.info("qualifying", 0.0, 60 * spec["minutes"]))))
        r = moto.Rider(user, bot, color, num, 20, 0.0, st, "player")
        r.reset(0.0)
        r.fresh_moto(1.0, wx.ambient)
        race = RE.ParallelRace(course, [r], mode="qual", phase="qualifying", laps=1, gate_at=3.0, wear=True, record=True,
                               wear_every=30.0)
        res = race.run(max_t=float(spec.get("max_t", 600)))
        entry = dict(name=user, gate=None)
        mo = RE.write_moto(out, "qualifying", race, res, [entry])
        mo.update(clock_end=None, test=True)
        ev = dict(id=spec["id"], created=now_iso(), test=True, format="v6", track=dict(track.geometry(every=0.5), outdoor=True),
                  track_id=str(spec["track"]), track_name=track.name,
                  riders=[dict(name=user, bot="player", owner=user, color=lv["primary"], number=lv["number"], livery=lv)],
                  qualifying=[], setups=dict(qualifying={user: st}), motos=[mo],
                  points=[], minutes=0, weather=dict(wx.describe(), rain_timeline=dict(qualifying=race.rain_timeline)),
                  pit_lane=dict(course.pit_lane))
        with open(os.path.join(out, "event.json"), "w") as f:
            json.dump(ev, f, separators=(",", ":"))
        rep = bot.report()
        with open(os.path.join(out, "bots.json"), "w") as f:
            json.dump({"id": spec["id"], "bots": [rep]}, f, separators=(",", ":"))
        x = res[0]
        summ = {"ok": True, "id": spec["id"], "track": track.name, "track_id": str(spec["track"]), "weather": wx.preset,
                "lap_time": x["lap_times"][0] if x["lap_times"] else None, "finished": bool(x["lap_times"]),
                "sim_seconds": round(race.t, 1), "crashes": x["crashes"], "dnf": x["dnf"], "setup": st,
                "crash_events": [e for e in race.events if e["kind"] in ("crash", "dnf", "penalty")][:20],
                "errors": rep["errors"], "output": rep["output"], "avg_ms": rep["avg_ms"], "coasted": rep["coasted"],
                "wall_seconds": round(time.time() - t0, 1)}
    finally:
        bot.close()
    print("RESULT " + json.dumps(summ, separators=(",", ":")), flush=True)
    return 0


# ---------------------------------------------------------------- accounts (the main server's tokens)
_WHO = {}
_WHO_LOCK = threading.Lock()


def who(handler):
    """{user, admin, benched, ...} for the request's Bearer token, from the main server's /api/me (cached 60 s)"""
    if LOCAL:
        return {"user": "dev", "admin": True, "benched": False}
    auth = handler.headers.get("Authorization", "")
    tok = auth[7:].strip() if auth.startswith("Bearer ") else ""
    if not tok or len(tok) > 512:
        return None
    now = time.time()
    with _WHO_LOCK:
        hit = _WHO.get(tok)
        if hit and now - hit[0] < 60:
            return hit[1]
    try:
        req = urllib.request.Request(MAIN_API + "/api/me", headers={"Authorization": "Bearer " + tok})
        with urllib.request.urlopen(req, timeout=5) as r:
            me = json.loads(r.read())
    except Exception:
        return None
    me = me if isinstance(me, dict) and me.get("user") and NAME_RE.match(str(me["user"])) else None
    with _WHO_LOCK:
        if len(_WHO) > 5000:
            _WHO.clear()
        _WHO[tok] = (now, me)
    return me


def is_admin(handler):
    if LOCAL:
        return True
    if TEST_ADMIN and handler.client_address[0] in ("127.0.0.1", "::1") and not handler.headers.get("X-Forwarded-For"):
        return True
    me = who(handler)
    return bool(me and me.get("admin"))


# ---------------------------------------------------------------- player views
def my_view(user):
    code, entered_ = None, False
    for d, on in ((BOTS, True), (OFF, False)):
        try:
            with open(os.path.join(d, user + ".py"), encoding="utf-8") as f:
                code, entered_ = f.read(), on
            break
        except OSError:
            pass
    last = None
    idx = load_json(INDEX, {"events": []})["events"]
    for e in idx:
        if user in (e.get("players") or []):
            summ = load_json(os.path.join(EVENTS, e["id"], "summary.json"), {})
            row = next((r for r in summ.get("standings_rows", []) if r.get("owner") == user), None)
            bots = load_json(os.path.join(EVENTS, e["id"], "bots.json"), {}).get("bots", [])
            mine = next((b for b in bots if b.get("owner") == user), {})
            last = {"id": e["id"], "created": e.get("created"), "track": e.get("track"), "weather": e.get("weather"),
                    "result": row, "errors": mine.get("errors", []), "output": mine.get("output", []),
                    "avg_ms": mine.get("avg_ms"), "coasted": mine.get("coasted"), "disabled": mine.get("disabled")}
            break
    test = TESTS_DONE.get(user)
    newest = test if test and (not last or test["at"] > _ts(last.get("created"))) else last
    st = standings()
    me_row = next((r for r in st["riders"] if r.get("owner") == user), None)
    return {"user": user, "entered": entered_, "script": code, "errors": (newest or {}).get("errors", []),
            "output": (newest or {}).get("output", []), "last_event": last, "last_test": test, "standing": me_row,
            "next": public_next(), "running": STATE["running"], "live": live_brief()}


def live_brief():
    st = live_state()
    if not st:
        return None
    return {k: st.get(k) for k in ("event", "phase", "race", "phase_ends_at")}


def _ts(iso):
    try:
        return datetime.fromisoformat(iso).timestamp()
    except Exception:
        return 0


def public_next():
    nx = next_event()
    out = {k: nx[k] for k in ("track", "weather") if k in nx}
    out.update(qual_laps=QUAL_LAPS, main_laps=MAIN_LAPS)
    st = live_state()
    cur = (st or {}).get("next") or {}
    if cur.get("track") == nx["track"]:         # the running event knows when the next one starts
        out.update({k: cur[k] for k in ("at", "at_iso", "estimated") if k in cur})
    return out


TESTS_DONE = {}          # user -> last test summary (+ "at")
TEST_LAST = {}           # user -> time of the last test start
TEST_SEM = threading.Semaphore(int(os.environ.get("PITWALL_MX_TESTS", "2")))


def run_test(user, code):
    nx = next_event()
    tid = "test-" + secrets.token_hex(6)
    os.makedirs(JOBS, exist_ok=True)
    sp = os.path.join(JOBS, tid + ".json")
    save_json(sp, {"id": tid, "out": os.path.join(TESTS, tid), "user": user, "code": code, "track": nx["track"],
                   "weather": nx["weather"], "seed": nx["seed"], "minutes": nx.get("minutes", MINUTES)})
    try:
        p = subprocess.run([sys.executable, "-u", os.path.abspath(__file__), "--test", sp], capture_output=True,
                           text=True, timeout=TEST_MAX_S, cwd=ROOT, env=dict(os.environ, OPENBLAS_NUM_THREADS="1"))
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "the test took too long (more than %d s)" % TEST_MAX_S}
    finally:
        try:
            os.remove(sp)
        except OSError:
            pass
    for line in reversed(p.stdout.splitlines()):
        if line.startswith("RESULT "):
            summ = json.loads(line[7:])
            summ["at"] = time.time()
            TESTS_DONE[user] = summ
            return summ
    print("mx: test failed:\n" + p.stdout[-2000:] + p.stderr[-2000:], flush=True)
    return {"ok": False, "error": "the test run failed on the server (not your bot's fault): try again later"}


def params():
    import run_event as RE
    moto = RE.moto
    return {"api": "mx3", "params": moto.PARAMS, "controls": list(moto.NAMES), "setup_defaults": moto.clean_setup({}),
            "ama": AMA, "format": "v6", "qual_laps": QUAL_LAPS, "main_laps": MAIN_LAPS, "break_s": BREAK_S,
            "podium_s": PODIUM_S, "entries": ENTRIES, "grid": GRID, "patterns": PATTERNS,
            "weather": dict(WEATHER), "styles": RE.STYLES, "max_code": MAX_CODE,
            "limits": {"tick_ms": round(1000 * __import__("botproc").TICK_S), "budget_ms": round(1000 * __import__("botproc").BUDGET_S, 2),
                       "test_every_s": TEST_EVERY}}


_PARAMS = {}


def _weather_obj(w):
    try:
        import run_event as RE
        p = RE.sys.modules["weather"].PRESETS[w]
        return {"preset": w, "ambient_c": p["ambient"]}
    except Exception:
        return {"preset": w}


def public_next_obj():
    nx = public_next()
    out = dict(nx)
    out["track"] = {"id": nx.get("track"), "name": "Track %s" % nx.get("track")}
    out["weather"] = _weather_obj(nx.get("weather"))
    out["track_id"], out["weather_preset"] = nx.get("track"), nx.get("weather")
    if nx.get("at"):
        out["in"] = max(0.0, nx["at"] - time.time())
    return out


def live_view():
    st = live_state()
    if not st:
        return {"live": False, "phase": "idle", "event": None, "next": public_next_obj(), "server_time": time.time()}
    st = dict(st, server_time=time.time())
    st["stale"] = time.time() - st.get("updated", 0) > 20
    st["next"] = public_next_obj()
    st["qual_laps"], st["main_laps"] = QUAL_LAPS, MAIN_LAPS
    races = st.get("races") or {}
    st["hz"] = next((r.get("hz") for r in races.values()), 10)
    st["frames"] = {k: r.get("frames", 0) for k, r in races.items()}
    st["phase_ends"] = st.get("phase_ends_at")
    cur = races.get(st.get("race") or "")
    if st.get("phase") in ("qualifying", "main") and cur and not cur.get("done"):
        end = cur["wall0"] + cur["gate_at"] / (st.get("speed") or 1.0)
        if time.time() < end:                       # the gate drops at gate_at: a countdown for the viewers
            st["phase"], st["phase_ends"] = "countdown", end
            st["countdown_for"] = st.get("race")
    return st


_LIVE_CACHE = {}


# ---------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json", gz=False, headers=None, compress=False, cache=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, separators=(",", ":")).encode()
        accepts = "gzip" in self.headers.get("Accept-Encoding", "")
        if not gz and len(body) > 1200 and accepts and (compress or ctype.startswith(("application/json", "text/"))):
            body, gz = gzip.compress(body, 3 if compress else 5), True
        elif gz and not accepts:
            body, gz = gzip.decompress(body), False
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        if gz:
            self.send_header("Content-Encoding", "gzip")
        if not headers or "Cache-Control" not in headers:
            self.send_header("Cache-Control", "no-store" if code != 200 or ctype == "application/json" else "public, max-age=3600")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Expose-Headers", "X-Frame-From, X-Frame-Count, X-Frame-Total, X-Frame-Bytes")
        for k, v in (headers or {}).items():
            self.send_header(k, str(v))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _query(self):
        return {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}

    def _path(self):
        path = urlparse(self.path).path
        if path.startswith("/mx/api/"):
            path = path[3:]
        return path

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_CODE * 2 + 10_000:
            raise ValueError("too large")
        raw = self.rfile.read(n).decode("utf-8", "replace") if n else ""
        return json.loads(raw or "{}")

    # -------------------------------------------------------- GET
    def do_GET(self):
        path = self._path()
        try:
            return self._get(path)
        except Exception:
            traceback.print_exc()
            return self._send(500, {"error": "server error"})

    def _get(self, path):
        if path in ("/", "/api", "/api/health"):
            return self._send(200, {"ok": True, "mx": True, "local": LOCAL, "running": STATE["running"],
                                    "live": live_brief(), "next": public_next(),
                                    "entered": len(entered()), "last_error": STATE["last_error"]})
        if path == "/api/events":
            idx = load_json(INDEX, {"events": []})
            return self._send(200, {"events": idx["events"][:100], "next": public_next(), "running": live_brief(),
                                    "live": live_brief()})
        m = re.match(r"^/api/events/([^/]+)/([^/]+)$", path)
        if m:
            return self._event_file(m.group(1), m.group(2))
        if path == "/api/standings":
            return self._send(200, standings())
        if path == "/api/template":
            with open(TEMPLATE, encoding="utf-8") as f:
                return self._send(200, f.read().encode(), "text/x-python; charset=utf-8")
        if path == "/api/params":
            if not _PARAMS:
                _PARAMS.update(params())
            return self._send(200, _PARAMS)
        if path == "/api/live":
            return self._send(200, live_view())
        if path == "/api/live/event":
            return self._live_event()
        if path in ("/api/live/frames", "/api/live/wear"):
            return self._live_bytes(path.endswith("wear"))
        if path == "/api/livery":
            me = who(self)
            if not me:
                return self._send(401, {"error": "log in first"})
            return self._send(200, livery_view(me["user"]))
        if LOCAL and path == "/api/me":
            return self._send(200, {"user": "dev", "admin": True, "benched": False})
        if path == "/api/admin":
            return self._send(200, {"admin": is_admin(self)})
        if path == "/api/my":
            me = who(self)
            if not me:
                return self._send(401, {"error": "log in first"})
            v = my_view(me["user"])
            v["benched"] = bool(me.get("benched"))
            return self._send(200, v)
        return self._send(404, {"error": "not found"})

    def _live_event(self):
        """the event.json written so far: header.json (track, riders ...) + doc.json (races, qualifying ...)"""
        st = live_state()
        if not st or not st.get("event"):
            return self._send(404, {"error": "no live event"})
        light = self._query().get("light") in ("1", "true")
        hp, dp = os.path.join(LIVE, "header.json"), os.path.join(LIVE, "doc.json")
        try:
            key = (os.stat(hp).st_mtime_ns, os.stat(dp).st_mtime_ns, light, st.get("phase"))
        except OSError:
            return self._send(404, {"error": "no live event"})
        hit = _LIVE_CACHE.get("ev")
        if hit and hit[0] == key:
            return self._send(200, hit[1], gz=hit[2], headers={"Cache-Control": "no-store"})
        hdr = _LIVE_CACHE.get("hdr")
        if not hdr or hdr[0] != key[0]:
            hdr = (key[0], load_json(hp, {}))
            _LIVE_CACHE["hdr"] = hdr
        ev = dict(hdr[1])
        if light:
            ev.pop("track", None)
        ev.update(load_json(dp, {}))
        ev.update(live=True, phase=st.get("phase"), race=st.get("race"), finished=st.get("phase") == "podium")
        body = gzip.compress(json.dumps(ev, separators=(",", ":")).encode(), 4)
        _LIVE_CACHE["ev"] = (key, body, True)
        return self._send(200, body, gz=True)

    def _live_bytes(self, wear):
        """frames (or wear snapshots) from index `from` to the latest, raw; the whole frames written so far"""
        q = self._query()
        st = live_state()
        rid = q.get("race", "")
        info = ((st or {}).get("races") or {}).get(rid)
        if not info or not ID_RE.match(rid):
            return self._send(404, {"error": "no such live race"})
        if q.get("event") and q["event"] != st.get("event"):
            return self._send(410, {"error": "that event is over", "event": st.get("event")})
        try:
            frm = int(q.get("from", 0))
            limit = int(q["limit"]) if q.get("limit") else 10 ** 9
        except ValueError:
            return self._send(400, {"error": "from and limit are whole numbers"})
        if frm < 0 or limit < 0:
            return self._send(400, {"error": "from must be >= 0"})
        unit = int(info.get("wear_bytes") or 0) if wear else int(info.get("frame_bytes") or 0)
        path = os.path.join(LIVE, rid + ("_wear.bin" if wear else ".bin"))
        try:
            total = os.path.getsize(path) // unit if unit else 0
        except OSError:
            total = 0
        frm = min(frm, total)
        n = max(0, min(total - frm, limit))
        body = b""
        if n:
            with open(path, "rb") as f:
                f.seek(frm * unit)
                body = f.read(n * unit)
        return self._send(200, body, "application/octet-stream", compress=True, headers={
            "X-Frame-From": frm, "X-Frame-Count": len(body) // unit if unit else 0, "X-Frame-Total": total,
            "X-Frame-Bytes": unit, "Cache-Control": "no-store"})

    def _event_file(self, eid, fn):
        if not ID_RE.match(eid) or not FILE_RE.match(fn):
            return self._send(404, {"error": "no such file"})
        base = TESTS if eid.startswith("test-") else EVENTS
        d = os.path.join(base, eid)
        if fn == "bots.json":                   # each player sees only their own bot's log
            me = who(self)
            doc = load_json(os.path.join(d, fn), None)
            if doc is None:
                return self._send(404, {"error": "no such file"})
            user = me["user"] if me else None
            doc["bots"] = [b for b in doc.get("bots", []) if user and b.get("owner") == user]
            return self._send(200, doc)
        p = os.path.join(d, fn)
        ctype = "application/json" if fn.endswith(".json") else "application/octet-stream"
        for cand, gz in ((p + ".gz", True), (p, False)):
            try:
                with open(cand, "rb") as f:
                    body = f.read()
            except OSError:
                continue
            return self._send(200, body, ctype, gz=gz)
        return self._send(404, {"error": "no such file"})

    # -------------------------------------------------------- POST
    def do_POST(self):
        path = self._path()
        try:
            return self._post(path)
        except Exception:
            traceback.print_exc()
            return self._send(500, {"error": "server error"})

    def _post(self, path):
        if LOCAL and path in ("/api/login", "/api/signup"):
            return self._send(200, {"token": "local-dev", "user": "dev", "admin": True})
        if path not in ("/api/bot", "/api/stop", "/api/test", "/api/admin/run", "/api/livery"):
            return self._send(404, {"error": "not found"})
        try:
            data = self._body()
        except Exception:
            return self._send(400, {"error": "bad request"})
        if not isinstance(data, dict):
            return self._send(400, {"error": "send a JSON object"})
        if path == "/api/admin/run":
            if not is_admin(self):
                return self._send(403, {"error": "admin only"})
            p = STATE.get("proc")
            if p is not None and p.poll() is None:      # ends the running event now; the supervisor starts the next
                STATE["admin_skip"] = True
                p.terminate()
            return self._send(200, {"ok": p is not None, "ended": STATE["running"]})
        me = who(self)
        if not me:
            return self._send(401, {"error": "log in first"})
        user = me["user"]
        if path == "/api/livery":
            with LOCK:
                liv, err = check_livery(data, user)
                if err:
                    return self._send(400, {"error": err})
                owner = taken_numbers(user).get(liv["number"])
                if owner:
                    return self._send(409, {"error": "number %d is taken" % liv["number"], "taken": True})
                os.makedirs(LIVERY, exist_ok=True)
                save_json(os.path.join(LIVERY, user + ".json"), liv)
            return self._send(200, dict(livery_view(user), ok=True))
        if path == "/api/stop":
            p = os.path.join(BOTS, user + ".py")
            if os.path.exists(p):
                os.makedirs(OFF, exist_ok=True)
                os.replace(p, os.path.join(OFF, user + ".py"))
            return self._send(200, {"ok": True, "entered": False})
        if me.get("benched"):
            return self._send(403, {"error": "verify your account with Google on the Grand Prix site first"})
        code = data.get("code")
        if path == "/api/test" and code is None:          # test the saved script
            for d in (BOTS, OFF):
                try:
                    with open(os.path.join(d, user + ".py"), encoding="utf-8") as f:
                        code = f.read()
                    break
                except OSError:
                    pass
        err = check_code(code, user)
        if err:
            return self._send(400, {"error": err})
        if path == "/api/bot":
            os.makedirs(BOTS, exist_ok=True)
            fp = os.path.join(BOTS, user + ".py")
            with open(fp + ".tmp", "w", encoding="utf-8") as f:
                f.write(code)
            os.replace(fp + ".tmp", fp)
            try:
                os.remove(os.path.join(OFF, user + ".py"))
            except OSError:
                pass
            return self._send(200, {"ok": True, "entered": True, "next": public_next()})
        # /api/test
        now = time.time()
        with LOCK:
            last = TEST_LAST.get(user, 0)
            if now - last < TEST_EVERY:
                return self._send(429, {"error": "one test a minute: try again in %d s" % (TEST_EVERY - (now - last) + 1)})
            TEST_LAST[user] = now
        if not TEST_SEM.acquire(timeout=30):
            with LOCK:
                TEST_LAST[user] = last
            return self._send(503, {"error": "the test track is busy, try again in a minute"})
        try:
            return self._send(200, run_test(user, code))
        finally:
            TEST_SEM.release()


def check_code(code, user):
    if not isinstance(code, str) or not code.strip():
        return "the script is empty"
    if len(code) > MAX_CODE:
        return "script too large (%d KB max)" % (MAX_CODE // 1000)
    try:
        compile(code, user + ".py", "exec")
    except SyntaxError as e:
        return "SyntaxError line %s: %s" % (e.lineno, e.msg)
    except ValueError:
        return "the script has characters Python can't read"
    if not re.search(r"^def drive\s*\(", code, re.M):
        return "your script needs a function drive(state)"
    return None


def main():
    if "--live-event" in sys.argv:
        sys.exit(job_live_event(sys.argv[sys.argv.index("--live-event") + 1]))
    if "--test" in sys.argv:
        sys.exit(job_test(sys.argv[sys.argv.index("--test") + 1]))
    for d in (BOTS, EVENTS, TESTS, JOBS, LIVE, LIVERY):
        os.makedirs(d, exist_ok=True)
    for fn in os.listdir(JOBS):                         # leftovers of a crash (they hold players' code)
        if fn.endswith(".json"):
            os.remove(os.path.join(JOBS, fn))
    for fn in os.listdir(EVENTS):
        if fn.endswith(".tmp"):
            shutil.rmtree(os.path.join(EVENTS, fn), ignore_errors=True)
    threading.Thread(target=supervisor, daemon=True).start()
    srv = ThreadingHTTPServer((os.environ.get("HOST", "127.0.0.1"), PORT), Handler)
    srv.daemon_threads = True
    print("motocross server on http://127.0.0.1:%d (live: %d + %d laps, break %d s, podium %d s; data in %s)%s" % (
        PORT, QUAL_LAPS, MAIN_LAPS, BREAK_S, PODIUM_S, DATA_DIR, "  [local: dev login]" if LOCAL else ""), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        p = STATE.get("proc")
        if p is not None:
            p.terminate()


if __name__ == "__main__":
    main()
