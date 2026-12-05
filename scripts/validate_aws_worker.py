#!/usr/bin/env python3
"""Measure pinned native responses via HTTP or authenticated Lambda Invoke."""

import argparse
import base64
import json
import math
from pathlib import Path
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
CORPUS = ROOT / "tests/fixtures/corpus"
PIN = json.loads((ROOT / "wasm/pob2-data-manifest.json").read_text())["pob2CommitFull"]
ORIGIN = "https://demonad112.github.io"


def fixture(name):
    return {"code": (CORPUS / f"{name}.code.txt").read_text().strip()}


def http_request(base, method, path, payload, headers):
    request = urllib.request.Request(
        base.rstrip("/") + path, data=json.dumps(payload).encode() if payload is not None else None,
        headers=headers, method=method,
    )
    try:
        response = urllib.request.urlopen(request, timeout=115)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        return response.status, response.headers, response.read(), ""


def lambda_request(function, region, method, path, payload, headers, qualifier):
    event = {
        "version": "2.0", "routeKey": "$default", "rawPath": path, "rawQueryString": "",
        "headers": {key.lower(): value for key, value in headers.items()},
        "requestContext": {
            "accountId": "anonymous", "apiId": "benchmark", "domainName": "benchmark",
            "domainPrefix": "benchmark", "requestId": "local-benchmark", "routeKey": "$default",
            "stage": "$default", "timeEpoch": int(time.time() * 1000),
            "http": {"method": method, "path": path, "protocol": "HTTP/1.1",
                     "sourceIp": "127.0.0.1", "userAgent": "PoB2-validation"},
        },
        "isBase64Encoded": False,
    }
    if payload is not None:
        event["body"] = json.dumps(payload)
    with tempfile.TemporaryDirectory() as tmp:
        event_path = Path(tmp) / "event.json"
        response_path = Path(tmp) / "response.json"
        event_path.write_text(json.dumps(event))
        command = ["aws", "lambda", "invoke", "--function-name", function, "--region", region,
                   "--cli-read-timeout", "110", "--no-cli-pager", "--log-type", "Tail",
                   "--payload", f"fileb://{event_path}"]
        if qualifier:
            command.extend(["--qualifier", qualifier])
        output = subprocess.check_output([*command, str(response_path)], text=True)
        meta = json.loads(output)
        envelope = json.loads(response_path.read_text())
    logs = base64.b64decode(meta.get("LogResult", "")).decode(errors="replace")
    if meta.get("FunctionError") or "statusCode" not in envelope:
        raise RuntimeError(f"Lambda invocation failed: {envelope}\n{logs}")
    raw = envelope.get("body", "")
    body = base64.b64decode(raw) if envelope.get("isBase64Encoded") else raw.encode()
    return envelope["statusCode"], envelope.get("headers", {}), body, logs


def within_retry_window(request, seconds):
    deadline = time.monotonic() + seconds
    while True:
        try:
            status, _, _, _ = request("GET", "/readyz")
            if status == 200:
                return
        except OSError:
            pass
        if time.monotonic() >= deadline:
            raise RuntimeError("Local HTTP readiness did not succeed")
        time.sleep(0.25)


def normalize(value, path=()):
    if isinstance(value, dict):
        return {key: normalize(item, (*path, key)) for key, item in value.items()
                if key != "timings_ms" and (path or key not in {"elapsed_ms", "duration_ms"})}
    if isinstance(value, list):
        return [normalize(item, path) for item in value]
    return value


def compare(actual, expected, path="$"):
    if isinstance(actual, dict) and isinstance(expected, dict):
        if actual.keys() != expected.keys():
            raise RuntimeError(f"{path}: differing keys {actual.keys() ^ expected.keys()}")
        for key in expected:
            compare(actual[key], expected[key], f"{path}.{key}")
    elif isinstance(actual, list) and isinstance(expected, list):
        if len(actual) != len(expected):
            raise RuntimeError(f"{path}: differing lengths {len(actual)} and {len(expected)}")
        for index, (left, right) in enumerate(zip(actual, expected)):
            compare(left, right, f"{path}[{index}]")
    elif type(actual) in (int, float) and type(expected) in (int, float):
        if not math.isclose(actual, expected, rel_tol=1e-9, abs_tol=1e-9):
            raise RuntimeError(f"{path}: differing numeric values {actual} and {expected}")
    elif type(actual) is not type(expected) or actual != expected:
        raise RuntimeError(f"{path}: differing values")


