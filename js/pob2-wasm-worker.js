/**
 * PoB2 Build Studio — Dedicated In-Browser WASM Lua Web Worker
 *
 * Downloads & caches the stripped PathOfBuilding-PoE2 Lua data pack + Emscripten
 * Lua 5.2 WASM runtime in browser Cache Storage, mounts it into MEMFS, boots
 * HeadlessWrapper.lua once, and executes real --groups DPS, live-vs-XML defences,
 * Flasks & Charms OFF stress-tests, What-If simulations, and the 4 Progression
 * Advisor tools (Stat Weights, Top-5 Passive Nodes, Live Support Gem Ranker,
 * and Paste-an-Item Tester + Smart Upgrade Suggester) 100% client-side.
 */

'use strict';

const CACHE_NAME = 'pob2-wasm-cache-v1';
const WASM_BASE = '../wasm/';

let wasmModule = null;
let initialized = false;
let initPromise = null;
let bundleManifest = null;
let lastLoadedXmlHash = null;

// Test-only fault injection: honoured only when the worker script was started with ?fault_injection=1
// (tests/e2e). live-engine.js never adds it, so a message's "fault" field is ignored in the app.
const FAULT_INJECTION = typeof self !== 'undefined' && Boolean(self.location)
  && new URLSearchParams(self.location.search).get('fault_injection') === '1';
const FAULT_MARKER = 'injected fault: ';

function postProgress(stage, percent, message, extra = {}) {
  self.postMessage({
    type: 'progress',
    stage,
    percent: Math.max(0, Math.min(100, Math.round(percent))),
    message,
    ...extra,
  });
}

function resolveUrl(rel) {
  return new URL(rel, self.location.href).href;
}

function quickHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

/**
 * Fetch a binary asset with Cache Storage persistence and streaming progress.
 */
async function fetchWithCacheAndProgress(url, cacheKeyUrl, expectedBytes, onChunk) {
  let cache = null;
  try {
    if (typeof caches !== 'undefined') {
      cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(cacheKeyUrl);
      if (cached) {
        const buf = new Uint8Array(await cached.arrayBuffer());
        if (onChunk) onChunk(buf.byteLength, buf.byteLength, true);
        return { bytes: buf, fromCache: true };
      }
    }
  } catch (_) {
    // Cache Storage unavailable (e.g. opaque origin / private mode); fall back to network
  }

  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url} (HTTP ${res.status})`);
  }

  const total = Number(res.headers.get('content-length')) || expectedBytes || 0;
  let bytes;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      if (onChunk) onChunk(loaded, total || loaded, false);
    }
    bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.byteLength;
    }
  } else {
    bytes = new Uint8Array(await res.arrayBuffer());
    if (onChunk) onChunk(bytes.byteLength, bytes.byteLength, false);
  }

  if (cache) {
    try {
      await cache.put(
        cacheKeyUrl,
        new Response(bytes.slice().buffer, {
          headers: { 'Content-Type': 'application/octet-stream' },
        })
      );
    } catch (_) {
      // Ignore quota errors
    }
  }

  return { bytes, fromCache: false };
}

/**
 * Decompress gzip Uint8Array using native DecompressionStream, falling back to pako.
 */
async function gunzipBytes(gzBytes) {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([gzBytes]).stream().pipeThrough(ds);
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  }
  if (typeof pako === 'undefined') {
    importScripts('https://cdn.jsdelivr.net/npm/pako@2.1.0/dist/pako.min.js');
  }
  return pako.ungzip(gzBytes);
}

/**
 * Unpack a POSIX ustar TAR buffer directly into Emscripten MEMFS.
 */
function unpackTarToFS(FS, tarBuf, mountRoot) {
  const decoder = new TextDecoder('utf-8');
  let offset = 0;
  let count = 0;
  const madeDirs = new Set();

  function ensureDir(dir) {
    if (madeDirs.has(dir)) return;
    const parts = dir.split('/').filter(Boolean);
    let cur = '';
    for (const p of parts) {
      cur += '/' + p;
      if (!madeDirs.has(cur)) {
        try {
          FS.mkdir(cur);
        } catch (_) {}
        madeDirs.add(cur);
      }
    }
  }

  ensureDir(mountRoot);

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const nameRaw = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/, '');
    const prefixRaw = decoder.decode(header.subarray(345, 500)).replace(/\0.*$/, '');
    const fullName = prefixRaw ? `${prefixRaw}/${nameRaw}` : nameRaw;
    const sizeOct = decoder.decode(header.subarray(124, 136)).replace(/\0.*$/, '').trim();
    const size = parseInt(sizeOct, 8) || 0;
    const typeFlag = header[156];
    offset += 512;

    if ((typeFlag === 0 || typeFlag === 48) && fullName) {
      const dest = `${mountRoot}/${fullName}`;
      const lastSlash = dest.lastIndexOf('/');
      if (lastSlash > 0) ensureDir(dest.slice(0, lastSlash));
      FS.writeFile(dest, tarBuf.subarray(offset, offset + size));
      count++;
    }
    offset += Math.ceil(size / 512) * 512;
  }
  return count;
}

async function ensureInitialized() {
  if (initialized && wasmModule) return { cached: true, pob2Version: bundleManifest?.version || 'pob2' };
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const tStart = performance.now();
    postProgress('download', 2, 'Checking PoB2 WASM engine manifest…');

    const manifestUrl = resolveUrl(`${WASM_BASE}pob2-data-manifest.json`);
    const manRes = await fetch(manifestUrl, { credentials: 'same-origin' });
    if (!manRes.ok) {
      throw new Error(`Could not load WASM manifest (HTTP ${manRes.status})`);
    }
    bundleManifest = await manRes.json();
    const version = bundleManifest.version || 'v1';
    const expectedBytes = Number(bundleManifest.compressedBytes) || 4900000;
    const mbLabel = (expectedBytes / (1024 * 1024)).toFixed(1);

    if (typeof createPoB2Wasm === 'undefined') {
      importScripts(resolveUrl(`${WASM_BASE}pob2-lua.js`));
    }

    const bundleUrl = resolveUrl(`${WASM_BASE}${bundleManifest.bundleFile || 'pob2-data.tar.gz'}`);
    const bundleCacheKey = `${bundleUrl}?v=${encodeURIComponent(version)}`;

    postProgress('download', 5, `Loading PoB2 WASM Engine (${mbLabel} MB — cached locally after first run)…`, {
      loadedBytes: 0,
      totalBytes: expectedBytes,
    });

    const [mod, bundleRes] = await Promise.all([
      createPoB2Wasm({
        locateFile: (p) => resolveUrl(`${WASM_BASE}${p}`),
        print: () => {},
        printErr: () => {},
      }),
      fetchWithCacheAndProgress(bundleUrl, bundleCacheKey, expectedBytes, (loaded, total, fromCache) => {
        const ratio = total > 0 ? Math.min(1, loaded / total) : 0.5;
        const pct = 5 + ratio * 55;
        const loadedMb = (loaded / (1024 * 1024)).toFixed(1);
        const totalMb = (total / (1024 * 1024)).toFixed(1);
        postProgress(
          'download',
          pct,
          fromCache
            ? `Loaded PoB2 data pack from browser cache (${totalMb} MB)…`
            : `Downloading PoB2 WASM Engine… ${loadedMb} / ${totalMb} MB (cached after first run)`,
          { loadedBytes: loaded, totalBytes: total, cached: fromCache }
        );
      }),
    ]);

    wasmModule = mod;

    postProgress('unpack', 65, 'Decompressing PoB2 Lua modules…');
    const tarBytes = await gunzipBytes(bundleRes.bytes);

    postProgress('unpack', 76, `Mounting ${bundleManifest.fileCount || 1009} PoB2 files into virtual filesystem…`);
    unpackTarToFS(wasmModule.FS, tarBytes, '/pob2');

    postProgress('boot', 86, 'Initializing PathOfBuilding-PoE2 HeadlessWrapper in WebAssembly…');
    const rc = wasmModule.ccall('pob2_init', 'number', ['string'], ['/pob2']);
    if (rc !== 0) {
      const err = wasmModule.ccall('pob2_last_error', 'string', [], []);
      throw new Error(`PoB2 WASM init failed: ${err || 'unknown error'}`);
    }

    const driverErr = installCalcDriver();
    if (driverErr) {
      throw new Error(`PoB2 driver setup failed: ${driverErr}`);
    }

    initialized = true;
    lastLoadedXmlHash = null;
    const bootMs = Math.round(performance.now() - tStart);
    postProgress('ready', 100, `PoB2 WASM Engine ready (${(bootMs / 1000).toFixed(1)}s)`, {
      cached: bundleRes.fromCache,
      bootMs,
    });

    return {
      cached: bundleRes.fromCache,
      pob2Version: version,
      pob2Commit: bundleManifest.pob2Commit || '',
      bootMs,
    };
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    initialized = false;
    throw err;
  }
}

/**
 * Reusable Lua 5.2 calculation & progression-advisor driver installed once in the WASM Lua state.
 * Exported via getCalcDriverLua() for headless Node.js test harnesses.
 */
function getCalcDriverLua() {
  return `
function __pob2_json_escape(s)
  return (tostring(s or "")
    :gsub("\\\\", "\\\\\\\\")
    :gsub('"', '\\\\"')
    :gsub("\\n", "\\\\n")
    :gsub("\\r", "\\\\r")
    :gsub("\\t", "\\\\t")
    :gsub("%c", function(c) return string.format("\\\\u%04x", c:byte()) end))
