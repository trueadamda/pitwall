"""Player bots for the motocross sim, each in its own sandboxed process.

Two halves in one file:

* the **bot host** (`python -I -u motocross/botproc.py`, run as a child process): loads one player's script from the
  init message, calls its init / setup / gate_pick / drive, and answers over stdout. It never sees the server's files:
  the script arrives in the init message, the Python audit guard below blocks network, processes, ctypes, file writes
  and reads outside Python's own library, and on a server the process runs as the unprivileged `bot` user with
  resource limits (see `popen_bot`).
* the **proxy** (`BotProc`), used inside the sim: an object with `API`, `init(track, params)`, `setup(ctx)`,
  `gate_pick(ctx)` and `drive(state)` like a bot module, so `run_event.py` and `sim/moto.py` drive it like any other
  bot. A bot that raises, answers late or dies coasts for that tick (`drive` returns {}).

Protocol (JSON lines; parent -> child, child -> parent):
  > {"type":"init", "code", "track", "params", "name", "ahead": {"keys", "dyn", "rows", "ds"} | null}
  < {"type":"ready", "api", "has": [hook names], "p": [printed lines]}   or   {"type":"fatal", "error"}
  > {"q": n, "fn": "setup"|"gate_pick", "ctx": {...}}          < {"q": n, "r": result, "p": [...], "e": error}
  > {"q": n, "s": state without ahead/mem/sticky keys, "k": {changed sticky keys}, "r": row,
     "d": {row: [dynamic lane lists]}, "x": [per-sample overrides] | "a": [full ahead]}
  < {"q": n, "o": controls, "p": [...], "e": error}

The look-ahead (`state["ahead"]`, 100 samples a tick) is most of a state. The child keeps a copy of the static part
of every 1 m row (sent once at init) and the parent sends only the rows whose ruts / bumps / moisture changed since it
last sent them, so a tick is ~2 KB instead of ~20 KB. The bot still gets exactly the same state dict.
"""
import collections
import json
import os
import select
import signal
import subprocess
import sys
import threading
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SANDBOX = os.path.join(ROOT, "sandbox.sb")

TICK_S = float(os.environ.get("PITWALL_MX_TICK_MS", "100")) / 1000.0      # longest wait for one drive() answer
BUDGET_S = float(os.environ.get("PITWALL_MX_BUDGET_MS", "2")) / 1000.0   # average allowed per drive() (wall, incl. IPC)
BUDGET_SLACK = 20.0          # seconds of credit on top of the average (init-heavy first laps, GC pauses)
SPIKE_S = 1.0                # ... but up to SPIKES ticks per event may take up to this long (one-off planning work)
SPIKES = int(os.environ.get("PITWALL_MX_SPIKES", "40"))
HOOK_S = 5.0                 # setup / gate_pick
INIT_S = 20.0                # process start + script load + init(track, params)
HANG_S = 3.0                 # no answer for this long: the process is killed and restarted
MAX_RESTARTS = 2
MAX_REPLY = 256 * 1024       # one answer line; longer ones are dropped and count as an error
KEEP = 20                    # error entries and printed lines kept per bot
STICKY = ("params", "weather", "pit_lane")   # state keys that change rarely: sent only when the object changes


# ============================================================================ the bot host (child process)
_BLOCK = ("socket.", "subprocess.", "os.system", "os.exec", "os.spawn", "os.posix_spawn", "os.fork", "os.forkpty",
          "pty.", "ctypes.", "os.kill", "os.killpg", "signal.", "sys.addaudithook", "os.chmod", "os.chown",
          "os.remove", "os.rename", "os.rmdir", "os.mkdir", "os.symlink", "os.link", "os.truncate", "os.unlink",
          "os.utime", "os.chdir", "os.chroot", "os.setuid", "os.putenv", "os.unsetenv", "shutil.", "urllib.", "http.",
          "ftplib.", "smtplib.", "webbrowser.", "winreg.", "_winapi.", "msvcrt.", "resource.setrlimit", "sys.remote_exec",
          "mmap.", "sqlite3.")
