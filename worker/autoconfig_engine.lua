-- PoB2 AutoConfig Intelligence Engine (Native LuaJIT)
-- Runs inside PathOfBuilding-PoE2 HeadlessWrapper.lua environment.
--
-- Design Principles:
-- 1. Dynamic catalogue from require("Modules.ConfigOptions") + ConfigTab controls.
-- 2. Active-scope evidence extraction only (enabled socket groups/gems, active item/weapon set,
--    allocated passives/ascendancy, resolved ModDB/calcsEnv). Never treats exported PlayerStat/FullDPS
--    or imported Config inputs as independent proof of achievability.
-- 3. Strict separation of Relevance, Eligibility, and Sustainability. Never enables a condition solely
--    because a dependency benefits from it or because toggling it increases DPS.
-- 4. Preserves ConfigSet id="1" (imported) untouched and preserves all quest* inputs across all 5
--    generated native ConfigSets (Baseline, Mapping, Sustained Boss, Burst, Defensive).
-- 5. Emits CustomModifierBlock only when a mechanically verified effect is genuinely unsupported natively.

local M = {}

local RECENT_SECONDS = 4
local DAZE_DURATION = 8
local DEFAULT_AILMENT_DURATION = 4
local SUSTAINED_UPTIME_THRESHOLD = 0.85
local CONDITIONAL_UPTIME_THRESHOLD = 0.35

local PROFILE_DEFS = {
  {
    id = "baseline",
    title = "AutoConfig — Baseline",
    description = "Quest rewards and guaranteed static/permanent build effects only. All temporary combat, on-kill, charge, and ailment assumptions stripped.",
    enemyIsBoss = "None",
    hasAdds = false,
    isBurst = false,
    isDefensive = false,
  },
  {
    id = "mapping",
    title = "AutoConfig — Mapping",
    description = "Achievable map-clear conditions: on-kill buffs, corpse-dependent triggers, sustained clear charges/rage, and hit-calibrated ailments against normal/rare monsters.",
    enemyIsBoss = "None",
    hasAdds = true,
    isBurst = false,
    isDefensive = false,
  },
  {
    id = "sustained_boss",
    title = "AutoConfig — Sustained Boss",
    description = "Add-free single-target Pinnacle boss calibration: strips on-kill buffs and corpse-only triggers, balances resource generation vs. consumption, and uses native boss-calibrated ailment magnitudes.",
    enemyIsBoss = "Pinnacle",
    hasAdds = false,
    isBurst = false,
    isDefensive = false,
  },
  {
    id = "burst",
    title = "AutoConfig — Burst",
    description = "Achievable temporary peak rotation window against a Pinnacle boss (max verifiable Rage/Combo/Charges during burst window), never inventing absent sources.",
    enemyIsBoss = "Pinnacle",
    hasAdds = false,
    isBurst = true,
    isDefensive = false,
  },
  {
    id = "defensive",
    title = "AutoConfig — Defensive",
    description = "Conservative incoming-hit and mitigation scenario against a Pinnacle boss (unlucky avoidance weighting, strips unreliable offensive/on-kill buffs).",
    enemyIsBoss = "Pinnacle",
    hasAdds = false,
    isBurst = false,
    isDefensive = true,
  },
}

M.PROFILE_DEFS = PROFILE_DEFS

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Test-only: throws on the Nth pass through `name` when headless_calc.lua armed a fault for this request
-- (POB2_FAULT_INJECTION=1 plus a request "fault"). A no-op otherwise.
local function faultPoint(name)
  local f = rawget(_G, "POB2_FAULT")
  if f and f.point == name then
    f.hits = f.hits + 1
    if f.hits == f.at then error("injected fault: " .. name, 0) end
  end
end

