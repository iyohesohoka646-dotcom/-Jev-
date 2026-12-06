# B stage: offline finance loop

This document describes the original isolated finance example. The integrated
web game now starts with `npm start` and uses the explicit local strategy by
default; see README.md and docs/integration-protocol.md. This example does not
change the web game's world.

From the repository root with Python 3.11+:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-b.txt
.\.venv\Scripts\python.exe -B -m examples.offline_finance
.\.venv\Scripts\python.exe -B -m unittest discover -s tests -v
```

The example uses a fixed model answer and an in-memory Python stand-in for Lua.
It opens no sockets and needs no credentials. It demonstrates clock progress
during a pending reply, pause, revalidation after a confirmed decree update,
and an exactly-once mock settlement. A committed choice reserves funds;
settlement is a subsequent simulation action.

- A sends its native view, candidates and version_guard. Use the shared pure
  adapter to build DecisionPacket; the raw generate_candidates response is not
  itself a DecisionPacket. The adapter preserves actual policy and role context.
- B uses DecisionRunner with a DecisionClient and a LuaBridge. The bridge
  receives the original request plus the selected candidate ID. In production,
  Lua resolves the original candidate, checks current dependencies and funds,
  and returns a queued, committed, or rejected receipt. Only Lua writes world
  state. Model timeout uses wall time, independent of the simulation clock.
- C can use the existing RuntimeEvent schema to display model start, selection,
  and queueing. Only actual Lua WorldEvents should display budget or plan
  changes. An offline run is not proof of actual Lua commit or live Jev behavior.

Use a fresh runner/session on game reset; the bridge rejects stale run IDs. The
integrated host additionally cancels the old run, coalesces per-agent work and
validates every returned choice before applying it to Lua. Provider failures
remain failures; local strategy is an explicit mode, not a disguised Jev answer.
