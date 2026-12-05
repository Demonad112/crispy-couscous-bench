#!/usr/bin/env python3
"""Container smoke test: wait for /health, then for each bundled sample build run /api/calc
(legacy + scenario overrides) and a Workbench review that asserts the resolved class.

Usage: python3 worker/smoke_test.py [endpoint] [--timeout SECONDS]
Stdlib only. Exits non-zero on any failure.
"""

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def sample_xml(name="SAMPLE_XML"):
    with open(os.path.join(REPO_ROOT, "js", "sample-build.js"), encoding="utf-8") as f:
        match = re.search(rf"const {name} = `([\s\S]*?)`;", f.read())
    if not match:
        sys.exit(f"Could not find {name} in js/sample-build.js")
    return match.group(1)


def check(condition, message):
    """Explicit check (unlike assert, survives python -O / PYTHONOPTIMIZE)."""
    if not condition:
        sys.exit(message)


def request(url, body=None, timeout=30):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"} if data else {})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, json.loads(resp.read().decode())


def post(base, path, body, attempts=2):
    """POST and return parsed JSON. Retries once on a dropped connection or timeout: on a shared
    instance a request can queue behind a long job on the worker's runtime lock."""
    for attempt in range(1, attempts + 1):
        try:
            status, data = request(f"{base}{path}", body, timeout=300)
        except urllib.error.HTTPError as err:
            sys.exit(f"{path} failed: {err.code} {err.read().decode(errors='replace')[:2000]}")
        except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as exc:
            if attempt == attempts:
                sys.exit(f"{path} failed after {attempts} attempts: {exc!r}")
            print(f"{path}: {exc!r}; retrying", flush=True)
            time.sleep(5)
            continue
        except ValueError as exc:
            sys.exit(f"{path} returned invalid JSON: {exc}")
        check(status == 200, f"{path}: HTTP {status}")
        return data


def wait_for_health(base, timeout):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        try:
            status, data = request(f"{base}/health", timeout=5)
            if status == 200 and data.get("status") == "ok":
                return data
            last = f"{status} {data}"
        except (urllib.error.URLError, ConnectionError, OSError, ValueError) as exc:
            last = exc
        time.sleep(2)
    sys.exit(f"/health not ready after {timeout}s: {last}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("endpoint", nargs="?", default="http://127.0.0.1:8080")
    parser.add_argument("--timeout", type=int, default=120)
    args = parser.parse_args()
    base = args.endpoint.rstrip("/")

    health = wait_for_health(base, args.timeout)
    check(health.get("pob2_src_present") is True, f"PoB2 source missing: {health}")
    print(f"/health ok (pob2 {health.get('pob2_commit_short')})")

    for name in ("SAMPLE_XML", "SAMPLE_XML_UPGRADED"):
        check_sample(base, name, sample_xml(name))


def dump(data):
    return json.dumps(data)[:2000]


def check_sample(base, name, xml):
    # Legacy calc path.
    data = post(base, "/api/calc", {"xml": xml})
    groups = data.get("groups") or []
    stats = data.get("defences_live") or data.get("stats") or {}
    check(groups, f"{name} /api/calc returned no groups: {dump(data)}")
    check(stats, f"{name} /api/calc returned no stats: {dump(data)}")
    check(any((g.get("total_dps") or 0) > 0 for g in groups), f"{name}: no group has DPS: {groups}")
    print(f"{name} /api/calc ok: {len(groups)} groups, {len(stats)} stats, "
          f"top skill {max(groups, key=lambda g: g.get('total_dps') or 0).get('skill')}")

    # Scenario path (Go deeper): flat overrides validated and applied by autoconfig_engine.lua before the calc.
    data = post(base, "/api/calc", {"xml": xml, "include_groups": False,
                                    "overrides": {"enemyIsBoss": "Pinnacle", "enemyLevel": 83}})
    check(data.get("overrides_applied") == {"enemyIsBoss": "Pinnacle", "enemyLevel": 83},
          f"{name} scenario calc did not echo its overrides: {dump(data)}")
    check(data.get("defences_live"), f"{name} scenario calc returned no stats: {dump(data)}")
    print(f"{name} /api/calc scenario ok: {data['overrides_applied']}")

    # Workbench review runs on the separately pinned workbench PoB2 tree. Both samples are a
    # Monk/Invoker; asserting the resolved class catches a Spec that loads as the wrong class.
    data = post(base, "/api/workbench", {"xml": xml, "operation": "review"})
    baseline = data.get("baseline") or {}
    context = baseline.get("context") or {}
    check(baseline.get("stats"), f"{name} review returned no baseline stats: {dump(data)}")
    check(data.get("groups"), f"{name} review returned no groups: {dump(data)}")
    check(data.get("contract_version") == 1, f"{name}: unexpected contract_version {data.get('contract_version')}")
    check((context.get("class_name"), context.get("ascendancy_name")) == ("Monk", "Invoker"),
          f"{name} resolved to {context.get('class_name')}/{context.get('ascendancy_name')}, expected Monk/Invoker")
    print(f"{name} /api/workbench review ok: {context.get('class_name')}/{context.get('ascendancy_name')}, "
          f"main skill {baseline.get('main_skill')}, {len(data['groups'])} groups")

if __name__ == "__main__":
    main()
