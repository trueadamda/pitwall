"""adaptive: everything tuned does, plus it reads the track as it wears and looks after the tyre.

- Jumps, air and starts as tuned: simulated take-off speeds, flies the bike to the landing, scrubs.
- Lines: before every turn it reads the ruts and braking bumps in the left / centre / right lanes and works out
  which line is quickest now: the berm while it's fresh, a rut of the right depth once one has formed (a rut is a
  little berm), away from the braking bumps and from ruts that have blown out. It commits before the turn so it
  never crosses a rut wall mid-corner.
- Tyre: traction control on the throttle (keeps the slip ratio low), so the rear tyre lasts the moto.
- Rough ground: weight back and a touch of rear brake over braking bumps.
- Setup: between motos it softens the suspension if the track got rough, and calms the engine map if it wore
  its tyre or ran hot in Moto 1.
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
    global STIFF
    if ctx.get("phase") == "moto2":
        wear = ctx.get("wear") or []
        rough = sum(w["rough_max"] for w in wear) / max(1, len(wear))
        mine = ctx.get("me") or {}
        em = SETUP["ecu_map"]
        if rough > 0.35:                      # bumpy now: softer suspension soaks it
            STIFF = 0.42
            SETUP["suspension_stiffness"] = STIFF
            PLANS.clear()                     # take-off pop changes with the stiffness
        if mine.get("tire", 1.0) < 0.75:      # ate the tyre: softer hit low down, smoother throttle
            em["torque_curve"] = [round(x * f, 3) for x, f in zip(em["torque_curve"], [.9, .92, .95, .97, 1, 1, 1, 1, 1, 1])]
            em["throttle_response"] = 0.5
        if mine.get("engine_temp", 0.0) > 0.95:
            em["rev_limiter"] = 12400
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
LINES = {}       # turn start -> (d, radius, bank, grip factor) chosen for this pass


def turn_line(t):
    """Our line through turn t: (d, radius, bank). The berm until we've read the turn's wear."""
    if t["a"] in LINES:
        return LINES[t["a"]][:3]
    sgn = 1.0 if t["k"] > 0 else -1.0
    d = -sgn * (t["hw"] - 1.6)
    return d, t["R"] + t["hw"] - 1.6, T["berm_bank"]


def rut_bank(depth):
    """How much a rut of this depth holds you, as a bank angle: best around 0.15-0.2 m, useless blown out."""
    if depth < 0.06:
        return 0.0
    return min(0.44, depth * 2.2) if depth <= 0.2 else max(0.0, 0.44 - (depth - 0.2) * 2.5)


def choose_line(t, da, db, ahead, d_now, tire):
    """Read the left/centre/right lanes through turn t (and its braking zone) and pick the quickest line."""
    sgn = 1.0 if t["k"] > 0 else -1.0       # +1: left turn, the inside is +d
    hw = t["hw"]
    a, b = int(max(0.0, da)), int(min(99.0, db))
    if b - a < 3:
        return
    lanes = {"left": 0, "centre": 1, "right": 2}
    rut = [0.0, 0.0, 0.0]
    rough = [0.0, 0.0, 0.0]
    brake_rough = [0.0, 0.0, 0.0]
    n = 0
    for k in range(a, b, 2):
        p = ahead[k]
        for j in range(3):
            rut[j] += p["rut"][j]
            rough[j] += p["rough"][j]
        n += 1
    rut = [x / n for x in rut]
    rough = [x / n for x in rough]
    m = 0
    for k in range(max(0, a - 25), a, 2):
        p = ahead[k]
        for j in range(3):
            brake_rough[j] += p["rough"][j]
        m += 1
    if m:
        brake_rough = [x / m for x in brake_rough]
    outside = lanes["right"] if sgn > 0 else lanes["left"]
    inside = lanes["left"] if sgn > 0 else lanes["right"]
    angle = abs(t["b"] - t["a"]) / t["R"]
    mu0 = P["mu"] * (1 - P["grip_tire"] + P["grip_tire"] * tire)
    cands = []
    for lane, d in ((outside, -sgn * (hw - 1.6)), (lanes["centre"], 0.0), (inside, sgn * hw * 0.62)):
        R = t["R"] - sgn * d
        if lane == outside:
            berm = T["berm_bank"] * (1 - 0.6 * min(1.0, max(0.0, rut[lane] - 0.2) / 0.18))
            bank = max(berm, rut_bank(rut[lane]))
        else:
            bank = rut_bank(rut[lane])
        mu = mu0 * (1 - P["grip_rough"] * rough[lane])
        lean_ok = min(P["lean_max"] - 0.04, math.atan(mu * 0.92) + bank)
        vt = math.sqrt(P["g"] * max(R, 4.0) * math.tan(lean_ok))
        cost = R * angle / vt + (24.0 - min(vt, 24.0)) ** 2 / (2 * 4.0 * 24.0)
        cost += 0.8 * brake_rough[lane] + max(0.0, rut[lane] - 0.22) * 4.0
        cost += 0.05 * abs(d - d_now) / hw * (1 + 10 * max(rut))      # moving across ruts costs
        cands.append((cost, d, R, bank, mu / mu0))
    best = min(cands)
    old = LINES.get(t["a"])
    if old is not None:
        same = next((c for c in cands if abs(c[1] - old[0]) < 0.5), None)
        if same is not None and same[0] - best[0] < 0.05:              # not worth changing
            best = same
    LINES[t["a"]] = (best[1], best[2], best[3], best[4], best[0])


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
    for da, db, t in turns:             # read the wear of each turn once per lap, before we commit to it
        key = "read_%.0f" % t["a"]
        if 12.0 < da < 85.0 and mem.get(key) != me["lap"]:
            choose_line(t, da, db, state["ahead"], d, me["tire_grip"])
            mem[key] = me["lap"]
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
        mu_t = mu * (LINES[t["a"]][3] if t["a"] in LINES else 1.0)
        lean_ok = min(P["lean_max"] - 0.04, math.atan(mu_t * 0.92) + bank)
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
    if me["slip_ratio"] > 0.1:          # traction control: spinning wears the tyre and goes nowhere
        throttle *= max(0.45, 1.0 - 2.5 * (me["slip_ratio"] - 0.1))
    rear = 0.0
    rough_here = me["rough"] > 0.25
    if rough_here and brake > 0:        # a touch of rear brake settles the bike in braking bumps
        rear = max(rear, 0.25)
    if abs(me["roll"]) > 0.3:           # leaned over: trail the rear brake, keep the front light
        rear, brake = min(1.0, brake * 1.6), min(brake, 0.25)
    clutch = max(0.0, 0.5 - v / 14) if v < 7 else 0.0   # launches and restarts
    steer = steer_for(phi, v, k_cmd, lean_x)
    if scrub:
        steer = 0.9
    # weight forward when it's pulling hard in the low gears (no wheelies), neutral near a lip
    ly = 0.3 if throttle > 0.9 and v < 14 and (lip is None or lip[0] > 15) else 0.0
    if rough_here and (lip is None or lip[0] > 12):
        ly = -0.5                       # weight back: the front skims the bumps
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
