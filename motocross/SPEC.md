# PITWALL Motocross: shared spec (v2)

The contract between the three workstreams. Change it only by agreement (tell the coordinating session).

| Workstream | Owns (only edits these) |
|---|---|
| Simulation | `sim/`, `bots/`, `run_event.py`, `run_race.py` |
| 3D viewer | `viewer/` except `viewer/bike/`; `tools/` |
| Bike + rider model | `viewer/bike/` |

House rules for everyone:
- Run every Python sim / test at Windows **Idle** priority (the user games on this PC). Venv:
  `C:\Users\adamg\AppData\Local\Temp\claude\s\876449089530\scratchpad\venv\Scripts\python.exe` (numpy only). Use `python -I`.
  Set `OPENBLAS_NUM_THREADS=1` for sim processes.
- Never touch `Z:\claude work\truedih\`, `Z:\claude work\truedih_nn\`, `Z:\claude work\friend_bot\`.
- Nothing is posted, pushed or sent anywhere. No personal names, emails or account names in files.
- Local server for the viewer: `python -I tools\serve.py 8793` (serves `viewer/` at `/`, `tools/` at `/tools/`,
  `video/` at `/video/`; POST `/__save?name=x` writes into `video/`).
- Downloads need the user's explicit OK in chat (file, source, size). Licences must allow this use (CC0 / CC-BY, credit kept).

## 1. Event format

Outdoor national, `sim/track.py` → `NATIONAL` (1,879 m, hills, 42 m wide start funnel, berms 4 m / 25°).

| Phase | What happens |
|---|---|
| Setup 1 | `setup(ctx)` with `ctx["phase"] == "qualifying"`: the setup used for qualifying and Moto 1 |
| Qualifying | Each bot alone, fresh track, standing start, **2 laps**. Best lap sets the gate-pick order |
| Gate pick | In qualifying order each bot picks a free gate (`gate_pick(ctx)` → gate index, else the most inside free one). 40 gates, 1 m apart, across the start funnel. Turn 1 is a left: inside = higher `d` |
| Moto 1 | **30:00 + 2 laps**: when the 30-minute clock (from the gate drop) runs out, the leader finishes the lap he is on, then 2 more. Everyone else finishes when they next cross the line after the leader has |
| Intermission | Track crew grooms: bumps × 0.6, ruts × 0.85. `setup(ctx)` again with `ctx["phase"] == "moto2"` and Moto 1 results / wear summary. Fresh rear tyre, fuel refilled, engine cooled. Moto 2 gate pick in Moto 1 finishing order |
| Moto 2 | Same as Moto 1, on the worn track (wear carries over after grooming) |
| Points | AMA: 25, 22, 20, 18, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1 (P1–P20), 0 after. Overall = sum; tie → better Moto 2 finish |

Grid: 40 riders. Bot styles: `basic`, `careful`, `steady`, `tuned`, `adaptive` (reads ruts/bumps/tyre, changes setup between motos), 8 riders each. Per-rider variation comes from the rider name (bots may seed off it).

## 2. Bot API v2 (`API = "mx2"`)

`drive(state) -> dict`, called at 20 Hz. Missing keys = 0 (clutch 0 = engaged).

| Control | Range | Ground | Air |
|---|---|---|---|
| `throttle` | 0..1 | rear drive torque (through ECU map, gear, clutch); too much on loose dirt = wheelspin, fishtail | rear-wheel gyro: nose up |
| `clutch` | 0..1 (1 = pulled in) | slips/cuts drive; feathering launches; keeps revs up in ruts without stalling | disconnects the rear wheel: revving doesn't pitch the bike |
| `front_brake` | 0..1 | main stopping power, compresses forks; locking it washes the front | ~nothing |
| `rear_brake` | 0..1 | stabilises on bumps, pivots the rear into ruts | stops rear wheel: nose down |
| `steer` | -1..1 | handlebar (counter-steer at speed, direct steer in deep ruts) | whip / yaw the bike (scrub height off jump faces) |
| `rider_lean_x` | -1..1 | weight left/right: carve berms, catch slides | roll the bike in the air |
| `rider_lean_y` | -1..1 | +1 forward: front grip, no wheelies; -1 back: light front over whoops/bumps | fine pitch; preload before a lip |

Optional: `init(track, params)`, `setup(ctx) -> dict`, `gate_pick(ctx) -> int`.

`setup` returns (defaults in brackets):
```
{"ecu_map": {"torque_curve": [10 floats 0..1, 10%..100% rpm] ([.55,.65,.75,.85,.92,.97,1,1,.95,.85]),
             "throttle_response": 0..1 (0.6), "engine_braking": 0..1 (0.4), "rev_limiter": 10500..14000 (12500)},
 "suspension_stiffness": 0..1 (0.5), "gear_ratio": 0..1 (0.5)}
