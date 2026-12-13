"""basic: what you get from "make it go fast".

Throttle pinned (in the air too, which lifts the nose: it loops out), brakes late and hard for the turns, rides
the middle of the track, never thinks about jumps, never touches the clutch.
"""
import math
import random

API = "mx2"
P = {}


def init(track, params):
    P.update(params)


def setup(ctx):
    return {"ecu_map": {"torque_curve": [.8, .9, 1, 1, 1, 1, 1, 1, 1, 1], "throttle_response": 1.0,
                        "engine_braking": 0.3, "rev_limiter": 14000},
            "suspension_stiffness": 0.5, "gear_ratio": 0.7}


def drive(state):
    me, ahead, mem = state["me"], state["ahead"], state["mem"]
    if "late" not in mem:
        mem["late"] = 0.86 + 0.14 * random.Random(me["name"]).random()   # how late this one brakes
    if not state["go"]:
        return {"throttle": 1.0, "front_brake": 1.0}
    if me["airborne"]:          # keep it pinned... unless the nose is way up
        return {"throttle": 0.0 if me["pitch"] > 0.25 else 1.0}
    v = max(me["speed"], 3.0)
    # steer back to the middle of the track, leaning for the curve just ahead
    k = ahead[3]["curvature"]
    look = max(4.0, 0.6 * v)
    psi_want = math.atan2(-me["d"], look)
    k_cmd = k + 2.0 * (psi_want - me["yaw"]) / look
    phi = math.atan(k_cmd * v * v / P["g"])
    phi = max(-0.6, min(0.6, phi))        # it does know not to lie the bike down on the flat
    steer = max(-1.0, min(1.0, -phi / (P["lean_max"] * P["steer_lean"])))
    # brake for the next turn if we're over plain grip speed (off the gas once in it)
    throttle, brake = 1.0, 0.0
    for p in ahead:
        if p["curvature"]:
            v_turn = mem["late"] * math.sqrt(P["mu"] * P["g"] / abs(p["curvature"]))
            if p["ds"] < 2 and v > v_turn:
                throttle = 0.0
            elif v * v > v_turn * v_turn + 2 * 6.0 * p["ds"]:
                throttle, brake = 0.0, 1.0
            break
    if abs(phi) > 0.3:          # it has learnt (the hard way) not to grab the front leaned over
        brake = min(brake, 0.4)
    return {"throttle": throttle, "front_brake": brake, "steer": steer}
