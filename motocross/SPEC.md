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
- Local server: `python -I tools\serve.py 8793` (serves the site at `/` with the Motocross tab at `/motocross`, the viewer at `/mx/`, `tools/` at `/tools/`,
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

---

# v3 additions: weather, cooling, mud, vision, mechanics area, stamina (API `"mx3"`)

Everything in v2 still holds; v2 bots keep working (new controls default to "off"/auto). Bots opt in with `API = "mx3"`
(only informational).

## 5. Weather

`run_event.py --weather clear|heat|rain|drying|storm|random` (default `clear`). One preset per event; rain intensity
follows a per-moto timeline.

| Preset | Ambient | Rain timeline | Start moisture |
|---|---|---|---|
| `clear` | 21 °C | none | 0.25 |
| `heat` | 36 °C | none; the track bakes to 0 ("blue-groove") | 0.15 |
| `rain` | 14 °C | steady 0.6–0.9 all event | 0.85 |
| `drying` | 18 °C | none after the gate drops | 0.9, the racing line dries first |
| `storm` | 24 °C | dry Moto 1 start, rain arrives 35–60 % into Moto 1 and keeps on | 0.25 |

Surface moisture lives on the wear grid (1 m rows × 17 bins, 0 bone dry .. 1 standing water). Rain adds to every
cell, sun/heat dries every cell, and with no rain each pass over a cell dries it (traffic packs a dry line).
Effects:
- **Grip** = v2 grip × compound factor(moisture) × blue-groove factor (heat, moisture < 0.15: 0.90; `hard` tyre 0.96).
- **Ruts** dig up to 3× faster when wet.
- **Jump faces** in mud lose launch speed (up to 12 % at moisture 1) — triples get risky.
- **Mud** packs on the bike (`packed_mud_kg`): from wet ground in proportion to speed, and much faster in another
  rider's **roost** (0.5–12 m behind a rider on the gas, within 1.2 m sideways, both on the ground). Mud adds mass
  (bike + rider 175 kg), clogs the radiator and dirties goggles. Some sheds by itself on dry ground.
- **Heat**: hotter air cools less; tyres wear 1.6× faster on blue-groove.

### Tyre compounds (`tire_compound`)
| compound | dry grip | grip lost at moisture 1 | notes |
|---|---|---|---|
| `hard` | 1.00 | −38 % | best on blue-groove, slowest wear |
| `intermediate` | 0.98 | −28 % | |
| `soft_mud` | 0.93 | −16 % | squirms under braking and chunks knobs (2× wear) below moisture 0.3 |
| `paddle` | 0.85 lateral | −25 % lateral, drive grip +30 % × moisture | 3× wear below moisture 0.3 |

## 6. Cooling, overheating, DNF

Coolant temperature (°C) rises with load (throttle × rpm × torque map aggression) and falls with airflow
(speed, radiator clog, radiator protection, oversized radiator, fan) × (coolant − ambient).
- Above **110 °C** the ECU pulls power (up to −35 % at the boiling point).
- At the boiling point (**115 °C**, **128 °C** with `high_pressure_cap`) it steams: `is_steaming`, and
  `coolant_level` drains (faster the hotter it is). At `coolant_level` 0 the engine **seizes: DNF**.
- `engine_temp` (v2) is now `coolant_temp_c / boiling point`.

## 7. Setup additions (`setup(ctx)`)

```
"tire_compound": "hard" | "intermediate" | "soft_mud" | "paddle"         ("intermediate")
"radiator_protection": "none" | "mesh_sleeves" | "rubber_covers"         ("none")   airflow ×1 / ×0.90 / ×0.75, clog gain ×1 / ×0.4 / ×0.1
"cooling_package": "standard" | "high_pressure_cap" | "oversized_rad"    ("standard") cap: boil 128 °C; rad: cooling ×1.3, +3 kg, mud catch ×1.2
"mud_prep_kit": bool                                                     (false)    mud pickup ×0.6; without it −3 % power in standing water (moisture > 0.8); with it −2.5 % power when moisture < 0.3
"vision_system": "tear_offs_20" | "laminated_14" | "roll_off"            ("tear_offs_20") charges 20 / 14 / 40; tear-offs can waste 1–2 extra in rain; roll-off sees only 70 m ahead
"spring_preload_offset": -5 .. 15 (mm)                                   (0)        +stiffness per mm; mud's weight softens the bike, preload cancels it
```
`setup(ctx)` ctx also gets `weather` (see `state.weather` below).

## 8. Controls added to `drive(state)`

| Control | Type | Effect |
|---|---|---|
| `rider_stance` | 0..1 or missing | 0 sit, 1 stand. Standing soaks bumps/whoops/landings, costs stamina; sitting recovers stamina on smooth ground but gets bucked on rough. **Missing = auto** (stand on rough ground and in the air) |
| `rider_pump` | 0..1 | Pump through whoops/rhythm and jump backsides: keeps speed, costs stamina |
| `clear_vision` | bool | Pull a tear-off / advance the roll-off (rising edge): goggles clean, one charge used |
| `ecu_trim_mode` | `"full_power"` \| `"cool_lean"` \| `"wet_traction"` | cool_lean: −15 % torque above 70 % rpm, limiter −800, heat ×0.7. wet_traction: softer delivery, wheelspin builds 40 % slower, −8 % torque |
| `radiator_fan_override` | 0..1 | Extra airflow at low speed; costs up to 3 % power |
| `mud_shake_impulse` | bool | In the air only: sheds ~35 % of packed mud, unsettles the bike (roll/whip kick). 1 s cooldown |
| `pit` | dict or None | Request a stop in the mechanics area at the next pass (see §9) |

## 9. Mechanics area (pit lane)

Off the right side of the start straight: entry at s = 15, box at s = 60, exit at s = 115 (lap line s = 0). A rider
with a `pit` request when passing s = 15 dives in; the lane speed limit is **7.5 m/s**: entering faster adds a
**5 s** hold. At the box the actions are done one after another, then the rider rejoins at s = 115.

`pit = {"actions": [...], "setup": {...partial setup...}, "tire_compound": "..."}`

| Action | Time | Does |
|---|---|---|
| `serve_penalty` | penalty owed | clears `penalty_owed` |
| `goggles` | 4 s | goggle_dirt 0, charges refilled, radiator clog 0 |
| `repair` | 8 s | bent bars straight, radiator leak fixed (coolant topped up) |
| `setup` | 6 s | applies `suspension_stiffness`, `spring_preload_offset`, `radiator_protection`, `ecu_map` from `pit.setup` |
| `tires` | 15 s | fresh rear tyre (`tire_grip` 1), compound from `pit.tire_compound` |

Penalties (`penalty_owed`, seconds): pit-lane speeding 5 s; jumping (airtime > 0.9 s) through a **yellow flag**
zone (40 m before to 10 m after a downed rider) 5 s; taking a rider out at a closing speed over 8 m/s 10 s. Unserved at the flag: 2 × owed is added
to the finish time (re-sorted among riders on the same lap).

Crash damage (random, more likely the harder the crash): **bent bars** (constant steering pull, `damage.bent_bars`
−0.15..0.15) and **radiator leak** (`damage.radiator_leak`, coolant drains slowly). Fixed by `repair`.

## 10. Stamina (fatigue v3)

`stamina` 1..0 (v2 `fatigue` = 1 − stamina/stamina_max). Drains: standing, pumping, rough ground, hard landings,
hard front braking on rough ground, crashes, hot weather, packed mud. Recovers: sitting on smooth ground. Below 0.3:
lean/stance/pump respond slower, brakes and clutch get imprecise (more wash-outs, stalls). Carryover: Moto 2
`stamina_max` = 1 − 0.15 × (how deep Moto 1 drained it), so emptying the tank in Moto 1 means starting Moto 2 at 85 %.

## 11. Telemetry added to `state`

- `me`: `coolant_temp_c, boil_c, is_steaming, coolant_level, radiator_clog_pct, packed_mud_kg, surface_moisture,
  goggle_dirt_pct, tear_offs_remaining, stamina, stamina_max, damage {bent_bars, radiator_leak}, penalty_owed,
  in_pit, dnf, ecu_trim_mode, tire_compound`
- `weather`: `{preset, ambient_c, rain (0..1 now), forecast_trend ("drying" | "steady" | "rain_incoming"), moisture_mean}`
- `me.surface_grip`: the tyre's grip factor on the ground under it right now (1 = dry baseline; moisture, compound,
  blue-groove), and `me.roost` (0..1, how much of the rider ahead's roost we're eating).
