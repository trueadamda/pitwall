"""Tracks: a stadium supercross layout, the fixed outdoor national, and seeded generated outdoor nationals.

The sim works in track coordinates: s = distance along the centreline, d = sideways offset (+ = left of travel).
Everything static is sampled every STEP metres into numpy arrays. The track also wears: every bike carves ruts
in the turns and braking bumps where riders brake hard, on a grid of 1 m along the track x NL bins across it.

    Track(NATIONAL)              the fixed layout
    Track(generate(7))           a generated outdoor national (closed loop, 1.6-2.2 km)
    make_track("national" | 7)   either, from a command-line style argument

Jump profiles are smooth: take-off faces are circular transitions (gentle at the base, steepening to the lip
angle) with a slightly rounded lip, landings round over a convex knuckle into a straight slope and a concave
run-out, tabletop decks have rounded edges, doubles and triples have a real trough between take-off and landing.
"""
import math
import numpy as np

STEP = 0.25   # m between samples
NL = 17       # wear bins across the track
MAX_LIP_DEG = 30.0      # steepest take-off lip angle a face is built to
TAKEOFF_BACK_DEG = 55.0 # back side of a gap jump's take-off: steep and short (a slow roll drops past it)
RUNOUT_R = 24.0         # landings ease out on a big concave radius: long, forgiving if you overshoot a bit
LIP_R = 0.2             # lip rounding radius (m): rounded, but still one crisp take-off point at 0.25 m sampling
# (lips are also placed on a sample point: the bots find lips as one sharp drop in slope between samples)
# SPEC sections 9 / 17: the mechanics area off the right of the start straight, scaled with the 300-450 m straight
# (offset added per track). track.pit_lane is authoritative.
PIT_LANE = dict(entry=30.0, box=140.0, exit=260.0, side="right")
START_PAD = (0.0, 12.0)


# ---------------------------------------------------------------- profile building
class _Pen:
    """Draws a height profile like a turtle: circular arcs and straight lines, slope-continuous everywhere."""

    def __init__(self, x=0.0, z=0.0, a=0.0):
        self.x, self.z, self.a = float(x), float(z), float(a)
        self.pts = [(self.x, self.z)]

    def arc(self, a1, R):
        """Turn the surface angle from the current one to a1 (rad) on a circle of radius R (up = concave)."""
        a0 = self.a
        if abs(a1 - a0) < 1e-9 or R <= 0:
            self.a = a1
            return self
        k = (1.0 if a1 > a0 else -1.0) / R
        n = max(2, int(math.ceil(R * abs(a1 - a0) / 0.04)))
        x0, z0 = self.x, self.z
        for a in np.linspace(a0, a1, n + 1)[1:]:
            self.pts.append((x0 + (math.sin(a) - math.sin(a0)) / k, z0 - (math.cos(a) - math.cos(a0)) / k))
        self.x, self.z = self.pts[-1]
        self.a = a1
        return self

    def line(self, dx):
        if dx > 0:
            self.x += dx
            self.z += dx * math.tan(self.a)
            self.pts.append((self.x, self.z))
        return self

    def line_to(self, z):
        t = math.tan(self.a)
        if abs(t) > 1e-6 and (z - self.z) / t > 0:
            self.line((z - self.z) / t)
        return self

    def arrays(self):
        p = np.array(self.pts)
        keep = np.concatenate([[True], np.diff(p[:, 0]) > 1e-6])
        return p[keep, 0], p[keep, 1]


def _face(p, h, theta=None, F=None):
    """Concave take-off face rising h from the current flat point: a circular transition that steepens toward
    the lip. With a face length F the lip angle is the steepest of theta / MAX_LIP_DEG that still fits (any length
    the arc does not use is a straight finish to the lip); without F the face is one arc ending at theta."""
    th = math.radians(min(theta or MAX_LIP_DEG, MAX_LIP_DEG))
    if F:
        th = min(th, 2 * math.atan(h / F) * 0.999)
        th = max(th, math.atan(h / F) * 1.05)
        R = max(0.5, (F - h / math.tan(th)) / math.tan(th / 2))
    else:
        R = h / (1 - math.cos(th))
    z_top = p.z + h
    p.arc(th, R)
    p.line_to(z_top)
    return p.x          # the lip


def _down(p, z_end, phi, r_top, r_bot):
    """Round over (convex, radius r_top) into a slope of phi rad, then a concave run-out (r_bot) to z_end, flat."""
    p.arc(-phi, r_top)
    r_bot = min(r_bot, max(0.5, (p.z - z_end) / (1 - math.cos(phi))))   # a low landing gets a tighter run-out
    zt = z_end + r_bot * (1 - math.cos(phi))
    p.line_to(zt)
    p.arc(0.0, r_bot)
    return p


def _up(p, z_top, alpha, r_bot, r_top, a_after=0.0):
    """Concave foot (r_bot) into a face of alpha rad, rounding over the top (r_top) into a_after. Returns the
    x of the crest (where the surface is level)."""
    p.arc(alpha, r_bot)
    p.line_to(z_top - r_top * (1 - math.cos(alpha)))
    crest = p.x + r_top * math.sin(alpha)
    p.arc(a_after, r_top)
    return crest


def _combine(kind, parts, lips, **extra):
    """Merge pieces (each zero outside its own span) into one feature profile in straight-local metres."""
    lo = min(x[0] for x, _ in parts)
    hi = max(x[-1] for x, _ in parts)
    xs = np.unique(np.concatenate([np.arange(lo, hi, 0.05), [hi]] + [x for x, _ in parts]))
    z = np.zeros_like(xs)
    for x, zz in parts:
        z = np.maximum(z, np.interp(xs, x, zz, left=0.0, right=0.0))
    z = np.maximum(z, 0.0)
    z[0] = z[-1] = 0.0
    return dict(kind=kind, x=xs, z=z, lips=[float(l) for l in lips], **extra)


# ---------------------------------------------------------------- jump features (smooth height profiles)
# Each returns a dict: kind, x / z (profile in metres from the start of its straight), lips (x of each lip).
# On the ground the bike follows the surface until it drops away faster than a ballistic arc: at a lip.