end

function __pob2_num(v)
  local n = tonumber(v)
  if not n or n ~= n or n == math.huge or n == -math.huge then return 0 end
  return n
end

-- Socket groups in XML order, captured right after SkillsTab:Load. PoB can merge or drop groups
-- afterwards, so the decoder's XML group numbers must be mapped onto socketGroupList by identity.
__pob2_xml_groups = {}

-- Test-only: throws on the Nth pass through \`name\` when the worker armed a fault for this message
-- (worker started with ?fault_injection=1 plus a message "fault"). A no-op otherwise.
__pob2_fault = nil
function __pob2_fault_point(name)
  local f = __pob2_fault
  if f and f.point == name then
    f.hits = f.hits + 1
    if f.hits == f.at then error('injected fault: ' .. name, 0) end
  end
end

function __pob2_ensure_loaded(reloadXml)
  if reloadXml or not build or not build.calcsTab then
    local f = io.open('/pob2/input.xml', 'r')
    if not f then error('Missing /pob2/input.xml') end
    local xmlText = f:read('*a')
    f:close()
    local skills = common.classes.SkillsTab
    local origLoad = skills.Load
    __pob2_xml_groups = {}
    skills.Load = function(self, ...)
      local result = origLoad(self, ...)
      __pob2_xml_groups = {}
      for i, g in ipairs(self.socketGroupList or {}) do __pob2_xml_groups[i] = g end
      return result
    end
    local ok, err = pcall(loadBuildFromXML, xmlText, 'StudioBuild')
    skills.Load = origLoad
    if not ok then error(err, 0) end
  end
end

-- Map a decoder (XML-order) group number to its index in the live socketGroupList.
function __pob2_live_group_index(xmlIdx)
  local list = build.skillsTab.socketGroupList or {}
  local g = __pob2_xml_groups[xmlIdx]
  if not g then
    -- Groups were not captured (no XML-order data): fall back to the raw index.
    if next(__pob2_xml_groups) == nil then return list[xmlIdx] and xmlIdx or nil end
    return nil
  end
  for i, live in ipairs(list) do
    if live == g then return i end
  end
  return nil
end

-- Inverse of __pob2_live_group_index: the decoder (XML-order) number of a live group, or nil when the group
-- is not one of the XML's (PoB added it after load) or no XML-order data was captured.
function __pob2_xml_group_index(sg)
  for i, g in ipairs(__pob2_xml_groups) do
    if g == sg then return i end
  end
  return nil
end

function __pob2_active_skill_name(sgIdx)
  local idx = sgIdx or (build and build.mainSocketGroup) or 1
  local sg = build and build.skillsTab and build.skillsTab.socketGroupList and build.skillsTab.socketGroupList[idx]
  if sg and sg.displaySkillList and sg.displaySkillList[1] then
    local act = sg.displaySkillList[1]
    if act.activeEffect and act.activeEffect.grantedEffect and act.activeEffect.grantedEffect.name then
      return act.activeEffect.grantedEffect.name
    end
  end
  if sg and sg.label and sg.label ~= '' then return sg.label end
  return 'Main Skill'
end

function __pob2_defences_json(o)
  o = o or {}
  return string.format(
    '{"TotalEHP":%.2f,"Life":%.2f,"EnergyShield":%.2f,"PhysicalMaximumHitTaken":%.2f,"FireMaximumHitTaken":%.2f,"ColdMaximumHitTaken":%.2f,"LightningMaximumHitTaken":%.2f,"ChaosMaximumHitTaken":%.2f}',
    __pob2_num(o.TotalEHP),
    __pob2_num(o.Life),
    __pob2_num(o.EnergyShield),
    __pob2_num(o.PhysicalMaximumHitTaken),
    __pob2_num(o.FireMaximumHitTaken),
    __pob2_num(o.ColdMaximumHitTaken),
    __pob2_num(o.LightningMaximumHitTaken),
    __pob2_num(o.ChaosMaximumHitTaken)
  )
end

function __pob2_run_parity()
  __pob2_ensure_loaded(true)
  if launch.promptMsg or not (build and build.calcsTab and build.calcsTab.mainOutput) then
    error("PoB could not calculate this build with the installed data revision.")
  end
  local out = build.calcsTab.mainOutput
  local rows, groups, config = {}, {}, {}
  for _, key in ipairs({ "FullDPS", "TotalDPS", "CombinedDPS", "AverageDamage", "TotalEHP",
    "PhysicalMaximumHitTaken", "FireMaximumHitTaken", "ColdMaximumHitTaken",
    "LightningMaximumHitTaken", "ChaosMaximumHitTaken" }) do
    local value = out[key]
    if type(value) == "number" then
      local encoded = value == math.huge and '"inf"' or value == -math.huge and '"-inf"'
        or value ~= value and '"nan"' or string.format("%.17g", value)
      rows[#rows + 1] = '"' .. key .. '":' .. encoded
    end
  end
  for index, group in ipairs(build.skillsTab.socketGroupList) do
    if group.enabled and group.includeInFullDPS then groups[#groups + 1] = index end
  end
  for key, value in pairs(build.configTab.input) do
    local kind = type(value)
    local encoded
    if kind == "number" then
      encoded = value == math.huge and '"inf"' or value == -math.huge and '"-inf"'
        or value ~= value and '"nan"' or string.format("%.17g", value)
    elseif kind == "boolean" then
      encoded = tostring(value)
    elseif kind == "string" then
      encoded = '"' .. __pob2_json_escape(value) .. '"'
    end
    if encoded then config[#config + 1] = '"' .. __pob2_json_escape(key) .. '":' .. encoded end
  end
  local main = build.calcsTab.mainEnv.player.mainSkill
  local avg = main and main.skillData and main.skillData.showAverage == true
  local context = string.format(
    '{"config_set":%d,"skill_set":%d,"item_set":%d,"tree_set":%d,"main_group":%d,"groups":[%s],"config":{%s}}',
    build.configTab.activeConfigSetId, build.skillsTab.activeSkillSetId, build.itemsTab.activeItemSetId,
    build.treeTab.activeSpec, build.mainSocketGroup, table.concat(groups, ","),
    table.concat(config, ","))
  return '{"stats":{' .. table.concat(rows, ",") .. '},"context":' .. context
    .. ',"show_average":' .. (avg and "true" or "false") .. '}'
end

function __pob2_run_calc(reloadXml, includeGroups, includeFlasksOff)
  __pob2_ensure_loaded(reloadXml)

  local out = build.calcsTab.mainOutput or {}
  local baseCombined = __pob2_num(out.CombinedDPS or out.TotalDPS)
  local baseEhp = __pob2_num(out.TotalEHP)

  local groupsJson = {}
  if includeGroups then
    local socketGroups = build.skillsTab.socketGroupList or {}
    local calcFunc = build.calcsTab:GetMiscCalculator()
    for idx, sg in ipairs(socketGroups) do
      if sg.enabled and sg.displaySkillList and #sg.displaySkillList > 0 then
        local oldActive = sg.mainActiveSkill
        local subCount = #sg.displaySkillList
        for aIdx, active in ipairs(sg.displaySkillList) do
          sg.mainActiveSkill = aIdx
          local gOut = calcFunc({ mainSocketGroup = idx }) or {}
          local showAvg = (active.activeEffect and active.activeEffect.grantedEffect and active.activeEffect.grantedEffect.statSet and active.activeEffect.grantedEffect.statSet.showAverage) or false
          local skillName = (active.activeEffect and active.activeEffect.grantedEffect and active.activeEffect.grantedEffect.name) or sg.label or ("Group " .. idx)
          table.insert(groupsJson, string.format(
            '{"group":%d,"xml_index":%s,"active":%d,"sub_count":%d,"skill":"%s","total_dps":%.2f,"combined_dps":%.2f,"average_damage":%.2f,"speed":%.3f,"show_average":%s}',
            idx,
            tostring(__pob2_xml_group_index(sg) or 'null'),
            aIdx,
            subCount,
            __pob2_json_escape(skillName),
            __pob2_num(gOut.TotalDPS),
            __pob2_num(gOut.CombinedDPS or gOut.TotalDPS),
            __pob2_num(gOut.AverageDamage),
            __pob2_num(gOut.Speed),
            showAvg and "true" or "false"
          ))
        end
        sg.mainActiveSkill = oldActive
      end
    end
  end

  local basePhys = __pob2_num(out.PhysicalMaximumHitTaken)
  local baseChaos = __pob2_num(out.ChaosMaximumHitTaken)
  local function evalWhatIf(label, modText, isCombined)
    local prevCustom = build.configTab.input.customMods or ''
    local newDps, newEhp, newPhys, newChaos
    -- The build stays loaded across messages: always restore customMods, even if the calc throws.
    local ok, err = pcall(function()
      build.configTab.input.customMods = prevCustom .. '\\n' .. modText
      build.configTab:BuildModList()
      __pob2_fault_point('whatif_after_mods')
      build.buildFlag = true
      runCallback('OnFrame')
      local wOut = build.calcsTab.mainOutput or {}
      newDps = __pob2_num(wOut.CombinedDPS or wOut.TotalDPS)
      newEhp = __pob2_num(wOut.TotalEHP)
      newPhys = __pob2_num(wOut.PhysicalMaximumHitTaken)
      newChaos = __pob2_num(wOut.ChaosMaximumHitTaken)
    end)
    build.configTab.input.customMods = prevCustom
    build.configTab:BuildModList()
    build.buildFlag = true
    runCallback('OnFrame')
    if not ok then error(err, 0) end
    local dpsPct = baseCombined > 0 and ((newDps - baseCombined) / baseCombined * 100) or 0
    local ehpPct = baseEhp > 0 and ((newEhp - baseEhp) / baseEhp * 100) or 0
    local physPct = basePhys > 0 and ((newPhys - basePhys) / basePhys * 100) or 0
    local chaosPct = baseChaos > 0 and ((newChaos - baseChaos) / baseChaos * 100) or 0
    return string.format(
      '{"label":"%s","combined":%s,"new_dps":%.2f,"new_ehp":%.2f,"dps_delta_pct":%.2f,"ehp_delta_pct":%.2f,"phys_max_hit_delta_pct":%.2f,"chaos_max_hit_delta_pct":%.2f}',
      __pob2_json_escape(label), isCombined and "true" or "false", newDps, newEhp, dpsPct, ehpPct, physPct, chaosPct
    )
  end

  local whatIfJson = {}
  local whatIfLines = {}
  local wf = io.open('/pob2/what_if.txt', 'r')
  local whatIfRaw = wf and wf:read('*a') or ''
  if wf then wf:close() end
  if whatIfRaw ~= '' then
    for line in whatIfRaw:gmatch('[^\\r\\n]+') do
      local modLine = line:match('^%s*(.-)%s*$')
      if modLine ~= '' then
        table.insert(whatIfLines, modLine)
        table.insert(whatIfJson, evalWhatIf(modLine, modLine, false))
      end
    end
    if #whatIfLines >= 2 then
      table.insert(whatIfJson, evalWhatIf(
        string.format('All %d modifiers combined', #whatIfLines),
        table.concat(whatIfLines, '\\n'),
        true
      ))
    end
  end

  local flasksOffJson = 'null'
  if includeFlasksOff then
    local toggled = {}
    if build.itemsTab and build.itemsTab.slots then
      for slotName, slot in pairs(build.itemsTab.slots) do
        if (slotName:match('^Flask') or slotName:match('^Charm')) and slot.active then
          toggled[slotName] = true
          slot.active = false
        end
      end
    end
    local ok, err = pcall(function()
      build.buildFlag = true
      runCallback('OnFrame')
      flasksOffJson = __pob2_defences_json(build.calcsTab.mainOutput or {})
    end)
    for slotName, _ in pairs(toggled) do
      build.itemsTab.slots[slotName].active = true
    end
    build.buildFlag = true
    runCallback('OnFrame')
    if not ok then error(err, 0) end
  end

  return string.format(
    '{"groups":[%s],"defences_live":%s,"flasks_off_defences":%s,"what_if_results":[%s]}',
    table.concat(groupsJson, ','),
    __pob2_defences_json(out),
    flasksOffJson,
    table.concat(whatIfJson, ',')
  )
end

-- =========================================================================
-- TOOL 1: Stat Weight & Bottleneck Finder ("Why did my damage hit a wall?")
-- =========================================================================
function __pob2_stat_weights(reloadXml, pinnacleBoss)
  __pob2_ensure_loaded(reloadXml)

  local probes = {
    { id='gem_lvl',     category='offense', short='+1 Skill Gem Level',         mod='+1 to Level of all Skill Gems' },
    { id='inc_dmg',     category='offense', short='+50% Increased Damage',      mod='50% increased Damage' },
    { id='speed',       category='offense', short='+15% Attack & Cast Speed',   mod='15% increased Attack and Cast Speed' },
    { id='crit_dmg',    category='offense', short='+30% Crit Damage Bonus',     mod='+30% to Critical Damage Bonus' },
    { id='crit_chance', category='offense', short='+100% Crit Hit Chance',      mod='100% increased Critical Hit Chance' },
    { id='flat_phys',   category='offense', short='+25–50 Flat Physical',       mod='Adds 25 to 50 Physical Damage' },
    { id='flat_light',  category='offense', short='+25–50 Flat Lightning',      mod='Adds 25 to 50 Lightning Damage' },
    { id='pen',         category='offense', short='+15% Ele Penetration',       mod='Damage Penetrates 15% Elemental Resistances' },
    { id='life',        category='defense', short='+150 Maximum Life',          mod='+150 to maximum Life' },
    { id='es',          category='defense', short='+150 Maximum Energy Shield', mod='+150 to maximum Energy Shield' },
    { id='evasion',     category='defense', short='+400 Evasion Rating',        mod='+400 to Evasion Rating' },
    { id='chaos_res',   category='defense', short='+20% Chaos Resistance',      mod='+20% to Chaos Resistance' },
  }

  local prevCustom = build.configTab.input.customMods or ''
  local prevBoss = build.configTab.input.enemyIsBoss
  local prevKilled = build.configTab.input.conditionKilledRecently
  local prevKilledDot = build.configTab.input.conditionKilledAffectedByDoT

  local baseDps, baseEhp = 0, 0
  local skillName = __pob2_active_skill_name()
  local results = {}

  local ok, runErr = pcall(function()
    if pinnacleBoss then
      build.configTab.input.enemyIsBoss = 'Pinnacle'
      build.configTab.input.conditionKilledRecently = false
      build.configTab.input.conditionKilledAffectedByDoT = false
      build.configTab:BuildModList()
      build.buildFlag = true
      runCallback('OnFrame')
    end
    local base = build.calcsTab.mainOutput or {}
    baseDps = __pob2_num(base.CombinedDPS or base.TotalDPS)
    baseEhp = __pob2_num(base.TotalEHP)

    for _, p in ipairs(probes) do
      build.configTab.input.customMods = prevCustom .. '\\n' .. p.mod
      build.configTab:BuildModList()
      build.buildFlag = true
      runCallback('OnFrame')
      local w = build.calcsTab.mainOutput or {}
      local nd = __pob2_num(w.CombinedDPS or w.TotalDPS)
      local ne = __pob2_num(w.TotalEHP)
      local dp = baseDps > 0 and ((nd - baseDps) / baseDps * 100) or 0
      local ep = baseEhp > 0 and ((ne - baseEhp) / baseEhp * 100) or 0
      table.insert(results, {
        id = p.id,
        category = p.category,
        short = p.short,
        mod = p.mod,
        dps_pct = dp,
        dps_flat = nd - baseDps,
        ehp_pct = ep,
        ehp_flat = ne - baseEhp,
      })
    end
  end)

  -- Always restore configTab state cleanly
  build.configTab.input.customMods = prevCustom
  build.configTab.input.enemyIsBoss = prevBoss
  build.configTab.input.conditionKilledRecently = prevKilled
  build.configTab.input.conditionKilledAffectedByDoT = prevKilledDot
  build.configTab:BuildModList()
  build.buildFlag = true
  runCallback('OnFrame')
  if not ok then error(runErr) end

  local rowsJson = {}
  for _, r in ipairs(results) do
    table.insert(rowsJson, string.format(
      '{"id":"%s","category":"%s","short":"%s","mod":"%s","dps_delta_pct":%.2f,"dps_delta_flat":%.2f,"ehp_delta_pct":%.2f,"ehp_delta_flat":%.2f}',
      __pob2_json_escape(r.id),
      __pob2_json_escape(r.category),
      __pob2_json_escape(r.short),
      __pob2_json_escape(r.mod),
      r.dps_pct, r.dps_flat, r.ehp_pct, r.ehp_flat
    ))
  end

  return string.format(
    '{"skill":"%s","pinnacle_boss":%s,"base_dps":%.2f,"base_ehp":%.2f,"probes":[%s]}',
    __pob2_json_escape(skillName),
    pinnacleBoss and 'true' or 'false',
    baseDps, baseEhp,
    table.concat(rowsJson, ',')
  )
end

-- =========================================================================
-- TOOL 2: Next-Point Passive Heatmap / Top-5 Nodes & Weakest Leaves
-- =========================================================================
function __pob2_passive_top_nodes(reloadXml, maxDist)
  __pob2_ensure_loaded(reloadXml)
  maxDist = tonumber(maxDist) or 5

  -- Ensure pathDist / path / depends are populated
  local anyDist = false
  local allocCount = 0
  for _, n in pairs(build.spec.nodes or {}) do
    if n.alloc then allocCount = allocCount + 1 end
    if not n.alloc and n.pathDist and n.pathDist <= maxDist then
      anyDist = true
    end
  end
  if not anyDist and build.spec and build.spec.BuildAllDependsAndPaths then
    build.spec:BuildAllDependsAndPaths()
  end

  local calcFunc, calcBase = build.calcsTab:GetMiscCalculator()
  local baseDps = __pob2_num(calcBase.CombinedDPS or calcBase.TotalDPS)
  local baseEhp = __pob2_num(calcBase.TotalEHP)
  local skillName = __pob2_active_skill_name()

  local notableCands = {}
  local normalCands = {}
  local leafCands = {}

  for nodeId, node in pairs(build.spec.nodes or {}) do
    if not node.alloc and node.pathDist and node.pathDist >= 1 and node.pathDist <= maxDist and not node.ascendancyName and node.modKey and node.modKey ~= '' then
      if node.type == 'Notable' or node.type == 'Keystone' then
        table.insert(notableCands, node)
      elseif node.pathDist <= 2 and node.type == 'Normal' then
        table.insert(normalCands, node)
      end
    elseif node.alloc and node.depends and #node.depends == 1 and not node.ascendancyName and not node.isClassStart and node.type ~= 'ClassStart' and node.modKey and node.modKey ~= '' then
      table.insert(leafCands, node)
    end
  end

  table.sort(notableCands, function(a, b)
    if a.pathDist ~= b.pathDist then return a.pathDist < b.pathDist end
    return (a.name or '') < (b.name or '')
  end)
  table.sort(normalCands, function(a, b)
    if a.pathDist ~= b.pathDist then return a.pathDist < b.pathDist end
    return (a.name or '') < (b.name or '')
  end)

  local candidates = {}
  for i = 1, math.min(70, #notableCands) do
    table.insert(candidates, notableCands[i])
  end
  local normalCap = #candidates < 12 and 25 or 15
  for i = 1, math.min(normalCap, #normalCands) do
    table.insert(candidates, normalCands[i])
  end

  local fastOpts = { requirementsItems = true, requirementsGems = true, skills = true }
  local scored = {}
  for _, node in ipairs(candidates) do
    local pathNodes = {}
    if node.path and #node.path > 0 then
      for _, pn in ipairs(node.path) do pathNodes[pn] = true end
    else
      pathNodes[node] = true
    end
    local out = calcFunc({ addNodes = pathNodes }, false, fastOpts) or {}
    local nd = __pob2_num(out.CombinedDPS or out.TotalDPS)
    local ne = __pob2_num(out.TotalEHP)
    local dp = baseDps > 0 and ((nd - baseDps) / baseDps * 100) or 0
    local ep = baseEhp > 0 and ((ne - baseEhp) / baseEhp * 100) or 0
    local cost = math.max(1, tonumber(node.pathDist) or 1)
    local statLines = {}
    if type(node.sd) == 'table' then
      for j = 1, math.min(3, #node.sd) do
        table.insert(statLines, tostring(node.sd[j]))
      end
    end
    table.insert(scored, {
      id = tostring(node.id or ''),
      name = node.name or ('Node ' .. tostring(node.id)),
      node_type = node.type or 'Normal',
      cost = cost,
      dps_pct = dp,
      dps_per_pt = dp / cost,
      ehp_pct = ep,
      ehp_per_pt = ep / cost,
      stats = table.concat(statLines, '; '),
    })
  end

  local leaves = {}
  for i = 1, math.min(40, #leafCands) do
    local node = leafCands[i]
    local out = calcFunc({ removeNodes = { [node] = true } }, false, fastOpts) or {}
    local nd = __pob2_num(out.CombinedDPS or out.TotalDPS)
    local ne = __pob2_num(out.TotalEHP)
    local dp = baseDps > 0 and ((nd - baseDps) / baseDps * 100) or 0
    local ep = baseEhp > 0 and ((ne - baseEhp) / baseEhp * 100) or 0
    local statLines = {}
    if type(node.sd) == 'table' then
      for j = 1, math.min(2, #node.sd) do
        table.insert(statLines, tostring(node.sd[j]))
      end
    end
    table.insert(leaves, {
      id = tostring(node.id or ''),
      name = node.name or ('Node ' .. tostring(node.id)),
      node_type = node.type or 'Normal',
      dps_pct = dp,
      ehp_pct = ep,
      impact = math.abs(dp) + math.abs(ep),
      stats = table.concat(statLines, '; '),
    })
  end

  local dpsList = {}
  local ehpList = {}
  for _, s in ipairs(scored) do
    if s.dps_pct > 0.01 then table.insert(dpsList, s) end
    if s.ehp_pct > 0.01 then table.insert(ehpList, s) end
  end
  table.sort(dpsList, function(a, b)
    if a.dps_per_pt ~= b.dps_per_pt then return a.dps_per_pt > b.dps_per_pt end
    return a.dps_pct > b.dps_pct
  end)
  table.sort(ehpList, function(a, b)
    if a.ehp_per_pt ~= b.ehp_per_pt then return a.ehp_per_pt > b.ehp_per_pt end
    return a.ehp_pct > b.ehp_pct
  end)
  table.sort(leaves, function(a, b) return a.impact < b.impact end)

  local function encodeNode(x)
    return string.format(
      '{"id":"%s","name":"%s","node_type":"%s","cost":%d,"dps_delta_pct":%.2f,"dps_per_point":%.2f,"ehp_delta_pct":%.2f,"ehp_per_point":%.2f,"stats":"%s"}',
      __pob2_json_escape(x.id), __pob2_json_escape(x.name), __pob2_json_escape(x.node_type),
      x.cost or 1, x.dps_pct, x.dps_per_pt or x.dps_pct, x.ehp_pct, x.ehp_per_pt or x.ehp_pct,
      __pob2_json_escape(x.stats)
    )
  end

  local topDpsJson, topEhpJson, leavesJson = {}, {}, {}
  for i = 1, math.min(5, #dpsList) do table.insert(topDpsJson, encodeNode(dpsList[i])) end
  for i = 1, math.min(5, #ehpList) do table.insert(topEhpJson, encodeNode(ehpList[i])) end
  for i = 1, math.min(3, #leaves) do
    local x = leaves[i]
    table.insert(leavesJson, string.format(
      '{"id":"%s","name":"%s","node_type":"%s","dps_delta_pct":%.2f,"ehp_delta_pct":%.2f,"stats":"%s"}',
      __pob2_json_escape(x.id), __pob2_json_escape(x.name), __pob2_json_escape(x.node_type),
      x.dps_pct, x.ehp_pct, __pob2_json_escape(x.stats)
    ))
  end

  return string.format(
    '{"skill":"%s","allocated_count":%d,"evaluated_candidates":%d,"evaluated_leaves":%d,"base_dps":%.2f,"base_ehp":%.2f,"top_dps":[%s],"top_ehp":[%s],"weakest_leaves":[%s]}',
    __pob2_json_escape(skillName),
    allocCount, #candidates, math.min(40, #leafCands),
    baseDps, baseEhp,
    table.concat(topDpsJson, ','),
    table.concat(topEhpJson, ','),
    table.concat(leavesJson, ',')
  )
end

-- =========================================================================
-- TOOL 3: Live Support Gem Auto-Ranker (Chunked for smooth progress)
-- =========================================================================
__pob2_support_state = nil

function __pob2_support_prepare(reloadXml, sgIdx)
  __pob2_ensure_loaded(reloadXml)
  -- sgIdx is a decoder (XML-order) group number; 0 or nil means the build's main group.
  local xmlIdx = tonumber(sgIdx)
  if xmlIdx and xmlIdx >= 1 then
    sgIdx = __pob2_live_group_index(xmlIdx)
    if not sgIdx then error('Selected socket group is not active in PoB (it may have been merged into another group).') end
  else
    xmlIdx = nil
    sgIdx = build.mainSocketGroup or 1
  end
  local sg = build.skillsTab.socketGroupList and build.skillsTab.socketGroupList[sgIdx]
  if not sg or not sg.displaySkillList or not sg.displaySkillList[1] then
    error('Selected socket group has no active skill.')
  end
  -- Report the main group by its XML number too. Fall back to the live index only when no XML-order data
  -- was captured (then the two coincide); a group PoB added after load has no XML number (null).
  if not xmlIdx then
    xmlIdx = __pob2_xml_group_index(sg)
    if not xmlIdx and next(__pob2_xml_groups) == nil then xmlIdx = sgIdx end
  end

  local activeSkill = sg.displaySkillList[1]
  local skillName = (activeSkill.activeEffect and activeSkill.activeEffect.grantedEffect and activeSkill.activeEffect.grantedEffect.name) or sg.label or ('Group ' .. sgIdx)
  local showAvg = (activeSkill.activeEffect and activeSkill.activeEffect.grantedEffect and activeSkill.activeEffect.grantedEffect.statSet and activeSkill.activeEffect.grantedEffect.statSet.showAverage) or false

  local existing = {}
  local currentSupports = {}
  for _, g in ipairs(sg.gemList or {}) do
    if g.gemId then existing[g.gemId] = true end
    if g.nameSpec then existing[g.nameSpec:lower()] = true end
    if g.gemData and g.gemData.grantedEffect and g.gemData.grantedEffect.support and g.enabled ~= false then
      table.insert(currentSupports, g.gemData.name or g.nameSpec or '')
    end
  end

  local calcFunc, calcBase = build.calcsTab:GetMiscCalculator()
  local baseOut = (sgIdx == build.mainSocketGroup) and calcBase or (calcFunc({ mainSocketGroup = sgIdx }) or {})
  local baseCombined = __pob2_num(baseOut.CombinedDPS or baseOut.TotalDPS)
  local baseTotal = __pob2_num(baseOut.TotalDPS)
  local baseMana = __pob2_num(baseOut.ManaCost)

  local candidates = {}
  for gemId, gemData in pairs(data.gems or {}) do
    if gemData.grantedEffect and gemData.grantedEffect.support and not existing[gemId] and not existing[(gemData.name or ''):lower()] then
      if calcLib.canGrantedEffectSupportActiveSkill(gemData.grantedEffect, activeSkill) then
        table.insert(candidates, gemData)
      end
    end
  end
  table.sort(candidates, function(a, b) return (a.name or '') < (b.name or '') end)

  __pob2_support_state = {
    sgIdx = sgIdx,
    xmlIdx = xmlIdx,
    sg = sg,
    skillName = skillName,
    showAverage = showAvg,
    currentSupports = currentSupports,
    calcFunc = calcFunc,
    baseCombined = baseCombined,
    baseTotal = baseTotal,
    baseMana = baseMana,
    candidates = candidates,
    results = {},
  }

  local curSupJson = {}
  for _, s in ipairs(currentSupports) do
    table.insert(curSupJson, '"' .. __pob2_json_escape(s) .. '"')
  end
  return string.format(
    '{"skill":"%s","socket_group":%s,"compatible_count":%d,"base_combined_dps":%.2f,"base_total_dps":%.2f,"base_mana_cost":%.2f,"current_supports":[%s]}',
    __pob2_json_escape(skillName), tostring(xmlIdx or 'null'), #candidates, baseCombined, baseTotal, baseMana, table.concat(curSupJson, ',')
  )
end

function __pob2_is_burst_support(name, tagStr)
  local n = (name or ''):lower()
  local t = (tagStr or ''):lower()
  if t:find('conditional', 1, true) then return true end
  local patterns = { 'culmination', 'rageforged', 'execute', 'ambush', 'hourglass', 'second wind', 'payload', 'finishing', 'heavy swing' }
  for _, pat in ipairs(patterns) do
    if n:find(pat, 1, true) then return true end
  end
  return false
end

function __pob2_support_chunk(startIdx, endIdx)
  local st = __pob2_support_state
  if not st then error('Support ranker not prepared') end
  local sg = st.sg
  local idx = #sg.gemList + 1
  local fastOpts = { nodeAlloc = true, requirementsItems = true, requirementsGems = true }
  local override = (st.sgIdx == build.mainSocketGroup) and nil or { mainSocketGroup = st.sgIdx }

  local last = math.min(endIdx, #st.candidates)
  for i = startIdx, last do
    local gemData = st.candidates[i]
    sg.gemList[idx] = {
      level = build.skillsTab:ProcessGemLevel(gemData),
      quality = 0,
      count = 1,
      enabled = true,
      enableGlobal1 = true,
      enableGlobal2 = true,
      gemId = gemData.id,
      nameSpec = gemData.name,
      skillId = gemData.grantedEffectId,
      gemData = gemData,
    }
    local ok, out = pcall(st.calcFunc, override, false, fastOpts)
    sg.gemList[idx] = nil
    if ok and out then
      local nd = __pob2_num(out.CombinedDPS or out.TotalDPS)
      local nt = __pob2_num(out.TotalDPS)
      local nm = __pob2_num(out.ManaCost)
      local dp = st.baseCombined > 0 and ((nd - st.baseCombined) / st.baseCombined * 100) or 0
      if dp > 0.05 then
        local tagStr = tostring(gemData.tagString or '')
        local isLineage = tagStr:lower():find('lineage', 1, true) ~= nil
        local isBurst = __pob2_is_burst_support(gemData.name, tagStr)
        local manaDelta = nm - st.baseMana
        local manaWarn = (manaDelta >= 15) or (st.baseMana > 0 and nm >= st.baseMana * 1.25)
        table.insert(st.results, {
          name = gemData.name or gemData.id,
          dps_pct = dp,
          combined_flat = nd - st.baseCombined,
          total_flat = nt - st.baseTotal,
          mana_new = nm,
          mana_delta = manaDelta,
          mana_warning = manaWarn,
          is_lineage = isLineage,
          is_burst = isBurst,
          tags = tagStr,
        })
      end
    end
  end
  return tostring(last)
end

function __pob2_support_finish()
  local st = __pob2_support_state
  if not st then error('Support ranker not prepared') end
  table.sort(st.results, function(a, b) return a.dps_pct > b.dps_pct end)

  local function encSup(x)
    local role = x.is_burst and 'Burst / Bossing' or (x.is_lineage and 'Lineage Support' or 'Mapping & Bossing')
    return string.format(
      '{"name":"%s","dps_delta_pct":%.2f,"combined_delta_flat":%.2f,"total_delta_flat":%.2f,"mana_cost_new":%.1f,"mana_delta":%.1f,"mana_warning":%s,"is_lineage":%s,"is_burst":%s,"role":"%s","tags":"%s"}',
      __pob2_json_escape(x.name),
      x.dps_pct, x.combined_flat, x.total_flat,
      x.mana_new, x.mana_delta,
      x.mana_warning and 'true' or 'false',
      x.is_lineage and 'true' or 'false',
      x.is_burst and 'true' or 'false',
      __pob2_json_escape(role),
      __pob2_json_escape(x.tags)
    )
  end

  local allTop, standardTop = {}, {}
  for _, x in ipairs(st.results) do
    if #allTop < 24 then table.insert(allTop, encSup(x)) end
    if not x.is_lineage and #standardTop < 20 then table.insert(standardTop, encSup(x)) end
    if #allTop >= 24 and #standardTop >= 20 then break end
  end

  local curSupJson = {}
  for _, s in ipairs(st.currentSupports) do
    table.insert(curSupJson, '"' .. __pob2_json_escape(s) .. '"')
  end

  local json = string.format(
    '{"skill":"%s","socket_group":%s,"show_average":%s,"compatible_count":%d,"upgrade_count":%d,"base_combined_dps":%.2f,"base_total_dps":%.2f,"base_mana_cost":%.1f,"current_supports":[%s],"top_supports":[%s],"standard_supports":[%s]}',
    __pob2_json_escape(st.skillName), tostring(st.xmlIdx or 'null'), st.showAverage and 'true' or 'false', #st.candidates, #st.results,
    st.baseCombined, st.baseTotal, st.baseMana,
    table.concat(curSupJson, ','),
    table.concat(allTop, ','),
    table.concat(standardTop, ',')
  )
  __pob2_support_state = nil
  return json
end

-- =========================================================================
-- TOOL 4: Paste-an-Item Tester + Smart Upgrade Suggester
-- =========================================================================
function __pob2_get_equipped_slots()
  local slots = {}
  local seen = {}
  for _, slot in ipairs(build.itemsTab.orderedSlots or {}) do
    local sn = slot.slotName
    if sn and not seen[sn] and not slot.nodeId and not sn:match('^Flask') and not sn:match('^Charm') and not sn:match('Swap') and not sn:match('Abyssal') then
      seen[sn] = true
      local it = slot.selItemId and slot.selItemId > 0 and build.itemsTab.items[slot.selItemId] or nil
      table.insert(slots, {
        slot = sn,
        name = it and (it.title or it.name or 'Empty') or 'Empty',
        base = it and (it.baseName or '') or '',
        rarity = it and (it.rarity or '') or '',
        equipped = it ~= nil,
      })
    end
  end
  return slots
end

function __pob2_eval_item_on_slot(rawText, slotOverride)
  local item = new('Item'):Item(rawText)
  if not item or not item.base then
    error('Could not parse item text. Copy an item from PoE2 or Trade (Ctrl+C) including Rarity and Base Type.')
  end

  local detectedSlot = item:GetPrimarySlot() or 'Weapon 1'
  local slotName = (slotOverride and slotOverride ~= '' and slotOverride ~= 'auto') and slotOverride or detectedSlot

  local calcFunc, calcBase = build.calcsTab:GetMiscCalculator()
  local out = calcFunc({ repSlotName = slotName, repItem = item }) or {}

  local baseDps = __pob2_num(calcBase.CombinedDPS or calcBase.TotalDPS)
  local newDps = __pob2_num(out.CombinedDPS or out.TotalDPS)
  local baseEhp = __pob2_num(calcBase.TotalEHP)
  local newEhp = __pob2_num(out.TotalEHP)

  local dpsPct = baseDps > 0 and ((newDps - baseDps) / baseDps * 100) or 0
  local ehpPct = baseEhp > 0 and ((newEhp - baseEhp) / baseEhp * 100) or 0

  local strNew, reqStr = __pob2_num(out.Str), __pob2_num(out.ReqStr)
  local dexNew, reqDex = __pob2_num(out.Dex), __pob2_num(out.ReqDex)
  local intNew, reqInt = __pob2_num(out.Int), __pob2_num(out.ReqInt)
  local strBase, reqStrBase = __pob2_num(calcBase.Str), __pob2_num(calcBase.ReqStr)
  local dexBase, reqDexBase = __pob2_num(calcBase.Dex), __pob2_num(calcBase.ReqDex)
  local intBase, reqIntBase = __pob2_num(calcBase.Int), __pob2_num(calcBase.ReqInt)

  local spBase, spNew = __pob2_num(calcBase.Spirit), __pob2_num(out.Spirit)
  local spUnBase, spUnNew = __pob2_num(calcBase.SpiritUnreserved), __pob2_num(out.SpiritUnreserved)

  local fireB, fireN = __pob2_num(calcBase.FireResist), __pob2_num(out.FireResist)
  local coldB, coldN = __pob2_num(calcBase.ColdResist), __pob2_num(out.ColdResist)
  local lightB, lightN = __pob2_num(calcBase.LightningResist), __pob2_num(out.LightningResist)
  local chaosB, chaosN = __pob2_num(calcBase.ChaosResist), __pob2_num(out.ChaosResist)
  local fireOcB, fireOcN = __pob2_num(calcBase.FireResistOverCap), __pob2_num(out.FireResistOverCap)
  local coldOcB, coldOcN = __pob2_num(calcBase.ColdResistOverCap), __pob2_num(out.ColdResistOverCap)
  local lightOcB, lightOcN = __pob2_num(calcBase.LightningResistOverCap), __pob2_num(out.LightningResistOverCap)

  local warnings = {}
  if strNew < reqStr then
    table.insert(warnings, string.format('Strength shortage: %d / %d required (%d short)', math.floor(strNew), math.floor(reqStr), math.ceil(reqStr - strNew)))
  end
  if dexNew < reqDex then
    table.insert(warnings, string.format('Dexterity shortage: %d / %d required (%d short)', math.floor(dexNew), math.floor(reqDex), math.ceil(reqDex - dexNew)))
  end
  if intNew < reqInt then
    table.insert(warnings, string.format('Intelligence shortage: %d / %d required (%d short)', math.floor(intNew), math.floor(reqInt), math.ceil(reqInt - intNew)))
  end
  if spUnNew < 0 then
    table.insert(warnings, string.format('Spirit over-reserved: %d unreserved Spirit (swapping disables a Spirit skill)', math.floor(spUnNew)))
  elseif spNew < spBase and spUnNew < spUnBase then
    table.insert(warnings, string.format('Spirit drops by %d (%d -> %d unreserved)', math.floor(spBase - spNew), math.floor(spUnBase), math.floor(spUnNew)))
  end
  if fireN < 75 and fireN < fireB then
    table.insert(warnings, string.format('Fire Resistance drops below cap (%d%% -> %d%%)', math.floor(fireB), math.floor(fireN)))
  end
  if coldN < 75 and coldN < coldB then
    table.insert(warnings, string.format('Cold Resistance drops below cap (%d%% -> %d%%)', math.floor(coldB), math.floor(coldN)))
  end
  if lightN < 75 and lightN < lightB then
    table.insert(warnings, string.format('Lightning Resistance drops below cap (%d%% -> %d%%)', math.floor(lightB), math.floor(lightN)))
  end
  if fireN >= 75 and fireOcN < 15 and fireOcN < fireOcB then
    table.insert(warnings, string.format('Tight Fire OverCap (%d%% -> %d%%; <15%% vulnerable to Exposure/Ele Weakness)', math.floor(fireOcB), math.floor(fireOcN)))
  end
  if coldN >= 75 and coldOcN < 15 and coldOcN < coldOcB then
    table.insert(warnings, string.format('Tight Cold OverCap (%d%% -> %d%%; <15%% vulnerable to Exposure/Ele Weakness)', math.floor(coldOcB), math.floor(coldOcN)))
  end
  if lightN >= 75 and lightOcN < 15 and lightOcN < lightOcB then
    table.insert(warnings, string.format('Tight Lightning OverCap (%d%% -> %d%%; <15%% vulnerable to Exposure/Ele Weakness)', math.floor(lightOcB), math.floor(lightOcN)))
  end

  local warnJson = {}
  for _, w in ipairs(warnings) do table.insert(warnJson, '"' .. __pob2_json_escape(w) .. '"') end

  local curItem = build.itemsTab.slots[slotName] and build.itemsTab.slots[slotName].selItemId and build.itemsTab.items[build.itemsTab.slots[slotName].selItemId]
  local curName = curItem and (curItem.title or curItem.name or 'Equipped Item') or 'Empty Slot'

  local slotsJson = {}
  for _, s in ipairs(__pob2_get_equipped_slots()) do
    table.insert(slotsJson, string.format(
      '{"slot":"%s","name":"%s","base":"%s","rarity":"%s","equipped":%s}',
      __pob2_json_escape(s.slot), __pob2_json_escape(s.name), __pob2_json_escape(s.base), __pob2_json_escape(s.rarity), s.equipped and 'true' or 'false'
    ))
  end

  return string.format(
    '{"item_name":"%s","item_base":"%s","item_rarity":"%s","detected_slot":"%s","target_slot":"%s","replaced_item":"%s","base_dps":%.2f,"new_dps":%.2f,"dps_delta_pct":%.2f,"dps_delta_flat":%.2f,"base_ehp":%.2f,"new_ehp":%.2f,"ehp_delta_pct":%.2f,"ehp_delta_flat":%.2f,"life_delta":%.0f,"es_delta":%.0f,"phys_max_hit_delta":%.0f,"fire_max_hit_delta":%.0f,"cold_max_hit_delta":%.0f,"lightning_max_hit_delta":%.0f,"chaos_max_hit_delta":%.0f,"resists":{"fire":{"base":%.0f,"new":%.0f,"delta":%.0f},"cold":{"base":%.0f,"new":%.0f,"delta":%.0f},"lightning":{"base":%.0f,"new":%.0f,"delta":%.0f},"chaos":{"base":%.0f,"new":%.0f,"delta":%.0f}},"spirit":{"base":%.0f,"new":%.0f,"delta":%.0f,"unreserved_base":%.0f,"unreserved_new":%.0f,"unreserved_delta":%.0f},"attributes":{"str":{"base":%.0f,"new":%.0f,"req":%.0f,"req_base":%.0f},"dex":{"base":%.0f,"new":%.0f,"req":%.0f,"req_base":%.0f},"int":{"base":%.0f,"new":%.0f,"req":%.0f,"req_base":%.0f}},"warnings":[%s],"equipped_slots":[%s]}',
    __pob2_json_escape(item.title or item.name or 'Test Item'),
    __pob2_json_escape(item.baseName or ''),
    __pob2_json_escape(item.rarity or 'RARE'),
    __pob2_json_escape(detectedSlot),
    __pob2_json_escape(slotName),
    __pob2_json_escape(curName),
    baseDps, newDps, dpsPct, newDps - baseDps,
    baseEhp, newEhp, ehpPct, newEhp - baseEhp,
    __pob2_num(out.Life) - __pob2_num(calcBase.Life),
    __pob2_num(out.EnergyShield) - __pob2_num(calcBase.EnergyShield),
    __pob2_num(out.PhysicalMaximumHitTaken) - __pob2_num(calcBase.PhysicalMaximumHitTaken),
    __pob2_num(out.FireMaximumHitTaken) - __pob2_num(calcBase.FireMaximumHitTaken),
    __pob2_num(out.ColdMaximumHitTaken) - __pob2_num(calcBase.ColdMaximumHitTaken),
    __pob2_num(out.LightningMaximumHitTaken) - __pob2_num(calcBase.LightningMaximumHitTaken),
    __pob2_num(out.ChaosMaximumHitTaken) - __pob2_num(calcBase.ChaosMaximumHitTaken),
    fireB, fireN, fireN - fireB,
    coldB, coldN, coldN - coldB,
    lightB, lightN, lightN - lightB,
    chaosB, chaosN, chaosN - chaosB,
    spBase, spNew, spNew - spBase, spUnBase, spUnNew, spUnNew - spUnBase,
    strBase, strNew, reqStr, reqStrBase,
    dexBase, dexNew, reqDex, reqDexBase,
    intBase, intNew, reqInt, reqIntBase,
    table.concat(warnJson, ','),
    table.concat(slotsJson, ',')
  )
end

function __pob2_test_item(reloadXml, slotOverride)
  __pob2_ensure_loaded(reloadXml)
  local f = io.open('/pob2/test_item.txt', 'r')
  local raw = f and f:read('*a') or ''
  if f then f:close() end
  if raw:match('^%s*$') then
    error('Paste a PoE2 item tooltip before testing.')
  end
  return __pob2_eval_item_on_slot(raw, slotOverride)
end

function __pob2_suggest_upgrade(reloadXml, slotChoice)
  __pob2_ensure_loaded(reloadXml)
  local calcFunc, calcBase = build.calcsTab:GetMiscCalculator()
  local baseDps = __pob2_num(calcBase.CombinedDPS or calcBase.TotalDPS)
  local baseEhp = __pob2_num(calcBase.TotalEHP)

  -- Find weakest rare slot if auto
  local targetSlot = slotChoice
  local targetItem = nil
  local reason = ''

  if not targetSlot or targetSlot == '' or targetSlot == 'auto' then
    targetSlot = nil
    local bestScore = 1e9
    local candidates = {}
    for _, slot in ipairs(build.itemsTab.orderedSlots or {}) do
      local sn = slot.slotName
      if sn and not slot.nodeId and not sn:match('^Flask') and not sn:match('^Charm') and not sn:match('Swap') and not sn:match('Abyssal') then
        local it = slot.selItemId and slot.selItemId > 0 and build.itemsTab.items[slot.selItemId] or nil
        if it and it.rarity ~= 'UNIQUE' and it.rarity ~= 'RELIC' then
          local out = calcFunc({ repSlotName = sn, repItem = nil }) or {}
          local nd = __pob2_num(out.CombinedDPS or out.TotalDPS)
          local ne = __pob2_num(out.TotalEHP)
          local dpsContrib = baseDps > 0 and ((baseDps - nd) / baseDps * 100) or 0
          local ehpContrib = baseEhp > 0 and ((baseEhp - ne) / baseEhp * 100) or 0
          local score = dpsContrib + ehpContrib * 0.8
          table.insert(candidates, { slot = sn, item = it, score = score, dpsContrib = dpsContrib, ehpContrib = ehpContrib })
          if score < bestScore then
            bestScore = score
            targetSlot = sn
            targetItem = it
          end
        end
      end
    end
    if not targetSlot then
      -- Fallback to Ring 1 or Weapon 1
      targetSlot = 'Ring 1'
      targetItem = build.itemsTab.slots[targetSlot] and build.itemsTab.items[build.itemsTab.slots[targetSlot].selItemId]
    end
    reason = string.format('Auto-selected %s as your weakest rare slot (lowest combined DPS/EHP contribution).', targetSlot)
  else
    local sl = build.itemsTab.slots[targetSlot]
    targetItem = sl and sl.selItemId and build.itemsTab.items[sl.selItemId] or nil
    reason = string.format('Targeted %s based on your live resistance, Life/ES, and damage scaling gaps.', targetSlot)
  end

  local baseName = (targetItem and targetItem.baseName) or (
    targetSlot == 'Helmet' and 'Kamasan Tiara' or
    targetSlot == 'Body Armour' and 'Expert Waxed Jacket' or
    targetSlot == 'Gloves' and 'Expert Gauze Wraps' or
    targetSlot == 'Boots' and 'Expert Lizardscale Boots' or
    targetSlot == 'Amulet' and 'Solar Amulet' or
    targetSlot == 'Belt' and 'Fine Belt' or
    targetSlot:match('^Ring') and 'Prismatic Ring' or
    'Slicing Quarterstaff'
  )

  -- Detect biggest defensive deficits from live calcBase
  local resDefs = {
    { name = 'Fire Resistance', val = __pob2_num(calcBase.FireResist), cap = 75 },
    { name = 'Cold Resistance', val = __pob2_num(calcBase.ColdResist), cap = 75 },
    { name = 'Lightning Resistance', val = __pob2_num(calcBase.LightningResist), cap = 75 },
    { name = 'Chaos Resistance', val = __pob2_num(calcBase.ChaosResist), cap = 60 },
  }
  table.sort(resDefs, function(a, b) return (a.cap - a.val) > (b.cap - b.val) end)
  local res1 = resDefs[1].name
  local res2 = resDefs[2].name
  local useEs = __pob2_num(calcBase.EnergyShield) > (__pob2_num(calcBase.Life) * 0.35)

  -- Detect primary attribute shortage
  local attrMod = '+28 to Dexterity'
  if __pob2_num(calcBase.ReqStr) > __pob2_num(calcBase.Str) then attrMod = '+30 to Strength'
  elseif __pob2_num(calcBase.ReqInt) > __pob2_num(calcBase.Int) then attrMod = '+30 to Intelligence'
  elseif __pob2_num(calcBase.ReqDex) > __pob2_num(calcBase.Dex) then attrMod = '+30 to Dexterity'
  end

  -- Detect spell vs attack
  local sgIdx = build.mainSocketGroup or 1
  local sg = build.skillsTab.socketGroupList and build.skillsTab.socketGroupList[sgIdx]
  local active = sg and sg.displaySkillList and sg.displaySkillList[1]
  local isSpell = active and active.skillFlags and active.skillFlags.spell and not active.skillFlags.attack

  local mods = {}
  local itemTitle = 'Studio Upgrade'
  if targetSlot:match('^Weapon') then
    itemTitle = 'Stormcaller Benchmark'
    if isSpell then
      mods = {
        '+4 to Level of all Spell Skills',
        '110% increased Spell Damage',
        '24% increased Cast Speed',
        '38% increased Critical Hit Chance for Spells',
        '+32% to Critical Damage Bonus',
        '+110 to maximum Mana',
      }
    else
      mods = {
        '145% increased Physical Damage',
        'Adds 32 to 64 Physical Damage',
        'Adds 18 to 88 Lightning Damage',
        '22% increased Attack Speed',
        '+3.5% to Critical Hit Chance',
        '+34% to Critical Damage Bonus',
      }
    end
  elseif targetSlot == 'Amulet' then
    itemTitle = 'Pinnacle Pendant'
    mods = {
      isSpell and '+3 to Level of all Spell Skills' or '+3 to Level of all Melee Skills',
      '+42 to Spirit',
      '+115 to maximum Life',
      '+32% to Critical Damage Bonus',
      '+38% to ' .. res1,
      attrMod,
    }
  elseif targetSlot:match('^Ring') then
    itemTitle = 'Vanguard Loop'
    mods = {
      '+125 to maximum Life',
      isSpell and '28% increased Lightning Damage' or 'Adds 18 to 42 Lightning Damage to Attacks',
      isSpell and '14% increased Cast Speed' or 'Adds 14 to 28 Physical Damage to Attacks',
      '+38% to ' .. res1,
      '+34% to ' .. res2,
      attrMod,
    }
  elseif targetSlot == 'Belt' then
    itemTitle = 'Bastion Sash'
    mods = {
      '+140 to maximum Life',
      '+40% to ' .. res1,
      '+38% to ' .. res2,
      '+28% to Chaos Resistance',
      attrMod,
      '20% increased Flask Life Recovery rate',
    }
  elseif targetSlot == 'Boots' then
    itemTitle = 'Tempest Treads'
    mods = {
      '30% increased Movement Speed',
      '+125 to maximum Life',
      useEs and '+85 to maximum Energy Shield' or '+180 to Evasion Rating',
      '+38% to ' .. res1,
      '+36% to ' .. res2,
      attrMod,
    }
  elseif targetSlot == 'Gloves' then
    itemTitle = 'Fury Grips'
    mods = {
      '+120 to maximum Life',
      isSpell and '14% increased Cast Speed' or '16% increased Attack Speed',
      isSpell and '+30% to Critical Damage Bonus' or 'Adds 14 to 34 Lightning Damage to Attacks',
      '+38% to ' .. res1,
      '+35% to ' .. res2,
      attrMod,
    }
  else
    -- Helmet / Body Armour / Shield / Focus
    itemTitle = 'Aegis Shell'
    mods = {
      '+145 to maximum Life',
      useEs and '+120 to maximum Energy Shield' or '+240 to Evasion Rating',
      useEs and '75% increased Energy Shield' or '75% increased Evasion Rating',
      '+40% to ' .. res1,
      '+38% to ' .. res2,
      attrMod,
    }
  end

  local rawLines = {
    'Rarity: RARE',
    itemTitle,
    baseName,
    'Quality: 20',
  }
  for _, m in ipairs(mods) do table.insert(rawLines, m) end
  local rawText = table.concat(rawLines, '\\n')

  local evalJson = __pob2_eval_item_on_slot(rawText, targetSlot)
  return string.format(
    '{"target_slot":"%s","reason":"%s","suggested_item_text":"%s","evaluation":%s}',
    __pob2_json_escape(targetSlot),
    __pob2_json_escape(reason),
    __pob2_json_escape(rawText),
    evalJson
  )
end

return 'ok'
`;
}

