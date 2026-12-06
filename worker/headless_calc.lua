-- PoB2 Build Studio — Persistent Warm Headless LuaJIT Calculation & AutoConfig Daemon
-- Executed with cwd = /opt/PathOfBuilding-PoE2/src
-- Boots HeadlessWrapper.lua ONCE at startup, prints __POB2_READY__, then reads either:
--   1) JSON command line: {"op":"calc|autoconfig_inspect|autoconfig_plan|autoconfig_apply|autoconfig_compare|autoconfig_export", ...}
--   2) Legacy TSV line: "<xml_path>\t<what_if_path>"
-- Writes "__POB2_RESULT__<json>\n" or "__POB2_ERROR__<message>\n" per request.

package.path = "./?.lua;./?/init.lua;../runtime/lua/?.lua;../runtime/lua/?/init.lua;" .. package.path

if not pcall(require, "lua-utf8") then
  package.preload["lua-utf8"] = function()
    return {
      reverse = string.reverse,
      gsub = string.gsub,
      find = string.find,
      sub = string.sub,
      len = string.len,
      lower = string.lower,
      upper = string.upper,
      byte = string.byte,
      char = string.char,
      match = string.match,
      gmatch = string.gmatch,
    }
  end
end

local function scriptDir()
  local info = debug.getinfo(1, "S")
  local src = info and info.source or ""
  local path = src:match("^@(.+)[/\\][^/\\]+$")
  return path or "/app"
end

local function readFile(path)
  if not path or path == "" then return "" end
  local f = io.open(path, "r")
  if not f then return "" end
  local content = f:read("*a")
  f:close()
  return content or ""
end

local function jsonEscape(s)
  return tostring(s or "")
    :gsub("\\", "\\\\")
    :gsub('"', '\\"')
    :gsub("\n", "\\n")
    :gsub("\r", "\\r")
    :gsub("\t", "\\t")
end

local function numOrZero(v)
  local n = tonumber(v)
  if not n or n ~= n or n == math.huge or n == -math.huge then return 0 end
  return n
end

-- Capture CLI flag BEFORE HeadlessWrapper/Launch.lua mutates global `arg`
local IS_DAEMON = (arg and arg[1] == "--daemon")

-- Boot PathOfBuilding-PoE2 HeadlessWrapper ONCE
local requestPath = os.getenv("POB2_REQUEST_PATH")
if requestPath and requestPath ~= "" then
  local gc = collectgarbage
  collectgarbage = function(action, value)
    if action == "setpause" then return gc(action, math.min(value, 130)) end
    return gc(action, value)
  end
  gc("setpause", 130)
  gc("setstepmul", 250)
  dofile("HeadlessWrapper.lua")
  collectgarbage = gc
  assert(build, "Headless PoB did not initialize")
  local zlib = require("zlib")
  function Inflate(bytes)
    return (zlib.inflate()(bytes))
  end
  function Deflate(bytes)
    return (zlib.deflate()(bytes, "finish"))
  end
  table.unpack = table.unpack or unpack
  local here = scriptDir()
  local workbench = dofile(here .. "/workbench.lua")
  local request = assert(require("dkjson").decode(readFile(requestPath)))
  local result = workbench.run(request, function() return dofile(here .. "/autoconfig_engine.lua") end)
  result.pob_version = launch.versionNumber
  print("__POB2_JSON_START__")
  print(workbench.encode(result))
  return
end

do
  local gc = collectgarbage
  collectgarbage = function(action, value)
    if action == "setpause" then return gc(action, math.min(value, 130)) end
    return gc(action, value)
  end
  gc("setpause", 130)
  gc("setstepmul", 250)
  dofile("HeadlessWrapper.lua")
  collectgarbage = gc
end

local zlib = require("zlib")
if not Inflate then
  function Inflate(bytes)
    return (zlib.inflate()(bytes))
  end
end
if not Deflate then
  function Deflate(bytes)
    return (zlib.deflate()(bytes, "finish"))
  end
end
table.unpack = table.unpack or unpack