_WRITE = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_APPEND | os.O_TRUNC


def install_guard(read_ok):
    """Layer 2 of the sandbox (layer 1: the `bot` user, rlimits / sandbox-exec). Python audit hooks can't be removed:
    no network, processes, ctypes, signals, file writes, and reads only under Python's own library (read_ok)."""
    real = os.path.realpath
    ok = tuple(p.rstrip(os.sep) + os.sep for p in read_ok)
    devs = ("/dev/null", "/dev/urandom")

    def readable(p):
        try:
            p = real(os.fsdecode(p))
        except Exception:
            return False
        return p in devs or (p + os.sep).startswith(ok)

    def hook(event, args):
        if event.startswith(_BLOCK):
            raise PermissionError("PITWALL sandbox: %s is not allowed in bot scripts" % event)
        if event == "open" and args:
            path = args[0]
            if isinstance(path, int):            # an already open descriptor (ours)
                return
            mode = args[1] if len(args) > 1 else None
            flags = args[2] if len(args) > 2 else 0
            if (isinstance(mode, str) and any(ch in mode for ch in "wax+")) or (isinstance(flags, int) and flags & _WRITE):
                raise PermissionError("PITWALL sandbox: writing files is not allowed")
            if isinstance(path, (str, bytes)) and not readable(path):
                raise PermissionError("PITWALL sandbox: bots can't read files")
        elif event in ("os.listdir", "os.scandir") and args and isinstance(args[0], (str, bytes)):
            if not readable(args[0]):
                raise PermissionError("PITWALL sandbox: bots can't list folders")
    sys.addaudithook(hook)


