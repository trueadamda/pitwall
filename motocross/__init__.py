"""PITWALL Motocross: a separate division (SPEC.md). Outdoor nationals with weather, player bots, scheduled events.

  motocross/sim/          physics, tracks, weather
  motocross/run_event.py  one event (CLI, and run() for the server)
  motocross/botproc.py    player bots in sandboxed processes
  motocross/server.py     the motocross server: accounts via the main server, schedule, replays, standings
  motocross/local.py      test a bot at home: python -m motocross.local my_bot.py
"""
