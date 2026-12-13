"""careful: safety first. Rolls every jump, brakes early, stays in the middle, keeps the bike level in the air.

It rarely crashes, but it loses time on every jump and in every turn. v3 ("mx3"):
- Setup for the worst the weather can do: mud tyre, rubber radiator covers, laminated tear-offs and the mud kit
  in the wet (or when rain is coming); the high-pressure cap in the heat.
- Speeds scale with the grip it reads (moisture under and ahead of the tyre); with dirty goggles it only rides
  as fast as it can stop in what it can still see. Never brakes hard with the bike leaned over.
- Cooling: cool_lean early (well before the ECU starts pulling power) and the fan. Sits down on smooth ground to
  save stamina, stands on rough ground and in the air. Pulls a tear-off as soon as the goggles get dirty.
- Pits for goggles / a radiator rinse when it's clogging up, a repair after a damaging crash (serving any
  penalty on the same stop), and never jumps in a yellow-flag zone (it rolls everything there at walking pace).
"""
import math
import random

API = "mx3"
P = {}
L = {"length": 1879.0}
COMP = {"hard": (1.00, 0.38), "intermediate": (0.98, 0.28), "soft_mud": (0.93, 0.16), "paddle": (0.85, 0.25)}
CUR = {"compound": "intermediate", "heat": False}


def clamp(x, lo, hi):
    return lo if x < lo else hi if x > hi else x


WHOOPS = []        # (start, end) of whoops / rollers / chop: the suspension soaks them (no lips to roll)
GAPS = []          # (lip s, kind) of the gap jumps (double, triple, step-up/down): rolled under 2 m/s so the bike
                   # never leaves the ground (anything faster drops it nose-first into the gap)


def init(track, params):
    P.update(params)
    L["length"] = float(track.get("length", 1879.0))
    WHOOPS[:] = [(float(f["start"]), float(f["end"])) for f in track.get("features") or () if f.get("peak", 9) < 0.7]
    GAPS[:] = [(float(x), f.get("kind")) for f in track.get("features") or ()
               if f.get("kind") in ("double", "triple", "step_up", "step_down", "custom") for x in f.get("lips") or ()]


def setup(ctx):
    wx = ctx.get("weather") or {}
    amb, rain = float(wx.get("ambient_c", 21.0)), float(wx.get("rain", 0.0))
    mm, trend = float(wx.get("moisture_mean", 0.25)), wx.get("forecast_trend", "steady")
    grid = ctx.get("moisture")
    if grid:
        cells = [x for row in grid for x in row]
        mm = sum(cells) / max(1, len(cells))
    st = {"ecu_map": {"torque_curve": [.5, .58, .66, .74, .82, .88, .92, .92, .9, .82], "throttle_response": 0.35,
                      "engine_braking": 0.5, "rev_limiter": 12000},
          "suspension_stiffness": 0.6, "gear_ratio": 0.5, "tire_compound": "intermediate",
          "radiator_protection": "mesh_sleeves", "cooling_package": "standard", "mud_prep_kit": False,
          "vision_system": "laminated_14", "spring_preload_offset": 0.0}
    if rain > 0.2 or mm > 0.5 or wx.get("preset") == "rain":
        st.update(tire_compound="soft_mud", radiator_protection="rubber_covers", mud_prep_kit=True,
                  spring_preload_offset=8.0)
    elif trend == "rain_incoming" or wx.get("preset") == "storm":
        st.update(radiator_protection="rubber_covers", spring_preload_offset=4.0)
    elif amb > 30:
        st.update(tire_compound="hard", radiator_protection="none", cooling_package="high_pressure_cap")
    else:
        st.update(tire_compound="hard", radiator_protection="none")
    CUR.update(compound=st["tire_compound"], heat=amb > 30)
    return st


def gate_pick(ctx):
    """The most inside gate with a free gate either side: room to launch without banging bars."""
    free = set(ctx["free"])
    for g in sorted(free):
        if (g - 1 in free or g == 0) and g + 1 in free:
            return g
    return min(free)


