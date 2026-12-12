# PITWALL Supercross: prototype

A concept for a supercross / motocross mode on Pitwall. Bots are Python files with `drive(state)` at 20 Hz, like
Pitwall's own. It runs locally only: nothing here touches the live site.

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
