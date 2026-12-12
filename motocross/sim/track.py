"""Tracks: a stadium supercross layout and an outdoor motocross national.

The sim works in track coordinates: s = distance along the centreline, d = sideways offset (+ = left of travel).
Everything static is sampled every STEP metres into numpy arrays. The track also wears: every bike carves ruts
in the turns and braking bumps where riders brake hard, on a grid of 1 m along the track x NL bins across it.
"""
import math
import numpy as np

STEP = 0.25   # m between samples
NL = 17       # wear bins across the track


# ---------------------------------------------------------------- jump features (height profile on a straight)
# Each returns (offset_m, height_m) points; heights between points are linear. Sharp lips launch the bike: on the
# ground it follows the surface until the surface drops away faster than a ballistic arc.

def tabletop(at, face=6.0, h=1.6, top=8.0, land=7.0):
    return [(at, 0), (at + face, h), (at + face + top, h), (at + face + top + land, 0)]


def double(at, face=6.0, h=2.2, gap=10.0, land_h=2.0, land=8.0):
    """Take-off face, a gap down to the floor, then a landing hill: steep back side, long landing slope."""
    lip = at + face
    return [(at, 0), (lip, h), (lip + 2.5, 0), (lip + gap - 3.5, 0), (lip + gap, land_h), (lip + gap + land, 0)]


def bumps(at, n, h=1.2, width=8.0, spacing=12.0):
    """Rhythm lane: n identical bumps. Single them, double them or triple them."""
    pts = []
    for i in range(n):
        x = at + i * spacing
        pts += [(x, 0), (x + width / 2, h), (x + width, 0)]
    return pts


def whoops(at, n, h=0.55, spacing=2.8):
    pts = []
    for i in range(n):
        x = at + i * spacing
        pts += [(x, 0), (x + spacing / 2, h), (x + spacing, 0)]
    return pts


def step_up(at, face=5.0, h=2.0, gap=7.0, top_h=2.6, top=12.0, down=10.0):
    lip = at + face
    return [(at, 0), (lip, h), (lip + 1.0, 0.6), (lip + gap - 3.0, 0.6), (lip + gap, top_h),
            (lip + gap + top, top_h), (lip + gap + top + down, 0)]


# ---------------------------------------------------------------- layouts
# ("S", length, [features], label) straight (length None = solved so the loop closes);
# ("T", angle_deg, radius, label) turn (+ = left)
STADIUM = dict(
    name="Stadium", outdoor=False, straight_w=10.0, turn_w=12.0, berm_w=3.0, berm_bank=25, hills=[], funnel=None,
    segments=[
        ("S", 70.0, [tabletop(38)], "Start straight · tabletop"),
        ("T", 180, 12.0, "Turn 1"),
        ("S", 70.0, [double(22, face=6, h=2.6, gap=20, land_h=2.4, land=9)], "The triple"),
        ("T", -180, 10.0, "Turn 2"),
        ("S", 70.0, [bumps(4, 4), whoops(52, 6)], "Rhythm · whoops"),
        ("T", 180, 12.0, "Turn 3"),
        ("S", 70.0, [step_up(14)], "Step-up"),
        ("T", 90, 10.0, "Turn 4"),
        ("S", 48.0, [double(10, face=6, h=2.2, gap=12, land_h=2.0, land=8)], "Big double"),
        ("T", 90, 10.0, "Turn 5"),
    ])

