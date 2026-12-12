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


def init(track, params):
    P.update(params)
    L["length"] = float(track.get("length", 1879.0))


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
    remain = left + 2.5 * 200.0 if ltg is None else ltg * 200.0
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
        if s > L["length"] - 200 or s < 15:
            out["pit"] = mem["pit_req"]
    else:
        if mem.get("pit_req"):
            out["pit"] = False
        mem["pit_req"] = None


def drive(state):
    me, ahead, mem = state["me"], state["ahead"], state["mem"]
    if "margin" not in mem:
        mem["margin"] = 0.82 + 0.05 * random.Random(me["name"]).random()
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
    psi_want = math.atan2(-me["d"], look)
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
    decel = 0.55 * mu * min(g_here, 1.0) * P["g"]
    target = 30.0
    for i, p in enumerate(vis[1:70], 1):
        limit = None
        if p["curvature"]:
            mo = p.get("moisture")
            gl = min(g_here + 0.03, grip(mo[1])) if mo else g_here
            limit = mem["margin"] * (0.9 if gl < 0.9 else 1.0) * math.sqrt(mu * gl * P["g"] / abs(p["curvature"]))
        elif p["slope"] > 0.15:
            peak = max(q["z"] for q in vis[i:i + 12]) - p["z"]
            limit = 5.0 if peak > 1.8 else 7.0          # big lips get rolled at walking pace
            ss = (s0 + p["ds"]) % L["length"]
            for z0, z1 in yellow:
                if (ss - z0) % L["length"] <= (z1 - z0) % L["length"] + 30:
                    limit = 2.5                         # yellow flag: not even a hop (roll into a gap)
        if limit is not None:
            target = min(target, math.sqrt(limit * limit + 2 * decel * max(0.0, p["ds"] - 2)))
    if len(vis) < 100:          # can't see the end: be able to stop where the sight ends
        target = min(target, math.sqrt(2 * decel * max(0.0, len(vis) - 8)) + 3.0)
    for o in state["riders"]:   # nobody gets run into
        if 0 < o["ds"] < 30 and abs(o["d"] - me["d"]) < 1.2 and not o["airborne"] and o["speed"] < v:
            target = min(target, math.sqrt(o["speed"] ** 2 + 2 * decel * max(0.0, o["ds"] - 3.0)) + 1.5)
    pit = mem.get("pit_req")
    if pit:
        ds = (15.0 - s0) % L["length"]
        if ds < 120:
            target = min(target, math.sqrt(6.5 ** 2 + 2 * 3.0 * max(0.0, ds - 3.0)))
    if v < target - 0.5:
        throttle, brake = 0.85, 0.0
    elif v > target + 0.3:
        throttle, brake = 0.0, min(1.0, (v - target) / 3)
    else:
        throttle, brake = 0.35, 0.0
    if me.get("slip_ratio", 0.0) > 0.1:
        throttle *= max(0.4, 1.0 - 2.5 * (me["slip_ratio"] - 0.1))
    rear = 0.3 * brake
    if abs(me["roll"]) > 0.2 or abs(phi) > 0.25:      # leaned over: no hard front brake (it washes out)
        rear, brake = min(1.0, rear + brake), min(brake, 0.25)
    clutch = max(0.0, 0.55 - v / 12) if v < 6 else 0.0
    out.update(throttle=throttle, clutch=clutch, front_brake=brake, rear_brake=rear,
               steer=max(-1.0, min(1.0, steer)), rider_lean_y=-0.4 if me["rough"] > 0.3 else 0.0)
    return out
