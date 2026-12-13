"""The motocross server (SPEC.md section 18): scheduled outdoor nationals with player bots. Its own app, like the
rally: its own process and service, its own data dir and site (motocross/viewer/). Players keep their Grand Prix
account: the site logs in against the main server, and this server checks each Bearer token with the main
server's GET /api/me (PITWALL_MAIN_API).

* One script per player at DATA_DIR/bots/<user>.py (POST /api/bot). Every PITWALL_MX_EVERY seconds (default 1800,
  aligned to the clock) an event runs with every entered player plus house bots (motocross/bots/*.py styles) to fill
  PITWALL_MX_ENTRIES (24): everyone qualifies, the top PITWALL_MX_GRID (12) race two motos of PITWALL_MX_MINUTES (30)
  + 2 laps. Track seed and weather are drawn per event (and announced ahead: GET /api/events -> "next").
* Each event runs in a worker process (`server.py --job spec.json`), which hosts each player's script in its own
  sandboxed process (motocross/botproc.py: the Grand Prix rules) and writes DATA_DIR/events/<id>/ in the replay
  format of SPEC.md sections 3/12/15 plus bots.json (each player bot's errors and printed lines: owner only).
* Season standings (AMA points per moto, summed per event) in DATA_DIR/standings.json.

HTTP API (CORS open; /mx/api/<x> is an alias of /api/<x>):
  GET  /api/health  /api/events  /api/events/<id>/<file>  /api/standings  /api/template  /api/params
  with a token:  GET /api/my   POST /api/bot {code}   POST /api/stop   POST /api/test {code?}
  admins:        GET /api/admin   POST /api/admin/run (start an event now)

Run it:  python -m motocross.server [--run-now]   (HOST=127.0.0.1 PORT=18768, data in ./data/motocross,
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
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

DATA_DIR = os.path.abspath(os.environ.get("PITWALL_DATA") or os.path.join(ROOT, "data", "motocross"))
MAIN_DATA = os.environ.get("PITWALL_MAIN_DATA") or os.path.dirname(DATA_DIR)
BOTS = os.path.join(DATA_DIR, "bots")
OFF = os.path.join(DATA_DIR, "withdrawn")
EVENTS = os.path.join(DATA_DIR, "events")
TESTS = os.path.join(DATA_DIR, "tests")
JOBS = os.path.join(DATA_DIR, "jobs")
STANDINGS = os.path.join(DATA_DIR, "standings.json")
INDEX = os.path.join(DATA_DIR, "events.json")
NEXT = os.path.join(DATA_DIR, "next.json")
PORT = int(os.environ.get("PORT", "18768"))
MAIN_API = (os.environ.get("PITWALL_MAIN_API") or "http://127.0.0.1:8765").rstrip("/")
EVERY = max(60, int(os.environ.get("PITWALL_MX_EVERY", "1800")))
MINUTES = float(os.environ.get("PITWALL_MX_MINUTES", "30"))
ENTRIES = int(os.environ.get("PITWALL_MX_ENTRIES", "24"))
GRID = int(os.environ.get("PITWALL_MX_GRID", "12"))
KEEP = int(os.environ.get("PITWALL_MX_KEEP", "144"))                 # events kept on disk (~15 MB each)
TEST_EVERY = float(os.environ.get("PITWALL_MX_TEST_EVERY", "60"))    # seconds between one player's tests
TEST_MAX_S = 240.0                                                   # wall limit of one test
TEST_ADMIN = os.environ.get("PITWALL_MX_TEST_ADMIN") == "1"          # loopback requests are admin (local testing only)
SEASON = os.environ.get("PITWALL_MX_SEASON", "1")
TEMPLATE = os.path.join(ROOT, "examples", "mx_bot.py")
NAME_RE = re.compile(r"^[a-z0-9_\-]{1,32}$")
ID_RE = re.compile(r"^[A-Za-z0-9_\-]{1,64}$")
FILE_RE = re.compile(r"^(event\.json|bots\.json|moto[12](_wear)?\.bin)$")
MAX_CODE = 200_000
WEATHER = [("clear", 50), ("heat", 14), ("drying", 14), ("rain", 12), ("storm", 10)]
AMA = [25, 22, 20, 18, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
PLAYER_COLORS = ["#ffffff", "#f5f500", "#00e5ff", "#ff5ef7", "#b2ff59", "#ff8a65", "#82b1ff", "#ffd180", "#a7ffeb",
                 "#ea80fc", "#ccff90", "#ff80ab", "#80d8ff", "#ffe57f", "#cfd8dc", "#f4ff81"]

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


# ---------------------------------------------------------------- the schedule
def draw_next(at):
    rng = random.Random()
    w = rng.choices([w for w, _ in WEATHER], [p for _, p in WEATHER])[0]
    return {"at": at, "at_iso": now_iso(at), "track": str(rng.randint(1, 99999)), "weather": w,
            "seed": rng.randint(1, 10 ** 6), "minutes": MINUTES}


def next_event():
    """the next scheduled event (drawn once and kept, so /api/test rides the same track)"""
    with LOCK:
        nx = load_json(NEXT, None)
        if not isinstance(nx, dict) or "at" not in nx:
            at = (int(time.time()) // EVERY + 1) * EVERY
            nx = draw_next(at)
            save_json(NEXT, nx)
        return nx


def entered():
    try:
        return sorted(fn[:-3] for fn in os.listdir(BOTS) if fn.endswith(".py") and NAME_RE.match(fn[:-3]))
    except OSError:
        return []


def start_event(nx=None):
    """start the next event's worker now (returns its id, or None if one is running)"""
    with LOCK:
        if STATE["running"]:
            return None
        nx = nx or next_event()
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
                "seed": nx["seed"], "minutes": nx.get("minutes", MINUTES), "entries": ENTRIES, "grid": GRID,
                "players": players}
        os.makedirs(JOBS, exist_ok=True)
        sp = os.path.join(JOBS, eid + ".json")
        save_json(sp, spec)
        logf = open(os.path.join(JOBS, eid + ".log"), "w")
        p = subprocess.Popen([sys.executable, "-u", os.path.abspath(__file__), "--job", sp], stdout=logf,
                             stderr=subprocess.STDOUT, cwd=ROOT, env=dict(os.environ, OPENBLAS_NUM_THREADS="1"))
        logf.close()
        STATE.update(running=eid, started=time.time(), proc=p, spec=sp, players=len(players))
        # the next one is drawn now, so the site can show it (and tests run on it) while this one races
        save_json(NEXT, draw_next(max(nx["at"] + EVERY, (int(time.time()) // EVERY + 1) * EVERY)))
        print("mx: event %s started: %d players, track %s, %s" % (eid, len(players), nx["track"], nx["weather"]), flush=True)
        threading.Thread(target=_wait_job, args=(p, eid, sp), daemon=True).start()
        return eid


def _wait_job(p, eid, sp):
    rc = p.wait()
    try:
        summ = load_json(os.path.join(EVENTS, eid, "summary.json"), None)
        if rc == 0 and summ:
            add_to_index(summ)
            add_to_standings(summ)
            prune()
            print("mx: event %s done in %.0f s" % (eid, time.time() - STATE["started"]), flush=True)
            STATE["last_error"] = None
        else:
            STATE["last_error"] = "event %s failed (exit %s): see %s" % (eid, rc, os.path.join(JOBS, eid + ".log"))
            print("mx: " + STATE["last_error"], flush=True)
            shutil.rmtree(os.path.join(EVENTS, eid + ".tmp"), ignore_errors=True)
    except Exception:
        traceback.print_exc()
    finally:
        try:
            os.remove(sp)                       # the spec holds players' code: don't keep copies around
        except OSError:
            pass
        with LOCK:
            STATE.update(running=None, proc=None)


def scheduler():
    while True:
        try:
            nx = next_event()
            if time.time() >= nx["at"]:
                if STATE["running"]:            # the last one is still racing: this slot is skipped
                    with LOCK:
                        save_json(NEXT, draw_next((int(time.time()) // EVERY + 1) * EVERY))
                    print("mx: slot skipped, %s still running" % STATE["running"], flush=True)
                else:
                    start_event(nx)
        except Exception:
            traceback.print_exc()
        time.sleep(2.0)


# ---------------------------------------------------------------- after an event
def add_to_index(summ):
    with LOCK:
        idx = load_json(INDEX, {"events": []})
        idx["events"] = [e for e in idx["events"] if e.get("id") != summ["id"]]
        idx["events"].insert(0, {k: summ.get(k) for k in ("id", "created", "track", "track_id", "weather", "winner",
                                                          "riders", "players", "minutes", "wall_seconds")})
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
            "points": "AMA per moto: " + ", ".join(map(str, AMA)), "riders": table}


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


# ---------------------------------------------------------------- the worker (a separate process per event / test)
def _grid(players, n_entries):
    import run_event as RE
    from botproc import BotProc
    grid = []
    used_numbers = set()
    for p in players:
        color, num = player_look(p["user"])
        while num in used_numbers:
            num += 1
        used_numbers.add(num)
        grid.append(dict(name=p["user"], bot="player", owner=p["user"], color=color, number=num,
                         mod=BotProc(p["user"], p["code"], owner=p["user"], data_dir=MAIN_DATA)))
    house = RE.make_grid(max(0, n_entries - len(players)), RE.STYLES)
    for i, g in enumerate(house):
        while g["number"] in used_numbers:
            g["number"] += 100
        used_numbers.add(g["number"])
        g["mod"] = RE.InProcBot(RE.load_bot(g["bot"], i))
    return grid + house


def _track_ok(track):
    import track as trk_mod  # noqa: F401  (sim/track.py, on the path once run_event is imported)
    try:
        trk_mod.make_track(track)
        return str(track)
    except Exception:
        traceback.print_exc()
        return "national"


def job_event(spec_path):
    import run_event as RE
    spec = load_json(spec_path, None)
    out, eid = spec["out"], spec["id"]
    tmp = out + ".tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    track = _track_ok(spec["track"])
    grid = _grid(spec["players"], spec["entries"])
    ev = RE.run(grid, tmp, track=track, weather=spec["weather"], seed=spec["seed"], minutes=spec["minutes"],
                n_grid=spec["grid"], eid=eid, extra={"season": SEASON})
    for mid in ("moto1", "moto2", "moto1_wear", "moto2_wear"):     # replays are stored gzipped (~3x smaller)
        p = os.path.join(tmp, mid + ".bin")
        if os.path.exists(p):
            with open(p, "rb") as f, gzip.open(p + ".gz", "wb", 6) as g:
                shutil.copyfileobj(f, g)
            os.remove(p)
    owners = {g["name"]: g.get("owner") for g in grid}
    rows = []
    pts = {r["name"]: r for r in ev["points"]}
    for q in ev["qualifying"]:
        r = pts.get(q["name"])
        mp = [] if r is None else [r["moto1"], r["moto2"]]
        rows.append({"name": q["name"], "owner": owners.get(q["name"]), "bot": q["bot"],
                     "points": r["total"] if r else 0, "overall": r["overall"] if r else None,
                     "motos": len(mp), "moto_wins": sum(1 for x in mp if x == 1), "qualified": q["qualified"]})
    winner = ev["points"][0]["name"] if ev["points"] else None
    summ = {"id": eid, "created": ev["created"], "track": ev.get("track_name"), "track_id": track,
            "weather": spec["weather"], "winner": winner, "winner_owner": owners.get(winner),
            "riders": len(grid), "players": [p["user"] for p in spec["players"]], "minutes": spec["minutes"],
            "wall_seconds": ev.get("wall_seconds"), "standings_rows": rows}
    save_json(os.path.join(tmp, "summary.json"), summ)
    shutil.rmtree(out, ignore_errors=True)
    os.replace(tmp, out)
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
    color, num = player_look(user)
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
        mo = RE.write_moto(out, "moto1", race, res, [entry])
        mo.update(clock_end=None, test=True)
        ev = dict(id=spec["id"], created=now_iso(), test=True, track=dict(track.geometry(every=0.5), outdoor=True),
                  track_id=str(spec["track"]), track_name=track.name,
                  riders=[dict(name=user, bot="player", owner=user, color=color, number=num)], qualifying=[],
                  setups=dict(moto1={user: st}), motos=[mo],
                  points=[], minutes=0, weather=dict(wx.describe(), rain_timeline=dict(moto1=race.rain_timeline)),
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
            "next": public_next(), "running": STATE["running"]}


def _ts(iso):
    try:
        return datetime.fromisoformat(iso).timestamp()
    except Exception:
        return 0


def public_next():
    nx = next_event()
    return {k: nx[k] for k in ("at", "at_iso", "track", "weather", "minutes") if k in nx}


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
            "ama": AMA, "every_s": EVERY, "minutes": MINUTES, "entries": ENTRIES, "grid": GRID,
            "weather": dict(WEATHER), "styles": RE.STYLES, "max_code": MAX_CODE,
            "limits": {"tick_ms": round(1000 * __import__("botproc").TICK_S), "budget_ms": round(1000 * __import__("botproc").BUDGET_S, 2),
                       "test_every_s": TEST_EVERY}}


_PARAMS = {}


# ---------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json", gz=False):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, separators=(",", ":")).encode()
        accepts = "gzip" in self.headers.get("Accept-Encoding", "")
        if not gz and len(body) > 1200 and accepts and ctype.startswith(("application/json", "text/")):
            body, gz = gzip.compress(body, 5), True
        elif gz and not accepts:
            body, gz = gzip.decompress(body), False
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        if gz:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Cache-Control", "no-store" if code != 200 or ctype == "application/json" else "public, max-age=3600")
        self.send_header("Access-Control-Allow-Origin", "*")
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
            return self._send(200, {"ok": True, "mx": True, "running": STATE["running"], "next": public_next(),
                                    "entered": len(entered()), "last_error": STATE["last_error"]})
        if path == "/api/events":
            idx = load_json(INDEX, {"events": []})
            run = None
            if STATE["running"]:
                run = {"id": STATE["running"], "started": now_iso(STATE["started"]), "players": STATE.get("players")}
            return self._send(200, {"events": idx["events"][:100], "next": public_next(), "running": run,
                                    "every_s": EVERY})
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
        if path not in ("/api/bot", "/api/stop", "/api/test", "/api/admin/run"):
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
            eid = start_event()
            return self._send(200, {"ok": bool(eid), "id": eid, "running": STATE["running"]})
        me = who(self)
        if not me:
            return self._send(401, {"error": "log in first"})
        user = me["user"]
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
    if "--job" in sys.argv:
        sys.exit(job_event(sys.argv[sys.argv.index("--job") + 1]))
    if "--test" in sys.argv:
        sys.exit(job_test(sys.argv[sys.argv.index("--test") + 1]))
    for d in (BOTS, EVENTS, TESTS, JOBS):
        os.makedirs(d, exist_ok=True)
    for fn in os.listdir(JOBS):                         # leftovers of a crash (they hold players' code)
        if fn.endswith(".json"):
            os.remove(os.path.join(JOBS, fn))
    for fn in os.listdir(EVENTS):
        if fn.endswith(".tmp"):
            shutil.rmtree(os.path.join(EVENTS, fn), ignore_errors=True)
    if "--run-now" in sys.argv:
        start_event()
    threading.Thread(target=scheduler, daemon=True).start()
    srv = ThreadingHTTPServer((os.environ.get("HOST", "127.0.0.1"), PORT), Handler)
    srv.daemon_threads = True
    print("motocross server on http://127.0.0.1:%d (events every %d s, data in %s)" % (PORT, EVERY, DATA_DIR), flush=True)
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
