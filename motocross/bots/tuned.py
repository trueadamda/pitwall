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
STIFF0, LINE_IN, MARGIN, BRAKE = 0.55, 1.6, (0.93, 0.03), (0.88, 0.05)
SAFE_JUMPS, ADAPT, TC, WET_TRIM, STANCE, PIT, ROOST, SHAKE = False, False, False, False, False, "leak", False, 0.0
HEAT_PACKAGE, WET_PROTECTION, WET_VISION, WET_PRELOAD = "oversized_rad", "mesh_sleeves", "roll_off", 6.0
COOL_ON, FAN_ON, TEAR_AT = 7.0, 14.0, 0.5
WET_MARGIN = lambda gl: 1.0
SCRUB_RISK = False
JUMP_TOL = 0.15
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
    # crests that aren't lips: the knuckle of a landing (reached from the gap after rolling a double, or after a
    # short landing), a deck edge, the top of a rounded hill. At 20-40 m/s the bike leaves the ground over any of
    # them that is rounder than v^2/g, so they get planned like lips: ride the lap at a range of speeds the way the
    # sim does and note where it would take off.
    crests = []
    L = T["length"]
    dt = 1.0 / P.get("phys_hz", 50)

    def near(x, pts, w):
        return any(abs(((x - p) + L / 2) % L - L / 2) < w for p in pts)
    for u in (10.0, 14.0, 18.0, 23.0, 28.0, 34.0, 40.0, 45.0):
        x = 0.0
        gs = sl[0]
        while x < L:
            i = int(x * 4) % n
            sc = sl[i]
            slope = gs if (gs - sc > 0.15 and gs > 0.1) else sc
            vh = u * math.cos(math.atan(slope))
            x1 = x + vh * dt
            zb = ground(x)[0] + slope * vh * dt - 0.5 * P["g"] * dt * dt
            if zb > ground(x1)[0] + 0.002:
                if not near(x, lips, 3.0) and not any(a - 1 <= x <= b + 1 for a, b in whoops):
                    j = next((j for j, c in enumerate(crests) if near(x, [c], 7.0)), None)
                    if j is None:
                        crests.append(x - 1.0)
                    elif x - 1.0 < crests[j]:   # faster, it lets go earlier
                        crests[j] = x - 1.0
                x += 4.0                # (it flies a while: the next take-off is a new crest)
                gs = sl[int(x * 4) % n]
                continue
            gs = sc
            x = x1
    crests.sort()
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
        elif trend == "rain_incoming" or (preset == "storm" and phase not in ("moto2", "main")):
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
        if ADAPT and preset == "storm" and phase not in ("moto2", "main"):
            # the storm hits mid-moto: dry-ish tyre now, mud covers on, swap to mud tyres when it pours
            st.update(vision_system="roll_off", spring_preload_offset=4.0)
            WX["plan_tires"] = "soft_mud"
    if ADAPT and phase in ("moto2", "main"):        # the second race of the event: v5 "moto2", v6 "main"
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


def depart(lip, u, back=4.0, fwd=14.0):
    """Where the bike leaves the ground near this lip at speed u: (s, z, launch angle), or None if it stays down.
    Steps along the ground the way the sim does (50 Hz): it lets go where the ground drops away faster than a
    ballistic arc - at a sharp lip with the face's slope (a slope drop of more than 0.15 in one 0.25 m step), and
    at speed over any rounded crest or knuckle."""
    dt = 1.0 / P.get("phys_hz", 50)
    g, sl = P["g"], T["sl"]
    n, L = T["n"], T["length"]
    x = lip - back
    gs = sl[int((x % L) * 4) % n]
    while x < lip + fwd:
        sc = sl[int((x % L) * 4) % n]
        slope = gs if (gs - sc > 0.15 and gs > 0.1) else sc
        gam = math.atan(slope)
        vh = u * math.cos(gam)
        z0 = ground(x)[0]
        x1 = x + vh * dt
        zb = z0 + slope * vh * dt - 0.5 * g * dt * dt
        if u > 2.0 and zb > ground(x1)[0] + 0.002:
            return x1, zb, gam
        gs = sc
        x = x1
    return None