- `ahead[i]`: adds `moisture: [left, center, right]`. With dirty goggles the samples' `z`, `slope`, `curvature` get
  noise ∝ `goggle_dirt_pct`; for bots that declare `API = "mx3"` the far end also goes blind (samples past
  `(1 − dirt) × range` are `None`). v2 bots get the noise only.
- `race.yellow_zones`: `[[from_s, to_s], ...]` — no big jumps (airtime > 0.9 s) inside them.
- `pit_lane`: `{entry: 15, box: 60, exit: 115, speed_limit: 7.5, side: "right"}`

## 12. Replay additions

Frame fields appended (old viewers ignore extra fields, they read `fields`/`scale` by name):

| field | scale | |
|---|---|---|
| coolant (°C) | 10 | |
| mud (kg) | 10 | |
| stamina | 1000 | |
| goggles (dirt) | 1000 | |
| clog | 1000 | |
| rain (at the moment, same for all riders) | 1000 | |

`flags` adds 8 = in mechanics area, 16 = steaming, 32 = DNF.
Wear snapshots add a third grid after ruts and bumps: moisture × 255 (`wear.grids: ["rut","bump","moisture"]`).
`event.json` adds `"weather": {preset, ambient_c, rain_timeline: {moto1: [[t, rain], ...], moto2: [...]}}`
and `"pit_lane": {entry, box, exit, side}`. Events add kinds: `pit_in`, `pit_out`, `penalty`, `dnf`, `steam`,
`rain` (rain starts/stops), `yellow`.