function installCalcDriver() {
  const res = wasmModule.ccall('pob2_exec', 'string', ['string'], [getCalcDriverLua()]);
  const err = wasmModule.ccall('pob2_last_error', 'string', [], []);
  return err || (res === 'ok' ? '' : 'Driver failed to register');
}

function prepareXmlForRun(xml) {
  const xmlStr = String(xml || '');
  if (!xmlStr || !xmlStr.includes('<PathOfBuilding')) {
    throw new Error('Valid decoded PoB2 XML is required for WASM calculation.');
  }
  const xmlHash = quickHash(xmlStr);
  const reloadXml = xmlHash !== lastLoadedXmlHash;
  if (reloadXml) {
    wasmModule.FS.writeFile('/pob2/input.xml', xmlStr);
  }
  return { xmlHash, reloadXml };
}

// Arms (or clears) the Lua fault for the next exec. Inert unless FAULT_INJECTION.
function armFault(fault) {
  if (!FAULT_INJECTION) return;
  const point = fault && /^[a-z_]+$/.test(String(fault.point || '')) ? String(fault.point) : '';
  const at = Math.max(1, Math.floor(Number(fault && fault.at) || 1));
  const lua = point ? `__pob2_fault = { point = '${point}', at = ${at}, hits = 0 }` : '__pob2_fault = nil';
  wasmModule.ccall('pob2_exec', 'string', ['string'], [`${lua}; return 'null'`]);
}

