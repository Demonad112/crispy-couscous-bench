-- Native calculation operations for the Workbench. Each HTTP job gets its own Lua state.
local M = {}
local json = require("dkjson")
local copiedGroups, copiedInputs, copiedItemNodes

-- Test-only: throws on the Nth pass through `name` when headless_calc.lua armed a fault for this request
-- (POB2_FAULT_INJECTION=1 plus a request "fault"). A no-op otherwise.
local function faultPoint(name)
  local f = rawget(_G, "POB2_FAULT")
  if f and f.point == name then
    f.hits = f.hits + 1
    if f.hits == f.at then error("injected fault: " .. name, 0) end
  end
end

local function object(t)
  return setmetatable(t or {}, { __jsontype = "object" })
end

local function copy(t)
  local result = object()
  for k, v in pairs(t or {}) do result[k] = v end
  return result
end

local function scalar(v)
  if type(v) == "number" then
    if v ~= v then return "nan" end
    if v == math.huge then return "inf" end
    if v == -math.huge then return "-inf" end
    return v
  end
  if type(v) == "string" or type(v) == "boolean" then return v end
end

local function stats(output, keys)
  local result = object()
  for k, v in pairs(output or {}) do
    if type(k) == "string" and (not keys or keys[k]) then result[k] = scalar(v) end
  end
  return result
end

local trialKeys = {}
for k in ("FullDPS CombinedDPS TotalEHP AverageDamage TotalDPS Life EnergyShield ManaUnreserved LifeUnreserved Spirit Speed ManaRegen LifeRegen TotalLifeRegen TotalESRegen PhysicalMaximumHitTaken FireMaximumHitTaken ColdMaximumHitTaken LightningMaximumHitTaken ChaosMaximumHitTaken ManaCost ManaPerSecondCost SpiritUnreserved Str Dex Int ReqStr ReqDex ReqInt FireResist ColdResist LightningResist ChaosResist"):gmatch("%S+") do
  trialKeys[k] = true
end

local function checkBuild()
  if launch.promptMsg or not (build and build.calcsTab and build.calcsTab.mainOutput) then
    error("PoB could not calculate this build with the installed data version.")
  end
end

function M.load(xml)
  local skills = common.classes.SkillsTab
  local load = skills.Load
  local config = common.classes.ConfigTab
  local loadConfig = config.Load
  local items = common.classes.ItemsTab
  local loadItems = items.Load
  items.Load = function(self, xml, ...)
    copiedItemNodes = {}
    for _, node in ipairs(xml) do
      if node.elem == "Item" and node.attrib.id then copiedItemNodes[node.attrib.id] = node end
    end
    return loadItems(self, xml, ...)
  end
  config.Load = function(self, xml, ...)
    copiedInputs = { [1] = {} }
    for _, node in ipairs(xml) do
      if node.elem == "ConfigSet" then
        local keys = {}
        copiedInputs[tonumber(node.attrib.id)] = keys
        for _, child in ipairs(node) do
          if child.elem == "Input" and child.attrib.name then keys[child.attrib.name] = true end
        end
      elseif node.elem == "Input" and node.attrib.name then
        copiedInputs[1][node.attrib.name] = true
      end
    end
    return loadConfig(self, xml, ...)
  end
  skills.Load = function(self, ...)
    local result = load(self, ...)
    copiedGroups = {}
    for i, group in ipairs(self.socketGroupList) do copiedGroups[i] = group end
    return result
  end
  copiedGroups, copiedInputs, copiedItemNodes = {}, {}, {}
  launch.promptMsg = nil
  local ok, err = pcall(loadBuildFromXML, xml, "Workbench")
  skills.Load, config.Load, items.Load = load, loadConfig, loadItems
  if not ok then error(err) end
  checkBuild()
end

local function frame()
  build.buildFlag = true
  runCallback("OnFrame")
  checkBuild()
  return build.calcsTab.mainOutput
end

local function groupName(group, index)
  local active = group.displaySkillList and group.displaySkillList[1]
  local effect = active and active.activeEffect and active.activeEffect.grantedEffect
  return (group.label ~= "" and group.label) or (effect and effect.name) or group.displayLabel or ("Group " .. index)
end