def grip(m):
    base, loss = COMP.get(CUR["compound"], COMP["intermediate"])
    lat = base * (1 - loss * clamp((m - 0.2) / 0.8, 0.0, 1.0))
    if CUR["heat"] and m < 0.15:
        lat *= 0.96 if CUR["compound"] == "hard" else 0.90
    return lat


def systems(state, out, mem):
    me, race = state["me"], state["race"]
    boil = me.get("boil_c", 115.0)
    c = me.get("coolant_temp_c", 80.0)
    if c > boil - 14:
        mem["cool"] = True
    elif c < boil - 19:
        mem["cool"] = False
    out["ecu_trim_mode"] = "cool_lean" if mem.get("cool") else (
        "wet_traction" if me.get("surface_moisture", 0.0) > 0.45 else "full_power")
    out["radiator_fan_override"] = clamp((c - (boil - 22)) / 5.0, 0.0, 1.0)
    pull = me.get("goggle_dirt_pct", 0.0) > 0.3 and me.get("tear_offs_remaining", 0) > 0 and not mem.get("cv")
    out["clear_vision"] = pull
    mem["cv"] = pull
    rough = me.get("rough", 0.0)
    out["rider_stance"] = 1.0 if (me["airborne"] or rough > 0.06 or me.get("slope", 0.0) > 0.12) else 0.0
    # mechanics area
    if me.get("in_pit"):
        mem["pit_req"] = None
        return
    left = race.get("clock_left")
    if left is None:
        return
    ltg = race.get("laps_to_go")
    lap = L["length"] / 13.0            # our lap time, roughly
    remain = left + 2.5 * lap if ltg is None else ltg * lap
    acts = []
    dmg = me.get("damage") or {}
    clog = me.get("radiator_clog_pct", 0.0)
    if (clog > 0.35 or (me.get("tear_offs_remaining", 0) == 0 and me.get("goggle_dirt_pct", 0.0) > 0.5)) \
            and remain > 150:
        acts.append("goggles")
    if (dmg.get("radiator_leak") or abs(dmg.get("bent_bars", 0.0)) > 0.06) and remain > 150:
        acts.append("repair")
    if me.get("coolant_level", 1.0) < 0.5 and not acts and remain > 100:
        acts.append("goggles")
    if acts and me.get("penalty_owed", 0.0) > 0:
        acts.insert(0, "serve_penalty")
    if acts:
        mem["pit_req"] = {"actions": acts}
        s = me["s"]
        entry = float((state.get("pit_lane") or {}).get("entry", 15.0))
        if (entry - s) % L["length"] < 250:
            out["pit"] = mem["pit_req"]
    else:
        if mem.get("pit_req"):
            out["pit"] = False
        mem["pit_req"] = None


def lane(state, mem):
    """The middle of the track, unless someone is in it: the nearest lane clear of riders and of anyone down."""
    me = state["me"]
    d, v, hw = me["d"], me["speed"], me.get("half_width", 6.0)
    for p in state["ahead"][int(min(40, 0.8 * v + 2)):int(min(60, 1.5 * v + 4))]:   # the track narrowing ahead
        if p is not None:
            hw = min(hw, p["width"] / 2)
    obst, bands = [], []
    lo, hi = -hw + 1.0, hw - 1.0
    for o in state["riders"]:
        if not o["down"] and -3.0 < o["ds"] < 3.0:      # alongside: we never cut across him
            if o["d"] > d:
                hi = min(hi, o["d"] - 1.4)
            else:
                lo = max(lo, o["d"] + 1.4)
        if o["down"]:
            for b in o.get("bodies") or [dict(ds=o["ds"], d=o["d"])]:
                if -2.0 < b["ds"] < 70:
                    obst.append((b["ds"], b["d"]))
                    bands.append((b["d"] - 1.8, b["d"] + 1.8))
        elif -3.0 < o["ds"] < 3.0 or (0 < o["ds"] < 20 and o["speed"] < v):
            bands.append((o["d"] - 1.4, o["d"] + 1.4))
    best, cost = max(lo, min(hi, d)), 1e9
    x = -hw + 1.0
    while x <= hw - 1.0:
        c = abs(x) * 0.3 + abs(x - mem.get("lane", d)) * 0.5 + (0.0 if lo <= x <= hi else 100.0)
        if any(a < x < b for a, b in bands):
            c += 50.0
        if c < cost:
            best, cost = x, c
        x += 0.5
    mem["lane"] = best
    mem["squeezed"] = cost >= 50.0      # no clear lane we can get to: drop back
    return best, obst