def tabletop(at, face=7.0, h=1.6, top=8.0, land=7.0, theta=None, phi=None, r_knuckle=3.5, r_out=RUNOUT_R):
    """Face to a rounded lip, a flat deck with rounded edges, landing slope and run-out."""
    p = _Pen(at)
    lip = _face(p, h, theta, face)
    p.arc(0.0, LIP_R)                                   # rounded lip into the deck
    p.line(top)
    phi = math.radians(phi) if phi else min(math.radians(24), max(math.radians(15), 1.15 * math.atan(h / land)))
    _down(p, 0.0, phi, r_knuckle, r_out)                # knuckle, landing, long concave run-out
    return _combine("tabletop", [p.arrays()], [lip], h=h, top=top)


def double(at, face=7.0, h=2.2, gap=14.0, land_h=None, land=9.0, theta=None, phi=None, kind=None,
           r_knuckle=3.5, r_out=RUNOUT_R):
    """Take-off, a trough, then the landing hill: steep gap side, convex knuckle, landing slope, run-out.
    gap = lip to the landing crest. 19 m and up is a triple."""
    land_h = h - 0.2 if land_h is None else land_h
    p = _Pen(at)
    lip = _face(p, h, theta, face)
    _down(p, 0.0, math.radians(TAKEOFF_BACK_DEG), LIP_R, 1.2)   # rounded lip, steep backside, trough floor
    phi = math.radians(phi) if phi else min(math.radians(24), max(math.radians(16), 1.1 * math.atan(land_h / land)))
    q = _Pen(0.0)
    crest = _up(q, land_h, math.radians(36), 2.5, r_knuckle, -phi)
    _down(q, 0.0, phi, 0.0, r_out)
    lx, lz = q.arrays()
    kind = kind or ("triple" if gap >= 19 else "double")
    return _combine(kind, [p.arrays(), (lx + lip + gap - crest, lz)], [lip], h=h, gap=gap)


def triple(at, face=None, h=2.8, gap=21.0, land_h=None, land=10.0, theta=29.0, phi=None, r_knuckle=3.5, r_out=RUNOUT_R):
    return double(at, face, h, gap, land_h, land, theta, phi, kind="triple", r_knuckle=r_knuckle, r_out=r_out)


def bumps(at, n, h=1.2, width=8.0, spacing=12.0, theta=26.0, heights=None, r_out=5.0):
    """Rhythm lane: n peaked bumps (face, rounded lip, landable backside). Single, double or triple them."""
    parts, lips = [], []
    spacing = round(spacing / STEP) * STEP
    for i in range(n):
        hh = heights[i] if heights else h
        p = _Pen(0.0)
        lip = _face(p, hh, theta, width * 0.55)
        _down(p, 0.0, math.radians(24), LIP_R, r_out)
        x, z = p.arrays()
        dx = at + i * spacing + width * 0.55 - lip     # every lip the same distance from the first: all on samples
        lips.append(lip + dx)
        parts.append((x + dx, z))
    return _combine("rhythm", parts, lips, h=h, n=n, spacing=spacing)


