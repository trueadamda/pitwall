# Installing the motocross server (live)

Same model as the rally (rally/README.md): its own service and data dir next to the Grand Prix server, which it asks
who a token belongs to (`GET /api/me`).

1. Copy the repo to `/opt/pitwall-mx/app` (e.g. `git archive main | tar -x -C /opt/pitwall-mx/app`).
2. `mkdir -p /var/lib/pitwall-mx && cp motocross/deploy/pitwall-mx.env.example /etc/pitwall-mx.env && chmod 600 /etc/pitwall-mx.env`;
   set `PITWALL_MAIN_API` to the Grand Prix server's local port.
3. **Sandbox (Linux):** run the service as root (the default unit) and create the unprivileged bot account once:
   `useradd --system --no-create-home --shell /usr/sbin/nologin bot`. Bot processes then run as `bot` (which can't read
   `/var/lib/pitwall-mx` or `/etc`: keep the data dir `chmod 700`), with rlimits (no file writes, 1 GB address space,
   CPU seconds, 64 files, setsid) and the Python audit guard (no network, processes, ctypes, signals, file writes, file
   reads outside Python's own library). Without root or without the `bot` user only the rlimits and the guard apply:
   fine for testing, not for strangers' code. macOS uses `sandbox.sb` via sandbox-exec like the Grand Prix.
   (`PITWALL_BOT_USER` picks another account name.)
4. `cp motocross/deploy/pitwall-mx.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now pitwall-mx`
   (if `pitwall.service` uses another Python, edit `ExecStart`; numpy is the only dependency).
5. `curl -s http://127.0.0.1:18768/api/health`, then publish the port (Funnel / proxy) and point the motocross site's
   config at it. Admin accounts of the Grand Prix server can start an event at once: `POST /api/admin/run`.

The server runs events back to back in **real time** (SPEC section 24): qualifying race (8 laps) -> 2.5 min break ->
main race (20 laps, top 11) -> 3 min podium -> next event (new track seed / weather). An event takes about 1.5-2 hours (laps are ~2.5-3 min on the current tracks: 8 + 20 laps plus breaks).
A worker process per event (started ~1 minute before the podium ends) plus one sandboxed process per player bot;
a worker needs about 1/20 to 1/40 of a core for the sim itself (house bots only), more with many player bots.
Disk: ~15 MB per event (PITWALL_MX_KEEP). Check on it: `curl -s http://127.0.0.1:18768/api/live` (phase, frames,
`lag_s` = how far the sim is behind the wall clock: the worker logs when it passes 2 s, see /var/lib/pitwall-mx/jobs/<id>.log).
`POST /api/admin/run` (admin) ends the running event and starts the next one at once.

## Running it live on your own machine (no main server, no account)

```
python -m motocross.server --local            # full length: 8 + 20 laps, 45 s breaks
python -m motocross.server --local --quick    # 2 + 3 laps, 20 s breaks: to see the loop work
PITWALL_MX_QUAL_LAPS=3 PITWALL_MX_MAIN_LAPS=5 python -m motocross.server --local     # any lap counts
```

`--local` starts the live loop at once on 127.0.0.1:18768 (`PORT=`), keeps its data in `./data/motocross-local`
(`PITWALL_DATA=`), and logs everybody in as the admin account `dev` (`POST /api/login` / `/api/signup` / `GET /api/me`
work without a token check, so the site can point `PITWALL_API` at this server). The field is house bots only, unless
you drop scripts into `data/motocross-local/bots/<name>.py` (or `POST /api/bot` as `dev`); scripts are read at the start
of each event. Other knobs: `PITWALL_MX_ENTRIES` (24), `PITWALL_MX_GRID` (11), `PITWALL_MX_BREAK` / `PITWALL_MX_PODIUM`
(seconds). Then serve the site (the viewer polls `/api/live`, `/api/live/event`, `/api/live/frames?race=&from=`,
`/api/live/wear?race=&from=`):

```
python -I motocross/tools/serve.py 8793       # the local site: http://127.0.0.1:8793/mx/
```

Test a bot without waiting for the loop: `python -m motocross.local my_bot.py` (solo laps + a short event, faster than
real time). Batch event without the server: `python -I motocross/run_event.py --qual-laps 2 --main-laps 3 --id quick`.

## Running it live on a deployed host

Use the service above (steps 1-5; no `--local`). Livery: players set theirs on the site (`GET/POST /api/livery`,
stored in `/var/lib/pitwall-mx/livery/<user>.json`, numbers 1-999 unique among players). The site's live page needs only
the public URL of this server (Funnel / proxy) since it just polls the GET endpoints; `X-Frame-*` response headers are
CORS-exposed. Behind a proxy do not cache `/api/live*` and let it pass `Accept-Encoding: gzip` (frames are gzipped).