def _child_main():
    import io
    inp, outp = sys.stdin.buffer, sys.stdout.buffer
    dumps, loads = json.dumps, json.loads

    def send(obj):
        try:
            b = dumps(obj, separators=(",", ":"), allow_nan=False).encode()
        except (TypeError, ValueError):
            b = dumps(_plain(obj), separators=(",", ":")).encode()
        outp.write(b + b"\n")
        outp.flush()

    line = inp.readline()
    if not line:
        return
    init = loads(line)
    # what a bot may import is imported before the guard goes up (numpy needs ctypes on import)
    import math, random, collections as _c, itertools, functools, bisect, heapq, statistics, copy, re  # noqa: F401,E401
    try:
        import numpy  # noqa: F401
    except Exception:
        pass
    if os.environ.get("PITWALL_GUARD", "1") == "1":
        read_ok = [p for p in sys.path if p and os.path.isdir(p)] + [sys.prefix, sys.base_prefix]
        install_guard([os.path.realpath(p) for p in read_ok])

    real_out, real_err = sys.stdout, sys.stderr
    buf = io.StringIO()

    def capture():
        buf.seek(0)
        buf.truncate()
        sys.stdout = sys.stderr = buf

    def captured():
        sys.stdout, sys.stderr = real_out, real_err
        s = buf.getvalue()
        if not s:
            return None
        lines = s[-8000:].rstrip("\n").split("\n")[-KEEP:]
        return [ln[:300] for ln in lines]

    def err_text():
        et, ev, tb = sys.exc_info()
        tb = tb.tb_next if tb is not None else tb      # drop our own frame
        return "".join(traceback.format_exception(et, ev, tb, limit=6))[-2000:]

    g = {"__name__": "bot", "__file__": "bot.py", "__builtins__": __builtins__}
    track, params = init.get("track"), init.get("params") or {}
    capture()
    try:
        code = compile(init.get("code") or "", "bot.py", "exec")
        exec(code, g)
        if not callable(g.get("drive")):
            raise RuntimeError("your script must define a function drive(state) -> dict")
        if callable(g.get("init")):
            g["init"](track, params)
    except BaseException:
        p = captured()
        send({"type": "fatal", "error": err_text(), "p": p})
        return
    send({"type": "ready", "api": str(g.get("API", ""))[:16], "p": captured(),
          "has": [h for h in ("setup", "gate_pick") if callable(g.get(h))]})

    # the static look-ahead rows; dynamic lane lists (ruts, bumps, moisture) arrive as they change
    ah = init.get("ahead")
    rows, dss, dyn = [], [], []
    if ah:
        keys, dkeys = ah["keys"], ah["dyn"]
        dss = ah["ds"]
        for vals in ah["rows"]:
            d = dict(zip(keys, vals))
            lists = [[0.0, 0.0, 0.0] for _ in dkeys]
            for k, lst in zip(dkeys, lists):
                d[k] = lst
            rows.append(d)
            dyn.append(lists)
    wn = len(rows)
    sticky = {}
    mem, phase = {}, None
    for line in inp:
        try:
            m = loads(line)
        except Exception:
            continue
        q = m.get("q")
        fn = m.get("fn")
        if fn:                                     # a hook: setup / gate_pick
            ctx = m.get("ctx")
            if isinstance(ctx, dict):
                if ctx.get("track") == "__track__":
                    ctx["track"] = track
                if ctx.get("params") == "__params__":
                    ctx["params"] = params
            capture()
            try:
                r = g[fn](ctx) if callable(g.get(fn)) else None
                p = captured()
                send({"q": q, "r": r, "p": p})
            except BaseException:
                p = captured()
                send({"q": q, "r": None, "p": p, "e": "%s() failed:\n%s" % (fn, err_text())})
            continue
        st = m.get("s")
        if not isinstance(st, dict):
            continue
        k = m.get("k")
        if k:
            sticky.update(k)
        st.update(sticky)
        if st.get("phase") != phase:               # a new session: memory starts empty (as in the in-process sim)
            phase, mem = st.get("phase"), {}
        st["mem"] = mem
        d = m.get("d")
        if d:
            for jj, lists in d.items():
                tgt = dyn[int(jj)]
                for i, v in enumerate(lists):
                    tgt[i][:] = v
        if "a" in m:
            st["ahead"] = m["a"]
        else:
            row = m.get("r", 0)
            ahead = []
            x = m.get("x")
            for i, ds in enumerate(dss):
                if x is not None:
                    o = x[i]
                    if o == 0:
                        ahead.append(None)
                        continue
                smp = rows[(row + i) % wn].copy()
                smp["ds"] = ds
                if x is not None and o:
                    smp.update(o)
                ahead.append(smp)
            st["ahead"] = ahead
        capture()
        try:
            out = g["drive"](st)
            p = captured()
            if out is None:
                out = {}
            if not isinstance(out, dict):
                raise TypeError("drive() must return a dict, got %s" % type(out).__name__)
            send({"q": q, "o": out, "p": p})
        except BaseException:
            p = captured()
            send({"q": q, "o": {}, "p": p, "e": err_text()})


def _plain(x, depth=0):
    """a JSON-safe copy of whatever a bot returned (numpy numbers, tuples, NaN ...)"""
    if depth > 6:
        return None
    if isinstance(x, dict):
        return {str(k)[:64]: _plain(v, depth + 1) for k, v in list(x.items())[:64]}
    if isinstance(x, (list, tuple)):
        return [_plain(v, depth + 1) for v in list(x)[:64]]
    if isinstance(x, bool) or x is None:
        return x
    if isinstance(x, (int, float)):
        return x if x == x and abs(x) != float("inf") else 0.0
    try:
        f = float(x)
        return f if f == f and abs(f) != float("inf") else 0.0
    except Exception:
        return str(x)[:200]


# ============================================================================ launching (the Grand Prix rules)
def _linux_bot_user():
    """The unprivileged account bots run as (Linux, server running as root). PITWALL_BOT_USER picks another name."""
    if sys.platform != "linux" or os.environ.get("PITWALL_NO_SANDBOX") == "1" or os.geteuid() != 0:
        return None
    try:
        import pwd
        return pwd.getpwnam(os.environ.get("PITWALL_BOT_USER", "bot"))
    except (ImportError, KeyError):
        return None