local function groupList()
  local rows, mapped = {}, {}
  for index, group in ipairs(build.skillsTab.socketGroupList) do
    local xmlIndex
    for id, original in ipairs(copiedGroups) do
      if original == group then xmlIndex = id; mapped[id] = true; break end
    end
    local supports = {}
    for id, gem in ipairs(group.gemList or {}) do
      if gem.gemData and gem.gemData.grantedEffect and gem.gemData.grantedEffect.support then
        supports[#supports + 1] = { id = id, name = gem.gemData.name, enabled = gem.enabled ~= false }
      end
    end
    rows[#rows + 1] = {
      group = index, xml_index = xmlIndex, skill = groupName(group, index),
      enabled = group.enabled == true, included = group.includeInFullDPS == true,
      count = group.groupCount or 1, supports = supports, source = group.source,
      active_count = #(group.displaySkillList or {}),
    }
  end
  for id, group in ipairs(copiedGroups) do
    if not mapped[id] then
      rows[#rows + 1] = {
        xml_index = id, skill = groupName(group, id), enabled = group.enabled == true,
        included = group.includeInFullDPS == true, reason = "PoB merged this group or its source is inactive.",
      }
    end
  end
  return rows
end

local function scope(overrides)
  for key, included in pairs(overrides or {}) do
    local group = copiedGroups[tonumber(key)]
    local found
    for _, active in ipairs(build.skillsTab.socketGroupList) do
      if active == group then found = true; break end
    end
    if not found or not group.enabled then error("Selected Full DPS group is unavailable.") end
    group.includeInFullDPS = included
  end
end

local function clearInputs(values)
  local input = build.configTab.input
  for k in pairs(input) do input[k] = nil end
  for k, v in pairs(values) do input[k] = v end
end

local function configure(imported, overlay, trial)
  clearInputs(imported)
  local config = build.configTab
  for key, value in pairs(overlay or {}) do
    local control = config.varControls[key]
    local valid = false
    if control and control.list and type(value) == "string" then
      for _, option in ipairs(control.list) do
        if option.val == value then valid = true; break end
      end
    elseif control and type(value) == "boolean" then
      valid = config:GetDefaultState(key, "boolean") == false or type(imported[key]) == "boolean"
    end
    if not valid then error("Unsupported configuration value.") end
    config.input[key] = value
  end
  config:BuildModList()
  if not trial then return frame() end
  -- The same MAIN pass used by OnFrame, without the CALCS tab and calculator setup.
  wipeGlobalCache()
  local tab = build.calcsTab
  if trial == "selected" then
    tab.mainEnv = tab.calcs.initEnv(build, "MAIN")
    tab.calcs.perform(tab.mainEnv)
  else
    tab.mainEnv = tab.calcs.buildOutput(build, "MAIN")
  end
  tab.mainOutput = tab.mainEnv.player.output
  checkBuild()
  return tab.mainOutput
end

local function context()
  local config = object()
  for key, value in pairs(build.configTab.input) do
    if type(value) ~= "table" then config[key] = scalar(value) end
  end
  local groups = {}
  for index, group in ipairs(build.skillsTab.socketGroupList) do
    if group.enabled and group.includeInFullDPS then groups[#groups + 1] = index end
  end
  return {
    config_set = build.configTab.activeConfigSetId, skill_set = build.skillsTab.activeSkillSetId,
    item_set = build.itemsTab.activeItemSetId, tree_set = build.treeTab.activeSpec,
    main_group = build.mainSocketGroup, groups = groups, config = config,
    class_name = build.spec and build.spec.curClassName,
    ascendancy_name = build.spec and build.spec.curAscendClassName,
  }
end

local function snapshot(out)
  local rows = {}
  for _, skill in ipairs(out.SkillDPS or {}) do
    rows[#rows + 1] = {
      name = skill.name, source = skill.source or skill.trigger, part = skill.skillPart,
      dps = scalar(skill.dps), count = skill.count or 1,
      total = scalar(skill.dps * (skill.count or 1)),
    }
  end
  local main = build.calcsTab.mainEnv.player.mainSkill
  local exported, exportStats = {}, {}
  build:Save(exported)
  for _, row in ipairs(exported) do
    if row.elem == "PlayerStat" or row.elem == "MinionStat" or row.elem == "FullDPSSkill" or row.elem == "Buffs" then
      exportStats[#exportStats + 1] = { tag = row.elem, attributes = row.attrib }
    end
  end
  return {
    context = context(), export_stats = exportStats, stats = stats(out), minion = out.Minion and stats(out.Minion), contributions = rows,
    main_group = build.mainSocketGroup,
    main_skill = main and main.activeEffect.grantedEffect.name,
    show_average = main and main.skillData and main.skillData.showAverage == true,
    main_hand = out.MainHand and stats(out.MainHand),
    off_hand = out.OffHand and stats(out.OffHand),
  }
end

local function differences(before, after)
  local result = object()
  for key in pairs(trialKeys) do
    if type(before[key]) == "number" and type(after[key]) == "number" then
      result[key] = scalar(after[key] - before[key])
    end
  end
  return result
end

local function isShown(key)
  local config = build.configTab
  local control = config.varControls[key]
  if not control then return false end
  local previous = config.toggleConfigs
  config.toggleConfigs = false
  local ok, shown = pcall(function()
    if type(control.shown) == "function" then return control.shown() end
    return control.shown
  end)
  config.toggleConfigs = previous
  return ok and shown
end

-- Conservatively estimate recent critical strikes using one critical roll per eligible use.
-- This estimate controls a PoB setting. PoB calculates all reported output and deltas.
local function selfUsedSkill()
  local main = build.calcsTab.mainEnv.player.mainSkill
  local flags = main and main.activeEffect.statSet.skillFlags
  if flags and not (main.triggeredBy or main.minion or main.totemId or flags.totem) then return flags end
end

local function criticalUptime(out)
  local flags = selfUsedSkill()
  if not flags or not flags.hit then return nil end
  local crit, speed, hit = out.CritChance, out.Speed, out.HitChance
  if type(crit) ~= "number" or type(speed) ~= "number" or type(hit) ~= "number" then return nil end
  local chance = math.min(1, math.max(0, crit * hit / 10000))
  local attempts = math.max(0, math.floor(4 * speed))
  if attempts == 0 then return 0 end
  return 1 - (1 - chance) ^ attempts
end

local profileNames = { "mapping", "boss" }
local sustainedBossKillConditions = {
  "conditionKilledRecently", "conditionKilledShockedLast3Seconds",
}

local reviewFields = {
  enemyIsBoss = "Enemy type", conditionCritRecently = "Crit Recently",
  conditionKilledRecently = "Killed Recently", conditionEnemyOnProfaneGround = "Enemy on Profane Ground",
  conditionKilledShockedLast3Seconds = "Killed a Shocked enemy in the last 3 seconds",
  conditionUsedSkillRecently = "Used a Skill Recently", conditionAttackedRecently = "Attacked Recently",
  conditionCastSpellRecently = "Cast a Spell Recently", conditionHitRecently = "Hit Recently",
}

local function reviewProfile(imported, base, name, manual)
  local overlay, decisions = object(), {}
  local config = build.configTab
  local function propose(key, value, reason, borderline)
    if not config.varControls[key] then return end
    local previous = imported[key]
    local explicit = copiedInputs[config.activeConfigSetId] or {}
    local defaulted = not explicit[key]
    if previous == nil then previous = config:GetDefaultState(key, type(value)) end
    local effective = manual and manual[key]
    if effective == nil then effective = value end
    overlay[key] = effective
    decisions[#decisions + 1] = {
      key = key, label = reviewFields[key], imported = scalar(previous), imported_default = defaulted,
      value = effective, suggested = value, reason = reason, borderline = not not borderline,
      manual = manual ~= nil and manual[key] ~= nil,
    }
  end
  local boss = name == "boss"
  propose("enemyIsBoss", boss and "Pinnacle" or "None", boss and "Models a sustained Pinnacle boss fight." or "Models clearing ordinary map enemies.")
  if boss then
    for _, key in ipairs(sustainedBossKillConditions) do
      if imported[key] == true then
        propose(key, false, "The sustained profile assumes a single target without adds.")
      end
    end
  end
  local enemy = configure(imported, overlay)
  if isShown("conditionCritRecently") or imported.conditionCritRecently == true then
    local neutral = copy(overlay)
    neutral.conditionCritRecently = false
    enemy = configure(imported, neutral)
    local uptime = criticalUptime(enemy)
    local enabled = uptime ~= nil and uptime >= 0.9
    local reason = uptime
      and string.format("Estimated %.1f%% chance of a crit in four seconds using the selected skill, measured with this flag off.", uptime * 100)
      or "PoB did not report enough main-skill data to establish recent crit uptime."
    propose("conditionCritRecently", enabled, reason, uptime == nil or (uptime >= 0.5 and not enabled))
  end
  local hasProfaneRitual = false
  for _, group in ipairs(build.skillsTab.socketGroupList) do
    if group.enabled then
      for _, gem in ipairs(group.gemList or {}) do
        if gem.enabled ~= false and gem.skillId == "ProfaneRitualPlayer" then hasProfaneRitual = true end
      end
    end
  end
  if hasProfaneRitual or isShown("conditionEnemyOnProfaneGround") or imported.conditionEnemyOnProfaneGround == true then
    local reason = hasProfaneRitual and
      "Profane Ritual can create Profane Ground. Verify corpse availability, trigger rate and time on the target."
      or "The engine did not establish a sustainable source of Profane Ground for this profile."
    propose("conditionEnemyOnProfaneGround", false, reason, true)
  end
  local flags = selfUsedSkill()
  local regular = flags and (enemy.Speed or 0) > 0
  local function recent(key, applicable, reason)
    if applicable and isShown(key) then
      propose(key, true, reason)
    elseif boss and imported[key] == true then
      propose(key, false, "The selected self-used skill does not establish this condition.", true)
    end
  end
  recent("conditionUsedSkillRecently", regular, "This profile assumes regular use of the selected self-used skill.")
  recent("conditionAttackedRecently", regular and flags.attack, "The selected skill is a self-used attack.")
  recent("conditionCastSpellRecently", regular and flags.spell, "The selected skill is a self-cast spell.")
  recent("conditionHitRecently", regular and flags.hit and (enemy.HitChance or 0) >= 90,
    "The selected skill can reliably land hits in the recent window.")
  for key, value in pairs(manual or {}) do
    overlay[key] = value
  end
  local out = configure(imported, overlay)
  local result = snapshot(out)
  for _, decision in ipairs(decisions) do
    local alternative = copy(overlay)
    if decision.value == decision.imported then
      decision.diff = differences(out, out)
    end
    if type(decision.value) == "boolean" then
      alternative[decision.key] = not decision.value
      local toggled = configure(imported, alternative)
      local on = decision.value and out or toggled
      local off = decision.value and toggled or out
      decision.on_minus_off = differences(off, on)
      if decision.imported == not decision.value then decision.diff = differences(toggled, out) end
    end
    if not decision.diff then
      alternative[decision.key] = imported[decision.key]
      decision.diff = differences(configure(imported, alternative), out)
    end
  end
  result.decisions = decisions
  result.overlay = overlay
  result.delta = differences(base, out)
  return result
end

local function selectedOutput(group)
  local previous = build.mainSocketGroup
  build.mainSocketGroup = group
  wipeGlobalCache()
  local calcs = build.calcsTab.calcs
  local env = calcs.initEnv(build, "MAIN")
  calcs.perform(env)
  build.mainSocketGroup = previous
  return env
end

local function skillRows()
  local list = build.skillsTab.socketGroupList
  local oldMain = build.mainSocketGroup
  local rows = {}
  for index, group in ipairs(list) do
    local oldActive = group.mainActiveSkill
    local count = #(group.displaySkillList or {})
    if group.enabled and count > 0 then
      for active = 1, count do
        group.mainActiveSkill = active
        local env = selectedOutput(index)
        local main = env.player.mainSkill
        local out = env.player.output
        rows[#rows + 1] = {
          group = index, active = active, skill = main and main.activeEffect.grantedEffect.name or groupName(group, index),
          total_dps = scalar(out.TotalDPS), combined_dps = scalar(out.CombinedDPS or out.TotalDPS),
          average_damage = scalar(out.AverageDamage), speed = scalar(out.Speed),
          show_average = main and main.skillData and main.skillData.showAverage == true or false,
          stats = stats(out), main_hand = out.MainHand and stats(out.MainHand), off_hand = out.OffHand and stats(out.OffHand),
        }
      end
    end
    group.mainActiveSkill = oldActive
  end
  build.mainSocketGroup = oldMain
  frame()
  return rows
end

local function validGroup(id)
  local group = build.skillsTab.socketGroupList[id]
  if not group or not group.enabled or not group.displaySkillList or not group.displaySkillList[1] then
    error("Select an enabled skill group.")
  end
  return group
end

local function supportOptions(groupId, position, selectedOnly)
  local group = validGroup(groupId)
  local socket = group.gemList[position]
  if not socket or not (socket.gemData and socket.gemData.grantedEffect and socket.gemData.grantedEffect.support) then
    error("Select an existing support socket to replace.")
  end
  local existing, families = {}, {}
  for index, gem in ipairs(group.gemList) do
    if gem.gemId then existing[gem.gemId] = true end
    local family = gem.gemData and gem.gemData.gemFamily
    if selectedOnly and family and index ~= position and gem.enabled ~= false then families[family] = true end
  end
  local result = {}
  for id, gem in pairs(data.gems) do
    if not existing[id] and not families[gem.gemFamily] and gem.grantedEffect and gem.grantedEffect.support then
      for index, active in ipairs(group.displaySkillList) do
        if (not selectedOnly or index == (group.mainActiveSkill or 1)) and calcLib.canGrantedEffectSupportActiveSkill(gem.grantedEffect, active) then
          result[#result + 1] = { id = id, name = gem.name }
          break
        end
      end
    end
  end
  table.sort(result, function(a, b) return a.name == b.name and a.id < b.id or a.name < b.name end)
  return result
end

local function applySupport(edit)
  local group = validGroup(edit.group)
  local replacement
  for _, candidate in ipairs(supportOptions(edit.group, edit.position, edit.advisor)) do
    if candidate.id == edit.id then replacement = data.gems[edit.id]; break end
  end
  if not replacement then error("This support cannot be used in the selected socket.") end
  local original = group.gemList[edit.position]
  group.gemList[edit.position] = {
    level = build.skillsTab:ProcessGemLevel(replacement), quality = edit.advisor and original.quality or 0, count = 1,
    enabled = true, enableGlobal1 = true, enableGlobal2 = true, gemId = replacement.id,
    nameSpec = replacement.name, skillId = replacement.grantedEffectId, gemData = replacement,
  }
  build.skillsTab:ProcessSocketGroup(group)
  return replacement.name, function()
    group.gemList[edit.position] = original
    build.skillsTab:ProcessSocketGroup(group)
  end
end

local function slots()
  local result = {}
  for _, slot in ipairs(build.itemsTab.orderedSlots) do
    if not slot.nodeId and slot:IsShown() and not slot.slotName:match("^Flask") and not slot.slotName:match("^Charm") then
      result[#result + 1] = slot.slotName
    end
  end
  return result
end

local numberPattern = "%-?%d+%.?%d*"

local function numberTokens(line)
  local values = {}
  local template = line:gsub(numberPattern, function(value)
    values[#values + 1] = tonumber(value)
    return "#"
  end)
  return template, values
end

local function affixRanges(item)
  local result = {}
  for _, mod in pairs(item.affixes or {}) do
    if (mod.type == "Prefix" or mod.type == "Suffix") and mod.level <= item.itemLevel and item:GetModSpawnWeight(mod) > 0 then
      for _, line in ipairs(mod) do
        local template, min = numberTokens(itemLib.applyRange(line, 0))
        local _, max = numberTokens(itemLib.applyRange(line, 1))
        if #min > 0 and #min == #max then
          result[template] = result[template] or {}
          table.insert(result[template], { min = min, max = max, line = line, hybrid = #mod > 1 })
        end
      end
    end
  end
  return result
end

local function matchedRange(ranges, line)
  local template, current = numberTokens(line)
  local match
  for _, candidate in ipairs(ranges[template] or {}) do
    local fits = true
    for i, value in ipairs(current) do
      if value < math.min(candidate.min[i], candidate.max[i]) or value > math.max(candidate.min[i], candidate.max[i]) then
        fits = false
        break
      end
    end
    if fits then
      if candidate.hybrid or (match and match ~= candidate.line) then return nil end
      match = candidate.line
    end
  end
  if match and itemLib.applyRange(match, 1) ~= line then return match end
end

local function gearTarget(slotName)
  local slot = build.itemsTab.slots[slotName]
  local equipped = slot and build.itemsTab.items[slot.selItemId]
  if not equipped or equipped.rarity ~= "RARE" or equipped.corrupted or equipped.mirrored or equipped.sanctified then return nil end
  local item = new("Item"):Item(equipped.raw)
  local improved = false
  local ranges = item.itemLevel and not item.catalyst and affixRanges(item) or {}
  for _, line in ipairs(item.explicitModLines or {}) do
    if not (line.fractured or line.desecrated or line.crafted or line.custom or line.disabled or line.mutated or line.unscalable or line.corruptedRange) then
      local knownRange = type(line.range) == "number" and line.range >= 0 and line.range < 1 and
        itemLib.applyRange(line.line, line.range) ~= itemLib.applyRange(line.line, 1)
      local inferred = not knownRange and matchedRange(ranges, line.line)
      if knownRange or inferred then
        line.line, line.range = inferred or line.line, 1
        improved = true
      end
    end
  end
  if improved then
    item.uniqueID = nil
    return item:BuildRaw()
  end
end

local function applyItem(edit)
  local raw = edit.raw
  if edit.target then raw = gearTarget(edit.slot) end
  if not raw then error("This slot has no eligible ranged rare modifiers for an upgrade target.") end
  local item = new("Item"):Item(raw)
  local tab = build.itemsTab
  local slot = tab.slots[edit.slot]
  if not slot or slot.nodeId or not slot:IsShown() or not item.base or not tab:IsItemValidForSlot(item, edit.slot) then
    error("This item cannot be equipped in the selected slot.")
  end
  local oldId = slot.selItemId
  tab:AddItem(item, true)
  slot:SetSelItemId(item.id)
  return edit.target and "Top rolls on equipped rare" or item.title or item.name, function()
    slot:SetSelItemId(oldId)
    tab:DeleteItem(item, true)
  end
end

local function apply(edit)
  if edit.kind == "gear" then return applyItem(edit) end
  return applySupport(edit)
end

local function saveBuild(preserveItems)
  -- PoB's export omits values equal to defaults. Preserve explicit imported false/zero/default values.
  local tab = build.configTab
  local save = tab.Save
  tab.Save = function(self, xml)
    save(self, xml)
    for _, node in ipairs(xml) do
      local written = {}
      for _, child in ipairs(node) do
        if child.elem == "Input" then written[child.attrib.name] = true end
      end
      local setId = tonumber(node.attrib.id)
      for key in pairs(copiedInputs[setId] or {}) do
        local value = self.configSets[setId].input[key]
        local kind = type(value)
        if not written[key] and (kind == "boolean" or kind == "number" or kind == "string") then
          node[#node + 1] = { elem = "Input", attrib = { name = key, [kind] = tostring(value) } }
        end
      end
    end
  end
  local itemTab = build.itemsTab
  local saveItems = itemTab.Save
  if preserveItems then
    itemTab.Save = function(self, xml)
      -- The saved item list contains both inline ranges and legacy ModRange records.
      -- Reuse untouched item nodes. New items already carry exact tooltip ranges inline.
      for _, item in pairs(self.items) do
        item.BuildAndParseRaw = function() end
      end
      local ok, err = pcall(saveItems, self, xml)
      for _, item in pairs(self.items) do item.BuildAndParseRaw = nil end
      if not ok then error(err) end
      for index, node in ipairs(xml) do
        if node.elem == "Item" then
          local original = copiedItemNodes[node.attrib.id]
          if original then
            xml[index] = original
          else
            for i = #node, 2, -1 do node[i] = nil end
          end
        end
      end
    end
  end
  local ok, xml = pcall(build.SaveDB, build, "code")
  tab.Save, itemTab.Save = save, saveItems
  if not ok or not xml then error("PoB could not serialize the working build.") end
  return xml
end

-- Advisor comparisons use the same operations and pinned data in both runtimes.
local activeAlternatives = { FireballPlayer = "SparkPlayer", SparkPlayer = "FireballPlayer" }

local function advisorProfiles(imported, request)
  local profiles = { mapping = { enemyIsBoss = "None" }, boss = { enemyIsBoss = "Pinnacle" } }
  for _, key in ipairs(sustainedBossKillConditions) do
    if imported[key] == true then profiles.boss[key] = false end
  end
  for name, values in pairs(request.profiles or {}) do
    for key, value in pairs(values) do profiles[name][key] = value end
  end
  return profiles
end

local function advisorGroup(edit)
  local group = copiedGroups[edit.group]
  if group and group.enabled then
    for index, active in ipairs(build.skillsTab.socketGroupList) do
      if active == group then return index, group end
    end
  end
  error("The imported skill group is inactive or was merged by PoB.")
end

local function advisorSlot(slotName)
  local tab = build.itemsTab
  local slot = tab.slots[slotName]
  local weaponSet = build.calcsTab.mainEnv.weaponSet or (tab.activeItemSet.useSecondWeaponSet and 2 or 1)
  if not slot or slot.nodeId or slot.inactive or not tab.items[slot.selItemId] or
      slotName:match("^Flask") or slotName:match("^Charm") or
      (slot.weaponSet and slot.weaponSet ~= weaponSet) or (not slot.weaponSet and not slot:IsShown()) then
    error("Choose an occupied slot on the calculated weapon set.")
  end
  return tab.items[slot.selItemId]
end

local function activeCandidate(group)
  if #(group.displaySkillList or {}) ~= 1 or group.source then return end
  for position, gem in ipairs(group.gemList or {}) do
    if gem.enabled ~= false and activeAlternatives[gem.skillId] then
      for id, dataGem in pairs(data.gems) do
        if dataGem.grantedEffectId == activeAlternatives[gem.skillId] then return position, id, gem end
      end
    end
  end
end

local function advisorApply(edit)
  if edit.kind == "gear" then
    local equipped = advisorSlot(edit.slot)
    local raw = edit.target and gearTarget(edit.slot) or edit.raw
    if not raw then error("No verified higher rolls on this item.") end
    local parsed = new("Item"):Item(raw)
    if not parsed.base then error("PoB could not parse the replacement item.") end
    if parsed.requirements and (parsed.requirements.level or 0) > (build.characterLevel or 0) then
      error("Replacement exceeds your character level.")
    end
    -- Generated targets preserve the equipped affixes and their tiers. For a supplied
    -- tooltip, require the known non-numeric, potentially build-enabling lines to survive.
    if not edit.target then
      for _, kind in ipairs({ "implicitModLines", "explicitModLines" }) do
        for _, mod in ipairs(equipped[kind] or {}) do
          if not mod.line:find("%d") and not raw:find(mod.line, 1, true) then
            error("Replacement removes an equipped modifier that may enable the build.")
          end
        end
      end
    end
    local name, restore = applyItem({ slot = edit.slot, raw = raw })
    return edit.target and "Upgrade target" or name, restore, equipped.title or equipped.name, raw, equipped.raw
  end
  local live, group = advisorGroup(edit)
  if edit.kind == "support" then
    local gem = group.gemList[edit.position]
    if not gem or gem.enabled == false then error("Choose an enabled socketed support.") end
    local name, restore = applySupport({ group = live, position = edit.position, id = edit.id, advisor = true })
    return name, restore, gem.gemData.name
  end
  local position, id, gem = activeCandidate(group)
  if id ~= edit.id or position ~= edit.position then error("This active-skill replacement has no verified comparable role.") end
  local replacement = data.gems[id]
  local level = replacement.grantedEffect.levels[gem.level or 1]
  if not level or (level.levelRequirement or 0) > (build.characterLevel or 0) then
    error("The active replacement cannot be used at this gem and character level.")
  end
  local shown = group.displaySkillList[group.mainActiveSkill or 1]
  if shown and (shown.triggeredBy or shown.minion or shown.totemId) then
    error("Only comparable self-cast active skills can be swapped.")
  end
  local newGem = copy(gem)
  newGem.gemId, newGem.gemData = id, replacement
  newGem.skillId, newGem.nameSpec = replacement.grantedEffectId, replacement.name
  newGem.skillPart, newGem.skillPartCalcs = nil, nil
  group.gemList[position] = newGem
  build.skillsTab:ProcessSocketGroup(group)
  local active = group.displaySkillList[group.mainActiveSkill or 1]
  for _, support in ipairs(group.gemList) do
    local effect = support.gemData and support.gemData.grantedEffect
    if support.enabled ~= false and effect and effect.support and
        not (active and calcLib.canGrantedEffectSupportActiveSkill(effect, active)) then
      error("This active replacement would lose an enabled support.")
    end
  end
  local function restore()
    group.gemList[position] = gem
    build.skillsTab:ProcessSocketGroup(group)
  end
  return replacement.name, restore, gem.gemData.name
end

local function destination(edit)
  if edit.kind == "gear" then return "slot:" .. edit.slot end
  return "group:" .. edit.group
end

local function checkPair(edits)
  if #edits == 2 and destination(edits[1]) == destination(edits[2]) then
    error("Both edits affect the same item slot or skill group.")
  end
end

local function skillDetails(index, group, out)
  local env = index == build.mainSocketGroup and build.calcsTab.mainEnv or selectedOutput(index)
  local main = env.player.mainSkill
  local effect = main and main.activeEffect.grantedEffect
  local source = main and main.activeEffect.srcInstance
  local weaponSet = env.weaponSet
  return {
    name = effect and effect.name or groupName(group, index),
    skill_id = effect and effect.id,
    show_average = main and main.skillData and main.skillData.showAverage == true or false,
    stats = stats(index == build.mainSocketGroup and out or env.player.output, trialKeys),
    weapon_set = weaponSet, part = source and source.skillPart,
    role = main and (main.triggeredBy and "trigger" or main.minion and "minion" or
      main.skillTypes and main.skillTypes[SkillType.Buff] and "utility" or
      main.skillData and main.skillData.showAverage and "finisher") or "sustain",
    minion = env.player.output.Minion and stats(env.player.output.Minion, trialKeys),
  }
end

local function advisorContext()
  local result = context()
  local long = {}
  for key, value in pairs(result.config) do
    if type(value) == "string" and #value > 2048 then
      long[#long + 1] = key
      result.config[key] = nil
    end
  end
  table.sort(long)
  if #long > 0 then result.long_inputs_in_export = long end
  return result
end

local function advisorTrial(imported, profiles, groups, trialMode)
  local result = object()
  for _, profile in ipairs(profileNames) do
    local out = configure(imported, profiles[profile], trialMode)
    local skills = object()
    for xmlIndex in pairs(groups) do
      local index, group = advisorGroup({group = xmlIndex})
      skills[tostring(xmlIndex)] = skillDetails(index, group, out)
    end
    local active = build.calcsTab.mainEnv.player.mainSkill
    result[profile] = {
      stats = stats(out, trialKeys), minion = out.Minion and stats(out.Minion, trialKeys),
      context = advisorContext(), skills = skills,
      main_skill = active and active.activeEffect.grantedEffect.name,
      show_average = active and active.skillData and active.skillData.showAverage == true or false,
    }
  end
  return result
end

local function advisorSockets()
  local groups, slotsToTest = {}, {}
  for _, row in ipairs(groupList()) do
    if row.group and row.xml_index and row.enabled and (row.active_count or 0) > 0 then
      row.primary = row.group == build.mainSocketGroup
      groups[#groups + 1] = row
    end
  end
  table.sort(groups, function(a, b)
    if a.primary ~= b.primary then return a.primary end
    return a.xml_index < b.xml_index
  end)
  for _, slot in ipairs(build.itemsTab.orderedSlots) do
    local ok = pcall(advisorSlot, slot.slotName)
    if ok then slotsToTest[#slotsToTest + 1] = slot.slotName end
  end
  return groups, slotsToTest
end

local function advisorCandidates(request, groups, equipped)
  local candidates, supportLists = {}, {}
  if not request.group then
    for _, slot in ipairs(equipped) do
      if gearTarget(slot) then candidates[#candidates + 1] = { kind = "gear", slot = slot, target = true } end
    end
  end
  for _, row in ipairs(groups) do
    if not request.group or row.xml_index == request.group then
      local socket
      for _, support in ipairs(row.supports) do
        if support.enabled and (not request.position or support.id == request.position) then socket = support.id; break end
      end
      if socket then
        local choices = supportOptions(row.group, socket, true)
        local ordered = {}
        -- Sample a spread of compatible supports deterministically. Prefer normal
        -- supports in the automatic shortlist; a targeted pass can test more.
        for _, choice in ipairs(choices) do
          local gem = data.gems[choice.id]
          if not (gem.tagString or ""):lower():find("lineage", 1, true) then ordered[#ordered + 1] = choice end
        end
        -- Sample across the complete compatible list instead of biasing toward its first names.
        local count = math.min(#ordered, request.group and 24 or 4)
        local edits = {}
        for i = 1, count do
          local index = 1 + math.floor((i - 0.5) * #ordered / count)
          edits[#edits + 1] = {kind = "support", group = row.xml_index, position = socket, id = ordered[index].id}
        end
        if #edits > 0 then supportLists[#supportLists + 1] = edits end
        row.tested_socket, row.compatible_supports = socket, #choices
      end
      local socketId, id = activeCandidate(build.skillsTab.socketGroupList[row.group])
      if socketId then candidates[#candidates + 1] = {kind = "active", group = row.xml_index, position = socketId, id = id} end
    end
  end
  for j = 1, 32 do
    for _, list in ipairs(supportLists) do
      if list[j] then candidates[#candidates + 1] = list[j] end
    end
  end
  return candidates
end

local function advisorRotation(imported, profile, boss, trialMode)
  local out = configure(imported, profile, trialMode)
  local env = build.calcsTab.mainEnv
  local main = env.player.mainSkill
  local mainTypes = main and main.skillTypes or {}
  local strike = mainTypes[SkillType.MeleeSingleTarget] and selfUsedSkill()
  local advice = "Use this skill while its requirements are met."
  if main and main.minion then advice = "Keep the configured minions active. Their count and selected skill come from the imported build." end
  if main and main.triggeredBy then advice = "Maintain the imported trigger and its requirements to use this skill." end
  if strike then advice = "Land hits with this strike. Check the listed mana cost and the active weapon set." end
  local rows = { { id = "sustain", skill = boss.main_skill, show_average = boss.show_average,
    stats = boss.stats, minion = boss.minion, context = boss.context, prerequisite = advice, weapon_set = env.weaponSet } }

  local setup
  if not strike then
    for index, group in ipairs(build.skillsTab.socketGroupList) do
      local active = group.displaySkillList and group.displaySkillList[group.mainActiveSkill or 1]
      local effect = active and active.activeEffect.grantedEffect
      if group.enabled and effect and effect.id == "MeleeQuarterstaffPlayer" then
        local selected = selectedOutput(index)
        local skill = selected.player.mainSkill
        if selected.weaponSet == env.weaponSet and skill and not skill.triggeredBy and
            (selected.player.output.CombinedDPS or 0) > 0 then
          local stepContext = advisorContext()
          stepContext.main_group = index
          setup = { id = "setup", skill = effect.name, stats = stats(selected.player.output, trialKeys),
            context = stepContext, weapon_set = selected.weaponSet,
            prerequisite = "Land successful quarterstaff strikes to build Combo before placing Tempest Bell." }
          break
        end
      end
    end
  end
  if strike or setup then
    for index, group in ipairs(build.skillsTab.socketGroupList) do
      local active = group.displaySkillList and group.displaySkillList[group.mainActiveSkill or 1]
      local effect = active and active.activeEffect.grantedEffect
      if group.enabled and effect and effect.id == "TempestBellPlayer" then
        local selected = selectedOutput(index)
        local bell = selected.player.mainSkill
        if bell and not bell.triggeredBy and selected.weaponSet == env.weaponSet and
            not (bell.skillFlags and bell.skillFlags.disable) then
          local stepContext = advisorContext()
          stepContext.main_group = index
          if setup then
            table.insert(rows, 1, setup)
          else
            rows[1].prerequisite = "Sustain damage with this strike while building Combo for Tempest Bell."
          end
          rows[#rows + 1] = { id = "burst", skill = effect.name, weapon_set = selected.weaponSet,
            stats = stats(selected.player.output, trialKeys), context = stepContext, show_average = true,
            damage_label = "Average hit for selected Bell part",
            prerequisite = "At maximum Combo and with a use available, place the Bell. Strike it to trigger shockwaves. This value is for the selected PoB2 skill part." }
          break
        end
      end
    end
  end

  -- Turn off toggled equipment only. Incoming hit settings stay identical.
  local toggled = {}
  for name, slot in pairs(build.itemsTab.slots) do
    if (name:match("^Flask") or name:match("^Charm")) and slot.active and build.itemsTab.items[slot.selItemId] then
      slot.active = false
      toggled[#toggled + 1] = name
    end
  end
  local recoveryProfile = copy(profile)
  local chargeSkill
  if imported.usePowerCharges == true then
    for _, skill in ipairs(env.player.activeSkillList or {}) do
      local effect = skill.activeEffect.grantedEffect
      local types = skill.skillTypes or {}
      if not skill.triggeredBy and not skill.minion and types[SkillType.SkillConsumesPowerChargesOnUse]
          and (skill.socketGroup and skill.socketGroup.usingSkillSet == env.weaponSet) then
        recoveryProfile.usePowerCharges = false
        chargeSkill = effect.name
        break
      end
    end
  end
  if #toggled > 0 or chargeSkill then
    table.sort(toggled)
    out = configure(imported, recoveryProfile, trialMode)
    rows[#rows + 1] = { id = "vulnerable", skill = boss.main_skill, stats = stats(out, trialKeys),
      minion = out.Minion and stats(out.Minion, trialKeys),
      context = advisorContext(), weapon_set = env.weaponSet, show_average = boss.show_average, inactive_slots = toggled,
      prerequisite = chargeSkill and ("Reposition if needed after spending Power Charges with " .. chargeSkill ..
        ". This snapshot switches off the imported unspent-charge bonus.") or
        "Reposition if needed. This snapshot shows your build with the imported flask and charm effects turned off." }
    for _, name in ipairs(toggled) do build.itemsTab.slots[name].active = true end
  end
  return rows
end

local function advisor(request, imported)
  local start = os.clock()
  local profiles = advisorProfiles(imported, request)
  local groups, equipped = advisorSockets()
  local candidates = request.candidates or advisorCandidates(request, groups, equipped)
  local function safeResult(row)
    for _, profile in ipairs(profileNames) do
      local before, after = row.before[profile].stats, row.profiles[profile].stats
      for _, attr in ipairs({ "Str", "Dex", "Int" }) do
        if type(after[attr]) == "number" and type(after["Req" .. attr]) == "number" and
            after[attr] < after["Req" .. attr] and
            after["Req" .. attr] - after[attr] > math.max(0, (before["Req" .. attr] or 0) - (before[attr] or 0)) then
          return false, "The swap creates or worsens an attribute shortage."
        end
      end
      for _, key in ipairs({ "SpiritUnreserved", "ManaUnreserved", "LifeUnreserved" }) do
        if type(after[key]) == "number" and after[key] < 0 and
            after[key] < math.min(0, before[key] or 0) then
          return false, "The swap creates or worsens a reservation shortage."
        end
      end
    end
    return true
  end
  local trialMode = request.browser_preview and "selected" or true
  local baselines = advisorTrial(imported, profiles, {}, trialMode)
  local result = { baselines = baselines, profiles = profiles, groups = groups, results = {}, pairs = {},
    available_trials = #candidates, skipped_trials = 0, equipped = equipped }

  local cachedSkillBaselines = {}
  local function measure(edits, export)
    local origins = {}
    for index, edit in ipairs(edits) do
      origins[index] = edit.kind ~= "gear" and "pinned_gem" or edit.target and "equipped_affix_range" or "supplied_item"
    end
    local row, restores = { edits = edits, origins = origins }, {}
    local ok, reason = pcall(function()
      checkPair(edits)
      local affected = {}
      local base = { mapping = copy(baselines.mapping), boss = copy(baselines.boss) }
      base.mapping.skills, base.boss.skills = object(), object()
      for _, edit in ipairs(edits) do
        if edit.group then
          affected[edit.group] = true
          if not cachedSkillBaselines[edit.group] then
            cachedSkillBaselines[edit.group] = advisorTrial(imported, profiles, {[edit.group] = true}, "selected")
          end
          for _, profile in ipairs(profileNames) do
            base[profile].skills[tostring(edit.group)] = cachedSkillBaselines[edit.group][profile].skills[tostring(edit.group)]
          end
        end
      end
      row.names, row.current, row.items, row.equipped_items, row.mechanics = {}, {}, object(), object(), object()
      for index, edit in ipairs(edits) do
        local name, restore, before, raw, original = advisorApply(edit)
        restores[index] = restore
        row.names[index], row.current[index] = name, before
        row.items[tostring(index)], row.equipped_items[tostring(index)] = raw, original
        local gem = edit.id and data.gems[edit.id]
        if gem and gem.grantedEffect then row.mechanics[tostring(index)] = gem.grantedEffect.description end
      end
      row.profiles, row.before = advisorTrial(imported, profiles, affected, trialMode), base
      for _, name in ipairs(profileNames) do
        row.profiles[name].delta = differences(base[name].stats, row.profiles[name].stats)
        for groupId, skill in pairs(row.profiles[name].skills) do
          skill.delta = differences(base[name].skills[groupId].stats, skill.stats)
        end
      end
      faultPoint("advisor_trial")
      local usable, rejection = safeResult(row)
      row.usable, row.rejection = usable, rejection
      if export then
        if not usable then error(rejection) end
        configure(imported, profiles[request.profile or "boss"])
        row.xml = saveBuild(true)
      end
    end)
    local restored = pcall(function()
      for index = #restores, 1, -1 do restores[index]() end
    end)
    if not ok or not restored then
      M.load(request.xml)
      scope(request.scope)
      return { edits = edits, error = not ok and (tostring(reason):gsub("^.-:%d+: ", "")) or "PoB could not restore this candidate." }
    end
    row.status = "calculated"
    return row
  end
  if request.operation == "advisor_export" then return measure(candidates, true) end
  result.rotation = advisorRotation(imported, profiles.boss, baselines.boss, trialMode)
  local seen = {}
  local limit = request.limit or 24
  local function budgetRemaining() return os.clock() - start < 28 end
  for i, edit in ipairs(candidates) do
    if i > limit or not budgetRemaining() then
      result.skipped_trials = #candidates - i + 1
      break
    end
    local key = json.encode({edit.kind, edit.slot or edit.group, edit.position or 0, edit.id or edit.raw or edit.target})
    if seen[key] then
      result.results[i] = { edits = { edit }, error = "This candidate was already submitted." }
    else
      seen[key] = true
      result.results[i] = measure({edit})
    end
  end
  for _, pair in ipairs(request.pairs or {}) do
    if not budgetRemaining() then
      result.pairs[#result.pairs + 1] = { indices = pair, skipped = true, error = "The calculation budget ended before this pair." }
    elseif not (result.results[pair[1]] and result.results[pair[1]].profiles and
        result.results[pair[2]] and result.results[pair[2]].profiles) then
      result.pairs[#result.pairs + 1] = { indices = pair, error = "Both single swaps must be calculated first." }
    else
      local row = measure({candidates[pair[1]], candidates[pair[2]]})
      row.indices = pair
      result.pairs[#result.pairs + 1] = row
    end
  end
  result.calc_ms = math.floor((os.clock() - start) * 1000)
  result.status = result.skipped_trials > 0 and "partial" or "complete"
  for _, row in ipairs(result.pairs) do
    if row.skipped then result.status = "partial" end
  end
  return result
end

function M.run(request, autoConfig)
  M.load(request.xml)
  local imported = copy(build.configTab.input)
  if request.operation == "apply" then
    local name = apply(request.edit)
    frame()
    return { xml = saveBuild(), name = name }
  end
  scope(request.scope)
  if request.operation == "advisor" or request.operation == "advisor_export" then
    return advisor(request, imported)
  end
  if request.operation == "verify" or request.operation == "parity" then
    local out = configure(imported)
    return { baseline = snapshot(out) }
  end
  if request.operation == "evidence" then
    local plan = autoConfig().plan({ active_only = true })
    local profiles = object()
    for _, profile in ipairs(plan.profiles) do
      local decisions = object()
      for key in pairs(reviewFields) do
        local finding = profile.decisions[key]
        if finding then decisions[key] = finding end
      end
      profiles[profile.id] = decisions
    end
    return { profiles = profiles, mechanics = object(plan.mechanics) }
  end
  if request.operation == "support_options" then
    return { candidates = supportOptions(request.group, request.position) }
  end
  if request.operation == "compare" then
    local results, baselines = {}, object()
    local group = request.candidates[1].group
    local function trial(overlay)
      local calculated = stats(configure(imported, overlay, true), trialKeys)
      if group and group ~= build.mainSocketGroup then
        calculated.ManaCost = scalar(selectedOutput(group).player.output.ManaCost)
      end
      return calculated
    end
    for _, name in ipairs(profileNames) do
      baselines[name] = trial(request.profiles[name])
    end
    for index, edit in ipairs(request.candidates) do
      local ok, name, restore = pcall(apply, edit)
      local row = { index = index }
      if ok then
        row.name, row.profiles = name, object()
        -- Always undo the swap, even if a trial throws, so later candidates start from the real build.
        local trialOk, err = pcall(function()
          for _, profile in ipairs(profileNames) do
            local out = trial(request.profiles[profile])
            row.profiles[profile] = { stats = out, delta = differences(baselines[profile], out) }
            faultPoint("workbench_trial")
          end
        end)
        restore()
        if not trialOk then
          row.profiles = nil
          row.error = (tostring(err):gsub("^.-:%d+: ", ""))
        end
      else
        row.error = (tostring(name):gsub("^.-:%d+: ", ""))
      end
      results[#results + 1] = row
    end
    return { baselines = baselines, results = results }
  end
  if request.operation == "scan" then
    configure(imported, request.overlay)
    return { groups = skillRows() }
  end
  local base = configure(imported)
  local result = { baseline = snapshot(base), groups = groupList(), slots = slots(), profiles = object() }
  for _, name in ipairs(profileNames) do
    result.profiles[name] = reviewProfile(imported, base, name, request.manual and request.manual[name])
  end
  local config = build.configTab
  result.enemy_types = config.varControls.enemyIsBoss and config.varControls.enemyIsBoss.list
  return result
end

function M.encode(result)
  return json.encode(result)
end

return M