def drive(state):
    me, ahead, mem = state["me"], state["ahead"], state["mem"]
    if "margin" not in mem:
        mem["margin"] = 0.88 + 0.04 * random.Random(me["name"]).random()
    if me.get("tire_compound"):
        CUR["compound"] = me["tire_compound"]
    v = me["speed"]
    out = {}
    systems(state, out, mem)
    if not state["go"]:
        out.update(clutch=1.0, throttle=0.6, front_brake=1.0)
        return out
    vis = [p for p in ahead if p is not None]        # dirty goggles: the far end is blind
    if not vis:
        out.update(throttle=0.2)
        return out
    if me["airborne"]:          # keep the bike roughly level with the ground ahead
        below = vis[min(len(vis) - 1, 20, int(v * 0.5))]["slope"]
        err = math.atan(below) - me["pitch"]
        out.update(steer=0.0, rider_lean_x=max(-1.0, min(1.0, -2 * me["roll"])))
        if err < -0.1:
            out["rear_brake"] = 0.6
        elif err > 0.1:
            out["throttle"] = 0.5
        return out
    vv = max(v, 3.0)
    look = max(4.0, 0.6 * vv)
    k = vis[min(3, len(vis) - 1)]["curvature"]
    d_t, obst = lane(state, mem)
    psi_want = max(-0.2, min(0.2, math.atan2(d_t - me["d"], look)))
    k_cmd = k + 2.0 * (psi_want - me["yaw"]) / look
    phi = math.atan(k_cmd * vv * vv / P["g"])
    lean_cap = math.atan(0.85 * P["mu"] * me.get("surface_grip", 1.0))    # never ask for more lean than grip
    phi = max(-lean_cap, min(lean_cap, phi))
    cs = max(0.0, min(1.0, (v - P["cs_v0"]) / P["cs_span"]))
    steer = -phi / (P["lean_max"] * P["steer_lean"]) if cs > 0.5 else k_cmd / P["direct_steer"]
    rut = max([me.get("rut", 0.0)] + [p["rut"][1] for p in vis[1:3]])
    if rut > 0.1 and abs(me["yaw"]) < 0.3 and v > 2.0:    # in a rut the bars steer directly: hold them still
        steer *= 1.0 - min(1.0, (rut - 0.1) / 0.1)
    steer -= (me.get("damage") or {}).get("bent_bars", 0.0)
    # grip under the tyre and ahead (moisture x compound)
    g_here = me.get("surface_grip", 1.0)
    mu = P["mu"] * (1 - P["grip_tire"] + P["grip_tire"] * me.get("tire_grip", 1.0))
    yellow = state["race"].get("yellow_zones") or []
    s0 = me["s"]
    # the slowest speed needed for anything coming up, braking at 55% of grip
    decel = 0.68 * mu * min(g_here, 1.0) * P["g"]
    target = 34.0
    for i, p in enumerate(vis[1:70], 1):
        limit = None
        if p["curvature"]:
            mo = p.get("moisture")
            gl = min(g_here + 0.03, grip(mo[1])) if mo else g_here
            limit = mem["margin"] * (0.9 if gl < 0.9 else 1.0) * math.sqrt(mu * gl * P["g"] / abs(p["curvature"]))
        elif p["slope"] > 0.15 and any(a - 1 <= (s0 + p["ds"]) % L["length"] <= b + 1 for a, b in WHOOPS):
            limit = 14.0                                # whoops: standing, steady speed
        elif p["slope"] > 0.15:
            peak = max(q["z"] for q in vis[i:i + 12]) - p["z"]
            limit = 5.0 if peak > 1.8 else 7.0          # big lips get rolled at walking pace
            ss = (s0 + p["ds"]) % L["length"]
            if any(0.0 <= (lp - ss) % L["length"] < 6.0 for lp, kind in GAPS):
                limit = 1.6                             # a gap jump: crawl over the lip
            for z0, z1 in yellow:
                if (ss - z0) % L["length"] <= (z1 - z0) % L["length"] + 30:
                    limit = 2.5                         # yellow flag: not even a hop (roll into a gap)
        if limit is not None:
            target = min(target, math.sqrt(limit * limit + 2 * decel * max(0.0, p["ds"] - 2)))
    for lp, kind in GAPS:       # a gap jump's lip (some kickers are too short to show as a face): crawl over it
        ds = (lp - s0) % L["length"]
        if ds < 250:
            target = min(target, math.sqrt(1.6 ** 2 + 2 * decel * max(0.0, ds - 6.0)))
    if len(vis) < 100:          # can't see the end: be able to stop where the sight ends
        target = min(target, math.sqrt(2 * decel * max(0.0, len(vis) - 8)) + 3.0)
    for o in state["riders"]:   # nobody gets run into (or landed on)
        if 0 < o["ds"] < 40 and not o["down"] and o["speed"] < v + 0.5 \
                and (abs(o["d"] - me["d"]) < 1.5 or abs(o["d"] - d_t) < 1.5):
            gap = 4.0 + (5.0 if o["airborne"] else 0.0)
            target = min(target, math.sqrt(max(0.0, o["speed"]) ** 2 + 2 * decel * max(0.0, o["ds"] - gap)))
    for ds0, bd in obst:        # somebody down ahead: round him at walking pace if he's anywhere near our way
        if abs(bd - d_t) < 2.2 or abs(bd - me["d"]) < 2.2:
            target = min(target, math.sqrt(3.0 ** 2 + 2 * decel * max(0.0, ds0 - 3.0)))
        elif ds0 < 25:
            target = min(target, 7.0)
    if mem.get("squeezed"):
        target = min(target, max(3.0, v - 2.5))
    pit = mem.get("pit_req")
    if pit:                     # the mechanics area starts where state.pit_lane says (SPEC 17: it scales)
        pl = state.get("pit_lane") or {}
        ds = (float(pl.get("entry", 15.0)) - s0) % L["length"]
        if ds < 250:
            lim = float(pl.get("speed_limit", 7.5)) - 1.0
            target = min(target, math.sqrt(lim ** 2 + 2 * 3.0 * max(0.0, ds - 3.0)))
    if v < target - 0.5:
        throttle, brake = 0.85, 0.0
    elif v > target + 0.3:
        throttle, brake = 0.0, min(1.0, (v - target) / 3)
    else:
        throttle, brake = 0.35, 0.0
    near_gap = any(-0.5 <= (lp - s0 + 0.5) % L["length"] - 0.5 < 7.0 for lp, kind in GAPS)
    if near_gap and v > 1.75:   # over a gap jump's lip under 2 m/s: the bike stays on the ground
        throttle, brake = 0.0, min(1.0, 0.4 + (v - 1.75))
    elif near_gap and v > 1.3:
        throttle = min(throttle, 0.25)
    if me.get("slip_ratio", 0.0) > 0.1:
        throttle *= max(0.4, 1.0 - 2.5 * (me["slip_ratio"] - 0.1))
    rear = 0.3 * brake
    if abs(me["roll"]) > 0.2 or abs(phi) > 0.25:      # leaned over: no hard front brake (it washes out)
        rear, brake = min(1.0, rear + brake), min(brake, 0.25)
    if k and 4.0 < v < 14.0:    # a hard rear brake in a turn pivots the rear round: at speed that's a lowside
        rear = min(rear, 0.28)
    clutch = max(0.0, 0.55 - v / 12) if v < 6 else 0.0
    out.update(throttle=throttle, clutch=clutch, front_brake=brake, rear_brake=rear,
               steer=max(-1.0, min(1.0, steer)), rider_lean_y=-0.4 if me["rough"] > 0.3 else 0.0)
    return out
