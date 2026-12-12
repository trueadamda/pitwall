# PITWALL Supercross: prototype

A concept for a supercross / motocross mode on Pitwall. Bots are Python files with `drive(state)` at 20 Hz, like
Pitwall's own. It runs locally only: nothing here touches the live site.

## v3: outdoor national with weather (current)

The current mode is the 40-rider outdoor national (`run_event.py`, SPEC.md sections 1-12): qualifying, gate pick,
two 30:00 + 2 motos, AMA points. v3 adds weather (`--weather clear|heat|rain|drying|storm|random`), coolant and
boil-over DNFs, mud and roost, radiator clog, goggles and tear-offs, the mechanics area (pit stops, penalties,
yellow flags), crash damage, and stamina. Bot API `mx3`: SPEC.md sections 5-12.

```
python -I run_event.py --weather storm                    # full event -> viewer/events/<id>/
python -I run_event.py --minutes 4 --id wx-rain --weather rain   # short test event
python -I run_event.py --solo adaptive --laps 3 --weather heat   # one bot alone
python -I tools/serve.py 8793                             # then open http://127.0.0.1:8793/?event=wx-rain
```

Viewer: `?event=<id>&phase=qualifying|moto1|intermission|moto2|overall&t=<s>&cam=director|tv|side|chase|heli|onboard`,
`?quality=low` for slower GPUs. Event replays are generated, not committed (`viewer/events/` is ignored).

The shared bot code for tuned/steady/adaptive lives in `bots/src/` (edit `family.py` or a header, then
`bash bots/src/gen.sh`). `basic` is the greedy control bot and stays on API v2.

The sections below describe the v1 stadium prototype (`run_race.py`, `viewer/supercross.html`).

## Watch a race

Start the local site (from this folder), then open http://127.0.0.1:8793/

```powershell
python -I "Z:\claude work\pitwall_suggestions\motocross\tools\serve.py" 8793
```

Controls: play/pause (or space), the timeline (red marks are crashes), speed, and the camera: **Director**
(follows the leader or the closest battle, and cuts to a rider just before a crash or big air) or one rider.

## Run a new race

Writes `viewer/replays/race.json`, which the site plays. Reload the page afterwards.

```powershell
python -I "Z:\claude work\pitwall_suggestions\motocross\run_race.py"
```

Options: `--riders tuned,careful,basic,tuned,careful,basic` (bot file names in `bots/`), `--laps 4`,
`--solo tuned --laps 3` (one bot alone: prints lap times and crashes, no replay).

## What's in it

| Path | What it is |
|---|---|
| `sim/track.py` | The stadium track: straights and turns, jumps (tabletop, triple, rhythm bumps, whoops, step-up, big double), banked berms |
| `sim/moto.py` | Physics and race loop: lean vs grip, berms, engine and brakes, jumps and landings, air pitch control, scrubs, crashes, traffic |
| `bots/basic.py` | "Make it go fast": throttle pinned, even in the air, so it loops out |
| `bots/careful.py` | Rolls every jump, brakes early: safe but slow |
| `bots/tuned.py` | Simulates each jump to pick a take-off speed, flies the bike to match the landing, scrubs, rides the berms |
| `viewer/` | The website: side-on broadcast view, timing tower, track map, banners, telemetry |
| `tools/serve.py` | The local server for the site |

## Bot API

`drive(state)` returns `throttle`, `front_brake`, `rear_brake` (0..1), `lean` (-1..1, a fraction of the 52°
maximum) and `scrub` (0..1). `state` has `me` (position along/across the track, speed, lean, pitch, airborne, ...),
`ahead` (the next 120 m: height, slope, curvature, width, berm bank), `riders` (others within 60 m), `race`
and `params`. Optional `init(track, params)` gets the whole track once.

In the air, throttle lifts the nose and rear brake drops it. Landings are judged on pitch against the landing
slope and on impact speed: too far off and it's a crash (nose-dive, looped out, cased it, flat landing).