def flight(lip, u, scrub, pop, phase=0.0):
    """Leave this lip at u (scrub 0..1): (land - lip, landing slope, impact, airtime, speed along the ground, launch
    angle). Over a crest the bike may not leave the ground at all: no air, it just rides on."""
    dep = depart(lip, u, back=4.0 + phase * u / P.get("phys_hz", 50))
    if dep is None:
        return 0.0, 0.0, 0.0, 0.0, u, 0.0
    s0, z0, gam = dep
    if gam <= 0.12:                     # not a jump face: no scrub, no pop (as the sim)
        scrub, pop = 0.0, 0.0
    cut = P["scrub_cut"] * scrub
    land, sl, impact, air, vt = fly(s0, z0, u * math.cos(gam) * (1 - 0.03 * scrub), u * math.sin(gam) * (1 - cut) + pop,
                                    dt=0.01, max_t=4.5)
    return land - lip, sl, impact, air, vt, gam


JUMP_TOL = globals().get("JUMP_TOL", 0.2)     # how far off the planned lip speed we may be and still not crash
PHASES = globals().get("PHASES", (0.0, 0.5))
LEAN_MARGIN = globals().get("LEAN_MARGIN", 0.98)
U_MAX = 36.0                            # fastest launch we plan for (top speed is ~44 m/s: SPEC 17)


def plan_jump(lip, stiff):
    """Every clean way over this lip at this ride height: (good, survivable), u = launch speed. Cached.
    good: a matched, soft landing - and so are the landings 0.3 m/s either side (we never hit a lip speed exactly:
    a window with a case or a nose-dive right next to it is not a window). survivable: a hard landing (the bike
    loses a quarter of its speed and wobbles) that we ride away from."""
    stiff = round(stiff * 25) / 25
    key = (round(lip % T["length"], 2), stiff)
    if key in PLANS:
        return PLANS[key]
    pop = 0.3 * (stiff - 0.5)
    hard = 5.3 + 1.2 * (stiff - 0.55)
    crash = 8.2 + 1.6 * stiff           # (the sim's limit standing up is 0.6 higher)
    face = 0.0                          # length of the steep part of the face (a scrub needs time on it to wind up)
    while face < 12.0 and ground(lip - face - 0.1)[1] > 0.12:
        face += 0.25
    plain = {}

    def judge(u):
        """Plain (no scrub) launch at u: 'good' | 'hard' | 'crash', and the flight."""
        k = round(u * 20)
        if k in plain:
            return plain[k]
        rank = {"good": 0, "hard": 1, "crash": 2}
        res, fl = None, None
        # where the sim's 50 Hz steps fall on a short kicker decides where (and whether) the bike lets go: judge two
        # phases and keep the worse
        for ph in PHASES if u * 0.02 > 0.2 else (0.0,):
            land, sl, impact, air, vt, gam = flight(lip, u, 0.0, pop, ph)
            if air < 0.25:
                r_ = "good" if impact < 6.0 else "hard" if impact < crash - 1.5 else "crash"
            else:
                need = abs(math.atan(sl) - (gam + P["takeoff_spin"] * air))
                ctrl = 0.42 * air + 0.08
                slow = clamp((8.0 - vt) / 5.0, 0.0, 1.0)
                if impact < hard and need < ctrl and sl < 0.12:
                    r_ = "good"
                elif impact < min(7.4, crash - 1.4) and need < ctrl + 0.12 + 0.3 * slow:
                    r_ = "hard"
                else:
                    r_ = "crash"
            if res is None or rank[r_] > rank[res]:
                res = r_
            if fl is None:
                fl = dict(land=land, sl=sl, impact=impact, air=air, vt=vt)
        plain[k] = (res, fl)
        return plain[k]
    good, survivable = [], []
    us = [u10 / 10 for u10 in range(30, int(U_MAX * 10) + 1, 5)]
    fine = []                           # narrow windows (a rhythm bump's short backside) hide between 0.5 m/s steps
    for a, b in zip(us, us[1:]):
        ra, fa = judge(a)
        rb, fb = judge(b)
        if ra != rb or abs(fb["land"] - fa["land"]) > 2.5 or ra != "good":
            fine += [round(a + 0.1 * k, 1) for k in range(1, 5)]
    tol = JUMP_TOL
    for u in sorted(us + fine):
        res, f = judge(u)
        mc = 0.6                        # how far the lip speed may be off before it's a crash
        for k in range(1, 7):
            if judge(round(u - 0.1 * k, 2))[0] == "crash" or judge(round(u + 0.1 * k, 2))[0] == "crash":
                mc = 0.1 * k - 0.05
                break
        if res == "good" and mc >= tol + 0.1:
            good.append(dict(u=u, scrub=0.0, score=f["vt"] - 0.8 * f["air"], air=f["air"], land=f["land"], vt=f["vt"],
                             mc=mc))
        elif res != "crash" and mc >= tol + 0.1 and f["impact"] < 7.8:
            survivable.append(dict(u=u, scrub=0.0, score=f["vt"] * 0.74, air=f["air"], impact=f["impact"], land=f["land"],
                                   vt=f["vt"] * (0.74 if f["air"] >= 0.25 else 1.0), hard=True, mc=mc))
        if u < 10.5 or face < 0.22 * u or u * 2 != round(u * 2):
            continue
        land, sl, impact, air, vt, gam = flight(lip, u, 1.0, pop)
        need = abs(math.atan(sl) - (gam * 0.5 + P["takeoff_spin"] * air))
        ok = impact < hard and need < 0.42 * air + 0.08 and sl < 0.12 and air > 0.5
        if ok and not SCRUB_RISK:
            # a scrub that only half winds up (the face is short, or the lip catches the wind-up) flies longer:
            # that must still be a landing we ride away from
            l2, sl2, imp2, air2, vt2, g1 = flight(lip, u, 0.35 / 0.99, pop)
            need2 = abs(math.atan(sl2) - (g1 * 0.83 + P["takeoff_spin"] * air2))
            ok = imp2 < 7.8 + 1.6 * (stiff - 0.55) and need2 < 0.42 * air2 + 0.2 and sl2 < 0.15
        if ok:
            good.append(dict(u=u, scrub=1.0, score=vt - 0.8 * air, air=air, land=land, vt=vt))
    good.sort(key=lambda g: -g["score"])
    PLANS[key] = (good, survivable)
    return PLANS[key]


