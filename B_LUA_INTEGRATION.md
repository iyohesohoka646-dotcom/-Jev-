# B / 独立 Lua 桥接示例

网页主运行链已由 Node 持有唯一 Lua 世界，并通过 Python JSONL worker 完成决策。启动网页请看 README.md；本文的 Lupa 示例只用于独立开发和回归，它有自己的世界，不会修改网页里的对局。

A owns all world state. This standalone bridge embeds one Lua 5.4 runtime per
example session via Lupa. It loads lua_kernel/main.lua. The example uses a fixed,
offline decision provider; the web game does not require Lupa.

From the repo root, on Windows PowerShell, with a project-local Python 3.12 venv:

    uv pip install --only-binary=:all: --python .\.venv\Scripts\python.exe -r requirements-b-lua.txt
    .\.venv\Scripts\python.exe -B -m examples.live_finance
    .\.venv\Scripts\python.exe -B -m unittest discover -s tests -v

The example uses Lua to create the two departmental requests, generates a real
ministry_finance packet, selects its balanced candidate, and resumes the paused
world. At resume, the balance is still 100, held funds are 100, and available
funds are 0. The balance falls after a game day as A settles project expenses.
The printed ledger and reservation IDs come from Lua, not the model.

For standalone bridge development, keep one LiveLuaBridge on its owning event-loop
thread. Use make_packet(), DecisionRunner.run(), set_paused(), and step_tick().
Read the final receipts from ResumeResult.decisions or receipt(request_id);
the earlier DecisionOutcome remains a snapshot (queued is not committed).
Mixed AI queue results are correlated by A's decision_receipts and request IDs,
not by assuming every queue item belongs to this bridge. Never let web requests
choose a Lua file or pass Lua code. Production orchestration is in server/ and
services/decision_worker.py; it shares the existing Node-owned world.