function execLuaJson(code, xmlHash) {
  const jsonStr = wasmModule.ccall('pob2_exec', 'string', ['string'], [code]);
  const err = wasmModule.ccall('pob2_last_error', 'string', [], []);
  wasmModule.ccall('pob2_gc', null, [], []);
  if (err) {
    if (FAULT_INJECTION && xmlHash && err.includes(FAULT_MARKER)) {
      // An injected fault fires after the build loaded. Keep it loaded so the next message runs on the
      // same VM state: the reload below would otherwise hide a missing restore from the e2e test.
      lastLoadedXmlHash = xmlHash;
      throw new Error(`PoB2 calculation error: ${err}`);
    }
    lastLoadedXmlHash = null;
    throw new Error(`PoB2 calculation error: ${err}`);
  }
  if (xmlHash) lastLoadedXmlHash = xmlHash;
  return JSON.parse(jsonStr);
}

async function runCalc(msg) {
  await ensureInitialized();
  const t0 = performance.now();
  const { xmlHash, reloadXml } = prepareXmlForRun(msg.xml);

  const whatIfMods = Array.isArray(msg.whatIfMods) ? msg.whatIfMods : [];
  wasmModule.FS.writeFile('/pob2/what_if.txt', whatIfMods.join('\n'));

  const includeGroups = msg.includeGroups !== false;
  const includeFlasksOff = Boolean(msg.includeFlasksOff);

  armFault(msg.fault);
  const code = `return __pob2_run_calc(${reloadXml ? 'true' : 'false'}, ${includeGroups ? 'true' : 'false'}, ${includeFlasksOff ? 'true' : 'false'})`;
  const data = execLuaJson(code, xmlHash);
  data.engine = 'pob2-wasm-lua52';
  data.xml_reloaded = reloadXml;
  data.pob2_commit = bundleManifest?.pob2Commit || '';
  data.calc_ms = Math.round(performance.now() - t0);
  return data;
}