def lip_after(x, horizon):
    """The first lip past x (absolute s) within horizon metres: (distance, lip) or None."""
    L = T["length"]
    best = None
    for lip in LIPS:
        ds = (lip - x) % L
        if 0.3 < ds < horizon and (best is None or ds < best[0]):
            best = (ds, lip)
    return best


CHAIN_GAP = 90.0        # lips closer than this after a landing are ridden as one sequence (rhythm lanes, jump after jump)


def chain_cost(lip, o, stiff, decel, depth=0):
    """Seconds from leaving `lip` with option o to a point well past the end of the sequence of jumps it starts:
    the air, the run to the next lip and (recursively) the best way over that one we can still get to from the
    landing speed. A landing from which no next jump is makeable costs a lot. Memoised."""
    key = ("cc", round(lip % T["length"], 2), o["u"], o["scrub"], round(stiff * 25) / 25, round(decel))
    if key in PLANS:
        return PLANS[key]
    PLANS[key] = 99.0                    # (guards a loop round the whole track)
    land_s = lip + o.get("land", 0.0)
    vt = max(1.0, o.get("vt", o["u"]))
    cost = o.get("air", 0.0) + (0.4 if o.get("hard") else 0.0) + 4.0 * max(0.0, 0.4 - o.get("mc", 0.6))
    nx = lip_after(land_s, CHAIN_GAP) if depth < 12 else None
    if nx is None:
        cost += run_time(vt, 120.0)
    else:
        dist, lp2 = nx
        climb = ground(lp2)[0] - ground(land_s)[0]
        u_hi = reach(vt, 1, max(0.0, dist - 1.0), max(0.0, climb), 8.0, 1.0) - 0.4
        u_lo = math.sqrt(max(0.0, vt * vt - 2 * P["g"] * climb - 2 * 0.75 * decel * max(0.0, dist - 5.0)))
        good, surv = plan_jump(lp2, stiff)
        best = None
        for o2 in good + surv:
            if u_lo - 0.3 <= o2["u"] <= u_hi:
                c = dist / max(1.0, 0.5 * (vt + o2["u"])) + chain_cost(lp2, o2, stiff, decel, depth + 1)
                if best is None or c < best:
                    best = c
        if best is None:                 # nothing makeable: roll it (slowly), or worse
            ru = roll_speed(lp2, stiff, 0.5)
            ro = dict(u=ru, scrub=0.0, air=0.0, land=2.0, vt=ru, roll=True)
            if ru >= u_lo - 1.5:
                best = dist / max(1.0, 0.5 * (vt + ru)) + 3.0 + chain_cost(lp2, ro, stiff, decel, depth + 1)
            else:                        # too fast for anything there: the further off, the worse
                slow = min([o2["u"] for o2 in good + surv] + [ru])
                best = 25.0 + 3.0 * max(0.0, u_lo - slow)
        cost += best
    PLANS[key] = cost
    return cost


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
        dep = depart(lip, u)
        if dep is None:                 # stays on the ground
            best = u
            continue
        s0, z0, gam = dep
        land, sl, impact, air, vt = fly(s0, z0, u * math.cos(gam), u * math.sin(gam) + (pop if gam > 0.12 else 0.0), dt=0.01)
        need = abs(math.atan(sl) - (gam + P["takeoff_spin"] * air))
        if (air < 0.22 and impact < 5.5) or (air < max_air and impact < 5.0 and need < 0.42 * air + 0.05):
            best = u                    # a hop the bike follows the ground through, or a matched little landing
        else:
            break
    PLANS[key] = best
    return best