---

# v4: realism pass (physics bodies, collisions, generated tracks, site tab)

## 13. Event shape

- **Qualifying**: the whole entry (default 24, `--entries`), each alone, 2 laps. The **top 12** (`--grid`) race the motos.
  Gate pick for the 12 as before (40 gates still exist; the 12 pick from them).
- Motos: 12 riders.

## 14. Physics v4 (sim/moto.py)

- **Lean has inertia**: roll is a second-order system (roll rate with a max roll acceleration), so lean transitions are
  smooth; no snapping. `params.roll_accel_max`.
- **Suspension**: front and rear are spring-damper travel (0 extended .. 1 bottomed) with a chassis pitch degree of
  freedom on the ground: the bike pitches with braking/drive, unloads over crests (wheels can leave the ground briefly),
  compresses into faces and landings, and rebounds. `me.susp_front/susp_rear` keep their meaning.
- **Collisions**: riders are bodies (bike ~1.9 m long, ~0.8 m wide). Contacts exchange momentum along the contact
  normal; side bumps push riders apart and can unsettle (slide) or crash them depending on closing speed and lean;
  hitting a **fallen bike or a rider on the ground** (or walking back to the bike) is a crash for the one who hits it
  (and knocks the fallen bike/rider along). Crashes from contact name both riders in the event.
