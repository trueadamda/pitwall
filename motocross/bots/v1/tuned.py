"""A tuned rider: plans every jump, flies the bike, uses the berms.

- Jumps: for each lip it simulates the flight on the real terrain at a range of take-off speeds, with and without a
  scrub, and keeps the ones that land clean. On the way in it picks the fastest clean one it can actually reach.
- Air: it predicts where it will land and uses throttle (nose up) / rear brake (nose down) to match that slope.
- Turns: it rides the outside berm (banked: more lean, more speed), squares up before jumps, plans its braking.
"""
import math

P, T = {}, {}
PLANS = {}


def init(track, params):
    P.update(params)
    T.update(track)
    T["n"] = len(track["z"])


def ground(s):
    f = (s % T["length"]) / T["step"]
    i = int(f) % T["n"]
    j = (i + 1) % T["n"]
    u = f - int(f)
    return T["z"][i] * (1 - u) + T["z"][j] * u, (T["z"][j] - T["z"][i]) / T["step"]


def fly(s, z, vx, vz, dt=0.01, max_t=3.0):
    """Ballistic flight over the real terrain: (land_s, land_slope, impact_speed, airtime, speed_along_ground)."""
    t = 0.0
    while t < max_t:
        vx -= P["drag"] * vx * vx * dt
        vz -= P["g"] * dt
        s += vx * dt
        z += vz * dt
        t += dt
        g, sl = ground(s)
        if z <= g:
            gl = math.atan(sl)
            impact = -(-vx * math.sin(gl) + vz * math.cos(gl))
            return s, sl, impact, t, vx * math.cos(gl) + vz * math.sin(gl)
    return s, 0.0, 99.0, t, 0.0


def plan_jump(lip_s):
    """Every clean way over the lip at lip_s: list of dict(u, scrub, score), best score first. Cached."""
    key = round(lip_s % T["length"], 1)
    if key in PLANS:
        return PLANS[key]
    z_lip = ground(lip_s)[0]
    gam = math.atan(ground(lip_s - 0.3)[1])
    good = []
    for scrub in (0.0, 1.0):
        for u10 in range(30, 260, 5):
            u = u10 / 10
            cut = P["scrub_cut"] * scrub
            land_s, sl, impact, air, vt = fly(lip_s, z_lip, u * math.cos(gam), u * math.sin(gam) * (1 - cut))
            if air < 0.25:          # just rolls over the top
                ok = impact < 6.0
            else:                   # can the air controller turn the bike to the landing slope in time?
                pitch_need = abs(math.atan(sl) - (gam * (1 - cut) + P["takeoff_spin"] * air))
                ok = impact < 5.2 and pitch_need < 0.45 * air + 0.1 and sl < 0.05
            if ok:
                good.append(dict(u=u, scrub=scrub, score=vt - 0.8 * air, air=air))
    good.sort(key=lambda g: -g["score"])
    PLANS[key] = good
    return good


def find_lips(me, ahead):
    """Lips in the next 60 m: the slope goes from rising to falling sharply."""
    lips = []
    for a, b in zip(ahead[:60], ahead[1:61]):
        if a["slope"] > 0.12 and b["slope"] < a["slope"] - 0.25:
            s0 = me["s"] + a["ds"]
            lip = s0
            for k in range(1, 6):
                if ground(s0 + k * 0.25)[1] < a["slope"] - 0.25:
                    lip = s0 + k * 0.25
                    break
            lips.append((lip - me["s"], lip))
    return lips


def outside_line(p, me):
    """1.6 m in from the outer edge of the turn at sample p, but 0.5 m inside the edge we're at now."""
    reach = min(p["width"] / 2 - 1.6, me["half_width"] - 0.5)
    return -math.copysign(reach, p["curvature"])


