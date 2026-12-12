"""Safety first: slow right down for every jump and roll it, brake early for turns, stay in the middle.

It rarely crashes, but it loses time on every jump.
"""
import math

P = {}
ROLL_SPEED = 8.5     # m/s at the bottom of any jump face


def init(track, params):
    P.update(params)


def drive(state):
    me, ahead = state["me"], state["ahead"]
    v = me["v"]
    look = max(4.0, 0.6 * v)
    k = ahead[3]["curvature"]
    psi_want = math.atan2(-me["d"], look)
    k_cmd = k + 2.0 * (psi_want - me["psi"]) / look
    lean = math.atan(k_cmd * max(v, 3) ** 2 / P["g"]) / P["lean_max"]

    # the slowest speed we must be at for anything coming up, braking at 60% of grip
    decel = 0.6 * P["mu"] * P["g"]
    target = 30.0
    for i, p in enumerate(ahead[1:60], 1):
        limit = None
        if p["curvature"]:
            limit = 0.8 * math.sqrt(P["mu"] * P["g"] / abs(p["curvature"]))
        elif p["slope"] > 0.15:
            peak = max(q["z"] for q in ahead[i:i + 12]) - me["z"] * 0
            limit = max(5.0, ROLL_SPEED - 1.5 * peak)     # the taller the jump, the slower we roll it
        if limit is not None:
            target = min(target, math.sqrt(limit * limit + 2 * decel * max(0, p["ds"] - 2)))
    if me["air"]:                 # in the air: keep the bike roughly level with the ground ahead
        below = ahead[min(20, int(v * 0.5))]["slope"]
        err = math.atan(below) - me["pitch"]
        if err < -0.1:
            return {"throttle": 0.0, "rear_brake": 0.6, "lean": lean}
        if err > 0.1:
            return {"throttle": 0.5, "rear_brake": 0.0, "lean": lean}
        return {"throttle": 0.0, "rear_brake": 0.0, "lean": lean}
    if v < target - 0.5:
        throttle, brake = 1.0, 0.0
    elif v > target + 0.3:
        throttle, brake = 0.0, min(1.0, (v - target) / 3)
    else:
        throttle, brake = 0.4, 0.0
    return {"throttle": throttle, "front_brake": brake, "lean": lean}