async function runParity(msg) {
  await ensureInitialized();
  if (!msg.xml?.includes('<PathOfBuilding2')) throw new Error('PoB2 XML is required for the baseline comparison.');
  lastLoadedXmlHash = null;
  wasmModule.FS.writeFile('/pob2/input.xml', msg.xml);
  const data = execLuaJson('return __pob2_run_parity()');
  data.pob2_commit = bundleManifest?.pob2CommitFull || '';
  return data;
}

async function runStatWeights(msg) {
  await ensureInitialized();
  const t0 = performance.now();
  const { xmlHash, reloadXml } = prepareXmlForRun(msg.xml);
  const pinnacle = Boolean(msg.pinnacleBoss);
  postProgress('advisor', 25, pinnacle ? 'Probing 12 stat weights against Pinnacle Boss in PoB2 WASM…' : 'Probing 12 offensive & defensive stat weights in PoB2 WASM…');
  const data = execLuaJson(`return __pob2_stat_weights(${reloadXml ? 'true' : 'false'}, ${pinnacle ? 'true' : 'false'})`, xmlHash);
  postProgress('advisor', 100, 'Stat weight analysis complete');
  data.calc_ms = Math.round(performance.now() - t0);
  return data;
}

async function runPassiveTopNodes(msg) {
  await ensureInitialized();
  const t0 = performance.now();
  const { xmlHash, reloadXml } = prepareXmlForRun(msg.xml);
  const maxDist = Math.max(1, Math.min(7, Number(msg.maxDist) || 5));
  postProgress('advisor', 30, `Scanning reachable passive nodes (1–${maxDist} pts) & weakest leaves…`);
  const data = execLuaJson(`return __pob2_passive_top_nodes(${reloadXml ? 'true' : 'false'}, ${maxDist})`, xmlHash);
  postProgress('advisor', 100, 'Passive node roadmap complete');
  data.calc_ms = Math.round(performance.now() - t0);
  return data;
}