def drive(state):
    me, ahead = state["me"], state["ahead"]
    v, s, d = me["v"], me["s"], me["d"]

    # ---------------- in the air: match the landing slope
    if me["air"]:
        land_s, sl, impact, t_left, vt = fly(s, me["z"], me["vx"], me["vz"])
        want = math.atan(sl) + math.radians(3)          # touch down rear wheel first
        rate_want = (want - me["pitch"]) / max(t_left, 0.12)
        acc = 5.0 * (rate_want - me["pitch_rate"]) + P["air_damp"] * me["pitch_rate"]
        return {"throttle": min(1.0, max(0.0, acc / P["air_throttle"])),
                "rear_brake": min(1.0, max(0.0, -acc / P["air_brake"])), "lean": 0.0}

    lips = find_lips(me, ahead)
    next_lip = lips[0] if lips else None

    # ---------------- line
    d_target = 0.0
    if ahead[0]["curvature"]:
        end = next((p["ds"] for p in ahead if not p["curvature"]), 999)
        if end > max(6.0, 0.8 * v):
            d_target = outside_line(ahead[0], me)           # stay on the berm
        else:                                               # turn ending: head for the next one, or the middle
            nxt = next((p for p in ahead[end:45] if p["curvature"]), None)
            d_target = outside_line(nxt, me) if nxt else 0.0
    else:
        nxt = next((p for p in ahead[:45] if p["curvature"]), None)
        if nxt:
            d_target = outside_line(nxt, me)
    for o in state["riders"]:   # someone slower right in front on our line: go round them
        if 0 < o["ds"] < 10 and abs(o["d"] - d_target) < 1.2 and o["v"] < v:
            d_target += 2.2 if o["d"] <= d_target else -2.2
    squaring = next_lip is not None and next_lip[0] < max(8.0, 1.1 * v)
    look = max(6.0, 1.0 * v)
    k_here = ahead[min(30, int(0.25 * v) + 1)]["curvature"]   # lean takes ~0.25 s to build: read the curve that far on
    if squaring:                                              # square up for the jump: straight, no drift
        psi_want = 0.0
    else:
        psi_want = max(-0.2, min(0.2, math.atan2(d_target - d, look)))
    k_cmd = k_here / max(0.3, 1 - k_here * d) + 1.6 * (psi_want - me["psi"]) / look
    lean_rad = math.atan(k_cmd * max(v, 3) ** 2 / P["g"])
    k0 = ahead[0]["curvature"]
    on_berm = k0 != 0 and d * -math.copysign(1, k0) > me["half_width"] - 2.8
    lean_cap = math.atan(P["mu"] * 0.93)
    if on_berm and lean_rad * k0 > 0:     # leaning into the turn on the berm: the bank holds more
        lean_cap += abs(ahead[0]["berm"])
    lean = max(-lean_cap, min(lean_cap, lean_rad)) / P["lean_max"]

    # ---------------- speed plan: turns and the next jump
    decel = 0.75 * P["mu"] * P["g"]
    target, scrub = 30.0, 0.0
    for p in ahead[1:70]:
        if p["curvature"]:
            berm_line = d_target != 0 and (abs(d - d_target) < 1.2 or p["ds"] > 15)
            r = 1 / abs(p["curvature"]) + (abs(d_target) if berm_line else 0.0)
            bank = abs(p["berm"]) if berm_line else 0.0
            lean_ok = min(P["lean_max"] - 0.03, math.atan(P["mu"] * 0.92) + bank)
            v_turn = 0.92 * math.sqrt(P["g"] * r * math.tan(lean_ok))
            target = min(target, math.sqrt(v_turn ** 2 + 2 * decel * max(0, p["ds"] - 1.5)))
    if next_lip is not None:
        dist, lip = next_lip
        z_lip = ground(lip)[0]
        climb = max(0.0, z_lip - me["z"])
        # the fastest we could be at the lip: flat out from here, minus the climb
        a_avg = 0.85 * min(P["engine_a"], P["engine_p"] / max(v, 1.0)) - P["drag"] * v * v
        u_reach = math.sqrt(max(0.0, v * v + 2 * a_avg * max(0.0, dist - 1) - 2 * P["g"] * climb))
        options = plan_jump(lip)
        pick = next((o for o in options if o["u"] <= u_reach - 0.4), None)
        if pick is None:   # can't reach any clean speed: take the slowest clean one, or roll it
            pick = min(options, key=lambda o: o["u"]) if options else dict(u=4.0, scrub=0.0)
        mem = state["mem"]
        mem["lip"], mem["u"] = round(lip, 1), pick["u"]
        if me["slope"] > 0.1 and dist < 9:      # on the face: aim for the planned lip speed
            v_lip = math.sqrt(max(0.0, v * v - 2 * P["g"] * climb))
            target = min(target, pick["u"] + (v - v_lip))
            if dist < 3.5 and pick["scrub"]:
                scrub = 1.0
        else:
            v_base = math.sqrt(pick["u"] ** 2 + 2 * P["g"] * climb * 0.9)
            target = min(target, math.sqrt(v_base ** 2 + 2 * decel * max(0, dist - 7)))

    if v < target - 0.4:
        throttle, brake = 1.0, 0.0
    elif v > target + 0.25:
        throttle, brake = 0.0, min(1.0, (v - target) / 2.5)
    else:
        throttle, brake = 0.5, 0.0
    if me["recovering"]:
        throttle = min(throttle, 0.6)
    rear = 0.0
    if abs(me["lean"]) > 0.3:          # leaned over: trail the rear brake, keep the front light
        rear, brake = min(1.0, brake * 1.6), min(brake, 0.25)
    return {"throttle": throttle, "front_brake": brake, "rear_brake": rear, "lean": lean, "scrub": scrub}
