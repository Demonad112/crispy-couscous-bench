"""Validate the JSON contract before passing data to native PoB."""

import re

OPERATIONS = ("review", "scan", "support_options", "compare", "apply", "verify", "parity", "evidence", "advisor", "advisor_export")
PROFILES = ("mapping", "boss")
BOOLEAN_OPTIONS = {
    "conditionCritRecently", "conditionKilledRecently", "conditionEnemyOnProfaneGround",
    "conditionKilledShockedLast3Seconds",
    "conditionUsedSkillRecently", "conditionAttackedRecently", "conditionCastSpellRecently", "conditionHitRecently",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def index(value, label):
    require(type(value) is int and 1 <= value <= 300, f"Invalid {label}.")


def overlay(values):
    require(isinstance(values, dict), "Configuration overrides must be an object.")
    for key, value in values.items():
        if key == "enemyIsBoss":
            require(value in ("None", "Boss", "Pinnacle", "Uber"), "Unknown enemy type.")
        else:
            require(key in BOOLEAN_OPTIONS and type(value) is bool, "Unsupported configuration override.")


def edit(candidate):
    require(isinstance(candidate, dict), "Each candidate must be an object.")
    if candidate.get("kind") == "support":
        index(candidate.get("group"), "skill group")
        index(candidate.get("position"), "support position")
        gem_id = candidate.get("id")
        require(isinstance(gem_id, str) and 0 < len(gem_id) <= 256, "Invalid support ID.")
    elif candidate.get("kind") == "gear":
        slot, raw, target = candidate.get("slot"), candidate.get("raw"), candidate.get("target", False)
        require(isinstance(slot, str) and 0 < len(slot) <= 60, "Invalid equipment slot.")
        require(type(target) is bool, "Invalid upgrade target.")
        require(target or (isinstance(raw, str) and 0 < len(raw) <= 12_000), "Invalid item tooltip.")
    else:
        raise ValueError("Unknown type of candidate.")


def validate(payload):
    require(isinstance(payload, dict), "Expected a JSON object.")
    xml = payload.get("xml")
    require(isinstance(xml, str) and re.search(r"<PathOfBuilding2(?:\s|>)", xml),
            "Expected decoded Path of Exile 2 build XML.")
    operation = payload.get("operation")
    require(operation in OPERATIONS, "Unknown Workbench operation.")
    scope = payload.get("scope", {})
    require(isinstance(scope, dict) and len(scope) <= 300, "Invalid Full DPS scope.")
    for key, value in scope.items():
        require(re.fullmatch(r"[1-9][0-9]{0,2}", key) and int(key) <= 300 and type(value) is bool,
                "Full DPS selections require a group ID and boolean value.")
    if operation == "review":
        manual = payload.get("manual", {})
        require(isinstance(manual, dict) and all(key in PROFILES for key in manual), "Unknown profile.")
        for values in manual.values():
            overlay(values)
    elif operation == "scan":
        overlay(payload.get("overlay", {}))
    elif operation == "support_options":
        index(payload.get("group"), "skill group")
        index(payload.get("position"), "support position")
    elif operation == "apply":
        edit(payload.get("edit"))
    elif operation in ("advisor", "advisor_export"):
        require("browser_preview" not in payload, "This runtime always calculates the native profile.")
        profiles = payload.get("profiles", {})
        require(isinstance(profiles, dict) and all(k in PROFILES for k in profiles), "Unknown profile.")
        for values in profiles.values():
            overlay(values)
        candidates = payload.get("candidates", [])
        require(isinstance(candidates, list) and len(candidates) <= 12, "Submit up to 12 advisor edits.")
        for candidate in candidates:
            require(isinstance(candidate, dict), "Expected an advisor edit.")
            if candidate.get("kind") == "active":
                index(candidate.get("group"), "skill group")
                index(candidate.get("position"), "active gem position")
                require(isinstance(candidate.get("id"), str) and len(candidate["id"]) <= 256, "Invalid active gem ID.")
            else:
                edit(candidate)
        if operation == "advisor_export":
            require(1 <= len(candidates) <= 2, "Export one upgrade or a compatible pair.")
            require(payload.get("profile", "boss") in PROFILES, "Unknown export profile.")
        else:
            pairs = payload.get("pairs", [])
            require(isinstance(pairs, list) and len(pairs) <= 3, "Submit up to three pairs.")
            for pair in pairs:
                require(isinstance(pair, list) and len(pair) == 2 and
                        all(type(i) is int and 1 <= i <= len(candidates) for i in pair) and
                        pair[0] != pair[1], "A pair requires two distinct candidate indices.")
            require(("group" in payload) == ("position" in payload), "Choose a skill group and socket together.")
            if "group" in payload:
                index(payload["group"], "skill group")
                index(payload.get("position"), "support position")
            require(type(payload.get("limit", 24)) is int and 1 <= payload.get("limit", 24) <= 40,
                    "Advisor candidate limit must be between 1 and 40.")
            require("candidates" not in payload or bool(candidates), "Submit at least one candidate to verify.")
    elif operation == "compare":
        profiles, candidates = payload.get("profiles"), payload.get("candidates")
        require(isinstance(profiles, dict) and set(profiles) == set(PROFILES), "Both profiles are required.")
        for values in profiles.values():
            overlay(values)
        require(isinstance(candidates, list) and 1 <= len(candidates) <= 12, "Submit 1 to 12 swap candidates.")
        for candidate in candidates:
            edit(candidate)
        first = candidates[0]
        fields = ("kind", "slot", "group", "position")
        require(all(all(candidate.get(k) == first.get(k) for k in fields) for candidate in candidates),
                "Each comparison must use a single gear slot or support socket.")
    return payload