```
Gearbox: 5 speeds, automatic up-shift at the rev limiter and down-shift below ~45% rpm (so a higher limiter
"stretches a gear"). Costs: torque/limiter → tyre wear, fuel burn, engine heat (above 1.0 heat, power fades).

`state` (all SI, angles in radians):
- `t`, `go` (gate dropped), `phase` ("qualifying" | "moto1" | "moto2")
- `me`: `name, s, d, lap, position, speed, vx, vz, slip_ratio, pitch, roll, yaw` (yaw relative to the track direction),
  `pitch_rate, roll_rate, yaw_rate, susp_front, susp_rear` (0..1 compression), `airborne, height` (above ground),
  `rpm, gear, engine_temp` (1.0 = hot limit), `fuel` (1..0), `tire_grip` (1..0 rear tyre), `fatigue` (0..1), `down` (s left on the ground after a crash)
- `ahead`: list of samples every 1 m for the next 100 m: `ds, z, slope, curvature, width, berm` (bank on the outside band),
  `rut: [left, center, right]` (m deep), `rough: [left, center, right]` (0..1 braking bumps / chop). Lanes = thirds of the width; left = +d.
- `riders`: others within 80 m: `name, ds, d, speed, airborne, down`
- `race`: `clock_left` (s on the 30:00 clock; 0 once expired), `laps_to_go` (None until the clock runs out), `lap_length`, `gate`
- `mem` (persists), `params` (physics constants)

## 3. Replay files (`viewer/events/<id>/`)

`event.json`:
```
{ "id", "created", "track": Track.geometry(every=0.5) (+ "outdoor": true),
  "riders": [{"name","bot","color","number"}],
  "qualifying": [{"name","best_lap","order","gate","setup"}],
  "setups": {"moto1": {name: setup}, "moto2": {name: setup}},
  "motos": [{"id": "moto1", "file": "moto1.bin", "hz": 10, "frames": N, "riders": 40,
             "fields": [...], "scale": [...], "gate_at", "clock_end", "events": [...], "results": [...],
             "wear": {"file": "moto1_wear.bin", "every": 60, "rows", "bins": 17, "snaps"}}, ...],
  "points": [{"name","moto1","moto1_pts","moto2","moto2_pts","total","overall"}] }
```
Frames: little-endian **Int16**, `[frame][rider][field]`, value = round(x × scale). Fields and scales:

| field | scale | | field | scale |
|---|---|---|---|---|
| s | 10 | | v | 100 |
| d | 100 | | flags (1 air, 2 down, 4 finished) | 1 |
| z | 100 | | lap | 1 |
| pitch | 1000 | | throttle | 1000 |
| roll | 1000 | | brake (max of both) | 1000 |
| yaw (rel. track) | 1000 | | steer | 1000 |
| susp_f | 1000 | | susp_r | 1000 |
| rpm | 0.1 | | gear | 1 |
| tire | 1000 | | down (s left) | 100 |

Wear: **Uint8**, per snapshot: rut grid `[rows][bins]` (value = depth / 0.38 × 255) then bump grid (× 255).
Events: `{t, kind, rider, text, ...}` kinds: crash, air, scrub, pass_lead, finish, clock, white_flag.

## 4. Bike model interface (`viewer/bike/bikeModel.js`)

```js
export async function loadBikeKit(THREE) -> { make({color, number, name}) -> BikeRig, credits: string }
BikeRig = { root: Object3D,        // +X forward, +Y up, ground contact at y = 0, wheelbase ≈ 1.48 m, real scale
            wheelFront, wheelRear, // spin about their local Z
            fork,                  // translate along fork axis for compression: setSuspension(front, rear) 0..1
            setSuspension(f, r), setLean(x, y), setAirborne(bool), setDown(bool),
            lod: true/false }      // two levels of detail inside root (THREE.LOD) so 40 bikes run smoothly
```
Budget: ≤ 40k triangles per bike + rider at the near LOD, ≤ 6k far. Team colour on the plastics and kit.