def _limits(as_bot):
    def f():
        import resource
        resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))                  # can't write files
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_AS, (1024 << 20, 1024 << 20))   # 1 GB of address space
        cpu = int(os.environ.get("PITWALL_MX_CPU_S", "1500"))              # a whole event's CPU, per bot process
        resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu + 5))
        resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
        if as_bot:
            resource.setrlimit(resource.RLIMIT_NPROC, (256, 256))
        os.setsid()
    return f


def bot_command(data_dir=None):
    cmd = [sys.executable, "-I", "-u", os.path.join(HERE, "botproc.py")]
    if sys.platform == "darwin" and os.path.exists("/usr/bin/sandbox-exec") and os.environ.get("PITWALL_NO_SANDBOX") != "1":
        home = os.path.expanduser("~")
        return ["/usr/bin/sandbox-exec", "-f", SANDBOX, "-D", "HOME=" + home, "-D", "PYHOME=" + sys.base_prefix,
                "-D", "PYHOME2=" + sys.prefix, "-D", "APPDIR=" + ROOT, "-D", "DATADIR=" + (data_dir or home),
                "-D", "BOTFILE=/dev/null"] + cmd
    return cmd


def popen_bot(data_dir=None):
    u = _linux_bot_user()
    extra = {}
    if sys.platform == "linux":
        extra["preexec_fn"] = _limits(bool(u))
        if u:
            extra.update(user=u.pw_uid, group=u.pw_gid, extra_groups=[])
    env = {"PATH": "/usr/bin:/bin", "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUNBUFFERED": "1", "HOME": "/var/empty" if
           sys.platform != "win32" else os.environ.get("TEMP", "C:\\"), "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1",
           "MKL_NUM_THREADS": "1", "PITWALL_GUARD": "0" if os.environ.get("PITWALL_NO_SANDBOX") == "1" else "1"}
    if sys.platform == "win32":
        env["SYSTEMROOT"] = os.environ.get("SYSTEMROOT", r"C:\Windows")
    cwd = "/" if sys.platform != "win32" else None
    return subprocess.Popen(bot_command(data_dir), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            cwd=cwd, env=env, bufsize=0, **extra)


# ============================================================================ the proxy (inside the sim)
class BotDead(Exception):
    pass


