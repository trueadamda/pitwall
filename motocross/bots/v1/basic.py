"""What you get from "make it go fast": pinned throttle, lean into the turns, brake a bit for corners.

It never thinks about jumps, and it keeps the throttle pinned in the air, which lifts the nose.
"""
import math

P = {}


def init(track, params):
    P.update(params)


def drive(state):
    me, ahead = state["me"], state["ahead"]
    v = me["v"]
    # steer back to the middle of the track, leaning for the curve just ahead
    k = ahead[3]["curvature"]
    look = max(4.0, 0.6 * v)
    psi_want = math.atan2(-me["d"], look)
    k_cmd = k + 2.0 * (psi_want - me["psi"]) / look
    lean = math.atan(k_cmd * max(v, 3) ** 2 / P["g"]) / P["lean_max"]
    # slow down for the next turn if going faster than plain grip allows (off the gas once in it)
    throttle, brake = 1.0, 0.0
    if ahead[0]["curvature"]:
        v_turn = math.sqrt(P["mu"] * P["g"] / abs(ahead[0]["curvature"]))
        if v > 0.9 * v_turn:
            throttle = 0.0
    else:
        for p in ahead[:30]:
            if p["curvature"]:
                v_turn = math.sqrt(P["mu"] * P["g"] / abs(p["curvature"]))
                if v * v > v_turn * v_turn + 2 * 4.5 * p["ds"]:
                    throttle, brake = 0.0, 0.6
                break
    return {"throttle": throttle, "front_brake": brake, "lean": lean}
