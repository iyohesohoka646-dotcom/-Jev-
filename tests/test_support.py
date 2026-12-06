"""Offline test fixtures; optionally use installed Lua when Lupa is unavailable."""
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

from lua.live_bridge import LiveLuaBridge

ROOT = Path(__file__).resolve().parents[1]
HAS_LUPA = importlib.util.find_spec("lupa") is not None
LUA = shutil.which("texlua") or shutil.which("lua5.4") or shutil.which("lua")
HAS_LUA = HAS_LUPA or LUA is not None


class PipeTestBridge(LiveLuaBridge):
    """Test-only replacement for the Lupa JSON transport; all B logic is unchanged."""
    def __init__(self, *, seed=20261205):
        self.directory = tempfile.TemporaryDirectory(prefix="governance-lua-test-")
        wrapper = Path(self.directory.name) / "rpc.lua"
        wrapper.write_text('''
local root=arg[1]
package.path=root..'/?.lua;'..root..'/?/init.lua'
local JSON=require('lib.json')
local kernel=assert(loadfile(root..'/main.lua','t'))()
for line in io.lines() do
  local ok,response=pcall(function()
    local request=JSON.decode(line)
    return assert(kernel[request.method])(table.unpack(request.args or {}))
  end)
  if ok then io.write((response:gsub('\\n',' '))..'\\n')
  else io.write(JSON.encode({_transport_error=tostring(response)})..'\\n') end
  io.flush()
end
''', encoding="utf-8")
        self.process = subprocess.Popen([LUA, str(wrapper), str(ROOT / "lua_kernel")],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.PIPE, text=True, encoding="utf-8", bufsize=1)
        self.reset(seed)

    def _call(self, name, *args):
        self.process.stdin.write(json.dumps({"method": name, "args": list(args)}, ensure_ascii=False) + "\n")
        self.process.stdin.flush()
        line = self.process.stdout.readline()
        if not line:
            raise RuntimeError("Lua test process stopped: " + self.process.stderr.read())
        data = json.loads(line)
        if "_transport_error" in data:
            raise RuntimeError(data["_transport_error"])
        return data

    def close(self):
        self.process.stdin.close()
        self.process.wait(timeout=5)
        self.process.stdout.close()
        self.process.stderr.close()
        self.directory.cleanup()


def make_bridge():
    return LiveLuaBridge() if HAS_LUPA else PipeTestBridge()


def close_bridge(bridge):
    close = getattr(bridge, "close", None)
    if close:
        close()


def native_source(agent="ministry_finance", *, batch=1, actions=None):
    actions = actions or [
        {"candidate_id": "industrial", "label": "优先工业", "action_type": "budget_allocation",
         "params": {"allocations": {"ministry_industry": 60, "ministry_agriculture": 40}, "fiscal_spend": 100},
         "goal": "发展工业", "evidence": {"available_money": 100}},
        {"candidate_id": "food", "label": "优先粮食", "action_type": "budget_allocation",
         "params": {"allocations": {"ministry_industry": 40, "ministry_agriculture": 60}, "fiscal_spend": 100}},
    ]
    return {"ok": True, "agent_id": agent,
            "version_guard": {"candidate_batch_id": batch, "decree_version": 9,
                              "relevant_decrees": {"decree_1": 2}},
            "view": {"agent_id": agent, "agent_name": "测试主体", "tick": 2,
                     "context": {"responsibilities": ["管理预算"], "personality": {"risk_aversion": 0.6},
                                 "jurisdiction": ["industrial"]},
                     "visible_state": {"macro": {"treasury_available": 100}, "accounts": {},
                                       "active_decrees": [{"id": "decree_1", "version": 2,
                                           "raw_text": "优先工业，同时保障粮食。", "goals": ["boost_industrial_output"],
                                           "hard_constraints": [{"type": "min_food_budget", "limit": 35}],
                                           "soft_priorities": {"industrial_priority": 0.9, "food_security_priority": 0.2},
                                           "scope": {"agents": [agent], "regions": ["industrial"]}}]}},
            "candidates": actions}