local function stripColors(s)
  return (tostring(s or ""):gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", ""))
end

local function numOrZero(v)
  local n = tonumber(v)
  if not n or n ~= n or n == math.huge or n == -math.huge then return 0 end
  return n
end

local function round2(v)
  local n = tonumber(v)
  if not n or n ~= n or n == math.huge or n == -math.huge then return 0 end
  return math.floor(n * 100 + 0.5) / 100
end

local function copyShallow(tbl)
  local out = {}
  if type(tbl) ~= "table" then return out end
  for k, v in pairs(tbl) do out[k] = v end
  return out
end

local function toList(val)
  if val == nil then return nil end
  if type(val) == "table" then
    local out = {}
    for _, v in ipairs(val) do out[#out + 1] = tostring(v) end
    return out
  end
  return { tostring(val) }
end

local function isQuestVar(var)
  return type(var) == "string" and var:sub(1, 5) == "quest"
end

local function atLeastOnce(p, n)
  if p <= 0 or n <= 0 then return 0 end
  if p >= 1 then return 1 end
  return 1 - (1 - p) ^ n
end

-- CPU ms laps (os.clock) into `timings`; laps accumulate, so a name hit twice sums. No-op when timings is nil.
local function newLapper(timings)
  local t = os.clock()
  return function(name)
    local now = os.clock()
    if timings then
      timings[name] = (timings[name] or 0) + math.floor((now - t) * 1000 + 0.5)
    end
    t = now
  end
end

local function recalcFrame()
  build.configTab:BuildModList()
  build.modFlag = true
  build.buildFlag = true
  runCallback("OnFrame")
end

-- Fast MAIN-pass calculation without full OnFrame overhead (for isolated delta comparisons)
local function fastMainCalc(wantFullDps)
  build.configTab:BuildModList()
  if wipeGlobalCache then wipeGlobalCache() end
  local calcs = build.calcsTab and build.calcsTab.calcs
  if not calcs then
    recalcFrame()
    return build.calcsTab.mainOutput or {}
  end
  local ok, res = pcall(function()
    local env, cachedPlayerDB, cachedEnemyDB, cachedMinionDB = calcs.initEnv(build, "MAIN")
    calcs.perform(env)
    local o = env.player.output or {}
    if wantFullDps then
      local hasFull = false
      for _, g in ipairs(build.skillsTab and build.skillsTab.socketGroupList or {}) do
        if g.includeInFullDPS and g.enabled ~= false then hasFull = true; break end
      end
      if hasFull then
        local f = calcs.calcFullDPS(build, "CALCULATOR", {}, {
          cachedPlayerDB = cachedPlayerDB,
          cachedEnemyDB = cachedEnemyDB,
          cachedMinionDB = cachedMinionDB,
          env = nil,
        })
        o.FullDPS = f and f.combinedDPS or 0
      else
        o.FullDPS = 0
      end
    end
    return o
  end)
  if not ok then
    recalcFrame()
    return build.calcsTab.mainOutput or {}
  end
  return res
end

-- MAIN-pass env for the clean probe. Extraction reads only the MAIN env (mainSkill, itemList, activeSkillList,
-- modDB, the *Used tables) and non-FullDPS outputs, while recalcFrame() runs ~4 Full DPS rollups (buildOutput
-- MAIN and CALCS, two getMiscCalculator calls) plus the CALCS pass. This runs calcs.buildOutput(build, "MAIN") with
-- calcFullDPS stubbed out, leaving calcsTab.mainEnv/mainOutput untouched. Returns nil if unavailable or on error.
local function probeMainEnv()
  local calcs = build.calcsTab and build.calcsTab.calcs
  if not (calcs and calcs.buildOutput and calcs.calcFullDPS and wipeGlobalCache) then return nil end
  build.configTab:BuildModList()
  wipeGlobalCache()
  for _, node in pairs(build.spec and build.spec.nodes or {}) do
    node.finalModList = node.modList -- as CalcsTab:BuildOutput does before the MAIN pass
  end
  local realFullDPS = calcs.calcFullDPS
  calcs.calcFullDPS = function() return { skills = {}, combinedDPS = 0, TotalDotDPS = 0 } end
  local ok, env = pcall(calcs.buildOutput, build, "MAIN")
  calcs.calcFullDPS = realFullDPS
  wipeGlobalCache() -- don't leave probe-config entries for the next calc
  if not ok or type(env) ~= "table" or not env.player then return nil end
  return env
end

local function extractDefences(out)
  out = out or {}
  return {
    TotalEHP = round2(out.TotalEHP),
    Life = round2(out.Life),
    EnergyShield = round2(out.EnergyShield),
    Mana = round2(out.Mana),
    PhysicalMaximumHitTaken = round2(out.PhysicalMaximumHitTaken),
    FireMaximumHitTaken = round2(out.FireMaximumHitTaken),
    ColdMaximumHitTaken = round2(out.ColdMaximumHitTaken),
    LightningMaximumHitTaken = round2(out.LightningMaximumHitTaken),
    ChaosMaximumHitTaken = round2(out.ChaosMaximumHitTaken),
    EvadeChance = round2(out.EvadeChance),
    EffectiveBlockChance = round2(out.EffectiveBlockChance),
    Armour = round2(out.Armour),
  }
end

-- Socket groups in XML (<Skill>) order, recorded after every SkillsTab:Load. PoB folds or drops groups on its first
-- calc, so a live socketGroupList index is not the decoder's group number; xmlGroupIndex maps one onto the other by
-- identity. The hook is installed once per Lua state and kept on the class, so loads made
-- by other modules (workbench.lua wraps and restores Load around it) are recorded too.
do
  local skills = common and common.classes and common.classes.SkillsTab
  if skills and not skills.__pob2XmlCapture then
    local load = skills.Load
    skills.__pob2XmlGroups = {}
    skills.Load = function(self, ...)
      local result = load(self, ...)
      local list = {}
      for i, sg in ipairs(self.socketGroupList or {}) do list[i] = sg end
      skills.__pob2XmlGroups = list
      return result
    end
    skills.__pob2XmlCapture = true
  end
end

-- The decoder (XML-order) number of a live socket group, or nil for a group PoB added after load.
function M.xmlGroupIndex(sg)
  local skills = common and common.classes and common.classes.SkillsTab
  for i, g in ipairs(skills and skills.__pob2XmlGroups or {}) do
    if g == sg then return i end
  end
  return nil
end

-- Run fn with the misc calculator's per-call Full DPS rollup off. Headless PoB leaves build.viewMode at "TREE",
-- and getMiscCalculator ignores useFullDPS=false in TREE mode, so each per-group call recalculated every Full DPS
-- group (N groups ~ N^2 skill passes). viewMode is read nowhere else in the calc path (Modules/Calcs.lua only).
function M.withoutFullDpsRollup(fn)
  local prev = build.viewMode
  build.viewMode = "CALCS"
  local ok, err = pcall(fn)
  build.viewMode = prev
  if not ok then error(err, 0) end
end

local function extractActiveGroups()
  local groups = {}
  local socketGroups = build.skillsTab and build.skillsTab.socketGroupList or {}
  local calcFunc = build.calcsTab:GetMiscCalculator()
  M.withoutFullDpsRollup(function()
  for idx, sg in ipairs(socketGroups) do
    if sg.enabled ~= false and sg.displaySkillList and #sg.displaySkillList > 0 then
      local active = sg.displaySkillList[1]
      -- useFullDPS=false: only this group's own outputs are read (see withoutFullDpsRollup).
      local ok, gOut = pcall(calcFunc, { mainSocketGroup = idx }, false)
      gOut = (ok and gOut) or {}
      local ge = active.activeEffect and active.activeEffect.grantedEffect
      local showAvg = (ge and ge.statSet and ge.statSet.showAverage) or false
      local skillName = (ge and ge.name) or sg.label or ("Group " .. idx)
      groups[#groups + 1] = {
        group = idx,
        xml_index = M.xmlGroupIndex(sg),
        skill = tostring(skillName),
        include_in_full_dps = sg.includeInFullDPS == true,
        is_main = (idx == build.mainSocketGroup),
        total_dps = round2(gOut.TotalDPS),
        combined_dps = round2(gOut.CombinedDPS or gOut.TotalDPS),
        average_damage = round2(gOut.AverageDamage),
        speed = math.floor(numOrZero(gOut.Speed) * 1000 + 0.5) / 1000,
        show_average = showAvg and true or false,
      }
    end
  end
  end)
  return groups
end

local function snapshotSummary(out)
  out = out or {}
  return {
    total_dps = round2(out.TotalDPS),
    combined_dps = round2(out.CombinedDPS or out.TotalDPS),
    full_dps = round2(out.FullDPS),
    average_damage = round2(out.AverageDamage),
    speed = math.floor(numOrZero(out.Speed) * 1000 + 0.5) / 1000,
    crit_chance = round2(out.CritChance),
    defences = extractDefences(out),
  }
end

-- ---------------------------------------------------------------------------
-- 0. Scenario overrides: validation and direct application (D14)
-- ---------------------------------------------------------------------------

local NUMERIC_CONFIG_TYPES = { count = true, countAllowZero = true, integer = true, float = true }

local function configOptionIndex()
  local idx = {}
  for _, v in ipairs(require("Modules.ConfigOptions")) do
    if v.var and idx[v.var] == nil then idx[v.var] = v end
  end
  return idx
end

-- Validates a flat { var = value } map against Modules.ConfigOptions and returns a normalised copy.
-- Unknown keys, wrong value types and unsupported option types raise "INVALID_CONFIG: ..." (mapped to HTTP 400).
-- check -> boolean; count/countAllowZero/integer/float -> number; list -> one of the option's values, matched
-- exactly or via tostring (the UI sends list values as strings) and normalised to the item's own val.
-- false on a non-check option means "unset", as the planner's disable status does.
function M.validateOverrides(map)
  if map == nil then return {} end
  if type(map) ~= "table" then error("INVALID_CONFIG: overrides must be an object of configuration keys", 0) end
  local idx = configOptionIndex()
  local out = {}
  for k, v in pairs(map) do
    local opt = type(k) == "string" and idx[k] or nil
    if not opt then error("INVALID_CONFIG: Unknown configuration key: " .. tostring(k), 0) end
    local t = opt.type
    local function bad()
      error(string.format("INVALID_CONFIG: Invalid value for %s (%s): %s", k, tostring(t), tostring(v)), 0)
    end
    if t == "check" then
      if type(v) ~= "boolean" then bad() end
      out[k] = v
    elseif NUMERIC_CONFIG_TYPES[t] or t == "list" then
      if v == false then
        out[k] = false
      elseif t == "list" then
        local found = nil
        for _, item in ipairs(opt.list or {}) do
          if item.val == v or tostring(item.val) == tostring(v) then found = item; break end
        end
        if not found then bad() end
        out[k] = found.val
      else
        if type(v) ~= "number" or v ~= v or v == math.huge or v == -math.huge then bad() end
        out[k] = v
      end
    else
      error("INVALID_CONFIG: Unsupported configuration key: " .. k .. " (type " .. tostring(t) .. ")", 0)
    end
  end
  return out
end

-- Validates a per-profile map { [profileId | "*"] = { var = value } } and returns a normalised copy.
local function validateProfileMaps(map, what)
  if map == nil then return {} end
  if type(map) ~= "table" then error("INVALID_CONFIG: " .. what .. " must be an object keyed by profile id", 0) end
  local known = { ["*"] = true }
  for _, pdef in ipairs(PROFILE_DEFS) do known[pdef.id] = true end
  local out = {}
  for pid, inner in pairs(map) do
    if not known[pid] then error("INVALID_CONFIG: Unknown profile in " .. what .. ": " .. tostring(pid), 0) end
    out[pid] = M.validateOverrides(inner)
  end
  return out
end

-- Scenario for /api/calc (Go deeper): validate, write straight into the active ConfigSet's input, recalc.
-- The daemon reloads the build per request, so nothing needs restoring afterwards.
function M.applyOverrides(map)
  local clean = M.validateOverrides(map)
  if next(clean) == nil then return clean end
  local ct = build.configTab
  for k, v in pairs(clean) do
    if v == false and configOptionIndex()[k].type ~= "check" then
      ct.input[k] = nil
    else
      ct.input[k] = v
    end
  end
  faultPoint("calc_overrides")
  ct:BuildModList()
  build.buildFlag = true
  recalcFrame()
  return clean
end

-- ---------------------------------------------------------------------------
-- 1. Dynamic Native Config Catalogue (Modules.ConfigOptions + ConfigTab)
-- ---------------------------------------------------------------------------

local GATE_FIELDS = {
  "ifCond", "ifEnemyCond", "ifMinionCond",
  "ifFlag", "ifPlayerFlag", "ifEnemyFlag", "ifMinionFlag",
  "ifMod", "ifEnemyMod",
  "ifMult", "ifEnemyMult",
  "ifOption", "ifStat", "ifNode",
  "ifSkill", "ifSkillData", "ifSkillFlag", "ifTagType",
}

local function classifyValueState(varData, inputTbl, placeholderTbl)
  local key = varData.var
  local raw = inputTbl[key]
  local ph = placeholderTbl[key]
  if raw == nil then
    if ph ~= nil or varData.defaultPlaceholderState ~= nil then
      return "placeholder_fallback", (ph ~= nil and ph or varData.defaultPlaceholderState)
    end
    return "missing", nil
  elseif raw == false then
    return "explicit_false", false
  elseif raw == 0 then
    return "explicit_zero", 0
  else
    return "explicit_value", raw
  end
end

function M.buildCatalogue(targetConfigSet)
  local varList = require("Modules.ConfigOptions")
  local ct = build.configTab
  local cs = targetConfigSet or ct.configSets[ct.activeConfigSetId] or { input = {}, placeholder = {} }
  local inputTbl = cs.input or {}
  local placeholderTbl = cs.placeholder or {}

  local prevToggle = ct.toggleConfigs
  ct.toggleConfigs = false

  local entries = {}
  local byVar = {}
  local sectionName = "General"
  local typeCounts = {}

  for idx, v in ipairs(varList) do
    if v.section then
      sectionName = stripColors(v.section)
    elseif v.var then
      local key = v.var
      local vtype = v.type or "internal"
      typeCounts[vtype] = (typeCounts[vtype] or 0) + 1

      local gates = {}
      local hasGates = false
      for _, gf in ipairs(GATE_FIELDS) do
        if v[gf] ~= nil then
          gates[gf] = toList(v[gf])
          hasGates = true
        end
      end

      local ctl = ct.varControls and ct.varControls[key]
      local shown = false
      if ctl then
        local sok, sres = pcall(function()
          if type(ctl.shown) == "function" then return ctl.shown() end
          return ctl.shown
        end)
        shown = sok and (sres == true) or false
      end

      local listOpts = nil
      local defaultVal = v.defaultState
      if v.type == "list" and type(v.list) == "table" then
        listOpts = {}
        for _, opt in ipairs(v.list) do
          listOpts[#listOpts + 1] = {
            val = opt.val,
            label = stripColors(opt.label or opt.val),
          }
        end
        if v.defaultIndex and v.list[v.defaultIndex] then
          defaultVal = v.list[v.defaultIndex].val
        elseif v.list[1] then
          defaultVal = v.list[1].val
        end
      end

      local valueState, effectiveVal = classifyValueState(v, inputTbl, placeholderTbl)
      -- PoB2 ConfigTab:BuildModList semantics:
      -- count ignores 0; countAllowZero/integer/float apply 0; placeholder applies if input is nil
      local appliesZero = (vtype == "countAllowZero" or vtype == "integer" or vtype == "float")

      local entry = {
        order = idx,
        var = key,
        type = vtype,
        label = stripColors(v.label or key),
        section = sectionName,
        is_quest = isQuestVar(key),
        default_state = v.defaultState,
        default_placeholder = v.defaultPlaceholderState,
        default_index = v.defaultIndex,
        default_value = defaultVal,
        list = listOpts,
        gates = hasGates and gates or nil,
        imply_cond = toList(v.implyCond or v.implyCondList),
        imply_enemy_cond = toList(v.implyEnemyCond),
        legacy = v.legacy == true,
        eligible_now = shown,
        applies_zero = appliesZero,
        imported_state = valueState,
        imported_raw = inputTbl[key],
        imported_placeholder = placeholderTbl[key],
        effective_value = effectiveVal,
      }
      entries[#entries + 1] = entry
      byVar[key] = entry
    else
      -- Internal label or non-var mod entry
      typeCounts["label_or_internal"] = (typeCounts["label_or_internal"] or 0) + 1
    end
  end

  ct.toggleConfigs = prevToggle
  return {
    total_options = #entries,
    type_counts = typeCounts,
    entries = entries,
    by_var = byVar,
  }
end

-- ---------------------------------------------------------------------------
-- 2. Active-Scope Evidence Extraction & Imported Config Audit
-- ---------------------------------------------------------------------------

local function collectQuestInputs(inputTbl)
  local quests = {}
  for k, v in pairs(inputTbl or {}) do
    if isQuestVar(k) then
      quests[k] = v
    end
  end
  return quests
end

-- Probe the build in a clean quest-only state (without mutating ConfigSet 1 permanently)
-- so we never treat imported Config toggles as proof of intrinsic build capabilities.
-- skipRestoreRecalc: the caller activates a config set and recalcs right after, so the restore recalc
-- would be discarded. Build state (configTab.modList, node.finalModList, any fallback probe recalc) then
-- reflects the probe until that recalc. inspect/plan alone keep the restore recalc.
-- lap: optional newLapper() function for plan sub-phase timings.
local function runCleanBaselineProbe(activeOnly, skipRestoreRecalc, lap)
  lap = lap or function() end
  local ct = build.configTab
  local origId = ct.activeConfigSetId
  local importedSet = activeOnly and ct.configSets[origId] or ct.configSets[1] or ct.configSets[origId]
  local questInputs = collectQuestInputs(importedSet and importedSet.input)

  -- Create temporary probe config set
  local probeSet = ct:NewConfigSet(nil, "__AutoConfig_CleanProbe__")
  local probeId = probeSet.id
  -- Keep only quest* inputs and resistancePenalty (campaign act progression)
  for k, v in pairs(questInputs) do
    probeSet.input[k] = v
  end
  if importedSet and importedSet.input and importedSet.input.resistancePenalty ~= nil then
    probeSet.input.resistancePenalty = importedSet.input.resistancePenalty
  end

  -- The daemon is long-lived: run the probe under pcall so the original ConfigSet is
  -- always reactivated and the probe set deleted, even if a calc or extraction throws.
  local ok, evidence, catalogue = pcall(function()
    lap("probe_setup")
    ct:SetActiveConfigSet(probeId, false, true)
    local env = probeMainEnv()
    local out
    if env then
      out = env.player.output or {}
    else
      recalcFrame()
      env = build.calcsTab.mainEnv
      out = build.calcsTab.mainOutput or {}
    end
    lap("probe_recalc")
    faultPoint("autoconfig_probe")

    local cat = M.buildCatalogue(importedSet)
    lap("catalogue")

    -- Extract active-scope evidence while clean probe is active
    return M._extractActiveScopeFromEnv(env, out, importedSet, cat, lap), cat
  end)

  -- Remove temporary probe set and restore original active ConfigSet
  local orderIdx = nil
  for i, id in ipairs(ct.configSetOrderList) do
    if id == probeId then orderIdx = i; break end
  end
  ct:SetActiveConfigSet(origId, false, true)
  if orderIdx then
    ct:DeleteConfigSet(probeId, orderIdx)
  else
    ct.configSets[probeId] = nil
  end
  -- On error always recalc: the caller won't, and mainOutput must not keep probe results.
  if not ok or not skipRestoreRecalc then
    recalcFrame()
  end
  lap("restore_recalc")
  if not ok then error(evidence, 0) end

  return evidence, catalogue
end

local function isSkillCorpseDependent(skillNameLower, descLower)
  if skillNameLower == "profane ritual" or skillNameLower == "detonate dead"
    or skillNameLower == "unearth" or skillNameLower == "corpsewade"
    or skillNameLower == "offering" then
    if skillNameLower == "unearth" then return false end -- Unearth creates constructs/corpses
    return true
  end
  if descLower:find("consumes? a corpse") or descLower:find("target a corpse")
    or descLower:find("from a corpse") or descLower:find("nearby corpse") then
    return true
  end
  return false
end

local function skillCreatesCorpses(skillNameLower, descLower)
  if skillNameLower == "desecrate" or skillNameLower == "sacrifice" or skillNameLower == "unearth" then
    return true
  end
  if descLower:find("creates? corpses") or descLower:find("summons? corpses")
    or descLower:find("reviving minions.*as corpses") then
    return true
  end
  return false
end

local function auditFullDpsGroups(socketGroups, mainSocketGroup)
  local included = {}
  local spammedAttacksOrSpells = {}
  local triggeredSkills = {}
  local cooldownOrFinishers = {}
  local persistentOrHeralds = {}
  local utilitySkills = {}

  for idx, sg in ipairs(socketGroups or {}) do
    if sg.enabled ~= false and sg.includeInFullDPS == true then
      local active = sg.displaySkillList and sg.displaySkillList[1]
      local ge = active and active.activeEffect and active.activeEffect.grantedEffect
      local sname = (ge and ge.name) or sg.label or ("Group " .. idx)
      local sl = tostring(sname):lower()
      local skillTypes = (ge and ge.skillTypes) or {}
      local showAvg = (ge and ge.statSet and ge.statSet.showAverage) == true

      -- Check linked supports/meta skills in this active socket group
      local hasTrigger = false
      local hasCooldown = false
      local hasCombo = false
      local supportNames = {}
      for _, g in ipairs(sg.gemList or {}) do
        if g.enabled ~= false then
          local gn = tostring(g.nameSpec or (g.gemData and g.gemData.name) or "")
          local gnl = gn:lower()
          if gnl:find("cast on ") or gnl:find("cast when ") or gnl:find("trigger") then
            hasTrigger = true
          end
          if gnl:find("cooldown") or gnl:find("hourglass") then
            hasCooldown = true
          end
          if g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support then
            supportNames[#supportNames + 1] = gn
          end
        end
      end

      -- Inspect constantStats for combo / cooldown
      if ge and ge.statSets then
        for _, set in pairs(ge.statSets) do
          for _, st in ipairs(type(set) == "table" and set.constantStats or {}) do
            if st[1] == "active_skill_required_number_of_combo_stacks" then
              hasCombo = true
            end
          end
        end
      end
      if ge and ge.levels and ge.levels[1] and (tonumber(ge.levels[1].cooldown) or 0) > 0 then
        hasCooldown = true
      end

      local role = "spammed_active"
      if skillTypes[SkillType.Persistent] or skillTypes[SkillType.Aura] or sl:find("herald of") then
        role = "persistent_or_herald"
        persistentOrHeralds[#persistentOrHeralds + 1] = sname
      elseif hasTrigger or skillTypes[SkillType.Triggered] then
        role = "triggered"
        triggeredSkills[#triggeredSkills + 1] = sname
      elseif hasCombo or showAvg or sl:find("tempest bell") or sl:find("falling thunder")
        or sl:find("mantra of") or sl:find("charged staff") then
        role = "cooldown_or_finisher"
        cooldownOrFinishers[#cooldownOrFinishers + 1] = sname
      elseif sl:find("frozen locus") or sl:find("staggering palm") or sl:find("blink")
        or sl:find("leap") or sl:find("dash") or hasCooldown then
        role = "utility_or_cooldown"
        utilitySkills[#utilitySkills + 1] = sname
      else
        spammedAttacksOrSpells[#spammedAttacksOrSpells + 1] = sname
      end

      included[#included + 1] = {
        group = idx,
        skill = sname,
        is_main = (idx == mainSocketGroup),
        role = role,
        show_average = showAvg,
        has_trigger = hasTrigger,
        has_cooldown = hasCooldown,
        has_combo = hasCombo,
        supports = supportNames,
      }
    end
  end

  local competingWarning = nil
  local inflated = false
  if #spammedAttacksOrSpells > 1 or (#included >= 4 and (#spammedAttacksOrSpells + #utilitySkills + #cooldownOrFinishers) > 2) then
    inflated = true
    competingWarning = string.format(
      "%d active socket groups are flagged includeInFullDPS=true (%d spammed/primary attacks/spells, %d finishers/cooldowns, %d utility). Non-concurrent active skills cannot all maintain 100%% uptime simultaneously, which inflates FullDPS.",
      #included, #spammedAttacksOrSpells, #cooldownOrFinishers, #utilitySkills
    )
  end

  return {
    included_count = #included,
    inflated = inflated,
    warning = competingWarning,
    groups = included,
    competing_spammed_skills = spammedAttacksOrSpells,
    finishers_and_cooldowns = cooldownOrFinishers,
    triggered_skills = triggeredSkills,
    persistent_or_heralds = persistentOrHeralds,
    utility_skills = utilitySkills,
  }
end

function M._extractActiveScopeFromEnv(env, out, importedSet, catalogue, lap)
  local player = env and env.player or {}
  local mainSkill = player.mainSkill
  local mainSkillName = "Main Skill"
  if mainSkill and mainSkill.activeEffect and mainSkill.activeEffect.grantedEffect then
    mainSkillName = mainSkill.activeEffect.grantedEffect.name or mainSkillName
  end

  -- Active text lines with provenance (only active passives, active equipped items, active enabled skills/supports)
  local lines = {}
  local function addLine(originType, originName, text)
    if text and text ~= "" then
      lines[#lines + 1] = {
        origin_type = originType,
        origin = originName,
        text = stripColors(text),
        lower = stripColors(text):lower(),
      }
    end
  end

  local allocatedPassives = {}
  local keystones = {}
  for _, node in pairs(build.spec and build.spec.allocNodes or {}) do
    local nname = tostring(node.dn or node.name or node.id)
    if node.type == "Keystone" then keystones[#keystones + 1] = nname end
    if node.type == "Notable" or node.type == "Keystone" or node.ascendancyName then
      allocatedPassives[#allocatedPassives + 1] = {
        name = nname,
        type = node.type or "Normal",
        ascendancy = node.ascendancyName,
      }
    end
    for _, sd in ipairs(node.sd or {}) do
      addLine("passive", nname, sd)
    end
  end

  local equippedItems = {}
  for slot, item in pairs(player.itemList or {}) do
    if type(item) == "table" then
      local iname = stripColors(item.title or item.name or slot)
      equippedItems[#equippedItems + 1] = { slot = slot, name = iname, rarity = item.rarity }
      for _, listKey in ipairs({ "explicitModLines", "implicitModLines", "enchantModLines", "runeModLines" }) do
        for _, ml in ipairs(item[listKey] or {}) do
          addLine("item", slot .. " (" .. iname .. ")", ml.line)
        end
      end
    end
  end

  local activeSkills = {}
  local activeSkillNames = {}
  local hasCorpseSpawner = false
  local corpseDependentSkills = {}

  for idx, sg in ipairs(build.skillsTab and build.skillsTab.socketGroupList or {}) do
    if sg.enabled ~= false then
      local sgGems = {}
      local sgSupports = {}
      local sgActiveNames = {}
      for _, g in ipairs(sg.gemList or {}) do
        if g.enabled ~= false then
          local ge = g.gemData and g.gemData.grantedEffect
          local gname = (ge and ge.name) or g.nameSpec or g.gemId or "?"
          local gl = tostring(gname):lower()
          local desc = ge and ge.description or ""
          local isSupport = ge and ge.support == true
          sgGems[#sgGems + 1] = {
            name = gname,
            support = isSupport,
            level = g.level,
            quality = g.quality,
          }
          if isSupport then
            sgSupports[#sgSupports + 1] = gname
          else
            sgActiveNames[#sgActiveNames + 1] = gname
            activeSkillNames[gl] = true
          end
          if desc ~= "" then
            addLine(isSupport and "support" or "skill", gname, desc)
          end
          -- Also inspect stat descriptions / constantStats for granted effects
          if ge and ge.statSets then
            for _, set in pairs(ge.statSets) do
              for _, st in ipairs(type(set) == "table" and set.constantStats or {}) do
                if type(st[1]) == "string" then
                  addLine(isSupport and "support_stat" or "skill_stat", gname, st[1] .. "=" .. tostring(st[2]))
                end
              end
            end
          end
          if skillCreatesCorpses(gl, desc:lower()) then
            hasCorpseSpawner = true
          end
          if isSkillCorpseDependent(gl, desc:lower()) then
            corpseDependentSkills[#corpseDependentSkills + 1] = gname
          end
        end
      end
      activeSkills[#activeSkills + 1] = {
        group = idx,
        label = sg.label or "",
        slot = sg.slot or "",
        include_in_full_dps = sg.includeInFullDPS == true,
        active_skills = sgActiveNames,
        supports = sgSupports,
        gems = sgGems,
      }
    end
  end

  -- Conditions & multipliers queried by the build's resolved modifiers
  local function tableKeys(tbl)
    local keys = {}
    for k in pairs(tbl or {}) do keys[#keys + 1] = tostring(k) end
    table.sort(keys)
    return keys
  end

  -- Combo requirement discovery from active skills
  local maxComboRequired, comboSourceSkill = nil, nil
  for _, s in ipairs(player.activeSkillList or {}) do
    for _, eff in ipairs(s.effectList or {}) do
      local ge = eff.grantedEffect
      for _, set in pairs(ge and ge.statSets or {}) do
        for _, st in ipairs(type(set) == "table" and set.constantStats or {}) do
          if st[1] == "active_skill_required_number_of_combo_stacks" and tonumber(st[2]) then
            local val = tonumber(st[2])
            if not maxComboRequired or val > maxComboRequired then
              maxComboRequired = val
              comboSourceSkill = tostring(ge.name)
            end
          end
        end
      end
    end
    local mx = s.skillModList and s.skillModList:Sum("BASE", s.skillCfg, "Multiplier:ComboStacksMax") or 0
    if mx > 0 and (not maxComboRequired or mx > maxComboRequired) then
      maxComboRequired = mx
      comboSourceSkill = tostring(s.activeEffect and s.activeEffect.grantedEffect and s.activeEffect.grantedEffect.name or "Skill")
    end
  end

  -- Main skill flags & native ailment / buildup stats (clean baseline probe!)
  local mainFlags = mainSkill and mainSkill.skillFlags or {}
  local mainModList = mainSkill and mainSkill.skillModList
  local mainCfg = mainSkill and mainSkill.skillCfg
  local modDB = player.modDB

  local function mainCannot(ailment)
    return mainModList and mainModList:Flag(mainCfg, "Cannot" .. ailment) or false
  end

  local function leechCheck(kind)
    if not mainModList then return false end
    local names = {}
    for _, t in ipairs({ "", "Physical", "Fire", "Cold", "Lightning", "Chaos", "Elemental", "NonChaos" }) do
      names[#names + 1] = t .. "Damage" .. kind .. "Leech"
    end
    return mainModList:Sum("BASE", mainCfg, (table.unpack or unpack)(names)) > 0
  end

  local importedInput = (importedSet and importedSet.input) or {}
  local importedPlaceholder = (importedSet and importedSet.placeholder) or {}
  local questInputs = collectQuestInputs(importedInput)

  -- Audit imported non-quest config inputs
  local importedAudit = {}
  for k, v in pairs(importedInput) do
    if not isQuestVar(k) then
      local cat = catalogue.by_var[k]
      importedAudit[#importedAudit + 1] = {
        var = k,
        value = v,
        type = cat and cat.type or type(v),
        label = cat and cat.label or k,
        section = cat and cat.section or "Unknown",
        eligible_in_clean_build = cat and cat.eligible_now or false,
      }
    end
  end
  table.sort(importedAudit, function(a, b) return a.var < b.var end)

  if lap then lap("extract_scope") end
  local fullDpsAudit = auditFullDpsGroups(build.skillsTab and build.skillsTab.socketGroupList, build.mainSocketGroup)
  if lap then lap("full_dps_audit") end

  return {
    character = {
      class = build.spec and build.spec.curClassName or "Unknown",
      ascendancy = build.spec and build.spec.curAscendClassName or "None",
      level = build.characterLevel or 1,
      main_skill = mainSkillName,
      main_socket_group = build.mainSocketGroup or 1,
    },
    quest_inputs = questInputs,
    quest_count = (function() local c = 0; for _ in pairs(questInputs) do c = c + 1 end; return c end)(),
    imported_config_audit = importedAudit,
    imported_raw_input = copyShallow(importedInput),
    imported_raw_placeholder = copyShallow(importedPlaceholder),
    full_dps_audit = fullDpsAudit,
    active_skills = activeSkills,
    active_skill_names = activeSkillNames,
    allocated_passives_count = #allocatedPassives,
    keystones = keystones,
    equipped_items_count = #equippedItems,
    has_corpse_spawner = hasCorpseSpawner,
    corpse_dependent_skills = corpseDependentSkills,
    conditions_used = tableKeys(env and env.conditionsUsed),
    enemy_conditions_used = tableKeys(env and env.enemyConditionsUsed),
    minion_conditions_used = tableKeys(env and env.minionConditionsUsed),
    multipliers_used = tableKeys(env and env.multipliersUsed),
    per_stats_used = tableKeys(env and env.perStatsUsed),
    _raw_used = {
      cond = (env and env.conditionsUsed) or {},
      enemyCond = (env and env.enemyConditionsUsed) or {},
      minionCond = (env and env.minionConditionsUsed) or {},
      mult = (env and env.multipliersUsed) or {},
      perStat = (env and env.perStatsUsed) or {},
    },
    _lines = lines,
    baseline_stats = {
      speed = numOrZero(out.Speed),
      crit_chance = numOrZero(out.CritChance),
      hit_chance = numOrZero(out.HitChance),
      life = numOrZero(out.Life),
      life_reserved_pct = numOrZero(out.LifeReservedPercent),
      energy_shield = numOrZero(out.EnergyShield),
      mana = numOrZero(out.Mana),
      max_power_charges = numOrZero(out.PowerChargesMax),
      max_frenzy_charges = numOrZero(out.FrenzyChargesMax),
      max_endurance_charges = numOrZero(out.EnduranceChargesMax),
      max_rage = numOrZero(out.MaximumRage),
      base_max_power = (data and data.characterConstants and data.characterConstants.max_power_charges) or 3,
      base_max_frenzy = (data and data.characterConstants and data.characterConstants.max_frenzy_charges) or 3,
      base_max_endurance = (data and data.characterConstants and data.characterConstants.max_endurance_charges) or 3,
      shock_chance = numOrZero(out.ShockChancePerHit or out.ShockChance),
      shock_duration = numOrZero(out.ShockDuration) > 0 and numOrZero(out.ShockDuration) or DEFAULT_AILMENT_DURATION,
      shock_effect_native = numOrZero(out.ShockEffectMod or out.MaximumShock),
      chill_chance = numOrZero(out.ChillChanceOnHit),
      chill_duration = numOrZero(out.ChillDuration) > 0 and numOrZero(out.ChillDuration) or DEFAULT_AILMENT_DURATION,
      ignite_chance = numOrZero(out.IgniteChancePerHit or out.IgniteChance),
      ignite_duration = numOrZero(out.IgniteDuration) > 0 and numOrZero(out.IgniteDuration) or DEFAULT_AILMENT_DURATION,
      bleed_chance = numOrZero(out.BleedChancePerHit or out.BleedChance),
      bleed_duration = numOrZero(out.BleedDuration) > 0 and numOrZero(out.BleedDuration) or DEFAULT_AILMENT_DURATION,
      poison_chance = numOrZero(out.PoisonChancePerHit or out.PoisonChance),
      poison_duration = numOrZero(out.PoisonDuration) > 0 and numOrZero(out.PoisonDuration) or DEFAULT_AILMENT_DURATION,
      daze_chance = mainModList and math.min(100, mainModList:Sum("BASE", mainCfg, "DazeChance")) or 0,
      freeze_buildup = numOrZero(out.FreezeBuildupAvg),
      electrocute_buildup = numOrZero(out.ElectrocuteBuildupAvg),
      heavy_stun_buildup = numOrZero(out.HeavyStunBuildupAvg),
      combo_target = maxComboRequired,
      combo_source = comboSourceSkill,
      main_is_attack = mainFlags.attack == true,
      main_is_spell = mainFlags.spell == true,
      main_hits = mainFlags.hit == true,
      leech_life = leechCheck("Life"),
      leech_mana = leechCheck("Mana"),
      leech_es = leechCheck("EnergyShield"),
      cannot_shock = mainCannot("Shock"),
      cannot_chill = mainCannot("Chill"),
      cannot_ignite = mainCannot("Ignite"),
      cannot_bleed = mainCannot("Bleed"),
      cannot_poison = mainCannot("Poison"),
      cannot_freeze = mainCannot("Freeze"),
      stun_immune = modDB and modDB:Flag(nil, "StunImmune") or false,
      onslaught_native = modDB and modDB:Flag(nil, "Onslaught") or false,
      low_life_pct_mod = modDB and modDB:Sum("BASE", nil, "LowLifePercentage") or 0,
      low_es_pct_mod = modDB and modDB:Sum("BASE", nil, "LowEnergyShieldPercentage") or 0,
    },
  }
end

-- ---------------------------------------------------------------------------
-- 3. Mechanic Classification & 5-Profile Decision Engine
-- ---------------------------------------------------------------------------

local function findLines(ev, pattern, excludePattern)
  local hits = {}
  for _, l in ipairs(ev._lines or {}) do
    if l.lower:find(pattern) and (not excludePattern or not l.lower:find(excludePattern)) then
      hits[#hits + 1] = l
    end
  end
  return hits
end

local function hasSkill(ev, nameLower)
  return ev.active_skill_names and ev.active_skill_names[nameLower] == true
end

-- Whole-word match, so "rage" matches "Rage" / "Rage II" but not "Rageforged".
local function wordPadded(s)
  return " " .. (s:lower():gsub("[^%w']+", " ")) .. " "
end

local function hasSupport(ev, nameLower)
  local needle = wordPadded(nameLower)
  for _, sg in ipairs(ev.active_skills or {}) do
    for _, sup in ipairs(sg.supports or {}) do
      if wordPadded(sup):find(needle, 1, true) then
        return true, sup, sg
      end
    end
  end
  return false, nil, nil
end

local function hasUsedLike(ev, needle)
  local u = ev._raw_used or {}
  for _, tbl in ipairs({ u.cond, u.enemyCond, u.mult, u.perStat }) do
    for k in pairs(tbl or {}) do
      if type(k) == "string" and k:find(needle, 1, true) then return true end
    end
  end
  return false
end

local function evItem(role, origin, detail)
  return { role = role, origin = origin, detail = detail }
end

-- Build structured mechanic findings across the build
local function classifyMechanics(ev)
  local bs = ev.baseline_stats
  local findings = {}

  local function addFinding(mechanic, role, origin, detail, meta)
    findings[mechanic] = findings[mechanic] or {}
    local entry = { role = role, origin = origin, detail = detail }
    for k, v in pairs(meta or {}) do entry[k] = v end
    findings[mechanic][#findings[mechanic] + 1] = entry
  end

  -- A. Charges (Power, Frenzy, Endurance)
  for _, kind in ipairs({ "Power", "Frenzy", "Endurance" }) do
    local kl = kind:lower()
    local mech = kl .. "_charges"
    local maxC = bs["max_" .. kl .. "_charges"] or 3
    local baseMax = bs["base_max_" .. kl] or 3
    if maxC > baseMax then
      addFinding(mech, "capacity", "Build Stats", string.format("Maximum %s Charges raised to %d (base %d)", kind, maxC, baseMax))
    end
    if hasUsedLike(ev, kind .. "Charge") then
      addFinding(mech, "dependency", "Resolved ModDB", "Modifiers or skills scale with " .. kind .. " Charges")
    end

    -- Explicit skill/support generators & consumers
    if kind == "Power" then
      if hasSkill(ev, "profane ritual") then
        local bossRestricted = not ev.has_corpse_spawner
        addFinding(mech, "source", "Skill: Profane Ritual", "Profane Ritual grants Power Charges from corpses", {
          corpse_dependent = true,
          mapping_viable = true,
          boss_viable = not bossRestricted,
        })
        if bossRestricted then
          addFinding(mech, "restriction", "Skill: Profane Ritual", "Requires corpses; no corpse-spawning skill detected for add-free single-target bosses")
        end
      end
      local hasChimes, chimesName = hasSupport(ev, "ailith's chimes")
      if hasChimes then
        addFinding(mech, "source", "Support: " .. chimesName, "Ailith's Chimes grants Power Charges when expending Combo", {
          mapping_viable = true,
          boss_viable = true,
          combo_dependent = true,
        })
      end
      if hasSkill(ev, "charged staff") then
        addFinding(mech, "consumer", "Skill: Charged Staff", "Charged Staff consumes Power Charges to imbue staff with shockwaves")
      end
      if hasSkill(ev, "falling thunder") then
        addFinding(mech, "consumer", "Skill: Falling Thunder", "Falling Thunder consumes Power Charges for enhanced projectiles/damage")
      end
      if hasSkill(ev, "siphoning strike") then
        addFinding(mech, "source", "Skill: Siphoning Strike", "Siphoning Strike consumes Shock to grant Power Charges", {
          mapping_viable = true,
          boss_viable = true,
        })
      end
      local hasProfusion, profName = hasSupport(ev, "charge profusion")
      if hasProfusion then
        addFinding(mech, "amplifier", "Support: " .. profName, "Charge Profusion grants a chance to gain an additional charge")
      end
    end

    -- Generic line scan for non-corpse generators, consumers, triggers, replacements
    for _, l in ipairs(ev._lines or {}) do
      local txt = l.lower
      if txt:find(kl .. " charge", 1, true) then
        if txt:find("when you gain") or txt:find("on gaining") then
          addFinding(mech, "trigger", l.origin, l.text)
        elseif txt:find("consume") or txt:find("expend") or txt:find("spend") then
          addFinding(mech, "consumer", l.origin, l.text)
        elseif txt:find("instead of " .. kl .. " charge") or txt:find("gain .* charges instead") then
          addFinding(mech, "replacement", l.origin, l.text)
        elseif txt:find("gain an? " .. kl .. " charge") or txt:find("gains? %d+ " .. kl .. " charge")
          or txt:find("grants? .* " .. kl .. " charge") then
          if not txt:find("corpse") then
            addFinding(mech, "source", l.origin, l.text, { mapping_viable = true, boss_viable = true })
          else
            addFinding(mech, "source", l.origin, l.text, { corpse_dependent = true, mapping_viable = true, boss_viable = ev.has_corpse_spawner })
          end
        end
      end
    end
  end

  -- B. Rage
  if bs.max_rage > 0 then
    addFinding("rage", "capacity", "Build Stats", string.format("Maximum Rage = %d", bs.max_rage))
  end
  local hasRageSup, rageSupName, rageSg = hasSupport(ev, "rage")
  if hasRageSup and not rageSupName:lower():find("rageforged", 1, true) then
    addFinding("rage", "source", "Support: " .. rageSupName, "Generates Rage on melee hit via " .. table.concat(rageSg.active_skills or {}, "/"), {
      mapping_viable = true,
      boss_viable = true,
    })
  end
  local hasRageforged, rfName = hasSupport(ev, "rageforged")
  if hasRageforged then
    addFinding("rage", "consumer", "Support: " .. rfName, "Consumes 10 Rage on use to deal 35% more damage", { rage_cost = 10 })
  end
  for _, l in ipairs(ev._lines or {}) do
    if l.lower:find("rage", 1, true) then
      if l.lower:find("gain %d+ rage") or l.lower:find("grants? %d+ rage") or l.lower:find("rage on hit") then
        addFinding("rage", "source", l.origin, l.text, { mapping_viable = true, boss_viable = true })
      elseif l.lower:find("consume[s]? %d+ rage") or l.lower:find("spend[s]? %d+ rage") then
        addFinding("rage", "consumer", l.origin, l.text)
      elseif l.lower:find("cannot gain rage") then
        addFinding("rage", "restriction", l.origin, l.text)
      end
    end
  end

  -- C. Combo
  if ev._raw_used.mult["ComboStacks"] or bs.combo_target then
    addFinding("combo", "dependency", "Resolved ModDB", "Skills or supports query Multiplier:ComboStacks")
    if bs.combo_target then
      addFinding("combo", "capacity", "Skill: " .. tostring(bs.combo_source), string.format("Combo stack threshold/max = %d", bs.combo_target))
    end
    if bs.main_is_attack or hasSkill(ev, "whirling assault") or hasSkill(ev, "storm wave") or hasSkill(ev, "tempest bell") then
      addFinding("combo", "source", "Active Attack Skills", "Melee/quarterstaff strike hits build Combo", { mapping_viable = true, boss_viable = true })
    end
    if hasSkill(ev, "mantra of destruction") then
      addFinding("combo", "consumer", "Skill: Mantra of Destruction", "Expends Combo to empower next melee attack")
    end
  end

  -- D. On-Kill Mechanics (Innervate, Thrill of the Kill, Herald of Thunder, etc.)
  local hasInnervate, innName = hasSupport(ev, "innervate")
  if hasInnervate then
    addFinding("on_kill", "trigger", "Support: " .. innName, "Innervate triggers on killing a Shocked enemy")
  end
  local hasThrill, thrillName = hasSupport(ev, "thrill of the kill")
  if hasThrill then
    addFinding("on_kill", "trigger", "Support: " .. thrillName, "Thrill of the Kill triggers on kill")
  end
  if hasSkill(ev, "herald of thunder") then
    addFinding("on_kill", "trigger", "Skill: Herald of Thunder", "Herald of Thunder requires killing Shocked enemies to fire bolts")
  end
  if ev._raw_used.cond["KilledRecently"] then
    addFinding("on_kill", "dependency", "Resolved ModDB", "Modifiers conditional on KilledRecently")
  end
  if ev._raw_used.cond["KilledShockedLast3Seconds"] then
    addFinding("on_kill", "dependency", "Resolved ModDB", "Modifiers conditional on KilledShockedLast3Seconds")
  end
  addFinding("on_kill", "restriction", "Encounter Model", "Add-free single-target bosses provide zero kills for sustained on-kill uptime")

  -- E. Cast on Critical / Trigger
  if hasSkill(ev, "cast on critical") then
    addFinding("cast_on_crit", "trigger", "Skill: Cast on Critical", string.format("Triggers socketed spells on critical hits (main crit %.1f%%)", bs.crit_chance))
  end

  -- F. Elemental Ailments & Buildup
  if bs.shock_chance > 0 and not bs.cannot_shock then
    addFinding("shock", "source", "Main Skill: " .. ev.character.main_skill, string.format("%.1f%% Shock chance per hit, %.1fs duration", bs.shock_chance, bs.shock_duration))
  elseif bs.cannot_shock then
    addFinding("shock", "restriction", "Main Skill", "Cannot Shock flag active on main skill")
  end
  if ev._raw_used.enemyCond["Shocked"] or ev._raw_used.cond["ShockedEnemyRecently"] then
    addFinding("shock", "dependency", "Resolved ModDB", "Modifiers scale with Shocked enemy state")
  end

  if bs.chill_chance > 0 and not bs.cannot_chill then
    addFinding("chill", "source", "Main Skill: " .. ev.character.main_skill, string.format("%.1f%% Chill chance on hit, %.1fs duration", bs.chill_chance, bs.chill_duration))
  end
  if hasSkill(ev, "frozen locus") then
    addFinding("chill", "source", "Skill: Frozen Locus", "Frozen Locus creates ice crystal that chills and freezes enemies")
    addFinding("freeze", "source", "Skill: Frozen Locus", "Frozen Locus deals cold hit/freeze buildup")
  end
  local hasIceBite, ibName = hasSupport(ev, "ice bite")
  if hasIceBite then
    addFinding("freeze", "dependency", "Support: " .. ibName, "Ice Bite grants extra cold damage after Freezing an enemy")
  end
  if bs.freeze_buildup > 0 and not bs.cannot_freeze then
    addFinding("freeze", "source", "Main Skill: " .. ev.character.main_skill, string.format("%.2f%% Freeze buildup per hit", bs.freeze_buildup))
  end

  if hasSkill(ev, "staggering palm") or bs.daze_chance > 0 or bs.heavy_stun_buildup > 0 then
    if hasSkill(ev, "staggering palm") then
      addFinding("stun_daze", "source", "Skill: Staggering Palm", "Staggering Palm primes/heavy-stuns enemies")
    end
    if bs.daze_chance > 0 then
      addFinding("stun_daze", "source", "Main Skill", string.format("%.1f%% Daze chance per hit", bs.daze_chance))
    end
    if bs.heavy_stun_buildup > 0 then
      addFinding("stun_daze", "source", "Main Skill", string.format("%.2f%% Heavy Stun buildup per hit", bs.heavy_stun_buildup))
    end
  end

  return findings
end

local function hasRole(list, role)
  for _, item in ipairs(list or {}) do
    if item.role == role then return true, item end
  end
  return false, nil
end

local function hasViableSource(list, profile)
  for _, item in ipairs(list or {}) do
    if item.role == "source" then
      if profile.hasAdds then
        if item.mapping_viable ~= false then return true, item end
      else
        if item.boss_viable ~= false and not item.corpse_dependent then return true, item end
      end
    end
  end
  return false, nil
end

-- Decide all config variables for a single profile
local function planProfile(profile, ev, catalogue, findings, locks, overrides)
  local bs = ev.baseline_stats
  local u = ev._raw_used
  local decisions = {}
  local conflicts = {}
  local customModBlocks = {}

  local function record(var, status, value, opts)
    opts = opts or {}
    local cat = catalogue.by_var[var]
    local importedVal = ev.imported_raw_input[var]
    local locked = locks and locks[var] ~= nil
    local overridden = overrides and overrides[var] ~= nil

    local finalStatus = status
    local finalVal = value
    local note = opts.reason or ""

    if locked then
      finalVal = locks[var]
      finalStatus = (finalVal == false or finalVal == nil) and "disable" or (type(finalVal) == "boolean" and "enable" or "set-value")
      note = "User locked value (" .. tostring(finalVal) .. "). " .. note
    elseif overridden then
      finalVal = overrides[var]
      finalStatus = (finalVal == false or finalVal == nil) and "disable" or (type(finalVal) == "boolean" and "enable" or "set-value")
      note = "User override (" .. tostring(finalVal) .. "). " .. note
    end

    -- Detect conflict with imported ConfigSet 1
    if importedVal ~= nil and not isQuestVar(var) then
      if (finalStatus == "disable" and importedVal == true)
        or (finalStatus == "set-value" and type(importedVal) == "number" and type(finalVal) == "number" and math.abs(importedVal - finalVal) > 0.01) then
        conflicts[#conflicts + 1] = {
          var = var,
          label = cat and cat.label or var,
          imported_value = importedVal,
          recommended_value = finalVal,
          status = finalStatus,
          reason = note,
        }
      end
    end

    decisions[var] = {
      var = var,
      label = cat and cat.label or var,
      type = cat and cat.type or type(finalVal),
      section = cat and cat.section or "General",
      relevance = opts.relevance or "relevant",
      eligibility = cat and (cat.eligible_now and "eligible" or "ineligible") or "unknown",
      status = finalStatus,
      value = finalVal,
      imported_value = importedVal,
      imported_state = cat and cat.imported_state or (importedVal == nil and "missing" or "explicit_value"),
      confidence = opts.confidence or "high",
      reason = note,
      evidence = opts.evidence or {},
      locked = locked,
      overridden = overridden,
    }
  end

  -- 1. Preserve ALL quest* inputs verbatim across every profile
  for qk, qv in pairs(ev.quest_inputs) do
    record(qk, "already-native", qv, {
      relevance = "relevant",
      confidence = "high",
      reason = "Campaign quest reward preserved verbatim from imported build.",
      evidence = { evItem("source", "Campaign Quest", tostring(qv)) },
    })
  end

  -- 2. Preserve resistancePenalty (campaign act progression)
  if ev.imported_raw_input.resistancePenalty ~= nil then
    record("resistancePenalty", "already-native", ev.imported_raw_input.resistancePenalty, {
      relevance = "relevant",
      confidence = "high",
      reason = "Preserved campaign/endgame resistance penalty from imported build.",
      evidence = { evItem("source", "Imported Build", tostring(ev.imported_raw_input.resistancePenalty)) },
    })
  end

  -- 3. Encounter target (enemyIsBoss)
  record("enemyIsBoss", "set-value", profile.enemyIsBoss, {
    relevance = "relevant",
    confidence = "high",
    reason = profile.enemyIsBoss == "Pinnacle"
      and "Calibrated against Pinnacle boss resistances, ailment thresholds, and damage."
      or "Standard map monster baseline.",
    evidence = { evItem("source", "Profile Scenario", profile.title) },
  })

  -- 4. Guaranteed Static Effects (Baseline + All Profiles)
  if u.cond["HaveEnergyShield"] and bs.energy_shield > 0 then
    record("conditionHaveEnergyShield", "enable", true, {
      relevance = "relevant",
      confidence = "high",
      reason = string.format("Build has %.0f Energy Shield and modifiers conditional on having ES.", bs.energy_shield),
      evidence = {
        evItem("source", "Build Defences", string.format("%.0f Energy Shield", bs.energy_shield)),
        evItem("dependency", "Resolved ModDB", "Condition:HaveEnergyShield"),
      },
    })
  end

  -- Baseline stops here (strips all temporary/combat/charge/ailment/on-kill toggles)
  if profile.id == "baseline" then
    for _, item in ipairs(ev.imported_config_audit) do
      if not decisions[item.var] and item.var ~= "resistancePenalty" and item.var ~= "enemyIsBoss" then
        record(item.var, "disable", nil, {
          relevance = "relevant",
          confidence = "high",
          reason = "Stripped in Baseline profile (non-static combat or unverified imported assumption).",
          evidence = { evItem("restriction", "Baseline Profile", "Only quest rewards and guaranteed static effects allowed") },
        })
      end
    end
    return {
      id = profile.id,
      title = profile.title,
      description = profile.description,
      decisions = decisions,
      conflicts = conflicts,
      custom_mod_blocks = customModBlocks,
    }
  end

  -- 5. Defensive Profile Specifics
  if profile.isDefensive then
    record("EHPUnluckyWorstOf", "set-value", 2, {
      relevance = "relevant",
      confidence = "high",
      reason = "Conservative unlucky avoidance roll weighting for defensive stress-testing.",
      evidence = { evItem("source", "Defensive Scenario", "Unlucky (worst of 2) EHP calculation") },
    })
    if u.cond["BeenHitRecently"] then
      record("conditionBeenHitRecently", "enable", true, {
        relevance = "relevant",
        confidence = "medium",
        reason = "Defensive incoming-hit scenario enables Been Hit Recently for reactive mitigation.",
        evidence = {
          evItem("source", "Defensive Scenario", "Incoming Pinnacle boss hit"),
          evItem("dependency", "Resolved ModDB", "Condition:BeenHitRecently"),
        },
      })
    end
    -- Strip unreliable on-kill buffs and offensive-only inflation in Defensive profile
    for _, k in ipairs({ "conditionKilledRecently", "conditionKilledShockedLast3Seconds", "conditionShockEffect", "overridePowerCharges" }) do
      if ev.imported_raw_input[k] ~= nil or u.cond["KilledRecently"] or u.cond["KilledShockedLast3Seconds"] then
        record(k, "disable", nil, {
          relevance = "relevant",
          confidence = "high",
          reason = "Stripped in Defensive profile to prevent offensive/on-kill assumptions from skewing mitigation.",
          evidence = { evItem("restriction", "Defensive Scenario", "Conservative mitigation floor") },
        })
      end
    end
  end

  -- 6. Main Skill Action Conditions (Steady Combat)
  if not profile.isDefensive then
    if u.cond["UsedSkillRecently"] then
      record("conditionUsedSkillRecently", "enable", true, {
        relevance = "relevant",
        confidence = "high",
        reason = "Main skill (" .. ev.character.main_skill .. ") is actively used in combat.",
        evidence = { evItem("source", "Main Skill", ev.character.main_skill), evItem("dependency", "Resolved ModDB", "Condition:UsedSkillRecently") },
      })
    end
    if u.cond["AttackedRecently"] and bs.main_is_attack then
      record("conditionAttackedRecently", "enable", true, {
        relevance = "relevant",
        confidence = "high",
        reason = "Main skill is an Attack.",
        evidence = { evItem("source", "Main Skill", ev.character.main_skill .. " (Attack)"), evItem("dependency", "Resolved ModDB", "Condition:AttackedRecently") },
      })
    end
    if u.cond["CastSpellRecently"] and bs.main_is_spell then
      record("conditionCastSpellRecently", "enable", true, {
        relevance = "relevant",
        confidence = "high",
        reason = "Main skill is a Spell.",
        evidence = { evItem("source", "Main Skill", ev.character.main_skill .. " (Spell)"), evItem("dependency", "Resolved ModDB", "Condition:CastSpellRecently") },
      })
    end
    if u.cond["HitRecently"] and bs.main_hits and bs.hit_chance > 0 then
      record("conditionHitRecently", "enable", true, {
        relevance = "relevant",
        confidence = "high",
        reason = string.format("Main skill hits (%.1f%% hit chance).", bs.hit_chance),
        evidence = { evItem("source", "Main Skill", ev.character.main_skill), evItem("dependency", "Resolved ModDB", "Condition:HitRecently") },
      })
    end

    -- Crit / Non-Crit Recently (calibrated by hit rate & crit chance)
    if bs.crit_chance > 0 and bs.speed > 0 then
      local hitsIn4s = bs.speed * RECENT_SECONDS
      local hitsIn8s = bs.speed * 8
      if u.cond["CritRecently"] then
        local up = atLeastOnce(bs.crit_chance / 100, hitsIn4s)
        if up >= SUSTAINED_UPTIME_THRESHOLD then
          record("conditionCritRecently", "enable", true, {
            confidence = "high",
            reason = string.format("Crit uptime %.0f%% over 4s (%.1f%% crit at %.2f/s).", up * 100, bs.crit_chance, bs.speed),
            evidence = { evItem("source", "Main Skill", string.format("%.1f%% crit @ %.2f/s", bs.crit_chance, bs.speed)), evItem("dependency", "Resolved ModDB", "Condition:CritRecently") },
          })
        elseif up >= CONDITIONAL_UPTIME_THRESHOLD then
          record("conditionCritRecently", profile.isBurst and "enable" or "conditional", profile.isBurst and true or nil, {
            confidence = "medium",
            reason = string.format("Partial Crit Recently uptime (%.0f%% over 4s).", up * 100),
            evidence = { evItem("source", "Main Skill", string.format("%.1f%% crit @ %.2f/s", bs.crit_chance, bs.speed)) },
          })
        else
          record("conditionCritRecently", "disable", nil, {
            confidence = "high",
            reason = string.format("Crit uptime too low (%.0f%%) to sustain Crit Recently.", up * 100),
            evidence = { evItem("restriction", "Uptime Math", string.format("%.0f%% < 35%%", up * 100)) },
          })
        end
      end
      if u.cond["CritInPast8Sec"] then
        local up8 = atLeastOnce(bs.crit_chance / 100, hitsIn8s)
        record("conditionCritInPast8Sec", up8 >= SUSTAINED_UPTIME_THRESHOLD and "enable" or "conditional", up8 >= SUSTAINED_UPTIME_THRESHOLD and true or nil, {
          confidence = up8 >= SUSTAINED_UPTIME_THRESHOLD and "high" or "medium",
          reason = string.format("Crit in past 8s probability %.0f%% (%.1f%% crit at %.2f/s).", up8 * 100, bs.crit_chance, bs.speed),
          evidence = { evItem("source", "Main Skill", string.format("%.1f%% crit @ %.2f/s", bs.crit_chance, bs.speed)) },
        })
      end
      if u.cond["NonCritRecently"] then
        local upNC = atLeastOnce(1 - bs.crit_chance / 100, hitsIn4s)
        if upNC >= SUSTAINED_UPTIME_THRESHOLD then
          record("conditionNonCritRecently", "enable", true, {
            confidence = "high",
            reason = string.format("Non-crit uptime %.0f%% over 4s.", upNC * 100),
            evidence = { evItem("source", "Main Skill", string.format("%.1f%% non-crit @ %.2f/s", 100 - bs.crit_chance, bs.speed)) },
          })
        else
          record("conditionNonCritRecently", "disable", nil, {
            confidence = "high",
            reason = string.format("Crit chance too high (%.1f%%) to reliably sustain Non-Crit Recently.", bs.crit_chance),
            evidence = { evItem("restriction", "Uptime Math", string.format("%.0f%% non-crit uptime", upNC * 100)) },
          })
        end
      end
    end

    -- Leech
    if bs.leech_life and u.cond["LeechingLife"] then
      record("conditionLeechingLife", "enable", true, {
        confidence = "high",
        reason = "Main skill leeches Life and modifiers depend on LeechingLife.",
        evidence = { evItem("source", "Main Skill", "Life Leech"), evItem("dependency", "Resolved ModDB", "Condition:LeechingLife") },
      })
    end
    if bs.leech_mana and u.cond["LeechingMana"] then
      record("conditionLeechingMana", "enable", true, {
        confidence = "high",
        reason = "Main skill leeches Mana and modifiers depend on LeechingMana.",
        evidence = { evItem("source", "Main Skill", "Mana Leech"), evItem("dependency", "Resolved ModDB", "Condition:LeechingMana") },
      })
    end
    if (bs.leech_life or bs.leech_mana or bs.leech_es) and u.cond["Leeching"] then
      record("conditionLeeching", "enable", true, {
        confidence = "high",
        reason = "Main skill leeches and modifiers depend on Leeching.",
        evidence = { evItem("source", "Main Skill", "Active Leech"), evItem("dependency", "Resolved ModDB", "Condition:Leeching") },
      })
    end

    -- 7. On-Kill Buffs (Mapping = enable if build has on-kill triggers/deps; Sustained Boss & Burst = STRIP!)
    local onKillFindings = findings["on_kill"] or {}
    local hasOnKillDep = hasRole(onKillFindings, "dependency") or hasRole(onKillFindings, "trigger")
    if hasOnKillDep or ev.imported_raw_input.conditionKilledRecently ~= nil or ev.imported_raw_input.conditionKilledShockedLast3Seconds ~= nil then
      if profile.hasAdds then
        if u.cond["KilledRecently"] or hasSupport(ev, "thrill of the kill") or ev.imported_raw_input.conditionKilledRecently then
          record("conditionKilledRecently", "enable", true, {
            confidence = "high",
            reason = "Map clear provides steady kills for on-kill effects.",
            evidence = onKillFindings,
          })
        end
        if u.cond["KilledShockedLast3Seconds"] or hasSkill(ev, "herald of thunder") or hasSupport(ev, "innervate") then
          local canShock = bs.shock_chance > 0 and not bs.cannot_shock
          record("conditionKilledShockedLast3Seconds", canShock and "enable" or "conditional", canShock and true or nil, {
            confidence = canShock and "high" or "low",
            reason = canShock and "Mapping scenario with active Shock application sustains Shocked kills within 3s." or "Shocked kill trigger present, but main skill has 0% Shock chance.",
            evidence = onKillFindings,
          })
        end
      else
        -- Add-free single-target boss: ALWAYS strip on-kill conditions!
        if u.cond["KilledRecently"] or ev.imported_raw_input.conditionKilledRecently ~= nil then
          record("conditionKilledRecently", "disable", false, {
            confidence = "high",
            reason = "Stripped for add-free single-target bossing (no kills available).",
            evidence = onKillFindings,
          })
        end
        if u.cond["KilledShockedLast3Seconds"] or ev.imported_raw_input.conditionKilledShockedLast3Seconds ~= nil then
          record("conditionKilledShockedLast3Seconds", "disable", false, {
            confidence = "high",
            reason = "Stripped for add-free single-target bossing (Herald of Thunder / Innervate on-kill buffs cannot sustain without adds).",
            evidence = onKillFindings,
          })
        end
      end
    end

    -- 8. Charges (Power / Frenzy / Endurance) — NEVER activate on dependency alone!
    for _, kind in ipairs({ "Power", "Frenzy", "Endurance" }) do
      local kl = kind:lower()
      local mech = kl .. "_charges"
      local fList = findings[mech] or {}
      local hasDep = hasRole(fList, "dependency") or hasRole(fList, "consumer")
      local hasSrc, srcItem = hasViableSource(fList, profile)
      local hasConsumer = hasRole(fList, "consumer")
      local maxC = bs["max_" .. kl .. "_charges"] or 3
      local useVar = "use" .. kind .. "Charges"
      local ovVar = "override" .. kind .. "Charges"

      if hasDep or ev.imported_raw_input[useVar] ~= nil or ev.imported_raw_input[ovVar] ~= nil then
        if hasSrc then
          if profile.id == "sustained_boss" and hasConsumer and srcItem.combo_dependent then
            -- Combo-gated charge generator + active consumers (e.g. Ailith's Chimes + Charged Staff / Falling Thunder):
            -- Sustained average is partial, not permanent max override.
            local sustainedVal = math.max(1, math.floor(maxC / 2))
            record(useVar, "enable", true, {
              confidence = "medium",
              reason = string.format("Non-corpse %s Charge source (%s) present, but charges are actively consumed.", kind, srcItem.origin),
              evidence = fList,
            })
            if ev.imported_raw_input[ovVar] ~= nil or sustainedVal < maxC then
              record(ovVar, "set-value", sustainedVal, {
                confidence = "medium",
                reason = string.format("Sustained boss average capped at %d/%d due to active %s Charge consumption and rotation generation.", sustainedVal, maxC, kind),
                evidence = fList,
              })
            end
          else
            record(useVar, "enable", true, {
              confidence = srcItem.corpse_dependent and "medium" or "high",
              reason = string.format("Verified %s Charge source (%s) for %s.", kind, srcItem.origin, profile.title),
              evidence = fList,
            })
            if ev.imported_raw_input[ovVar] ~= nil then
              if tonumber(ev.imported_raw_input[ovVar]) and tonumber(ev.imported_raw_input[ovVar]) > maxC then
                record(ovVar, "set-value", maxC, {
                  confidence = "high",
                  reason = string.format("Clamped imported override (%s) to actual maximum %d %s Charges.", tostring(ev.imported_raw_input[ovVar]), maxC, kind),
                  evidence = fList,
                })
              elseif profile.isBurst or profile.hasAdds then
                record(ovVar, "set-value", math.min(maxC, tonumber(ev.imported_raw_input[ovVar]) or maxC), {
                  confidence = "medium",
                  reason = string.format("Achievable %s Charge count capped at build maximum (%d).", kind, maxC),
                  evidence = fList,
                })
              end
            end
          end
        else
          -- No viable source in this profile (dependency-only or corpse-only in add-free boss)
          local corpseOnly = hasRole(fList, "restriction")
          record(useVar, "disable", false, {
            confidence = "high",
            reason = corpseOnly
              and string.format("No non-corpse %s Charge generator available for add-free bossing (dependency alone never activates).", kind)
              or string.format("Modifiers depend on %s Charges, but no active generator was found (dependency-only non-activation).", kind),
            evidence = fList,
          })
          if ev.imported_raw_input[ovVar] ~= nil then
            record(ovVar, "disable", nil, {
              confidence = "high",
              reason = string.format("Cleared unverified imported %s Charge override without a viable source.", kind),
              evidence = fList,
            })
          end
        end
      end
    end

    -- 9. Rage (Generation vs. Consumption modeling)
    local rageFindings = findings["rage"] or {}
    local hasRageSrc = hasRole(rageFindings, "source") or bs.max_rage > 0
    local hasRageConsumer = hasRole(rageFindings, "consumer")
    local hasRageRestrict = hasRole(rageFindings, "restriction")
    if bs.max_rage > 0 or ev.imported_raw_input.multiplierRage ~= nil then
      if hasRageRestrict or not hasRageSrc then
        record("multiplierRage", "disable", nil, {
          confidence = "high",
          reason = "Rage generation is restricted or no active Rage source exists.",
          evidence = rageFindings,
        })
      elseif profile.id == "sustained_boss" and hasRageConsumer then
        -- Rageforged II consumes 10 Rage on use: model conservative sustained average (~60% of max or max - 10)
        local sustainedRage = math.max(10, math.min(bs.max_rage, math.floor(bs.max_rage * 0.65)))
        if bs.max_rage > 0 and bs.max_rage <= 15 then sustainedRage = math.floor(bs.max_rage / 2) end
        record("multiplierRage", "set-value", sustainedRage, {
          confidence = "medium",
          reason = string.format("Rage generated on hit (max %d) while actively consumed (e.g. Rageforged); modeled at %d sustained average.", bs.max_rage, sustainedRage),
          evidence = rageFindings,
        })
      else
        local targetRage = bs.max_rage > 0 and bs.max_rage or 30
        record("multiplierRage", "set-value", targetRage, {
          confidence = "high",
          reason = string.format("Achievable Rage set to build maximum (%d) for %s.", targetRage, profile.title),
          evidence = rageFindings,
        })
      end
    end

    -- 10. Combo
    local comboFindings = findings["combo"] or {}
    if u.mult["ComboStacks"] or bs.combo_target or ev.imported_raw_input.multiplierCombo ~= nil then
      if hasRole(comboFindings, "source") then
        local cap = bs.combo_target or 10
        local val = profile.isBurst and math.max(cap, 20) or cap
        if bs.combo_target and not profile.isBurst then val = bs.combo_target end
        record("multiplierCombo", "set-value", val, {
          confidence = bs.combo_target and "high" or "medium",
          reason = bs.combo_target
            and string.format("Calibrated Combo to %d based on %s requirement/cap.", val, tostring(bs.combo_source))
            or string.format("Combo stacks set to %d for %s.", val, profile.title),
          evidence = comboFindings,
        })
      else
        record("multiplierCombo", "disable", nil, {
          confidence = "high",
          reason = "No active Combo-generating attack found.",
          evidence = comboFindings,
        })
      end
    end

    -- 11. Elemental Ailments & Buildup (Shock, Chill, Freeze, Ignite, Bleed, Poison, Daze)
    local function evalAilment(name, condKey, cfgKey, recentCond, recentCfg, chance, dur, cannotFlag, extraFindings)
      local wantState = u.enemyCond[condKey] ~= nil or ev.imported_raw_input[cfgKey] ~= nil
      local wantRecent = recentCond and (u.cond[recentCond] ~= nil or ev.imported_raw_input[recentCfg] ~= nil)
      if not wantState and not wantRecent then return end

      local fList = extraFindings or {}
      if cannotFlag then
        if wantState then
          record(cfgKey, "disable", false, { confidence = "high", reason = "Main skill has Cannot " .. name .. " restriction.", evidence = fList })
        end
        if wantRecent then
          record(recentCfg, "disable", false, { confidence = "high", reason = "Main skill has Cannot " .. name .. " restriction.", evidence = fList })
        end
        return
      end

      if chance > 0 and bs.speed > 0 then
        local upState = atLeastOnce(chance / 100, bs.speed * dur)
        local upRecent = atLeastOnce(chance / 100, bs.speed * RECENT_SECONDS)
        if wantState then
          if upState >= SUSTAINED_UPTIME_THRESHOLD or (profile.isBurst and upState >= CONDITIONAL_UPTIME_THRESHOLD) then
            record(cfgKey, "enable", true, {
              confidence = "high",
              reason = string.format("%s uptime %.0f%% (%.1f%% chance @ %.2f/s, %.1fs dur).", name, upState * 100, chance, bs.speed, dur),
              evidence = fList,
            })
          else
            record(cfgKey, "conditional", nil, {
              confidence = "medium",
              reason = string.format("%s uptime %.0f%% is below sustained threshold (85%%).", name, upState * 100),
              evidence = fList,
            })
          end
        end
        if wantRecent then
          record(recentCfg, upRecent >= SUSTAINED_UPTIME_THRESHOLD and "enable" or "conditional", upRecent >= SUSTAINED_UPTIME_THRESHOLD and true or nil, {
            confidence = upRecent >= SUSTAINED_UPTIME_THRESHOLD and "high" or "medium",
            reason = string.format("%s Recently uptime %.0f%% over 4s.", name, upRecent * 100),
            evidence = fList,
          })
        end
      elseif hasRole(fList, "source") then
        -- Secondary skill source (e.g., Frozen Locus for Chill/Freeze)
        if wantState then
          record(cfgKey, profile.isBurst and "enable" or "conditional", profile.isBurst and true or nil, {
            confidence = "medium",
            reason = string.format("Secondary skill source for %s; uptime depends on rotation.", name),
            evidence = fList,
          })
        end
        if wantRecent then
          record(recentCfg, (profile.hasAdds or profile.isBurst) and "enable" or "conditional", (profile.hasAdds or profile.isBurst) and true or nil, {
            confidence = "medium",
            reason = string.format("Secondary skill source for %s Recently.", name),
            evidence = fList,
          })
        end
      else
        if wantState then
          record(cfgKey, "disable", false, { confidence = "high", reason = "No active source can inflict " .. name .. " (dependency-only non-activation).", evidence = fList })
        end
        if wantRecent then
          record(recentCfg, "disable", false, { confidence = "high", reason = "No active source can inflict " .. name .. ".", evidence = fList })
        end
      end
    end

    evalAilment("Shock", "Shocked", "conditionEnemyShocked", "ShockedEnemyRecently", "conditionShockedEnemyRecently", bs.shock_chance, bs.shock_duration, bs.cannot_shock, findings["shock"])
    evalAilment("Chill", "Chilled", "conditionEnemyChilled", "ChilledEnemyRecently", "conditionChilledEnemyRecently", bs.chill_chance, bs.chill_duration, bs.cannot_chill, findings["chill"])
    evalAilment("Ignite", "Ignited", "conditionEnemyIgnited", "IgnitedEnemyRecently", "conditionIgnitedEnemyRecently", bs.ignite_chance, bs.ignite_duration, bs.cannot_ignite)
    evalAilment("Bleed", "Bleeding", "conditionEnemyBleeding", nil, nil, bs.bleed_chance, bs.bleed_duration, bs.cannot_bleed)
    evalAilment("Poison", "Poisoned", "conditionEnemyPoisoned", nil, nil, bs.poison_chance, bs.poison_duration, bs.cannot_poison)
    evalAilment("Daze", "Dazed", "conditionEnemyDazed", nil, nil, bs.daze_chance, DAZE_DURATION, false, findings["stun_daze"])

    -- Shock Effect Override Audit: never blindly copy imported conditionShockEffect=27!
    -- Let native PoB2 compute target-calibrated shock magnitude unless user explicitly locks it.
    if ev.imported_raw_input.conditionShockEffect ~= nil then
      record("conditionShockEffect", "disable", nil, {
        confidence = "high",
        reason = string.format("Removed hardcoded imported Shock effect (%s%%) so PoB2 computes native target-calibrated Shock magnitude against %s.", tostring(ev.imported_raw_input.conditionShockEffect), profile.enemyIsBoss),
        evidence = findings["shock"] or {},
      })
    end
    if ev.imported_raw_input.conditionEnemyChilledEffect ~= nil then
      record("conditionEnemyChilledEffect", "disable", nil, {
        confidence = "high",
        reason = string.format("Removed hardcoded imported Chill effect (%s%%) in favor of native target-calibrated Chill.", tostring(ev.imported_raw_input.conditionEnemyChilledEffect)),
        evidence = findings["chill"] or {},
      })
    end

    -- Freeze buildup (never assume permanent Freeze on Pinnacle bosses)
    if u.enemyCond["Frozen"] or u.cond["FrozenEnemyRecently"] or ev.imported_raw_input.conditionFrozenEnemyRecently ~= nil then
      local fList = findings["freeze"] or {}
      if bs.cannot_freeze then
        record("conditionFrozenEnemyRecently", "disable", false, { confidence = "high", reason = "Cannot Freeze restriction active.", evidence = fList })
      elseif bs.freeze_buildup > 0 or hasRole(fList, "source") then
        local tFill = (bs.freeze_buildup > 0 and bs.speed > 0) and (100 / (bs.freeze_buildup * bs.speed)) or math.huge
        if profile.hasAdds or profile.isBurst or tFill <= RECENT_SECONDS then
          record("conditionFrozenEnemyRecently", "enable", true, {
            confidence = tFill <= RECENT_SECONDS and "high" or "medium",
            reason = tFill <= RECENT_SECONDS
              and string.format("Freeze bar fills in %.1fs (<= 4s).", tFill)
              or "Freeze source present (e.g. Frozen Locus); achievable during clear/burst.",
            evidence = fList,
          })
        else
          record("conditionFrozenEnemyRecently", "conditional", nil, {
            confidence = "medium",
            reason = "Sustained Freeze Recently on Pinnacle boss is rotation/buildup-resistance dependent.",
            evidence = fList,
          })
        end
      else
        record("conditionFrozenEnemyRecently", "disable", false, { confidence = "high", reason = "No Freeze source detected.", evidence = fList })
      end
    end

    -- Profane Ground from Profane Ritual
    if hasSkill(ev, "profane ritual") and (u.enemyCond["OnProfaneGround"] or catalogue.by_var["conditionEnemyOnProfaneGround"]) then
      if profile.hasAdds or ev.has_corpse_spawner then
        record("conditionEnemyOnProfaneGround", "enable", true, {
          confidence = "high",
          reason = "Profane Ritual creates Profane Ground from corpses during map clear.",
          evidence = { evItem("source", "Skill: Profane Ritual", "Creates Profane Ground") },
        })
      else
        record("conditionEnemyOnProfaneGround", "disable", false, {
          confidence = "high",
          reason = "Profane Ritual requires corpses and cannot sustain Profane Ground on an add-free boss.",
          evidence = { evItem("restriction", "Skill: Profane Ritual", "No corpse spawner for add-free boss") },
        })
      end
    end
  end

  -- 12. Audit any remaining imported inputs we haven't explicitly handled (e.g. enemyMaxResist)
  for _, item in ipairs(ev.imported_config_audit) do
    if not decisions[item.var] then
      local cat = catalogue.by_var[item.var]
      if item.var == "enemyMaxResist" then
        record(item.var, "disable", nil, {
          confidence = "medium",
          reason = "Cleared manual enemyMaxResist toggle; Boss/Pinnacle preset already sets native enemy resistances.",
          evidence = { evItem("restriction", "Imported Audit", "Avoid double-configuring enemy resists") },
        })
      elseif cat and not cat.eligible_now then
        record(item.var, "unknown", nil, {
          confidence = "low",
          reason = "Imported input is not gated/eligible for this build's active modifiers; omitted.",
          evidence = { evItem("restriction", "Native Eligibility", "Control hidden in PoB2 ConfigTab") },
        })
      end
    end
  end

  return {
    id = profile.id,
    title = profile.title,
    description = profile.description,
    decisions = decisions,
    conflicts = conflicts,
    custom_mod_blocks = customModBlocks,
  }
end

-- A lock or override on a key the planner never decides (enemyLevel, enemy resists, ...) still becomes a
-- decision, so applyDecisionMapToConfigSet applies it. Locks win over overrides.
local function addUnplannedUserDecisions(prof, ev, catalogue, locks, overrides)
  for _, src in ipairs({ { map = locks, isLock = true }, { map = overrides, isLock = false } }) do
    for var, val in pairs(src.map or {}) do
      if not prof.decisions[var] then
        local cat = catalogue.by_var[var]
        prof.decisions[var] = {
          var = var,
          label = cat and cat.label or var,
          type = cat and cat.type or type(val),
          section = cat and cat.section or "General",
          relevance = "relevant",
          eligibility = cat and (cat.eligible_now and "eligible" or "ineligible") or "unknown",
          status = val == false and "disable" or (val == true and "enable" or "set-value"),
          value = val,
          imported_value = ev.imported_raw_input[var],
          imported_state = cat and cat.imported_state or "missing",
          confidence = "high",
          reason = (src.isLock and "User locked value (" or "User override (") .. tostring(val) .. ").",
          evidence = { evItem("source", src.isLock and "User Lock" or "User Override", tostring(val)) },
          locked = true,
          overridden = not src.isLock,
        }
      end
    end
  end
end

-- ---------------------------------------------------------------------------
-- 4. Native ConfigSet Application, Comparison & Export
-- ---------------------------------------------------------------------------

local function applyDecisionMapToConfigSet(cs, planProfileObj)
  -- Reset non-default inputs cleanly while preserving quest* and applying planned decisions
  local varList = require("Modules.ConfigOptions")
  cs.input = {}
  cs.placeholder = {}
  cs.customModsList = { { title = "Default", enabled = true, text = "" } }

  for _, v in ipairs(varList) do
    if v.var then
      cs.input[v.var] = v.defaultState
      cs.placeholder[v.var] = v.defaultPlaceholderState
      if v.defaultIndex and v.list and v.list[v.defaultIndex] then
        cs.input[v.var] = v.list[v.defaultIndex].val
      end
    end
  end

  for var, d in pairs(planProfileObj.decisions or {}) do
    if d.status == "enable" then
      cs.input[var] = true
    elseif d.status == "set-value" or d.status == "already-native" then
      cs.input[var] = d.value
    elseif d.status == "disable" then
      if d.value == false then
        cs.input[var] = false
      else
        cs.input[var] = nil
      end
    end
  end

  -- Only emit CustomModifierBlock entries when genuinely unsupported by native engine
  for _, blk in ipairs(planProfileObj.custom_mod_blocks or {}) do
    if blk.text and blk.text ~= "" then
      cs.customModsList[#cs.customModsList + 1] = {
        title = blk.title or "AutoConfig Unsupported",
        enabled = true,
        text = blk.text,
      }
    end
  end
end

local function findOrCreateConfigSetByTitle(ct, title)
  for _, id in ipairs(ct.configSetOrderList or {}) do
    local cs = ct.configSets[id]
    if cs and id ~= 1 and cs.title == title then
      return cs
    end
  end
  return ct:NewConfigSet(nil, title)
end

-- Public API 1: inspect
function M.inspect()
  local ev, catalogue = runCleanBaselineProbe()
  local findings = classifyMechanics(ev)

  -- Strip private fields before returning JSON
  local pubEv = copyShallow(ev)
  pubEv._lines = nil
  pubEv._raw_used = nil

  -- Only send eligible + imported + quest entries in compact catalogue summary, plus full count
  local relevantCatalogue = {}
  for _, e in ipairs(catalogue.entries) do
    if e.eligible_now or e.imported_state ~= "missing" or e.is_quest then
      relevantCatalogue[#relevantCatalogue + 1] = e
    end
  end

  return {
    catalogue = {
      total_options = catalogue.total_options,
      type_counts = catalogue.type_counts,
      relevant_count = #relevantCatalogue,
      entries = relevantCatalogue,
    },
    evidence = pubEv,
    mechanics = findings,
    imported_summary = snapshotSummary(build.calcsTab.mainOutput),
  }
end

-- Public API 2: plan
function M.plan(opts)
  opts = opts or {}
  -- Validate before any work: an unknown or mistyped key fails the request instead of being silently ignored.
  local locks = validateProfileMaps(opts.locks, "locks")
  local overrides = validateProfileMaps(opts.overrides, "overrides")

  -- opts.timings: optional table that receives CPU ms per plan sub-phase.
  -- opts.skip_restore_recalc: caller recalcs right after (apply/compare/export); see runCleanBaselineProbe.
  local lap = newLapper(opts.timings)

  local ev, catalogue = runCleanBaselineProbe(opts.active_only, opts.skip_restore_recalc, lap)
  local findings = classifyMechanics(ev)
  lap("mechanics")

  local profiles = {}
  for _, pdef in ipairs(PROFILE_DEFS) do
    local pLocks = locks[pdef.id] or locks["*"] or {}
    local pOverrides = overrides[pdef.id] or overrides["*"] or {}
    local prof = planProfile(pdef, ev, catalogue, findings, pLocks, pOverrides)
    addUnplannedUserDecisions(prof, ev, catalogue, pLocks, pOverrides)
    profiles[#profiles + 1] = prof
  end
  lap("profiles")

  return {
    character = ev.character,
    quest_count = ev.quest_count,
    full_dps_audit = ev.full_dps_audit,
    mechanics = findings,
    profiles = profiles,
  }
end

-- Public API 3: apply
function M.apply(opts)
  opts = opts or {}
  local targetProfile = opts.profile or "sustained_boss"
  -- CPU ms per phase (os.clock), returned as timings_ms and logged by the worker's [timing] line.
  local timings, tPhase = {}, os.clock()
  local function lap(name)
    local now = os.clock()
    timings[name] = math.floor((now - tPhase) * 1000 + 0.5)
    tPhase = now
  end
  local planPhases = {}
  local planRes = M.plan({
    locks = opts.locks,
    overrides = opts.overrides,
    active_only = opts.active_only,
    skip_restore_recalc = true, -- the selected profile's recalc below replaces it
    timings = planPhases,
  })
  lap("plan")
  timings.plan_phases = planPhases
  local ct = build.configTab

  -- Ensure ConfigSet 1 (imported) is never modified
  local importedId = 1
  local createdSets = {}
  local selectedSetId = importedId
  local profileOutputs = {}

  for _, prof in ipairs(planRes.profiles) do
    local cs = findOrCreateConfigSetByTitle(ct, prof.title)
    applyDecisionMapToConfigSet(cs, prof)
    createdSets[#createdSets + 1] = {
      profile_id = prof.id,
      config_set_id = cs.id,
      title = cs.title,
    }
    if prof.id == targetProfile then
      selectedSetId = cs.id
    elseif opts.apply_all_profiles then
      ct:SetActiveConfigSet(cs.id, false, true)
      recalcFrame()
      profileOutputs[prof.id] = {
        config_set_id = cs.id,
        title = cs.title,
        summary = snapshotSummary(build.calcsTab.mainOutput),
      }
    end
  end

  -- Leave selected profile active. Its recalc and group extraction run once, here, and feed both its
  -- profile_outputs entry and the top-level result (they used to run twice: group extraction is the
  -- costliest step on a heavy build).
  lap("profiles")
  ct:SetActiveConfigSet(selectedSetId, false, true)
  recalcFrame()
  local summary = snapshotSummary(build.calcsTab.mainOutput)
  lap("recalc")
  local groups = extractActiveGroups()
  lap("groups")
  if selectedSetId ~= importedId then
    local cs = ct.configSets[selectedSetId]
    profileOutputs[targetProfile] = {
      config_set_id = selectedSetId,
      title = cs and cs.title,
      summary = summary,
      groups = groups,
    }
  end

  return {
    active_profile = targetProfile,
    active_config_set_id = selectedSetId,
    imported_preserved = (ct.configSets[1] ~= nil),
    config_sets = createdSets,
    summary = summary,
    groups = groups,
    defences_live = extractDefences(build.calcsTab.mainOutput),
    profile_outputs = profileOutputs,
    full_dps_audit = planRes.full_dps_audit,
    timings_ms = timings,
  }
end

-- Public API 4: compare
function M.compare(opts)
  opts = opts or {}
  local focusProfile = opts.profile or "sustained_boss"
  -- The Imported snapshot recalc below replaces the probe's restore recalc.
  local planRes = M.plan({ locks = opts.locks, overrides = opts.overrides, active_only = opts.active_only, skip_restore_recalc = true })
  local ct = build.configTab

  -- Snapshot Imported (ConfigSet 1)
  ct:SetActiveConfigSet(1, false, true)
  recalcFrame()
  local importedSnap = snapshotSummary(build.calcsTab.mainOutput)

  local profileResults = {}
  local baselineSnap = nil
  local focusSetId = nil
  local focusPlan = nil

  for _, prof in ipairs(planRes.profiles) do
    local cs = findOrCreateConfigSetByTitle(ct, prof.title)
    applyDecisionMapToConfigSet(cs, prof)
    ct:SetActiveConfigSet(cs.id, false, true)
    recalcFrame()
    local snap = snapshotSummary(build.calcsTab.mainOutput)
    if prof.id == "baseline" then baselineSnap = snap end
    if prof.id == focusProfile then
      focusSetId = cs.id
      focusPlan = prof
    end
    profileResults[#profileResults + 1] = {
      id = prof.id,
      title = prof.title,
      config_set_id = cs.id,
      summary = snap,
      conflict_count = #(prof.conflicts or {}),
    }
  end

  local function calcDelta(fromVal, toVal)
    local d = round2(toVal - fromVal)
    local pct = fromVal > 0 and round2((toVal - fromVal) / fromVal * 100) or 0
    return { from = round2(fromVal), to = round2(toVal), delta = d, pct = pct }
  end

  -- Attach deltas vs Imported and vs Baseline
  for _, pr in ipairs(profileResults) do
    local s = pr.summary
    pr.vs_imported = {
      combined_dps = calcDelta(importedSnap.combined_dps, s.combined_dps),
      full_dps = calcDelta(importedSnap.full_dps, s.full_dps),
      total_ehp = calcDelta(importedSnap.defences.TotalEHP, s.defences.TotalEHP),
      phys_max_hit = calcDelta(importedSnap.defences.PhysicalMaximumHitTaken, s.defences.PhysicalMaximumHitTaken),
      fire_max_hit = calcDelta(importedSnap.defences.FireMaximumHitTaken, s.defences.FireMaximumHitTaken),
      chaos_max_hit = calcDelta(importedSnap.defences.ChaosMaximumHitTaken, s.defences.ChaosMaximumHitTaken),
    }
    if baselineSnap then
      pr.vs_baseline = {
        combined_dps = calcDelta(baselineSnap.combined_dps, s.combined_dps),
        total_ehp = calcDelta(baselineSnap.defences.TotalEHP, s.defences.TotalEHP),
      }
    end
  end

  -- Per-setting leave-one-out deltas for the focus profile
  local perSettingDeltas = {}
  if focusSetId and focusPlan then
    ct:SetActiveConfigSet(focusSetId, false, true)
    local fullOut = fastMainCalc(false)
    local fullDps = numOrZero(fullOut.CombinedDPS or fullOut.TotalDPS)
    local fullEhp = numOrZero(fullOut.TotalEHP)
    local fullPhys = numOrZero(fullOut.PhysicalMaximumHitTaken)

    local cs = ct.configSets[focusSetId]
    for var, d in pairs(focusPlan.decisions or {}) do
      if not isQuestVar(var) and (d.status == "enable" or d.status == "set-value") then
        local savedVal = cs.input[var]
        cs.input[var] = nil
        local withoutOut = fastMainCalc(false)
        cs.input[var] = savedVal

        local wDps = numOrZero(withoutOut.CombinedDPS or withoutOut.TotalDPS)
        local wEhp = numOrZero(withoutOut.TotalEHP)
        local wPhys = numOrZero(withoutOut.PhysicalMaximumHitTaken)

        perSettingDeltas[#perSettingDeltas + 1] = {
          var = var,
          label = d.label,
          value = d.value,
          status = d.status,
          dps_delta = round2(fullDps - wDps),
          dps_delta_pct = wDps > 0 and round2((fullDps - wDps) / wDps * 100) or 0,
          ehp_delta = round2(fullEhp - wEhp),
          ehp_delta_pct = wEhp > 0 and round2((fullEhp - wEhp) / wEhp * 100) or 0,
          phys_max_hit_delta = round2(fullPhys - wPhys),
        }
      end
    end
    -- Ties (often 0) break on var: the list is built from pairs(), whose order is not stable across runs.
    table.sort(perSettingDeltas, function(a, b)
      local da, db = math.abs(a.dps_delta_pct), math.abs(b.dps_delta_pct)
      if da ~= db then return da > db end
      return a.var < b.var
    end)
  end

  -- Restore Imported active set
  ct:SetActiveConfigSet(1, false, true)
  recalcFrame()

  return {
    focus_profile = focusProfile,
    imported = importedSnap,
    profiles = profileResults,
    per_setting_deltas = perSettingDeltas,
  }
end

-- Public API 5: export
function M.exportBuild(opts)
  opts = opts or {}
  local activeProfile = opts.active_profile or "sustained_boss"
  -- The selected profile's recalc below replaces the probe's restore recalc.
  local planRes = M.plan({ locks = opts.locks, overrides = opts.overrides, active_only = opts.active_only, skip_restore_recalc = true })
  local ct = build.configTab

  local selectedSetId = 1
  local configSetsMeta = {
    { id = 1, title = ct.configSets[1] and ct.configSets[1].title or "Default", preserved = true },
  }

  for _, prof in ipairs(planRes.profiles) do
    local cs = findOrCreateConfigSetByTitle(ct, prof.title)
    applyDecisionMapToConfigSet(cs, prof)
    configSetsMeta[#configSetsMeta + 1] = {
      id = cs.id,
      profile_id = prof.id,
      title = cs.title,
      preserved = false,
    }
    if prof.id == activeProfile then
      selectedSetId = cs.id
    end
  end

  ct:SetActiveConfigSet(selectedSetId, false, true)
  recalcFrame()

  local xmlOut = build:SaveDB("AutoConfigExport")
  if not xmlOut or xmlOut == "" then
    error("build:SaveDB failed to serialize XML")
  end

  return {
    active_profile = activeProfile,
    active_config_set_id = selectedSetId,
    config_sets = configSetsMeta,
    xml = xmlOut,
  }
end

return M