NATIONAL = dict(
    name="Pitwall National", outdoor=True, straight_w=12.0, turn_w=16.0, berm_w=4.0, berm_bank=25,
    funnel=(42.0, 120.0),   # start straight: 42 m wide at the gate, down to the track width 120 m on
    # hills over the whole lap: (centre s as a fraction of the lap, half-width m, height m)
    hills=[(0.13, 60, 5.0), (0.30, 50, 8.0), (0.52, 70, 6.0), (0.70, 60, -3.0), (0.93, 55, 9.0)],
    segments=[   # clockwise
        ("S", 250.0, [tabletop(185, face=7, h=1.5, top=10, land=8)], "Start straight"),
        ("T", 180, 26.0, "Turn 1"),
        ("S", 130.0, [double(40, face=7, h=2.6, gap=18, land_h=2.4, land=10)], "Back straight · double"),
        ("T", -90, 32.0, "Sweeper"),
        ("S", 110.0, [step_up(40)], "Step-up hill"),
        ("T", -90, 16.0, "Turn 3"),
        ("S", None, [double(35, face=7, h=2.8, gap=21, land_h=2.6, land=11), whoops(130, 9)], "Triple · whoops"),
        ("T", -90, 20.0, "Turn 4"),
        ("S", 330.0, [bumps(20, 5, h=1.3), tabletop(130, face=7, h=1.8, top=12, land=9), double(230, face=7, h=2.4, gap=16, land_h=2.2, land=10)], "Rhythm"),
        ("T", -90, 17.0, "Turn 5"),
        ("S", 170.0, [double(40, face=6, h=2.2, gap=14, land_h=2.0, land=9)], "Downhill double"),
        ("T", 40, 30.0, "Esses"),
        ("T", -40, 30.0, "Esses"),
        ("S", 170.0, [tabletop(30, face=8, h=2.4, top=16, land=10), double(100, face=7, h=2.6, gap=18, land_h=2.4, land=10)], "Finish straight"),
        ("T", -90, 18.0, "Turn 7"),
        ("S", None, [], "Hill climb"),
        ("T", -90, 22.0, "Turn 8"),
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
    return [(sg[0], float(next(it)), sg[2], sg[3]) if sg[0] == "S" and sg[1] is None else sg for sg in segments]


class Track:
    def __init__(self, spec=STADIUM):
        self.name, self.outdoor = spec["name"], spec["outdoor"]
        self.berm_w, self.berm_bank = spec["berm_w"], math.radians(spec["berm_bank"])
        segs = []
        for seg in _solve(spec["segments"]):
            if seg[0] == "S":
                segs.append(dict(kind="S", length=seg[1], features=seg[2], label=seg[3]))
            else:
                ang, r = math.radians(seg[1]), seg[2]
                segs.append(dict(kind="T", length=abs(ang) * r, kappa=math.copysign(1 / r, ang), label=seg[3]))
        self.length = sum(sg["length"] for sg in segs)
        n = int(round(self.length / STEP))
        self.n = n
        s = np.arange(n) * STEP
        self.s = s
        z = np.zeros(n); kappa = np.zeros(n); width = np.full(n, spec["straight_w"]); seg_id = np.zeros(n, int)
        x = np.zeros(n); y = np.zeros(n); hd = np.zeros(n)
        self.sections, self.features = [], []
        start, px, py, ph = 0.0, 0.0, 0.0, 0.0
        for i, sg in enumerate(segs):
            a, b = int(round(start / STEP)), int(round((start + sg["length"]) / STEP))
            idx = np.arange(a, min(b, n))
            local = s[idx] - start
            seg_id[idx] = i
            self.sections.append(dict(label=sg["label"], start=start, end=start + sg["length"], kind=sg["kind"]))
            if sg["kind"] == "S":
                for f in sg["features"]:
                    xs = np.array([p[0] for p in f]); hs = np.array([p[1] for p in f])
                    z[idx] = np.maximum(z[idx], np.interp(local, xs, hs, left=0, right=0))
                    self.features.append(dict(start=start + xs[0], end=start + xs[-1], peak=float(hs.max())))
                x[idx] = px + np.cos(ph) * local; y[idx] = py + np.sin(ph) * local; hd[idx] = ph
                px, py = px + math.cos(ph) * sg["length"], py + math.sin(ph) * sg["length"]
            else:
                k = sg["kappa"]
                kappa[idx] = k
                width[idx] = spec["turn_w"]
                r = 1 / k
                th = ph + local * k
                x[idx] = px + r * (np.sin(th) - math.sin(ph)); y[idx] = py - r * (np.cos(th) - math.cos(ph)); hd[idx] = th
                ph2 = ph + sg["length"] * k
                px, py = px + r * (math.sin(ph2) - math.sin(ph)), py - r * (math.cos(ph2) - math.cos(ph))
                ph = ph2
            start += sg["length"]
        self.closure_error = math.hypot(px, py)
        # hills: smooth rises and dips over the whole lap (jumps sit on top of them)
        for c, w, h in spec["hills"]:
            ds = (s - c * self.length + self.length / 2) % self.length - self.length / 2
            z += h * np.exp(-0.5 * (ds / (w / 2)) ** 2)
        # blend the width between straights and turns so the edges don't step
        taper = 14.0
        kern = np.ones(int(taper / STEP)) / int(taper / STEP)
        width = np.convolve(np.concatenate([width[-len(kern):], width, width[:len(kern)]]), kern, "same")[len(kern):-len(kern)]
        if spec["funnel"]:   # the start straight: wide enough for the whole gate, funnelling into the track
            w0, fl = spec["funnel"]
            m = s < fl
            width[m] = np.maximum(width[m], w0 + (width[m] - w0) * (s[m] / fl) ** 1.5)
            tail = s > self.length - 8
            width[tail] = np.maximum(width[tail], w0 * ((s[tail] - (self.length - 8)) / 8) + width[tail] * (1 - (s[tail] - (self.length - 8)) / 8))
        self.z, self.kappa, self.width, self.seg_id = z, kappa, width, seg_id
        self.slope = np.gradient(z, STEP)
        self.x, self.y, self.heading = x, y, hd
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
        k = self.kappa[self._i(s)]
        if k == 0:
            return 0.0
        hw = self.half_width(s)
        outside = -math.copysign(1, k)            # left turn: the berm is on the right (d < 0)
        if d * outside > hw - self.berm_w:
            return self.berm_bank * math.copysign(1, k)  # signed like a lean into the turn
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
        return dict(name=self.name, outdoor=self.outdoor, length=self.length, step=STEP * k,
                    x=np.round(self.x[::k], 2).tolist(), y=np.round(self.y[::k], 2).tolist(),
                    z=np.round(self.z[::k], 2).tolist(), heading=np.round(self.heading[::k], 4).tolist(),
                    width=np.round(self.width[::k], 2).tolist(), kappa=np.round(self.kappa[::k], 4).tolist(),
                    sections=self.sections, features=self.features, berm_width=self.berm_w, berm_bank=self.berm_bank,
                    wear_bins=NL, wear_rows=self.wn)
