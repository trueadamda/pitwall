"""PITWALL Motocross starter bot (API "mx3"). Copy it, change it, test it, enter it.

    python -m motocross.local mx_bot.py            # at home: solo laps + a short event against the house bots
    (on the site: paste it in, press Test for one lap on the next event's track, then Enter)

Your script needs drive(state) -> dict, called 20 times a second. init, setup and gate_pick are optional.
Everything is in SI units (m, m/s, radians). The full reference is on the site's docs page; the key bits:

  state["me"]      your bike: s (m along the lap), d (m from the centre line, + = left), speed, yaw (relative to the
                   track direction), pitch (+ = nose up), airborne, tire_grip, surface_grip, coolant_temp_c, ...
  state["ahead"]   100 samples, one per metre ahead: ds, z, slope, curvature (1/radius, + = left turn), width,
                   berm, rut / rough / moisture as [left, centre, right]  (None past what dirty goggles let you see)
  state["riders"]  other bikes within 80 m: name, ds (+ = ahead of you), d, speed, airborne, down
  state["mem"]     a dict that survives between calls (empty again at the start of each session)

Controls you return (missing = 0): throttle, front_brake, rear_brake 0..1, steer -1..1, clutch 0..1,
rider_lean_x / rider_lean_y -1..1, plus extras such as clear_vision (pull a tear-off) and ecu_trim_mode.
print() works: the last lines show up in your bot's log on the site (only you can see it).
"""
import math

API = "mx3"
P = {}                  # physics constants (filled in by init)
T = {}                  # the track (filled in by init)
LIPS = {}               # jump lip position (m) -> the take-off speed (m/s) we plan to hit it at
ROLL = []               # (start, end) of jumps we can't land clean: crawl over every hump of them
MARGIN = 0.85           # how much of the theoretical corner speed we dare to carry. Try 0.9!
BRAKE_DECEL = 5.0       # m/s^2 we plan to brake at (the bike can do more on good dirt)


def clamp(x, lo, hi):
    return lo if x < lo else hi if x > hi else x


def init(track, params):
    """Called once, before the session. `track` has the whole lap (z, kappa, width every 0.25 m, features ...)."""
    P.update(params)
    T.update(track)
    T["n"] = len(track["z"])
    for f in track.get("features") or []:          # every jump's lip(s): plan a take-off speed for each, once
        for lip in f.get("lips") or []:
            LIPS[lip] = plan_jump(lip)
            if LIPS[lip] is None:
                ROLL.append((f["start"], f["end"]))


def ground(s):
    """track height (m) at s metres round the lap"""
    return T["z"][int(s % T["length"] / 0.25) % T["n"]]


def flight(lip, speed):
    """Fly off the lip at `speed` (a dot of a bike, no drag): -> (distance flown, landing angle vs the ground)."""
    face = math.atan((ground(lip) - ground(lip - 1.0)) / 1.0)        # the face's angle just before the lip
    vx, vz = speed * math.cos(face), speed * math.sin(face)
    x, h = 0.0, ground(lip)
    while x < 80:
        x += vx * 0.02
        h += vz * 0.02
        vz -= P["g"] * 0.02
        if x > 1.0 and h <= ground(lip + x):
            slope = math.atan((ground(lip + x + 0.5) - ground(lip + x - 0.5)) / 1.0)
            return x, math.atan2(vz, vx) - slope                       # 0 = touching down parallel to the ground
    return x, -1.0


def plan_jump(lip):
    """A take-off speed that lands smoothly (on a downslope, nearly parallel to it): the middle of the window of
    speeds that do, so a little too fast or too slow still works. None: nothing lands clean, so roll the jump."""
    good = []
    for speed in range(6, 31):
        x, angle = flight(lip, speed)
        down = ground(lip + x + 1.0) < ground(lip + x - 1.0)             # landing on the back side, not the flat
        if down and abs(angle) < 0.22:
            good.append(speed)
    return sum(good) / len(good) if good else None


def setup(ctx):
    """Pick the bike's setup for the weather (called before the qualifying race, and again before the main race with ctx["phase"] == "main")."""
    wx = ctx.get("weather") or {}
    wet = wx.get("preset") in ("rain", "storm", "drying") or wx.get("moisture_mean", 0.25) > 0.5
    hot = wx.get("ambient_c", 21.0) > 30
    return {
        "tire_compound": "soft_mud" if wet else "hard" if hot else "intermediate",
        "cooling_package": "high_pressure_cap" if hot else "standard",
        "radiator_protection": "mesh_sleeves" if wet else "none",
        "vision_system": "laminated_14" if wet else "tear_offs_20",
        "mud_prep_kit": wet,
        "suspension_stiffness": 0.55,
        "gear_ratio": 0.5,
    }


def gate_pick(ctx):
    """Pick a start gate (index into ctx["free"]); Turn 1 is a left, so the inside is the low gate numbers."""
    return ctx["free"][0]


