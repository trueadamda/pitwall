"""tuned: plans every jump, flies the bike, rides the berms. One fixed line all day.

- Jumps: for each lip it simulates the flight over the real terrain at a range of take-off speeds, with and
  without a scrub, and keeps the speeds that land clean (a scrub only where a half-wound one still lands, and
  crests such as the back of a landing count as lips). On the way in it aims for the fastest one it can reach and
  still brake down to.
  In the wet it allows for the mud stealing launch speed on the face (aims faster at the lip, or rolls / doubles
  when it can't get there on the slippery run-up) and for packed mud softening the bike. No big air under a yellow.
- Air: predicts where it will land; throttle (nose up) / rear brake (nose down) to match the landing slope,
  steer and lean_x to straighten out a scrub before touching down.
- Turns: rides the outside berm (banked: more lean, more speed), squares up for the jumps, plans its braking on
  the grip it reads under the tyre and in the look-ahead (moisture x compound).
- Cooling: cool_lean trim and the fan when the coolant climbs. Tear-offs when it can't see. Holds bent bars.
- Traffic (v4 contacts): keeps a lane clear of the riders around it (never moves into a rider alongside or one
  closing from behind, goes round slower riders with room to spare, otherwise follows at a gap), steers round
  or slows to walking pace for fallen bikes and riders, and never flies into a rider or someone down on the
  landing: it rolls the jump instead. Spaced gate pick so the bars don't bang at the drop.
- Setup: one fixed recipe per kind of ground at the gate (hard tyre dry / in the heat with an oversized radiator,
  mud tyre + covers + mud kit + preload when wet). It never looks at the ruts or the bumps, and only pits
  to fix a radiator leak that would run dry before the flag.
"""
ECU = {"torque_curve": [.55, .66, .77, .87, .94, .98, 1, 1, .96, .86],
       "throttle_response": 0.65, "engine_braking": 0.4, "rev_limiter": 12800}
STIFF0, LINE_IN, MARGIN, BRAKE = 0.55, 1.6, (0.93, 0.03), (0.78, 0.06)
SAFE_JUMPS, ADAPT, TC, WET_TRIM, STANCE, PIT, ROOST, SHAKE = False, False, False, False, False, "leak", False, 0.0
HEAT_PACKAGE, WET_PROTECTION, WET_VISION, WET_PRELOAD = "oversized_rad", "mesh_sleeves", "roll_off", 6.0
COOL_ON, FAN_ON, TEAR_AT = 7.0, 14.0, 0.5
WET_MARGIN = lambda gl: 1.0
SCRUB_RISK = False
import math
import random

API = "mx3"
P, T = {}, {}
LIPS, TURNS, PLANS = [], [], {}
SETUP = {"ecu_map": dict(ECU), "suspension_stiffness": STIFF0, "gear_ratio": 0.5}
CUR = {"stiff": STIFF0, "preload": 0.0, "compound": "intermediate", "boil": 115.0}
MOIST = {}           # row -> (moisture we saw there, track mean moisture at the time): our own wet map
WX = {"heat": False, "minutes": 30.0, "plan_tires": None}
COMP = {"hard": (1.00, 0.38), "intermediate": (0.98, 0.28), "soft_mud": (0.93, 0.16), "paddle": (0.85, 0.25)}


def clamp(x, lo, hi):
    return lo if x < lo else hi if x > hi else x