def run_trial(request, method, path, payload=None, expected=200, label=None, cold=False, cors=False):
    start = time.monotonic()
    status, headers, raw, logs = request(method, path, payload)
    duration = time.monotonic() - start
    record = {"test": label or path, "status": status, "seconds": round(duration, 3)}
    for key, pattern in {
        "aws_init_ms": r"Init Duration: ([0-9.]+) ms",
        "billed_ms": r"Billed Duration: ([0-9.]+) ms",
        "peak_memory_mb": r"Max Memory Used: ([0-9.]+) MB",
    }.items():
        match = re.search(pattern, logs)
        if match:
            record[key] = float(match[1])
    print(json.dumps(record), flush=True)
    if status != expected:
        raise RuntimeError(f"{path}: HTTP {status}; expected {expected}. {raw[:1000]!r}")
    if cors and [value for key, value in headers.items() if key.lower() == "access-control-allow-origin"] != [ORIGIN]:
        raise RuntimeError(f"{path}: missing or duplicate Pages CORS origin")
    if cold and ("aws_init_ms" not in record or duration >= 45):
        raise RuntimeError("Cold trial requires Lambda Init Duration evidence and end-to-end time under 45 s")
    data = json.loads(raw) if raw else None
    if path == "/api/calc" and expected == 200:
        if (data.get("pob2_commit") != PIN or not data.get("defences_live")
                or payload.get("include_groups", True) and
                not any((group.get("total_dps") or 0) > 0 for group in data.get("groups", []))):
            raise RuntimeError(f"{path}: genuine calculation fields or PoB2 pin missing")
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    transport = parser.add_mutually_exclusive_group(required=True)
    transport.add_argument("--url")
    transport.add_argument("--function")
    parser.add_argument("--region", default="us-east-2")
    parser.add_argument("--qualifier", help="Existing published Lambda version or alias")
    parser.add_argument("--baseline", help="Optional direct URL to the reference worker")
    parser.add_argument("--wait-ready", action="store_true", help="Poll local HTTP socket only")
    parser.add_argument("--require-cold", action="store_true", help="Require genuine Lambda init evidence on the first request")
    parser.add_argument("--different-first", action="store_true", help="Use a different fixture for the first request")
    parser.add_argument("--warm", type=int, default=4)
    parser.add_argument("--suite", action="store_true")
    args = parser.parse_args()
    if args.wait_ready and (not args.url or not args.url.startswith("http://127.0.0.1:")):
        parser.error("--wait-ready is only for a local container")
    if args.require_cold and not args.function:
        parser.error("--require-cold needs authenticated Lambda Invoke")
    if args.warm < 0:
        parser.error("--warm must be nonnegative")

    def request(method, path, data=None):
        headers = {"Origin": ORIGIN}
        if method == "OPTIONS":
            headers.update({"Access-Control-Request-Method": "POST",
                            "Access-Control-Request-Headers": "content-type"})
        if data is not None:
            headers["Content-Type"] = "application/json"
        if args.url:
            return http_request(args.url, method, path, data, headers)
        return lambda_request(args.function, args.region, method, path, data, headers, args.qualifier)

    def check(method, path, payload=None, expected=200, label=None, *, cold=False):
        result = run_trial(request, method, path, payload, expected, label, cold=cold, cors=True)
        if args.baseline and method == "POST" and expected == 200 and not (label or "").startswith("warm"):
            def baseline_request(verb, route, data):
                headers = {"Content-Type": "application/json"}
                return http_request(args.baseline, verb, route, data, headers)

            baseline = run_trial(baseline_request, method, path, payload, label=f"reference {label or path}")
            compare(normalize(result), normalize(baseline))
            print(f"Parity passed for {label or path}", flush=True)
        return result

    if args.wait_ready:
        within_retry_window(request, 25)
    first = fixture("minion-zombie" if args.different_first else "monk-configured")
    if args.different_first:
        first = {**first, "include_flasks_off": True}
    check("POST", "/api/calc", first, label="first calc", cold=args.require_cold)
    for attempt in range(args.warm):
        check("POST", "/api/calc", first, label=f"warm repeat {attempt + 1}")
    if args.different_first and check("GET", "/health").get("daemon_alive") is not True:
        raise RuntimeError("The LuaJIT daemon did not recover")
    if not args.suite:
        return
    for name in ("attack", "dot-contagion", "minion-zombie", "spell-fireball"):
        check("POST", "/api/calc", fixture(name), label=f"uncached calc {name}")
    health = check("GET", "/health")
    if health.get("pob2_commit") != PIN or health.get("daemon_alive") is not True:
        raise RuntimeError(f"/health: expected pinned, live daemon; got {health}")
    check("OPTIONS", "/api/calc", expected=204)
    check("POST", "/api/calc", {"code": "invalid"}, expected=400)
    scenario = {"enemyIsBoss": "Pinnacle", "enemyLevel": 83}
    result = check("POST", "/api/calc", {**first, "overrides": scenario, "include_groups": False}, label="scenario calc")
    if result.get("overrides_applied") != scenario:
        raise RuntimeError("Scenario overrides were not applied")

    xml = (ROOT / "tests/fixtures/autoconfig/monk-configured.xml").read_text()
    for operation in ("review", "verify", "parity", "evidence"):
        result = check("POST", "/api/workbench", {"xml": xml, "operation": operation}, label=f"workbench {operation}")
        if result.get("engine") != "native-luajit" or result.get("contract_version") != 1:
            raise RuntimeError(f"Workbench {operation}: invalid native contract")
    for operation in ("inspect", "plan", "apply", "compare", "export"):
        result = check("POST", f"/autoconfig/{operation}", {"xml": xml, "apply_all_profiles": False})
        if not result or result.get("error"):
            raise RuntimeError(f"AutoConfig {operation}: missing result")
        if operation == "export" and not result.get("share_code"):
            raise RuntimeError("AutoConfig export did not return a share code")


if __name__ == "__main__":
    main()