local dkjson = require("dkjson")
local here = scriptDir()
local autoconfig = dofile(here .. "/autoconfig_engine.lua")
local workbench = dofile(here .. "/workbench.lua")

-- Native ConfigTab customModsList helper (replaces legacy build.configTab.input.customMods mutations)
local function withNativeCustomMod(modLine, fn)
  local ct = build.configTab
  local cs = ct.configSets[ct.activeConfigSetId]
  if not cs.customModsList then
    cs.customModsList = { { title = "Default", enabled = true, text = "" } }
  end
  local tempBlock = { title = "__WhatIfProbe__", enabled = true, text = modLine }
  table.insert(cs.customModsList, tempBlock)
  ct:BuildModList()
  build.buildFlag = true
  runCallback("OnFrame")

  local ok, res = pcall(fn)

  -- Remove temporary block and restore cleanly
  for i = #cs.customModsList, 1, -1 do
    if cs.customModsList[i] == tempBlock then
      table.remove(cs.customModsList, i)
      break
    end
  end
  ct:BuildModList()
  build.buildFlag = true
  runCallback("OnFrame")

  if not ok then error(res) end
  return res
end

local function loadXml(xmlPath)
  local xmlText = readFile(xmlPath)
  if not xmlText or xmlText == "" or not xmlText:find("<PathOfBuilding", 1, true) then
    error("Invalid or empty PoB2 XML file.")
  end
  launch.promptMsg = nil
  loadBuildFromXML(xmlText, "StudioBuild")
end

local function collectDefences(out)
  return {
    TotalEHP = math.floor(numOrZero(out.TotalEHP) * 100 + 0.5) / 100,
    Life = math.floor(numOrZero(out.Life) * 100 + 0.5) / 100,
    EnergyShield = math.floor(numOrZero(out.EnergyShield) * 100 + 0.5) / 100,
    PhysicalMaximumHitTaken = math.floor(numOrZero(out.PhysicalMaximumHitTaken) * 100 + 0.5) / 100,
    FireMaximumHitTaken = math.floor(numOrZero(out.FireMaximumHitTaken) * 100 + 0.5) / 100,
    ColdMaximumHitTaken = math.floor(numOrZero(out.ColdMaximumHitTaken) * 100 + 0.5) / 100,
    LightningMaximumHitTaken = math.floor(numOrZero(out.LightningMaximumHitTaken) * 100 + 0.5) / 100,
    ChaosMaximumHitTaken = math.floor(numOrZero(out.ChaosMaximumHitTaken) * 100 + 0.5) / 100,
  }
end