def gearbox():
    """Our gearbox from the params: per gear (rpm per m/s, m/s^2 per unit torque). The sim's engine: constant power
    across the gears (engine_w / (mass * the gear's top speed)), capped low down (a_max) where traction rules."""
    fin = 0.85 + 0.3 * SETUP["gear_ratio"]
    key = ("gb", fin)
    if key not in PLANS:
        tops = [vt / fin for vt in P["gear_top"]]
        w, m, cap = P.get("engine_w", 38000.0), P.get("mass", 175.0), P.get("a_max", 14.0)
        PLANS[key] = ([12500.0 / vt for vt in tops], [min(cap, w / (m * vt)) for vt in tops])
    return PLANS[key]


def accel(v, g, a_cap, mass_f):
    """Flat-out acceleration at speed v in gear g (auto shifts as the sim does): (a, gear)."""
    em = SETUP["ecu_map"]
    kg, ag = gearbox()
    lim, tc = em["rev_limiter"], em["torque_curve"]
    n = len(kg)
    g = max(1, min(n, g))
    rpm = v * kg[g - 1]
    while rpm >= lim and g < n:
        g += 1
        rpm = v * kg[g - 1]
    while rpm < 0.45 * lim and g > 1:
        g -= 1
        rpm = v * kg[g - 1]
    f = rpm / P["rpm_max"] * 10 - 1
    j = max(0, min(8, int(f)))
    tq = tc[j] + (tc[j + 1] - tc[j]) * max(0.0, min(1.0, f - j)) if rpm < lim else 0.0
    a = 0.95 * tq * ag[g - 1] * mass_f
    if a > 7.5:                         # the front comes up: wheelie-limited
        a = 7.5 + 0.3 * (a - 7.5)
    return min(a_cap, a) - P["drag"] * v * v - P["roll_res"], g


def reach(v, gear, dist, climb, a_cap, mass_f):
    """Speed at the end of `dist` metres flat out from v, climbing `climb` m (our gearbox, traction, mud)."""
    g = gear
    sin_c = climb / max(dist, 1.0)
    x = 0.0
    while x < dist:
        step = min(1.0, dist - x)
        a, g = accel(v, g, a_cap, mass_f)
        v = math.sqrt(max(0.0, v * v + 2 * (a - P["g"] * sin_c) * step))
        x += step
    return v