async function runSupportRanker(msg) {
  await ensureInitialized();
  const t0 = performance.now();
  const { xmlHash, reloadXml } = prepareXmlForRun(msg.xml);
  const sgIdx = Number(msg.socketGroup) || 0;
  postProgress('advisor', 10, 'Finding compatible PoB2 support gems…');
  const prep = execLuaJson(`return __pob2_support_prepare(${reloadXml ? 'true' : 'false'}, ${sgIdx > 0 ? sgIdx : 'nil'})`, xmlHash);
  const total = prep.compatible_count || 0;
  const chunkSize = 40;
  for (let start = 1; start <= total; start += chunkSize) {
    const end = Math.min(total, start + chunkSize - 1);
    const pct = 15 + Math.round((end / Math.max(1, total)) * 80);
    postProgress('advisor', pct, `Simulating support gems (${end} / ${total})…`);
    wasmModule.ccall('pob2_exec', 'string', ['string'], [`return __pob2_support_chunk(${start}, ${end})`]);
    const err = wasmModule.ccall('pob2_last_error', 'string', [], []);
    if (err) {
      lastLoadedXmlHash = null;
      throw new Error(`Support ranker error: ${err}`);
    }
  }
  const data = execLuaJson('return __pob2_support_finish()', xmlHash);
  postProgress('advisor', 100, `Ranked ${data.upgrade_count || 0} support upgrades`);
  data.calc_ms = Math.round(performance.now() - t0);
  return data;
}

