-- lib/json.lua
-- 确定性纯 Lua JSON 编解码器（兼容 dkjson.encode / dkjson.decode 接口）
-- 特点：对象 Key 严格按字典序排序输出，保证同种子 100% 可回放（红线 5）

local M = {}

local ok_dk, dkjson = pcall(require, "dkjson")

local function escape_str(s)
  return (s:gsub('[\\"\b\f\n\r\t%z\001-\031]', function(c)
    local map = {
      ['\\'] = '\\\\', ['"'] = '\\"', ['\b'] = '\\b',
      ['\f'] = '\\f', ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t'
    }
    return map[c] or string.format('\\u%04x', c:byte())
  end))
end

local function is_array(t)
  local n = 0
  local max_i = 0
  for k, _ in pairs(t) do
    if type(k) ~= "number" or k <= 0 or math.floor(k) ~= k then
      return false, 0
    end
    n = n + 1
    if k > max_i then max_i = k end
  end
  if n == 0 then
    -- 空表若带 __is_array 标记则编码为 []，否则为 {}
    return t.__is_array == true, 0
  end
  return max_i == n, n
end

local function sorted_keys(t)
  local keys = {}
  for k, _ in pairs(t) do
    if k ~= "__is_array" then
      keys[#keys + 1] = tostring(k)
    end
  end
  table.sort(keys)
  return keys
end

local function encode_val(v, indent, level)
  local tv = type(v)
  if v == nil then
    return "null"
  elseif tv == "boolean" then
    return v and "true" or "false"
  elseif tv == "number" then
    if v ~= v or v == math.huge or v == -math.huge then
      return "null"
    end
    if math.floor(v) == v and math.abs(v) < 1e15 then
      return string.format("%d", v)
    end
    return string.format("%.6g", v)
  elseif tv == "string" then
    return '"' .. escape_str(v) .. '"'
  elseif tv == "table" then
    local arr, count = is_array(v)
    local pad = indent and string.rep(" ", indent * (level + 1)) or ""
    local pad_end = indent and string.rep(" ", indent * level) or ""
    local sep = indent and ",\n" or ","
    local colon = indent and ": " or ":"
    if arr then
      if count == 0 then return "[]" end
      local parts = {}
      for i = 1, count do
        parts[i] = pad .. encode_val(v[i], indent, level + 1)
      end
      if indent then
        return "[\n" .. table.concat(parts, sep) .. "\n" .. pad_end .. "]"
      end
      return "[" .. table.concat(parts, ",") .. "]"
    else
      local keys = sorted_keys(v)
      if #keys == 0 then return "{}" end
      local parts = {}
      for i = 1, #keys do
        local k = keys[i]
        local raw_val = v[k]
        if raw_val == nil then raw_val = v[tonumber(k)] end
        parts[#parts + 1] = pad .. '"' .. escape_str(k) .. '"' .. colon .. encode_val(raw_val, indent, level + 1)
      end
      if indent then
        return "{\n" .. table.concat(parts, sep) .. "\n" .. pad_end .. "}"
      end
      return "{" .. table.concat(parts, ",") .. "}"
    end
  else
    error("Unsupported JSON type: " .. tv)
  end
end

function M.encode(val, opts)
  local indent = (opts and opts.indent) and 2 or nil
  return encode_val(val, indent, 0)
end

-- 简易递归下降 JSON 解码器（若存在 dkjson 则优先用 dkjson.decode）
local function decode_fallback(str)
  local pos = 1
  local len = #str

  local function skip_ws()
    while pos <= len do
      local c = str:sub(pos, pos)
      if c == " " or c == "\t" or c == "\r" or c == "\n" then
        pos = pos + 1
      else
        break
      end
    end
  end

  local parse_value

  local function parse_string()
    pos = pos + 1 -- skip opening quote
    local res = {}
    while pos <= len do
      local c = str:sub(pos, pos)
      if c == '"' then
        pos = pos + 1
        return table.concat(res)
      elseif c == "\\" then
        pos = pos + 1
        local esc = str:sub(pos, pos)
        local map = { ['"'] = '"', ['\\'] = '\\', ['/'] = '/', b = '\b', f = '\f', n = '\n', r = '\r', t = '\t' }
        if map[esc] then
          res[#res + 1] = map[esc]
          pos = pos + 1
        elseif esc == "u" then
          local hex = str:sub(pos + 1, pos + 4)
          local code = tonumber(hex, 16) or 32
          if code < 128 then
            res[#res + 1] = string.char(code)
          elseif code < 2048 then
            res[#res + 1] = string.char(192 + math.floor(code / 64), 128 + (code % 64))
          else
            res[#res + 1] = string.char(
              224 + math.floor(code / 4096),
              128 + (math.floor(code / 64) % 64),
              128 + (code % 64)
            )
          end
          pos = pos + 5
        else
          error("Invalid escape at pos " .. pos)
        end
      else
        res[#res + 1] = c
        pos = pos + 1
      end
    end
    error("Unterminated string")
  end

  local function parse_number()
    local s, e = str:find("^%-?%d+%.?%d*[eE]?[%+%-]?%d*", pos)
    if not s then error("Invalid number at pos " .. pos) end
    local num = tonumber(str:sub(s, e))
    pos = e + 1
    return num
  end

  local function parse_array()
    pos = pos + 1
    local arr = {}
    skip_ws()
    if str:sub(pos, pos) == "]" then
      pos = pos + 1
      return arr
    end
    while true do
      skip_ws()
      arr[#arr + 1] = parse_value()
      skip_ws()
      local c = str:sub(pos, pos)
      if c == "]" then
        pos = pos + 1
        return arr
      elseif c == "," then
        pos = pos + 1
      else
        error("Expected ',' or ']' at pos " .. pos)
      end
    end
  end

  local function parse_object()
    pos = pos + 1
    local obj = {}
    skip_ws()
    if str:sub(pos, pos) == "}" then
      pos = pos + 1
      return obj
    end
    while true do
      skip_ws()
      if str:sub(pos, pos) ~= '"' then error("Expected string key at pos " .. pos) end
      local k = parse_string()
      skip_ws()
      if str:sub(pos, pos) ~= ":" then error("Expected ':' at pos " .. pos) end
      pos = pos + 1
      skip_ws()
      obj[k] = parse_value()
      skip_ws()
      local c = str:sub(pos, pos)
      if c == "}" then
        pos = pos + 1
        return obj
      elseif c == "," then
        pos = pos + 1
      else
        error("Expected ',' or '}' at pos " .. pos)
      end
    end
  end

  parse_value = function()
    skip_ws()
    local c = str:sub(pos, pos)
    if c == '"' then return parse_string()
    elseif c == "{" then return parse_object()
    elseif c == "[" then return parse_array()
    elseif str:sub(pos, pos + 3) == "true" then pos = pos + 4; return true
    elseif str:sub(pos, pos + 4) == "false" then pos = pos + 5; return false
    elseif str:sub(pos, pos + 3) == "null" then pos = pos + 4; return nil
    else return parse_number()
    end
  end

  return parse_value()
end

function M.decode(str)
  if ok_dk and dkjson and dkjson.decode then
    return dkjson.decode(str)
  end
  return decode_fallback(str)
end

-- 工具：浅拷贝与确定性排序键遍历辅助
function M.sorted_keys(t)
  return sorted_keys(t)
end

return M