def run_time(v, dist, a_cap=8.0, v_cap=60.0):
    """Seconds to cover dist metres flat out from v (on the level)."""
    t, x, g = 0.0, 0.0, 1
    v = max(v, 1.0)
    while x < dist:
        step = min(2.0, dist - x)
        a, g = accel(v, g, a_cap, 1.0)
        v2 = min(v_cap, math.sqrt(max(1.0, v * v + 2 * a * step)))
        t += step / (0.5 * (v + v2))
        v, x = v2, x + step
    return t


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
            gap = 2.6 + 0.12 * v + (4.0 if whoop else 0.0)
            if oair or near_lip:        # into a jump: a full second behind him (he may land short, or hard and slow)
                gap = max(gap, 4.0 + 0.9 * v)
            cap = min(cap, math.sqrt(max(0.0, osp) ** 2 + 2 * decel * 0.8 * max(0.0, ods - gap)))
            if 0.0 < ods < 2.6:         # level with him on his line, him a nose ahead: drop back (him a nose
                cap = min(cap, max(0.0, osp - 1.0))     # behind: he drops back - both waiting would be a stand-off)
    for b0, b1, a, b, kind in obst:
        t_r = max(0.0, b0) / vv
        d_eff = d + max(-lr * t_r, min(lr * t_r, d_t - d))
        if a < d_eff < b or a < d_t < b:
            cap = min(cap, math.sqrt(3.5 ** 2 + 2 * decel * 0.8 * max(0.0, b0 - 2.0)))
    hit = 60.0                          # never run into him (no following gap): what still holds on a jump face
    for ods, od, osp, w, oair, name, vd in ahead:
        if ods > 0 and (abs(od - d) < w or abs(od - d_t) < w):
            hit = min(hit, math.sqrt(max(0.0, osp) ** 2 + 2 * decel * 0.8 * max(0.0, ods - 3.0)))
    close = any(0 < a[0] < 6.0 and abs(a[1] - d) < a[3] for a in ahead) or \
        any(b0 < 8.0 and b[2] < d < b[3] for b in obst for b0 in (b[0],))
    return d_t, cap, dict(obst=obst, ahead=ahead, close=close, hit=hit)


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
    u = max(pick["u"], 3.0)
    t_lip = dist / max(0.5 * (v + u), 1.0)
    t_land = t_lip + pick["air"]
    for ods, od, osp, w, oair, name, vd in info["ahead"]:
        if abs(od - d_t) > 2.4 and abs(od - me["d"]) > 2.4:
            continue
        o_land = ods + osp * t_land * 0.85
        if -4.0 < dist + land - o_land < 9.0:       # we'd come down on him (or right behind him)
            return False
        if abs(ods) < 3.0:                          # side by side into the jump: mid-air
            return False
        t = 0.0                                     # anywhere along our flight too close to him?
        while t < t_land + 0.6:
            ours = v * t if t < t_lip else dist + u * (t - t_lip)
            his = ods + osp * 0.85 * t
            if abs(ours - his) < 5.0 and t > t_lip - 0.3:
                return False
            t += 0.1
    for o in state["riders"]:                       # someone behind, faster, about to fly the same jump with us
        if o["down"] or o["ds"] >= 0 or abs(o["d"] - d_t) > 2.4:
            continue
        if o["speed"] > v + 1.0 and -o["ds"] < (o["speed"] - v) * t_land + 3.0 and pick.get("air", 0) > 0.6:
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
    lap = T["length"] / 22.0                 # a lap, roughly (s)
    remain = 1.2 * lap if left is None else left + 2.5 * lap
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
    lap_est = min(600.0, max(90.0, mem.get("lap_est", T["length"] / 21.0)))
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
    entry = pit_entry(state)
    ds = (entry - s) % L
    if ds < 250.0:                      # last part of the lap: ask for the stop - if we can still slow down for
        if mem.get("pit_sent") or me["speed"] ** 2 < 6.2 ** 2 + 2 * 3.5 * max(0.0, ds - 6.0):   # the lane limit
            out["pit"] = req
            mem["pit_sent"] = True
    else:
        mem["pit_sent"] = False


def pit_entry(state):
    """Where the mechanics area starts (SPEC 17: it scales with the start straight; state.pit_lane is authoritative)."""
    pl = state.get("pit_lane") or T.get("pit_lane") or {}
    return float(pl.get("entry", 15.0))


