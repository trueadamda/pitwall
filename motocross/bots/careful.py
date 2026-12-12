"""careful: safety first. Rolls every jump, brakes early, stays in the middle, keeps the bike level in the air.

It rarely crashes, but it loses time on every jump and in every turn.
"""
import math
import random

API = "mx2"
P = {}


def init(track, params):
    P.update(params)


def setup(ctx):
    return {"ecu_map": {"torque_curve": [.5, .58, .66, .74, .82, .88, .92, .92, .9, .82], "throttle_response": 0.35,
                        "engine_braking": 0.5, "rev_limiter": 12000},
            "suspension_stiffness": 0.6, "gear_ratio": 0.5}


def drive(state):
    me, ahead, mem = state["me"], state["ahead"], state["mem"]
    if "margin" not in mem:
        mem["margin"] = 0.82 + 0.05 * random.Random(me["name"]).random()
    v = me["speed"]
    if not state["go"]:
        return {"clutch": 1.0, "throttle": 0.6, "front_brake": 1.0}
    if me["airborne"]:          # keep the bike roughly level with the ground ahead
        below = ahead[min(20, int(v * 0.5))]["slope"]
        err = math.atan(below) - me["pitch"]
        out = {"steer": 0.0, "rider_lean_x": max(-1.0, min(1.0, -2 * me["roll"]))}
        if err < -0.1:
            out["rear_brake"] = 0.6
        elif err > 0.1:
            out["throttle"] = 0.5
        return out
    vv = max(v, 3.0)
    look = max(4.0, 0.6 * vv)
    k = ahead[3]["curvature"]
    psi_want = math.atan2(-me["d"], look)
    k_cmd = k + 2.0 * (psi_want - me["yaw"]) / look
    phi = math.atan(k_cmd * vv * vv / P["g"])
    cs = max(0.0, min(1.0, (v - P["cs_v0"]) / P["cs_span"]))
    steer = -phi / (P["lean_max"] * P["steer_lean"]) if cs > 0.5 else k_cmd / P["direct_steer"]
    # the slowest speed needed for anything coming up, braking at 55% of grip
    decel = 0.55 * P["mu"] * P["g"]
    target = 30.0
    for i, p in enumerate(ahead[1:70], 1):
        limit = None
        if p["curvature"]:
            limit = mem["margin"] * math.sqrt(P["mu"] * P["g"] / abs(p["curvature"]))
        elif p["slope"] > 0.15:
            peak = max(q["z"] for q in ahead[i:i + 12]) - p["z"]
            limit = 5.0 if peak > 1.8 else 7.0          # big lips get rolled at walking pace
        if limit is not None:
            target = min(target, math.sqrt(limit * limit + 2 * decel * max(0.0, p["ds"] - 2)))
    if v < target - 0.5:
        throttle, brake = 0.85, 0.0
    elif v > target + 0.3:
        throttle, brake = 0.0, min(1.0, (v - target) / 3)
    else:
        throttle, brake = 0.35, 0.0
    clutch = max(0.0, 0.55 - v / 12) if v < 6 else 0.0
    return {"throttle": throttle, "clutch": clutch, "front_brake": brake, "rear_brake": 0.3 * brake,
            "steer": max(-1.0, min(1.0, steer)), "rider_lean_y": -0.4 if me["rough"] > 0.3 else 0.0}
