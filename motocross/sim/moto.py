"""Motocross physics v3 and the race loop (API "mx3", see SPEC.md; v2 bots still run).

2.5D: along the track (s), across it (d) and up (z), with full ballistic jumps. Physics at 50 Hz, bots at 20 Hz.

Ground: the handlebar counter-steers at speed (bars left -> the bike leans right -> it turns right) and steers
directly at walking pace or when the front wheel is locked in a deep rut. The lean sets the turning curvature;
the sideways load beyond the bank of a berm (or the wall of a rut) uses up grip, what is left drives and brakes.
An engine model (rpm, 5-speed automatic gearbox, ECU map, clutch, throttle lag, engine braking, stalling) drives
the rear wheel; too much drive on loose dirt spins it (slip ratio), wears the tyre and fishtails the bike.
Suspension compresses under braking, drive, bumps and landings: soft soaks braking bumps, stiff resists
bottoming on big landings and turns in quicker.

Air: no traction. Throttle spins the rear wheel up: nose up (unless the clutch is pulled), rear brake stops it:
nose down, lean_y moves the body for fine pitch, steer whips (yaws) the bike, lean_x rolls it. Steering on a
jump face lays the bike over at the lip: a scrub, less height, quicker back on the ground. Landings are judged on
pitch vs the landing slope, whip and roll, and impact speed vs the suspension.

Wear: every pass digs ruts (deepest in turns, under load) and builds braking bumps where riders brake hard,
on the 1 m x 17-bin grid of track.Track. A rut of the right depth is a little berm; a blown-out one is slow;
crossing one at an angle unsettles the bike. Braking bumps cut grip and buck the bike at speed.
"""
import math
import random
from array import array

from weather import Weather, grip_factors

G = 9.81
PHYS_HZ, BOT_HZ, FRAME_HZ, WEAR_HZ = 50, 20, 10, 10
MU = 0.85                       # loose dirt, fresh tyre, smooth ground
LEAN_MAX = math.radians(52)
LEAN_RATE = 2.6                 # rad/s at suspension_stiffness 0.5 (max roll rate)
ROLL_ACC = 14.0                 # rad/s^2: the most the rider can change the roll rate (lean has inertia)
SUSP_TRAVEL, SUSP_HZ, SUSP_ZETA = 0.30, 1.8, 0.45
STEER_LEAN, LEANX_LEAN = 0.88, 0.12   # share of LEAN_MAX that full steer / full lean_x ask for (at speed)
DIRECT_STEER = 0.55             # 1/m curvature at full lock when steering directly (low speed)
CS_V0, CS_SPAN = 1.5, 4.0       # counter-steering fades in from CS_V0 to CS_V0 + CS_SPAN m/s
DRAG, ROLL_RES = 0.0021, 0.25   # aero drag a = DRAG v^2 (CdA ~0.6 m^2 / 175 kg), rolling resistance on dirt (m/s^2)
FRONT_BRAKE, REAR_BRAKE = 0.95, 0.45  # share of mu g each can use
RPM_MAX, IDLE, STALL_RPM = 14000.0, 1700.0, 1300.0
GEAR_TOP = (12.0, 17.0, 23.0, 29.5, 36.5, 44.0)   # m/s at 12,500 rpm with gear_ratio 0.5: a 6-speed box
ENGINE_W = 38000.0              # ~51 hp at the rear wheel at full torque
A_GEAR1 = 12.0                  # m/s^2 at the rear wheel in 1st, full torque (traction- and wheelie-limited in practice)
A_MAX = 14.0
SHIFT_CUT = 0.06
AIR_THROTTLE, AIR_BRAKE, AIR_BODY, AIR_DAMP = 0.95, 1.2, 0.45, 0.3
AIR_WHIP, AIR_ROLL, AIR_SPIN_DAMP, AIR_RESTORE = 4.0, 4.0, 2.0, 0.8
TAKEOFF_SPIN = -0.2
SCRUB_CUT = 0.45                # a full scrub removes this share of the launch's vertical speed
CRASH_PITCH, HARD_PITCH = math.radians(40), math.radians(18)
CRASH_WHIP, HARD_WHIP = 0.45, 0.22
CRASH_ROLL, HARD_ROLL = 0.55, 0.3
DOWN_TIME = 3.0
RUT_MAX = 0.38
RUT_PASS, BUMP_PASS = 0.00085, 0.0032   # wear per pass at intensity 1
SLIDE_CRASH = 0.7
MASS0 = 175.0                   # bike + rider, kg
WARN_C, BOIL_C, BOIL_CAP_C = 110.0, 115.0, 128.0
PIT_IN, PIT_BOX, PIT_OUT, PIT_V = 15.0, 60.0, 115.0, 7.5
START_PAD = 12.0                # m of concrete/hardpack behind and past the gate: never wears
# crash bodies
BIKE_SLIDE_MU, RIDER_SLIDE_MU = 0.7, 1.3          # a tumbling body loses a lot more than a sliding bike
WALK_V, LIFT_T, REMOUNT_T = 2.5, 1.5, 1.0
CRASH_STATES = {None: 0, "ejected": 1, "tumbling": 2, "lying": 3, "walking": 4, "lifting": 5, "remounting": 6}
PIT_TIMES = {"goggles": 4.0, "repair": 8.0, "setup": 6.0, "tires": 15.0}
YELLOW_BEFORE, YELLOW_AFTER, YELLOW_AIR = 40.0, 10.0, 0.9
TRIMS = ("full_power", "cool_lean", "wet_traction")
PROTECTION = {"none": (1.0, 1.0), "mesh_sleeves": (0.90, 0.4), "rubber_covers": (0.75, 0.1)}   # airflow, clog gain
VISION = {"tear_offs_20": (20, 100), "laminated_14": (14, 100), "roll_off": (40, 70)}           # charges, metres seen

DEFAULT_SETUP = {"ecu_map": {"torque_curve": [.55, .65, .75, .85, .92, .97, 1, 1, .95, .85],
                             "throttle_response": 0.6, "engine_braking": 0.4, "rev_limiter": 12500},
                 "suspension_stiffness": 0.5, "gear_ratio": 0.5,
                 "tire_compound": "intermediate", "radiator_protection": "none", "cooling_package": "standard",
                 "mud_prep_kit": False, "vision_system": "tear_offs_20", "spring_preload_offset": 0.0}
CHOICES = {"tire_compound": ("hard", "intermediate", "soft_mud", "paddle"),
           "radiator_protection": tuple(PROTECTION), "cooling_package": ("standard", "high_pressure_cap", "oversized_rad"),
           "vision_system": tuple(VISION)}
DEFAULT_MEAN_TORQUE = sum(DEFAULT_SETUP["ecu_map"]["torque_curve"]) / 10

PARAMS = dict(g=G, mu=MU, lean_max=LEAN_MAX, lean_rate=LEAN_RATE, steer_lean=STEER_LEAN, leanx_lean=LEANX_LEAN,
              direct_steer=DIRECT_STEER, cs_v0=CS_V0, cs_span=CS_SPAN, drag=DRAG, roll_res=ROLL_RES,
              front_brake=FRONT_BRAKE, rear_brake=REAR_BRAKE, rpm_max=RPM_MAX, idle=IDLE, stall_rpm=STALL_RPM,
              gear_top=list(GEAR_TOP), a_gear1=A_GEAR1, air_throttle=AIR_THROTTLE, air_brake=AIR_BRAKE,
              air_body=AIR_BODY, air_damp=AIR_DAMP, air_whip=AIR_WHIP, air_roll=AIR_ROLL,
              air_spin_damp=AIR_SPIN_DAMP, air_restore=AIR_RESTORE, takeoff_spin=TAKEOFF_SPIN, scrub_cut=SCRUB_CUT,
              crash_pitch=CRASH_PITCH, hard_pitch=HARD_PITCH, crash_whip=CRASH_WHIP, crash_roll=CRASH_ROLL,
              down_time=DOWN_TIME, rut_max=RUT_MAX, phys_hz=PHYS_HZ, bot_hz=BOT_HZ, step=0.25,
              roll_accel_max=ROLL_ACC, susp_travel=SUSP_TRAVEL, susp_hz=SUSP_HZ,
              grip_tire=0.22, grip_rough=0.22, wheelbase=1.48, mass=MASS0, warn_c=WARN_C, boil_c=BOIL_C,
              boil_cap_c=BOIL_CAP_C, pit_times=PIT_TIMES)
PIT_LANE = dict(entry=PIT_IN, box=PIT_BOX, exit=PIT_OUT, speed_limit=PIT_V, side="right")
NAMES = ("throttle", "clutch", "front_brake", "rear_brake", "steer", "rider_lean_x", "rider_lean_y",
         "rider_pump", "radiator_fan_override")
FIELDS = ["s", "d", "z", "pitch", "roll", "yaw", "susp_f", "rpm", "tire",
          "v", "flags", "lap", "throttle", "brake", "steer", "susp_r", "gear", "down",
          "coolant", "mud", "stamina", "goggles", "clog", "rain",
          "rs", "rd", "rz", "rstate", "rpitch", "rroll", "ryaw",
          "clutch", "fbrake", "rbrake", "lean_x", "lean_y", "stance", "pump", "slip", "grip", "lat", "trim",
          "want_lean", "lim", "dust"]
SCALE = [4, 100, 100, 1000, 1000, 1000, 1000, 0.1, 1000, 100, 1, 1, 1000, 1000, 1000, 1000, 1, 100,
         10, 10, 1000, 1000, 1000, 1000,
         4, 100, 100, 1, 1000, 1000, 1000,
         1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1, 1000, 1, 1000]
AMA = [25, 22, 20, 18, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]


def _wrap(a):
    """An angle into -pi..pi (tumbling bodies spin past the Int16 range otherwise)."""
    return (a + math.pi) % (2 * math.pi) - math.pi


def clamp(x, lo, hi):
    return lo if x < lo else hi if x > hi else x


def clean_setup(raw):
    """A bot's setup with every value present and in range."""
    out = {k: v for k, v in DEFAULT_SETUP.items()}
    out["ecu_map"] = dict(DEFAULT_SETUP["ecu_map"])
    if not isinstance(raw, dict):
        return out
    em = raw.get("ecu_map") if isinstance(raw.get("ecu_map"), dict) else {}
    try:
        tc = [clamp(float(x), 0.0, 1.0) for x in em.get("torque_curve", out["ecu_map"]["torque_curve"])]
        if len(tc) == 10:
            out["ecu_map"]["torque_curve"] = tc
    except (TypeError, ValueError):
        pass
    for k, lo, hi in (("throttle_response", 0, 1), ("engine_braking", 0, 1), ("rev_limiter", 10500, 14000)):
        try:
            out["ecu_map"][k] = clamp(float(em.get(k, out["ecu_map"][k])), lo, hi)
        except (TypeError, ValueError):
            pass
    for k in ("suspension_stiffness", "gear_ratio"):
        try:
            out[k] = clamp(float(raw.get(k, out[k])), 0.0, 1.0)
        except (TypeError, ValueError):
            pass
    for k, opts in CHOICES.items():
        if raw.get(k) in opts:
            out[k] = raw[k]
    out["mud_prep_kit"] = bool(raw.get("mud_prep_kit", False))
    try:
        out["spring_preload_offset"] = clamp(float(raw.get("spring_preload_offset", 0.0)), -5.0, 15.0)
    except (TypeError, ValueError):
        pass
    return out