def pit_speed(state, mem):
    """Speed cap on the way into the lane (the limit applies from the entry on)."""
    if not mem.get("pit_req"):
        return None
    s, L = state["me"]["s"], T["length"]
    pl = state.get("pit_lane") or T.get("pit_lane") or {}
    lim = float(pl.get("speed_limit", 7.5))
    ds = (pit_entry(state) - s) % L
    if ds > 250:
        return None
    return math.sqrt((lim - 1.3) ** 2 + 2 * 3.0 * max(0.0, ds - 4.0))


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
        fc = mem.get("face_ctl")
        if fc is not None:              # just left a lip we aimed at: how far off was the speed? (learnt, small)
            err = clamp(fc - me["speed"], -0.6, 0.6)
            mem["lip_bias"] = clamp(mem.get("lip_bias", 0.1) + 0.4 * err, -0.3, 0.8)
            mem["face_ctl"] = None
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
    look_far = 60.0 + v * v / 9.0           # braking distance at ~4.5 m/s^2 and then some: 44 m/s needs ~270 m
    lip = next_lip(s, look_far)
    turns = upcoming_turns(s, max(160.0, look_far))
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
        lean_g = math.atan(mu_t * 0.92) + bank
        lean_ok = min(P["lean_max"] - 0.04, lean_g)
        # on a berm the bike runs out of lean before it runs out of grip: that limit is exact, no margin needed
        mg = max(mem["margin"], LEAN_MARGIN) if lean_g > P["lean_max"] + 0.04 else mem["margin"]
        vt = mg * WET_MARGIN(gl) * math.sqrt(g * max(R, 4.0) * math.tan(lean_ok))
        target = min(target, math.sqrt(vt * vt + 2 * decel * max(0.0, da - 1.0)))
    scrub = False
    face_ctl = None
    if lip is not None:
        dist, lp = lip
        z_lip = ground(lp)[0]
        climb = max(0.0, z_lip - me["z"])
        m_lip = moist(state, dist, d, hw)
        mudf = 1.0 - 0.12 * clamp((m_lip - 0.2) / 0.8, 0.0, 1.0)        # mud on the face steals launch speed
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
            dec_n = max(2.0, round(decel))
            app = min(dist, 40.0)

            def cost(o):                # the whole sequence this choice starts, and the run-up to it
                return chain_cost(lp, o, stiff, dec_n) + app / max(1.0, 0.5 * (v + o["u"]))
            cands = [o for o in opts if o["u"] <= u_hi]
            if SAFE_JUMPS:              # a margin below what we can reach, never a scrub
                cands = [o for o in cands if not o["scrub"] and o["u"] <= u_reach - 1.2]
            cands.sort(key=cost)
            pick = next((o for o in cands if o["u"] >= u_min - 0.3 and fine(o)), None)
            if pick is None:
                pick = min((o for o in survivable if u_min - 0.3 <= o["u"] <= u_hi and fine(o)),
                           key=cost, default=None)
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
            target = min(face_t, v_traffic) if tr_info["close"] else min(face_t, tr_info["hit"])
            if target < face_t - (1.0 if pick.get("mc", 0.6) > 0.5 else 0.15) and not pick.get("roll") \
                    and (pick.get("air", 0) > 0.4 or pick.get("land", 0) > 3):
                # made to slow down on the face (someone right in front): a gap jump at half speed drops us into
                # the gap nose first, so crawl over the lip instead
                pick = dict(u=roll_speed(lp, stiff, 0.5), scrub=0.0, air=0.0, land=0.0, roll=True)
                mem["pick"] = (round(lp, 1), pick)
                target = min(target, pick["u"] / mudf + (v - math.sqrt(max(0.0, v * v - 2 * g * climb))))
            if mem.get("scrub_for") != round(lp, 1):        # the scrub is decided once, at the foot of the face
                mem["scrub_for"] = round(lp, 1)
                mem["scrub_on"] = pick["scrub"] > 0 and v > 10.0
            scrub = mem["scrub_on"] and dist < max(4.5, 0.45 * v)
            if not pick.get("roll"):    # (a slower rider just ahead switched us to a roll above, else we fly it)
                face_ctl = (u_lip, dist, ground(lp)[0] - ground(s)[0], a_cap)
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
    if face_ctl is None:
        mem["face_ctl"] = None
    if face_ctl is not None:
        # on the face: hit the planned lip speed (a rhythm bump's window is a few tenths of a m/s wide). Work out the
        # drive (or braking) that gets us there from here, the climb and the drag included
        u_t, dl, climb_l, a_cap_l = face_ctl
        mem["face_ctl"] = u_t
        u_t += mem.get("lip_bias", 0.1)   # (the bike lets go a few tenths past the lip, a touch slower)
        dl = max(0.4, dl)
        res = P["drag"] * v * v + P["roll_res"]
        a_need = (u_t * u_t - v * v) / (2 * dl) + g * climb_l / dl + res
        if a_need > -0.3:
            a_full = accel(v, me["gear"], a_cap_l, mass_f)[0] + res
            throttle, brake = clamp(a_need / max(0.5, a_full), 0.1, 1.0), 0.0
        else:
            throttle, brake = 0.0, clamp(-a_need / (0.9 * mu_tire * g), 0.0, 1.0)
    # never park: stopped on the ground for a while with nothing in the way (a crest, a deadlock with a rider
    # alongside who waits for us too): ride on
    if v < 0.8 and not me.get("in_pit"):
        mem["parked"] = mem.get("parked", 0.0) + 0.05
    else:
        mem["parked"] = 0.0
    if mem["parked"] > 2.0 and not any(b[0] < 8.0 and b[2] - 0.3 < d < b[3] + 0.3 for b in tr_info["obst"]):
        throttle, brake = max(throttle, 0.6), 0.0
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
    if brake > 0.3 and abs(me["roll"]) < 0.12 and abs(phi) < 0.12 and not k0 and me["slope"] < 0.1:
        rear = max(rear, 0.5 * brake)   # upright on the straight: both brakes (the rear adds half again)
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
