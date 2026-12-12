"""tuned: plans every jump, flies the bike, rides the berms. One fixed line all day.

- Jumps: for each lip it simulates the flight over the real terrain at a range of take-off speeds, with and
  without a scrub, and keeps the speeds that land clean. On the way in it aims for the fastest one it can reach.
- Air: predicts where it will land; throttle (nose up) / rear brake (nose down) to match the landing slope,
  steer and lean_x to straighten out a scrub before touching down.
- Turns: rides the outside berm (banked: more lean, more speed), squares up for the jumps, plans its braking.
- Start: clutch in, revs up, feeds the clutch out with the throttle pinned.
It never looks at the ruts or the bumps, and its setup never changes.
"""
import math
import random

API = "mx2"
P, T = {}, {}
LIPS, TURNS, PLANS = [], [], {}
STIFF = 0.55
SETUP = {"ecu_map": {"torque_curve": [.55, .66, .77, .87, .94, .98, 1, 1, .96, .86],
                     "throttle_response": 0.65, "engine_braking": 0.4, "rev_limiter": 12800},
         "suspension_stiffness": STIFF, "gear_ratio": 0.5}


def init(track, params):
    P.update(params)
    T.update(track)
    z, n = track["z"], len(track["z"])
    T["n"] = n
    sl = [(z[(i + 1) % n] - z[i]) / 0.25 for i in range(n)]
    T["sl"] = sl
    whoops = [(f["start"], f["end"]) for f in track["features"] if f["peak"] < 0.7]
    T["whoops"] = whoops
    LIPS[:] = [(i + 1) * 0.25 for i in range(n) if sl[i] > 0.12 and sl[(i + 1) % n] < sl[i] - 0.15
               and not any(a - 1 <= i * 0.25 <= b for a, b in whoops)]
    k, i = track["kappa"], 0
    while i < n:
        if k[i]:
            j = i
            while j < n and k[j] == k[i]:
                j += 1
            TURNS.append(dict(a=i * 0.25, b=j * 0.25, k=k[i], R=1 / abs(k[i]), hw=track["width"][(i + j) // 2] / 2))
            i = j
        else:
            i += 1


def setup(ctx):
    return SETUP


def gate_pick(ctx):
    return min(ctx["free"])            # the inside one: Turn 1 is a left


# ------------------------------------------------------------------ terrain and flight
def ground(s):
    f = (s % T["length"]) / 0.25
    i = int(f) % T["n"]
    u = f - int(f)
    z = T["z"]
    return z[i] * (1 - u) + z[(i + 1) % T["n"]] * u, T["sl"][i]


def fly(s, z, vx, vz, dt=0.02, max_t=3.0):
    """Ballistic flight over the real terrain: (land_s, land_slope, impact, airtime, speed_along_ground)."""
    t, g, drag = 0.0, P["g"], P["drag"]
    while t < max_t:
        vx -= drag * vx * vx * dt
        vz -= g * dt
        s += vx * dt
        z += vz * dt
        t += dt
        gz, sl = ground(s)
        if z <= gz:
            gl = math.atan(sl)
            return s, sl, -(-vx * math.sin(gl) + vz * math.cos(gl)), t, vx * math.cos(gl) + vz * math.sin(gl)
    return s, 0.0, 99.0, t, 0.0


def plan_jump(lip):
    """Every clean way over this lip: list of dict(u, scrub, score), best first. Cached per lip."""
    key = round(lip % T["length"], 2)
    if key in PLANS:
        return PLANS[key]
    z_lip = ground(lip)[0]
    gam = math.atan(ground(lip - 0.3)[1])
    pop = 0.3 * (STIFF - 0.5)
    good, survivable = [], []
    for scrub in (0.0, 1.0):
        for u10 in range(30, 270, 5):
            u = u10 / 10
            cut = P["scrub_cut"] * scrub
            land, sl, impact, air, vt = fly(lip, z_lip, u * math.cos(gam) * (1 - 0.03 * scrub),
                                            u * math.sin(gam) * (1 - cut) + pop, dt=0.01)
            if air < 0.25:
                ok = impact < 6.0
            else:
                need = abs(math.atan(sl) - (gam * (1 - 0.5 * scrub) + P["takeoff_spin"] * air))
                ok = impact < 5.3 and need < 0.42 * air + 0.08 and sl < 0.05 and (scrub == 0 or air > 0.5)
                if not ok and scrub == 0 and u <= 8.0 and impact < 7.8 and need < 0.42 * air + 0.2:
                    survivable.append(dict(u=u, scrub=0.0, score=vt, air=air, impact=impact))
            if ok:
                good.append(dict(u=u, scrub=scrub, score=vt - 0.8 * air, air=air))
    good.sort(key=lambda g: -g["score"])
    PLANS[key] = (good, survivable)
    return PLANS[key]


def reach(v, gear, dist, climb):
    """Speed at the end of `dist` metres flat out from v, climbing `climb` m (through our own gearbox)."""
    em = SETUP["ecu_map"]
    fin = 0.85 + 0.3 * SETUP["gear_ratio"]
    kg = [12500.0 / vt * fin for vt in P["gear_top"]]
    lim, tc = em["rev_limiter"], em["torque_curve"]
    g = max(1, min(5, gear))
    sin_c = climb / max(dist, 1.0)
    x = 0.0
    while x < dist:
        rpm = v * kg[g - 1]
        if rpm >= lim and g < 5:
            g += 1
            rpm = v * kg[g - 1]
        elif rpm < 0.45 * lim and g > 1:
            g -= 1
            rpm = v * kg[g - 1]
        f = rpm / P["rpm_max"] * 10 - 1
        j = max(0, min(8, int(f)))
        tq = tc[j] + (tc[j + 1] - tc[j]) * max(0.0, min(1.0, f - j)) if rpm < lim else 0.0
        a = 0.95 * tq * P["a_gear1"] * kg[g - 1] / kg[0] - P["drag"] * v * v - P["roll_res"] - P["g"] * sin_c
        v = math.sqrt(max(0.0, v * v + 2 * a * 1.0))
        x += 1.0
    return v


def next_lip(s, within=60.0):
    L = T["length"]
    best = None
    for lip in LIPS:
        ds = (lip - s) % L
        if 0.3 < ds < within and (best is None or ds < best[0]):
            best = (ds, lip)
    return best


def accel(v):
    """Rough full-throttle acceleration on the flat at speed v."""
    gt = P["gear_top"][0]
    return 0.85 * P["a_gear1"] * gt / max(v, gt) - P["drag"] * v * v - P["roll_res"]


# ------------------------------------------------------------------ line and speed
def turn_line(t):
    """Our line through turn t: (d, radius, bank)."""
    sgn = 1.0 if t["k"] > 0 else -1.0
    d = -sgn * (t["hw"] - 1.6)
    return d, t["R"] + t["hw"] - 1.6, T["berm_bank"]


def upcoming_turns(s, within):
    L = T["length"]
    out = []
    for t in TURNS:
        da = (t["a"] - s) % L
        db = (t["b"] - s) % L
        if db < da:                     # we're inside this turn
            out.append((0.0, db, t))
        elif da < within:
            out.append((da, db, t))
    out.sort(key=lambda x: x[0])
    return out


def drive(state):
    me, mem = state["me"], state["mem"]
    if "rng" not in mem:
        rnd = random.Random(me["name"])
        mem["rng"] = rnd
        mem["margin"] = 0.93 + 0.03 * rnd.random()
        mem["brake_k"] = 0.78 + 0.06 * rnd.random()
    v, s, d = me["speed"], me["s"], me["d"]
    g = P["g"]

    if not state["go"]:                 # on the gate: clutch in, revs up
        return {"clutch": 1.0, "throttle": 0.85, "front_brake": 1.0}
    if me["airborne"]:
        return fly_bike(me, mem)
    mem["psi0"] = me["yaw"]

    # ---------------- jumps
    lip = next_lip(s)
    turns = upcoming_turns(s, 160.0)
    # ---------------- line
    in_turn = turns and turns[0][0] == 0.0
    d_target = mem.get("d_target", d)
    if in_turn:
        d_target = turn_line(turns[0][2])[0]
    else:
        nxt = turns[0] if turns else None
        if nxt and nxt[0] < max(70.0, 3.5 * v):
            d_target = turn_line(nxt[2])[0]
    mem["d_target"] = d_target
    for o in state["riders"]:           # someone slower right in front on our line: go round
        if 0 < o["ds"] < 10 and abs(o["d"] - d_target) < 1.2 and o["speed"] < v and not o["airborne"]:
            d_target += 2.2 if o["d"] <= d_target else -2.2
    hw = me["half_width"]
    hw_soon = min(hw, T["width"][int(((s + 0.8 * v + 2) % T["length"]) / 0.25) % T["n"]] / 2)
    d_target = max(-hw_soon + 0.8, min(hw_soon - 0.8, d_target))
    squaring = lip is not None and lip[0] < max(8.0, 1.1 * v)
    look = max(6.0, 1.0 * v)
    psi_want = 0.0 if squaring else max(-0.2, min(0.2, math.atan2(d_target - d, look)))
    k_ahead = T["kappa"][int(((s + 0.25 * v + 1) % T["length"]) / 0.25) % T["n"]]
    k_cmd = k_ahead / max(0.3, 1 - k_ahead * d) + 1.8 * (psi_want - me["yaw"]) / look
    mu = P["mu"] * (1 - P["grip_tire"] + P["grip_tire"] * me["tire_grip"])
    phi = math.atan(k_cmd * max(v, 3) ** 2 / g)
    k0 = T["kappa"][int((s % T["length"]) / 0.25) % T["n"]]
    on_berm = k0 != 0 and d * -math.copysign(1, k0) > hw - 3.6
    cap = math.atan(mu * 0.93) + (T["berm_bank"] if on_berm and phi * k0 > 0 else 0.0)
    cap = min(cap, P["lean_max"] - 0.02)
    phi = max(-cap, min(cap, phi))
    lean_x = 0.5 * (1 if phi > 0 else -1) if on_berm and abs(phi) > 0.3 else 0.0

    # ---------------- speed plan
    decel = mem["brake_k"] * mu * g
    target = 40.0
    for da, db, t in turns[:3]:
        dl, R, bank = turn_line(t)
        if abs(d - dl) > 2.5 and da < 10:   # off our line: plain flat grip at the radius we're on
            R, bank = t["R"] - d * (1 if t["k"] > 0 else -1), 0.0
        lean_ok = min(P["lean_max"] - 0.04, math.atan(mu * 0.92) + bank)
        vt = mem["margin"] * math.sqrt(g * max(R, 4.0) * math.tan(lean_ok))
        target = min(target, math.sqrt(vt * vt + 2 * decel * max(0.0, da - 1.0)))
    scrub = False
    if lip is not None:
        dist, lp = lip
        z_lip = ground(lp)[0]
        climb = max(0.0, z_lip - me["z"])
        u_reach = reach(v, me["gear"], max(0.0, dist - 1), climb)
        opts, survivable = plan_jump(lp)
        pick = next((o for o in opts if o["u"] <= u_reach - 0.4), None)
        if pick is None:        # can't get there fast enough: the best landing we can still make, or roll it
            pick = max((o for o in survivable if o["u"] <= u_reach - 0.4), key=lambda o: o["u"], default=None)
            if pick is None:
                pick = min(opts, key=lambda o: o["u"]) if opts else dict(u=4.0, scrub=0.0)
        prev = mem.get("pick")
        if prev and prev[0] == round(lp, 1) and dist < 22:
            pick = prev[1]                  # committed: no changing our mind on the run-up
        mem["pick"] = (round(lp, 1), pick)
        if me["slope"] > 0.1 and dist < 9:      # on the face: aim for the planned lip speed
            v_lip = math.sqrt(max(0.0, v * v - 2 * g * climb))
            target = min(target, pick["u"] + (v - v_lip))
            scrub = pick["scrub"] > 0 and dist < max(4.5, 0.45 * v)
        else:
            v_base = math.sqrt(pick["u"] ** 2 + 2 * g * climb * 0.9)
            target = min(target, math.sqrt(v_base ** 2 + 2 * decel * max(0.0, dist - 7)))

    # ---------------- pedals
    if v < target - 0.4:
        throttle, brake = 1.0, 0.0
    elif v > target + 0.25:
        throttle, brake = 0.0, min(1.0, (v - target) / 2.5)
    else:
        throttle, brake = 0.5, 0.0
    if me["recovering"]:
        throttle = min(throttle, 0.6)
    if me["slip_ratio"] > 0.35:
        throttle *= 0.7
    rear = 0.0
    if abs(me["roll"]) > 0.3:           # leaned over: trail the rear brake, keep the front light
        rear, brake = min(1.0, brake * 1.6), min(brake, 0.25)
    clutch = max(0.0, 0.5 - v / 14) if v < 7 else 0.0   # launches and restarts
    steer = steer_for(phi, v, k_cmd, lean_x)
    if scrub:
        steer = 0.9
    # weight forward when it's pulling hard in the low gears (no wheelies), neutral near a lip
    ly = 0.3 if throttle > 0.9 and v < 14 and (lip is None or lip[0] > 15) else 0.0
    return {"throttle": throttle, "clutch": clutch, "front_brake": brake, "rear_brake": rear,
            "steer": steer, "rider_lean_x": lean_x, "rider_lean_y": ly}


def steer_for(phi, v, k_cmd, lean_x):
    """Bars for a wanted lean: counter-steer at speed, point the bars at walking pace."""
    cs = max(0.0, min(1.0, (v - P["cs_v0"]) / P["cs_span"]))
    if cs > 0.5:
        st = -(phi / P["lean_max"] - P["leanx_lean"] * lean_x) / (P["steer_lean"] * cs)
    else:
        st = k_cmd / P["direct_steer"]
    return max(-1.0, min(1.0, st))


def fly_bike(me, mem):
    land, sl, impact, t_left, vt = fly(me["s"], me["z"], me["vx"], me["vz"])
    want = math.atan(sl) + 0.05                     # rear wheel first
    rate_want = (want - me["pitch"]) / max(t_left, 0.12)
    acc = 5.0 * (rate_want - me["pitch_rate"]) + P["air_damp"] * me["pitch_rate"]
    whip = me["yaw"] - mem.get("psi0", 0.0)
    steer = max(-1.0, min(1.0, -3.0 * whip - 1.2 * me["yaw_rate"]))
    lean_x = max(-1.0, min(1.0, -3.0 * me["roll"] - 1.2 * me["roll_rate"]))
    return {"throttle": max(0.0, min(1.0, acc / P["air_throttle"])),
            "rear_brake": max(0.0, min(1.0, -acc / P["air_brake"])), "steer": steer, "rider_lean_x": lean_x}
