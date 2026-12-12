"""Supercross physics and race loop (prototype).

Physics at 100 Hz, bots at 20 Hz. 2.5D: along the track (s), across it (d), and up (z) with full jump arcs.
On the ground: engine and brakes inside a friction circle, lean angle sets the turning curvature, berms are banked.
In the air: no traction; throttle lifts the nose (rear wheel gyro), rear brake drops it. Landings are judged on
pitch against the landing slope and on impact speed into the surface.
"""
import math
import random

G = 9.81
PHYS_HZ, BOT_HZ = 100, 20
MU = 0.85                      # loose dirt
LEAN_MAX = math.radians(52)
LEAN_RATE = 2.4                # rad/s
ENGINE_A, ENGINE_P = 7.5, 120.0   # m/s^2 cap at low speed, power term (a <= P / v)
DRAG = 0.004                   # a_drag = DRAG * v^2
FRONT_BRAKE, REAR_BRAKE = 0.95, 0.5   # fraction of mu*g each can use
AIR_THROTTLE, AIR_BRAKE, AIR_DAMP = 0.85, 1.1, 0.3   # pitch accel (rad/s^2) per unit input, damping (1/s)
TAKEOFF_SPIN = -0.2            # rad/s nose-down tendency when leaving a lip
SCRUB_CUT = 0.45               # scrub removes up to this share of the launch's vertical speed
CRASH_PITCH, HARD_PITCH = math.radians(40), math.radians(18)
CRASH_IMPACT, HARD_IMPACT = 9.0, 6.0   # m/s into the surface
DOWN_TIME = 3.0                # s on the ground after a crash
PARAMS = dict(g=G, mu=MU, lean_max=LEAN_MAX, lean_rate=LEAN_RATE, engine_a=ENGINE_A, engine_p=ENGINE_P, drag=DRAG,
              front_brake=FRONT_BRAKE, rear_brake=REAR_BRAKE, air_throttle=AIR_THROTTLE, air_brake=AIR_BRAKE,
              air_damp=AIR_DAMP, takeoff_spin=TAKEOFF_SPIN, scrub_cut=SCRUB_CUT, crash_pitch=CRASH_PITCH,
              hard_pitch=HARD_PITCH, crash_impact=CRASH_IMPACT, hard_impact=HARD_IMPACT, down_time=DOWN_TIME,
              phys_hz=PHYS_HZ, bot_hz=BOT_HZ)


class Rider:
    def __init__(self, name, bot, color, d0):
        self.name, self.bot, self.color = name, bot, color
        self.s, self.d, self.z = 0.0, d0, 0.0
        self.v, self.psi, self.lean = 0.0, 0.0, 0.0        # speed along the surface, heading vs track, lean
        self.air, self.vx, self.vz = False, 0.0, 0.0       # in the air: horizontal and vertical speed
        self.pitch, self.pitch_rate = 0.0, 0.0
        self.down, self.recover = 0.0, 0.0                 # crash timer, sketchy-landing timer
        self.lap, self.dist, self.finished = 0, 0.0, None
        self.ctrl = dict(throttle=0.0, front_brake=0.0, rear_brake=0.0, lean=0.0, scrub=0.0)
        self.scrub_t = -9.0                                # when scrub was last asked for
        self.mem, self.log, self.crashes, self.best_lap, self.lap_start = {}, [], 0, None, None
        self.a_long, self.airtime, self.slide = 0.0, 0.0, 0.0