def whoops(at, n, h=0.55, spacing=2.8, heights=None):
    """Smooth sine-like whoops."""
    xs = np.arange(0.0, n * spacing + 1e-9, 0.05)
    k = np.minimum(n - 1, (xs // spacing).astype(int))
    hh = np.array(heights if heights else [h] * n)[k]
    z = hh / 2 * (1 - np.cos(2 * math.pi * xs / spacing))
    return dict(kind="whoops", x=at + xs, z=z, lips=[], h=h, n=n, spacing=spacing)


def roller(at, n=1, h=0.9, length=14.0):
    """Smooth humps (cosine shaped): fast, a little air over the top at speed."""
    xs = np.arange(0.0, n * length + 1e-9, 0.05)
    z = h / 2 * (1 - np.cos(2 * math.pi * xs / length))
    return dict(kind="roller", x=at + xs, z=z, lips=[], h=h, n=n)


def rough(at, length=35.0, amp=0.18, seed=0):
    """Sandy chop: small irregular ripples (a whoop-like soak for the suspension, no real jumps)."""
    rng = np.random.default_rng(seed)
    xs = np.arange(0.0, length + 1e-9, 0.05)
    lam, ph = rng.uniform(1.4, 1.9), rng.uniform(0, 2 * math.pi)
    env = np.clip(np.minimum(xs, length - xs) / 3.0, 0, 1)
    mod = 0.65 + 0.35 * np.sin(2 * math.pi * xs / rng.uniform(6, 11) + ph)
    z = amp * env * mod * (1 - np.cos(2 * math.pi * xs / lam)) / 2
    return dict(kind="rough", x=at + xs, z=z, lips=[], h=amp, length=length)


def step_up(at, face=5.0, h=2.0, gap=7.0, top_h=2.6, top=12.0, down=10.0, theta=None, r_edge=1.5, r_roll=6.0):
    """Take-off, a short gap, landing on top of a higher deck (rounded edge), then a rounded roll-down."""
    p = _Pen(at)
    lip = _face(p, h, theta, face)
    _down(p, 0.6, math.radians(TAKEOFF_BACK_DEG), LIP_R, 1.0)   # the gap of a step-up is part filled
    p.line(max(0.0, lip + gap - p.x))
    q = _Pen(0.0, 0.6)
    edge = _up(q, top_h, math.radians(40), 2.0, r_edge, 0.0)
    q.line(top)
    phi = min(math.radians(22), max(math.radians(12), math.atan(top_h / down)))
    _down(q, 0.0, phi, r_roll, max(10.0, 1.6 * r_roll))
    lx, lz = q.arrays()
    return _combine("step_up", [p.arrays(), (lx + lip + gap - edge, lz)], [lip], h=h, top_h=top_h, gap=gap)


def step_down(at, H=2.6, deck=5.0, kick=0.35, phi=18.0, theta=14.0, gap=None, land_h=None, r_ramp=35.0, r_out=RUNOUT_R):
    """A long smooth ramp up onto a plateau, a little kicker on its far edge, and a long landing slope straight
    down off it (no trough: rolled slowly it drops onto the top of the landing, jumped it lands far down it)."""
    p = _Pen(at)
    a, R = math.radians(10), r_ramp
    p.arc(a, R)
    p.line_to(H - R * (1 - math.cos(a)))
    p.arc(0.0, R)
    p.line(deck)
    lip = _face(p, kick, theta)
    phr = math.radians(phi)
    p.arc(-phr, LIP_R)
    land0 = p.x
    _down(p, 0.0, phr, 0.0, r_out)                 # the landing slope and a long concave run-out
    return _combine("step_down", [p.arrays()], [lip], h=H + kick, gap=round(0.6 * (p.x - land0), 1))


# ---------------------------------------------------------------- layouts
# ("S", length, [features], label) straight (length None = solved so the loop closes);
# ("T", angle_deg, radius, label[, opts]) turn (+ = left); opts: width (m), bank (deg), style
STADIUM = dict(
    name="Stadium", outdoor=False, straight_w=10.0, turn_w=12.0, berm_w=3.0, berm_bank=25, hills=[], funnel=None,
    segments=[
        ("S", 70.0, [tabletop(38)], "Start straight tabletop"),
        ("T", 180, 12.0, "Turn 1"),
        ("S", 70.0, [double(22, face=6, h=2.6, gap=20, land_h=2.4, land=9)], "The triple"),
        ("T", -180, 10.0, "Turn 2"),
        ("S", 70.0, [bumps(4, 4), whoops(52, 6)], "Rhythm and whoops"),
        ("T", 180, 12.0, "Turn 3"),
        ("S", 70.0, [step_up(14)], "Step-up"),
        ("T", 90, 10.0, "Turn 4"),
        ("S", 48.0, [double(10, face=6, h=2.2, gap=12, land_h=2.0, land=8)], "Big double"),
        ("T", 90, 10.0, "Turn 5"),
    ])

_BIGN = dict(r_knuckle=6.0, r_out=42.0)   # big-jump landings (same as the generator's)

NATIONAL = dict(   # the fixed layout, SPEC 17 scale: same corners and jumps as the original 1.9 km layout, ~2.1x
    name="Pitwall National", outdoor=True, straight_w=16.0, turn_w=21.0, berm_w=4.5, berm_bank=25,
    funnel=(42.0, 200.0),   # start straight: 42 m wide at the gate, down to the track width 200 m on
    # hills over the whole lap: (centre s as a fraction of the lap, half-width m, height m)
    hills=[(0.15, 130, 8.0), (0.30, 110, 13.0), (0.52, 150, 10.0), (0.70, 130, -5.0), (0.90, 120, 14.0)],
    segments=[   # clockwise
        ("S", 440.0, [tabletop(310, None, h=2.2, top=22, theta=23, phi=18, **_BIGN)], "Start straight"),
        ("T", 180, 28.0, "Turn 1"),
        ("S", 260.0, [double(85, None, h=3.2, gap=26, land_h=3.0, theta=25, phi=20, kind="double", **_BIGN)],
         "Back straight double"),
        ("T", -90, 60.0, "Sweeper"),
        ("S", 300.0, [step_up(95, None, h=2.4, gap=10, top_h=3.5, top=20, down=18, theta=27, r_edge=2.5, r_roll=10.0)],
         "Step-up hill"),
        ("T", -90, 18.0, "Turn 3"),
        ("S", None, [triple(90, h=3.5, gap=31, land_h=3.3, theta=24, phi=20, **_BIGN),
                     whoops(250, 20, h=0.6, spacing=4.0), roller(400, n=2, h=0.65, length=30)],
         "Triple and whoops"),
        ("T", -90, 32.0, "Turn 4"),
        ("S", 680.0, [bumps(45, 6, h=1.6, width=12, spacing=17, theta=25, r_out=8.0),
                      tabletop(270, None, h=2.6, top=26, theta=23, phi=19, **_BIGN),
                      double(470, None, h=3.0, gap=23, land_h=2.8, theta=26, phi=20, kind="double", **_BIGN)],
         "Rhythm lane"),
        ("T", -90, 20.0, "Turn 5"),
        ("S", 300.0, [double(85, None, h=2.8, gap=21, land_h=2.6, theta=25, phi=19, kind="double", **_BIGN)],
         "Downhill double"),
        ("T", 40, 55.0, "Esses"),
        ("T", -40, 55.0, "Esses"),
        ("S", 340.0, [tabletop(60, None, h=2.8, top=28, theta=23, phi=19, **_BIGN),
                      double(200, None, h=3.2, gap=26, land_h=3.0, theta=25, phi=20, kind="double", **_BIGN)],
         "Finish straight"),
        ("T", -90, 35.0, "Turn 7"),
        ("S", None, [], "Hill climb"),
        ("T", -90, 45.0, "Turn 8"),
    ])


def _solve(segments):
    """Fill the two straights of length None so the loop closes (heading must already sum to 360)."""
    h, known, unk = 0.0, np.zeros(2), []
    for sg in segments:
        if sg[0] == "S":
            if sg[1] is None:
                unk.append(np.array([math.cos(h), math.sin(h)]))
            else:
                known += sg[1] * np.array([math.cos(h), math.sin(h)])
        else:
            a, r = math.radians(sg[1]), sg[2]
            k = math.copysign(1 / r, a)
            h2 = h + a
            known += np.array([(math.sin(h2) - math.sin(h)) / k, -(math.cos(h2) - math.cos(h)) / k])
            h = h2
    if not unk:
        return segments
    lengths = np.linalg.solve(np.column_stack(unk), -known)
    if (lengths < 20).any():
        raise ValueError("layout does not close with sensible straights: %s" % lengths)
    it = iter(lengths)
    return [(sg[0], float(next(it))) + tuple(sg[2:]) if sg[0] == "S" and sg[1] is None else sg for sg in segments]


def _old_feature(pts):
    """A feature given the old way, as (offset, height) points joined by straight lines."""
    xs = np.array([q[0] for q in pts], float); hs = np.array([q[1] for q in pts], float)
    return dict(kind="custom", x=xs, z=hs, lips=[])


class Track:
    def __init__(self, spec=STADIUM):
        self.spec = spec
        self.name, self.outdoor = spec["name"], spec["outdoor"]
        self.seed = spec.get("seed")
        self.berm_w, self.berm_bank = spec["berm_w"], math.radians(spec["berm_bank"])
        segs = []
        for seg in _solve(spec["segments"]):
            opts = seg[4] if len(seg) > 4 and isinstance(seg[4], dict) else {}
            if seg[0] == "S":
                segs.append(dict(kind="S", length=seg[1], features=seg[2], label=seg[3], opts=opts))
            else:
                ang, r = math.radians(seg[1]), seg[2]
                segs.append(dict(kind="T", length=abs(ang) * r, kappa=math.copysign(1 / r, ang), label=seg[3],
                                 opts=opts, angle=seg[1], radius=r))
        self.length = sum(sg["length"] for sg in segs)
        n = int(round(self.length / STEP))
        self.n = n
        s = np.arange(n) * STEP
        self.s = s
        z = np.zeros(n); kappa = np.zeros(n); width = np.full(n, float(spec["straight_w"])); seg_id = np.zeros(n, int)
        bank = np.zeros(n)
        x = np.zeros(n); y = np.zeros(n); hd = np.zeros(n)
        self.sections, self.features = [], []
        start, px, py, ph = 0.0, 0.0, 0.0, 0.0
        for i, sg in enumerate(segs):
            a, b = int(round(start / STEP)), int(round((start + sg["length"]) / STEP))
            idx = np.arange(a, min(b, n))
            local = s[idx] - start
            seg_id[idx] = i
            sec = dict(label=sg["label"], start=start, end=start + sg["length"], kind=sg["kind"])
            if sg["kind"] == "S":
                for f in sg["features"]:
                    f = f if isinstance(f, dict) else _old_feature(f)
                    if f["lips"]:      # put the (first) lip exactly on a sample point
                        f = _shift(f, round((start + f["lips"][0]) / STEP) * STEP - (start + f["lips"][0]))
                    z[idx] = np.maximum(z[idx], np.interp(local, f["x"], f["z"], left=0, right=0))
                    info = dict(start=start + float(f["x"][0]), end=start + float(f["x"][-1]), peak=float(f["z"].max()),
                                kind=f["kind"], lips=[round(start + l, 2) for l in f["lips"]], section=sg["label"])
                    for key in ("h", "gap", "n", "top_h"):
                        if key in f:
                            info[key] = int(f[key]) if key == "n" else round(float(f[key]), 2)
                    self.features.append(info)
                x[idx] = px + np.cos(ph) * local; y[idx] = py + np.sin(ph) * local; hd[idx] = ph
                px, py = px + math.cos(ph) * sg["length"], py + math.sin(ph) * sg["length"]
            else:
                k = sg["kappa"]
                kappa[idx] = k
                width[idx] = sg["opts"].get("width", spec["turn_w"])
                bdeg = sg["opts"].get("bank", spec["berm_bank"])
                bank[idx] = math.radians(bdeg)
                sec.update(angle=sg["angle"], radius=sg["radius"], bank=bdeg, style=sg["opts"].get("style", ""))
                r = 1 / k
                th = ph + local * k
                x[idx] = px + r * (np.sin(th) - math.sin(ph)); y[idx] = py - r * (np.cos(th) - math.cos(ph)); hd[idx] = th
                ph2 = ph + sg["length"] * k
                px, py = px + r * (math.sin(ph2) - math.sin(ph)), py - r * (math.cos(ph2) - math.cos(ph))
                ph = ph2
            self.sections.append(sec)
            start += sg["length"]
        self.closure_error = math.hypot(px, py)
        # hills: smooth rises and dips over the whole lap (jumps sit on top of them)
        self.z_hills = np.zeros(n)
        for c, w, h in spec["hills"]:
            ds = (s - c * self.length + self.length / 2) % self.length - self.length / 2
            self.z_hills += h * np.exp(-0.5 * (ds / (w / 2)) ** 2)
        z += self.z_hills
        # blend the width between straights and turns so the edges don't step
        taper = 20.0
        kern = np.ones(int(taper / STEP)) / int(taper / STEP)
        width = np.convolve(np.concatenate([width[-len(kern):], width, width[:len(kern)]]), kern, "same")[len(kern):-len(kern)]
        if spec["funnel"]:   # the start straight: wide enough for the whole gate, funnelling into the track
            w0, fl = spec["funnel"][:2]
            m = s < fl
            width[m] = np.maximum(width[m], w0 + (width[m] - w0) * (s[m] / fl) ** 1.5)
            tl = 12.0                        # the finish straight opens up into the gate area over its last metres
            tail = s > self.length - tl
            u = (s[tail] - (self.length - tl)) / tl
            width[tail] = np.maximum(width[tail], w0 * u + width[tail] * (1 - u))
        self.z, self.kappa, self.width, self.seg_id = z, kappa, width, seg_id
        # per-sample bank of each turn's berm (rad, unsigned): bowl berms steeper, off-cambers flat (moto.Course and
        # bank(), which feeds the bots' "berm", both use it)
        self.bank_s = bank
        self.slope = np.gradient(z, STEP)
        self.x, self.y, self.heading = x, y, hd
        # start pad (gate area, no features) and the mechanics area off the right of the start straight
        self.start_pad = START_PAD
        self.finish_s = 0.0
        hw_box = float(width[int(PIT_LANE["box"] / STEP) % n]) / 2
        self.pit_lane = dict(PIT_LANE, offset=round(hw_box + 3.5, 2))
        # wear: ruts (m deep) and braking bumps (0..1) on a 1 m x NL grid
        self.wn = int(math.ceil(self.length))
        self.rut = np.zeros((self.wn, NL), np.float32)
        self.bump = np.zeros((self.wn, NL), np.float32)

    # -------------------------------------------------------------- lookups (s wraps around the lap)
    def _i(self, s):
        return int((s % self.length) / STEP) % self.n

    def height(self, s):
        f = (s % self.length) / STEP
        i = int(f) % self.n
        j = (i + 1) % self.n
        u = f - int(f)
        return self.z[i] * (1 - u) + self.z[j] * u

    def slope_at(self, s):
        """Slope of the piece of surface the point is on (not smoothed: lips stay sharp)."""
        i = self._i(s)
        j = (i + 1) % self.n
        return (self.z[j] - self.z[i]) / STEP

    def curvature(self, s):
        return self.kappa[self._i(s)]

    def half_width(self, s):
        return self.width[self._i(s)] / 2

    def bank(self, s, d):
        """Bank angle under the rider: the outer berm band of a turn is banked toward the inside."""
        i = self._i(s)
        k = self.kappa[i]
        if k == 0:
            return 0.0
        hw = self.half_width(s)
        outside = -math.copysign(1, k)            # left turn: the berm is on the right (d < 0)
        if d * outside > hw - self.berm_w:
            return float(self.bank_s[i]) * math.copysign(1, k)  # this turn's own bank, signed like a lean into the turn
        return 0.0

    def xy(self, s, d):
        i = self._i(s)
        h = self.heading[i]
        return self.x[i] - math.sin(h) * d, self.y[i] + math.cos(h) * d

    def section(self, s):
        return self.sections[self.seg_id[self._i(s)]]["label"]

    # -------------------------------------------------------------- wear
    def wbin(self, s, d):
        """(row, bin) of the wear grid under (s, d)."""
        hw = self.half_width(s)
        b = int(round((max(-1.0, min(1.0, d / hw)) + 1) / 2 * (NL - 1)))
        return int(s % self.length) % self.wn, b

    def wear_at(self, s, d):
        r, b = self.wbin(s, d)
        return float(self.rut[r, b]), float(self.bump[r, b])

    def carve(self, s, d, rut=0.0, bump=0.0):
        """A bike passes: dig the rut / raise the bumps under it (and a little either side)."""
        r, b = self.wbin(s, d)
        for db, w in ((-1, 0.35), (0, 1.0), (1, 0.35)):
            bb = b + db
            if 0 <= bb < NL:
                if rut:
                    self.rut[r, bb] = min(0.38, self.rut[r, bb] + rut * w)
                if bump:
                    self.bump[r, bb] = min(1.0, self.bump[r, bb] + bump * w)

    def groom(self, keep_ruts=0.85, keep_bumps=0.6):
        """The track crew between motos: knocks the bumps down, the ruts mostly stay."""
        self.rut *= keep_ruts
        self.bump *= keep_bumps

    def geometry(self, every=1.0):
        """For the viewer: centreline, width, height and section labels."""
        k = max(1, int(every / STEP))
        return dict(name=self.name, outdoor=self.outdoor, length=self.length, step=STEP * k, seed=self.seed,
                    x=np.round(self.x[::k], 2).tolist(), y=np.round(self.y[::k], 2).tolist(),
                    z=np.round(self.z[::k], 2).tolist(), heading=np.round(self.heading[::k], 4).tolist(),
                    width=np.round(self.width[::k], 2).tolist(), kappa=np.round(self.kappa[::k], 4).tolist(),
                    bank=np.round(self.bank_s[::k], 4).tolist(),
                    sections=self.sections, features=self.features, berm_width=self.berm_w, berm_bank=self.berm_bank,
                    wear_bins=NL, wear_rows=self.wn, pit_lane=dict(self.pit_lane), start_pad=list(self.start_pad),
                    finish_s=self.finish_s)

    def describe(self):
        """Plain-text lines: the layout, section by section, with its features (for logs)."""
        nt = sum(1 for sc in self.sections if sc["kind"] == "T")
        out = ["%s%s: %.0f m, %d turns, %d features, climb %.1f m" % (
            self.name, "" if self.seed is None else " (seed %s)" % self.seed, self.length, nt, len(self.features),
            float(np.clip(np.diff(self.z), 0, None).sum()))]
        for sc in self.sections:
            if sc["kind"] == "T":
                extra = "%s %3.0f deg R %4.1f m bank %2.0f" % ("left " if sc["angle"] > 0 else "right", abs(sc["angle"]),
                                                              sc["radius"], sc["bank"])
            else:
                fs = [f for f in self.features if sc["start"] <= f["start"] < sc["end"]]
                extra = ", ".join("%s at %.0f (%.1f m%s)" % (f["kind"], f["start"] - sc["start"], f["peak"],
                                                             ", gap %.0f m" % f["gap"] if "gap" in f else "")
                                  for f in fs) or "-"
            out.append("  %6.0f-%6.0f  %-26s %s" % (sc["start"], sc["end"], sc["label"], extra))
        return out


# ---------------------------------------------------------------- generated outdoor nationals
NAME_A = ["Red", "Pine", "Iron", "Copper", "Dust", "Stone", "Thunder", "Cedar", "Mesa", "Black", "Wolf", "Sand",
          "Eagle", "Fox", "Granite", "Clay", "Hawk", "Silver", "Ridge", "Coyote"]
NAME_B = ["Valley", "Hollow", "Ridge", "Creek", "Hills", "Canyon", "Flats", "Bluff", "Run", "Park", "Mountain",
          "Springs", "Point", "Farms", "Basin"]

# turn kinds: (min deg, max deg, min radius, max radius). SPEC 17: radii mostly 25-80 m, a couple of 15-20 m hairpins
_TURNS = {"hairpin": (160, 180, 15.0, 20.0), "tight": (75, 125, 25.0, 38.0),
          "sweeper": (45, 100, 40.0, 80.0), "kink": (25, 45, 55.0, 85.0)}
HAIRPIN_R = 22.0        # turns tighter than this count as hairpins (1-2 per lap)
# per feature kind: (run-up from the turn exit, run-out before the next turn, gap after it before another feature)
_ROOM = {"triple": (85, 45, 40), "double": (70, 40, 34), "tabletop": (60, 40, 30), "step_up": (75, 40, 30),
         "step_down": (55, 45, 32), "rhythm": (45, 35, 26), "whoops": (35, 30, 22), "roller": (25, 25, 18),
         "rough": (12, 25, 16)}
_WORDS = {"triple": "triple", "double": "double", "tabletop": "tabletop", "step_up": "step-up", "step_down": "step-down",
          "rhythm": "rhythm lane", "whoops": "whoops", "roller": "rollers", "rough": "sand chop"}
_BIG = dict(r_knuckle=6.0, r_out=42.0)   # big-jump landings: rounder knuckle, long run-out for 20-30 m/s


def _rand_feature(kind, rng, at=0.0):
    """One feature sized for 20-30 m/s approaches (SPEC 17)."""
    u = rng.uniform
    if kind == "triple":
        h = u(3.0, 3.8)
        return triple(at, h=h, gap=u(25, 35), land_h=h - u(0.1, 0.4), theta=u(22, 27), phi=u(18, 22), **_BIG)
    if kind == "double":
        h = u(2.5, 3.3)
        return double(at, None, h=h, gap=u(18, 28), land_h=h - u(0.1, 0.4), theta=u(23, 28), phi=u(17, 22), kind="double", **_BIG)
    if kind == "tabletop":
        return tabletop(at, None, h=u(2.0, 3.0), top=u(20, 30), theta=u(21, 26), phi=u(16, 21), **_BIG)
    if kind == "step_up":
        h = u(2.0, 2.6)
        return step_up(at, None, h=h, gap=u(9, 12), top_h=h + u(0.8, 1.3), top=u(16, 24), down=u(16, 22),
                       theta=u(25, 29), r_edge=2.5, r_roll=10.0)
    if kind == "step_down":
        return step_down(at, H=u(3.0, 4.0), deck=u(6, 10), kick=u(0.4, 0.6), phi=u(15, 18), theta=u(12, 16),
                         r_ramp=55.0, r_out=42.0)
    if kind == "rhythm":
        n = int(rng.integers(4, 8))
        h = u(1.3, 1.8)
        return bumps(at, n, h=h, width=u(11.0, 13.0), spacing=u(15.0, 19.0), theta=u(22, 27),
                     heights=[h * u(0.9, 1.1) for _ in range(n)], r_out=8.0)
    if kind == "whoops":
        n = int(rng.integers(16, 27))
        h = u(0.48, 0.62)       # keep peaks < 0.7 m: moto.Course treats lower features as whoops (soaked)
        return whoops(at, n, h=h, spacing=u(3.6, 4.6), heights=[min(0.68, h * u(0.85, 1.12)) for _ in range(n)])
    if kind == "roller":
        return roller(at, n=int(rng.integers(2, 4)), h=u(0.58, 0.68), length=u(26, 34))
    if kind == "rough":
        return rough(at, length=u(45, 85), amp=u(0.15, 0.22), seed=int(rng.integers(1 << 30)))
    raise ValueError(kind)


def _shift(f, dx):
    g = dict(f)
    g["x"] = f["x"] + dx
    g["lips"] = [float(l + dx) for l in f["lips"]]
    return g


def _layout(rng):
    """Turn and straight sequence for a closed loop (two straights solved for closure). None if unlucky."""
    d = 1 if rng.random() < 0.5 else -1             # +1: counter-clockwise lap, mostly lefts
    a1 = float(rng.choice([90, 110, 135, 160, 180], p=[0.25, 0.15, 0.15, 0.15, 0.30]))
    turns = [(a1, rng.uniform(24, 32) if a1 >= 150 else rng.uniform(28, 40), "t1")]
    nt = int(rng.integers(9, 13))
    while len(turns) < nt:
        if rng.random() < 0.12:                      # esses: a left-right (or right-left) pair
            a = rng.uniform(30, 50) * (1 if rng.random() < 0.5 else -1)
            r = rng.uniform(42, 60)
            turns += [(a, r, "esses"), (-a, r, "esses2")]
            continue
        kind = rng.choice(list(_TURNS), p=[0.14, 0.38, 0.32, 0.16])
        lo, hi, rlo, rhi = _TURNS[kind]
        sgn = d if rng.random() < 0.74 else -d
        turns.append((sgn * rng.uniform(lo, hi), rng.uniform(rlo, rhi), kind))
    last = d * 360 - sum(t[0] for t in turns)
    if not 35 <= abs(last) <= 180:
        return None
    kind = "hairpin" if abs(last) >= 160 else "tight" if abs(last) >= 75 else "sweeper"
    lo, hi, rlo, rhi = _TURNS[kind]
    turns.append((last, rng.uniform(rlo, rhi), kind))
    if not 1 <= sum(1 for t in turns if t[1] < HAIRPIN_R) <= 2:    # a couple of hairpins, no more
        return None
    # straights: after each turn (the one after the last turn is the finish straight into the gate)
    L0 = rng.uniform(300, 450)
    segs = [["S", L0, "start"]]
    for j, (a, r, kind) in enumerate(turns):
        segs.append(["T", a, r, kind])
        if j == len(turns) - 1:
            segs.append(["S", rng.uniform(50, 90), "finish"])
        elif kind == "esses":
            segs.append(["S", rng.uniform(12, 30), "esses"])
        else:
            u = rng.random()
            segs.append(["S", rng.uniform(150, 220) if u < 0.3 else rng.uniform(220, 320) if u < 0.75
                         else rng.uniform(320, 400), "mid"])
    # pick two middle straights at a good angle to each other to absorb the closure
    h, heads = 0.0, []
    for i, sg in enumerate(segs):
        if sg[0] == "T":
            h += math.radians(sg[1])
        elif sg[2] == "mid":
            heads.append((i, h))
    pairs = [(p, q) for a_, (p, hp) in enumerate(heads) for (q, hq) in heads[a_ + 1:]
             if 0.6 < abs(math.sin(hp - hq))]
    if not pairs:
        return None
    p, q = pairs[int(rng.integers(len(pairs)))]
    segs[p][1] = segs[q][1] = None
    tup = [("S", sg[1], [], sg[2]) if sg[0] == "S" else ("T", sg[1], sg[2], sg[3]) for sg in segs]
    try:
        tup = _solve(tup)
    except (ValueError, np.linalg.LinAlgError):
        return None
    if any(sg[0] == "S" and sg[3] == "mid" and not 130 <= sg[1] <= 450 for sg in tup):
        return None
    # room to cross the track between turns: into a tight turn the other way the rider needs a long straight to
    # get from the outside of the last exit to the outside of the next entry (and to brake from top speed)
    for i in range(2, len(tup) - 1):
        sg, ta, tb = tup[i], tup[i - 1], tup[i + 1]
        if sg[0] == "S" and ta[0] == "T" and tb[0] == "T" and sg[3] == "mid":
            if (ta[1] > 0) != (tb[1] > 0) and tb[2] < 45 and sg[1] < 170:
                return None
    return tup


def _centreline(tup, every=2.0):
    """Coarse centreline points (s, x, y, kind) of a layout, and its end-point error."""
    out, s0, px, py, ph = [], 0.0, 0.0, 0.0, 0.0
    for sg in tup:
        if sg[0] == "S":
            L = sg[1]
            for t in np.arange(0, L, every):
                out.append((s0 + t, px + math.cos(ph) * t, py + math.sin(ph) * t, 0))
            px, py = px + math.cos(ph) * L, py + math.sin(ph) * L
        else:
            a, r = math.radians(sg[1]), sg[2]
            k = math.copysign(1 / r, a)
            L = abs(a) * r
            for t in np.arange(0, L, every):
                th = ph + t * k
                out.append((s0 + t, px + (math.sin(th) - math.sin(ph)) / k, py - (math.cos(th) - math.cos(ph)) / k, 1))
            ph2 = ph + a
            px, py = px + (math.sin(ph2) - math.sin(ph)) / k, py - (math.cos(ph2) - math.cos(ph)) / k
            ph = ph2
        s0 += L
    return np.array(out), s0, math.hypot(px, py)


START_AREA = (PIT_LANE["exit"] + 15.0, 29.0)   # start straight up to here: funnel + mechanics area, half width 29 m


def _clear(pts, length, straight_w, turn_w, margin=8.0, near=150.0):
    """No two bits of track (more than `near` m apart along the lap) closer than their half widths + margin. The
    start straight counts its funnel and the mechanics area on its right, the finish its widening into the gate."""
    s, x, y, kind = pts[:, 0], pts[:, 1], pts[:, 2], pts[:, 3]
    hw = np.where(kind > 0, turn_w / 2, straight_w / 2)
    hw = np.where(s < START_AREA[0], np.maximum(hw, START_AREA[1]), hw)
    hw = np.where(s > length - 15, np.maximum(hw, 21.0), hw)
    x32, y32 = x.astype(np.float32), y.astype(np.float32)
    D = np.hypot(x32[:, None] - x32[None, :], y32[:, None] - y32[None, :])
    sep = np.abs(s[:, None] - s[None, :]).astype(np.float32)
    sep = np.minimum(sep, length - sep)
    need = (hw[:, None] + hw[None, :] + margin).astype(np.float32)
    return not ((sep > near) & (D < need)).any()


def generate(seed, max_tries=40000):
    """A seeded outdoor national (SPEC 16-17): a closed loop of 3.5-5 km with a 300-450 m start straight (gate at
    s = 0, flat start pad, mechanics area on the right from 30 to 260 m, Turn 1 a left), turns of mostly 25-80 m
    with one or two 15-20 m hairpins, long sweepers and 150-400 m straights, big triples (25-35 m), doubles,
    tabletops with 20-30 m decks, a step-up or step-down, a rhythm lane, long whoops, sandy chop and big hills.
    Returns a Track spec."""
    seed = int(seed)
    rng = np.random.default_rng(seed)
    straight_w, turn_w = float(rng.uniform(14.0, 17.5)), float(rng.uniform(18.5, 22.0))
    for _ in range(max_tries):
        tup = _layout(rng)
        if tup is None:
            continue
        L_est = sum(sg[1] if sg[0] == "S" else abs(math.radians(sg[1])) * sg[2] for sg in tup)
        if not 3500 <= L_est <= 5000:
            continue
        pts, length, err = _centreline(tup, every=3.0)
        if err > 1e-6:
            continue
        if not _clear(pts, length, straight_w, turn_w):
            continue
        break
    else:
        raise RuntimeError("no layout found for seed %d" % seed)
    # ---- where everything sits along the lap
    starts, s0 = [], 0.0
    for sg in tup:
        L = sg[1] if sg[0] == "S" else abs(math.radians(sg[1])) * sg[2]
        starts.append((s0, L))
        s0 += L
    # ---- hills: one big hill (a long climb and a steep drop), a valley, a few medium rises; start area flat
    sgrid = np.arange(0, length, 1.0)

    def field(hl):
        z = np.zeros_like(sgrid)
        for c, hw_, h in hl:
            ds = (sgrid - c + length / 2) % length - length / 2
            z += h * np.exp(-0.5 * (ds / (hw_ / 2)) ** 2)
        return z
    flat_to = min(tup[0][1], START_AREA[0] + 40)
    for _ in range(800):
        hl = [(rng.uniform(flat_to + 250, length - 300), rng.uniform(110, 160), rng.uniform(13.0, 18.0)),
              (rng.uniform(flat_to + 150, length - 250), rng.uniform(110, 170), -rng.uniform(4.0, 7.0))]
        for _k in range(int(rng.integers(3, 6))):
            hl.append((rng.uniform(flat_to + 150, length - 250), rng.uniform(80, 140), rng.uniform(4.0, 9.0)))
        z = field(hl)
        sl = np.gradient(z)
        start_area = (sgrid < flat_to) | (sgrid > length - 60)
        steep_turn = any(np.abs(sl[int(max(0, a0 - 25)):int(a0 + L0) + 1]).max() > 0.14
                         for sg_, (a0, L0) in zip(tup, starts) if sg_[0] == "T" and sg_[2] < 45)
        if np.abs(z[start_area]).max() < 0.35 and np.abs(sl[start_area]).max() < 0.02 and np.abs(sl).max() < 0.24 \
                and z.max() - z.min() > 14.0 and not steep_turn:
            break
    hz = lambda a: float(np.interp(a % length, sgrid, z))
    # ---- turns: style, width, bank; and labels
    segs = []
    tn = 0
    for j, (sg, (a, L)) in enumerate(zip(tup, starts)):
        if sg[0] == "T":
            tn += 1
            ang, r, kind = sg[1], sg[2], sg[3]
            opts, label = dict(width=turn_w, bank=25.0), "Turn %d" % tn
            if kind.startswith("esses"):
                label = "Esses"
                opts["style"] = "esses"
            elif tn == 1:
                opts["style"] = "turn1"
                opts["width"] = turn_w + 2.0
            else:
                slope_here = (hz(a + L) - hz(a)) / L
                u = rng.random()
                if kind in ("tight", "hairpin") and u < 0.3:
                    opts.update(style="bowl berm", bank=35.0, width=turn_w)
                elif kind != "hairpin" and (u > 0.75 or abs(slope_here) > 0.08):
                    opts.update(style="off-camber", bank=8.0)
                else:
                    opts["style"] = {"hairpin": "hairpin", "sweeper": "sweeper", "kink": "kink"}.get(kind, "")
                if r >= 55 and opts.get("style") != "off-camber":
                    opts["width"] = turn_w - 1.5          # fast sweepers: a little narrower than the slow corners
                if opts["style"]:
                    label += " " + opts["style"]
            segs.append(("T", ang, r, label, opts))
        else:
            nxt = tup[j + 1][2] if j + 1 < len(tup) else 99.0      # radius of the turn at the end of it
            segs.append(["S", sg[1], [], sg[3], a, nxt])
    # ---- features: the must-haves first, on the straights that fit them best, then fill
    mids = [sg for sg in segs if sg[0] == "S" and sg[3] == "mid"]
    room = {id(sg): [] for sg in mids}           # placed (start, end, kind, feature)

    def slope_of(sg, a, b):
        return (hz(sg[4] + b) - hz(sg[4] + a)) / max(1.0, b - a)

    def try_place(sg, kind, f=None):
        pl = room[id(sg)]
        f = f or _rand_feature(kind, rng)
        flen = f["x"][-1] - f["x"][0]
        up, out, _gap = _ROOM[kind]
        at = up if not pl else max(up, pl[-1][1] + max(_gap, _ROOM[pl[-1][2]][2]))
        if kind in ("triple", "double", "tabletop", "step_up", "step_down"):
            # landing fast: room to brake for the turn at the end (more for a tight one, or downhill)
            out += 45 if sg[5] < HAIRPIN_R else 30 if sg[5] < 35 else 15 if sg[5] < 50 else 0
            out += 15 if slope_of(sg, at + flen, sg[1]) < -0.05 else 0
        if at + flen > sg[1] - out:
            return False
        hs = slope_of(sg, at, at + flen)
        if kind in ("triple", "double", "tabletop") and abs(hs) > 0.12:
            return False
        if kind == "step_down" and hs > 0.03:
            return False
        if kind == "step_up" and hs < -0.08:
            return False
        if kind in ("triple", "double", "tabletop", "step_down"):   # the landing must still point downhill
            land = f["x"][-1] - f["x"][0] - 10.0
            if slope_of(sg, at + land - 10, at + land) > 0.18:
                return False
        pl.append((at, at + flen, kind, _shift(f, at - f["x"][0])))
        return True

    must = ["triple", "rhythm", "whoops", "step_up" if rng.random() < 0.6 else "step_down", "double", "tabletop",
            "triple" if rng.random() < 0.5 else "double"]
    for kind in must:
        order = sorted(mids, key=lambda sg: -sg[1] + rng.uniform(0, 120))
        if kind == "step_up":
            order.sort(key=lambda sg: -slope_of(sg, 0, sg[1]))
        if kind == "step_down":
            order.sort(key=lambda sg: slope_of(sg, 0, sg[1]))
        if kind == "triple":
            order = [sg for sg in order if abs(slope_of(sg, 0, sg[1])) < 0.1] + order
        for sg in order:
            if try_place(sg, kind):
                break
    pool = ["double", "tabletop", "double", "roller", "rough", "tabletop", "rhythm", "whoops", "triple", "step_up"]
    count = {k: sum(1 for sg in mids for p in room[id(sg)] if p[2] == k) for k in _ROOM}
    caps = dict(rough=1, whoops=2, triple=3, step_up=1, step_down=1, rhythm=2, roller=2)
    for sg in sorted(mids, key=lambda _sg: rng.random()):
        for _try in range(5):
            if len(room[id(sg)]) >= 4:
                break
            kind = pool[int(rng.integers(len(pool)))]
            if count[kind] >= caps.get(kind, 9):
                continue
            if try_place(sg, kind):
                count[kind] += 1
    # the start straight: maybe a tabletop or rollers well past the mechanics area, with room to brake for Turn 1
    st = segs[0]
    start_feats = []
    if rng.random() < 0.55:
        kind = "tabletop" if rng.random() < 0.6 else "roller"
        f = _rand_feature(kind, rng)
        flen = f["x"][-1] - f["x"][0]
        at = max(START_AREA[0] + 30, st[1] - 90.0 - flen)
        if at + flen <= st[1] - 80:
            start_feats.append(_shift(f, at - f["x"][0]))
    # ---- straight labels
    used = {}
    out = []
    for sg in segs:
        if sg[0] == "T":
            out.append(sg)
            continue
        kind_s = sg[3]
        if kind_s == "start":
            out.append(("S", sg[1], start_feats, "Start straight"))
            continue
        if kind_s == "finish":
            out.append(("S", sg[1], [], "Finish line"))
            continue
        if kind_s == "esses":
            out.append(("S", sg[1], [], "Esses"))
            continue
        pl = room[id(sg)]
        rise = hz(sg[4] + sg[1]) - hz(sg[4])
        words = []
        for p in pl:
            w = _WORDS[p[2]]
            if w not in words:
                words.append(w)
        pre = "Uphill " if rise > 3.0 else "Downhill " if rise < -3.0 else ""
        if words:
            label = pre + " and ".join(words[:2])
        else:
            label = "Hill climb" if rise > 3.0 else "Downhill run" if rise < -3.0 else "Back straight"
        label = label[0].upper() + label[1:]
        used[label] = used.get(label, 0) + 1
        if used[label] > 1:
            label += " %d" % used[label]
        out.append(("S", sg[1], [p[3] for p in pl], label))
    name = "%s %s National" % (NAME_A[int(rng.integers(len(NAME_A)))], NAME_B[int(rng.integers(len(NAME_B)))])
    return dict(name=name, seed=seed, outdoor=True, straight_w=round(straight_w, 2), turn_w=round(turn_w, 2),
                berm_w=4.5, berm_bank=25, funnel=(42.0, 200.0),
                hills=[(c / length, w, h) for c, w, h in hl], segments=out)


def make_track(which="national"):
    """'national' (the fixed layout), 'stadium', or an integer seed (a generated outdoor national)."""
    if isinstance(which, str):
        w = which.strip().lower()
        if w in ("national", "pitwall"):
            return Track(NATIONAL)
        if w == "stadium":
            return Track(STADIUM)
        which = int(w)
    return Track(generate(int(which)))
