/**
 * Authentic PoB2 Sample Builds:
 *  - Baseline (Sample A): Level 94 Invoker Monk — Storm Wave / Falling Thunder (pre-audit)
 *  - Upgraded (Sample B): Level 96 Invoker Monk — Pinnacle-tuned post-audit variant
 * Stored as raw XML and dynamically compressed into genuine PoB2 base64url+zlib codes
 * so single-build inspection and A-vs-B comparison exercise the real end-to-end decoder.
 */

(function (global) {
  'use strict';

  const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="94" targetVersion="0_1" className="Monk" ascendClassName="Invoker" mainSocketGroup="1">
    <PlayerStat stat="AverageDamage" value="2363.448953406"/>
    <PlayerStat stat="AverageBurstDamage" value="2363.448953406"/>
    <PlayerStat stat="Speed" value="1.215"/>
    <PlayerStat stat="PreEffectiveCritChance" value="66.88"/>
    <PlayerStat stat="CritChance" value="59.5232"/>
    <PlayerStat stat="CritMultiplier" value="1.88"/>
    <PlayerStat stat="HitChance" value="89"/>
    <PlayerStat stat="TotalDPS" value="2871.5904783883"/>
    <PlayerStat stat="TotalDot" value="0"/>
    <PlayerStat stat="WithBleedDPS" value="2871.5904783883"/>
    <PlayerStat stat="WithIgniteDPS" value="2871.5904783883"/>
    <PlayerStat stat="WithPoisonDPS" value="2871.5904783883"/>
    <PlayerStat stat="TotalDotDPS" value="0"/>
    <PlayerStat stat="CullingDPS" value="0"/>
    <PlayerStat stat="ReservationDPS" value="0"/>
    <PlayerStat stat="CombinedDPS" value="2871.5904783883"/>
    <PlayerStat stat="AreaOfEffectRadiusMetres" value="9.6"/>
    <PlayerStat stat="ManaCost" value="151"/>
    <PlayerStat stat="ManaPercentCost" value="0"/>
    <PlayerStat stat="ManaPerSecondCost" value="183.465"/>
    <PlayerStat stat="ManaPercentPerSecondCost" value="0"/>
    <PlayerStat stat="LifeCost" value="0"/>
    <PlayerStat stat="LifePercentCost" value="0"/>
    <PlayerStat stat="LifePerSecondCost" value="0"/>
    <PlayerStat stat="LifePercentPerSecondCost" value="0"/>
    <PlayerStat stat="ESCost" value="0"/>
    <PlayerStat stat="ESPerSecondCost" value="0"/>
    <PlayerStat stat="ESPercentPerSecondCost" value="0"/>
    <PlayerStat stat="WardCost" value="0"/>
    <PlayerStat stat="WardPercentCost" value="0"/>
    <PlayerStat stat="WardPerSecondCost" value="0"/>
    <PlayerStat stat="RageCost" value="0"/>
    <PlayerStat stat="SoulCost" value="0"/>
    <PlayerStat stat="Str" value="7"/>
    <PlayerStat stat="ReqStr" value="15"/>
    <PlayerStat stat="Dex" value="51"/>
    <PlayerStat stat="ReqDex" value="157"/>
    <PlayerStat stat="Int" value="35"/>
    <PlayerStat stat="ReqInt" value="107"/>
    <PlayerStat stat="Devotion" value="0"/>
    <PlayerStat stat="Tribute" value="0"/>
    <PlayerStat stat="TotalEHP" value="2224.7757511206"/>
    <PlayerStat stat="PhysicalMaximumHitTaken" value="2011"/>
    <PlayerStat stat="LightningMaximumHitTaken" value="2718"/>
    <PlayerStat stat="FireMaximumHitTaken" value="3408"/>
    <PlayerStat stat="ColdMaximumHitTaken" value="1952"/>
    <PlayerStat stat="ChaosMaximumHitTaken" value="3538"/>
    <PlayerStat stat="MainHandAccuracy" value="864"/>
    <PlayerStat stat="Darkness" value="0"/>
    <PlayerStat stat="ReservedDarkness" value="0"/>
    <PlayerStat stat="Spirit" value="159"/>
    <PlayerStat stat="SpiritUnreserved" value="129"/>
    <PlayerStat stat="SpiritUnreservedPercent" value="81.132075471698"/>
    <PlayerStat stat="Life" value="1385"/>
    <PlayerStat stat="Spec:LifeInc" value="5"/>
    <PlayerStat stat="LifeUnreserved" value="1385"/>
    <PlayerStat stat="LifeRecoverable" value="1385"/>
    <PlayerStat stat="LifeUnreservedPercent" value="100"/>
    <PlayerStat stat="LifeRegenRecovery" value="0"/>
    <PlayerStat stat="LifeLeechGainRate" value="0"/>
    <PlayerStat stat="Mana" value="500"/>
    <PlayerStat stat="Spec:ManaInc" value="0"/>
    <PlayerStat stat="ManaUnreserved" value="500"/>
    <PlayerStat stat="ManaUnreservedPercent" value="100"/>
    <PlayerStat stat="ManaRegenRecovery" value="20"/>
    <PlayerStat stat="ManaLeechGainRate" value="0"/>
    <PlayerStat stat="EnergyShield" value="626"/>
    <PlayerStat stat="EnergyShieldRecoveryCap" value="626"/>
    <PlayerStat stat="Spec:EnergyShieldInc" value="0"/>
    <PlayerStat stat="EnergyShieldRegenRecovery" value="0"/>
    <PlayerStat stat="EnergyShieldLeechGainRate" value="0"/>
    <PlayerStat stat="Ward" value="0"/>
    <PlayerStat stat="WardRegenRecovery" value="0"/>
    <PlayerStat stat="RageRegenRecovery" value="0"/>
    <PlayerStat stat="Evasion" value="7"/>
    <PlayerStat stat="Spec:EvasionInc" value="0"/>
    <PlayerStat stat="EvadeChance" value="0"/>
    <PlayerStat stat="MeleeEvadeChance" value="0"/>
    <PlayerStat stat="ProjectileEvadeChance" value="0"/>
    <PlayerStat stat="SpellEvadeChance" value="0"/>
    <PlayerStat stat="SpellProjectileEvadeChance" value="0"/>
    <PlayerStat stat="DeflectionRating" value="0"/>
    <PlayerStat stat="DeflectChance" value="0"/>
    <PlayerStat stat="Armour" value="0"/>
    <PlayerStat stat="Spec:ArmourInc" value="0"/>
    <PlayerStat stat="PhysicalDamageReduction" value="0"/>
    <PlayerStat stat="EffectiveBlockChance" value="0"/>
    <PlayerStat stat="EffectiveSpellBlockChance" value="0"/>
    <PlayerStat stat="AttackDodgeChance" value="0"/>
    <PlayerStat stat="SpellDodgeChance" value="0"/>
    <PlayerStat stat="EffectiveSpellSuppressionChance" value="0"/>
    <PlayerStat stat="FireResist" value="44"/>
    <PlayerStat stat="FireResistOverCap" value="0"/>
    <PlayerStat stat="ColdResist" value="-3"/>
    <PlayerStat stat="ColdResistOverCap" value="0"/>
    <PlayerStat stat="LightningResist" value="29"/>
    <PlayerStat stat="LightningResistOverCap" value="0"/>
    <PlayerStat stat="ChaosResist" value="52"/>
    <PlayerStat stat="ChaosResistOverCap" value="0"/>
    <PlayerStat stat="EffectiveMovementSpeedMod" value="1"/>
    <PlayerStat stat="MovementSpeedWhileUsingSkill" value="0.3"/>
    <PlayerStat stat="PresenceRadiusMetres" value="4"/>
    <PlayerStat stat="FullDPS" value="7701.8838128113"/>
    <PlayerStat stat="FullDotDPS" value="0"/>
    <FullDPSSkill skillPart="" source="" stat="Falling Thunder" value="3747.1278427697"/>
    <FullDPSSkill skillPart="" source="" stat="Storm Wave" value="2871.5904783883"/>
    <FullDPSSkill skillPart="" source="" stat="Tempest Bell" value="1083.1654916532"/>
    <PlayerStat stat="PowerCharges" value="3"/>
    <PlayerStat stat="PowerChargesMax" value="3"/>
    <PlayerStat stat="FrenzyCharges" value="0"/>
    <PlayerStat stat="FrenzyChargesMax" value="3"/>
    <PlayerStat stat="EnduranceCharges" value="0"/>
    <PlayerStat stat="EnduranceChargesMax" value="3"/>
    <Buffs buffList="Charged Staff, Ghost Dance, Herald of Thunder, Wind Dancer" curseList="Conductivity" combatList="Power Charges, Shocked Enemy"/>
  </Build>
  <Skills activeSkillSet="1">
    <SkillSet id="1" title="Endgame Mapping &amp; Bossing">
      <Skill enabled="true" includeInFullDPS="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Storm Wave" level="20" quality="20" enabled="true" skillId="StormWavePlayer" gemId="Metadata/Items/Gems/SkillGemStormWave"/>
        <Gem nameSpec="Branching Fissures II" level="20" quality="0" enabled="true" skillId="SupportBranchingFissures" gemId="Metadata/Items/Gems/SupportGemBranchingFissures"/>
        <Gem nameSpec="Magnified Area II" level="20" quality="0" enabled="true" skillId="SupportMagnifiedArea" gemId="Metadata/Items/Gems/SupportGemMagnifiedArea"/>
        <Gem nameSpec="Pinpoint Critical" level="20" quality="0" enabled="true" skillId="SupportPinpointCritical" gemId="Metadata/Items/Gems/SupportGemPinpointCritical"/>
        <Gem nameSpec="Culmination II" level="20" quality="0" enabled="true" skillId="SupportCulmination" gemId="Metadata/Items/Gems/SupportGemCulmination"/>
        <Gem nameSpec="Lightning Infusion" level="20" quality="0" enabled="true" skillId="SupportLightningInfusion" gemId="Metadata/Items/Gems/SupportGemLightningInfusion"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="true" slot="Body Armour" mainActiveSkill="1">
        <Gem nameSpec="Falling Thunder" level="20" quality="20" enabled="true" skillId="FallingThunderPlayer" gemId="Metadata/Items/Gems/SkillGemFallingThunder"/>
        <Gem nameSpec="Heavy Swing" level="20" quality="0" enabled="true" skillId="SupportHeavySwing" gemId="Metadata/Items/Gems/SupportGemHeavySwing"/>
        <Gem nameSpec="Supercritical" level="20" quality="0" enabled="true" skillId="SupportSupercritical" gemId="Metadata/Items/Gems/SupportGemSupercritical"/>
        <Gem nameSpec="Elemental Focus" level="20" quality="0" enabled="true" skillId="SupportElementalFocus" gemId="Metadata/Items/Gems/SupportGemElementalFocus"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="true" slot="Gloves" mainActiveSkill="1">
        <Gem nameSpec="Tempest Bell" level="20" quality="20" enabled="true" skillId="TempestBellPlayer" gemId="Metadata/Items/Gems/SkillGemTempestBell"/>
        <Gem nameSpec="Close Combat II" level="20" quality="0" enabled="true" skillId="SupportCloseCombat" gemId="Metadata/Items/Gems/SupportGemCloseCombat"/>
        <Gem nameSpec="Concentrated Area" level="20" quality="0" enabled="true" skillId="SupportConcentratedArea" gemId="Metadata/Items/Gems/SupportGemConcentratedArea"/>
        <Gem nameSpec="Overabundance" level="20" quality="0" enabled="true" skillId="SupportOverabundance" gemId="Metadata/Items/Gems/SupportGemOverabundance"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="false" slot="Helmet" mainActiveSkill="1">
        <Gem nameSpec="Charged Staff" level="20" quality="20" enabled="true" skillId="ChargedStaffPlayer" gemId="Metadata/Items/Gems/SkillGemChargedStaff"/>
        <Gem nameSpec="Persistence" level="20" quality="0" enabled="true" skillId="SupportPersistence" gemId="Metadata/Items/Gems/SupportGemPersistence"/>
        <Gem nameSpec="Lightning Exposure" level="20" quality="0" enabled="true" skillId="SupportLightningExposure" gemId="Metadata/Items/Gems/SupportGemLightningExposure"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="false" slot="Boots" mainActiveSkill="1">
        <Gem nameSpec="Herald of Thunder" level="20" quality="20" enabled="true" skillId="HeraldOfThunderPlayer" gemId="Metadata/Items/Gems/SkillGemHeraldOfThunder"/>
        <Gem nameSpec="Innervate" level="20" quality="0" enabled="true" skillId="SupportInnervate" gemId="Metadata/Items/Gems/SupportGemInnervate"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Tree activeSpec="1">
    <Spec id="1" classInternalId="10" ascendancyInternalId="Monk2" title="Invoker Crit Quarterstaff" treeVersion="0_1" nodes="101,102,103,104,105,106,107,108,109,110,111,112,113,114,115,116,117,118,119,120,121,122,123,124,125,126,127,128,129,130,131,132,133,134,135,136,137,138,139,140,141,142,143,144,145,146,147,148,149,150,151,152,153,154,155,156,157,158,159,160,161,162,163,164,165,166,167,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215">
      <Sockets>
        <Socket nodeId="41263" itemId="11"/>
        <Socket nodeId="2491" itemId="12"/>
      </Sockets>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Tempest Spire
Slicing Quarterstaff
Item Level: 82
Quality: 20
Sockets: S S
Physical Damage: 248-412
Critical Hit Chance: 13.80%
Attacks per Second: 1.62
Rune: Greater Iron Rune
Implicits: 0
168% increased Physical Damage
Adds 38 to 64 Physical Damage
+3.80% to Critical Hit Chance
16% increased Attack Speed
+5 to Level of all Melee Skills
Gain 14 Mana per Enemy Killed
    </Item>
    <Item id="2">
Rarity: RARE
Gloom Visor
Kamasan Tiara
Item Level: 81
Quality: 20
Energy Shield: 418
Implicits: 0
+112 to maximum Energy Shield
94% increased Energy Shield
+28% to Critical Hit Chance
+34% to Fire Resistance
+26% to Lightning Resistance
    </Item>
    <Item id="3">
Rarity: RARE
Viper Shroud
Expert Waxed Jacket
Item Level: 82
Quality: 20
Evasion: 1180
Energy Shield: 492
Spirit: 54
Implicits: 0
+88 to maximum Energy Shield
124% increased Evasion and Energy Shield
+54 to Spirit
+41% to Fire Resistance
+29% to Cold Resistance
+18% to Stun Threshold
    </Item>
    <Item id="4">
Rarity: RARE
Storm Knuckles
Expert Gauze Wraps
Item Level: 81
Quality: 20
Evasion: 240
Energy Shield: 118
Implicits: 0
Adds 12 to 24 Physical Damage to Attacks
Adds 4 to 42 Lightning Damage to Attacks
14% increased Attack Speed
+24% to Critical Damage Bonus
+285 to Accuracy Rating
11% increased Cast Speed
    </Item>
    <Item id="5">
Rarity: RARE
Dusk Striders
Expert Hunting Shoes
Item Level: 80
Quality: 20
Evasion: 265
Energy Shield: 132
Implicits: 0
35% increased Movement Speed
+64 to maximum Energy Shield
+92 to maximum Life
+38% to Fire Resistance
+31% to Lightning Resistance
    </Item>
    <Item id="6">
Rarity: RARE
Sol Locket
Solar Amulet
Item Level: 82
Implicits: 1
+15 to Spirit
+44 to Spirit
+3 to Level of all Melee Skills
+38% to maximum Energy Shield
+26% to Critical Damage Bonus
+24% to Intelligence
    </Item>
    <Item id="7">
Rarity: RARE
Blight Band
Breach Ring
Item Level: 82
Quality: 50
Implicits: 0
Adds 14 to 28 Physical Damage to Attacks
Adds 6 to 58 Lightning Damage to Attacks
+84 to maximum Life
+32% to Lightning Resistance
+19% to Chaos Resistance
Gain 12 Mana per Enemy Killed
    </Item>
    <Item id="8">
Rarity: RARE
Kraken Loop
Amethyst Ring
Item Level: 81
Implicits: 1
+13% to Chaos Resistance
Adds 11 to 22 Cold Damage to Attacks
+52 to maximum Energy Shield
+36% to Fire Resistance
+28% to Cold Resistance
+24 to Dexterity
    </Item>
    <Item id="9">
Rarity: UNIQUE
Ingenuity
Utility Belt
Item Level: 82
Implicits: 1
20% of Flask Recovery applied Instantly
68% increased bonuses gained from Equipped Rings
    </Item>
    <Item id="10">
Rarity: MAGIC
Seething Ultimate Life Flask of the Brewer
Ultimate Life Flask
Item Level: 80
Quality: 20
Implicits: 0
50% of Recovery applied Instantly
24% increased Charges gained
    </Item>
    <Item id="11">
Rarity: RARE
Fulgent Shard
Sapphire
Item Level: 81
Implicits: 0
16% increased maximum Energy Shield
14% increased Critical Damage Bonus with Quarterstaves
12% increased Lightning Damage
+11% to Cold Resistance
    </Item>
    <Item id="12">
Rarity: RARE
Storm Eye
Emerald
Item Level: 81
Implicits: 0
6% increased Attack Speed with Quarterstaves
15% increased Critical Hit Chance for Attacks
14% increased Evasion Rating
2% Recover Mana on Kill
    </Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Helmet" itemId="2"/>
      <Slot name="Body Armour" itemId="3"/>
      <Slot name="Gloves" itemId="4"/>
      <Slot name="Boots" itemId="5"/>
      <Slot name="Amulet" itemId="6"/>
      <Slot name="Ring 1" itemId="7"/>
      <Slot name="Ring 2" itemId="8"/>
      <Slot name="Belt" itemId="9"/>
      <Slot name="Flask 1" itemId="10" active="true"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1">
      <Input name="usePowerCharges" boolean="true"/>
      <Input name="conditionEnemyShocked" boolean="true"/>
      <Input name="multiplierPowerCharges" number="5"/>
      <Input name="questAct1VenomCrypt" string="Stun Threshold"/>
      <Input name="questAct2ValleyOfTheTitans" string="30% increased Charm Charges gained"/>
      <Input name="questAct3SunTemple" string="+10% Lightning Resistance"/>
    </ConfigSet>
  </Config>
  <Notes>Invoker Monk endgame Storm Wave + Falling Thunder setup.
Notice: Culmination II is currently slotted on Storm Wave (spammed) instead of Falling Thunder (finisher), Gloves have a dead Cast Speed suffix, and Chaos Res + Cold OverCap need tightening for T15+ Bossing.</Notes>
</PathOfBuilding2>`;

  const SAMPLE_XML_UPGRADED = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="96" targetVersion="0_1" className="Monk" ascendClassName="Invoker" mainSocketGroup="1">
    <PlayerStat stat="AverageDamage" value="3589.3972483647"/>
    <PlayerStat stat="AverageBurstDamage" value="3589.3972483647"/>
    <PlayerStat stat="Speed" value="1.26"/>
    <PlayerStat stat="PreEffectiveCritChance" value="67.52"/>
    <PlayerStat stat="CritChance" value="60.0928"/>
    <PlayerStat stat="CritMultiplier" value="2.08"/>
    <PlayerStat stat="HitChance" value="89"/>
    <PlayerStat stat="TotalDPS" value="4522.6405329395"/>
    <PlayerStat stat="TotalDot" value="0"/>
    <PlayerStat stat="WithBleedDPS" value="4522.6405329395"/>
    <PlayerStat stat="WithIgniteDPS" value="4522.6405329395"/>
    <PlayerStat stat="WithPoisonDPS" value="4522.6405329395"/>
    <PlayerStat stat="TotalDotDPS" value="0"/>
    <PlayerStat stat="CullingDPS" value="0"/>
    <PlayerStat stat="ReservationDPS" value="0"/>
    <PlayerStat stat="CombinedDPS" value="4522.6405329395"/>
    <PlayerStat stat="AreaOfEffectRadiusMetres" value="9.6"/>
    <PlayerStat stat="ManaCost" value="194"/>
    <PlayerStat stat="ManaPercentCost" value="0"/>
    <PlayerStat stat="ManaPerSecondCost" value="244.44"/>
    <PlayerStat stat="ManaPercentPerSecondCost" value="0"/>
    <PlayerStat stat="LifeCost" value="0"/>
    <PlayerStat stat="LifePercentCost" value="0"/>
    <PlayerStat stat="LifePerSecondCost" value="0"/>
    <PlayerStat stat="LifePercentPerSecondCost" value="0"/>
    <PlayerStat stat="ESCost" value="0"/>
    <PlayerStat stat="ESPerSecondCost" value="0"/>
    <PlayerStat stat="ESPercentPerSecondCost" value="0"/>
    <PlayerStat stat="WardCost" value="0"/>
    <PlayerStat stat="WardPercentCost" value="0"/>
    <PlayerStat stat="WardPerSecondCost" value="0"/>
    <PlayerStat stat="RageCost" value="0"/>
    <PlayerStat stat="SoulCost" value="0"/>
    <PlayerStat stat="Str" value="7"/>
    <PlayerStat stat="ReqStr" value="20"/>
    <PlayerStat stat="Dex" value="53"/>
    <PlayerStat stat="ReqDex" value="157"/>
    <PlayerStat stat="Int" value="35"/>
    <PlayerStat stat="ReqInt" value="107"/>
    <PlayerStat stat="Devotion" value="0"/>
    <PlayerStat stat="Tribute" value="0"/>
    <PlayerStat stat="TotalEHP" value="2786.7011330377"/>
    <PlayerStat stat="PhysicalMaximumHitTaken" value="2046"/>
    <PlayerStat stat="LightningMaximumHitTaken" value="2882"/>
    <PlayerStat stat="FireMaximumHitTaken" value="3654"/>
    <PlayerStat stat="ColdMaximumHitTaken" value="3300"/>
    <PlayerStat stat="ChaosMaximumHitTaken" value="5969"/>
    <PlayerStat stat="MainHandAccuracy" value="888"/>
    <PlayerStat stat="Darkness" value="0"/>
    <PlayerStat stat="ReservedDarkness" value="0"/>
    <PlayerStat stat="Spirit" value="159"/>
    <PlayerStat stat="SpiritUnreserved" value="129"/>
    <PlayerStat stat="SpiritUnreservedPercent" value="81.132075471698"/>
    <PlayerStat stat="Life" value="1416"/>
    <PlayerStat stat="Spec:LifeInc" value="5"/>
    <PlayerStat stat="LifeUnreserved" value="1416"/>
    <PlayerStat stat="LifeRecoverable" value="1416"/>
    <PlayerStat stat="LifeUnreservedPercent" value="100"/>
    <PlayerStat stat="LifeRegenRecovery" value="0"/>
    <PlayerStat stat="LifeLeechGainRate" value="0"/>
    <PlayerStat stat="Mana" value="508"/>
    <PlayerStat stat="Spec:ManaInc" value="0"/>
    <PlayerStat stat="ManaUnreserved" value="508"/>
    <PlayerStat stat="ManaUnreservedPercent" value="100"/>
    <PlayerStat stat="ManaRegenRecovery" value="20.3"/>
    <PlayerStat stat="ManaLeechGainRate" value="0"/>
    <PlayerStat stat="EnergyShield" value="630"/>
    <PlayerStat stat="EnergyShieldRecoveryCap" value="630"/>
    <PlayerStat stat="Spec:EnergyShieldInc" value="0"/>
    <PlayerStat stat="EnergyShieldRegenRecovery" value="0"/>
    <PlayerStat stat="EnergyShieldLeechGainRate" value="0"/>
    <PlayerStat stat="Ward" value="0"/>
    <PlayerStat stat="WardRegenRecovery" value="0"/>
    <PlayerStat stat="RageRegenRecovery" value="0"/>
    <PlayerStat stat="Evasion" value="7"/>
    <PlayerStat stat="Spec:EvasionInc" value="0"/>
    <PlayerStat stat="EvadeChance" value="0"/>
    <PlayerStat stat="MeleeEvadeChance" value="0"/>
    <PlayerStat stat="ProjectileEvadeChance" value="0"/>
    <PlayerStat stat="SpellEvadeChance" value="0"/>
    <PlayerStat stat="SpellProjectileEvadeChance" value="0"/>
    <PlayerStat stat="DeflectionRating" value="0"/>
    <PlayerStat stat="DeflectChance" value="0"/>
    <PlayerStat stat="Armour" value="0"/>
    <PlayerStat stat="Spec:ArmourInc" value="0"/>
    <PlayerStat stat="PhysicalDamageReduction" value="0"/>
    <PlayerStat stat="EffectiveBlockChance" value="0"/>
    <PlayerStat stat="EffectiveSpellBlockChance" value="0"/>
    <PlayerStat stat="AttackDodgeChance" value="0"/>
    <PlayerStat stat="SpellDodgeChance" value="0"/>
    <PlayerStat stat="EffectiveSpellSuppressionChance" value="0"/>
    <PlayerStat stat="FireResist" value="47"/>
    <PlayerStat stat="FireResistOverCap" value="0"/>
    <PlayerStat stat="ColdResist" value="41"/>
    <PlayerStat stat="ColdResistOverCap" value="0"/>
    <PlayerStat stat="LightningResist" value="32"/>
    <PlayerStat stat="LightningResistOverCap" value="0"/>
    <PlayerStat stat="ChaosResist" value="71"/>
    <PlayerStat stat="ChaosResistOverCap" value="0"/>
    <PlayerStat stat="EffectiveMovementSpeedMod" value="1"/>
    <PlayerStat stat="MovementSpeedWhileUsingSkill" value="0.3"/>
    <PlayerStat stat="PresenceRadiusMetres" value="4"/>
    <PlayerStat stat="FullDPS" value="10568.51416625"/>
    <PlayerStat stat="FullDotDPS" value="0"/>
    <FullDPSSkill skillPart="" source="" stat="Falling Thunder" value="4594.8869536994"/>
    <FullDPSSkill skillPart="" source="" stat="Storm Wave" value="4522.6405329395"/>
    <FullDPSSkill skillPart="" source="" stat="Tempest Bell" value="1450.9866796111"/>
    <PlayerStat stat="PowerCharges" value="3"/>
    <PlayerStat stat="PowerChargesMax" value="3"/>
    <PlayerStat stat="FrenzyCharges" value="0"/>
    <PlayerStat stat="FrenzyChargesMax" value="3"/>
    <PlayerStat stat="EnduranceCharges" value="0"/>
    <PlayerStat stat="EnduranceChargesMax" value="3"/>
    <Buffs buffList="Charged Staff, Ghost Dance, Herald of Thunder, Wind Dancer, Grim Feast" curseList="Conductivity" combatList="Power Charges, Shocked Enemy"/>
  </Build>
  <Skills activeSkillSet="1">
    <SkillSet id="1" title="Pinnacle Bossing Tuned">
      <Skill enabled="true" includeInFullDPS="true" slot="Weapon 1" mainActiveSkill="1">
        <Gem nameSpec="Storm Wave" level="20" quality="20" enabled="true" skillId="StormWavePlayer" gemId="Metadata/Items/Gems/SkillGemStormWave"/>
        <Gem nameSpec="Branching Fissures II" level="20" quality="0" enabled="true" skillId="SupportBranchingFissures" gemId="Metadata/Items/Gems/SupportGemBranchingFissures"/>
        <Gem nameSpec="Magnified Area II" level="20" quality="0" enabled="true" skillId="SupportMagnifiedArea" gemId="Metadata/Items/Gems/SupportGemMagnifiedArea"/>
        <Gem nameSpec="Pinpoint Critical" level="20" quality="0" enabled="true" skillId="SupportPinpointCritical" gemId="Metadata/Items/Gems/SupportGemPinpointCritical"/>
        <Gem nameSpec="Primal Armament" level="20" quality="0" enabled="true" skillId="SupportPrimalArmament" gemId="Metadata/Items/Gems/SupportGemPrimalArmament"/>
        <Gem nameSpec="Lightning Infusion" level="20" quality="0" enabled="true" skillId="SupportLightningInfusion" gemId="Metadata/Items/Gems/SupportGemLightningInfusion"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="true" slot="Body Armour" mainActiveSkill="1">
        <Gem nameSpec="Falling Thunder" level="20" quality="20" enabled="true" skillId="FallingThunderPlayer" gemId="Metadata/Items/Gems/SkillGemFallingThunder"/>
        <Gem nameSpec="Heavy Swing" level="20" quality="0" enabled="true" skillId="SupportHeavySwing" gemId="Metadata/Items/Gems/SupportGemHeavySwing"/>
        <Gem nameSpec="Supercritical" level="20" quality="0" enabled="true" skillId="SupportSupercritical" gemId="Metadata/Items/Gems/SupportGemSupercritical"/>
        <Gem nameSpec="Culmination II" level="20" quality="0" enabled="true" skillId="SupportCulmination" gemId="Metadata/Items/Gems/SupportGemCulmination"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="true" slot="Gloves" mainActiveSkill="1">
        <Gem nameSpec="Tempest Bell" level="20" quality="20" enabled="true" skillId="TempestBellPlayer" gemId="Metadata/Items/Gems/SkillGemTempestBell"/>
        <Gem nameSpec="Close Combat II" level="20" quality="0" enabled="true" skillId="SupportCloseCombat" gemId="Metadata/Items/Gems/SupportGemCloseCombat"/>
        <Gem nameSpec="Concentrated Area" level="20" quality="0" enabled="true" skillId="SupportConcentratedArea" gemId="Metadata/Items/Gems/SupportGemConcentratedArea"/>
        <Gem nameSpec="Overabundance" level="20" quality="0" enabled="true" skillId="SupportOverabundance" gemId="Metadata/Items/Gems/SupportGemOverabundance"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="false" slot="Helmet" mainActiveSkill="1">
        <Gem nameSpec="Charged Staff" level="20" quality="20" enabled="true" skillId="ChargedStaffPlayer" gemId="Metadata/Items/Gems/SkillGemChargedStaff"/>
        <Gem nameSpec="Persistence" level="20" quality="0" enabled="true" skillId="SupportPersistence" gemId="Metadata/Items/Gems/SupportGemPersistence"/>
        <Gem nameSpec="Lightning Exposure" level="20" quality="0" enabled="true" skillId="SupportLightningExposure" gemId="Metadata/Items/Gems/SupportGemLightningExposure"/>
      </Skill>
      <Skill enabled="true" includeInFullDPS="false" slot="Boots" mainActiveSkill="1">
        <Gem nameSpec="Herald of Thunder" level="20" quality="20" enabled="true" skillId="HeraldOfThunderPlayer" gemId="Metadata/Items/Gems/SkillGemHeraldOfThunder"/>
        <Gem nameSpec="Innervate" level="20" quality="0" enabled="true" skillId="SupportInnervate" gemId="Metadata/Items/Gems/SupportGemInnervate"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Tree activeSpec="1">
    <Spec id="1" classInternalId="10" ascendancyInternalId="Monk2" title="Invoker Pinnacle Crit ES" treeVersion="0_1" nodes="101,102,103,104,105,106,107,108,109,110,111,112,113,114,115,116,117,118,119,120,121,122,123,124,125,126,127,128,129,130,131,132,133,134,135,136,137,138,139,140,141,142,143,144,145,146,147,148,149,150,151,152,153,154,155,156,157,158,159,160,161,162,163,164,165,166,167,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215,216,217">
      <Sockets>
        <Socket nodeId="41263" itemId="11"/>
        <Socket nodeId="2491" itemId="12"/>
      </Sockets>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Aether Pillar
Slicing Quarterstaff
Item Level: 83
Quality: 20
Sockets: S S
Physical Damage: 288-476
Critical Hit Chance: 14.40%
Attacks per Second: 1.70
Rune: Greater Iron Rune
Implicits: 0
184% increased Physical Damage
Adds 44 to 76 Physical Damage
+4.20% to Critical Hit Chance
20% increased Attack Speed
+6 to Level of all Melee Skills
+28% to Critical Damage Bonus
    </Item>
    <Item id="2">
Rarity: RARE
Gloom Visor
Kamasan Tiara
Item Level: 81
Quality: 20
Energy Shield: 418
Implicits: 0
+112 to maximum Energy Shield
94% increased Energy Shield
+28% to Critical Hit Chance
+34% to Fire Resistance
+26% to Lightning Resistance
    </Item>
    <Item id="3">
Rarity: RARE
Viper Shroud
Expert Waxed Jacket
Item Level: 82
Quality: 20
Evasion: 1180
Energy Shield: 492
Spirit: 54
Implicits: 0
+88 to maximum Energy Shield
124% increased Evasion and Energy Shield
+54 to Spirit
+41% to Fire Resistance
+29% to Cold Resistance
+18% to Stun Threshold
    </Item>
    <Item id="4">
Rarity: RARE
Thunder Grasp
Expert Gauze Wraps
Item Level: 82
Quality: 20
Evasion: 295
Energy Shield: 162
Implicits: 0
Adds 16 to 30 Physical Damage to Attacks
Adds 8 to 54 Lightning Damage to Attacks
16% increased Attack Speed
+28% to Critical Damage Bonus
+360 to Accuracy Rating
+26% to Chaos Resistance
    </Item>
    <Item id="5">
Rarity: RARE
Dusk Striders
Expert Hunting Shoes
Item Level: 80
Quality: 20
Evasion: 265
Energy Shield: 132
Implicits: 0
35% increased Movement Speed
+64 to maximum Energy Shield
+92 to maximum Life
+38% to Fire Resistance
+31% to Lightning Resistance
    </Item>
    <Item id="6">
Rarity: RARE
Sol Locket
Solar Amulet
Item Level: 82
Implicits: 1
+15 to Spirit
+44 to Spirit
+3 to Level of all Melee Skills
+38% to maximum Energy Shield
+26% to Critical Damage Bonus
+24% to Intelligence
    </Item>
    <Item id="7">
Rarity: RARE
Blight Band
Breach Ring
Item Level: 82
Quality: 50
Implicits: 0
Adds 14 to 28 Physical Damage to Attacks
Adds 6 to 58 Lightning Damage to Attacks
+84 to maximum Life
+32% to Lightning Resistance
+28% to Chaos Resistance
+24% to Cold Resistance
    </Item>
    <Item id="8">
Rarity: RARE
Kraken Loop
Amethyst Ring
Item Level: 81
Implicits: 1
+13% to Chaos Resistance
Adds 11 to 22 Cold Damage to Attacks
+52 to maximum Energy Shield
+36% to Fire Resistance
+28% to Cold Resistance
+24 to Dexterity
    </Item>
    <Item id="9">
Rarity: UNIQUE
Ingenuity
Utility Belt
Item Level: 82
Implicits: 1
20% of Flask Recovery applied Instantly
76% increased bonuses gained from Equipped Rings
    </Item>
    <Item id="10">
Rarity: MAGIC
Seething Ultimate Life Flask of the Brewer
Ultimate Life Flask
Item Level: 80
Quality: 20
Implicits: 0
50% of Recovery applied Instantly
24% increased Charges gained
    </Item>
    <Item id="11">
Rarity: RARE
Fulgent Shard
Sapphire
Item Level: 81
Implicits: 0
16% increased maximum Energy Shield
14% increased Critical Damage Bonus with Quarterstaves
12% increased Lightning Damage
+11% to Cold Resistance
    </Item>
    <Item id="12">
Rarity: RARE
Storm Eye
Emerald
Item Level: 81
Implicits: 0
6% increased Attack Speed with Quarterstaves
15% increased Critical Hit Chance for Attacks
14% increased Evasion Rating
2% Recover Mana on Kill
    </Item>
    <ItemSet id="1">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Helmet" itemId="2"/>
      <Slot name="Body Armour" itemId="3"/>
      <Slot name="Gloves" itemId="4"/>
      <Slot name="Boots" itemId="5"/>
      <Slot name="Amulet" itemId="6"/>
      <Slot name="Ring 1" itemId="7"/>
      <Slot name="Ring 2" itemId="8"/>
      <Slot name="Belt" itemId="9"/>
      <Slot name="Flask 1" itemId="10" active="true"/>
    </ItemSet>
  </Items>
  <Config activeConfigSet="1">
    <ConfigSet id="1">
      <Input name="usePowerCharges" boolean="true"/>
      <Input name="conditionEnemyShocked" boolean="true"/>
      <Input name="multiplierPowerCharges" number="6"/>
      <Input name="questAct1VenomCrypt" string="Stun Threshold"/>
      <Input name="questAct2ValleyOfTheTitans" string="30% increased Charm Charges gained"/>
      <Input name="questAct3SunTemple" string="+10% Lightning Resistance"/>
    </ConfigSet>
  </Config>
  <Notes>Post-audit Pinnacle-tuned Invoker Monk. Moved Culmination II to Falling Thunder, slotted Primal Armament on Storm Wave, capped Chaos Res at 75%, fixed Cold OverCap, and upgraded Quarterstaff + Gloves.</Notes>
</PathOfBuilding2>`;

  global.PoB2SampleBuild = {
    xml: SAMPLE_XML,
    xmlUpgraded: SAMPLE_XML_UPGRADED,
    getShareCode() {
      if (global.PoB2Decoder) {
        return global.PoB2Decoder.encodePobCode(SAMPLE_XML);
      }
      return SAMPLE_XML;
    },
    getUpgradedShareCode() {
      if (global.PoB2Decoder) {
        return global.PoB2Decoder.encodePobCode(SAMPLE_XML_UPGRADED);
      }
      return SAMPLE_XML_UPGRADED;
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