class Race:
    def __init__(self, track, entries, laps=4, seed=1, gate_at=2.0):
        """entries: list of (name, bot_module, color)."""
        self.track, self.laps, self.t, self.gate_at = track, laps, 0.0, gate_at
        self.rng = random.Random(seed)
        n = len(entries)
        hw = track.half_width(0) - 0.8
        self.riders = [Rider(nm, bot, col, hw - 2 * hw * i / max(1, n - 1)) for i, (nm, bot, col) in enumerate(entries)]
        self.events, self.frames, self.done_at = [], [], None
        for r in self.riders:
            if hasattr(r.bot, "init"):
                r.bot.init(track_info(track), dict(PARAMS))

    # -------------------------------------------------------------- events
    def event(self, kind, r, text, **kw):
        self.events.append(dict(t=round(self.t, 2), kind=kind, rider=r.name if r else None, text=text, **kw))

    def crash(self, r, why):
        r.down, r.air, r.v, r.vx, r.vz, r.pitch_rate, r.crashes = DOWN_TIME, False, 0.0, 0.0, 0.0, 0.0, r.crashes + 1
        r.z = self.track.height(r.s)
        self.event("crash", r, why, s=round(r.s, 1), section=self.track.section(r.s))

    # -------------------------------------------------------------- bot interface
    def state_for(self, r):
        tr = self.track
        ahead = []
        for k in range(0, 121):
            s = r.s + k
            i = tr._i(s)
            ahead.append(dict(ds=k, z=round(float(tr.z[i]), 3), slope=round(tr.slope_at(s), 4),
                              curvature=float(tr.kappa[i]), width=round(float(tr.width[i]), 2),
                              berm=round(tr.bank(s, -math.copysign(tr.half_width(s) - 1, tr.kappa[i] or 1)), 3)))
        order = self.order()
        others = []
        for o in self.riders:
            if o is r:
                continue
            ds = (o.s - r.s + tr.length / 2) % tr.length - tr.length / 2
            if abs(ds) < 60:
                others.append(dict(name=o.name, ds=round(ds, 2), d=round(o.d, 2), v=round(o.v, 2), air=o.air, down=o.down > 0))
        ground = tr.height(r.s)
        return dict(
            t=round(self.t, 3), go=self.t >= self.gate_at,
            me=dict(name=r.name, s=r.s, d=r.d, v=r.v, psi=r.psi, lean=r.lean, z=r.z, height=r.z - ground,
                    air=r.air, vx=r.vx, vz=r.vz, pitch=r.pitch, pitch_rate=r.pitch_rate,
                    slope=tr.slope_at(r.s), half_width=tr.half_width(r.s), down=r.down, recovering=r.recover > 0,
                    lap=r.lap, position=order.index(r) + 1),
            ahead=ahead, riders=others, mem=r.mem,
            race=dict(laps=self.laps, lap_length=tr.length, leader_lap=max(o.lap for o in self.riders)),
            params=PARAMS,
        )

    def control(self, r):
        if r.finished is not None:
            r.ctrl = dict(throttle=0.3 if r.v < 6 else 0.0, front_brake=0.2 if r.v > 8 else 0.0, rear_brake=0.0,
                          lean=self._auto_lean(r), scrub=0.0)
            return
        try:
            out = r.bot.drive(self.state_for(r)) or {}
        except Exception as e:   # a crashing bot just coasts (Pitwall shows the error to its owner)
            out = {}
            if len(r.log) < 5:
                r.log.append("error: %s" % e)
        c = r.ctrl
        for k, lo, hi in (("throttle", 0, 1), ("front_brake", 0, 1), ("rear_brake", 0, 1), ("lean", -1, 1), ("scrub", 0, 1)):
            try:
                c[k] = min(hi, max(lo, float(out.get(k, 0.0))))
            except (TypeError, ValueError):
                c[k] = 0.0
        if c["scrub"] > 0.05:
            r.scrub_t = self.t

    def _auto_lean(self, r):
        k = self.track.curvature(r.s)
        want = math.atan(max(r.v, 3) ** 2 * (k + 0.1 * -r.d * 0.05 - 0.6 * r.psi / max(r.v, 3)) / G)
        return max(-1, min(1, want / LEAN_MAX))

    # -------------------------------------------------------------- physics
    def step(self, dt):
        tr = self.track
        for r in self.riders:
            if r.down > 0:
                r.down -= dt
                if r.down <= 0:
                    r.down, r.v, r.psi, r.lean = 0.0, 0.0, 0.0, 0.0
                    r.d = max(-tr.half_width(r.s) + 0.5, min(tr.half_width(r.s) - 0.5, r.d))
                    r.z = tr.height(r.s); r.pitch = math.atan(tr.slope_at(r.s))
                continue
            go = self.t >= self.gate_at
            c = r.ctrl if go else dict(throttle=0.0, front_brake=1.0, rear_brake=1.0, lean=0.0, scrub=0.0)
            if r.air:
                self._air(r, c, dt)
            else:
                self._ground(r, c, dt)
            if r.recover > 0:
                r.recover -= dt
        self._contacts()
        self.t += dt

    def _advance_s(self, r, vh, dt):
        tr = self.track
        k = tr.curvature(r.s)
        sdot = vh * math.cos(r.psi) / max(0.3, 1 - k * r.d)
        r.d += vh * math.sin(r.psi) * dt
        before = r.s
        r.s += sdot * dt
        r.dist += sdot * dt
        if r.s >= tr.length:
            r.s -= tr.length
            self._lap(r)
        return before

    def _lap(self, r):
        r.lap += 1
        if r.lap_start is not None:
            lt = self.t - r.lap_start
            r.best_lap = lt if r.best_lap is None else min(r.best_lap, lt)
        r.lap_start = self.t
        # the leader takes the flag after the last lap; everyone else finishes the next time they cross the line
        if (r.lap >= self.laps or self.done_at is not None) and r.finished is None:
            r.finished = self.t
            pos = self.order().index(r) + 1
            self.event("finish", r, "%s finishes P%d" % (r.name, pos), pos=pos)
            if self.done_at is None:
                self.done_at = self.t

    def _ground(self, r, c, dt):
        tr = self.track
        gamma = math.atan(tr.slope_at(r.s))
        bank = tr.bank(r.s, r.d)
        # lean follows the bot's target at a limited rate; the turn comes from the lean
        target = c["lean"] * LEAN_MAX
        r.lean += max(-LEAN_RATE * dt, min(LEAN_RATE * dt, target - r.lean))
        v = max(r.v, 0.0)
        # grip: the lean beyond the bank is the sideways load. A little past the limit slides (runs wide, scrubs
        # speed); a lot past it, or sliding too long, is a lowside.
        lat = math.tan(abs(r.lean - bank)) if abs(r.lean - bank) > 1e-4 else 0.0
        slide_drag = 0.0
        if lat > MU:
            if v > 4 and (lat > MU * 1.12 or r.slide > 0.7):
                self.crash(r, "LOWSIDE")
                return
            r.lean = bank + math.copysign(math.atan(MU), r.lean - bank)
            lat, slide_drag = MU, 1.5
            r.slide += dt
        else:
            r.slide = max(0.0, r.slide - dt)
        # longitudinal: what's left of the friction circle. Too much throttle just spins the rear wheel;
        # hard front brake while leaned over tucks the front.
        avail = math.sqrt(max(0.0, MU * MU - lat * lat)) * G
        thr = c["throttle"] * (0.35 if r.recover > 0 else 1.0)
        a_eng = min(thr * min(ENGINE_A, ENGINE_P / max(v, 1.0)), 0.95 * avail)
        a_brk = (c["front_brake"] * FRONT_BRAKE + c["rear_brake"] * REAR_BRAKE) * MU * G
        if v > 5 and c["front_brake"] > 0.3 and lat > 0.35 and a_brk > 1.15 * avail:
            self.crash(r, "WASHED THE FRONT")
            return
        a_brk = min(a_brk, avail) if v > 0.05 else 0.0
        a_long = a_eng - a_brk
        a = a_long - slide_drag - DRAG * v * v - G * math.sin(gamma)
        r.a_long = a_long
        v = max(0.0, v + a * dt)
        r.v = v
        vh = v * math.cos(gamma)
        kb = G * math.tan(r.lean) / max(v, 2.5) ** 2      # curvature the lean gives at this speed
        k = tr.curvature(r.s)
        sdot_est = vh * math.cos(r.psi) / max(0.3, 1 - k * r.d)
        r.psi += (kb * vh - k * sdot_est) * dt
        r.psi = max(-1.2, min(1.2, r.psi))
        # move, then: does the ground drop away faster than a ballistic arc? -> airborne
        vz = v * math.sin(gamma)
        z0 = r.z
        self._advance_s(r, vh, dt)
        zt = tr.height(r.s)
        z_ball = z0 + vz * dt - 0.5 * G * dt * dt
        if z_ball > zt + 0.002 and v > 2.0:
            scrub = self.t - r.scrub_t < 0.35 and gamma > 0.12
            cut = SCRUB_CUT * c["scrub"] if scrub else 0.0
            r.air, r.airtime = True, 0.0
            r.vx, r.vz = vh * (1 - 0.03 * cut / SCRUB_CUT if cut else 1), vz * (1 - cut)
            r.z = z_ball
            r.pitch = gamma * (1 - cut)
            r.pitch_rate = TAKEOFF_SPIN
            if cut > 0:
                self.event("scrub", r, "%s scrubs it" % r.name, s=round(r.s, 1))
        else:
            r.z = zt
            r.pitch = math.atan(tr.slope_at(r.s))
        self._edges(r)

    def _air(self, r, c, dt):
        tr = self.track
        r.airtime += dt
        r.pitch_rate += (AIR_THROTTLE * c["throttle"] - AIR_BRAKE * c["rear_brake"] - AIR_DAMP * r.pitch_rate) * dt
        r.pitch += r.pitch_rate * dt
        r.vx = max(0.0, r.vx - DRAG * r.vx * r.vx * dt)
        r.vz -= G * dt
        r.lean += max(-LEAN_RATE * dt, min(LEAN_RATE * dt, c["lean"] * LEAN_MAX * 0.5 - r.lean))
        self._advance_s(r, r.vx, dt)
        r.z += r.vz * dt
        ground = tr.height(r.s)
        if r.z <= ground:
            r.z = ground
            self._land(r)
        else:
            self._edges(r)

    def _land(self, r):
        tr = self.track
        gl = math.atan(tr.slope_at(r.s))
        miss = r.pitch - gl
        vt = r.vx * math.cos(gl) + r.vz * math.sin(gl)
        impact = -(-r.vx * math.sin(gl) + r.vz * math.cos(gl))
        r.air = False
        uphill = gl > 0.08
        if r.airtime < 0.25:   # a hop over a crest: the wheels barely left the dirt, the bike follows the ground
            if impact > CRASH_IMPACT:
                self.crash(r, "CASED IT" if uphill else "FLAT LANDING")
            else:
                r.v = max(0.0, vt - 0.1 * max(0.0, impact))
            r.pitch = gl
            return
        if abs(miss) > CRASH_PITCH:
            self.crash(r, "NOSE-DIVE" if miss < 0 else "LOOPED OUT")
        elif impact > CRASH_IMPACT:
            self.crash(r, "CASED IT" if uphill else "OVERJUMPED TO FLAT" if r.airtime > 0.9 else "FLAT LANDING")
        elif abs(r.lean) > math.radians(30):
            self.crash(r, "LANDED LEANED OVER")
        elif abs(miss) > HARD_PITCH or impact > HARD_IMPACT:
            r.v = max(0.0, vt) * 0.72
            r.recover = 0.7
            if r.airtime > 0.5:
                self.event("sketchy", r, "%s: sketchy landing" % r.name, s=round(r.s, 1))
        else:
            r.v = max(0.0, vt - 0.12 * max(0.0, impact))
        r.pitch = gl
        if r.airtime > 1.2 and r.down <= 0:
            self.event("air", r, "%s: big air, %.1f s" % (r.name, r.airtime), s=round(r.s, 1))

    def _edges(self, r):
        tr = self.track
        hw = tr.half_width(r.s)
        if abs(r.d) > hw:
            outward = r.psi * math.copysign(1, r.d)     # how squarely we're heading into the edge
            if r.v > 7 and outward > 0.22 and not r.air:
                r.d = math.copysign(hw - 0.3, r.d)
                self.crash(r, "INTO THE TUFF BLOCKS")
            else:   # glancing contact: scrape along the blocks, lose speed, get pushed back in
                r.d = math.copysign(hw - 0.05, r.d)
                r.psi = -math.copysign(0.03, r.d)
                r.v *= 0.97
                r.vx *= 0.97

    def _contacts(self):
        L = self.track.length
        rs = [r for r in self.riders if r.down <= 0 and r.finished is None]
        for i in range(len(rs)):
            for j in range(i + 1, len(rs)):
                a, b = rs[i], rs[j]
                if a.air != b.air:
                    continue
                ds = (b.s - a.s + L / 2) % L - L / 2
                if abs(ds) < 1.9 and abs(a.d - b.d) < 0.85:
                    back, front = (a, b) if ds > 0 else (b, a)
                    rel = back.v - front.v
                    if rel > 6.5:
                        self.crash(back, "TOOK OUT %s" % front.name)
                        self.crash(front, "TAKEN OUT BY %s" % back.name)
                    elif rel > 0:
                        back.v = front.v - 0.5
                        back.d += math.copysign(0.15, back.d - front.d or 1)

    def order(self):
        # more laps first; on the same lap, whoever finished first, then whoever is furthest round
        return sorted(self.riders, key=lambda r: (-r.lap, r.finished if r.finished is not None else 1e9, -r.dist))

    # -------------------------------------------------------------- run
    def run(self, max_t=400.0, frame_hz=20):
        dt = 1.0 / PHYS_HZ
        per_bot = PHYS_HZ // BOT_HZ
        per_frame = PHYS_HZ // frame_hz
        k = 0
        while self.t < max_t:
            if k % per_bot == 0:
                for r in self.riders:
                    if r.down <= 0:
                        self.control(r)
            self.step(dt)
            if k % per_frame == 0:
                self.frames.append(self.snapshot())
            k += 1
            if all(r.finished is not None for r in self.riders):
                break
            if self.done_at is not None and self.t > self.done_at + 90:
                break
        return self.results()

    def snapshot(self):
        tr = self.track
        out = []
        for r in self.riders:
            x, y = tr.xy(r.s, r.d)
            out.append([round(x, 2), round(y, 2), round(r.z, 2), round(r.s, 2), round(r.d, 2), round(r.pitch, 3),
                        round(r.lean, 3), round(r.v, 2), 1 if r.air else 0, round(max(0, r.down), 2), r.lap,
                        round(r.ctrl["throttle"], 2), round(max(r.ctrl["front_brake"], r.ctrl["rear_brake"]), 2),
                        round(r.psi, 3)])
        return [round(self.t, 2), out]

    def results(self):
        res = []
        for pos, r in enumerate(self.order(), 1):
            res.append(dict(pos=pos, name=r.name, finished=None if r.finished is None else round(r.finished - self.gate_at, 2),
                            laps=r.lap, crashes=r.crashes, best_lap=None if r.best_lap is None else round(r.best_lap, 2),
                            errors=r.log))
        return res


def track_info(track):
    return dict(name=track.name, length=track.length, step=0.25,
                z=track.z.tolist(), kappa=track.kappa.tolist(), width=track.width.tolist(),
                sections=track.sections, features=track.features)
