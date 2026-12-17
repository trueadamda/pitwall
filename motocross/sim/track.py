"""Tracks: a stadium supercross layout, the fixed outdoor national, and seeded generated outdoor nationals.

The sim works in track coordinates: s = distance along the centreline, d = sideways offset (+ = left of travel).
Everything static is sampled every STEP metres into numpy arrays. The track also wears: every bike carves ruts
in the turns and braking bumps where riders brake hard, on a grid of 1 m along the track x NL bins across it.

    Track(NATIONAL)              the fixed layout
    Track(generate(7))           a generated outdoor national (closed loop, 2.5-4 km, 7-10 m straights, 9-13 m turns)
    make_track("national" | 7)   either, from a command-line style argument

SPEC 21-22 shape: the loop's s = 0 is the FINISH LINE on a long straight (the mechanics area is alongside it, on the
right). The gate is not on the loop: it sits at the far end of a separate start straight, `Track.spur`, that runs
150-260 m and merges into the loop at a shallow angle on the outside of the approach to Turn 1 (Turn 1 is always a
right-hander, so the spur is on the left and the pits on the right). Turns have tall berms (`bank_s`, `berm_h_s`).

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
# SPEC 9 / 21: the mechanics area off the right of the loop's finish straight (loop metres from the finish line; the
# lane offset is added per track). track.pit_lane is authoritative.
PIT_LANE = dict(entry=20.0, box=90.0, exit=160.0, side="right")
START_PAD = (0.0, 12.0)    # the flat start pad: the first 12 m of the SPUR (spur metres, 0 = the gate)
BERM_H_MAX = 2.5           # tallest berm lip above the track surface (m)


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

NATIONAL = dict(   # the fixed layout: the same corners and jumps as ever, on real-motocross widths (SPEC 22)
    name="Pitwall National", outdoor=True, straight_w=8.5, turn_w=11.5, berm_w=4.0, berm_bank=45, funnel=None,
    # the gate sits at the end of a 230 m start straight that merges into the loop 80 m before Turn 1 (on the left;
    # Turn 1 is a right-hander); the pits are on the right of the finish straight
    spur=dict(length=230.0, merge_s=370.0, angle=15.0, radius=320.0, w0=36.0),
    # hills over the whole lap: (centre s as a fraction of the lap, half-width m, height m)
    hills=[(0.15, 130, 8.0), (0.30, 110, 13.0), (0.52, 150, 10.0), (0.70, 130, -5.0), (0.90, 120, 14.0)],
    segments=[   # Turn 1 is a right hairpin, most of the rest are lefts; the lap line is at s = 0, 60 m into the straight that Turn 8 feeds
        ("S", 450.0, [tabletop(185, None, h=2.2, top=22, theta=23, phi=18, **_BIGN)], "Finish straight"),
        ("T", -180, 26.0, "Turn 1 hairpin", dict(bank=50.0, style="hairpin", width=13.0)),
        ("S", 260.0, [double(85, None, h=3.2, gap=26, land_h=3.0, theta=25, phi=20, kind="double", **_BIGN)],
         "Back straight double"),
        ("T", 90, 60.0, "Sweeper", dict(bank=38.0, style="sweeper")),
        ("S", 300.0, [step_up(95, None, h=2.4, gap=10, top_h=3.5, top=20, down=18, theta=27, r_edge=2.5, r_roll=10.0)],
         "Step-up hill"),
        ("T", 90, 18.0, "Turn 3 bowl berm", dict(bank=58.0, style="bowl berm", width=13.0)),
        ("S", None, [triple(90, h=3.5, gap=31, land_h=3.3, theta=24, phi=20, **_BIGN),
                     whoops(250, 20, h=0.6, spacing=4.0), roller(400, n=2, h=0.65, length=30)],
         "Triple and whoops"),
        ("T", 90, 32.0, "Turn 4", dict(bank=46.0)),
        ("S", 600.0, [bumps(45, 6, h=1.6, width=12, spacing=17, theta=25, r_out=8.0),
                      tabletop(270, None, h=2.6, top=26, theta=23, phi=19, **_BIGN),
                      double(470, None, h=3.0, gap=23, land_h=2.8, theta=26, phi=20, kind="double", **_BIGN)],
         "Rhythm lane"),
        ("T", 90, 20.0, "Turn 5", dict(bank=52.0, width=12.5)),
        ("S", 300.0, [double(85, None, h=2.8, gap=21, land_h=2.6, theta=25, phi=19, kind="double", **_BIGN)],
         "Downhill double"),
        ("T", -40, 55.0, "Esses", dict(bank=36.0, style="esses")),
        ("T", 40, 55.0, "Esses", dict(bank=36.0, style="esses")),
        ("S", 340.0, [tabletop(60, None, h=2.8, top=28, theta=23, phi=19, **_BIGN),
                      double(200, None, h=3.2, gap=26, land_h=3.0, theta=25, phi=20, kind="double", **_BIGN)],
         "Long straight"),
        ("T", 90, 35.0, "Turn 7", dict(bank=42.0)),
        ("S", None, [], "Hill climb"),
        ("T", 90, 45.0, "Turn 8", dict(bank=40.0)),
        ("S", 60.0, [], "Pre-finish"),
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


def berm_height(bank_deg, berm_w):
    """Lip height (m) above the track surface of a berm of this bank and band width: tall for steep banks, up to
    BERM_H_MAX; an off-camber (5-10 deg) is only a ripple."""
    return float(min(BERM_H_MAX, max(0.1, 0.5 * berm_w * math.tan(math.radians(min(bank_deg, 70.0))))))


def spur_arrays(M, h_m, side, length, angle_deg, radius, w0, w_merge, step=STEP):
    """The start straight's planar arrays, sampled every `step` from the gate (index 0) to the merge point M = (x, y)
    where it joins the loop with heading h_m. A straight run angled `angle_deg` toward the loop, then an arc of
    `radius` that bends it parallel to the loop exactly at M. side = +1: the spur lies on the left of the loop
    (+d), -1 on the right. Width narrows from w0 at the gate to w_merge at the merge."""
    a, R = math.radians(angle_deg), float(radius)
    straight = length - R * a
    n = int(round(length / step)) + 1
    t = np.minimum(np.arange(n) * step, length)
    hg = h_m - side * a
    on_arc = t > straight
    tau = np.where(on_arc, t - straight, 0.0)
    hd = hg + side * tau / R
    k = side / R
    x = np.where(on_arc, straight * math.cos(hg) + (np.sin(hd) - math.sin(hg)) / k, t * math.cos(hg))
    y = np.where(on_arc, straight * math.sin(hg) - (np.cos(hd) - math.cos(hg)) / k, t * math.sin(hg))
    x += M[0] - x[-1]
    y += M[1] - y[-1]
    kappa = np.where(on_arc, k, 0.0)
    u = t / length
    width = w_merge + (w0 - w_merge) * (1 - u) ** 2.0
    return dict(x=x, y=y, heading=hd, kappa=kappa, width=width)


class Track:
    def __init__(self, spec=STADIUM):
        self.spec = spec
        self.name, self.outdoor = spec["name"], spec["outdoor"]
        self.seed = spec.get("seed")
        self.berm_w, self.berm_bank = spec["berm_w"], math.radians(spec["berm_bank"])
        self.berm_h_default = None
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
        berm_h = np.zeros(n)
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
                if "width" in sg["opts"]:
                    width[idx] = sg["opts"]["width"]
                    sec["width"] = sg["opts"]["width"]
                x[idx] = px + np.cos(ph) * local; y[idx] = py + np.sin(ph) * local; hd[idx] = ph
                px, py = px + math.cos(ph) * sg["length"], py + math.sin(ph) * sg["length"]
            else:
                k = sg["kappa"]
                kappa[idx] = k
                width[idx] = sg["opts"].get("width", spec["turn_w"])
                bdeg = sg["opts"].get("bank", spec["berm_bank"])
                bank[idx] = math.radians(bdeg)
                bh = sg["opts"].get("berm_h", berm_height(bdeg, spec["berm_w"]))
                berm_h[idx] = bh
                sec.update(angle=sg["angle"], radius=sg["radius"], bank=bdeg, berm_h=round(float(bh), 2),
                           style=sg["opts"].get("style", ""))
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
        self.berm_h_s = berm_h      # lip height above the track surface at the outside edge of the berm (m), per sample
        self.slope = np.gradient(z, STEP)
        self.x, self.y, self.heading = x, y, hd
        # the start straight (spur): the gate end to a merge point on the loop; start_pad = its first 12 m
        self.start_pad = START_PAD
        self.finish_s = 0.0
        self.spur = self._build_spur(spec["spur"]) if spec.get("spur") else None
        # the mechanics area alongside the finish straight (s from the finish line)
        hw_box = float(width[int(PIT_LANE["box"] / STEP) % n]) / 2
        self.pit_lane = dict(PIT_LANE, offset=round(hw_box + 3.5, 2))
        # wear: ruts (m deep) and braking bumps (0..1) on a 1 m x NL grid
        self.wn = int(math.ceil(self.length))
        self.rut = np.zeros((self.wn, NL), np.float32)
        self.bump = np.zeros((self.wn, NL), np.float32)

    def _build_spur(self, sp):
        """The start straight (SPEC 21) from the spec: length / merge_s / angle (deg) / radius (m) / w0 (gate width, m).
        The merge is on the outside of the first turn after merge_s."""
        Ls = round(float(sp["length"]) / STEP) * STEP
        ms = round(float(sp["merge_s"]) / STEP) * STEP
        im = int(round(ms / STEP)) % self.n
        nxt = next((sc for sc in self.sections if sc["kind"] == "T" and sc["start"] >= ms - 1e-6), None)
        side = sp.get("side") or (-math.copysign(1.0, nxt["angle"]) if nxt else 1.0)
        arr = spur_arrays((self.x[im], self.y[im]), float(self.heading[im]), side, Ls, sp["angle"], sp["radius"],
                          float(sp["w0"]), float(self.width[im]))
        n = len(arr["x"])
        xs = np.arange(n) * STEP
        zm = float(self.z[im])
        u = np.clip((xs - (Ls - 50.0)) / 50.0, 0.0, 1.0)
        z = zm * u * u * (3 - 2 * u)               # flat from the gate, easing onto the loop's height at the merge
        z[xs <= START_PAD[1]] = 0.0
        out = dict(length=float(Ls), merge_s=float(ms), side=int(side), angle=float(sp["angle"]),
                   radius=float(sp["radius"]), gate_width=float(sp["w0"]), z=z, **arr)
        return {k: (v if isinstance(v, (int, float)) else np.asarray(v)) for k, v in out.items()}

    # -------------------------------------------------------------- the spur (start straight), x = metres from the gate
    def spur_height(self, x):
        sp = self.spur
        return float(np.interp(x, np.arange(len(sp["z"])) * STEP, sp["z"]))

    def spur_half_width(self, x):
        sp = self.spur
        return float(np.interp(x, np.arange(len(sp["width"])) * STEP, sp["width"])) / 2

    def spur_xy(self, x, d=0.0):
        sp = self.spur
        xs = np.arange(len(sp["x"])) * STEP
        h = float(np.interp(x, xs, sp["heading"]))
        return float(np.interp(x, xs, sp["x"])) - math.sin(h) * d, float(np.interp(x, xs, sp["y"])) + math.cos(h) * d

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
                    bank=np.round(self.bank_s[::k], 4).tolist(), berm_h=np.round(self.berm_h_s[::k], 3).tolist(),
                    spur=self._spur_geometry(k), sections=self.sections, features=self.features, berm_width=self.berm_w, berm_bank=self.berm_bank,
                    wear_bins=NL, wear_rows=self.wn, pit_lane=dict(self.pit_lane), start_pad=list(self.start_pad),
                    finish_s=self.finish_s)

    def _spur_geometry(self, k):
        sp = self.spur
        if sp is None:
            return None
        sl = slice(None, None, k)
        last = len(sp["x"]) - 1
        idx = sorted(set(range(0, last, k)) | {last})        # always include the merge sample
        pick = lambda a, nd: np.round(sp[a][idx], nd).tolist()
        return dict(length=sp["length"], merge_s=sp["merge_s"], side=sp["side"], gate_width=sp["gate_width"],
                    step=STEP * k, s=[round(i * STEP, 2) for i in idx], x=pick("x", 2), y=pick("y", 2), z=pick("z", 2),
                    heading=pick("heading", 4), width=pick("width", 2), kappa=pick("kappa", 4))

    def describe(self):
        """Plain-text lines: the layout, section by section, with its features (for logs)."""
        nt = sum(1 for sc in self.sections if sc["kind"] == "T")
        out = ["%s%s: %.0f m, %d turns, %d features, climb %.1f m" % (
            self.name, "" if self.seed is None else " (seed %s)" % self.seed, self.length, nt, len(self.features),
            float(np.clip(np.diff(self.z), 0, None).sum()))]
        if self.spur:
            sp = self.spur
            out.append("  start straight: gate %.0f m wide, %.0f m long, merges into the loop at s=%.0f on the %s "
                       "(%.0f deg, %.0f m radius), flat pad %.0f m; pits s=%.0f-%.0f on the %s" % (
                           sp["gate_width"], sp["length"], sp["merge_s"], "left" if sp["side"] > 0 else "right",
                           sp["angle"], sp["radius"], START_PAD[1], self.pit_lane["entry"], self.pit_lane["exit"],
                           self.pit_lane["side"]))
        for sc in self.sections:
            if sc["kind"] == "T":
                extra = "%s %3.0f deg R %4.1f m bank %2.0f berm %.1f m %s" % (
                    "left " if sc["angle"] > 0 else "right", abs(sc["angle"]), sc["radius"], sc["bank"],
                    sc.get("berm_h", 0.0), sc.get("style", ""))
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

# turn kinds: (min deg, max deg, min radius, max radius). Real-MX proportions on a 10-12 m wide turn: hairpins and
# bowl berms at 13-30 m, tight 90-120 deg turns 20-35 m, long fast sweepers of 40-85 m.
_TURNS = {"hairpin": (160, 180, 13.0, 19.0), "bowl": (120, 180, 21.0, 30.0), "tight": (75, 125, 20.0, 35.0),
          "sweeper": (45, 100, 40.0, 80.0), "kink": (25, 45, 55.0, 85.0)}
HAIRPIN_R = 20.5        # turns tighter than this count as hairpins (1-2 per lap)
# per feature kind: (run-up from the turn exit, run-out before the next turn, gap after it before another feature)
_ROOM = {"triple": (85, 45, 40), "double": (70, 40, 34), "tabletop": (60, 40, 30), "step_up": (75, 40, 30),
         "step_down": (55, 45, 32), "rhythm": (45, 35, 26), "whoops": (35, 30, 22), "roller": (25, 25, 18),
         "rough": (12, 25, 16)}
_WORDS = {"triple": "triple", "double": "double", "tabletop": "tabletop", "step_up": "step-up", "step_down": "step-down",
          "rhythm": "rhythm lane", "whoops": "whoops", "roller": "rollers", "rough": "sand chop"}
# signature features: each generated track names two or three of its straights after their star feature
_SIG = {"triple": ["The Launch Pad", "The Monster", "Hell's Gate", "Skyline"], "rhythm": ["Gator Alley", "The Rhythm Section"],
        "whoops": ["The Washboard", "Whoop City", "Kitchen Floor"], "step_down": ["The Drop", "Cliffhanger"],
        "step_up": ["The Wall", "Big Step"], "tabletop": ["The Tabletop", "Table Mesa"]}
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
    """Turn and straight sequence for a closed loop (two straights solved for closure). None if unlucky. The first
    straight is the finish straight (lap line at its start, pits alongside, Turn 1 at its end; the spur merges before
    Turn 1) and Turn 1 is a right-hander so the spur (outside) is on the left and the pits on the right."""
    d = -1                                           # clockwise lap, mostly rights
    a1 = float(rng.choice([90, 110, 135, 160, 180], p=[0.25, 0.15, 0.15, 0.15, 0.30]))
    turns = [(-a1, rng.uniform(22, 30) if a1 >= 150 else rng.uniform(24, 36), "t1")]
    nt = int(rng.integers(9, 13))
    while len(turns) < nt:
        if rng.random() < 0.12:                      # esses: a left-right (or right-left) pair
            a = rng.uniform(30, 50) * (1 if rng.random() < 0.5 else -1)
            r = rng.uniform(42, 60)
            turns += [(a, r, "esses"), (-a, r, "esses2")]
            continue
        kind = rng.choice(list(_TURNS), p=[0.10, 0.14, 0.28, 0.32, 0.16])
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
    # straights: after each turn (the one after the last turn is the lead-in to the finish line)
    L0 = rng.uniform(340, 470)
    segs = [["S", L0, "start"]]
    for j, (a, r, kind) in enumerate(turns):
        segs.append(["T", a, r, kind])
        if j == len(turns) - 1:
            segs.append(["S", rng.uniform(50, 90), "finish"])
        elif kind == "esses":
            segs.append(["S", rng.uniform(12, 30), "esses"])
        else:
            u = rng.random()
            segs.append(["S", rng.uniform(120, 190) if u < 0.3 else rng.uniform(190, 280) if u < 0.75
                         else rng.uniform(280, 370), "mid"])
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
    if any(sg[0] == "S" and sg[3] == "mid" and not 110 <= sg[1] <= 400 for sg in tup):
        return None
    # room to cross the track between turns: into a tight turn the other way the rider needs a long straight to
    # get from the outside of the last exit to the outside of the next entry (and to brake from top speed)
    for i in range(2, len(tup) - 1):
        sg, ta, tb = tup[i], tup[i - 1], tup[i + 1]
        if sg[0] == "S" and ta[0] == "T" and tb[0] == "T" and sg[3] == "mid":
            if (ta[1] > 0) != (tb[1] > 0) and tb[2] < 45 and sg[1] < 160:
                return None
    return tup


def _pose(tup, s):
    """(x, y, heading) of a layout (tuples of segments, start at the origin heading 0) at distance s."""
    s0, px, py, ph = 0.0, 0.0, 0.0, 0.0
    for sg in tup:
        if sg[0] == "S":
            L = sg[1]
            if s < s0 + L:
                u = s - s0
                return px + math.cos(ph) * u, py + math.sin(ph) * u, ph
            px, py = px + math.cos(ph) * L, py + math.sin(ph) * L
        else:
            a, r = math.radians(sg[1]), sg[2]
            k = math.copysign(1 / r, a)
            L = abs(a) * r
            if s < s0 + L:
                th = ph + (s - s0) * k
                return px + (math.sin(th) - math.sin(ph)) / k, py - (math.cos(th) - math.cos(ph)) / k, th
            ph2 = ph + a
            px, py = px + (math.sin(ph2) - math.sin(ph)) / k, py - (math.cos(ph2) - math.cos(ph)) / k
            ph = ph2
        s0 += L
    return px, py, ph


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


PIT_AREA_END = PIT_LANE["exit"] + 15.0     # the mechanics area runs alongside the finish straight up to here
MERGE_ZONE = 90.0       # the last metres of the spur may touch the loop (it is merging into it)
GAP_SPUR = 4.0          # clear metres between the spur's edges and any other part of the loop outside the merge zone


def _clear(pts, length, straight_w, turn_w, margin=8.0, near=150.0):
    """No two bits of track (more than `near` m apart along the lap) closer than their half widths + margin. The
    finish straight counts the mechanics area on its right."""
    s, x, y, kind = pts[:, 0], pts[:, 1], pts[:, 2], pts[:, 3]
    hw = np.where(kind > 0, turn_w / 2, straight_w / 2)
    hw = np.where(s < PIT_AREA_END, np.maximum(hw, straight_w / 2 + 7.5), hw)
    x32, y32 = x.astype(np.float32), y.astype(np.float32)
    D = np.hypot(x32[:, None] - x32[None, :], y32[:, None] - y32[None, :])
    sep = np.abs(s[:, None] - s[None, :]).astype(np.float32)
    sep = np.minimum(sep, length - sep)
    need = (hw[:, None] + hw[None, :] + margin).astype(np.float32)
    return not ((sep > near) & (D < need)).any()


def _spur_clear(pts, tup, straight_w, turn_w, sp, wm):
    """The start straight must stay clear of the loop (edges GAP_SPUR m apart) except in its merge zone."""
    M = _pose(tup, sp["merge_s"])
    arr = spur_arrays(M[:2], M[2], sp["side"], sp["length"], sp["angle"], sp["radius"], sp["w0"], wm)
    sx, sy, sw = arr["x"][::8], arr["y"][::8], arr["width"][::8]
    before = sp["length"] - np.minimum(np.arange(len(arr["x"]))[::8] * STEP, sp["length"])     # m before the merge
    s, x, y, kind = pts[:, 0], pts[:, 1], pts[:, 2], pts[:, 3]
    hw = np.where(kind > 0, turn_w / 2, straight_w / 2)
    hw = np.where(s < PIT_AREA_END, np.maximum(hw, straight_w / 2 + 7.5), hw)
    D = np.hypot(sx[:, None] - x[None, :], sy[:, None] - y[None, :])
    need = sw[:, None] / 2 + hw[None, :] + GAP_SPUR
    alongside = (before[:, None] <= MERGE_ZONE) & (s[None, :] > sp["merge_s"] - 220) & (s[None, :] < sp["merge_s"] + 130)
    return not ((D < need) & ~alongside).any()


def _berm_for(kind, rng, style):
    """Bank (deg) of a turn: 35-55 for ordinary berms, bowl berms 55-60, off-cambers 5-10."""
    if style == "off-camber":
        return round(float(rng.uniform(5.0, 10.0)), 1)
    if style == "bowl berm":
        return round(float(rng.uniform(55.0, 60.0)), 1)
    lo, hi = {"hairpin": (46, 55), "tight": (40, 52), "bowl": (45, 55), "sweeper": (35, 45), "kink": (35, 42),
              "esses": (35, 42), "t1": (42, 52)}.get(kind, (38, 50))
    return round(float(rng.uniform(lo, hi)), 1)


def _rand_spur(rng, L0):
    """Start straight parameters: 170-260 m, a 16-22 deg approach angle bent in by a 240-330 m arc, 30-40 m at the
    gate, merging 60-85 m before the end of the finish straight (= Turn 1)."""
    length = round(float(rng.uniform(170, 260)) / STEP) * STEP
    ang = float(rng.uniform(16, 22))
    R = min(float(rng.uniform(240, 330)), 0.6 * length / math.radians(ang))
    merge = round((L0 - float(rng.uniform(60, 85))) / STEP) * STEP
    return dict(length=length, merge_s=merge, angle=round(ang, 1), radius=round(R, 1),
                w0=round(float(rng.uniform(30, 40)), 1), side=1)       # left of the loop: Turn 1 is a right


def generate(seed, max_tries=40000):
    """A seeded outdoor national (SPEC 16, 17, 21, 22): a closed loop of 2.5-4 km with 7-9 m straights (a few passing
    zones to 10 m), 10-13 m turns with tall berms (35-55 deg, bowls to 60, a few off-cambers), lap line on a 340-470 m
    finish straight with the mechanics area on its right, a 170-260 m start straight (the spur: 30-40 m at the gate,
    flat pad, merging on the left 60-85 m before a right-hand Turn 1), turns of mostly 20-80 m with one or two
    13-19 m hairpins and bowl berms, long sweepers and 110-400 m straights, triples, doubles, tabletops, a step-up
    or step-down, a rhythm lane, long whoops, sandy chop and big hills. Returns a Track spec."""
    seed = int(seed)
    rng = np.random.default_rng(seed)
    straight_w = round(float(rng.uniform(7.0, 9.0)), 2)
    turn_w = round(float(rng.uniform(10.5, 12.5)), 2)
    berm_w = round(float(rng.uniform(3.0, 4.8)), 2)
    for _ in range(max_tries):
        tup = _layout(rng)
        if tup is None:
            continue
        L_est = sum(sg[1] if sg[0] == "S" else abs(math.radians(sg[1])) * sg[2] for sg in tup)
        if not 2500 <= L_est <= 4000:
            continue
        pts, length, err = _centreline(tup, every=3.0)
        if err > 1e-6:
            continue
        if not _clear(pts, length, straight_w, turn_w):
            continue
        spur = None
        for _k in range(20):
            sp = _rand_spur(rng, tup[0][1])
            if _spur_clear(pts, tup, straight_w, turn_w, sp, straight_w):
                spur = sp
                break
        if spur is None:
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
    # ---- hills: one big hill (a long climb and a steep drop), a valley, a few medium rises; finish straight flat
    sgrid = np.arange(0, length, 1.0)

    def field(hl):
        z = np.zeros_like(sgrid)
        for c, hw_, h in hl:
            ds = (sgrid - c + length / 2) % length - length / 2
            z += h * np.exp(-0.5 * (ds / (hw_ / 2)) ** 2)
        return z
    flat_to = tup[0][1]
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
    # ---- turns: style, width, bank (35-55 deg, bowl berms 55-60, off-cambers 5-10); and labels
    segs = []
    tn = 0
    wide_ok = {}
    for j, (sg, (a, L)) in enumerate(zip(tup, starts)):
        if sg[0] == "T":
            tn += 1
            ang, r, kind = sg[1], sg[2], sg[3]
            opts, label = dict(width=turn_w), "Turn %d" % tn
            if kind.startswith("esses"):
                label = "Esses"
                opts["style"] = "esses"
                opts["bank"] = _berm_for("esses", rng, "esses")
            elif tn == 1:
                opts["style"] = "turn1"
                opts["width"] = min(13.0, turn_w + 1.0)
                opts["bank"] = _berm_for("t1", rng, "turn1")
            else:
                slope_here = (hz(a + L) - hz(a)) / L
                u = rng.random()
                if kind == "bowl" or (kind in ("tight", "hairpin") and u < 0.3):
                    opts.update(style="bowl berm", width=min(13.0, turn_w + 1.0))
                elif kind in ("tight", "sweeper", "kink") and (u > 0.86 or abs(slope_here) > 0.08):
                    opts.update(style="off-camber")
                else:
                    opts["style"] = {"hairpin": "hairpin", "sweeper": "sweeper", "kink": "kink"}.get(kind, "")
                if r >= 55 and opts.get("style") != "off-camber":
                    opts["width"] = max(9.5, turn_w - 1.0)          # fast sweepers: a little narrower than the slow corners
                opts["bank"] = _berm_for(kind, rng, opts["style"])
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
    # the finish straight: maybe a tabletop or rollers between the mechanics area and the merge of the start straight
    st = segs[0]
    start_feats = []
    if rng.random() < 0.6:
        kind = "tabletop" if rng.random() < 0.6 else "roller"
        f = _rand_feature(kind, rng)
        flen = f["x"][-1] - f["x"][0]
        at = spur["merge_s"] - 95.0 - flen
        if at >= PIT_AREA_END + 25:
            start_feats.append(_shift(f, at - f["x"][0]))
    # ---- straight labels (and a few signature names); passing zones: long straights into slow turns are wider
    sig_kinds = [str(k) for k in rng.permutation(list(_SIG))[:3]]
    used = {}
    out = []
    for sg in segs:
        if sg[0] == "T":
            out.append(sg)
            continue
        kind_s = sg[3]
        if kind_s == "start":
            out.append(("S", sg[1], start_feats, "Finish straight"))
            continue
        if kind_s == "finish":
            out.append(("S", sg[1], [], "Pre-finish"))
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
        for p in pl:
            if p[2] in sig_kinds and p[2] in _SIG:
                names = _SIG[p[2]]
                label = "%s (%s)" % (names[int(rng.integers(len(names)))], label.lower())
                sig_kinds.remove(p[2])
                break
        used[label] = used.get(label, 0) + 1
        if used[label] > 1:
            label += " %d" % used[label]
        opts = {}
        if sg[1] >= 200 and sg[5] < 36.0 and rng.random() < 0.55:
            opts["width"] = round(min(10.0, straight_w + 1.2), 2)    # a passing zone into a slow corner
            label += " (passing zone)" if not pl else ""
        out.append(("S", sg[1], [p[3] for p in pl], label, opts))
    name = "%s %s National" % (NAME_A[int(rng.integers(len(NAME_A)))], NAME_B[int(rng.integers(len(NAME_B)))])
    return dict(name=name, seed=seed, outdoor=True, straight_w=straight_w, turn_w=turn_w,
                berm_w=berm_w, berm_bank=45, funnel=None, spur=spur,
                hills=[(c / length, w, h) for c, w, h in hl], segments=out)


def validate(track, verbose=False):
    """Safety checks on a built Track (generated or fixed). Returns a list of problems (empty = fine): loop closure,
    separation (loop vs loop, loop vs spur outside its merge zone, loop vs pit lane), the spur's merge match and flat
    start pad, the pit lane on the finish straight, features only on straights with lips on sample points, landings
    not climbing, and turns not too close together."""
    bad = []
    if track.closure_error > 1e-3:
        bad.append("closure %.4f m" % track.closure_error)
    n, L = track.n, track.length
    # loop vs loop (and the mechanics area alongside the finish straight on the right)
    idx = np.arange(0, n, 8)
    s, x, y, w = track.s[idx], track.x[idx], track.y[idx], track.width[idx]
    hw = w / 2
    px = np.array([]); py = np.array([]); ps = np.array([]); phw = np.array([])
    pl = track.pit_lane
    if track.spur is not None or track.name != "Stadium":
        ii = np.arange(int(pl["entry"] / STEP), int(pl["exit"] / STEP), 8)
        h = track.heading[ii]
        off = -pl["offset"]
        px, py = track.x[ii] - np.sin(h) * off, track.y[ii] + np.cos(h) * off
        ps, phw = track.s[ii], np.full(len(ii), 2.0)
    ax, ay, asx, ahw = np.concatenate([x, px]), np.concatenate([y, py]), np.concatenate([s, ps]), np.concatenate([hw, phw])
    D = np.hypot(ax[:, None] - ax[None, :], ay[:, None] - ay[None, :])
    sep = np.abs(asx[:, None] - asx[None, :])
    sep = np.minimum(sep, L - sep)
    gap = D - ahw[:, None] - ahw[None, :]
    m = (sep > 150) & (gap < 6.0)
    if m.any():
        bad.append("loop separation: min edge gap %.1f m" % float(gap[sep > 150].min()))
    sp = track.spur
    if sp is not None:
        ls = len(sp["x"])
        if abs(sp["length"] - (ls - 1) * STEP) > 1e-6:
            bad.append("spur length mismatch")
        im = int(round(sp["merge_s"] / STEP)) % n
        err = math.hypot(sp["x"][-1] - track.x[im], sp["y"][-1] - track.y[im])
        if err > 1e-6 or abs(sp["heading"][-1] - track.heading[im]) > 1e-6 or abs(sp["z"][-1] - track.z[im]) > 1e-6:
            bad.append("spur does not end on the loop's merge point (%.3g m)" % err)
        if np.abs(sp["z"][: int(START_PAD[1] / STEP) + 1]).max() > 1e-6 or np.abs(np.diff(sp["z"])).max() / STEP > 0.05:
            bad.append("spur start pad / profile not flat")
        j = np.arange(0, ls, 8)
        before = sp["length"] - j * STEP
        D = np.hypot(sp["x"][j][:, None] - x[None, :], sp["y"][j][:, None] - y[None, :])
        gap = D - sp["width"][j][:, None] / 2 - hw[None, :]
        alongside = (before[:, None] <= MERGE_ZONE) & (s[None, :] > sp["merge_s"] - 220) & (s[None, :] < sp["merge_s"] + 130)
        gap = np.where(alongside, 99.0, gap)
        if (gap < GAP_SPUR - 0.5).any():
            bad.append("spur overlaps the loop: min edge gap %.1f m" % float(gap.min()))
        if not (150 <= sp["length"] <= 260):
            bad.append("spur length %.0f outside 150-260" % sp["length"])
        # the spur and the mechanics area do not touch (spur on the left, pits on the right)
        if len(px):
            D2 = np.hypot(sp["x"][j][:, None] - px[None, :], sp["y"][j][:, None] - py[None, :])
            if (D2 < sp["width"][j][:, None] / 2 + 4.0).any():
                bad.append("spur touches the pit lane")
        if not pl["exit"] <= sp["merge_s"] <= track.sections[0]["end"]:
            bad.append("merge point not on the finish straight")
    if track.sections[0]["kind"] != "S" or pl["exit"] + 10 > track.sections[0]["end"] and track.name != "Stadium":
        bad.append("pit lane does not fit on the finish straight")
    # features
    for f in track.features:
        sec = next(sc for sc in track.sections if sc["label"] == f["section"] and sc["start"] <= f["start"] < sc["end"])
        if sec["kind"] != "S" or f["end"] > sec["end"] + 1e-6:
            bad.append("feature %s in/over a turn" % f["kind"])
        for lp in f["lips"]:
            if abs(lp / STEP - round(lp / STEP)) > 1e-6:
                bad.append("lip at %.3f not on a sample" % lp)
        if sp is not None and f["start"] < sp["merge_s"] < f["end"] + 80 and f["start"] < sp["merge_s"] + 10:
            bad.append("feature %s at the merge" % f["kind"])
    # alternating turns need room to cross; a landing needs to point downhill
    secs = track.sections
    for i in range(1, len(secs) - 1):
        a_, b_, c_ = secs[i - 1], secs[i], secs[i + 1]
        if b_["kind"] == "S" and a_["kind"] == "T" and c_["kind"] == "T" and (a_["angle"] > 0) != (c_["angle"] > 0) \
                and c_["radius"] < 45 and b_["end"] - b_["start"] < 100 and b_["label"] != "Esses":
            bad.append("short straight between opposite tight turns at %.0f" % b_["start"])
    for f in track.features:
        if f["kind"] in ("triple", "double", "tabletop", "step_down") and f["lips"]:
            i0, i1 = int(round((f["end"] - 20.0) / STEP)) % n, int(round((f["end"] - 10.0) / STEP)) % n
            if (track.z_hills[i1] - track.z_hills[i0]) / 10.0 > 0.18:
                bad.append("landing of %s climbs" % f["kind"])
    for sc in secs:
        if sc["kind"] == "T":
            if not 5 <= sc["bank"] <= 60:
                bad.append("bank %.0f" % sc["bank"])
    if verbose and bad:
        print(bad)
    return bad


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