local function evaluateBuild(xmlPath, whatIfPath, includeFlasksOff, includeGroups, overrides)
  loadXml(xmlPath)
  -- Scenario (Go deeper): validated flat config overrides, applied to the active ConfigSet before evaluating.
  local appliedOverrides = autoconfig.applyOverrides(overrides)

  local out = build.calcsTab.mainOutput or {}
  local baseCombined = numOrZero(out.CombinedDPS or out.TotalDPS)
  local baseEhp = numOrZero(out.TotalEHP)

  local groups = {}
  if includeGroups ~= false then
    local socketGroups = build.skillsTab.socketGroupList or {}
    local calcFunc = build.calcsTab:GetMiscCalculator()
    autoconfig.withoutFullDpsRollup(function()
    for idx, sg in ipairs(socketGroups) do
    if sg.enabled ~= false and sg.displaySkillList and #sg.displaySkillList > 0 then
      local oldActive = sg.mainActiveSkill
      for aIdx, active in ipairs(sg.displaySkillList) do
        sg.mainActiveSkill = aIdx
        -- useFullDPS=false: skip the per-call Full DPS rollup (see withoutFullDpsRollup in autoconfig_engine.lua).
        local gOut = calcFunc({ mainSocketGroup = idx }, false) or {}
        local showAvg = (active.activeEffect and active.activeEffect.grantedEffect and active.activeEffect.grantedEffect.statSet and active.activeEffect.grantedEffect.statSet.showAverage) or false
        local skillName = (active.activeEffect and active.activeEffect.grantedEffect and active.activeEffect.grantedEffect.name) or sg.label or ("Group " .. idx)
        groups[#groups + 1] = {
          group = idx,
          xml_index = autoconfig.xmlGroupIndex(sg),
          active = aIdx,
          sub_count = #sg.displaySkillList,
          skill = tostring(skillName),
          total_dps = math.floor(numOrZero(gOut.TotalDPS) * 100 + 0.5) / 100,
          combined_dps = math.floor(numOrZero(gOut.CombinedDPS or gOut.TotalDPS) * 100 + 0.5) / 100,
          average_damage = math.floor(numOrZero(gOut.AverageDamage) * 100 + 0.5) / 100,
          speed = math.floor(numOrZero(gOut.Speed) * 1000 + 0.5) / 1000,
          show_average = showAvg and true or false,
        }
      end
      sg.mainActiveSkill = oldActive
    end
    end
    end)
  end

  local basePhys = numOrZero(out.PhysicalMaximumHitTaken)
  local baseChaos = numOrZero(out.ChaosMaximumHitTaken)
  local function evalWhatIf(label, modText, isCombined)
    return withNativeCustomMod(modText, function()
      local wOut = build.calcsTab.mainOutput or {}
      local newDps = numOrZero(wOut.CombinedDPS or wOut.TotalDPS)
      local newEhp = numOrZero(wOut.TotalEHP)
      local newPhys = numOrZero(wOut.PhysicalMaximumHitTaken)
      local newChaos = numOrZero(wOut.ChaosMaximumHitTaken)
      local dpsPct = baseCombined > 0 and ((newDps - baseCombined) / baseCombined * 100) or 0
      local ehpPct = baseEhp > 0 and ((newEhp - baseEhp) / baseEhp * 100) or 0
      local physPct = basePhys > 0 and ((newPhys - basePhys) / basePhys * 100) or 0
      local chaosPct = baseChaos > 0 and ((newChaos - baseChaos) / baseChaos * 100) or 0
      return {
        label = label,
        combined = isCombined and true or false,
        new_dps = math.floor(newDps * 100 + 0.5) / 100,
        new_ehp = math.floor(newEhp * 100 + 0.5) / 100,
        dps_delta_pct = math.floor(dpsPct * 100 + 0.5) / 100,
        ehp_delta_pct = math.floor(ehpPct * 100 + 0.5) / 100,
        phys_max_hit_delta_pct = math.floor(physPct * 100 + 0.5) / 100,
        chaos_max_hit_delta_pct = math.floor(chaosPct * 100 + 0.5) / 100,
      }
    end)
  end

  local whatIfResults = {}
  local whatIfLines = {}
  local whatIfRaw = readFile(whatIfPath)
  if whatIfRaw ~= "" then
    for line in whatIfRaw:gmatch("[^\r\n]+") do
      local modLine = line:match("^%s*(.-)%s*$")
      if modLine ~= "" then
        whatIfLines[#whatIfLines + 1] = modLine
        whatIfResults[#whatIfResults + 1] = evalWhatIf(modLine, modLine, false)
      end
    end
    if #whatIfLines >= 2 then
      whatIfResults[#whatIfResults + 1] = evalWhatIf(
        string.format("All %d modifiers combined", #whatIfLines),
        table.concat(whatIfLines, "\n"),
        true
      )
    end
  end

  local defences = collectDefences(out)
  local flasksOffDefences = nil
  if includeFlasksOff then
    local toggled = {}
    if build.itemsTab and build.itemsTab.slots then
      for slotName, slot in pairs(build.itemsTab.slots) do
        if (slotName:match("^Flask") or slotName:match("^Charm")) and slot.active then
          toggled[slotName] = true
          slot.active = false
        end
      end
    end
    build.buildFlag = true
    runCallback("OnFrame")
    flasksOffDefences = collectDefences(build.calcsTab.mainOutput or {})
    for slotName, _ in pairs(toggled) do
      build.itemsTab.slots[slotName].active = true
    end
    build.buildFlag = true
    runCallback("OnFrame")
  end

  return dkjson.encode({
    groups = groups,
    defences_live = defences,
    flasks_off_defences = flasksOffDefences,
    what_if_results = whatIfResults,
    what_if_baseline = #whatIfResults > 0 and { dps = baseCombined, ehp = baseEhp } or nil,
    overrides_applied = next(appliedOverrides) and appliedOverrides or nil,
  })
end

-- Test-only fault injection. With POB2_FAULT_INJECTION=1 in the daemon's environment, a JSON request may carry
-- "fault": {"point": "<name>", "at": N} to make the Nth pass through that named point throw (see faultPoint in
-- workbench.lua / autoconfig_engine.lua). Without the variable the field is ignored, so production
-- requests can never arm it. Cleared after every request.
local FAULTS_ENABLED = os.getenv("POB2_FAULT_INJECTION") == "1"

local function armFault(req)
  local f = FAULTS_ENABLED and type(req) == "table" and type(req.fault) == "table" and req.fault or nil
  rawset(_G, "POB2_FAULT", f and { point = tostring(f.point), at = tonumber(f.at) or 1, hits = 0 } or nil)
end

local function handleJsonRequest(req)
  local op = req.op or "calc"
  armFault(req)
  if op == "calc" then
    return evaluateBuild(req.xml_path, req.what_if_path, req.include_flasks_off == true, req.include_groups ~= false,
      req.overrides)
  elseif op == "workbench" then
    local request = assert(dkjson.decode(readFile(req.request_path)))
    local result = workbench.run(request, function() return autoconfig end)
    result.pob_version = launch.versionNumber
    return workbench.encode(result)
  end

  local tLoad = os.clock()
  loadXml(req.xml_path)
  local loadMs = math.floor((os.clock() - tLoad) * 1000 + 0.5)

  if op == "autoconfig_inspect" then
    return dkjson.encode(autoconfig.inspect())
  elseif op == "autoconfig_plan" then
    return dkjson.encode(autoconfig.plan({
      locks = req.locks,
      overrides = req.overrides,
    }))
  elseif op == "autoconfig_apply" then
    local result = autoconfig.apply({
      profile = req.profile,
      locks = req.locks,
      overrides = req.overrides,
      apply_all_profiles = req.apply_all_profiles,
    })
    if type(result.timings_ms) == "table" then result.timings_ms.load = loadMs end
    return dkjson.encode(result)
  elseif op == "autoconfig_compare" then
    return dkjson.encode(autoconfig.compare({
      profile = req.profile,
      locks = req.locks,
      overrides = req.overrides,
    }))
  elseif op == "autoconfig_export" then
    return dkjson.encode(autoconfig.exportBuild({
      active_profile = req.active_profile,
      locks = req.locks,
      overrides = req.overrides,
    }))
  else
    error("Unknown daemon op: " .. tostring(op))
  end
end

local function dispatchLine(reqLine)
  if reqLine:sub(1, 1) == "{" then
    local req, _, err = dkjson.decode(reqLine)
    if not req or err then
      error("Invalid JSON daemon request: " .. tostring(err))
    end
    return handleJsonRequest(req)
  else
    local xmlPath, whatIfPath = reqLine:match("^([^\t]*)\t?(.*)$")
    return evaluateBuild(xmlPath, whatIfPath)
  end
end

-- Support both persistent daemon mode (--daemon) and one-shot env mode
if IS_DAEMON then
  io.stdout:setvbuf("line")
  io.write("__POB2_READY__\n")
  io.flush()
  for reqLine in io.lines() do
    if reqLine ~= "" then
      local ok, res = pcall(dispatchLine, reqLine)
      rawset(_G, "POB2_FAULT", nil)
      if ok then
        io.write("__POB2_RESULT__" .. res .. "\n")
      else
        io.write("__POB2_ERROR__" .. jsonEscape(res) .. "\n")
      end
      io.flush()
      collectgarbage("collect")
    end
  end
else
  local res = evaluateBuild(os.getenv("POB2_XML_PATH"), os.getenv("POB2_WHAT_IF_PATH"))
  print("__POB2_JSON_START__")
  print(res)
end
