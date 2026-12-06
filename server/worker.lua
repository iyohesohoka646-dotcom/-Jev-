local json = require("lib.json")
local dispatch = dofile("../server/dispatch.lua")

io.stdout:setvbuf("no")
for line in io.lines() do
  local ok, response = pcall(dispatch, line)
  if not ok then response = json.encode({ error = tostring(response) }) end
  io.write("GAME ", response, "\n")
  io.flush()
end
