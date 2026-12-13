# Installing the motocross server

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

CPU: an event is one worker process plus one process per player bot; with 12 player bots a 30-minute event takes
about 6-8 minutes of wall time on 4 cores (a house-only event ~3-4). Disk: ~15 MB per event (PITWALL_MX_KEEP).