# ==================================================================== track data in plain lists (fast scalar access)
class Course:
    """Static track arrays as Python lists, the ahead samples, and the live wear grid."""

    def __init__(self, track):
        from track import NL
        self.track, self.L, self.n, self.NL = track, float(track.length), track.n, NL
        self.inv = 1.0 / 0.25
        self.z = [float(x) for x in track.z]
        n = self.n
        self.sl = [(self.z[(i + 1) % n] - self.z[i]) * 4.0 for i in range(n)]
        self.gam = [math.atan(x) for x in self.sl]
        self.cg = [math.cos(x) for x in self.gam]
        self.sg = [math.sin(x) for x in self.gam]
        self.k = [float(x) for x in track.kappa]
        self.hw = [float(x) / 2 for x in track.width]
        bw, bb = track.berm_w, track.berm_bank
        # berm: (threshold on d * outside, signed bank) per sample; outside = -sign(k)
        self.berm_out = [(-1.0 if k > 0 else 1.0) if k else 0.0 for k in self.k]
        # the berm band is measured from the turn's own width (Turn 8 runs into the widening start funnel)
        self.berm_in = [hw - bw for hw in self.hw]
        i = 0
        while i < n:
            if self.k[i]:
                j = i
                while j < n and self.k[j] == self.k[i]:
                    j += 1
                hw_turn = self.hw[(i + j) // 2]
                for m in range(i, j):
                    self.berm_in[m] = min(self.hw[m], hw_turn) - bw
                i = j
            else:
                i += 1
        # whoops: the suspension soaks most of each little face, the chassis follows a gentler line
        self.whoop = [False] * n
        for f in track.features:
            if f["peak"] < 0.7:
                for m in range(int(f["start"] * 4), int(f["end"] * 4) + 1):
                    self.whoop[m % n] = True
        bs = getattr(track, "bank_s", None)          # each turn's own berm: bowls steeper, off-cambers flat
        self.berm_bank = [math.copysign(float(bs[i]) if bs is not None else bb, k) if k else 0.0
                          for i, k in enumerate(self.k)]
        self.wn = track.wn
        self.rut = [[0.0] * NL for _ in range(self.wn)]
        self.bump = [[0.0] * NL for _ in range(self.wn)]
        self.lane_rut = [[0.0, 0.0, 0.0] for _ in range(self.wn)]
        self.lane_rough = [[0.0, 0.0, 0.0] for _ in range(self.wn)]
        self.dirty = set()
        tp = getattr(track, "pit_lane", None) or {}
        self.pit_lane = dict(PIT_LANE, **{k: tp[k] for k in ("entry", "box", "exit", "side", "offset") if k in tp})
        # dust: density 0..1 per 1 m row of the loop, raised by bikes on dry ground, settling in a few seconds
        self.dust = [0.0] * self.wn
        self.zero_row = [0.0] * NL
        self._build_ahead()
        self._add_spur(getattr(track, "spur", None))

    def _add_spur(self, sp):
        """The start straight that forks off the loop (SPEC 21): its samples are appended after the loop's, so a rider on
        it (s >= L, x = s - L metres from the gate) uses the same arrays through ix(s)."""
        self.n_loop = self.n
        self.Ls, self.merge_s, self.ns = 0.0, 0.0, 0
        self.spur_ahead = []
        if not sp or not len(sp.get("z", [])):
            return
        z = [float(x) for x in sp["z"]]
        ns = len(z)
        self.ns, self.Ls, self.merge_s = ns, float(sp.get("length", (ns - 1) / 4.0)), float(sp["merge_s"])
        kap = [float(x) for x in sp.get("kappa", [0.0] * ns)]
        wid = [float(x) for x in sp["width"]]
        for m in range(ns):
            slp = ((z[m + 1] - z[m]) * 4.0) if m + 1 < ns else (self.z[int(self.merge_s * 4) % self.n_loop] - z[m]) * 4.0
            g = math.atan(slp)
            self.z.append(z[m]); self.sl.append(slp); self.gam.append(g); self.cg.append(math.cos(g)); self.sg.append(math.sin(g))
            self.k.append(kap[m]); self.hw.append(wid[m] / 2.0)
            self.berm_out.append(0.0); self.berm_in.append(wid[m] / 2.0); self.berm_bank.append(0.0); self.whoop.append(False)
        # the bots' look-ahead from each metre of the spur: the spur, then the loop from the merge point
        empty3 = [0.0, 0.0, 0.0]
        for j in range(int(self.Ls) + 1):
            lst = []
            for k in range(100):
                x = j + k
                if x < self.Ls:
                    m = min(ns - 1, int(x * 4))
                    lst.append({"ds": float(k), "s": round(self.prog(self.L + x), 2), "z": round(z[m], 3),
                                "slope": round(self.sl[self.n_loop + m], 4), "curvature": kap[m],
                                "width": round(wid[m], 2), "berm": 0.0, "rut": empty3, "rough": empty3,
                                "moisture": empty3})
                else:
                    row = int(self.merge_s + (x - self.Ls)) % self.wn
                    src = self.ahead[row][0]
                    q = dict(src)
                    q["ds"] = float(k)
                    lst.append(q)
            self.spur_ahead.append(lst)

    # ---------------------------------------------------------------- spur-aware positions
    def on_spur(self, s):
        return s >= self.L

    def ix(self, s):
        """Sample index for a position on the loop (0 <= s < L) or the spur (s >= L)."""
        if s < self.L:
            return int(s * 4.0) % self.n_loop
        m = int((s - self.L) * 4.0)
        return self.n_loop + (m if m < self.ns else self.ns - 1)

    def prog(self, s):
        """Progress coordinate on the loop: the spur maps onto the stretch just before the merge point."""
        if s < self.L:
            return s
        return (self.merge_s - self.Ls + (s - self.L)) % self.L

    def gap(self, a, b):
        """How far b is ahead of a along the track (m, -L/2..L/2), spur included."""
        L = self.L
        return (self.prog(b) - self.prog(a) + L / 2) % L - L / 2

    def row(self, s):
        """Wear/dust row of a loop position; None on the spur (the spur doesn't wear)."""
        return None if s >= self.L else int(s) % self.wn

    def move(self, s, ds):
        """s moved by ds along the track (no lap counting): the spur runs into the loop at the merge point."""
        if s >= self.L:
            x = s - self.L + ds
            if x >= self.Ls:
                return (self.merge_s + (x - self.Ls)) % self.L
            return self.L + max(0.0, x)
        return (s + ds) % self.L

    def _build_ahead(self):
        """For each 1 m row: the next 100 samples (dicts shared between calls; rut/rough lists update in place)."""
        tr, wn, L = self.track, self.wn, self.L
        rows = []
        for j in range(wn):
            s = float(j)
            i = int(s * 4) % self.n
            k = self.k[i]
            hw = self.hw[i]
            berm = round(tr.bank(s, -math.copysign(hw - 1, k or 1)), 3)
            rows.append((round(s, 2), round(self.z[i], 3), round(self.sl[i], 4), k, round(hw * 2, 2), berm))
        dss = [float(k) for k in range(100)]
        self.ahead = []
        for j in range(wn):
            lst = []
            for k in range(100):
                jj = (j + k) % wn
                s, z, sl, kap, w, berm = rows[jj]
                lst.append({"ds": dss[k], "s": s, "z": z, "slope": sl, "curvature": kap, "width": w, "berm": berm,
                            "rut": self.lane_rut[jj], "rough": self.lane_rough[jj]})
            self.ahead.append(lst)

    # ---------------------------------------------------------------- lookups
    def idx(self, s):
        return self.ix(s)

    def height(self, s):
        if s >= self.L and self.ns:
            f = (s - self.L) * 4.0
            m = int(f)
            if m >= self.ns - 1:
                return self.z[self.n_loop + self.ns - 1]
            u = f - m
            a = self.n_loop + m
            return self.z[a] * (1 - u) + self.z[a + 1] * u
        n = self.n_loop if hasattr(self, "n_loop") else self.n
        f = (s % self.L) * 4.0
        i = int(f)
        u = f - i
        i %= n
        return self.z[i] * (1 - u) + self.z[(i + 1) % n] * u

    def wbin(self, d, hw):
        x = d / hw
        x = -1.0 if x < -1.0 else 1.0 if x > 1.0 else x
        return int((x + 1) * 0.5 * (self.NL - 1) + 0.5)

    # ---------------------------------------------------------------- wear
    def deposit(self, row, b, rut, bump):
        NL = self.NL
        R, B = self.rut[row], self.bump[row]
        for bb, w in ((b - 1, 0.35), (b, 1.0), (b + 1, 0.35)):
            if 0 <= bb < NL:
                if rut:
                    x = R[bb] + rut * w
                    R[bb] = RUT_MAX if x > RUT_MAX else x
                if bump:
                    x = B[bb] + bump * w
                    B[bb] = 1.0 if x > 1.0 else x
        self.dirty.add(row)

    def refresh_lanes(self):
        """Recompute the left/centre/right rut (deepest) and rough (mean) of the rows that changed."""
        for row in self.dirty:
            R, B = self.rut[row], self.bump[row]
            lr, lo = self.lane_rut[row], self.lane_rough[row]
            lr[0] = round(max(R[11:17]), 3); lr[1] = round(max(R[6:11]), 3); lr[2] = round(max(R[0:6]), 3)
            lo[0] = round(sum(B[11:17]) / 6, 3); lo[1] = round(sum(B[6:11]) / 5, 3); lo[2] = round(sum(B[0:6]) / 6, 3)
        self.dirty.clear()

    def groom(self, keep_ruts=0.85, keep_bumps=0.6):
        pad = int(START_PAD)
        for row in range(self.wn):
            R, B = self.rut[row], self.bump[row]
            k_r, k_b = (0.0, 0.0) if row < pad or row >= self.wn - 2 else (keep_ruts, keep_bumps)
            for b in range(self.NL):
                R[b] *= k_r
                B[b] *= k_b
            self.dirty.add(row)
        self.refresh_lanes()

    def snapshot_bytes(self):
        out = bytearray()
        for R in self.rut:
            out.extend(min(255, int(x / RUT_MAX * 255 + 0.5)) for x in R)
        for B in self.bump:
            out.extend(min(255, int(x * 255 + 0.5)) for x in B)
        if getattr(self, "wx", None) is not None:
            out.extend(self.wx.snapshot_bytes())
        return bytes(out)

    def sync_track(self):
        import numpy as np
        self.track.rut[:] = np.array(self.rut, np.float32)
        self.track.bump[:] = np.array(self.bump, np.float32)

    def load_from_track(self):
        self.rut = [[float(x) for x in row] for row in self.track.rut]
        self.bump = [[float(x) for x in row] for row in self.track.bump]
        self.dirty = set(range(self.wn))
        self.refresh_lanes()

    def summary(self):
        """Per-section wear: deepest rut, mean rut and rough on the most used third of the track."""
        out = []
        for sec in self.track.sections:
            a, b = int(sec["start"]), min(self.wn, int(sec["end"]) + 1)
            ruts = [max(self.rut[r]) for r in range(a, b)]
            rough = [max(self.bump[r]) for r in range(a, b)]
            out.append(dict(label=sec["label"], start=round(sec["start"], 1), end=round(sec["end"], 1),
                            rut_max=round(max(ruts), 3), rut_mean=round(sum(ruts) / len(ruts), 3),
                            rough_max=round(max(rough), 3), rough_mean=round(sum(rough) / len(rough), 3)))
        return out


# ==================================================================== rider
class Rider:
    def __init__(self, name, bot, color, number, gate, d0, setup, style=""):
        self.name, self.bot, self.color, self.number, self.gate, self.style = name, bot, color, number, gate, style
        self.rng = random.Random(name)
        self.api3 = getattr(bot, "API", "") == "mx3"      # v2 bots never get blind (None) look-ahead samples
        self.apply_setup(setup)
        self.reset(d0)
        self.mem, self.log, self.crashes, self.best_lap, self.lap_start = {}, [], 0, None, None
        self.lap_times = []
        self.fresh_moto(1.0, 21.0)

    def fresh_moto(self, stamina_max=1.0, ambient=21.0):
        """Washed bike, fresh tyre, full fuel and coolant, damage fixed: the start of a session."""
        self.tire, self.fuel = 1.0, 1.0
        self.coolant, self.coolant_level, self.clog, self.mud, self.dirt = ambient + 45.0, 1.0, 0.0, 0.0, 0.0
        self.heat = self.coolant / self.boil
        self.charges = self.charges_max
        self.stamina_max = self.stamina = self.stamina_min = stamina_max
        self.fatigue = 1.0 - self.stamina
        self.bent, self.leak, self.penalty, self.dnf = 0.0, False, 0.0, False
        self.steaming = False

    def apply_setup(self, setup):
        self.setup = clean_setup(setup)
        em = self.setup["ecu_map"]
        self.curve = em["torque_curve"]
        self.tau = 0.30 - 0.25 * em["throttle_response"]
        self.eb = em["engine_braking"]
        self.lim = em["rev_limiter"]
        self.stiff = self.setup["suspension_stiffness"]
        fin = 0.85 + 0.3 * self.setup["gear_ratio"]
        self.kg = [12500.0 / vt * fin for vt in GEAR_TOP]           # rpm per m/s of rear wheel speed
        # m/s^2 per unit torque: constant power across the gears (P / (m v_top)), capped low down where traction rules
        self.ag = [min(A_MAX, ENGINE_W / (MASS0 * (12500.0 / kg))) for kg in self.kg]
        self.aggr = (sum(self.curve) / 10 / DEFAULT_MEAN_TORQUE) * (0.6 + 0.4 * self.lim / 12500)
        st = self.setup
        self.compound = st["tire_compound"]
        self.air_prot, self.clog_gain = PROTECTION[st["radiator_protection"]]
        cp = st["cooling_package"]
        self.boil = BOIL_CAP_C if cp == "high_pressure_cap" else BOIL_C
        self.rad_cool = 1.3 if cp == "oversized_rad" else 1.0
        self.rad_kg = 3.0 if cp == "oversized_rad" else 0.0
        self.mud_catch = (1.2 if cp == "oversized_rad" else 1.0) * (0.6 if st["mud_prep_kit"] else 1.0)
        self.prep = st["mud_prep_kit"]
        self.charges_max, self.vis_range = VISION[st["vision_system"]]
        self.preload = st["spring_preload_offset"]
        self.stiff0 = self.stiff
        if not hasattr(self, "charges"):
            self.charges = self.charges_max

    def reset(self, d0, s0=0.5):
        self.s, self.d, self.z = s0, d0, 0.0
        self.v, self.psi, self.roll = 0.0, 0.0, 0.0
        self.air, self.vx, self.vz = False, 0.0, 0.0
        self.pitch, self.pitch_rate, self.roll_rate, self.whip, self.whip_rate = 0.0, 0.0, 0.0, 0.0, 0.0
        self.down, self.recover, self.slide, self.slip = 0.0, 0.0, 0.0, 0.0
        self.lap, self.dist, self.finished = 0, 0.0, None
        self.rpm, self.gear, self.thr, self.stalled, self.stall_t, self.shift_t = IDLE, 1, 0.0, False, 0.0, 0.0
        self.e_hist = 1.0                     # clutch engagement 0.2 s ago (dump detection)
        self.susp_f, self.susp_r = 0.3, 0.3
        self.c = dict.fromkeys(NAMES, 0.0)
        self.face_steer, self.face_back, self.airtime, self.scrub = 0.0, 0.0, 0.0, 0.0
        self.a_brk, self.a_drv, self.lat = 0.0, 0.0, 0.0
        self.w_rut, self.w_bump, self.w_n, self.w_row = 0.0, 0.0, 0, int(s0)
        self.noise, self.rut_here, self.rough_here, self.wheelie = 0.0, 0.0, 0.0, False
        self.moist_here, self.roost, self.stance, self.pump, self.stance_auto = 0.0, 0.0, 0.0, 0.0, True
        self.gslope = 0.0
        self.susp_fv = self.susp_rv = self.agf = self.agr = self.wpitch = self.wpitch_v = 0.0
        self.vgf = self.vgr = None
        self.want_lean, self.lat_ratio = 0.0, 0.0
        self.on_edge, self.dust_here = False, 0.0
        self.crash_state, self.bike_air, self.state_t, self.lie_t = None, False, 0.0, 0.0
        self.rs, self.rd, self.rz = s0, d0, 0.0
        self.rpitch = self.rroll = self.ryaw = 0.0
        self.bvs = self.bvd = self.bvz = self.broll_rate = self.bpitch_rate = self.byaw_rate = 0.0
        self.rvs = self.rvd = self.rvz = self.rpitch_rate = self.rroll_rate = self.ryaw_rate = 0.0
        self.trim, self.clear_prev, self.shake_prev, self.shake_cd = "full_power", False, False, 0.0
        self.pit_req, self.pit_state, self.pit_timer, self.pit_hold, self.pit_actions = None, None, 0.0, 0.0, []
        self.yellows_hit = set()
        self.stance_cmd, self.pit_setup, self.wear_f, self.drive_f, self.grip_f = None, None, 1.0, 1.0, 1.0


# ==================================================================== race
class Race:
    """mode "moto": 30:00 clock + 2 laps; "laps": first to `laps`; "qual": everyone alone (invisible), `laps` each."""

    def __init__(self, course, riders, mode="moto", phase="moto1", clock=1800.0, extra_laps=2, laps=2,
                 gate_at=3.0, wear=True, record=True, wear_every=60.0, seed=1, weather=None):
        self.c, self.riders, self.mode, self.phase = course, riders, mode, phase
        if weather is None:
            weather = getattr(course, "wx", None) or Weather("clear", course.wn, course.NL, seed)
        course.wx = self.wx = weather
        if getattr(course, "ahead_wx", None) is not weather:     # look-ahead samples share the weather's lane lists
            wn, lanes = course.wn, weather.lanes
            for j, lst in enumerate(course.ahead):
                for k, smp in enumerate(lst):
                    smp["moisture"] = lanes[(j + k) % wn]
            for lst in course.spur_ahead:
                for smp in lst:
                    smp["moisture"] = lanes[int(smp["s"]) % wn]
            course.ahead_wx = weather
        self.heat_wx = weather.ambient > 30
        self._dust_rows = set()
        course.dust[:] = [0.0] * course.wn
        self.rain_timeline, self.yellow = [], []          # yellow: [s_down, until_t]
        self.wx_info = weather.info(phase, 0.0, clock)
        self.rain_prev = weather.rain_at(phase, 0.0, clock)
        weather.rain = self.rain_prev
        self.clock, self.extra_laps, self.laps, self.gate_at = clock, extra_laps, laps, gate_at
        self.wear_on, self.record, self.wear_every = wear, record, wear_every
        self.t, self.events, self.done_at, self.finish_lap = 0.0, [], None, None
        self.clock_out = False
        self.frames = array("h")
        self.n_frames = 0
        self.wear_snaps = []
        self.leader = None
        self.rng = random.Random(seed)
        self.order_cache = list(riders)
        self.pos = {id(r): i + 1 for i, r in enumerate(riders)}
        for r in riders:
            if course.ns and r.s < 2.0 and not r.lap and not r.dist:     # a standing start: from the gate on the start fork
                r.s = course.L + r.s
                r.rs = r.s
            r.z = course.height(r.s)
            r.lap_start = gate_at

    # ---------------------------------------------------------------- events
    def event(self, kind, r, text, **kw):
        self.events.append(dict(t=round(self.t, 2), kind=kind, rider=r.name if r else None,
                                text=text, **kw))

    def crash(self, r, why):
        if r.down > 0:          # already on the ground: a second hit just adds to the slide
            return
        speed = r.v if not r.air else math.hypot(r.vx, r.vz)
        self._eject(r, why, speed)
        r.crashes += 1
        r.rpm, r.thr = IDLE, 0.0
        r.slip = r.slide = 0.0
        r.stamina = max(0.0, r.stamina - 0.015)
        hard = clamp(speed / 15.0, 0.0, 1.5)
        dmg = []
        if r.rng.random() < 0.06 + 0.08 * hard:
            r.bent = clamp(r.bent + r.rng.choice((-1, 1)) * r.rng.uniform(0.04, 0.12), -0.15, 0.15)
            dmg.append("bent bars")
        if not r.leak and r.rng.random() < 0.015 + 0.04 * hard:
            r.leak = True
            dmg.append("radiator leak")
        self.event("crash", r, "%s: %s%s" % (r.name, why, (" (" + ", ".join(dmg) + ")") if dmg else ""), why=why,
                   s=round(r.s, 1), section=self.c.track.section(r.s), lap=r.lap + 1, damage=dmg)

    def _eject(self, r, why, speed):
        """The rider leaves the bike: both become bodies (track coords, velocities along s, d, z)."""
        c = self.c
        rng = r.rng
        i = c.ix(r.s)
        if r.air:
            bvs, bvz = r.vx, r.vz
        else:
            bvs, bvz = r.v * c.cg[i], r.v * c.sg[i]
        bvd = r.v * math.sin(r.psi) if not r.air else 0.0
        side = math.copysign(1.0, r.roll or (rng.random() - 0.5))
        # bike: keeps most of its momentum, falls onto its side, may cartwheel when fast
        r.bvs, r.bvd, r.bvz = bvs * 0.9, bvd + side * rng.uniform(0.3, 1.2), max(bvz, 0.0) * 0.5
        r.bike_air = r.air or bvz > 1.0
        r.broll_rate = side * rng.uniform(2.0, 4.0)
        r.bpitch_rate = (rng.uniform(-1, 1) * min(6.0, speed * 0.35)) if speed > 9 else 0.0
        r.byaw_rate = rng.uniform(-1.5, 1.5) * min(1.0, speed / 10.0)
        # rider: thrown; over the bars on nose-dives, cased jumps and hits from behind
        otb = why in ("NOSE-DIVE", "CASED IT", "FLAT LANDING", "OVERJUMPED TO FLAT") or why.startswith("TAKEN OUT") \
            or why.startswith("HIT ") or why.startswith("RAN OVER")
        loop = why == "LOOPED OUT"
        kick_up = rng.uniform(1.0, 2.5) + (min(4.0, speed * 0.2) if otb else 0.0)
        fwd = 1.05 if otb else 0.8 if loop else 0.9
        r.rs, r.rd, r.rz = r.s, r.d, r.z + 1.0
        r.rvs = bvs * fwd + rng.uniform(-0.5, 0.5)
        r.rvd = bvd + side * rng.uniform(0.5, 2.0) + rng.uniform(-0.8, 0.8)
        r.rvz = max(bvz, 0.0) * 0.7 + kick_up
        r.rpitch, r.rroll, r.ryaw = r.pitch, r.roll, r.psi
        r.rpitch_rate = (rng.uniform(4, 9) if otb else -rng.uniform(2, 5) if loop else rng.uniform(-3, 3)) \
            * min(1.0, speed / 8.0 + 0.3)
        r.rroll_rate = side * rng.uniform(1.0, 5.0) * min(1.0, speed / 8.0 + 0.3)
        r.ryaw_rate = rng.uniform(-2, 2)
        r.crash_state = "ejected"
        r.lie_t = 0.6 + 1.6 * rng.random() * min(1.0, speed / 15.0) + 0.8 * r.fatigue
        r.state_t = 0.0
        r.air, r.v, r.vx, r.vz = False, 0.0, 0.0, 0.0
        r.pitch_rate = r.roll_rate = r.whip = r.whip_rate = 0.0
        r.down = 3.0 + speed * 0.15
        if self.mode != "qual":
            self.yellow.append([r.s, self.t + 2.0, r])

    def _bodies_step(self, r, dt):
        """A crashed rider: the bike slides and settles, the rider flies, tumbles, lies, walks back and remounts."""
        c = self.c
        L = c.L
        # ---- the bike
        gz = c.height(r.s)
        if r.bike_air:
            r.bvz -= G * dt
            r.z += r.bvz * dt
            if r.z <= gz:
                r.z = gz
                r.bike_air = False
                r.bvz = 0.0
                r.bvs *= 0.7
                r.bpitch_rate *= 0.4
        else:
            sp = math.hypot(r.bvs, r.bvd)
            if sp > 0:
                dec = BIKE_SLIDE_MU * G * dt
                k = max(0.0, sp - dec) / sp
                r.bvs *= k
                r.bvd *= k
            # downhill: gravity pulls a sliding bike along the slope
            i = c.ix(r.s)
            r.bvs -= G * c.sg[i] * 0.4 * dt if sp > 0.2 else 0.0
            r.z = gz
        r.s = c.move(r.s, r.bvs * dt)
        r.d += r.bvd * dt
        hw = c.hw[c.ix(r.s)]
        if abs(r.d) > hw + 2.5:         # into the fence / tuff blocks
            r.d = math.copysign(hw + 2.5, r.d)
            r.bvd = 0.0
            r.bvs *= 0.5
        r.roll += r.broll_rate * dt
        if not r.bike_air and abs(r.roll) >= 1.4:
            r.roll = math.copysign(1.4, r.roll)
            r.broll_rate = 0.0
        r.pitch += r.bpitch_rate * dt
        r.psi += r.byaw_rate * dt
        if not r.bike_air:
            r.bpitch_rate *= max(0.0, 1 - 3.0 * dt)
            r.byaw_rate *= max(0.0, 1 - 2.0 * dt)
            gam = c.gam[c.ix(r.s)]
            if abs(r.bpitch_rate) < 0.5:
                r.pitch += (gam - r.pitch) * min(1.0, 4 * dt)
        # ---- the rider
        st = r.crash_state
        r.state_t += dt
        rgz = c.height(r.rs)
        if st in ("ejected", "tumbling"):
            if r.rz > rgz + 0.05 or r.rvz > 0:
                r.rvz -= G * dt
                r.rz += r.rvz * dt
                if r.rz <= rgz:
                    r.rz = rgz
                    if r.rvz < -2.0:            # bounce and tumble
                        r.rvz = -r.rvz * 0.25
                        r.rvs *= 0.75
                        r.rvd *= 0.75
                        r.rpitch_rate *= 0.7
                        r.rroll_rate *= 0.7
                        r.crash_state = "tumbling"
                    else:
                        r.rvz = 0.0
                        r.crash_state = "tumbling"
            else:
                r.rz = rgz
                sp = math.hypot(r.rvs, r.rvd)
                if sp > 0:
                    k = max(0.0, sp - RIDER_SLIDE_MU * G * dt) / sp
                    r.rvs *= k
                    r.rvd *= k
                r.rpitch_rate *= max(0.0, 1 - 2.5 * dt)
                r.rroll_rate *= max(0.0, 1 - 2.5 * dt)
                if sp < 0.3:
                    r.crash_state, r.state_t = "lying", 0.0
                    r.rvs = r.rvd = 0.0
            r.rs = c.move(r.rs, r.rvs * dt)
            r.rd += r.rvd * dt
            rhw = c.hw[c.ix(r.rs)]
            if abs(r.rd) > rhw + 3.0:
                r.rd = math.copysign(rhw + 3.0, r.rd)
                r.rvd = 0.0
            r.rpitch += r.rpitch_rate * dt
            r.rroll += r.rroll_rate * dt
            r.ryaw += r.ryaw_rate * dt
        elif st == "lying":
            r.rz = rgz
            r.rpitch += (round(r.rpitch / math.pi) * math.pi - r.rpitch) * min(1.0, 3 * dt)     # flat on back/front
            if r.state_t > r.lie_t:
                r.crash_state, r.state_t = "walking", 0.0
                r.rpitch, r.rroll = 0.0, 0.0
        elif st == "walking":
            ds = c.gap(r.rs, r.s)
            dd = r.d - r.rd
            dist = math.hypot(ds, dd)
            if dist < 0.8 and not r.bike_air and abs(r.bvs) + abs(r.bvd) < 0.5:
                r.crash_state, r.state_t = "lifting", 0.0
            else:
                step = min(dist, WALK_V * (1 - 0.4 * r.fatigue) * dt)
                if dist > 1e-6:
                    r.rs = c.move(r.rs, ds / dist * step)
                    r.rd += dd / dist * step
                    r.ryaw = math.atan2(dd, ds)
            r.rz = c.height(r.rs)
        elif st == "lifting":
            r.rz = rgz
            r.roll += (0.0 - r.roll) * min(1.0, 2.5 * dt)
            r.pitch += (c.gam[c.ix(r.s)] - r.pitch) * min(1.0, 3 * dt)
            if r.state_t > LIFT_T:
                r.crash_state, r.state_t = "remounting", 0.0
                r.roll = 0.0
                r.psi = 0.0
        elif st == "remounting":
            r.rs, r.rd, r.rz = r.s, r.d, r.z + 0.6 * min(1.0, r.state_t / REMOUNT_T)
            if r.state_t > REMOUNT_T:
                self._remount(r)
                return
        # estimate of the time left on the ground (bots read me.down / riders[].down)
        if st in ("ejected", "tumbling"):
            est = r.lie_t + 3.0 + LIFT_T + REMOUNT_T
        elif st == "lying":
            est = max(0.0, r.lie_t - r.state_t) + 2.0 + LIFT_T + REMOUNT_T
        elif st == "walking":
            est = abs(c.gap(r.rs, r.s)) / WALK_V + LIFT_T + REMOUNT_T
        elif st == "lifting":
            est = LIFT_T - r.state_t + REMOUNT_T
        else:
            est = REMOUNT_T - r.state_t
        r.down = max(0.05, est)

    def penalize(self, r, sec, why):
        r.penalty += sec
        self.event("penalty", r, "%s: +%.0f s stop-and-go, %s" % (r.name, sec, why), seconds=sec, why=why,
                   owed=r.penalty)

    def in_yellow(self, s):
        L = self.c.L
        for s0, until, *_ in self.yellow:
            ds = self.c.gap(s0, s)
            if -YELLOW_BEFORE <= ds <= YELLOW_AFTER:
                return s0
        return None

    # ---------------------------------------------------------------- bot interface
    def order(self):
        return sorted(self.riders, key=lambda r: (-r.lap, r.finished if r.finished is not None else 1e9, -r.dist))

    def race_info(self, r):
        if self.mode == "moto":
            left = max(0.0, self.gate_at + self.clock - self.t)
            ltg = None
            if self.finish_lap is not None:
                ldr = self.order_cache[0]
                ltg = max(0, self.finish_lap - ldr.lap)
            return dict(clock_left=round(left, 2), laps_to_go=ltg, lap_length=self.c.L, gate=r.gate,
                        yellow_zones=self.yellow_zones())
        return dict(clock_left=None, laps_to_go=max(0, self.laps - r.lap), lap_length=self.c.L, gate=r.gate,
                    yellow_zones=[])

    def yellow_zones(self):
        L = self.c.L
        return [[round((s0 - YELLOW_BEFORE) % L, 1), round((s0 + YELLOW_AFTER) % L, 1)] for s0, *_ in self.yellow]

    def state_for(self, r, near):
        c = self.c
        i = c.idx(r.s)
        ground = c.z[i]
        on_spur = r.s >= c.L
        me = dict(name=r.name, s=c.prog(r.s), on_spur=on_spur, spur_x=(r.s - c.L) if on_spur else None, d=r.d, lap=r.lap, position=self.pos[id(r)], speed=r.v,
                  vx=r.vx if r.air else r.v * c.cg[i], vz=r.vz if r.air else r.v * c.sg[i],
                  slip_ratio=r.slip, pitch=r.pitch, roll=r.roll, yaw=r.psi + r.whip,
                  pitch_rate=r.pitch_rate, roll_rate=r.roll_rate, yaw_rate=r.whip_rate,
                  susp_front=r.susp_f, susp_rear=r.susp_r, airborne=r.air, height=r.z - ground, z=r.z,
                  rpm=0.0 if r.stalled else r.rpm, gear=r.gear, engine_temp=r.heat, fuel=r.fuel,
                  tire_grip=r.tire, fatigue=r.fatigue, down=max(0.0, r.down), stalled=r.stalled,
                  slope=c.sl[i], half_width=c.hw[i], rut=r.rut_here, rough=r.rough_here,
                  sliding=r.slide, recovering=r.recover > 0,
                  coolant_temp_c=round(r.coolant, 2), boil_c=r.boil, is_steaming=r.steaming,
                  coolant_level=round(r.coolant_level, 4), radiator_clog_pct=round(r.clog, 4),
                  packed_mud_kg=round(r.mud, 3), surface_moisture=round(r.moist_here, 3),
                  goggle_dirt_pct=round(r.dirt, 4), tear_offs_remaining=r.charges, stamina=round(r.stamina, 4),
                  stamina_max=r.stamina_max, damage=dict(bent_bars=round(r.bent, 3), radiator_leak=r.leak),
                  penalty_owed=r.penalty, in_pit=r.pit_state is not None, dnf=r.dnf, ecu_trim_mode=r.trim,
                  tire_compound=r.compound, roost=round(r.roost, 3), surface_grip=round(r.grip_f, 3),
                  crash_state=r.crash_state, dust=round(r.dust_here, 3))
        if r.s >= c.L:
            ahead = c.spur_ahead[min(len(c.spur_ahead) - 1, int(r.s - c.L))]
        else:
            ahead = c.ahead[int(r.s) % c.wn]
        if r.dirt > 0.05 or r.vis_range < 100 or r.dust_here > 0.05:
            ahead = self._blurred(r, ahead)
        row0 = int(c.prog(r.s)) % c.wn
        D = c.dust
        dust_ahead = D[row0:row0 + 100] if row0 + 100 <= c.wn else D[row0:] + D[:row0 + 100 - c.wn]
        return dict(t=round(self.t, 3), go=self.t >= self.gate_at, phase=self.phase, me=me, dust_ahead=dust_ahead,
                    ahead=ahead, riders=near, race=self.race_info(r), mem=r.mem,
                    params=PARAMS, weather=self.wx_info, pit_lane=self.c.pit_lane)

    def _blurred(self, r, ahead):
        """Dirty goggles: noisy terrain and a blind far end."""
        dirt = max(r.dirt, 0.8 * r.dust_here)
        n_vis = max(5, int((1.0 - r.dirt) * (1.0 - 0.7 * r.dust_here) * r.vis_range)) if r.api3 else 100
        if dirt <= 0.05:
            return ahead[:n_vis] + [None] * (100 - n_vis)
        g = r.rng.gauss
        sz, ssl, sk = 0.35 * dirt, 0.2 * dirt, 0.012 * dirt
        out = []
        for smp in ahead[:n_vis]:
            q = dict(smp)
            q["z"] = smp["z"] + g(0.0, sz)
            q["slope"] = smp["slope"] + g(0.0, ssl)
            if smp["curvature"]:
                q["curvature"] = smp["curvature"] + g(0.0, sk)
            out.append(q)
        return out + [None] * (100 - n_vis)

    def bot_tick(self):
        c, L = self.c, self.c.L
        self.order_cache = self.order()
        for p, r in enumerate(self.order_cache, 1):
            self.pos[id(r)] = p
        if self.mode != "qual" and self.order_cache:
            ldr = self.order_cache[0]
            if self.leader is not None and ldr is not self.leader and self.t > self.gate_at + 5:
                self.event("pass_lead", ldr, "%s takes the lead" % ldr.name, lap=ldr.lap + 1)
            self.leader = ldr
        # who is near whom: one sorted sweep
        live = [r for r in self.riders if r.finished is None and not r.dnf] if self.mode != "qual" else []
        live.sort(key=lambda r: c.prog(r.s))
        n = len(live)
        near_of = {}
        for a, r in enumerate(live):
            near = []
            if n > 1:
                for step in (1, -1):
                    for m in range(1, n):
                        o = live[(a + step * m) % n]
                        if o is r:
                            break
                        ds = c.gap(r.s, o.s)
                        if ds * step < 0 or abs(ds) > 80:
                            break
                        if o.pit_state is not None:
                            continue
                        item = dict(name=o.name, ds=round(ds, 2), d=round(o.d, 2), speed=round(o.v, 2),
                                    airborne=o.air, down=o.down > 0, _r=o)
                        if o.down > 0:
                            rds = c.gap(r.s, o.rs)
                            item["bodies"] = [dict(kind="bike", ds=round(ds, 2), d=round(o.d, 2)),
                                              dict(kind="rider", ds=round(rds, 2), d=round(o.rd, 2),
                                                   state=o.crash_state)]
                        near.append(item)
            near_of[id(r)] = near
        for r in self.riders:            # roost: the nearest rider just ahead on the gas, in line with us
            ro = 0.0
            if not r.air and r.pit_state is None:
                for o in near_of.get(id(r), ()):
                    if 0.5 < o["ds"] < 12.0 and abs(o["d"] - r.d) < 1.2 and not o["airborne"] and not o["down"]:
                        ob = o["_r"]
                        x = ob.thr * (1 - o["ds"] / 12.0) * min(1.0, ob.v / 8.0)
                        if x > ro:
                            ro = x
            r.roost = ro
        for near in near_of.values():
            for o in near:
                o.pop("_r", None)
        for r in self.riders:
            if r.down > 0 or r.finished is not None or r.dnf:
                continue
            try:
                out = r.bot.drive(self.state_for(r, near_of.get(id(r), []))) or {}
            except Exception as e:      # a broken bot just coasts (Pitwall shows the error to its owner)
                out = {}
                if len(r.log) < 5:
                    r.log.append("error: %r" % e)
            cc = r.c
            for k in NAMES:
                try:
                    x = float(out.get(k, 0.0))
                except (TypeError, ValueError, AttributeError):
                    x = 0.0
                if x != x:
                    x = 0.0
                cc[k] = clamp(x, -1.0, 1.0) if k in ("steer", "rider_lean_x", "rider_lean_y") else clamp(x, 0.0, 1.0)
            if not isinstance(out, dict):
                out = {}
            self._extra_controls(r, out)
            if r.fatigue > 0:
                r.noise = r.rng.gauss(0.0, 0.035 * r.fatigue)
            if r.stamina < 0.3:          # arm pump: imprecise brakes and clutch
                tired = (0.3 - r.stamina) / 0.3
                cc["front_brake"] = clamp(cc["front_brake"] + r.rng.gauss(0.0, 0.12 * tired), 0.0, 1.0)
                cc["clutch"] = clamp(cc["clutch"] + r.rng.gauss(0.0, 0.08 * tired), 0.0, 1.0)

    def _extra_controls(self, r, out):
        st = out.get("rider_stance")
        try:
            r.stance_cmd = None if st is None else clamp(float(st), 0.0, 1.0)
        except (TypeError, ValueError):
            r.stance_cmd = None
        tm = out.get("ecu_trim_mode")
        if tm in TRIMS:
            r.trim = tm
        cv = bool(out.get("clear_vision"))
        if cv and not r.clear_prev and r.charges > 0:
            r.charges -= 1
            if r.setup["vision_system"] == "tear_offs_20" and self.wx.rain > 0.3 and r.rng.random() < 0.3:
                r.charges = max(0, r.charges - r.rng.choice((1, 2)))     # water got between the layers
            r.dirt = 0.03 if r.setup["vision_system"] == "roll_off" else 0.0
        r.clear_prev = cv
        sh = bool(out.get("mud_shake_impulse"))
        if sh and not r.shake_prev and r.air and r.shake_cd <= 0:
            shed = r.mud * 0.35
            r.mud -= shed
            r.roll_rate += r.rng.uniform(-1.4, 1.4)
            r.whip_rate += r.rng.uniform(-1.2, 1.2)
            r.shake_cd = 1.0
        r.shake_prev = sh
        if "pit" in out:
            p = out.get("pit")
            if isinstance(p, dict) and p.get("actions"):
                r.pit_req = p
            elif p is False:
                r.pit_req = None

    # ---------------------------------------------------------------- physics
    def step(self, dt):
        go = self.t >= self.gate_at
        amb = self.wx.ambient
        for r in self.riders:
            if r.dnf:
                continue
            if r.finished is not None:
                self._coast(r, dt)
                continue
            if r.down > 0:
                self._bodies_step(r, dt)
                self._thermal(r, dt, amb, 0.0)
                continue
            if not go:
                self._gate(r, dt)
                continue
            if r.pit_state is not None:
                self._pit(r, dt)
                self._thermal(r, dt, amb, 0.0)
                continue
            self._body(r, dt)
            s_before = r.s
            if r.air:
                self._air(r, dt)
            else:
                self._ground(r, dt)
            if r.recover > 0:
                r.recover -= dt
            if r.shake_cd > 0:
                r.shake_cd -= dt
            # tyre, coolant, fuel, mud, goggles, stamina
            load = r.thr * (r.rpm / 12500.0) * (0.3 if r.air or r.c["clutch"] > 0.5 else 1.0)   # free-revving: little load
            r.fuel = max(0.0, r.fuel - dt * 7.0e-4 * (0.15 + load * r.aggr))
            r.tire = max(0.0, r.tire - dt * r.wear_f * (3.0e-5 * load * r.aggr + 1.6e-3 * r.slip + 4e-4 * r.slide))
            self._thermal(r, dt, amb, load)
            if r.dnf:
                continue
            self._mud(r, dt)
            self._stamina(r, dt, amb)
            if r.pit_req is not None and r.down <= 0 and not r.air and s_before < self.c.pit_lane["entry"] <= r.s \
                    and r.finished is None and self.mode != "qual":
                self._pit_enter(r)
        if self.yellow:
            for y in self.yellow:           # a yellow stays out while its rider is still down
                if len(y) > 2 and y[2].down > 0:
                    y[0], y[1] = y[2].s, max(y[1], self.t + 2.0)
            self.yellow = [y for y in self.yellow if y[1] > self.t]
        if self.mode != "qual":
            self._contacts()
        self.t += dt

    def _body(self, r, dt):
        """Stance, pump and the bike's ride height (stiffness from setup, preload and the mud's weight)."""
        tau = 0.12 if r.stamina >= 0.3 else 0.12 + 0.5 * (0.3 - r.stamina) / 0.3
        if r.stance_cmd is None:     # auto: stand on rough ground, in whoops and in the air
            want = 1.0 if (r.air or r.rough_here > 0.08 or self.c.whoop[self.c.ix(r.s)]) else 0.0
        else:
            want = r.stance_cmd
        a = min(1.0, dt / tau)
        r.stance += (want - r.stance) * a
        r.pump += (r.c["rider_pump"] - r.pump) * a
        r.stiff = clamp(r.stiff0 + 0.012 * r.preload - 0.01 * r.mud, 0.0, 1.0)

    def _thermal(self, r, dt, amb, load):
        """Coolant temperature: heat in from the engine, out through the radiator with the airflow."""
        heat_in = 0.25 + 0.65 * min(1.0, r.rpm / 12500.0) + 2.0 * load * r.aggr
        if r.trim == "cool_lean":
            heat_in *= 0.7
        flow = (0.6 + r.v / 15.0) * r.air_prot * r.rad_cool * (1.0 - 0.85 * r.clog) \
            * (0.4 + 0.6 * r.coolant_level) + 0.5 * r.c["radiator_fan_override"]
        r.coolant += (heat_in - 0.016 * flow * (r.coolant - amb)) * 0.5 * dt      # thermal mass: ~1 min to settle
        if r.leak:
            r.coolant_level = max(0.0, r.coolant_level - 0.0015 * dt)
        steam = r.coolant >= r.boil
        if steam:
            r.coolant_level = max(0.0, r.coolant_level - 0.003 * (1.0 + min(3.0, (r.coolant - r.boil) / 10.0)) * dt)
            if not r.steaming and self.mode != "qual":
                self.event("steam", r, "%s is boiling over" % r.name, s=round(r.s, 1))
        r.steaming = steam
        r.heat = r.coolant / r.boil
        if r.coolant_level <= 0.0 and not r.dnf:
            r.dnf, r.v, r.air = True, 0.0, False
            hw = self.c.hw[self.c.ix(r.s)]
            r.d = math.copysign(hw + 2.0, r.d or -1.0)
            r.z = self.c.height(r.s)
            r.roll = 0.0
            self.event("dnf", r, "%s: engine seized, DNF" % r.name, s=round(r.s, 1), lap=r.lap + 1)

    def _mud(self, r, dt):
        m = r.moist_here
        wet = (m - 0.3) / 0.7 if m > 0.3 else 0.0
        ro = r.roost
        if not r.air:
            r.mud += (0.006 * wet * r.v + 0.25 * ro * (0.2 + wet)) * r.mud_catch * dt
            r.mud -= 0.01 * r.mud * (1 + r.v / 20.0) * (0.4 + 0.6 * (1 - wet)) * dt
            if r.mud < 0:
                r.mud = 0.0
            r.clog = min(1.0, r.clog + (0.0004 * wet * r.v / 15.0 + 0.01 * ro * (0.05 + wet)) * r.clog_gain * dt)
        rain = self.wx.rain
        dust = 0.006 * ro if m < 0.2 else 0.0
        r.dirt = min(1.0, r.dirt + (0.004 * rain + 0.03 * ro * wet + dust + 0.0015 * wet * r.v / 15.0
                                    + 0.006 * r.dust_here) * dt)

    def _stamina(self, r, dt, amb):
        st, pu, rough = r.stance, r.pump, r.rough_here
        drain = (0.00008 + 0.00025 * st + 0.0005 * pu + 0.0006 * rough * r.v / 15.0 * (1.3 - 0.6 * st)
                 + 0.0008 * r.c["front_brake"] * rough + 0.00001 * max(0.0, amb - 25.0) + 0.000015 * r.mud)
        if not r.air and st < 0.3 and rough < 0.05:
            drain -= 0.00035 * (1.0 - st)
        r.stamina = clamp(r.stamina - drain * dt, 0.0, r.stamina_max)
        if r.stamina < r.stamina_min:
            r.stamina_min = r.stamina
        r.fatigue = 1.0 - r.stamina

    # ---------------------------------------------------------------- mechanics area
    def _pit_enter(self, r):
        req, r.pit_req = r.pit_req, None
        acts = [a for a in req.get("actions", []) if a in PIT_TIMES or a == "serve_penalty"]
        if not acts:
            return
        r.pit_actions, r.pit_setup = acts, req
        r.pit_hold = 0.0
        if r.v > PIT_V + 0.4:
            r.pit_hold = 5.0
            self.event("penalty", r, "%s: pit-lane speeding, 5 s hold" % r.name, seconds=5.0, why="pit-lane speeding",
                       owed=r.penalty)
        r.pit_state = "in"
        r.psi = r.whip = r.roll = r.slip = r.slide = 0.0
        self.event("pit_in", r, "%s into the mechanics area (%s)" % (r.name, ", ".join(acts)), actions=acts,
                   lap=r.lap + 1)

    def _pit(self, r, dt):
        c = self.c
        hw = c.hw[c.ix(r.s)]
        target_d = -(hw + 3.5)
        r.d += (target_d - r.d) * min(1.0, 3.0 * dt)
        r.air, r.pitch_rate = False, 0.0
        r.gear, r.rpm = 1, IDLE + 1500
        if r.pit_state == "in":
            r.v = max(PIT_V, r.v - 6.0 * dt) if r.v > PIT_V else min(PIT_V, r.v + 3.0 * dt)
            pl = c.pit_lane
            if r.s >= pl["box"] - 0.5 * r.v * r.v / 5.0 and r.s < pl["exit"]:
                r.v = max(0.0, r.v - 5.0 * dt)
                if r.v <= 0.05 or r.s >= pl["box"]:
                    r.v = 0.0
                    r.pit_state = "box"
                    r.pit_timer = r.pit_hold + sum(r.penalty if a == "serve_penalty" else PIT_TIMES[a]
                                                   for a in r.pit_actions)
        elif r.pit_state == "box":
            r.v = 0.0
            r.pit_timer -= dt
            if r.pit_timer <= 0:
                self._pit_service(r)
                r.pit_state = "out"
        else:
            r.v = min(PIT_V, r.v + 3.0 * dt)
            if r.s >= c.pit_lane["exit"]:
                r.pit_state = None
                r.d = -(hw - 1.0)
                self.event("pit_out", r, "%s rejoins" % r.name, lap=r.lap + 1)
        self._advance(r, r.v, dt)
        r.z = c.height(r.s)
        r.pitch = c.gam[c.ix(r.s)]

    def _pit_service(self, r):
        req = r.pit_setup or {}
        for a in r.pit_actions:
            if a == "serve_penalty":
                r.penalty = 0.0
            elif a == "goggles":
                r.dirt, r.clog, r.charges = 0.0, 0.0, r.charges_max
            elif a == "repair":
                r.bent, r.leak = 0.0, False
                r.coolant_level = 1.0
            elif a == "setup" and isinstance(req.get("setup"), dict):
                new = dict(r.setup)
                for k in ("suspension_stiffness", "spring_preload_offset", "radiator_protection", "ecu_map"):
                    if k in req["setup"]:
                        new[k] = req["setup"][k]
                r.apply_setup(new)
            elif a == "tires":
                r.tire = 1.0
                if req.get("tire_compound") in CHOICES["tire_compound"]:
                    new = dict(r.setup)
                    new["tire_compound"] = req["tire_compound"]
                    r.apply_setup(new)
        r.pit_actions = []

    def _gate(self, r, dt):
        """Behind the gate: the bike is held; the engine revs with the clutch in (no stall before the drop)."""
        cc = r.c
        r.thr += (cc["throttle"] - r.thr) * min(1.0, dt / r.tau)
        free = IDLE + r.thr * (r.lim * 1.02 - IDLE)
        r.rpm += (free * cc["clutch"] + IDLE * (1 - cc["clutch"]) - r.rpm) * min(1.0, 10 * dt)
        r.e_hist = 1.0 - cc["clutch"]

    def _remount(self, r):
        c = self.c
        r.crash_state = None
        r.bike_air = False
        i = c.idx(r.s)
        if abs(c.sl[i]) > 0.12:     # marshals push the bike off a jump face to the next flattish ground
            for step in range(1, 160):
                j = (i + step) % c.n_loop if r.s < c.L else i
                if abs(c.sl[j]) < 0.08:
                    r.s = (j + 0.5) / 4.0 + r.rng.uniform(0.0, 6.0)
                    i = c.idx(r.s)
                    r.d += r.rng.uniform(-2.5, 2.5)
                    break
        hw = c.hw[i]
        r.down, r.v, r.psi, r.roll, r.pitch = 0.0, 0.0, 0.0, 0.0, c.gam[i]
        r.d = clamp(r.d, -hw + 0.6, hw - 0.6)
        r.z = c.z[i]
        r.gear, r.rpm, r.stalled, r.stall_t, r.thr = 1, IDLE, False, 0.0, r.c["throttle"]
        r.e_hist = 1.0 - r.c["clutch"]
        r.recover = 0.5
        r.rs, r.rd, r.rz = r.s, r.d, r.z
        r.susp_f = r.susp_r = 0.3

    def _coast(self, r, dt):
        """After the flag: roll off the gas and pull up, out of everyone's way."""
        if r.v <= 0:
            return
        r.v = max(0.0, r.v - 2.5 * dt)
        r.air = False
        r.psi = r.whip = r.roll = 0.0
        self._advance(r, r.v, dt, count=False)
        r.z = self.c.height(r.s)
        r.pitch = self.c.gam[self.c.idx(r.s)]

    def _advance(self, r, vh, dt, count=True):
        c = self.c
        i = c.ix(r.s)
        k = c.k[i]
        sdot = vh * math.cos(r.psi) / max(0.3, 1 - k * r.d)
        r.d += vh * math.sin(r.psi) * dt
        r.dist += sdot * dt
        if r.s >= c.L:                      # on the start straight: it runs into the loop at the merge point
            r.s = c.move(r.s, sdot * dt)
            return sdot
        r.s += sdot * dt
        if r.s >= c.L:
            r.s -= c.L
            if count:
                self._lap(r)
        elif r.s < 0:
            r.s += c.L
        return sdot

    def _lap(self, r):
        r.lap += 1
        lt = self.t - r.lap_start
        r.lap_times.append(round(lt, 3))
        r.best_lap = lt if r.best_lap is None else min(r.best_lap, lt)
        r.lap_start = self.t
        if self.mode == "qual":
            if r.lap >= self.laps:
                r.finished = self.t
            return
        if self.mode == "laps":
            target = self.laps
        else:
            target = self.finish_lap if self.finish_lap is not None else 10 ** 6
        if (r.lap >= target or self.done_at is not None) and r.finished is None:
            r.finished = self.t
            pos = 1 + sum(1 for o in self.riders if o is not r and o.finished is not None)
            self.event("finish", r, "%s finishes P%d" % (r.name, pos), pos=pos)
            if self.done_at is None:
                self.done_at = self.t
        elif self.mode != "qual" and self.done_at is None:
            ldr = max(self.riders, key=lambda o: (o.lap, -o.lap_start))
            if ldr is r and r.lap == target - 1:
                self.event("white_flag", r, "White flag: last lap for %s" % r.name, lap=r.lap + 1)

    def _clock_check(self):
        if self.mode == "moto" and not self.clock_out and self.t >= self.gate_at + self.clock:
            self.clock_out = True
            ldr = self.order()[0]
            self.finish_lap = ldr.lap + 1 + self.extra_laps
            self.event("clock", ldr, "%d:%02d is up: %d more laps after this one" % (
                int(self.clock) // 60, int(self.clock) % 60, self.extra_laps),
                       finish_lap=self.finish_lap)

    # ---------------------------------------------------------------- engine
    def _engine(self, r, v, dt):
        """Drive acceleration demanded at the rear wheel (before traction) and engine braking (m/s^2)."""
        cc = r.c
        r.thr += (cc["throttle"] - r.thr) * min(1.0, dt / r.tau)
        if r.shift_t > 0:
            r.shift_t -= dt
        e = 1.0 - cc["clutch"]
        if r.stalled:
            r.stall_t += dt
            r.rpm = 0.0
            if (cc["clutch"] > 0.5 and r.stall_t > 0.6) or r.stall_t > 2.0:
                r.stalled, r.rpm, r.gear = False, IDLE, 1
            r.e_hist = e
            return 0.0, 0.0
        wheel = v * (1 + r.slip)
        g = r.gear
        rw = wheel * r.kg[g - 1]
        if rw >= r.lim and g < len(r.kg) and e > 0.5:
            r.gear = g = g + 1
            r.shift_t = SHIFT_CUT
            rw = wheel * r.kg[g - 1]
        elif rw < 0.45 * r.lim and g > 1:
            r.gear = g = g - 1
            rw = wheel * r.kg[g - 1]
        free = IDLE + r.thr * (r.lim * 1.02 - IDLE)
        target = e * max(rw, IDLE) + (1 - e) * max(free, rw)
        r.rpm += (target - r.rpm) * min(1.0, 15 * dt)
        # stall: clutch out at walking pace with no throttle, or dumped
        dumped = e - r.e_hist > 0.5
        r.e_hist += (e - r.e_hist) * min(1.0, 5 * dt)
        if e > 0.8 and rw < STALL_RPM and (cc["throttle"] < 0.3 or dumped) and v < 2.0:
            r.stalled, r.stall_t, r.rpm = True, 0.0, 0.0
            self.event("stall", r, "%s stalls it" % r.name, s=round(r.s, 1)) if self.mode != "qual" else None
            return 0.0, 0.0
        if r.fuel <= 0:
            return 0.0, 0.0
        x = r.rpm / RPM_MAX * 10 - 1
        cv = r.curve
        if x <= 0:
            tq = cv[0]
        elif x >= 9:
            tq = cv[9]
        else:
            j = int(x)
            tq = cv[j] + (cv[j + 1] - cv[j]) * (x - j)
        if r.rpm >= r.lim:
            tq = 0.0
        if r.coolant > WARN_C:
            tq *= 1.0 - 0.35 * min(1.0, (r.coolant - WARN_C) / (r.boil - WARN_C))
        if r.trim == "cool_lean":
            if r.rpm > 0.7 * RPM_MAX:
                tq *= 0.85
            if r.rpm >= r.lim - 800:
                tq = 0.0
        elif r.trim == "wet_traction":
            tq *= 0.92
        fan = cc["radiator_fan_override"]
        if fan:
            tq *= 1.0 - 0.03 * fan * min(1.0, r.rpm / r.lim)
        if r.prep:
            if r.moist_here < 0.3:
                tq *= 0.975         # taped airbox breathes less on a dry day
        elif r.moist_here > 0.8:
            tq *= 0.97              # water and slop choke an unprepared intake
        if r.shift_t > 0:
            tq = 0.0
        cap = min(1.0, e * 1.6)
        a = tq * r.thr * cap * r.ag[g - 1] * MASS0 / (MASS0 + r.mud + r.rad_kg)
        a_eb = 0.0
        if r.thr < 0.1 and e > 0.5:
            a_eb = r.eb * 1.6 * min(1.0, r.rpm / r.lim) * e
        return a, a_eb

    # ---------------------------------------------------------------- ground
    def _ground(self, r, dt):
        c = self.c
        cc = r.c
        i = c.ix(r.s)
        gamma, k, hw = c.gam[i], c.k[i], c.hw[i]
        slope = c.sl[i]
        row = c.row(r.s)
        spur = row is None
        if spur:
            row = int(c.merge_s) % c.wn
        b = c.wbin(r.d, hw)
        R = c.zero_row if spur else c.rut[row]
        rut = R[b]
        rough = 0.0 if spur else c.bump[row][b]
        r.rut_here, r.rough_here = rut, rough
        moist = float(self.wx.m[row, b])
        r.moist_here = moist
        v = r.v
        steer, lx, ly = cc["steer"] + r.bent, cc["rider_lean_x"], cc["rider_lean_y"]
        steer = -1.0 if steer < -1.0 else 1.0 if steer > 1.0 else steer
        fb, rb = cc["front_brake"], cc["rear_brake"]
        stiff = r.stiff
        stance, pump = r.stance, r.pump
        # ---- grip: tyre wear, braking bumps, moisture vs compound, blue-groove
        g_lat, g_drive, r.wear_f, g_brake = grip_factors(r.compound, moist, self.heat_wx)
        r.grip_f = g_lat
        mu = MU * (1 - PARAMS["grip_tire"] + PARAMS["grip_tire"] * r.tire) * (1 - PARAMS["grip_rough"] * rough) * g_lat
        r.drive_f = g_drive / g_lat
        if r.fatigue > 0.5:
            mu *= 1 - 0.06 * (r.fatigue - 0.5)
        if abs(r.d) > hw - 0.6:           # marbles: the loose stuff thrown to the edge of the track
            mu *= 0.75
        # ---- steering: lean target from the bars (counter-steer) and the body; direct steer at low speed
        cs = clamp((v - CS_V0) / CS_SPAN, 0.0, 1.0)
        face = slope > 0.15
        st = steer * (0.3 if face else 1.0)
        tgt = (-st * STEER_LEAN + lx * LEANX_LEAN) * LEAN_MAX * cs + r.noise
        r.want_lean = tgt
        # lean has inertia: a damped second-order response with limited roll acceleration and roll rate
        quick = (0.85 + 0.3 * stiff) * (1 - 0.25 * r.fatigue)
        wn = 9.0 * quick
        acc = wn * wn * (tgt - r.roll) - 2.0 * wn * r.roll_rate
        amax = ROLL_ACC * quick
        acc = amax if acc > amax else -amax if acc < -amax else acc
        r.roll_rate += acc * dt
        rmax = LEAN_RATE * quick
        r.roll_rate = rmax if r.roll_rate > rmax else -rmax if r.roll_rate < -rmax else r.roll_rate
        r.roll += r.roll_rate * dt
        kb = G * math.tan(r.roll) / max(v, 2.5) ** 2
        kpath = cs * kb + (1 - cs) * steer * DIRECT_STEER
        if rb > 0.3 and k and v < 10:           # rear brake pivots the rear round a tight turn (fades out with speed)
            kpath += math.copysign(rb * 0.03 * (1.0 - v / 10.0), k)
        # ---- ruts: lock the front wheel in, act like a little berm; crossing one at an angle unsettles the bike
        k_track = k / max(0.3, 1 - k * r.d)
        lock = 0.0
        if rut > 0.12 and abs(r.psi) < 0.3 and v > 2.0:
            lock = min(1.0, (rut - 0.08) / 0.15)
            kpath = (1 - lock) * kpath + lock * (k_track + steer * 0.06)
            r.psi *= 1 - min(1.0, 3.0 * lock * dt)
        if rut <= 0.2:
            rut_bank = min(0.44, rut * 2.2)
        else:
            rut_bank = max(0.0, 0.44 - (rut - 0.2) * 2.5)  # blown out: too deep to carry speed in
        # sideways load against the bank under the wheels
        phi = math.atan(v * v * kpath / G)
        bank = 0.0          # support in the direction we're turning (a berm, or the wall of a rut)
        if k and r.d * c.berm_out[i] > c.berm_in[i] and c.berm_bank[i] * phi > 0:
            bank = abs(c.berm_bank[i])
            if rut > 0.2:   # a blown-out berm: the rut has dug through the banking
                bank *= 1 - 0.6 * min(1.0, (rut - 0.2) / 0.18)
        if rut > 0.04 and abs(r.psi) < 0.35 and rut_bank > bank:
            bank = rut_bank
        carve = 1.0 + (0.06 * max(0.0, lx * (1 if phi > 0 else -1)) if bank else 0.0)
        mu_lat = mu * carve
        x = abs(phi) - bank
        if x < 0:
            x = 0.0
        bank = math.copysign(bank, phi)
        lat = math.tan(x) if x < 1.5 else 99.0
        slide_drag = 0.0
        r.lat_ratio = lat / max(mu_lat, 1e-3)          # before the slide caps it: >1 = asking more than the tyres have
        if lat > mu_lat and v > 1.0:
            limit = SLIDE_CRASH * (1.4 if lx * phi < -0.3 * abs(phi) else 1.0)   # weight out catches a slide
            if v > 4 and (lat > mu_lat * 1.18 or r.slide > limit):
                self.crash(r, "LOWSIDE")
                return
            phi_ok = bank + math.copysign(math.atan(mu_lat), phi - bank)
            kpath = G * math.tan(phi_ok) / max(v * v, 1.0)
            r.roll += (phi_ok - r.roll) * min(1.0, 4 * dt)
            lat = mu_lat
            slide_drag = 1.5
            r.slide += dt
        else:
            r.slide = max(0.0, r.slide - 0.8 * dt)
        if lock > 0:
            r.roll += (phi - bank * 0.5 - r.roll) * min(1.0, 5 * lock * dt)
            if rut > 0.22:      # too deep: pegs and cases drag, the rider paddles through
                slide_drag += (rut - 0.22) * 8.0
        # crossing a rut wall at an angle
        if 0 < b < c.NL - 1 and v > 4:
            wall = abs(R[b + 1] - R[b - 1]) * 0.5
            ang = abs(r.psi)
            if wall > 0.05 and ang > 0.1:
                hit = wall * ang * v
                r.slide += hit * 0.9 * dt
                v -= hit * 0.6 * dt
                r.roll += (r.rng.random() - 0.5) * hit * 0.4 * dt
                if r.slide > SLIDE_CRASH:
                    self.crash(r, "CROSS-RUTTED")
                    return
        # braking bumps: lose speed, buck the bike
        a_bump = 0.0
        if rough > 0.02 and v > 3:
            soak = (0.6 + 0.8 * stiff) * (1 - 0.35 * max(0.0, -ly)) * (1 - 0.4 * min(1.0, 2 * rb)) * (1.25 - 0.5 * stance)
            a_bump = rough * v * 0.06 * (0.7 + 0.6 * stiff) * (1.1 - 0.25 * stance)
            buck = rough * v / 16.0 * soak * (1 + 0.5 * r.fatigue)
            if buck > 0.6:
                r.slide += (buck - 0.6) * 1.6 * dt
                if r.slide > SLIDE_CRASH * 1.2:
                    self.crash(r, "BUCKED OFF")
                    return
            r.susp_f = min(1.0, r.susp_f + rough * (1.2 - 0.6 * stiff) * r.rng.random() * 0.5)
        # ---- longitudinal: what's left of the friction circle
        avail = math.sqrt(max(0.0, mu * mu - lat * lat)) * G
        a_drv, a_eb = self._engine(r, v, dt)
        a_wheelie = 7.0 + 3.0 * ly
        r.wheelie = a_drv > a_wheelie
        if r.wheelie:
            a_drv = a_wheelie + (a_drv - a_wheelie) * 0.3
        rear = avail * (0.95 + 0.08 * max(0.0, -ly)) * r.drive_f
        if a_drv > rear and v > 0.3 or (a_drv > rear and v <= 0.3 and a_drv > rear * 1.2):
            r.slip = min(1.5, r.slip + (a_drv / max(rear, 0.5) - 1) * (3.6 if r.trim == "wet_traction" else 6) * dt)
            a_drv = rear * 0.88
            if v > 3:                                   # fishtail on the loose dirt
                r.psi += (r.rng.random() - 0.5) * r.slip * 1.2 * dt
                if r.slip > 0.35:
                    r.slide += (r.slip - 0.35) * 0.8 * dt
        else:
            r.slip = max(0.0, r.slip - 4 * dt)
        a_brk = (fb * FRONT_BRAKE + rb * REAR_BRAKE) * mu * G * g_brake + a_eb
        front_lim = (1.15 + 0.15 * max(0.0, ly)) * (0.92 if r.stamina < 0.3 else 1.0)
        if v > 5 and fb > 0.3 and lat > 0.35 and a_brk > front_lim * avail:
            self.crash(r, "WASHED THE FRONT")
            return
        if a_eb > 0 and rough > 0.3:
            r.slide += r.eb * rough * 0.4 * dt
        a_brk = min(a_brk, avail) if v > 0.05 else 0.0
        r.a_brk, r.a_drv, r.lat = a_brk, a_drv, lat
        a_pump = pump * 0.9 * min(1.0, -slope * 3.0) if slope < -0.08 else 0.0     # pumping a backside
        a = a_drv - a_brk - slide_drag - a_bump - DRAG * v * v - (ROLL_RES * (1 + 1.5 * max(0.0, moist - 0.5)) if v > 0.1 else 0.0) \
            - G * c.sg[i] + a_pump
        v = max(0.0, v + a * dt)
        if slope > 0.25 and v < 1.2 and cc["throttle"] > 0.3 and not r.stalled:
            v = 1.2         # stuck against a steep face: the rider paddles it up with his feet
        r.v = v
        vh = v * c.cg[i]
        sdot = vh * math.cos(r.psi) / max(0.3, 1 - k * r.d)
        r.psi += (kpath * vh - k * sdot) * dt
        r.psi = clamp(r.psi, -1.2, 1.2)
        # ---- suspension (0 = extended, 1 = bottomed): a spring-damper per end, driven by weight transfer and by the
        # ground under each wheel accelerating up (into a face) or away (over a crest)
        soft = 1.25 - 0.5 * stiff
        tf = (0.28 + 0.35 * a_brk / G - 0.12 * a_drv / G) * soft
        tr_ = (0.30 + 0.28 * a_drv / G - 0.08 * a_brk / G) * soft
        hb = 0.74
        mv = c.move
        vgf = (c.height(mv(r.s, hb + 0.25)) - c.height(mv(r.s, hb - 0.25))) * 2.0 * v
        vgr = (c.height(mv(r.s, -hb + 0.25)) - c.height(mv(r.s, -hb - 0.25))) * 2.0 * v
        agf = (vgf - r.vgf) / dt if r.vgf is not None else 0.0
        agr = (vgr - r.vgr) / dt if r.vgr is not None else 0.0
        r.vgf, r.vgr = vgf, vgr
        r.agf += (agf - r.agf) * min(1.0, 25 * dt)      # a little filtering of the 0.25 m terrain steps
        r.agr += (agr - r.agr) * min(1.0, 25 * dt)
        wsu = 2 * math.pi * SUSP_HZ * (0.8 + 0.5 * stiff)
        csu = 2 * SUSP_ZETA * wsu
        kin = 0.45 / SUSP_TRAVEL
        if c.whoop[i]:
            kin *= 1.4
        for end, tgt_x, ag in (("f", tf, r.agf), ("r", tr_, r.agr)):
            x = r.susp_f if end == "f" else r.susp_r
            xv = r.susp_fv if end == "f" else r.susp_rv
            xa = wsu * wsu * (tgt_x - x) - csu * xv + kin * ag
            xv += xa * dt
            x += xv * dt
            if x < 0.0:
                x, xv = 0.0, max(0.0, xv)
            elif x > 1.0:
                x, xv = 1.0, min(0.0, xv)
            if end == "f":
                r.susp_f, r.susp_fv = x, xv
            else:
                r.susp_r, r.susp_rv = x, xv
        # ---- wear accumulators
        if self.wear_on:
            inten = (1.0 + 1.5 * lat + 0.4 * a_drv / G) if k else 0.15 + 0.3 * a_drv / G
            r.w_rut += inten * min(1.5, v / 14.0)
            bi = 0.0
            if a_brk > 2.5:
                bi += a_brk / G * 1.5
            if r.slip > 0.15:
                bi += 0.5 * r.slip
            r.w_bump += bi
            r.w_n += 1
        # ---- face of a jump: steer winds up a scrub, sitting back preloads
        if face:
            r.face_steer += (steer - r.face_steer) * min(1.0, dt / 0.1)
            r.face_back += (max(0.0, -ly) - r.face_back) * min(1.0, dt / 0.2)
        else:
            r.face_steer *= 0.5
            r.face_back *= 0.5
        # ---- move; does the ground drop away faster than a ballistic arc?
        if c.whoop[i]:
            soak_w = 0.12 + 0.2 * stiff
            slope *= soak_w
            gamma = math.atan(slope)
            r.v = v = max(0.0, v - v * 0.035 * (0.8 + 0.4 * stiff) * (1 - 0.35 * max(0.0, -ly))
                          * (1.15 - 0.35 * stance - 0.25 * pump) * dt)
        # crossing a lip between two steps: the bike leaves with the face's slope, not the downslope past it
        step_slope = slope
        if r.gslope - slope > 0.15 and r.gslope > 0.1:
            slope = r.gslope
            gamma = math.atan(slope)
            vh = v * math.cos(gamma)                  # the speed is along the face, not along the flat crest
            sdot = vh * math.cos(r.psi) / max(0.3, 1 - k * r.d)
        vz = slope * sdot
        z0 = r.z
        self._advance(r, vh, dt)
        zt = c.height(r.s)
        z_ball = z0 + vz * dt - 0.5 * G * dt * dt
        r.gslope = step_slope
        if z_ball > zt + 0.002 and v > 2.0:
            r.gslope = 0.0
            self._takeoff(r, vh, vz, gamma, z_ball, ly)
        else:
            r.z = zt
            # chassis pitch from where the two wheels are, the suspension and a wheelie that comes up and down
            geo = math.atan2(c.height(c.move(r.s, 0.74)) - c.height(c.move(r.s, -0.74)), 1.48)
            chassis = (r.susp_r - r.susp_f) * SUSP_TRAVEL / 1.48
            wt = 0.22 if r.wheelie else 0.0
            r.wpitch_v += (60.0 * (wt - r.wpitch) - 10.0 * r.wpitch_v) * dt
            r.wpitch += r.wpitch_v * dt
            if r.wpitch < 0:
                r.wpitch, r.wpitch_v = 0.0, 0.0
            r.pitch = geo + chassis + r.wpitch
            r.pitch_rate = 0.0
        self._edges(r)

    def _takeoff(self, r, vh, vz, gamma, z_ball, ly):
        jump = gamma > 0.12
        scrub = clamp((abs(r.face_steer) - 0.25) / 0.5, 0.0, 1.0) if jump else 0.0
        pop = (0.35 * r.face_back + 0.3 * (r.stiff - 0.5)) if jump else 0.0
        r.air, r.airtime, r.scrub = True, 0.0, scrub
        mudf = 1.0 - (0.12 * min(1.0, max(0.0, r.moist_here - 0.2) / 0.8) if jump else 0.0)
        r.vx = vh * (1 - 0.03 * scrub) * mudf
        r.vz = (vz * (1 - SCRUB_CUT * scrub) + pop) * mudf
        r.z = z_ball
        r.pitch = gamma * (1 - 0.5 * scrub)
        r.pitch_rate = TAKEOFF_SPIN - 0.45 * ly
        sgn = 1.0 if r.face_steer >= 0 else -1.0
        r.whip, r.whip_rate = 0.35 * scrub * sgn, 0.0
        r.roll, r.roll_rate = 0.5 * scrub * sgn + r.roll * 0.3, 0.0
        r.susp_f = r.susp_r = 0.05
        if scrub > 0.6 and self.mode != "qual" and self.pos.get(id(r), 99) <= 5:
            self.event("scrub", r, "%s scrubs it" % r.name, s=round(r.s, 1))

    # ---------------------------------------------------------------- air
    def _air(self, r, dt):
        c = self.c
        cc = r.c
        r.airtime += dt
        drive = 0.0 if r.stalled else 1.0 - cc["clutch"]
        r.thr += (cc["throttle"] - r.thr) * min(1.0, dt / r.tau)
        free = IDLE + r.thr * (r.lim * 1.02 - IDLE)
        r.rpm += (free - r.rpm) * min(1.0, 6 * dt) if not r.stalled else 0.0
        r.pitch_rate += (AIR_THROTTLE * r.thr * drive - AIR_BRAKE * cc["rear_brake"]
                         - AIR_BODY * cc["rider_lean_y"] - AIR_DAMP * r.pitch_rate) * dt
        r.pitch += r.pitch_rate * dt
        r.whip_rate += (AIR_WHIP * cc["steer"] - AIR_SPIN_DAMP * r.whip_rate - AIR_RESTORE * r.whip) * dt
        r.whip += r.whip_rate * dt
        r.roll_rate += (AIR_ROLL * cc["rider_lean_x"] - AIR_SPIN_DAMP * r.roll_rate - AIR_RESTORE * r.roll) * dt
        r.roll += r.roll_rate * dt
        r.vx = max(0.0, r.vx - DRAG * r.vx * r.vx * dt)
        r.vz -= G * dt
        self._advance(r, r.vx, dt)
        r.z += r.vz * dt
        ground = c.height(r.s)
        if r.z <= ground:
            r.z = ground
            self._land(r)
        else:
            self._edges(r)

    def _land(self, r):
        c = self.c
        i = c.ix(r.s)
        stiff = r.stiff
        gl = c.gam[i] if not c.whoop[i] else math.atan(c.sl[i] * (0.12 + 0.2 * stiff))
        cg, sg = math.cos(gl), math.sin(gl)
        miss = r.pitch - gl
        vt = r.vx * cg + r.vz * sg
        impact = -(-r.vx * sg + r.vz * cg)
        r.air = False
        fat = 1 - 0.08 * r.fatigue
        if r.airtime > YELLOW_AIR and self.mode != "qual" and self.yellow:
            y = self.in_yellow(r.s)
            if y is not None and y not in r.yellows_hit:
                r.yellows_hit.add(y)
                self.penalize(r, 5.0, "jumped on a yellow flag")
        crash_imp = (8.2 + 1.6 * stiff + 0.6 * r.stance) * fat
        hard_imp = (5.4 + 1.2 * stiff) * fat
        cap = 6.5 + 4.0 * stiff
        uphill = gl > 0.08
        r.susp_f = r.susp_r = min(1.0, impact / cap)
        r.susp_fv = r.susp_rv = min(6.0, impact * 0.6)
        r.vgf = r.vgr = None
        bottomed = impact > cap
        whip, roll = abs(r.whip), abs(r.roll)
        r.whip = r.whip_rate = r.roll_rate = 0.0
        r.stamina = max(0.0, r.stamina - 0.0004 * max(0.0, impact - 3) * (1.3 - 0.5 * r.stance))
        if r.airtime < 0.25:      # a hop over a crest: the bike follows the ground
            if impact > crash_imp:
                self.crash(r, "CASED IT" if uphill else "FLAT LANDING")
                return
            r.v = max(0.0, vt - 0.1 * max(0.0, impact) * (0.7 + 0.6 * stiff))
            r.pitch = gl
            r.roll *= 0.5
            return
        slow = clamp((8.0 - vt) / 5.0, 0.0, 1.0)     # a slow landing forgives a lot more pitch
        if abs(miss) > (CRASH_PITCH + 0.45 * slow) * fat:
            self.crash(r, "NOSE-DIVE" if miss < 0 else "LOOPED OUT")
        elif impact > crash_imp:
            self.crash(r, "CASED IT" if uphill else "OVERJUMPED TO FLAT" if r.airtime > 0.9 else "FLAT LANDING")
        elif roll > CRASH_ROLL:
            self.crash(r, "LANDED LEANED OVER")
        elif whip > CRASH_WHIP:
            self.crash(r, "LANDED SIDEWAYS")
        elif abs(miss) > HARD_PITCH or impact > hard_imp or bottomed or roll > HARD_ROLL or whip > HARD_WHIP:
            r.v = max(0.0, vt) * (0.68 if bottomed else 0.74)
            r.recover = 0.7
            r.roll *= 0.3
            if r.airtime > 0.6 and self.mode != "qual" and self.pos.get(id(r), 99) <= 10:
                self.event("sketchy", r, "%s: sketchy landing" % r.name, s=round(r.s, 1))
        else:
            r.v = max(0.0, vt - 0.12 * max(0.0, impact))
            r.roll *= 0.3
        r.pitch = gl
        r.pitch_rate = 0.0
        if r.airtime > 1.6 and r.down <= 0 and self.mode != "qual" and self.pos.get(id(r), 99) <= 8:
            self.event("air", r, "%s: big air, %.1f s" % (r.name, r.airtime), s=round(r.s, 1))

    def _edges(self, r):
        c = self.c
        i = c.ix(r.s)
        hw = c.hw[i]
        if abs(r.d) <= hw:
            r.on_edge = False
            return
        if r.air:                       # flying over the tape: it's the landing out there that counts
            return
        sgn = 1.0 if r.d > 0 else -1.0
        outward = r.psi * sgn
        berm = c.k[i] and c.berm_out[i] * sgn > 0      # the outside of a turn: over the top of the berm
        if berm and r.v > 10 and outward > 0.12:
            r.d = sgn * (hw + 0.8)
            self.crash(r, "OVER THE BERM")
            return
        if r.v > 7 and outward > 0.25:
            r.d = sgn * (hw + 0.4)
            self.crash(r, "HIT THE TUFF BLOCKS")
            return
        # glancing the blocks / stakes: a big hit to the speed the first time, then they keep dragging the bike
        if not r.on_edge:
            r.v *= 0.8 if outward < 0.05 else 0.65
            r.slide += 0.2
            r.on_edge = True
            if self.mode != "qual" and r.v > 9:
                self.event("edge", r, "%s clips the tuff blocks" % r.name, s=round(r.s, 1))
        else:
            r.v = max(0.0, r.v - 0.08)
        r.d = sgn * (hw - 0.1)
        r.psi = -sgn * 0.06

    def _contacts(self):
        """Riders are bodies: ~1.9 m x 0.8 m on the track plane. Riding bikes bump and push; hitting a fallen bike or
        rider (or one walking back) brings you down too, and knocks the obstacle along."""
        L = self.c.L
        live = [r for r in self.riders if r.finished is None and not r.dnf and r.pit_state is None]
        riding = [r for r in live if r.down <= 0]
        prog = self.c.prog
        riding.sort(key=lambda r: prog(r.s))
        n = len(riding)
        for a in range(n):
            A = riding[a]
            for m in range(1, n):
                B = riding[(a + m) % n]
                ds = prog(B.s) - prog(A.s)
                if ds < 0:
                    ds += L
                if ds > 2.0:
                    break
                if A.down > 0 or B.down > 0:
                    continue
                dd = B.d - A.d
                if A.air != B.air:      # one over the other: only if the one in the air is coming down on it
                    lo, hi = (A, B) if not A.air else (B, A)
                    if hi.z - lo.z > 1.3 or abs(dd) > 0.7 or ds > 1.4:
                        continue
                    self.crash(hi, "LANDED ON %s" % lo.name)
                    self.crash(lo, "LANDED ON BY %s" % hi.name)
                    continue
                q = (ds / 1.9) ** 2 + (dd / 0.8) ** 2
                if q >= 1.0:
                    continue
                if A.air:               # both in the air, tangled
                    if abs(dd) < 0.6 and abs(A.z - B.z) < 1.0:
                        self.crash(A, "MID-AIR WITH %s" % B.name)
                        self.crash(B, "MID-AIR WITH %s" % A.name)
                    continue
                side = abs(dd) / 0.8 > ds / 1.9          # alongside rather than behind
                if not side:
                    rel = A.v - B.v
                    if A.v < 2.5 and B.v < 2.5:          # picking through a restart pile
                        continue
                    if rel > 6.5:
                        self.crash(A, "TOOK OUT %s" % B.name)
                        self.crash(B, "TAKEN OUT BY %s" % A.name)
                        if rel > 8.0:
                            self.penalize(A, 10.0, "took out %s" % B.name)
                    elif rel > 0:
                        # momentum exchange (equal masses, a soft hit): the one behind slows, the one ahead is shoved
                        e = 0.25
                        va, vb = A.v, B.v
                        A.v = max(0.0, (va + vb - e * rel) / 2)
                        B.v = (va + vb + e * rel) / 2
                        B.slide += 0.06 * rel
                        A.d += -0.04 if dd > 0 else 0.04
                        if B.slide > SLIDE_CRASH:
                            self.crash(B, "PUNTED BY %s" % A.name)
                else:
                    # side by side: lateral closing speed from the headings, plus being leaned into each other
                    lat = (A.v * math.sin(A.psi) - B.v * math.sin(B.psi)) * (1 if dd > 0 else -1)
                    lean_in = max(0.0, (A.roll if dd > 0 else -A.roll)) + max(0.0, (-B.roll if dd > 0 else B.roll))
                    push = 0.03 + 0.04 * max(0.0, lat)
                    A.d -= push if dd > 0 else -push
                    B.d += push if dd > 0 else -push
                    hit = max(0.0, lat) + 2.0 * lean_in
                    if hit > 0.8:
                        A.slide += 0.12 * hit
                        B.slide += 0.12 * hit
                        A.psi -= 0.05 * (1 if dd > 0 else -1)
                        B.psi += 0.05 * (1 if dd > 0 else -1)
                    if hit > 3.0 and min(A.v, B.v) > 6:
                        loser, other = (A, B) if A.rng.random() < 0.5 else (B, A)
                        self.crash(loser, "TANGLED WITH %s" % other.name)
                        if hit > 4.5:
                            self.crash(other, "TANGLED WITH %s" % loser.name)
                    else:
                        for X, Y in ((A, B), (B, A)):
                            if X.slide > SLIDE_CRASH and X.down <= 0:
                                self.crash(X, "BUMPED BY %s" % Y.name)
        # fallen bikes and riders (and riders walking back) are obstacles
        downed = [r for r in live if r.down > 0]
        if not downed:
            return
        for A in riding:
            if A.down > 0 or A.air and A.z - self.c.height(A.s) > 0.8:
                continue
            for D in downed:
                if D is A:
                    continue
                for what, s0, d0, ln, wd in (("bike", D.s, D.d, 1.0, 0.55), ("rider", D.rs, D.rd, 0.55, 0.55)):
                    if what == "rider" and D.crash_state in ("remounting",):
                        continue
                    ds = self.c.gap(A.s, s0)
                    if ds < -0.4 or ds > 1.5:
                        continue
                    dd = d0 - A.d
                    if (ds / (ln + 0.6)) ** 2 + (dd / wd) ** 2 >= 1.0:
                        continue
                    if A.v > 5.0:
                        who = "the fallen bike of %s" % D.name if what == "bike" else D.name
                        self.crash(A, ("HIT %s" if what == "bike" else "RAN OVER %s") % who)
                        kick = min(6.0, A.v * 0.4)
                        if what == "bike":
                            D.bvs += kick
                            D.byaw_rate += D.rng.uniform(-2, 2)
                        else:
                            if D.crash_state in ("walking", "lying", "lifting"):
                                D.crash_state, D.state_t = "tumbling", 0.0
                                D.lie_t = 0.8 + D.rng.random()
                            D.rvs += kick
                            D.rvz += 1.0
                            D.rroll_rate += D.rng.uniform(-4, 4)
                            self.event("hit", A, "%s hits %s on the ground" % (A.name, D.name), victim=D.name,
                                       s=round(A.s, 1))
                    else:           # walking pace: pick a way round
                        A.v = min(A.v, 1.0)
                        A.d += -0.05 if dd > 0 else 0.05
                    break

    # ---------------------------------------------------------------- wear (10 Hz)
    def dust_tick(self, dt=0.1):
        """Bikes on dry ground raise dust behind them; it settles in a few seconds (slower in the heat). The dust a rider
        rides into (just ahead of his own roost) cuts his vision."""
        c = self.c
        wn, D = c.wn, c.dust
        heat = 1.6 if self.heat_wx else 1.0
        act = self._dust_rows
        for r in self.riders:
            if r.down > 0 or r.finished is not None or r.dnf or r.pit_state is not None or r.s >= c.L or r.air:
                continue
            row = int(r.s) % wn
            r.dust_here = max(D[row], D[(row + 1) % wn], D[(row + 2) % wn])
            m = r.moist_here
            if r.v > 4 and m < 0.3:
                amt = 0.013 * r.v * (0.3 - m) / 0.3 * heat * (1.0 + 2.0 * r.slip)
                for back, w in ((1, 1.0), (2, 0.8), (3, 0.5)):
                    q = (row - back) % wn
                    x = D[q] + amt * w
                    D[q] = 1.0 if x > 1.0 else x
                    act.add(q)
        keep = 0.965 ** (1.0 / heat)          # per 0.1 s: half gone in ~2 s (~3 s in the heat)
        dead = []
        for q in act:
            x = D[q] * keep
            if x < 0.002:
                x = 0.0
                dead.append(q)
            D[q] = x
        for q in dead:
            act.discard(q)

    def wear_tick(self):
        self.dust_tick()
        c = self.c
        wn = c.wn
        for r in self.riders:
            if r.w_n == 0 or r.down > 0 or r.finished is not None or r.dnf or r.pit_state is not None or r.s >= c.L:
                r.w_n, r.w_rut, r.w_bump, r.w_row = 0, 0.0, 0.0, int(c.prog(r.s)) % wn
                continue
            row = int(r.s) % wn
            passed = (row - r.w_row) % wn
            if 0 < passed <= 6 and not r.air and START_PAD <= row < wn - 2:
                ir = r.w_rut / r.w_n * RUT_PASS
                ib = r.w_bump / r.w_n * BUMP_PASS
                b = c.wbin(r.d, c.hw[c.ix(r.s)])
                ir *= 1.0 + 2.0 * r.moist_here
                wx = self.wx
                for m in range(1, passed + 1):
                    rw = (r.w_row + m) % wn
                    c.deposit(rw, b, ir, ib)
                    wx.pass_over(rw, b)
            r.w_n, r.w_rut, r.w_bump, r.w_row = 0, 0.0, 0.0, row
        c.refresh_lanes()

    # ---------------------------------------------------------------- recording
    def frame(self):
        c, out = self.c, self.frames
        for r in self.riders:
            fl = (1 if r.air else 0) | (2 if r.down > 0 else 0) | (4 if r.finished is not None else 0) \
                | (8 if r.pit_state is not None else 0) | (16 if r.steaming else 0) | (32 if r.dnf else 0)
            cc = r.c
            vals = (r.s * 4, r.d * 100, r.z * 100, _wrap(r.pitch) * 1000, _wrap(r.roll) * 1000, _wrap(r.psi + r.whip) * 1000,
                    r.susp_f * 1000, (0.0 if r.stalled else r.rpm) * 0.1, r.tire * 1000, r.v * 100, fl, r.lap,
                    cc["throttle"] * 1000, max(cc["front_brake"], cc["rear_brake"]) * 1000, cc["steer"] * 1000,
                    r.susp_r * 1000, r.gear, max(0.0, r.down) * 100,
                    r.coolant * 10, r.mud * 10, r.stamina * 1000, r.dirt * 1000, r.clog * 1000, self.wx.rain * 1000)
            if r.down > 0:
                vals += (r.rs * 4, r.rd * 100, r.rz * 100, CRASH_STATES.get(r.crash_state, 0),
                         _wrap(r.rpitch) * 1000, _wrap(r.rroll) * 1000, _wrap(r.ryaw) * 1000)
            else:
                vals += (r.s * 4, r.d * 100, r.z * 100, 0, r.pitch * 1000, r.roll * 1000, (r.psi + r.whip) * 1000)
            lim = (1 if r.rpm >= r.lim - 50 and not r.stalled else 0) | (2 if r.slip > 0.15 else 0) \
                | (4 if r.coolant > WARN_C else 0) | (8 if r.stamina < 0.3 else 0)
            vals += (cc["clutch"] * 1000, cc["front_brake"] * 1000, cc["rear_brake"] * 1000, cc["rider_lean_x"] * 1000,
                     cc["rider_lean_y"] * 1000, r.stance * 1000, r.pump * 1000, min(1.5, r.slip) * 1000, r.grip_f * 1000,
                     min(2.0, r.lat_ratio) * 1000, TRIMS.index(r.trim), max(-1.5, min(1.5, r.want_lean)) * 1000, lim,
                     r.dust_here * 1000)
            for x in vals:
                x = int(round(x))
                out.append(32767 if x > 32767 else -32768 if x < -32768 else x)
        self.n_frames += 1

    # ---------------------------------------------------------------- run
    def run(self, max_t=4000.0, after_done=150.0, progress=None):
        dt = 1.0 / PHYS_HZ
        k = 0
        bot_every = PHYS_HZ / BOT_HZ          # 2.5 steps: bots alternate 2 and 3 steps apart
        frame_every = PHYS_HZ // FRAME_HZ
        wear_every = PHYS_HZ // WEAR_HZ
        next_bot = 0.0
        next_snap = self.gate_at
        self.bot_tick()
        while self.t < max_t:
            if k >= next_bot:
                self.bot_tick()
                next_bot += bot_every
            self.step(dt)
            k += 1
            if self.wear_on and k % wear_every == 0:
                self.wear_tick()
            if k % PHYS_HZ == 0:
                self.weather_tick()
            if self.record and k % frame_every == 0:
                self.frame()
            if self.wear_on and self.record and self.t >= next_snap:
                self.wear_snaps.append(self.c.snapshot_bytes())
                next_snap += self.wear_every
            self._clock_check()
            if k % (PHYS_HZ * 60) == 0 and progress:
                progress(self)
            if all(r.finished is not None or r.dnf for r in self.riders):
                break
            if self.done_at is not None and self.t > self.done_at + after_done:
                break
        if self.wear_on and self.record:
            self.wear_snaps.append(self.c.snapshot_bytes())
        return self.results()

    def weather_tick(self):
        wx = self.wx
        tg = max(0.0, self.t - self.gate_at)
        rain = wx.rain_at(self.phase, tg, self.clock)
        if self.wear_on:
            wx.tick(1.0, rain)
        else:
            wx.rain = rain
        if (rain > 0.05) != (self.rain_prev > 0.05) and self.mode != "qual":
            self.event("rain", None, "Rain is falling" if rain > 0.05 else "The rain has stopped", rain=round(rain, 2))
        self.rain_prev = rain
        if int(self.t) % 10 == 0:
            self.rain_timeline.append([round(self.t, 1), round(rain, 3)])
        self.wx_info = wx.info(self.phase, tg, self.clock)

    def results(self):
        res = []
        # unserved stop-and-go penalties: twice the time owed is added to the finish time
        adj = lambda r: None if r.finished is None else r.finished + 2.0 * r.penalty
        order = sorted(self.riders, key=lambda r: (-r.lap, adj(r) if r.finished is not None else 1e9, -r.dist))
        lead = order[0] if order else None
        for pos, r in enumerate(order, 1):
            fin = None if r.finished is None else round(adj(r) - self.gate_at, 2)
            gap = None
            if lead is not None and r is not lead:
                if r.lap < lead.lap:
                    gap = "+%d lap%s" % (lead.lap - r.lap, "s" if lead.lap - r.lap > 1 else "")
                elif fin is not None and lead.finished is not None:
                    gap = round(adj(r) - adj(lead), 2)
            res.append(dict(pos=pos, name=r.name, bot=r.style, number=r.number, laps=r.lap, time=fin, gap=gap,
                            best_lap=None if r.best_lap is None else round(r.best_lap, 2), crashes=r.crashes,
                            finished=r.finished is not None, lap_times=r.lap_times, tire=round(r.tire, 3),
                            fuel=round(r.fuel, 3), engine_temp=round(r.heat, 3), fatigue=round(r.fatigue, 3),
                            errors=r.log, dnf=r.dnf, penalty_unserved=r.penalty, coolant_c=round(r.coolant, 1),
                            coolant_level=round(r.coolant_level, 3), mud_kg=round(r.mud, 2), stamina=round(r.stamina, 3),
                            stamina_min=round(r.stamina_min, 3), tear_offs=r.charges, compound=r.compound))
        return res


def track_info(track):
    return dict(name=track.name, length=float(track.length), step=0.25, outdoor=track.outdoor,
                z=[round(float(x), 4) for x in track.z], kappa=[float(x) for x in track.kappa],
                width=[round(float(x), 3) for x in track.width], sections=track.sections,
                features=[dict(start=float(f["start"]), end=float(f["end"]), peak=float(f["peak"]),
                               kind=f.get("kind", "custom"), lips=[float(x) for x in f.get("lips", [])])
                          for f in track.features],
                pit_lane=getattr(track, "pit_lane", None), start_pad=getattr(track, "start_pad", None),
                berm_width=track.berm_w, berm_bank=track.berm_bank, wear_bins=17, wear_rows=track.wn)
