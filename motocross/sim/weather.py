"""Weather for the outdoor national (SPEC.md section 5): ambient temperature, a rain timeline per moto and a surface
moisture grid on the same 1 m x 17-bin layout as the wear grid.

Moisture: 0 bone dry .. 1 standing water. Rain wets every cell, the sun dries every cell (faster when hot), and
with no rain each pass over a cell dries it, so traffic packs a dry racing line while the outside stays wet.
"""
import math
import random

import numpy as np

PRESETS = {
    "clear":  dict(ambient=21.0, start=0.25, rain=None),
    "heat":   dict(ambient=36.0, start=0.15, rain=None),
    "rain":   dict(ambient=14.0, start=0.85, rain="steady"),
    "drying": dict(ambient=18.0, start=0.90, rain=None),
    "storm":  dict(ambient=24.0, start=0.25, rain="storm"),
}

# compound -> (grip on dry ground, share of grip lost at moisture 1)
COMPOUNDS = {"hard": (1.00, 0.38), "intermediate": (0.98, 0.28), "soft_mud": (0.93, 0.16), "paddle": (0.85, 0.25)}
WET_FROM = 0.2          # below this the dirt is just tacky: no grip lost


class Weather:
    def __init__(self, preset, wn, nl, seed=1, minutes=30.0):
        if preset == "random":
            preset = random.Random(seed).choice(sorted(PRESETS))
        if preset not in PRESETS:
            raise ValueError("weather must be one of %s or random" % ", ".join(sorted(PRESETS)))
        p = PRESETS[preset]
        self.preset, self.ambient, self.kind = preset, p["ambient"], p["rain"]
        self.wn, self.nl = wn, nl
        self.rng = random.Random(seed * 7919 + 13)
        self.m = np.full((wn, nl), p["start"], np.float32)
        if preset == "drying":      # puddles and wetter outside lanes
            edge = np.abs(np.linspace(-1, 1, nl)) ** 2
            self.m += (0.08 * edge)[None, :]
            self.m += np.asarray([self.rng.uniform(-0.05, 0.05) for _ in range(wn)], np.float32)[:, None]
            np.clip(self.m, 0, 1, out=self.m)
        self.minutes = minutes
        self.storm_frac = self.rng.uniform(0.35, 0.6)
        self.phase_off = self.rng.uniform(0, 6.28)
        self.rain = 0.0
        self.lanes = [[0.0, 0.0, 0.0] for _ in range(wn)]     # left / centre / right mean moisture per row
        self.mean = float(self.m.mean())
        self.prev_mean = self.mean
        self.refresh_lanes()

    # ---------------------------------------------------------------- rain timeline
    def rain_at(self, phase, t, moto_len):
        """Rain intensity 0..1 at t seconds after the gate drop of `phase` (qualifying counts as before Moto 1)."""
        if self.kind == "steady":
            return 0.75 + 0.15 * math.sin(t / 170.0 + self.phase_off + (2.0 if phase == "moto2" else 0.0))
        if self.kind == "storm":
            if phase in ("qualifying", "moto1", "main"):
                if phase == "qualifying":
                    return 0.0
                start = self.storm_frac * moto_len
                if t < start:
                    return 0.0
                return min(0.85, (t - start) / 60.0 * 0.85)
            return 0.65 + 0.15 * math.sin(t / 200.0 + self.phase_off)
        return 0.0

    def forecast(self, phase, t, moto_len):
        now = self.rain_at(phase, t, moto_len)
        soon = max(self.rain_at(phase, t + dt, moto_len) for dt in (60, 180, 300))
        if now < 0.05 and soon > 0.1:
            return "rain_incoming"
        if now >= 0.05:
            return "steady"
        if self.mean < self.prev_mean - 1e-4 or self.preset in ("drying", "heat"):
            return "drying"
        return "steady"

    # ---------------------------------------------------------------- moisture
    def tick(self, dt, rain):
        """Advance the whole grid by dt seconds (called at 1 Hz)."""
        self.rain = rain
        dry = (0.0002 + 0.00002 * max(0.0, self.ambient - 15.0)) * (1.0 - rain)
        m = self.m
        m += np.float32(0.004 * rain * dt)
        m -= np.float32(dry * dt)
        np.clip(m, 0.0, 1.0, out=m)
        self.prev_mean, self.mean = self.mean, float(m.mean())
        self.refresh_lanes()

    def refresh_lanes(self):
        m = self.m
        left = m[:, 11:17].mean(axis=1)
        cen = m[:, 6:11].mean(axis=1)
        right = m[:, 0:6].mean(axis=1)
        for row, (a, b, c) in enumerate(zip(left.tolist(), cen.tolist(), right.tolist())):
            ln = self.lanes[row]
            ln[0], ln[1], ln[2] = round(a, 3), round(b, 3), round(c, 3)

    def at(self, row, b):
        return float(self.m[row, b])

    def pass_over(self, row, b):
        """A wheel rolled over this cell with no rain: it packs and dries a little (the racing line)."""
        if self.rain > 0.1:
            return
        m = self.m[row]
        for bb, w in ((b - 1, 0.5), (b, 1.0), (b + 1, 0.5)):
            if 0 <= bb < self.nl:
                x = m[bb] - 0.006 * w
                m[bb] = x if x > 0 else 0.0

    def intermission(self, minutes=40.0, rain=0.0):
        """Between motos: the sun (or the rain) works on the track for a while."""
        for _ in range(int(minutes)):
            self.tick(60.0, rain)

    def snapshot_bytes(self):
        return np.clip(self.m * 255 + 0.5, 0, 255).astype(np.uint8).tobytes()

    def info(self, phase, t, moto_len):
        return dict(preset=self.preset, ambient_c=self.ambient, rain=round(self.rain, 3),
                    forecast_trend=self.forecast(phase, t, moto_len), moisture_mean=round(self.mean, 3))

    def describe(self):
        return dict(preset=self.preset, ambient_c=self.ambient)


def grip_factors(compound, moisture, heat):
    """(lateral grip factor, drive grip factor, wear factor, brake factor) for a tyre on ground of this moisture."""
    base, loss = COMPOUNDS.get(compound, COMPOUNDS["intermediate"])
    wet = (moisture - WET_FROM) / (1 - WET_FROM)
    wet = 0.0 if wet < 0 else 1.0 if wet > 1 else wet
    lat = base * (1 - loss * wet)
    drive = lat
    wear, brake = 1.0, 1.0
    if compound == "paddle":
        drive = (1 - loss * wet) * (1 + 0.3 * wet)
        if moisture < 0.3:
            wear = 3.0
    elif compound == "soft_mud" and moisture < 0.3:
        wear, brake = 2.0, 0.9
    if heat and moisture < 0.15:               # blue-groove: hard-packed and slick with dust on top
        f = 0.96 if compound == "hard" else 0.90
        lat *= f
        drive *= f
        wear *= 1.6 if compound != "hard" else 1.2
    return lat, drive, wear, brake