def init(track, params):
    P.update(params)
    T.update(track)
    z, n = track["z"], len(track["z"])
    T["n"] = n
    sl = [(z[(i + 1) % n] - z[i]) / 0.25 for i in range(n)]
    T["sl"] = sl
    feats = track.get("features") or []
    whoops = [(f["start"], f["end"]) for f in feats if f["peak"] < 0.7]
    T["whoops"] = whoops
    lips = sorted(float(x) for f in feats for x in (f.get("lips") or ()))
    if not lips:                        # an old track without lip data: find them as sharp drops in slope
        lips = [(i + 1) * 0.25 for i in range(n) if sl[i] > 0.12 and sl[(i + 1) % n] < sl[i] - 0.15
                and not any(a - 1 <= i * 0.25 <= b for a, b in whoops)]
    # crests that aren't lips: the top of a landing ramp (reached from the gap after rolling a double), the deck
    # edge of a step-up. Ridden over fast they launch the bike like any lip, so they get planned like one.
    crests = []
    for i in range(n):
        if z[i] >= z[i - 1] and z[i] > z[(i + 1) % n]:
            up = (z[i] - z[i - 8]) / 2.0
            down = (z[(i + 4) % n] - z[i]) / 1.0
            x = i * 0.25
            if up > 0.2 and down < up - 0.3 and not any(abs(((x - l) + T["length"] / 2) % T["length"] - T["length"] / 2) < 2.0
                                                         for l in lips) \
                    and not any(a - 1 <= x <= b for a, b in whoops):
                smax = max(sl[i - m] for m in range(1, 13))
                j = i - 1
                while j > i - 12 and sl[j] < 0.85 * smax:
                    j -= 1
                crests.append(((j + 1) % n) * 0.25)     # where the steep part ends: the bike leaves the ground there
    T["crests"] = crests
    LIPS[:] = sorted(lips + crests)
    T["bw"] = float(track.get("berm_width") or 4.0)
    secs = [sc for sc in track.get("sections") or () if sc.get("kind") == "T"]
    k, i = track["kappa"], 0
    TURNS[:] = []
    bank_s = [0.0] * n
    while i < n:
        if k[i]:
            j = i
            while j < n and k[j] == k[i]:
                j += 1
            a, b = i * 0.25, j * 0.25
            mid = 0.5 * (a + b)
            bank = T["berm_bank"]
            for sc in secs:             # each turn's own berm: bowl berms steeper, off-cambers nearly flat
                if sc["start"] - 0.5 <= mid <= sc["end"] + 0.5 and "bank" in sc:
                    bank = math.radians(float(sc["bank"]))
                    break
            for m in range(i, j):
                bank_s[m] = bank
            TURNS.append(dict(a=a, b=b, k=k[i], R=1 / abs(k[i]), hw=track["width"][(i + j) // 2] / 2, bank=bank))
            i = j
        else:
            i += 1
    T["bank_s"] = bank_s


# ------------------------------------------------------------------ setup by weather
def drying_rate(amb):
    return 0.0002 + 0.00002 * max(0.0, amb - 15.0)        # moisture per second with no rain (sun only)


def setup(ctx):
    wx = ctx.get("weather") or {}
    preset, amb = wx.get("preset", "clear"), float(wx.get("ambient_c", 21.0))
    rain, trend = float(wx.get("rain", 0.0)), wx.get("forecast_trend", "steady")
    mm = float(wx.get("moisture_mean", 0.25))
    minutes = float(ctx.get("minutes", 30.0) or 30.0)
    phase = ctx.get("phase")
    grid = ctx.get("moisture")
    if grid:
        cells = [x for row in grid for x in row]
        mm = sum(cells) / max(1, len(cells))
    WX.update(heat=amb > 30, minutes=minutes, preset=preset, plan_tires=None)
    st = {"ecu_map": dict(ECU), "suspension_stiffness": STIFF0, "gear_ratio": 0.5,
          "tire_compound": "hard", "radiator_protection": "none", "cooling_package": "standard",
          "mud_prep_kit": False, "vision_system": "tear_offs_20", "spring_preload_offset": 0.0}
    if ADAPT:
        # what the moto will be like on average: rain coming, the sun drying it, or as it is now
        if rain > 0.3 or (preset == "rain"):
            m_avg = max(mm, 0.8)
        elif trend == "rain_incoming" or (preset == "storm" and phase != "moto2"):
            m_avg = 0.5
        else:
            m_avg = max(0.0, mm - 0.5 * drying_rate(amb) * minutes * 60.0)
    else:   # one fixed approach: set up for the ground as it is at the gate (a storm preset: for half-wet)
        m_avg = max(mm, 0.8) if rain > 0.3 else max(mm, 0.45) if preset == "storm" else mm
    wet = m_avg > 0.55
    if amb > 30 and not wet:
        st["cooling_package"] = HEAT_PACKAGE
    if wet:
        st.update(tire_compound="soft_mud", radiator_protection=WET_PROTECTION, mud_prep_kit=True,
                  vision_system=WET_VISION, spring_preload_offset=WET_PRELOAD)
        st["ecu_map"]["throttle_response"] = min(st["ecu_map"]["throttle_response"], 0.5)
        if ADAPT and rain < 0.05 and trend != "rain_incoming" and preset not in ("rain", "storm"):
            # wet but drying, no rain to come: the lighter mesh sleeves (more airflow; no rain means much
            # less clog). The mud kit stays on: the ground stays soaked for most of a moto
            st.update(radiator_protection="mesh_sleeves", spring_preload_offset=6.0)
    elif m_avg > 0.3:
        st.update(tire_compound="intermediate", radiator_protection="mesh_sleeves", spring_preload_offset=3.0)
        if ADAPT and preset == "storm" and phase != "moto2":
            # the storm hits mid-moto: dry-ish tyre now, mud covers on, swap to mud tyres when it pours
            st.update(vision_system="roll_off", spring_preload_offset=4.0)
            WX["plan_tires"] = "soft_mud"
    if ADAPT and phase == "moto2":
        wear = ctx.get("wear") or []
        rough = sum(w["rough_max"] for w in wear) / max(1, len(wear))
        mine = ctx.get("me") or {}
        em = st["ecu_map"]
        if rough > 0.35:                      # bumpy now: softer suspension soaks it
            st["suspension_stiffness"] = 0.42
        if mine.get("tire", 1.0) < 0.75:      # ate the tyre: softer hit low down, smoother throttle
            em["torque_curve"] = [round(x * f, 3) for x, f in zip(em["torque_curve"], [.9, .92, .95, .97, 1, 1, 1, 1, 1, 1])]
            em["throttle_response"] = 0.5
        if mine.get("engine_temp", 0.0) > 0.95 or mine.get("dnf"):
            em["rev_limiter"] = 12400
            if amb > 30 and not wet:
                st["cooling_package"] = "high_pressure_cap" if mine.get("dnf") else st["cooling_package"]
    CUR.update(stiff=st["suspension_stiffness"], preload=st["spring_preload_offset"], compound=st["tire_compound"],
               boil=128.0 if st["cooling_package"] == "high_pressure_cap" else 115.0)
    SETUP.clear()
    SETUP.update(st)
    PLANS.clear()
    return st


def gate_pick(ctx):
    """The most inside gate with a free gate either side (gates are 1 m apart; bars are 0.8 m wide): room to launch."""
    free = set(ctx["free"])
    for g in sorted(free):
        if (g - 1 in free or g == 0) and g + 1 in free:
            return g
    return min(free)


# ------------------------------------------------------------------ grip and moisture
def grip(compound, m):
    base, loss = COMP.get(compound, COMP["intermediate"])
    w = clamp((m - 0.2) / 0.8, 0.0, 1.0)
    lat = base * (1 - loss * w)
    if WX["heat"] and m < 0.15:
        lat *= 0.96 if compound == "hard" else 0.90
    brake = 0.9 if compound == "soft_mud" and m < 0.3 else 1.0
    return lat, brake


def lane_of(d, hw):
    return 0 if d > 0.34 * hw else 2 if d < -0.34 * hw else 1


def moist(state, ds, d, hw):
    """Moisture ds metres ahead on our line: the look-ahead if we can see it, else our own map, else the mean."""
    ahead = state["ahead"]
    k = int(ds)
    if 0 <= k < len(ahead):
        p = ahead[k]
        if p is not None and p.get("moisture"):
            return p["moisture"][lane_of(d, hw)]
    mean = state["weather"].get("moisture_mean", 0.25)
    row = int((state["me"]["s"] + ds) % T["length"])
    seen = MOIST.get(row)
    if seen is not None:
        return clamp(seen[0] + mean - seen[1], 0.0, 1.0)
    return mean


def moist_span(state, a, b, d, hw):
    """Wettest point between a and b metres ahead (every 3 m)."""
    m = 0.0
    x = a
    while x <= b:
        m = max(m, moist(state, x, d, hw))
        x += 3.0
    return max(m, moist(state, b, d, hw))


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


def depart(lip, u):
    """Where and how the bike leaves the ground near this lip at speed u: (s, z, launch angle). A sharp lip throws
    it off at the lip with the face's angle; a rounded crest lets go where the ground falls away faster than a
    ballistic arc (as the sim does: a slope drop of more than 0.15 in one 0.25 m step launches with the face's slope)."""
    n, sl, z = T["n"], T["sl"], T["z"]
    i0 = int(round((lip % T["length"]) / 0.25))
    for i in range(i0 - 4, i0 + 12):
        sp, sc = sl[(i - 1) % n], sl[i % n]
        use = sp if (sp - sc > 0.15 and sp > 0.1) else sc
        gam = math.atan(use)
        dt = 0.25 / max(0.5, u * math.cos(gam))
        if u > 2.0 and z[i % n] + use * 0.25 - 0.5 * P["g"] * dt * dt > z[(i + 1) % n] + 0.002:
            return i * 0.25, z[i % n], gam
    return lip, ground(lip)[0], math.atan(ground(lip - 0.1)[1])


def plan_jump(lip, stiff):
    """Every clean way over this lip at this ride height: (good, survivable), u = launch speed. Cached."""
    stiff = round(stiff * 25) / 25
    key = (round(lip % T["length"], 2), stiff)
    if key in PLANS:
        return PLANS[key]
    pop = 0.3 * (stiff - 0.5)
    hard = 5.3 + 1.2 * (stiff - 0.55)
    good, survivable = [], []
    face = 0.0                          # length of the steep part of the face (a scrub needs time on it to wind up)
    while face < 12.0 and ground(lip - face - 0.1)[1] > 0.12:
        face += 0.25
    for scrub in (0.0, 1.0):
        for u10 in range(30, 270, 5):
            u = u10 / 10
            if scrub and (u < 10.5 or face < 0.22 * u):
                continue
            cut = P["scrub_cut"] * scrub
            s0, z0, gam = depart(lip, u)
            land, sl, impact, air, vt = fly(s0, z0, u * math.cos(gam) * (1 - 0.03 * scrub),
                                            u * math.sin(gam) * (1 - cut) + pop, dt=0.01)
            if air < 0.25:
                ok = impact < 6.0
            else:
                need = abs(math.atan(sl) - (gam * (1 - 0.5 * scrub) + P["takeoff_spin"] * air))
                ok = impact < hard and need < 0.42 * air + 0.08 and sl < 0.05 and (scrub == 0 or air > 0.5)
                if not ok and scrub == 0 and u <= 8.0 and impact < 7.8 and need < 0.42 * air + 0.2:
                    survivable.append(dict(u=u, scrub=0.0, score=vt, air=air, impact=impact, land=land - lip))
            if ok and scrub and not SCRUB_RISK:
                # a scrub that only half winds up (the face is short, or the lip catches the wind-up) flies longer:
                # that must still be a landing we ride away from
                s1, z1, g1 = depart(lip, u)
                l2, sl2, imp2, air2, vt2 = fly(s1, z1, u * math.cos(g1) * 0.99, u * math.sin(g1) * (1 - 0.35 * P["scrub_cut"]) + pop,
                                               dt=0.01)
                need2 = abs(math.atan(sl2) - (g1 * 0.83 + P["takeoff_spin"] * air2))
                ok = imp2 < 7.8 + 1.6 * (stiff - 0.55) and need2 < 0.42 * air2 + 0.2 and sl2 < 0.15
            if ok:
                good.append(dict(u=u, scrub=scrub, score=vt - 0.8 * air, air=air, land=land - lip))
    good.sort(key=lambda g: -g["score"])
    PLANS[key] = (good, survivable)
    return PLANS[key]


def roll_speed(lip, stiff, max_air=0.8):
    """Fastest lip speed that stays under max_air s of air (0.8: a yellow flag) and lands softly: over a double that
    means rolling into the gap, not jumping it."""
    key = ("roll", round(lip % T["length"], 2), round(stiff * 25) / 25, max_air)
    if key in PLANS:
        return PLANS[key]
    pop = 0.3 * (stiff - 0.5)
    best = 1.2                          # (the sim never launches a bike slower than 2 m/s)
    for u10 in range(15, 120, 5):
        u = u10 / 10
        s0, z0, gam = depart(lip, u)
        land, sl, impact, air, vt = fly(s0, z0, u * math.cos(gam), u * math.sin(gam) + pop, dt=0.01)
        need = abs(math.atan(sl) - (gam + P["takeoff_spin"] * air))
        if (air < 0.22 and impact < 5.5) or (air < max_air and impact < 5.0 and need < 0.42 * air + 0.05):
            best = u                    # a hop the bike follows the ground through, or a matched little landing
        else:
            break
    PLANS[key] = best
    return best


def reach(v, gear, dist, climb, a_cap, mass_f):
    """Speed at the end of `dist` metres flat out from v, climbing `climb` m (our gearbox, traction, mud)."""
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
        a = min(a_cap, 0.95 * tq * P["a_gear1"] * kg[g - 1] / kg[0] * mass_f) - P["drag"] * v * v \
            - P["roll_res"] - P["g"] * sin_c
        v = math.sqrt(max(0.0, v * v + 2 * a * 1.0))
        x += 1.0
    return v


def next_lip(s, within=60.0):
    L = T["length"]
    best = None
    for lip in LIPS:
        ds = (lip - s + 1.0) % L - 1.0        # a lip just under the front wheel (we're still on the ground) counts
        if -0.7 < ds < within and (best is None or ds < best[0]):
            best = (max(0.0, ds), lip)
    return best


def in_yellow(state, a, b):
    """Does [a, b] (absolute s) overlap a yellow-flag zone?"""
    L = T["length"]
    for z0, z1 in state["race"].get("yellow_zones") or ():
        span = (z1 - z0) % L
        for x in (a, b):
            if (x - z0) % L <= span:
                return True
        if (z0 - a) % L <= (b - a) % L:
            return True
    return False


# ------------------------------------------------------------------ line and speed
LINES = {}       # adaptive: turn start -> (d, radius, bank, grip factor) chosen for this pass


def turn_line(t):
    """Our line through turn t: (d, radius, bank)."""
    if t["a"] in LINES:
        return LINES[t["a"]][:3]
    sgn = 1.0 if t["k"] > 0 else -1.0
    d = -sgn * (t["hw"] - LINE_IN)
    return d, t["R"] + t["hw"] - LINE_IN, t["bank"]


def rut_bank(depth):
    if depth < 0.06:
        return 0.0
    return min(0.44, depth * 2.2) if depth <= 0.2 else max(0.0, 0.44 - (depth - 0.2) * 2.5)


def choose_line(t, da, db, ahead, d_now, tire):
    """adaptive: read the left/centre/right lanes through turn t (and its braking zone), pick the quickest line."""
    sgn = 1.0 if t["k"] > 0 else -1.0       # +1: left turn, the inside is +d
    hw = t["hw"]
    a, b = int(max(0.0, da)), int(min(99.0, db))
    if b - a < 3:
        return
    rut, rough, brake_rough, wetl = [0.0] * 3, [0.0] * 3, [0.0] * 3, [0.0] * 3
    n = m = 0
    for k in range(a, b, 2):
        p = ahead[k]
        if p is None:
            continue
        mo = p.get("moisture") or (0.0, 0.0, 0.0)
        for j in range(3):
            rut[j] += p["rut"][j]
            rough[j] += p["rough"][j]
            wetl[j] = max(wetl[j], mo[j])
        n += 1
    if n < 3:
        return
    rut = [x / n for x in rut]
    rough = [x / n for x in rough]
    for k in range(max(0, a - 25), a, 2):
        p = ahead[k]
        if p is None:
            continue
        for j in range(3):
            brake_rough[j] += p["rough"][j]
        m += 1
    if m:
        brake_rough = [x / m for x in brake_rough]
    outside = 2 if sgn > 0 else 0
    inside = 0 if sgn > 0 else 2
    angle = abs(t["b"] - t["a"]) / t["R"]
    mu0 = P["mu"] * (1 - P["grip_tire"] + P["grip_tire"] * tire)
    cands = []
    for lane, d in ((outside, -sgn * (hw - LINE_IN)), (1, 0.0), (inside, sgn * hw * 0.62)):
        R = t["R"] - sgn * d
        if lane == outside:
            berm = t["bank"] * (1 - 0.6 * min(1.0, max(0.0, rut[lane] - 0.2) / 0.18))
            bank = max(berm, rut_bank(rut[lane]))
        else:
            bank = rut_bank(rut[lane])
        gl = grip(CUR["compound"], wetl[lane])[0]
        mu = mu0 * (1 - P["grip_rough"] * rough[lane]) * gl
        lean_ok = min(P["lean_max"] - 0.04, math.atan(mu * 0.92) + bank)
        vt = math.sqrt(P["g"] * max(R, 4.0) * math.tan(lean_ok))
        cost = R * angle / vt + (24.0 - min(vt, 24.0)) ** 2 / (2 * 4.0 * 24.0)
        cost += 0.8 * brake_rough[lane] + max(0.0, rut[lane] - 0.22) * 4.0
        cost += 0.05 * abs(d - d_now) / hw * (1 + 10 * max(rut))      # moving across ruts costs
        if lane == outside:
            cost -= 0.12                # the berm unless the wear makes another line clearly quicker (in traffic
        cands.append((cost, d, R, bank, mu / (mu0 * gl)))   # the berm line is the one everyone expects)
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



# ------------------------------------------------------------------ traffic: riders and fallen bodies (v4 contacts)
W_RIDE, W_AIR, W_BIKE, W_BODY = 1.25, 1.55, 1.5, 1.3     # lateral half-gaps we keep (contact is at 0.8 / 0.55)


def lat_rate(v):
    """How fast we can move across the track (m/s): the line follower caps the heading at ~0.2 rad, lean lag."""
    return 0.17 * max(v, 3.0)


def bodies_of(o):
    """A downed rider's obstacles: (ds_lo, ds_hi, d_lo, d_hi, kind). Walking back = the gap between him and the bike."""
    bs = o.get("bodies") or [dict(kind="bike", ds=o["ds"], d=o["d"])]
    out = []
    bike = next((b for b in bs if b.get("kind") == "bike"), None)
    for b in bs:
        w = W_BIKE if b.get("kind") == "bike" else W_BODY
        if b.get("kind") == "rider" and b.get("state") == "remounting":
            continue
        out.append((b["ds"] - 1.4, b["ds"] + 1.4, b["d"] - w, b["d"] + w, b.get("kind", "bike")))
        if b.get("kind") == "rider" and bike is not None and b.get("state") in ("walking", "lying", "lifting") \
                and abs(b["ds"] - bike["ds"]) < 10:
            lo, hi = sorted((b["ds"], bike["ds"]))
            out.append((lo - 1.0, hi + 1.0, min(b["d"], bike["d"]) - W_BODY, max(b["d"], bike["d"]) + W_BODY, "path"))
    return out


def traffic(state, d_want, lim, lip, decel, in_turn):
    """Pick a lane clear of the riders around us and of anything lying on the track, and the speed that keeps us
    off them: (d_target, v_cap, info). Faster riders behind are theirs to avoid; we just never move into them."""
    me = state["me"]
    v, d = me["speed"], me["d"]
    vv = max(v, 3.0)
    lr = lat_rate(v)
    near_lip = lip is not None and lip[0] < 1.6 * vv + 6
    wall_l, wall_r = lim, -lim          # riders alongside: we can't go through them
    bands = []                          # (lo, hi, t): lateral band to keep out of, t seconds from now
    ahead = []                          # (ds, d, speed, w, airborne, name) riding riders ahead that could be in our way
    obst = []                           # (ds_lo, ds_hi, d_lo, d_hi, kind)
    look_obs = max(30.0, 2.5 * vv + vv * vv / (2 * max(decel, 2.0)))
    seen = state["mem"].setdefault("lat_seen", {})     # name -> (t, d, lateral speed): who's drifting across
    t_now = state["t"]
    whoop = any(a - 3 <= me["s"] <= b for a, b in T["whoops"])
    for o in state["riders"]:
        ods = o["ds"]
        if o.get("down"):
            seen.pop(o["name"], None)
            for b in bodies_of(o):
                if b[1] > -0.5 and b[0] < look_obs:
                    obst.append(b)
                    bands.append((b[2], b[3], max(0.0, b[0]) / vv))
            continue
        prev = seen.get(o["name"])
        vd = 0.0
        if prev is not None and 0.0 < t_now - prev[0] < 0.3:
            vd = 0.6 * prev[2] + 0.4 * (o["d"] - prev[1]) / (t_now - prev[0])
        seen[o["name"]] = (t_now, o["d"], vd)
        vd = max(-4.0, min(4.0, vd))
        rel = o["speed"] - v
        air = o["airborne"] or me["airborne"] or near_lip or whoop
        w = W_AIR if air else W_RIDE
        if in_turn:
            w += 0.15
        L = 2.6

        def band(t):
            od2 = o["d"] + vd * min(t, 1.5)
            return (min(o["d"], od2) - w, max(o["d"], od2) + w, t)
        if abs(ods) < L:                # alongside: a wall on his side, and keep the gap
            if o["d"] >= d:
                wall_l = min(wall_l, o["d"] - w)
            else:
                wall_r = max(wall_r, o["d"] + w)
            bands.append(band(0.5))
            if ods > -1.0:
                ahead.append((ods, o["d"], o["speed"], w, o["airborne"], o["name"], vd))
            continue
        if ods > 0:
            t_c = (ods - L) / -rel if rel < -0.05 else 99.0
            if t_c < 2.5 or ods < 4.0 + 0.35 * vv:
                bands.append(band(min(t_c, 2.5)))
            if ods < 60:
                ahead.append((ods, o["d"], o["speed"], w, o["airborne"], o["name"], vd))
        else:                           # behind: closing on us? never move into his path (holding ours is fine)
            t_c = (-ods - L) / rel if rel > 0.05 else 99.0
            if t_c < 1.5 and abs(o["d"] - d) >= w:
                bands.append(band(t_c))
    lo, hi = max(-lim, wall_r), min(lim, wall_l)
    if lo > hi:                         # squeezed between two riders: hold the middle
        lo = hi = 0.5 * (lo + hi)

    def blocked(x):
        for a, b, t in bands:
            if a < x < b:
                return True
        return False

    def reach_ok(x):
        """Can we get to x before the first conflict we'd meet on the way (bands over our current spot)?"""
        need = abs(x - d)
        for a, b, t in bands:
            if a < d < b and not (a < x < b):
                if need > lr * max(0.0, t - 0.3) + 0.3:
                    return False
        return True
    cands = [min(hi, max(lo, d_want))]
    for a, b, t in bands:
        cands += [a - 0.05, b + 0.05]
    cands += [lo, hi, d]
    best, best_c = None, 1e9
    for x in cands:
        if x < lo - 1e-6 or x > hi + 1e-6 or blocked(x):
            continue
        c = abs(x - d_want) + (0.0 if reach_ok(x) else 6.0) + 0.3 * abs(x - d)
        if c < best_c:
            best, best_c = x, c
    if best is None:
        best = min(hi, max(lo, d))
    d_t = best
    # speed: never arrive on someone (or something) we can't be beside by then
    cap = 60.0
    for ods, od, osp, w, oair, name, vd in ahead:
        t_r = max(0.0, ods - 1.0) / max(0.5, v - osp) if v > osp else 3.0
        d_eff = d + max(-0.7 * lr * t_r, min(0.7 * lr * t_r, d_t - d))
        od_at = od + vd * min(t_r, 1.5)
        if abs(od - d_eff) < w - 0.1 or abs(od_at - d_eff) < w - 0.1:
            gap = 2.6 + 0.12 * v + (4.0 if (oair or near_lip or whoop) else 0.0)
            cap = min(cap, math.sqrt(max(0.0, osp) ** 2 + 2 * decel * 0.8 * max(0.0, ods - gap)))
            if abs(ods) < 2.6:
                cap = min(cap, max(0.0, osp - 1.0))     # level with him on his line: drop back
    for b0, b1, a, b, kind in obst:
        t_r = max(0.0, b0) / vv
        d_eff = d + max(-lr * t_r, min(lr * t_r, d_t - d))
        if a < d_eff < b or a < d_t < b:
            cap = min(cap, math.sqrt(3.5 ** 2 + 2 * decel * 0.8 * max(0.0, b0 - 2.0)))
    close = any(0 < a[0] < 6.0 and abs(a[1] - d) < a[3] for a in ahead) or \
        any(b0 < 8.0 and b[2] < d < b[3] for b in obst for b0 in (b[0],))
    return d_t, cap, dict(obst=obst, ahead=ahead, close=close)


def jump_clear(state, lp, dist, pick, d_t, info):
    """Is it safe to fly this pick: nobody down near the landing, nobody we'd land on or fly into?"""
    me = state["me"]
    v = max(me["speed"], 3.0)
    land = (pick.get("land") or 0.0)
    for b0, b1, a, b, kind in info["obst"]:
        if b1 > dist - 2.0 and b0 < dist + max(land, 6.0) + 12.0 and a - 1.2 < d_t < b + 1.2:
            return False
    if pick.get("air", 0.0) < 0.3:
        return True
    t_land = dist / v + pick["air"]
    for ods, od, osp, w, oair, name, vd in info["ahead"]:
        if abs(od - d_t) > W_AIR + 0.2:
            continue
        o_land = ods + osp * t_land * 0.85
        if -4.0 < dist + land - o_land < 9.0:       # we'd come down on him (or right behind him)
            return False
        if abs(ods) < 3.0:                          # side by side into the jump: mid-air
            return False
    return True


# ------------------------------------------------------------------ the bike's systems (v3)
def systems(state, out, mem):
    """Cooling, vision, stamina, damage and the mechanics area. Adds controls to out."""
    me, wx = state["me"], state["weather"]
    boil = me.get("boil_c", 115.0)
    c = me.get("coolant_temp_c", 80.0)
    hot_on = min(boil - COOL_ON, 115.0 - COOL_ON)       # the ECU pulls power above 110 C whatever the cap
    hot_off = hot_on - 4.0
    if c > hot_on or me.get("is_steaming"):
        mem["cool"] = True
    elif c < hot_off:
        mem["cool"] = False
    wet = me.get("surface_moisture", 0.0) > 0.45 and me.get("tire_compound") != "paddle"
    if mem.get("cool"):
        out["ecu_trim_mode"] = "cool_lean"
    elif wet and WET_TRIM:
        out["ecu_trim_mode"] = "wet_traction"
    else:
        out["ecu_trim_mode"] = "full_power"
    out["radiator_fan_override"] = clamp((c - (min(boil, 115.0) - FAN_ON)) / 4.0, 0.0, 1.0)
    # goggles: a fresh tear-off when we can't see
    dirt = me.get("goggle_dirt_pct", 0.0)
    pull = dirt > TEAR_AT and me.get("tear_offs_remaining", 0) > 0 and not mem.get("cv")
    out["clear_vision"] = pull
    mem["cv"] = pull
    if STANCE:
        stamina(state, out, mem)
    if PIT:
        pit_plan(state, out, mem)


def stamina(state, out, mem):
    """adaptive: stand on rough ground, whoops, landings and in the air; sit and recover on smooth ground; pump."""
    me = state["me"]
    s = me["s"]
    rough = me.get("rough", 0.0)
    whoop = any(a - 2 <= s <= b + 1 for a, b in T["whoops"])
    lip = next_lip(s, 12.0)
    stand = me["airborne"] or whoop or rough > 0.07 or (lip is not None and lip[0] < 6) or me.get("recovering")
    out["rider_stance"] = 1.0 if stand else 0.0
    st = me.get("stamina", 1.0)
    left = state["race"].get("clock_left")
    remain = 300.0 if left is None else left + 250.0
    spare = st - 0.00025 * remain            # what we can spend and still finish (and start Moto 2) strong
    pump = 0.0
    if spare > 0.45 and not me["airborne"] and (me.get("slope", 0.0) < -0.1 or whoop):
        pump = 1.0 if spare > 0.55 else 0.5
    out["rider_pump"] = pump


def pit_plan(state, out, mem):
    """adaptive: decide whether a stop in the mechanics area pays, and ride the lane in."""
    me, race = state["me"], state["race"]
    if me.get("in_pit"):
        mem["pit_req"] = None
        mem["pitted"] = True
        return
    if mem.get("pitted"):           # back out: start over
        mem["pitted"] = False
        mem["pit_done_lap"] = me["lap"]
    left = race.get("clock_left")
    if left is None:
        return
    ltg = race.get("laps_to_go")
    if mem.get("lap_seen") != me["lap"]:     # our own lap time, for the time still to race
        if mem.get("lap_seen") is not None and me["lap"] > 0:
            mem["lap_est"] = state["t"] - mem.get("lap_t0", 0.0)
        mem["lap_seen"], mem["lap_t0"] = me["lap"], state["t"]
    lap_est = min(260.0, max(110.0, mem.get("lap_est", 135.0)))
    # time still to race (s), roughly: the clock, then the leader's lap + 2 more (and we may be lapped)
    remain = left + 3.2 * lap_est if ltg is None else (ltg + 0.5) * lap_est
    acts = []
    boil = me.get("boil_c", 115.0)
    clog = me.get("radiator_clog_pct", 0.0)
    c = me.get("coolant_temp_c", 80.0)
    lvl = me.get("coolant_level", 1.0)
    dmg = me.get("damage") or {}
    if clog > 0.45 and remain > 240 and (c > boil - 10 or clog > 0.65):
        acts.append("goggles")
    if dmg.get("radiator_leak") and remain > 150 + lvl / 0.0015 * 0.6:   # (as tuned/steady: if it runs dry first)
        acts.append("repair")
    elif abs(dmg.get("bent_bars", 0.0)) > 0.09 and remain > 600:
        acts.append("repair")
    if lvl < 0.45 and remain > 200 and "repair" not in acts and "goggles" not in acts and c > boil - 6:
        acts.append("goggles")
    plan = WX.get("plan_tires")
    if plan and me.get("tire_compound") != plan and state["weather"].get("rain", 0.0) > 0.4 \
            and me.get("surface_moisture", 0.0) > 0.45 and remain > 420:
        acts.append("tires")
    if PIT == "leak":                   # emergency stops only: a leak that would empty before the flag
        acts = ["repair"] if dmg.get("radiator_leak") and lvl / 0.0015 < remain - 60 else []
    owed = me.get("penalty_owed", 0.0)
    if owed > 0 and (acts or (owed >= 15.0 and PIT is True)) and remain > owed + 30:
        acts.insert(0, "serve_penalty")
    if not acts or remain < 60:
        if mem.get("pit_req"):
            out["pit"] = False          # changed our mind
        mem["pit_req"] = None
        return
    req = {"actions": acts}
    if "tires" in acts:
        req["tire_compound"] = plan
        CUR["compound"] = plan
    mem["pit_req"] = req
    s, L = me["s"], T["length"]
    if s > L - 180 or s < 15:          # last part of the lap: ask for the stop
        out["pit"] = req


def pit_speed(state, mem):
    """Speed cap on the way into the lane (limit 7.5 m/s at s = 15)."""
    if not mem.get("pit_req"):
        return None
    s, L = state["me"]["s"], T["length"]
    ds = (15.0 - s) % L
    if ds > 120:
        return None
    return math.sqrt(6.8 ** 2 + 2 * 3.5 * max(0.0, ds - 3.0))


# ------------------------------------------------------------------ drive
def drive(state):
    me, mem = state["me"], state["mem"]
    if "rng" not in mem:
        rnd = random.Random(me["name"])
        mem["rng"] = rnd
        mem["margin"] = MARGIN[0] + MARGIN[1] * rnd.random()
        mem["brake_k"] = BRAKE[0] + BRAKE[1] * rnd.random()
    v, s, d = me["speed"], me["s"], me["d"]
    g = P["g"]
    out = {}
    if me.get("tire_compound"):
        CUR["compound"] = me["tire_compound"]
    MOIST[int(s) % int(T["length"])] = (me.get("surface_moisture", 0.0), state["weather"].get("moisture_mean", 0.25))
    systems(state, out, mem)

    if not state["go"]:                 # on the gate: clutch in, revs up
        out.update(clutch=1.0, throttle=0.85, front_brake=1.0)
        return out
    if me["airborne"]:
        out.update(fly_bike(me, mem))
        if SHAKE and me.get("packed_mud_kg", 0.0) > SHAKE and not mem.get("shook") \
                and me["vz"] > 1.0 and me.get("height", 0.0) > 0.4:
            out["mud_shake_impulse"] = True          # early in a flight: time to catch the kick
            mem["shook"] = True
        return out
    mem["shook"] = False
    mem["psi0"] = me["yaw"]
    bent = (me.get("damage") or {}).get("bent_bars", 0.0)
    hw = me["half_width"]

    # ---------------- grip under us and ahead
    comp = CUR["compound"]
    mud = me.get("packed_mud_kg", 0.0)
    stiff = clamp(CUR["stiff"] + 0.012 * CUR["preload"] - 0.01 * mud, 0.0, 1.0)
    mass_f = 175.0 / (175.0 + mud)
    mu_tire = P["mu"] * (1 - P["grip_tire"] + P["grip_tire"] * me["tire_grip"])
    g_here = me.get("surface_grip", 1.0)

    # ---------------- jumps
    lip = next_lip(s)
    turns = upcoming_turns(s, 160.0)
    if ADAPT:
        for da, db, t in turns:         # read the wear of each turn once per lap, before we commit to it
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
        if nxt:
            dl_n = turn_line(nxt[2])[0]
            # time to get across to the turn's line (a lateral move is slow) + a margin to settle on it
            need = max(70.0, 3.5 * v, max(v, 8.0) * (abs(dl_n - d) / lat_rate(v) + 1.5))
            if nxt[0] < need:
                d_target = dl_n
    mem["d_target"] = d_target
    hw_soon = min(hw, T["width"][int(((s + 0.8 * v + 2) % T["length"]) / 0.25) % T["n"]] / 2)
    if ROOST and me.get("surface_moisture", 0.0) > 0.35 and not in_turn and (not turns or turns[0][0] > 25):
        for o in state["riders"]:       # out of the roost: mud and clog come from the wheel in front
            if 0.3 < o["ds"] < 14 and abs(o["d"] - d_target) < 1.6 and not o["airborne"] and not o["down"]:
                side = 1.0 if d_target >= o["d"] else -1.0
                if abs(o["d"] + side * 1.9) > hw_soon - 1.5:
                    side = -side
                d_target = o["d"] + side * 1.9
                break
    g_brk_here = grip(comp, me.get("surface_moisture", 0.0))[1]
    decel = mem["brake_k"] * mu_tire * min(g_here, grip(comp, moist(state, 15.0, d, hw))[0]) * g * g_brk_here
    d_line = max(-hw_soon + 0.8, min(hw_soon - 0.8, d_target))
    d_target, v_traffic, tr_info = traffic(state, d_line, hw_soon - 0.8, lip, decel, in_turn)
    diverted = abs(d_target - d_line) > 1.0
    squaring = lip is not None and lip[0] < max(8.0, 1.1 * v)
    look = max(6.0, 1.0 * v)
    psi_want = 0.0 if squaring else max(-0.2, min(0.2, math.atan2(d_target - d, look)))
    k_ahead = T["kappa"][int(((s + 0.25 * v + 1) % T["length"]) / 0.25) % T["n"]]
    k_cmd = k_ahead / max(0.3, 1 - k_ahead * d) + 1.8 * (psi_want - me["yaw"]) / look
    mu = mu_tire * g_here
    phi = math.atan(k_cmd * max(v, 3) ** 2 / g)
    k0 = T["kappa"][int((s % T["length"]) / 0.25) % T["n"]]
    i0 = int((s % T["length"]) / 0.25) % T["n"]
    on_berm = k0 != 0 and d * -math.copysign(1, k0) > hw - T["bw"] + 0.4
    cap = math.atan(mu * 0.93) + (T["bank_s"][i0] if on_berm and phi * k0 > 0 else 0.0)
    cap = min(cap, P["lean_max"] - 0.02)
    phi = max(-cap, min(cap, phi))
    lean_x = 0.5 if on_berm and abs(phi) > 0.3 else 0.0
    if abs(phi) > 0.65:                 # the bars alone lean the bike ~0.8 rad: body weight in for the rest
        lean_x = max(lean_x, min(1.0, 0.5 + (abs(phi) - 0.65) * 4.0))
    lean_x *= 1 if phi > 0 else -1

    # ---------------- speed plan
    target = v_traffic
    for da, db, t in turns[:3]:
        dl, R, bank = turn_line(t)
        d_use = None
        if da < 60:                     # off our line: where we'll really be when we get there
            t_get = max(0.0, da - 2.0) / max(v, 3.0)
            d_pred = d + max(-lat_rate(v) * 0.8 * t_get, min(lat_rate(v) * 0.8 * t_get, dl - d))
            if abs(d_pred - dl) > 1.5:
                d_use = d_pred
        if da < 60 and diverted:
            d_use = d_target if d_use is None or abs(d_target) > abs(d_use) else d_use     # traffic: another line
        if d_use is not None:
            sgn_t = 1.0 if t["k"] > 0 else -1.0
            R = max(3.0, t["R"] - d_use * sgn_t)
            bank = t["bank"] if -sgn_t * d_use > t["hw"] - T["bw"] + 0.4 else 0.0
        rmax = 0.0                      # a rut dug through the berm takes its banking away (and holds the bike in)
        ahead = state["ahead"]
        lane = lane_of(dl, t["hw"])
        for k in range(int(da), min(len(ahead), int(min(db, da + 30.0)) + 1), 2):
            p = ahead[k]
            if p is not None:
                rmax = max(rmax, p["rut"][lane])
        if rmax > 0.2:
            bank = min(bank, max(t["bank"] * (1 - 0.6 * min(1.0, (rmax - 0.2) / 0.18)), rut_bank(rmax)))
        gl = grip(comp, moist_span(state, da, min(db, da + 60.0), dl, t["hw"]))[0]
        if da == 0.0:
            gl = min(gl, g_here + 0.03)
        mu_t = mu_tire * gl * (LINES[t["a"]][3] if t["a"] in LINES else 1.0)
        lean_ok = min(P["lean_max"] - 0.04, math.atan(mu_t * 0.92) + bank)
        vt = mem["margin"] * WET_MARGIN(gl) * math.sqrt(g * max(R, 4.0) * math.tan(lean_ok))
        target = min(target, math.sqrt(vt * vt + 2 * decel * max(0.0, da - 1.0)))
    scrub = False
    if lip is not None:
        dist, lp = lip
        z_lip = ground(lp)[0]
        climb = max(0.0, z_lip - me["z"])
        m_lip = moist(state, dist, d, hw)
        mudf = 1.0 - 0.12 * clamp((m_lip - 0.2) / 0.8, 0.0, 1.0)        # mud on the face steals launch speed
        if mudf > 0.985:
            mudf = 1.0                  # tacky dirt: inside the plan's margins
        g_drive = grip(comp, m_lip)[0] * (1.0 + (0.3 if comp == "paddle" else 0.0) * clamp((m_lip - 0.2) / 0.8, 0, 1))
        a_cap = 0.95 * mu_tire * g_drive * g
        u_reach = reach(v, me["gear"], max(0.0, dist - 1), climb, a_cap, mass_f) * mudf
        for o in state["riders"]:       # behind someone in our lane into the jump: never jump faster than him (we'd
            if o["down"] or abs(o["d"] - d) > W_AIR + 0.2:      # catch him in the air or come down on him)
                continue
            if 0 < o["ds"] < min(35.0, dist + 3):
                close_in = o["ds"] < 0.8 * v + 6.0
                u_reach = min(u_reach, (o["speed"] - (0.5 if close_in else -2.0)) * mudf)
            elif o["airborne"] and 0 < o["ds"] < dist + 30:
                u_reach = min(u_reach, (o["speed"] - 0.5) * mudf)
        opts, survivable = plan_jump(lp, stiff)
        u_min = math.sqrt(max(0.0, v * v - 2 * g * climb - 2 * decel * max(0.0, dist - 1.5))) * mudf   # braking all the way
        yellow = in_yellow(state, lp - 3.0, lp + 40.0)
        if yellow:                       # no big air landing under a yellow flag (past the zone is fine)
            ok = lambda o: o["air"] < 0.8 or not in_yellow(state, lp + o["land"] - 5.0, lp + o["land"] + 5.0)
            opts = [o for o in opts if ok(o)]
            survivable = [o for o in survivable if ok(o)]
        on_face = dist < max(6.0, 0.5 * v) or (me["slope"] > 0.1 and dist < 9)
        prev = mem.get("pick")
        prev = prev[1] if prev and prev[0] == round(lp, 1) else None
        if on_face and prev is not None:
            pick = prev                 # on the face: committed, whatever happens now
        else:
            u_hi = u_reach - 0.4 - (0.6 if mudf < 0.97 else 0.0)
            if dist < 25:               # held up by traffic: plan on the speed we'll actually have
                u_hi = min(u_hi, (v_traffic + 0.5) * mudf)
            fine = lambda o: jump_clear(state, lp, dist, o, d_target, tr_info)
            cands = [o for o in opts if o["u"] <= u_hi]
            if SAFE_JUMPS:              # the slow end of the window, never a scrub
                cands = sorted((o for o in cands if not o["scrub"] and o["u"] <= u_reach - 1.2), key=lambda o: o["u"])
                cands = cands[len(cands) // 4:] + cands[:len(cands) // 4][::-1]
            pick = next((o for o in cands if o["u"] >= u_min - 0.3 and fine(o)), None)
            if pick is None:
                pick = max((o for o in survivable if u_min - 0.3 <= o["u"] <= u_hi and fine(o)),
                           key=lambda o: o["u"], default=None)
            if pick is None:            # roll it, if we can still slow down for that
                ru = roll_speed(lp, stiff, 0.8 if yellow and not tr_info["obst"] else 0.5)
                if ru >= u_min - 1.5 or not (cands or survivable):
                    pick = dict(u=ru, scrub=0.0, air=0.0, land=0.0, roll=True)
            if pick is None:            # too late to roll: the best landing we can still make
                pick = next((o for o in opts if u_min - 0.3 <= o["u"] <= u_reach), None) or \
                    max(survivable or [dict(u=4.0, scrub=0.0, air=0.0, land=0.0)], key=lambda o: o["u"])
            if prev is not None and dist < 22 and prev is not pick and prev["u"] <= u_hi + 0.6 \
                    and prev["u"] >= u_min - 0.5 and fine(prev) and (not yellow or prev in opts + survivable
                                                                     or prev.get("roll")):
                pick = prev             # committed: no changing our mind on the run-up
        mem["pick"] = (round(lp, 1), pick)
        u_lip = pick["u"] / mudf
        if on_face:                     # on the face: aim for the planned lip speed (traffic only if he's right there)
            v_lip = math.sqrt(max(0.0, v * v - 2 * g * climb))
            face_t = u_lip + (v - v_lip)
            target = min(face_t, v_traffic) if tr_info["close"] else face_t
            if target < face_t - 1.0 and not pick.get("roll") and (pick.get("air", 0) > 0.4 or pick.get("land", 0) > 3):
                # made to slow down on the face (someone right in front): a gap jump at half speed drops us into
                # the gap nose first, so crawl over the lip instead
                pick = dict(u=roll_speed(lp, stiff, 0.5), scrub=0.0, air=0.0, land=0.0, roll=True)
                mem["pick"] = (round(lp, 1), pick)
                target = min(target, pick["u"] / mudf + (v - math.sqrt(max(0.0, v * v - 2 * g * climb))))
            if mem.get("scrub_for") != round(lp, 1):        # the scrub is decided once, at the foot of the face
                mem["scrub_for"] = round(lp, 1)
                mem["scrub_on"] = pick["scrub"] > 0 and v > 10.0
            scrub = mem["scrub_on"] and dist < max(4.5, 0.45 * v)
        else:
            v_base = math.sqrt(u_lip ** 2 + 2 * g * climb * 0.9)
            target = min(target, math.sqrt(v_base ** 2 + 2 * decel * max(0.0, dist - 7)))
    ps = pit_speed(state, mem) if PIT else None
    if ps is not None:
        target = min(target, ps)

    # ---------------- pedals
    if v < target - 0.4:
        throttle, brake = 1.0, 0.0
    elif v > target + 0.25:
        throttle, brake = 0.0, min(1.0, (v - target) / 2.5)
    else:
        throttle, brake = 0.5, 0.0
    rolling = lip is not None and lip[0] < 6.0 and (mem.get("pick") or (0, {}))[1].get("roll")
    if rolling and v > 1.75:            # rolling a lip: over it under 2 m/s or the bike flies off it
        throttle, brake = 0.0, min(1.0, 0.4 + (v - 1.75))
    elif rolling and v > 1.3:
        throttle = min(throttle, 0.25)
    if me["recovering"]:
        throttle = min(throttle, 0.6)
    if me.get("is_steaming") or (me.get("coolant_level", 1.0) < 0.6 and me.get("coolant_temp_c", 0.0) > me.get("boil_c", 115.0) - 4):
        throttle = min(throttle, 0.55)  # boiling: nurse it home rather than seize it
    wet_here = me.get("surface_moisture", 0.0) > 0.4
    if TC or wet_here:                  # traction control: spinning wears the tyre, fishtails and goes nowhere
        if me["slip_ratio"] > 0.1:
            throttle *= max(0.45, 1.0 - 2.5 * (me["slip_ratio"] - 0.1))
    elif me["slip_ratio"] > 0.35:
        throttle *= 0.7
    rear = 0.0
    rough_here = me["rough"] > 0.25
    if ADAPT and rough_here and brake > 0:   # a touch of rear brake settles the bike in braking bumps
        rear = max(rear, 0.25)
    if abs(me["roll"]) > 0.25 or abs(phi) > 0.3:    # leaned over: trail the rear brake, keep the front light
        rear, brake = min(1.0, max(brake, 0.2) * 1.6) if brake > 0 else 0.0, min(brake, 0.25 if not wet_here else 0.18)
    if k0 and 4.0 < v < 14.0:
        # in a turn below ~12 m/s a hard rear brake pivots the rear round (tightens the line): at speed that's a
        # lowside, so keep it under the pivot threshold
        rear = min(rear, 0.28)
    clutch = max(0.0, 0.5 - v / 14) if v < 7 else 0.0   # launches and restarts
    steer = steer_for(phi, v, k_cmd, lean_x)
    rut = me.get("rut", 0.0)
    for p in state["ahead"][1:3]:       # the rut we're about to drop into (the bars lock before our next look)
        if p is not None:
            rut = max(rut, p["rut"][lane_of(d, hw)])
    if rut > 0.1 and abs(me["yaw"]) < 0.3 and v > 2.0 and not scrub:
        # front wheel locked in a rut: the bars steer it directly (+ = left), so counter-steering at speed
        # would bend (or reverse) the rut's line: hold the bars nearly straight and let the rut carry us
        lock = min(1.0, (rut - 0.1) / 0.1)
        k_tr = k0 / max(0.3, 1 - k0 * d)
        st_dir = clamp((k_cmd - k_tr) / 0.06, -0.3, 0.3)
        k_nx = T["kappa"][int(((s + 0.15 * v + 1) % T["length"]) / 0.25) % T["n"]]
        if st_dir * k_tr > 0 or st_dir * k_nx > 0:
            st_dir = 0.0                # only ever to open the line up: tightening it in a rut loads the tyre
        steer = (1 - lock) * steer + lock * st_dir
    if scrub:
        steer = 0.9
    steer = clamp(steer - bent, -1.0, 1.0)              # bent bars: hold against the pull
    ly = 0.3 if throttle > 0.9 and v < 14 and (lip is None or lip[0] > 15) else 0.0
    if ADAPT and rough_here and (lip is None or lip[0] > 12):
        ly = -0.5                       # weight back: the front skims the bumps
    out.update(throttle=throttle, clutch=clutch, front_brake=brake, rear_brake=rear, steer=steer,
               rider_lean_x=lean_x, rider_lean_y=ly)
    return out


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