class BotProc:
    """One player's bot, hosted in its own process. Looks like a bot module to the sim."""
    PLAYER = True

    def __init__(self, name, code, owner=None, course=None, popen=None, data_dir=None):
        self.name, self.code, self.owner, self.course = name, code, owner, course
        self.popen = popen or (lambda: popen_bot(data_dir))
        self.API = ""
        self.has = set()
        self.errors = collections.deque(maxlen=KEEP)     # [{t, phase, text, n}]
        self.output = collections.deque(maxlen=KEEP)     # [{t, phase, text}]
        self.proc = None
        self.buf = b""
        self.q = 0
        self.pending = None          # (q, sent at) of a tick whose answer hasn't come yet
        self.dead = False
        self.restarts = 0
        self.ticks = 0
        self.spent = 0.0             # wall seconds waiting for drive() answers
        self.coasted = 0
        self.max_ms = 0.0
        self.now = (0.0, "init")     # (sim t, phase) for log lines
        self.sticky_sent = {}
        self.sent_dyn = None
        self.track = self.params = None
        self.stage, self.sent, self.last = 0, None, {}
        self.spikes = SPIKES
        self._lock = threading.Lock()
        self.spawn()

    # ---------------------------------------------------------------- logs (owner only)
    def error(self, text):
        t, ph = self.now
        text = str(text)[-2000:]
        if self.errors and self.errors[-1]["text"] == text:
            self.errors[-1]["n"] += 1
            self.errors[-1]["t_last"] = t
            return
        self.errors.append({"t": round(t, 2), "phase": ph, "text": text, "n": 1})

    def printed(self, lines):
        if not isinstance(lines, list):
            return
        t, ph = self.now
        for ln in lines[-KEEP:]:
            self.output.append({"t": round(t, 2), "phase": ph, "text": str(ln)[:300]})

    def report(self):
        return {"name": self.name, "owner": self.owner, "api": self.API, "errors": list(self.errors),
                "output": list(self.output), "ticks": self.ticks, "coasted": self.coasted, "restarts": self.restarts,
                "avg_ms": round(1000 * self.spent / self.ticks, 3) if self.ticks else None, "max_ms": round(self.max_ms, 2),
                "slow_ticks": SPIKES - self.spikes,
                "disabled": self.dead}

    # ---------------------------------------------------------------- process plumbing
    def spawn(self):
        """start the process now (it imports Python and numpy while the others start): init() sends the script"""
        try:
            self.proc = self.popen()
        except Exception as e:
            self.proc = None
            self.dead = True
            self.error("could not start the bot process: %s" % e)
            return
        self.buf = b""
        self.pending = None
        self.sticky_sent = {}
        self.sent_dyn = None
        threading.Thread(target=self._drain_err, args=(self.proc,), daemon=True).start()

    def _drain_err(self, proc):
        try:
            for line in proc.stderr:
                ln = line.decode("utf-8", "replace").rstrip()
                if ln:
                    with self._lock:
                        self.error("[stderr] " + ln[:500])
        except (OSError, ValueError):
            pass

    def kill(self):
        p, self.proc = self.proc, None
        if p is None:
            return
        try:
            if sys.platform != "win32":
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except Exception:
                    p.kill()
            else:
                p.kill()
            p.wait(timeout=3)
        except Exception:
            pass
        for f in (p.stdin, p.stdout):
            try:
                f.close()
            except Exception:
                pass

    close = kill

    def _write(self, obj):
        if self.proc is None:
            raise BotDead("no process")
        data = json.dumps(obj, separators=(",", ":")).encode() + b"\n"
        try:
            self.proc.stdin.write(data)
        except (OSError, ValueError) as e:
            raise BotDead("the bot process is gone (%s)" % e)

    def _read(self, timeout):
        """the next line as a dict, or None on timeout; BotDead at EOF"""
        end = time.perf_counter() + timeout
        fd = self.proc.stdout.fileno()
        while True:
            i = self.buf.find(b"\n")
            if i >= 0:
                line, self.buf = self.buf[:i], self.buf[i + 1:]
                if len(line) > MAX_REPLY:
                    self.error("an answer was %d KB long (the limit is %d KB): ignored" % (len(line) >> 10, MAX_REPLY >> 10))
                    continue
                try:
                    m = json.loads(line)
                except Exception:
                    continue
                if isinstance(m, dict):
                    return m
                continue
            if len(self.buf) > MAX_REPLY * 4:
                self.buf = b""
                raise BotDead("the bot process wrote too much without a newline")
            left = max(0.0, end - time.perf_counter())
            r, _, _ = select.select([fd], [], [], left)       # (a zero timeout still polls the pipe once)
            if not r:
                return None
            chunk = os.read(fd, 1 << 16)
            if not chunk:
                raise BotDead("the bot process exited")
            self.buf += chunk

    def _answer(self, q, timeout):
        """wait for the answer to message q (older answers are dropped)"""
        end = time.perf_counter() + timeout
        while True:
            m = self._read(max(0.0, end - time.perf_counter()))
            if m is None:
                return None
            if m.get("type") == "fatal":
                raise BotDead(m.get("error") or "fatal error")
            if m.get("q") == q:
                return m
            if m.get("q") is not None and self.pending and m.get("q") == self.pending[0]:
                self.pending = None

    def _died(self, why):
        self.error(str(why))
        self.kill()
        if self.restarts < MAX_RESTARTS and self.track is not None:
            self.restarts += 1
            self.error("restarting the bot process (%d of %d)" % (self.restarts, MAX_RESTARTS))
            self.spawn()
            if self.proc is not None and self._init():
                return
        self.dead = True
        self.error("the bot is out for the rest of this event (it coasts)")

    # ---------------------------------------------------------------- the bot-module interface
    def init(self, track, params):
        self.track, self.params = track, params
        if not self._init():
            self.dead = True

    def _ahead_tables(self):
        c = self.course
        if c is None or not getattr(c, "ahead", None):
            return None
        try:
            A, wn = c.ahead, c.wn
            n = len(A[0])
            first = A[0][0]
            dkeys = [k for k, v in first.items() if isinstance(v, list)]
            keys = [k for k, v in first.items() if k != "ds" and not isinstance(v, list)]
            rows = [[A[j][0][k] for k in keys] for j in range(wn)]
            ds = [A[0][i]["ds"] for i in range(n)]
            for j in (0, wn // 3, wn - 1):                 # the layout we rebuild in the child: row j, sample i = row j+i
                for i in (1, n // 2, n - 1):
                    smp = A[j][i]
                    if smp["ds"] != ds[i] or [smp[k] for k in keys] != rows[(j + i) % wn] \
                            or any(smp[k] is not A[(j + i) % wn][0][k] for k in dkeys):
                        return None
            self.dkeys, self.n_ahead = dkeys, n
            self.sent_dyn = [None] * wn
            return {"keys": keys, "dyn": dkeys, "rows": rows, "ds": ds}
        except Exception:
            return None

    def _init(self):
        self.now = (0.0, "init")
        if self.proc is None:
            return False
        ah = self._ahead_tables()
        self.compact = ah is not None
        try:
            self._write({"type": "init", "code": self.code, "track": self.track, "params": self.params,
                         "name": self.name, "ahead": ah})
            end = time.perf_counter() + INIT_S
            while True:
                m = self._read(max(0.0, end - time.perf_counter()))
                if m is None:
                    raise BotDead("the script took more than %d s to load (init)" % INIT_S)
                if m.get("type") == "fatal":
                    self.printed(m.get("p"))
                    self.error("the script failed to load:\n" + str(m.get("error"))[-2000:])
                    self.kill()
                    return False
                if m.get("type") == "ready":
                    self.printed(m.get("p"))
                    self.API = str(m.get("api") or "")
                    self.has = set(x for x in (m.get("has") or []) if x in ("setup", "gate_pick"))
                    return True
        except BotDead as e:
            self.error(str(e))
            self.kill()
            return False

    def _hook(self, fn, ctx):
        if self.dead or self.proc is None or fn not in self.has:
            return None
        self.now = (0.0, str(ctx.get("phase", "")) if isinstance(ctx, dict) else "")
        if self.pending:                   # still on a late tick: give it a moment
            try:
                self._answer(-1, 1.0)
            except BotDead as e:
                self._died(e)
                return None
            self.pending = None
        c = dict(ctx) if isinstance(ctx, dict) else ctx
        if isinstance(c, dict):
            if c.get("track") is self.track:
                c["track"] = "__track__"
            if c.get("params") is self.params:
                c["params"] = "__params__"
        self.q += 1
        try:
            self._write({"q": self.q, "fn": fn, "ctx": c})
            m = self._answer(self.q, HOOK_S)
        except BotDead as e:
            self._died(e)
            return None
        except (TypeError, ValueError) as e:
            self.error("%s(): %s" % (fn, e))
            return None
        if m is None:
            self.error("%s() took more than %.0f s: skipped" % (fn, HOOK_S))
            self.pending = (self.q, time.perf_counter())
            return None
        self.printed(m.get("p"))
        if m.get("e"):
            self.error(m["e"])
        return m.get("r")

    def setup(self, ctx):
        return self._hook("setup", ctx)

    def gate_pick(self, ctx):
        return self._hook("gate_pick", ctx)

    def drive(self, state):
        """stage 0 (default): send the state and wait for the answer. With ParallelRace (run_event.py) every bot_tick
        runs twice: stage 1 sends the state to every bot process and replays the last answer, stage 2 collects the
        answers, so the bot processes think at the same time."""
        if self.stage == 1:
            self.sent = self._send_tick(state)
            return self.last
        if self.stage == 2:
            sent, self.sent = self.sent, None
            self.last = self._recv_tick(*sent) if sent else {}
            return self.last
        sent = self._send_tick(state)
        self.last = self._recv_tick(*sent) if sent else {}
        return self.last

    def _send_tick(self, state):
        """-> (q, t0) once the state is on its way, None to coast this tick"""
        if self.dead or self.proc is None:
            return None
        t0 = time.perf_counter()
        self.now = (state.get("t", 0.0), state.get("phase", ""))
        self.ticks += 1
        try:
            if self.pending:                               # the last answer is late: coast until it arrives
                if self._answer(-1, 0.0) is None and self.pending:
                    if t0 - self.pending[1] > HANG_S:
                        self._died("drive() hasn't answered for %.0f s: the process was killed" % HANG_S)
                    self.coasted += 1
                    return None
            if self.spent > BUDGET_S * self.ticks + BUDGET_SLACK:
                self.coasted += 1
                if self.coasted % 200 == 1:
                    self.error("over the time budget (%.1f ms per tick on average): coasting" % (1000 * BUDGET_S))
                return None
            self.q += 1
            self._write(self._tick_msg(self.q, state))
        except BotDead as e:
            self._died(e)
            return None
        finally:
            self.spent += time.perf_counter() - t0
        return self.q, t0

    def _recv_tick(self, q, t0):
        t1 = time.perf_counter()
        try:
            m = self._answer(q, max(0.02, t0 + TICK_S - t1))   # (a pause on our side isn't the bot's fault)
            if m is None and self.spikes > 0:      # a slow tick now and then (planning a jump...) is waited for
                self.spikes -= 1
                m = self._answer(q, max(0.0, t0 + SPIKE_S - time.perf_counter()))
        except BotDead as e:
            self._died(e)
            return {}
        finally:
            t2 = time.perf_counter()
            self.spent += t2 - t1
            if t2 - t0 > self.max_ms / 1000:
                self.max_ms = (t2 - t0) * 1000
        if m is None:
            self.pending = (q, t0)
            self.coasted += 1
            self.error("drive() took more than %d ms: coasting%s" % (round(TICK_S * 1000), "" if self.spikes else
                       " (and the %d slow ticks allowed per event are used up)" % SPIKES))
            return {}
        if m.get("p"):
            self.printed(m["p"])
        if m.get("e"):
            self.error(m["e"])
        o = m.get("o")
        return o if isinstance(o, dict) else {}

    def _tick_msg(self, q, state):
        s = {}
        msg = {"q": q, "s": s}
        k = None
        for key, v in state.items():
            if key in ("ahead", "mem"):
                continue
            if key in STICKY:
                if self.sticky_sent.get(key) is not v:
                    self.sticky_sent[key] = v
                    if k is None:
                        k = msg["k"] = {}
                    k[key] = v
                continue
            s[key] = v
        ahead = state.get("ahead")
        c = self.course
        if not self.compact or not isinstance(ahead, list):
            msg["a"] = ahead
            return msg
        wn = c.wn
        row = int(state["me"]["s"]) % wn
        base = c.ahead[row]
        if ahead is not base:                              # dirty goggles: noisy / blind samples
            if len(ahead) != len(base):
                msg["a"] = ahead
                return msg
            x = []
            for smp, b in zip(ahead, base):
                if smp is None:
                    x.append(0)
                elif smp is b:
                    x.append(None)
                else:
                    x.append({kk: vv for kk, vv in smp.items() if kk in b and not isinstance(vv, list) and vv != b[kk]})
            msg["x"] = x
        msg["r"] = row
        sent, dkeys = self.sent_dyn, self.dkeys
        d = None
        for i in range(len(base)):
            jj = row + i
            if jj >= wn:
                jj -= wn
            smp = base[i]
            cur = [smp[kk] for kk in dkeys]
            if sent[jj] != cur:
                sent[jj] = [list(v) for v in cur]
                if d is None:
                    d = msg["d"] = {}
                d[jj] = cur
        return msg


if __name__ == "__main__":
    _child_main()