async function runTestItem(msg) {
  await ensureInitialized();
  const t0 = performance.now();
  const { xmlHash, reloadXml } = prepareXmlForRun(msg.xml);
  wasmModule.FS.writeFile('/pob2/test_item.txt', String(msg.rawText || ''));
  const slotOverride = String(msg.slot || '').replace(/['"\\]/g, '');
  postProgress('advisor', 40, 'Parsing item & calculating live DPS / EHP / Spirit / Attribute deltas…');
  const data = execLuaJson(
    `return __pob2_test_item(${reloadXml ? 'true' : 'false'}, '${slotOverride}')`,
    xmlHash
  );
  postProgress('advisor', 100, 'Item simulation complete');
  data.calc_ms = Math.round(performance.now() - t0);
  return data;
}

async function runSuggestUpgrade(msg) {
  await ensureInitialized();
  const t0 = performance.now();
  const { xmlHash, reloadXml } = prepareXmlForRun(msg.xml);
  const slotChoice = String(msg.slot || 'auto').replace(/['"\\]/g, '');
  postProgress('advisor', 35, 'Auditing equipped slots & proving a realistic rare upgrade in WASM…');
  const data = execLuaJson(
    `return __pob2_suggest_upgrade(${reloadXml ? 'true' : 'false'}, '${slotChoice}')`,
    xmlHash
  );
  postProgress('advisor', 100, 'Smart upgrade verified');
  data.calc_ms = Math.round(performance.now() - t0);
  return data;
}

let advisorInstalled = false;

async function runAdvisor(msg) {
  await ensureInitialized();
  if (!advisorInstalled) {
    const response = await fetch(resolveUrl('../worker/workbench.lua?v=advisor1'));
    if (!response.ok) throw new Error('The browser upgrade advisor could not load its calculation module.');
    wasmModule.FS.writeFile('/pob2/workbench.lua', await response.text());
    execLuaJson(`
      -- The bundled dkjson 2.5 calls table.sort from a function with no globals.
      local f = assert(io.open("/pob2/runtime/lua/dkjson.lua", "r"))
      local source = f:read("*a"):gsub("local _ENV = nil", "local table = table; local _ENV = nil", 1)
      f:close()
      package.loaded.dkjson = assert(load(source, "@/pob2/runtime/lua/dkjson.lua"))()
      advisorWorkbench = dofile("/pob2/workbench.lua")
      return "true"
    `);
    advisorInstalled = true;
  }
  lastLoadedXmlHash = null;
  wasmModule.FS.writeFile('/pob2/advisor.json', JSON.stringify({ ...msg.request, browser_preview: true, xml: msg.xml }));
  const data = execLuaJson(`
    local f = assert(io.open("/pob2/advisor.json", "r"))
    local raw = f:read("*a")
    f:close()
    local req = assert(require("dkjson").decode(raw))
    return advisorWorkbench.encode(advisorWorkbench.run(req))
  `);
  data.engine = 'pob2-wasm-lua52';
  data.pob_commit = bundleManifest?.pob2CommitFull || '';
  data.contract_version = 1;
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(msg.xml));
    data.build_id = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  return data;
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = async (event) => {
    const msg = event.data || {};
    const id = msg.id;
    try {
      if (msg.type === 'init') {
        const info = await ensureInitialized();
        self.postMessage({ id, type: 'ready', ...info });
      } else if (msg.type === 'calc') {
        const data = await runCalc(msg);
        self.postMessage({ id, type: 'result', data, calcMs: data.calc_ms });
      } else if (msg.type === 'advisor') {
        self.postMessage({ id, type: 'result', data: await runAdvisor(msg) });
      } else if (msg.type === 'parity') {
        self.postMessage({ id, type: 'result', data: await runParity(msg) });
      } else if (msg.type === 'stat_weights') {
        const data = await runStatWeights(msg);
        self.postMessage({ id, type: 'result', data, calcMs: data.calc_ms });
      } else if (msg.type === 'passive_top_nodes') {
        const data = await runPassiveTopNodes(msg);
        self.postMessage({ id, type: 'result', data, calcMs: data.calc_ms });
      } else if (msg.type === 'support_ranker') {
        const data = await runSupportRanker(msg);
        self.postMessage({ id, type: 'result', data, calcMs: data.calc_ms });
      } else if (msg.type === 'test_item') {
        const data = await runTestItem(msg);
        self.postMessage({ id, type: 'result', data, calcMs: data.calc_ms });
      } else if (msg.type === 'suggest_upgrade') {
        const data = await runSuggestUpgrade(msg);
        self.postMessage({ id, type: 'result', data, calcMs: data.calc_ms });
      } else if (msg.type === 'clearCache') {
        if (typeof caches !== 'undefined') {
          await caches.delete(CACHE_NAME);
        }
        self.postMessage({ id, type: 'cacheCleared' });
      } else {
        throw new Error(`Unknown worker message type: ${msg.type}`);
      }
    } catch (err) {
      self.postMessage({
        id,
        type: 'error',
        error: err && err.message ? err.message : String(err),
      });
    }
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { getCalcDriverLua };
}