def corner_speed(curvature, grip):
    """The fastest we can ride a turn of this curvature: lean force mu*g must hold v^2 * curvature."""
    return math.sqrt(P["mu"] * grip * P["g"] / max(abs(curvature), 1e-4))


def drive(state):
    me, ahead = state["me"], state["ahead"]
    out = {}

    # ------------------------------------------------ on the gate: revs up, clutch in, then dump it at the drop
    if not state["go"]:
        return {"throttle": 0.8, "clutch": 1.0, "front_brake": 1.0}

    v = max(me["speed"], 2.0)
    grip = me.get("surface_grip", 1.0) * (0.85 + 0.15 * me["tire_grip"])

    # ------------------------------------------------ in the air: match the bike to the landing
    if me["airborne"]:
        land = ahead[min(len(ahead) - 1, int(v * 0.4))]           # roughly where we'll come down
        want = math.atan(land["slope"]) if land else 0.0           # pitch the landing slope
        err = me["pitch"] - want
        if err < -0.05:                  # nose too low: throttle spins the rear wheel, the nose comes up
            out["throttle"] = clamp(-err * 4, 0.0, 1.0)
        elif err > 0.05:                 # nose too high: the rear brake stops the wheel, the nose drops
            out["rear_brake"] = clamp(err * 4, 0.0, 1.0)
        return out

    # ------------------------------------------------ where to ride: the middle, moving out of a rider's way
    d_target = 0.0
    for o in state["riders"]:
        if 0 < o["ds"] < 25 and abs(o["d"] - me["d"]) < 1.5:      # someone right in front: go round them
            d_target = o["d"] + (2.5 if o["d"] <= 0 else -2.5)
            break

    # ------------------------------------------------ steering: aim back at the line, lean for the turn ahead
    look = max(5.0, 0.7 * v)                                        # look further ahead the faster we go
    k = ahead[3]["curvature"] if ahead[3] else 0.0
    heading_want = math.atan2(d_target - me["d"], look)
    k_cmd = k + 2.0 * (heading_want - me["yaw"]) / look            # the curvature we need to ride
    lean = math.atan(k_cmd * v * v / P["g"])                        # the lean angle that rides it
    out["steer"] = clamp(-lean / (P["lean_max"] * P["steer_lean"]), -1.0, 1.0)

    # ------------------------------------------------ speed: the slowest thing ahead decides
    target = 50.0
    for smp in ahead:
        if smp is None:                  # dirty goggles: we can't see further
            break
        if smp["curvature"]:             # a turn: arrive at its corner speed, braking at BRAKE_DECEL
            v_turn = MARGIN * corner_speed(smp["curvature"], grip)
            target = min(target, math.sqrt(v_turn ** 2 + 2 * BRAKE_DECEL * smp["ds"]))
    s, L = me["s"], T["length"]
    for lip, take_off in LIPS.items():
        dist = (lip - s) % L
        if dist < 120:                   # a jump ahead: be at the planned speed at the lip (or crawl over it)
            u = take_off if take_off else 4.0
            climb = max(0.0, ground(lip) - ground(s))                  # the face slows us down on the way up
            target = min(target, math.sqrt(u * u + 2 * P["g"] * climb + 2 * BRAKE_DECEL * max(0.0, dist - 3)))
    for a, b in ROLL:
        if (s - a) % L < b - a:          # on a jump we roll: any speed here would launch us off a hump
            target = min(target, 4.0)
        elif (a - s) % L < 100:
            target = min(target, math.sqrt(16.0 + 2 * BRAKE_DECEL * max(0.0, (a - s) % L - 3)))

    if v < target - 0.5:
        throttle, brake = 1.0, 0.0
    elif v > target + 0.3:
        throttle, brake = 0.0, clamp((v - target) / 2.5, 0.0, 1.0)
    else:
        throttle, brake = 0.6, 0.0
    front, rear = brake, brake * 0.3
    if abs(me["roll"]) > 0.25:           # leaned over: a hard front brake washes the front out. Use the rear.
        front, rear = min(front, 0.25), min(1.0, brake * 0.8)
    if me["slip_ratio"] > 0.3:           # wheelspin: ease off
        throttle *= 0.7
    out.update(throttle=throttle, front_brake=front, rear_brake=rear)
    out["clutch"] = max(0.0, 0.5 - v / 14) if v < 7 else 0.0      # slip the clutch to get going from a stop
    out["rider_lean_y"] = 0.5 if brake else 0.0                     # weight forward under braking

    # ------------------------------------------------ housekeeping
    if me.get("goggle_dirt_pct", 0.0) > 0.45:
        out["clear_vision"] = True                                  # pull a tear-off
    if me.get("coolant_temp_c", 0.0) > 108:
        out["ecu_trim_mode"] = "cool_lean"                          # less power, much less heat
    elif me.get("surface_moisture", 0.0) > 0.6:
        out["ecu_trim_mode"] = "wet_traction"
    else:
        out["ecu_trim_mode"] = "full_power"
    return out
