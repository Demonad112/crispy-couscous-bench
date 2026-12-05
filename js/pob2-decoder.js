/**
 * PoB2 Client-Side Decoder, URL Hash Sharing & XML Parser
 * Decodes Path of Building 2 base64url+zlib share codes (with tolerant truncation recovery),
 * raw PoB2 XML exports, Build Studio #build= / #compare= links, and pobb.in URLs
 * into structured character, damage, defence, skill, item, tree, and config data.
 */

(function (global) {
  'use strict';

  const EQUIPMENT_GROUPS = [
    ['Weapons & Offhand', ['Weapon 1', 'Weapon 2']],
    ['Weapon Swap', ['Weapon 1 Swap', 'Weapon 2 Swap']],
    ['Armour', ['Helmet', 'Body Armour', 'Gloves', 'Boots']],
    ['Jewellery & Belt', ['Amulet', 'Ring 1', 'Ring 2', 'Ring 3', 'Belt']],
    ['Flasks', ['Flask 1', 'Flask 2', 'Flask 3', 'Flask 4', 'Flask 5']],
    ['Charms', ['Charm 1', 'Charm 2', 'Charm 3']],
  ];

  const META_PREFIXES = [
    'Unique ID:', 'Item Level:', 'LevelReq:', 'Quality:', 'Sockets:',
    'Radius:', 'Limited to:', 'Implicits:', 'Armour:', 'Evasion:',
    'Energy Shield:', 'Spirit:', 'Crafted:', 'Prefix:', 'Suffix:',
    'Variant:', 'Selected Variant:', 'League:', 'Talisman Tier:',
    'Rune:', 'Charm:', 'Physical Damage:', 'Elemental Damage:',
    'Critical Hit Chance:', 'Attacks per Second:', 'Requires ',
  ];

  const SKIP_PREFIXES = [
    'Unique ID:', 'Variant:', 'Selected Variant:', 'Prefix:', 'Suffix:', 'Crafted:',
  ];

  const DEFENCE_PREFIXES = [
    'Armour:', 'Evasion:', 'Energy Shield:', 'Spirit:',
    'Physical Damage:', 'Elemental Damage:', 'Critical Hit Chance:', 'Attacks per Second:',
  ];

  const MAX_SAFE_SHARE_URL_LEN = 8000;

  function base64UrlToUint8Array(code) {
    const cleaned = code.replace(/\s+/g, '');
    if (!cleaned) {
      throw new Error('Empty PoB2 code provided.');
    }
    let b64 = cleaned.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4;
    if (pad) {
      b64 += '='.repeat(4 - pad);
    }
    let binary;
    try {
      binary = atob(b64);
    } catch (err) {
      throw new Error('Invalid Base64 data. Make sure you pasted a complete PoB2 share code or XML.');
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function uint8ArrayToBase64Url(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    // Keep '=' padding (required by PoB2 ImportTab.lua)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_');
  }

  /**
   * Encode XML string back into a PoB2-compatible base64url+zlib share code (preserving '=' padding).
   */
  function encodePobCode(xmlText) {
    if (!global.pako) {
      throw new Error('Compression library (pako) is not loaded.');
    }
    const deflated = global.pako.deflate(xmlText, { level: 9 });
    return uint8ArrayToBase64Url(deflated);
  }

  /**
   * Extract a raw PoB2 code if the user pasted a Studio #build= URL or pobb.in link.
   */
  async function resolvePobInput(input) {
    const trimmed = (input || '').trim();
    if (!trimmed) {
      throw new Error('Paste a PoB2 share code, pobb.in link, or upload a .txt / .xml export first.');
    }

    // Check if user pasted a Build Studio #build= link
    const hashBuildMatch = trimmed.match(/#build=([A-Za-z0-9\-_=+%]+)/);
    if (hashBuildMatch) {
      return decodeURIComponent(hashBuildMatch[1]);
    }

    // Check if user pasted a pobb.in URL
    const pobbinMatch = trimmed.match(/^https?:\/\/(?:www\.)?pobb\.in\/([A-Za-z0-9_-]+)(?:\/raw)?\/?$/i);
    if (pobbinMatch) {
      const id = pobbinMatch[1];
      const rawUrl = `https://pobb.in/${id}/raw`;
      if (typeof fetch !== 'function') {
        throw new Error('Direct pobb.in fetch requires a browser environment. Paste the raw PoB2 share code instead.');
      }
      try {
        const res = await fetch(rawUrl, { mode: 'cors' });
        if (!res.ok) {
          throw new Error(`pobb.in returned HTTP ${res.status}`);
        }
        const text = (await res.text()).trim();
        if (!text) throw new Error('pobb.in returned an empty response.');
        return text;
      } catch (err) {
        throw new Error(
          `Could not fetch ${rawUrl} directly (${err.message || 'CORS blocked by browser'}). Open the pobb.in link, click "Copy" for the PoB2 code, and paste it here.`
        );
      }
    }

    return trimmed;
  }

  /**
   * Build a shareable URL hash (#build= or #compare=) and flag if it exceeds safe chat URL lengths.
   */
  function createShareUrl(baseUrl, codeA, codeB) {
    const cleanBase = String(baseUrl || '').split('#')[0];
    const stripPad = (c) => String(c || '').replace(/\s+/g, '').replace(/=+$/, '');
    let url = '';
    if (codeB) {
      url = `${cleanBase}#compare=${encodeURIComponent(stripPad(codeA))}|${encodeURIComponent(stripPad(codeB))}`;
    } else {
      url = `${cleanBase}#build=${encodeURIComponent(stripPad(codeA))}`;
    }
    return {
      url,
      length: url.length,
      exceedsLimit: url.length > MAX_SAFE_SHARE_URL_LEN,
      limit: MAX_SAFE_SHARE_URL_LEN,
    };
  }

  /**
   * Parse window.location.hash for #build= or #compare= payloads.
   */
  function parseHashPayload(hashStr) {
    const raw = String(hashStr || '').replace(/^#/, '');
    if (!raw) return null;
    if (raw.startsWith('build=')) {
      const code = decodeURIComponent(raw.slice(6)).trim();
      return code ? { type: 'build', code } : null;
    }
    if (raw.startsWith('compare=')) {
      const rest = raw.slice(8);
      const parts = rest.split('|');
      if (parts.length >= 2) {
        const codeA = decodeURIComponent(parts[0]).trim();
        const codeB = decodeURIComponent(parts[1]).trim();
        if (codeA && codeB) return { type: 'compare', codeA, codeB };
      }
    }
    return null;
  }

  /**
   * Decode a PoB2 share code or raw XML string into { xml, warning, normalizedCode }.
   */
  function decodePobInput(input) {
    const trimmed = (input || '').trim();
    if (!trimmed) {
      throw new Error('Paste a PoB2 share code or upload a .txt / .xml export first.');
    }

    // Direct XML input support
    if (trimmed.startsWith('<?xml') || trimmed.startsWith('<PathOfBuilding')) {
      let normalizedCode = '';
      try {
        normalizedCode = encodePobCode(trimmed);
      } catch (_) {
        normalizedCode = '';
      }
      return { xml: trimmed, warning: null, normalizedCode };
    }

    if (!global.pako) {
      throw new Error('Decompression library (pako) failed to load. Check your connection and reload.');
    }

    const rawBytes = base64UrlToUint8Array(trimmed);
    let xml = '';
    let warning = null;
    let truncated = false;

    try {
      xml = global.pako.inflate(rawBytes, { to: 'string' });
      // pako returns undefined (no throw) for a stream that simply ends early.
      if (typeof xml !== 'string') throw new Error('incomplete zlib stream');
    } catch (err) {
      // Tolerant streaming recovery for truncated zlib payloads
      try {
        // Small chunks: pako only emits completed chunks, so the default 64 KB would recover nothing.
        const inflator = new global.pako.Inflate({ to: 'string', chunkSize: 1024 });
        inflator.push(rawBytes, false);
        const partial = typeof inflator.result === 'string'
          ? inflator.result
          : (inflator.chunks ? inflator.chunks.join('') : '');
        if (!partial || !partial.includes('<')) {
          throw new Error(`Zlib decompression failed: ${err.message || err}`);
        }
        xml = partial;
        truncated = true;
        warning = 'Truncated zlib stream detected; recovered partial PoB2 XML.';
      } catch (innerErr) {
        throw new Error(`Could not decompress PoB2 code (${innerErr.message || innerErr}). Verify the full code was copied.`);
      }
    }

    // Normalize code with proper '=' padding
    const cleaned = trimmed.replace(/\s+/g, '');
    const pad = cleaned.length % 4;
    const normalizedCode = pad ? cleaned + '='.repeat(4 - pad) : cleaned;

    return { xml, warning, normalizedCode, truncated };
  }

  const XML_RECOVERY_WARNING = 'XML was truncated or malformed; decoded all recoverable sections.';

  function parseXmlTolerant(xmlText) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const parseErr = doc.querySelector('parsererror');
    if (!parseErr && doc.documentElement) {
      return { root: doc.documentElement, warning: null };
    }

    // Section-level recovery if XML was truncated
    const fallbackDoc = parser.parseFromString('<PathOfBuilding2></PathOfBuilding2>', 'application/xml');
    const root = fallbackDoc.documentElement;
    const tags = ['Build', 'Config', 'Notes', 'Skills', 'Items', 'Tree', 'Calcs'];

    for (const tag of tags) {
      const rx = new RegExp(`(<${tag}\\b[\\s\\S]*?<\\/${tag}>)`);
      const m = xmlText.match(rx);
      if (m) {
        const sub = parser.parseFromString(m[1], 'application/xml');
        if (!sub.querySelector('parsererror') && sub.documentElement) {
          root.appendChild(fallbackDoc.importNode(sub.documentElement, true));
          continue;
        }
      }
      if (tag === 'Items') {
        const mOpen = xmlText.match(/<Items\b([^>]*)>([\s\S]*)/);
        if (mOpen) {
          const itemsEl = fallbackDoc.createElement('Items');
          for (const attrM of mOpen[1].matchAll(/(\w+)="([^"]*)"/g)) {
            itemsEl.setAttribute(attrM[1], attrM[2]);
          }
          for (const itemM of mOpen[2].matchAll(/(<Item\b[\s\S]*?<\/Item>)/g)) {
            const sub = parser.parseFromString(itemM[1], 'application/xml');
            if (!sub.querySelector('parsererror') && sub.documentElement) {
              itemsEl.appendChild(fallbackDoc.importNode(sub.documentElement, true));
            }
          }
          root.appendChild(itemsEl);
        }
      } else if (tag === 'Skills') {
        const mOpen = xmlText.match(/<Skills\b([^>]*)>([\s\S]*)/);
        if (mOpen) {
          const skillsEl = fallbackDoc.createElement('Skills');
          for (const attrM of mOpen[1].matchAll(/(\w+)="([^"]*)"/g)) {
            skillsEl.setAttribute(attrM[1], attrM[2]);
          }
          const ssEl = fallbackDoc.createElement('SkillSet');
          ssEl.setAttribute('id', '1');
          for (const skM of mOpen[2].matchAll(/(<Skill\b[\s\S]*?<\/Skill>)/g)) {
            const sub = parser.parseFromString(skM[1], 'application/xml');
            if (!sub.querySelector('parsererror') && sub.documentElement) {
              ssEl.appendChild(fallbackDoc.importNode(sub.documentElement, true));
            }
          }
          skillsEl.appendChild(ssEl);
          root.appendChild(skillsEl);
        }
      }
    }

    return {
      root,
      warning: XML_RECOVERY_WARNING,
    };
  }

  function parseItemText(rawText) {
    const lines = (rawText || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const info = {
      rarity: '',
      name: '',
      base: '',
      item_level: '',
      level_req: '',
      quality: '',
      sockets: '',
      radius: '',
      corrupted: false,
      defences: [],
      runes: [],
      implicits: [],
      mods: [],
      raw: rawText || '',
    };

    if (!lines.length) return info;

    let idx = 0;
    if (lines[idx].startsWith('Rarity:')) {
      info.rarity = lines[idx].split(':').slice(1).join(':').trim();
      idx += 1;
    }

    const headerLines = [];
    while (idx < lines.length && !META_PREFIXES.some((p) => lines[idx].startsWith(p))) {
      headerLines.push(lines[idx]);
      idx += 1;
    }

    if (headerLines.length >= 2) {
      info.name = headerLines[0];
      info.base = headerLines[1];
    } else if (headerLines.length === 1) {
      info.name = headerLines[0];
      info.base = headerLines[0];
    }

    let implicitRemaining = 0;
    for (let i = idx; i < lines.length; i++) {
      const ln = lines[i];
      if (SKIP_PREFIXES.some((p) => ln.startsWith(p))) continue;

      if (ln.startsWith('Item Level:')) {
        info.item_level = ln.split(':').slice(1).join(':').trim();
      } else if (ln.startsWith('LevelReq:')) {
        info.level_req = ln.split(':').slice(1).join(':').trim();
      } else if (ln.startsWith('Quality:')) {
        info.quality = ln.split(':').slice(1).join(':').trim();
      } else if (ln.startsWith('Sockets:')) {
        info.sockets = ln.split(':').slice(1).join(':').trim();
      } else if (ln.startsWith('Radius:')) {
        info.radius = ln.split(':').slice(1).join(':').trim();
      } else if (ln.startsWith('Rune:')) {
        info.runes.push(ln.split(':').slice(1).join(':').trim());
      } else if (DEFENCE_PREFIXES.some((p) => ln.startsWith(p))) {
        info.defences.push(ln);
      } else if (ln === 'Corrupted') {
        info.corrupted = true;
      } else if (ln.startsWith('Implicits:')) {
        const parsedInt = parseInt(ln.split(':').slice(1).join(':').trim(), 10);
        implicitRemaining = Number.isNaN(parsedInt) ? 0 : parsedInt;
      } else {
        const cleanMod = ln.replace(/\{[^}]*\}/g, '').trim();
        if (!cleanMod) continue;
        if (implicitRemaining > 0) {
          info.implicits.push(cleanMod);
          implicitRemaining -= 1;
        } else {
          info.mods.push(cleanMod);
        }
      }
    }

    return info;
  }

  function directChildren(el, tagName) {
    if (!el) return [];
    const out = [];
    for (const child of el.children) {
      if (child.tagName === tagName) out.push(child);
    }
    return out;
  }

  function firstChild(el, tagName) {
    if (!el) return null;
    for (const child of el.children) {
      if (child.tagName === tagName) return child;
    }
    return null;
  }

  function extractBuildData(xmlText) {
    const { root, warning: xmlWarning } = parseXmlTolerant(xmlText);
    const data = {
      warnings: xmlWarning ? [xmlWarning] : [],
      character: {},
      stats: {},
      full_dps_skills: [],
      buffs: {},
      skills: [],
      skill_sets: [],
      equipment_grouped: {},
      items: [],
      tree: {},
      config: {
        combat_conditions: [],
        multipliers: [],
        quest_rewards: [],
        other: [],
      },
      notes: '',
    };

    const buildEl = firstChild(root, 'Build');
    if (buildEl) {
      data.character = {
        class: buildEl.getAttribute('className') || '',
        ascendancy: buildEl.getAttribute('ascendClassName') || '',
        level: buildEl.getAttribute('level') || '',
        target_version: buildEl.getAttribute('targetVersion') || '',
        main_socket_group: buildEl.getAttribute('mainSocketGroup') || '1',
      };

      for (const ps of directChildren(buildEl, 'PlayerStat')) {
        const statName = ps.getAttribute('stat') || '';
        const statVal = ps.getAttribute('value') || '';
        if (statName) data.stats[statName] = statVal;
      }

      for (const fd of directChildren(buildEl, 'FullDPSSkill')) {
        data.full_dps_skills.push({
          skill: fd.getAttribute('stat') || '',
          source: fd.getAttribute('source') || '',
          part: fd.getAttribute('skillPart') || '',
          dps: fd.getAttribute('value') || '',
        });
      }

      const buffsEl = firstChild(buildEl, 'Buffs');
      if (buffsEl) {
        data.buffs = {
          curses: buffsEl.getAttribute('curseList') || '',
          buffs: buffsEl.getAttribute('buffList') || '',
          combat: buffsEl.getAttribute('combatList') || '',
        };
      }
    }

    // Skills
    const skillsEl = firstChild(root, 'Skills');
    if (skillsEl) {
      const activeSs = skillsEl.getAttribute('activeSkillSet') || '1';
      const skillSets = directChildren(skillsEl, 'SkillSet');
      for (const ss of skillSets) {
        data.skill_sets.push({
          id: ss.getAttribute('id') || '',
          title: ss.getAttribute('title') || `Set ${ss.getAttribute('id') || '?'}`,
          active: (ss.getAttribute('id') || '') === activeSs,
          group_count: directChildren(ss, 'Skill').length,
        });
      }

      let targetSets = skillSets.filter((ss) => ss.getAttribute('id') === activeSs);
      if (!targetSets.length) targetSets = skillSets.length ? [skillSets[0]] : [skillsEl];

      const mainGroupIdx = parseInt(data.character.main_socket_group || '0', 10) || 0;
      const ss = targetSets[0];
      const skillNodes = directChildren(ss, 'Skill');
      skillNodes.forEach((sk, i) => {
        const groupIdx = i + 1;
        const gems = directChildren(sk, 'Gem').map((g) => {
          const gemId = g.getAttribute('gemId') || '';
          const skillId = g.getAttribute('skillId') || '';
          const nameSpec = g.getAttribute('nameSpec') || skillId;
          return {
            name: nameSpec,
            level: g.getAttribute('level') || '',
            quality: g.getAttribute('quality') || '0',
            enabled: (g.getAttribute('enabled') || 'true') === 'true',
            is_support: (gemId + skillId).includes('Support') || g.getAttribute('isSupport') === 'true',
          };
        });

        const activeGems = gems.filter((g) => !g.is_support);
        const mainActIdx = Math.max(0, (parseInt(sk.getAttribute('mainActiveSkill') || '1', 10) || 1) - 1);
        let activeName = '';
        if (activeGems[mainActIdx]) activeName = activeGems[mainActIdx].name;
        else if (activeGems[0]) activeName = activeGems[0].name;
        else if (gems[0]) activeName = gems[0].name;
        else activeName = sk.getAttribute('label') || '(empty)';

        data.skills.push({
          group: groupIdx,
          active_skill: activeName,
          is_main: groupIdx === mainGroupIdx,
          enabled: (sk.getAttribute('enabled') || 'true') === 'true',
          include_in_full_dps: (sk.getAttribute('includeInFullDPS') || 'false') === 'true',
          slot: sk.getAttribute('slot') || '',
          label: sk.getAttribute('label') || '',
          source: sk.getAttribute('source') || '',
          gems,
        });
      });
    }

    // Tree & Jewel Sockets
    const jewelSocketsByItemId = {};
    const treeEl = firstChild(root, 'Tree');
    if (treeEl) {
      const activeSpec = treeEl.getAttribute('activeSpec') || '1';
      const specs = directChildren(treeEl, 'Spec');
      const targetSpecs = specs.filter((sp) => (sp.getAttribute('id') || '1') === activeSpec);
      const sp = targetSpecs[0] || specs[0];
      if (sp) {
        const nodesRaw = sp.getAttribute('nodes') || '';
        const nodesList = nodesRaw.split(',').map((n) => n.trim()).filter(Boolean);
        const overridesEl = firstChild(sp, 'Overrides');
        const overrideCount = overridesEl ? overridesEl.children.length : 0;
        const socketsEl = firstChild(sp, 'Sockets');
        const socketList = [];
        if (socketsEl) {
          for (const sock of directChildren(socketsEl, 'Socket')) {
            const iid = sock.getAttribute('itemId') || '';
            const nid = sock.getAttribute('nodeId') || '';
            if (iid && iid !== '0') {
              if (!jewelSocketsByItemId[iid]) jewelSocketsByItemId[iid] = [];
              jewelSocketsByItemId[iid].push(`Jewel Socket ${nid}`);
              socketList.push({ node_id: nid, item_id: iid });
            }
          }
        }
        data.tree = {
          tree_version: sp.getAttribute('treeVersion') || '',
          spec_title: sp.getAttribute('title') || 'Default',
          spec_count: specs.length,
          allocated_node_count: nodesList.length,
          socketed_jewels: socketList.length,
          overrides: overrideCount,
        };
      }
    }

    // Items & Grouped Equipment
    const itemsEl = firstChild(root, 'Items');
    if (itemsEl) {
      const activeItemSet = itemsEl.getAttribute('activeItemSet') || '1';
      const itemSets = directChildren(itemsEl, 'ItemSet');
      const targetIs = itemSets.filter((iset) => iset.getAttribute('id') === activeItemSet);
      const iset = targetIs[0] || itemSets[0];
      const slotByItemId = {};
      if (iset) {
        for (const sl of directChildren(iset, 'Slot')) {
          const iid = sl.getAttribute('itemId') || '';
          const sname = sl.getAttribute('name') || '';
          const activeAttr = sl.getAttribute('active');
          if (iid && iid !== '0' && sname) {
            if (!slotByItemId[iid]) slotByItemId[iid] = [];
            slotByItemId[iid].push({
              slot: sname,
              active: activeAttr !== null ? activeAttr === 'true' : null,
            });
          }
        }
      }

      for (const itemEl of directChildren(itemsEl, 'Item')) {
        const iid = itemEl.getAttribute('id') || '';
        const parsed = parseItemText(itemEl.textContent || '');
        parsed.id = iid;
        const slotEntries = slotByItemId[iid] || [];
        parsed.slots = slotEntries.map((s) => s.slot);
        parsed.slot_active = {};
        slotEntries.forEach((s) => {
          if (s.active !== null) parsed.slot_active[s.slot] = s.active;
        });
        if (jewelSocketsByItemId[iid]) {
          parsed.slots.push(...jewelSocketsByItemId[iid]);
        }
        data.items.push(parsed);
      }

      const grouped = {};
      EQUIPMENT_GROUPS.forEach(([gname]) => { grouped[gname] = []; });
      grouped['Socketed Jewels'] = [];
      grouped['Unequipped / Other'] = [];

      const placedIds = new Set();
      EQUIPMENT_GROUPS.forEach(([gname, slots]) => {
        slots.forEach((sname) => {
          data.items.forEach((it) => {
            if (it.slots.includes(sname)) {
              grouped[gname].push({
                ...it,
                display_slot: sname,
                active: Object.prototype.hasOwnProperty.call(it.slot_active, sname) ? it.slot_active[sname] : null,
              });
              placedIds.add(it.id);
            }
          });
        });
      });

      data.items.forEach((it) => {
        const jewelSlots = it.slots.filter((s) => s.startsWith('Jewel Socket'));
        if (jewelSlots.length) {
          grouped['Socketed Jewels'].push({
            ...it,
            display_slot: jewelSlots.join(', '),
          });
          placedIds.add(it.id);
        }
      });

      data.items.forEach((it) => {
        if (!placedIds.has(it.id)) {
          grouped['Unequipped / Other'].push({
            ...it,
            display_slot: it.slots.length ? it.slots.join(', ') : 'Unequipped',
          });
        }
      });

      Object.keys(grouped).forEach((k) => {
        if (grouped[k].length) data.equipment_grouped[k] = grouped[k];
      });
    }

    // Config & Quest Rewards
    const cfgEl = firstChild(root, 'Config');
    if (cfgEl) {
      const activeCs = cfgEl.getAttribute('activeConfigSet') || '1';
      const csets = directChildren(cfgEl, 'ConfigSet');
      const targetCs = csets.filter((cs) => cs.getAttribute('id') === activeCs);
      const cs = targetCs[0] || csets[0];
      if (cs) {
        for (const inp of directChildren(cs, 'Input')) {
          const name = inp.getAttribute('name') || '';
          const val = inp.getAttribute('boolean') || inp.getAttribute('number') || inp.getAttribute('string') || '';
          if (name.startsWith('quest')) {
            const label = name
              .replace(/^quest/, '')
              .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
              .trim();
            data.config.quest_rewards.push({ quest: label, reward: val });
          } else if (name.startsWith('multiplier')) {
            data.config.multipliers.push({ name, value: val });
          } else if (name.startsWith('condition') || name.startsWith('use')) {
            data.config.combat_conditions.push({ name, value: val });
          } else {
            data.config.other.push({ name, value: val });
          }
        }
      }
    }

    const notesEl = firstChild(root, 'Notes');
    if (notesEl && notesEl.textContent) {
      data.notes = notesEl.textContent.trim();
    }

    return data;
  }

  function decodeAndParse(input) {
    const { xml, warning, normalizedCode, truncated } = decodePobInput(input);
    const data = extractBuildData(xml);
    if (warning) data.warnings.unshift(warning);
    // Never hand partial XML to the engines, exports or Workbench: they would calculate a
    // different build than the one the user copied. The static view still shows what decoded.
    const partial = truncated || data.warnings.includes(XML_RECOVERY_WARNING);
    data.partial = partial;
    data.raw_xml = partial ? '' : xml;
    if (partial) data.warnings.push('Engine calculations and XML export are disabled for this partial build. Re-copy the full share code.');
    data.normalized_code = normalizedCode;
    return data;
  }

  global.PoB2Decoder = {
    decodePobInput,
    encodePobCode,
    resolvePobInput,
    createShareUrl,
    parseHashPayload,
    extractBuildData,
    decodeAndParse,
    parseItemText,
  };
})(typeof window !== 'undefined' ? window : globalThis);