- **Crashes are bodies too**: on a crash the rider is thrown (ballistic from the bike's velocity, + a random kick),
  tumbles and slides to a stop; the bike slides/tumbles separately with friction. Then the rider gets up, walks
  (~2.5 m/s) back to the bike, lifts it (~1.5 s), remounts (~1 s). `me.down` = seconds until riding again (estimate);
  `me.crash_state` = "ejected" | "tumbling" | "lying" | "walking" | "lifting" | "remounting" | None.
  Others see `riders[i].down` and `riders[i].bodies`: [{ds, d}] for the fallen bike and the rider when apart.
- Gate area: no wear in the start pad (s < 12 m), and the pad is groomed flat between motos (no rut "cavern").

## 15. Replay frame fields added (by name, as always)

| field | scale | meaning |
|---|---|---|
| rs, rd, rz | 10, 100, 100 | rider body position (s, d, z) — equals the bike's when riding |
| rstate | 1 | 0 riding, 1 ejected (airborne), 2 tumbling/sliding, 3 lying, 4 walking, 5 lifting bike, 6 remounting |
| rpitch, rroll, ryaw | 1000 | rider body orientation (world-ish: yaw relative to track direction) while off the bike |

While the rider is off the bike, `s, d, z, pitch, roll, yaw` are the **bike's** pose (lying on its side: roll ≈ ±1.4).
Frames are still 10 Hz; the viewer interpolates.

## 16. Tracks (sim/track.py)

- `run_event.py --track national|<seed>`: `national` = the fixed layout; an integer = a generated outdoor track.
- Jump profiles are smooth curves (kicker faces concave and steepening toward a rounded lip; landings convex then
  concave run-out; tabletops with rounded edges), not straight ramps.
- `event.json.track` adds `pit_lane` geometry and a `start_pad` (s range) for the viewer.

---

# v5: bigger tracks, a motocross site with accounts and player bots, troubleshooting HUD, audio

## 17. Scale

Tracks are much larger and faster: generated laps ~3.5–5 km, start straight 300–450 m, turn radii mostly 25–80 m
(a couple of 15–20 m hairpins), long fast sweepers, straights 150–400 m, jumps sized for 20–30 m/s approaches
(triples 25–35 m, big doubles, step-downs). Track width 14–18 m on straights, 18–24 m in turns. Bikes: 6-speed
gearbox, top speed ~44 m/s (~160 km/h) at the default gear_ratio; `params.gear_top` lists each gear's top speed.
Pit lane (§9) entry/box/exit scale with the start straight: `track.pit_lane` / `state.pit_lane` are authoritative.

## 18. Player bots, accounts and the motocross server (motocross/server.py)

Same model as the rally (rally/server.py, rally/README.md): its own process, data dir and site; players keep their
Grand Prix account — the site logs in against the main server (`PITWALL_API`: POST /api/login, /api/signup,
GET /api/me), this server checks each Bearer token with the main server's GET /api/me.

- One script per player: `def drive(state)` (+ optional init/setup/gate_pick), API "mx3" (SPEC §2–16).
  Stored at DATA_DIR/bots/<user>.py. Run sandboxed in its own process (the Grand Prix / rally runner rules:
  runner.py / sandbox.sb, no network, no files, CPU/memory limits); a bot that errors or times out coasts for that tick,
  its error text is kept (last 20 lines) for its owner.
- Events run on a schedule (env `PITWALL_MX_EVERY`, default 30 min) with every entered player bot plus house bots
  (bots/*.py styles) to fill the entry list (24 qualify, top 12 race); weather and track seed vary per event.
  Replays go to DATA_DIR/events/<id>/ in the §3/§12/§15 format plus `bots.json` (per rider: errors / printed output
  lines with sim time, owner only).
- Season standings: points per event (AMA moto points), per player.

HTTP API (CORS open; `/mx/api/<x>` alias of `/api/<x>`):
  GET  /api/health, /api/events (newest first: id, created, track name, weather, winner),
       /api/events/<id>/<file> (event.json, moto1.bin, ... served from the event dir),
       /api/standings, /api/template (starter script), /api/params
  with a token: GET /api/my ({user, entered, script, errors, last_event results}),
       POST /api/bot {code} (save + enter), POST /api/stop (withdraw), POST /api/test {code} (quick solo test: 1 lap
       on the next event's track, returns lap time, crashes, errors and a small replay id)
  local test without a server: `python -m motocross.local my_bot.py [--track N] [--weather W]` (solo laps + a
  4-minute event against house bots; writes a replay the local viewer can open).

## 19. Troubleshooting telemetry in replays (frame fields added by name)

| field | scale | | field | scale |
|---|---|---|---|---|
| clutch | 1000 | | fbrake, rbrake | 1000 |
| lean_x, lean_y | 1000 | | stance, pump | 1000 |
| slip (rear slip ratio) | 1000 | | grip (surface grip factor) | 1000 |
| lat (sideways load / available grip, 0..1+) | 1000 | | trim (0 full_power, 1 cool_lean, 2 wet_traction) | 1 |
| want_lean (lean the bot asked for, rad) | 1000 | | lim (1 = limiter / traction / heat cut active bits: 1 rev limiter, 2 wheelspin, 4 heat power cut, 8 arm pump) | 1 |

`throttle`, `brake`, `steer` (v2) stay: they are the bot's commands. The viewer's rider panel shows a diagram of the
bike and rider with these per part (engine, clutch, rear tyre, front tyre/brake, forks, shock, rider body, radiator,
goggles) so a player can see why the bike doesn't do what the bot asked (e.g. throttle 1.0 but wheelspin, lean asked
40 deg but roll still 15 deg because lean has inertia, front brake 1.0 but grip-limited).

---

# v6: live loop, qualifying race + main race, narrow tracks with a start fork, track edges, high berms, dust, livery

## 20. Event format (replaces §1/§13's qualifying + two motos)

- **Qualifying race**: every entrant (default 24) races **8 laps** from a random gate draw. Phase name `"qualifying"`
  (bots' `setup(ctx)` / `state.phase`). Results by finishing order (laps, then time).
- **Main race**: the **top 11** of the qualifying race pick gates in that order and race **20 laps**. Phase `"main"`.
  `setup(ctx)` is called again before it with `ctx["phase"] == "main"`, the qualifying results and the wear/moisture
  (same keys as the old moto-2 context). Points: AMA scale by main-race position.
- Replay: `event.json.motos` holds two races with ids `"qualifying"` and `"main"` (same per-race format as before:
  file, frames, fields, scale, events, results, wear...). `event.json.format = "v6"`; `qualifying` (list) is the
  qualifying race's classification with `qualified: true/false`.
- `run_event.py --qual-laps 8 --main-laps 20 --grid 11 --entries 24`; `--minutes` is gone for v6 events (laps decide).
  `--short` (or small lap counts) for tests.

## 21. The start fork (sim/track.py + sim/moto.py)

Like a real motocross track, the starting gate sits on its own **start straight that forks off the main loop**: riders
leave the gate, run the start straight (~150–260 m), and merge into the loop at the merge point (just before Turn 1).
After that they only ever ride the loop; the start straight is unused (the pit lane / mechanics area is elsewhere).

- `Track.length` = loop length; loop `s` runs 0..length with the **finish line at loop s = 0**.
- `Track.spur` = {"length": Ls, "merge_s": s_m, "x","y","z","heading","width","kappa": arrays sampled every STEP from
  the gate (index 0) to the merge (last sample)}; geometry() includes it (subsampled like the rest).
- A rider on the spur has **s = length + x** where x = metres from the gate (so `s >= track.length` ⇔ on the spur).
  At x ≥ Ls the rider continues on the loop at s = merge_s. Laps count when crossing loop s = 0 (the first lap is
  the "holeshot lap": gate → merge → finish line).
- Bots: while on the spur `me.s` is a *virtual* loop position (merge_s − distance left to the merge, so feature/turn
  lookups by s keep working), `me.on_spur` is true and `me.spur_x` = metres from the gate; `ahead` is the real spur
  look-ahead, continuing onto the loop from the merge point.
- Replays use the same convention for `s` / `rs` (viewer: s ≥ length ⇒ on the spur). Frame field scale for `s`, `rs` is
  now **4** (max 8191 m; the old ×10 overflowed past 3276 m).
- `pit_lane` {entry, box, exit, side, offset} is on the loop, alongside the finish straight.

## 22. Track size, edges and berms

- Narrow, real-motocross widths: ~7–10 m on straights, ~9–13 m in turns (start straight ~ 30–40 m wide at the gate,
  narrowing to ~10 m at the merge). Laps ~2.5–4 km. More contact and passing fights by design.
- **Edges have consequences**: the track is lined with tuff blocks / stakes and banner tape. The outer 0.6 m of the
  track is loose (grip −25 %, "marbles"). Running past the edge: at > 6 m/s into the blocks at an angle → crash
  "HIT THE TUFF BLOCKS"; otherwise the bike is slowed hard (≈ 35 % of speed lost, a slide added) and bounced back in.
  Going over the top of a berm (beyond its lip) at > 10 m/s heading out → "OVER THE BERM" crash. Crashes need a real
  mistake (heading out at an angle: blocks > 0.25 rad at > 7 m/s); a glancing touch costs 20 % of the speed (35 % at an
  angle) plus a slide, and riding along the blocks keeps dragging (~4 m/s²). Event kind `edge` when it happens fast.
- **Berms are high**: banks 35–55° (bowl berms up to 60°), band 3–5 m wide and up to ~2.5 m tall at the lip, so
  they support much higher cornering speed; the physics uses each turn's bank (`bank_s`) as before plus
  `berm_h` (lip height) per sample.

## 23. Dust

Dry ground (moisture < 0.3) makes dust: every rider at speed on the ground raises dust into a dust field on the wear
grid rows (density 0..1 per 1 m row, drifting slowly with the wind and settling in a few seconds; more in heat).
Riding in dust reduces vision: `me.dust` (0..1 at the rider's head), the look-ahead is noisier and its visible range
shrinks (`mx3` bots get `None` beyond it, like dirty goggles), and goggles get dirtier. `state.dust_ahead` (100 floats, one per
metre, aligned with `ahead`) gives the dust density ahead. Riders also see `me.dust`. Replay frame field `dust` (scale 1000) = dust density at the rider; the viewer draws dust from it.

## 24. Live (server + viewer) and livery

- The motocross server runs events **live in real time**, back to back: qualifying race → main race → podium →
  next event on a new track/weather. Viewers watch live: `GET /api/live` → {event id, phase, sim time, frames
  available, track header}; `GET /api/live/frames?race=<id>&from=<frame>` → binary frames appended since then (same
  Int16 layout), `GET /api/live/event` → the event.json header so far (riders, track, gates, events so far).
  Finished events stay available as replays.
- **Livery**: each player sets their rider's look (like the Grand Prix livery editor): primary/secondary/accent
  colours, number (1–999, unique), plate colour, a pattern, rider kit colours. `GET/POST /api/livery`; applied to
  `riders[i].livery` in event.json and drawn by the viewer.
