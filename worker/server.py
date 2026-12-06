#!/usr/bin/env python3
"""
PoB2 Build Studio — Persistent Warm Headless PoB2 Engine & AutoConfig HTTP Worker

Runs PathOfBuilding-PoE2 headlessly via a single persistent LuaJIT daemon
(`headless_calc.lua --daemon`) with lock serialization, timeout recovery,
automatic restart, and an in-memory SHA-256 LRU cache.

Endpoints:
  GET  /health
  POST /api/calc
  POST /autoconfig/inspect
  POST /autoconfig/plan
  POST /autoconfig/apply
  POST /autoconfig/compare
  POST /autoconfig/export
"""

import base64
from collections import OrderedDict, deque
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import re
import select
import shutil
import signal
import statistics
import subprocess
import tempfile
import threading
import time
import xml.etree.ElementTree as ET
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from workbench_request import OPERATIONS, validate as validate_workbench

LAMBDA_MODE = os.environ.get("POB2_LAMBDA") == "1"
PORT = int(os.environ.get("PORT", "8080"))
POB2_DIR = os.environ.get("POB2_DIR", "/opt/PathOfBuilding-PoE2")
PREVIEW_SITE_DIR = os.environ.get("POB2_PREVIEW_SITE_DIR") if not LAMBDA_MODE else None
PREVIEW_ASSET = re.compile(
    r"/(?:index\.html|styles\.css|js/[\w-]+\.js|wasm/[\w.-]+\.(?:wasm|js|json|gz)|worker/workbench\.lua)"
)
API_TOKEN = os.environ.get("API_TOKEN", "").strip()
ALLOWED_ORIGIN = os.environ.get("ALLOWED_ORIGIN", "*").strip()
CALC_TIMEOUT = int(os.environ.get("CALC_TIMEOUT", "90"))
BOOT_TIMEOUT = int(os.environ.get("BOOT_TIMEOUT", "45"))
# Longest a request queues on RUNTIME_LOCK before it is refused with 503. Without a bound, a request the browser
# already gave up on still runs later and delays every request behind it.
LOCK_TIMEOUT = int(os.environ.get("LOCK_TIMEOUT", "60"))
MAX_BODY_BYTES = 2_000_000
MAX_XML_BYTES = 10_000_000  # cap on inflated share-code XML (zip-bomb guard)
MAX_WHAT_IF_MODS = 20
MAX_WHAT_IF_MOD_LEN = 300
MAX_CACHE_ENTRIES = 64
LUA_DRIVER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "headless_calc.lua")
WARMUP_XML_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "warmup_build.xml")
# WARMUP=0 disables the boot-time throwaway job (unit tests and local dev that do not want it).
WARMUP = os.environ.get("WARMUP", "1").strip() != "0"

BASE64_RE = re.compile(r"^[A-Za-z0-9_\-+/=]+$")
SERVER_START_TIME = time.monotonic()

# Boot warmup progress, reported by /health so the page can say "starting PoB" instead of guessing.
# state: disabled | pending | booting | running | ok | skipped | failed
WARMUP_STATE = {"state": "pending" if WARMUP else "disabled", "ms": None, "boot_ms": None}
WARMUP_STATE_LOCK = threading.Lock()


def set_warmup_state(**kv):
    with WARMUP_STATE_LOCK:
        WARMUP_STATE.update(kv)


def warmup_snapshot() -> dict:
    with WARMUP_STATE_LOCK:
        return dict(WARMUP_STATE)


class RecentTimings:
    """Wall times of the last N successful POSTs, split cold vs warm. /health reports medians so the page's wait
    estimate comes from this host's real recent runs instead of a hardcoded figure."""

    def __init__(self, size: int = 20):
        self._items = deque(maxlen=size)
        self._lock = threading.Lock()

    def record(self, path: str, ms: int, state: str, status) -> None:
        if not isinstance(status, int) or not 200 <= status < 300 or state not in ("cold", "warm", "cache"):
            return
        with self._lock:
            self._items.append((path, int(ms), state == "cold"))

    def summary(self) -> dict:
        with self._lock:
            items = list(self._items)
        warm = [ms for _, ms, cold in items if not cold]
        cold = [ms for _, ms, cold in items if cold]
        return {
            "n": len(items),
            "warm_ms_median": int(statistics.median(warm)) if warm else None,
            "cold_ms_median": int(statistics.median(cold)) if cold else None,
        }


RECENT_TIMINGS = RecentTimings()


class WorkerBusy(RuntimeError):
    """RUNTIME_LOCK was not free within LOCK_TIMEOUT: another job is running and this one was not started."""


class InputValidationError(ValueError):
    """Raised when a PoB2 share code or XML payload fails strict validation."""


def resolve_pob2_commit(pob2_dir: str, env_variable="POB2_COMMIT") -> str:
    """Resolve exact 40-char PathOfBuilding-PoE2 commit SHA."""
    env_sha = os.environ.get(env_variable, "").strip()
    commit_file = os.path.join(pob2_dir, ".pob2_commit")
    if os.path.isfile(commit_file):
        try:
            sha = open(commit_file, "r", encoding="utf-8").read().strip()
            if sha:
                return sha
        except OSError:
            pass
    try:
        out = subprocess.check_output(
            ["git", "-C", pob2_dir, "rev-parse", "HEAD"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
        ).strip()
        if out:
            return out
    except Exception:
        pass
    return env_sha or "unknown"


def decode_pob2_code(code: str) -> str:
    """Strictly decode a PoB2 Base64url/Base64 + zlib share code into validated PoB2 XML."""
    raw = str(code or "").strip()
    if not raw or len(raw) < 16:
        raise InputValidationError("Invalid PoB2 share code: input is empty or too short.")
    # Reject whitespace inside share code or non-Base64 characters
    if not BASE64_RE.match(raw):
        raise InputValidationError("Invalid PoB2 share code: contains illegal non-Base64 characters.")
    std = raw.replace("-", "+").replace("_", "/")
    pad = (-len(std)) % 4
    if pad == 3:
        raise InputValidationError("Invalid PoB2 share code: malformed Base64 length.")
    try:
        compressed = base64.b64decode(std + ("=" * pad), validate=True)
    except Exception as exc:
        raise InputValidationError(f"Invalid PoB2 share code: Base64 decode failed ({exc}).") from exc
    try:
        inflater = zlib.decompressobj()
        xml_bytes = inflater.decompress(compressed, MAX_XML_BYTES)
    except Exception as exc:
        raise InputValidationError(f"Invalid PoB2 share code: zlib decompress failed ({exc}).") from exc
    if not inflater.eof:
        if inflater.unconsumed_tail:
            raise InputValidationError(
                f"Invalid PoB2 share code: decompressed XML exceeds {MAX_XML_BYTES} bytes."
            )
        raise InputValidationError("Invalid PoB2 share code: zlib stream is truncated.")
    if inflater.unconsumed_tail:
        raise InputValidationError(
            f"Invalid PoB2 share code: decompressed XML exceeds {MAX_XML_BYTES} bytes."
        )
    try:
        xml_text = xml_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise InputValidationError(f"Invalid PoB2 share code: UTF-8 decode failed ({exc}).") from exc
    return validate_pob2_xml(xml_text)


def validate_what_if_mods(value) -> list:
    """What-if mods must be a short list of short strings; each costs two full recalcs."""
    if value is None or value == []:
        return []
    if not isinstance(value, list):
        raise ValueError("what_if_mods must be a list of strings")
    if len(value) > MAX_WHAT_IF_MODS:
        raise ValueError(f"what_if_mods accepts at most {MAX_WHAT_IF_MODS} entries")
    mods = []
    for m in value:
        if not isinstance(m, str) or len(m) > MAX_WHAT_IF_MOD_LEN or "\n" in m or "\r" in m:
            raise ValueError(f"Each what_if_mod must be a single-line string of at most {MAX_WHAT_IF_MOD_LEN} characters")
        if m.strip():
            mods.append(m.strip())
    return mods


def validate_pob2_xml(xml_text: str) -> str:
    """Strictly validate that xml_text is well-formed XML with a PathOfBuilding root."""
    text = str(xml_text or "").strip()
    if not text or "<PathOfBuilding" not in text:
        raise InputValidationError("Missing valid PoB2 XML (expected <PathOfBuilding> or <PathOfBuilding2> root).")
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        raise InputValidationError(f"Malformed PoB2 XML: {exc}") from exc
    if root.tag not in ("PathOfBuilding", "PathOfBuilding2"):
        raise InputValidationError(f"Unexpected XML root element '{root.tag}' (expected PathOfBuilding or PathOfBuilding2).")
    return text


def extract_xml_from_payload(payload: dict) -> str:
    """Accept either 'xml' (raw XML) or 'code' (PoB2 share code) with strict validation."""
    if not isinstance(payload, dict):
        raise InputValidationError("Request body must be a JSON object.")
    xml_raw = payload.get("xml")
    code_raw = payload.get("code")
    if xml_raw is not None and str(xml_raw).strip():
        return validate_pob2_xml(str(xml_raw))
    if code_raw is not None and str(code_raw).strip():
        return decode_pob2_code(str(code_raw))
    raise InputValidationError("Provide either a valid PoB2 XML string in 'xml' or a share code in 'code'.")


def encode_pob2_code(xml_text: str) -> str:
    """Compress PoB2 XML with zlib and encode as Base64url, preserving '=' padding intact."""
    compressed = zlib.compress(xml_text.encode("utf-8"), level=9)
    return base64.urlsafe_b64encode(compressed).decode("ascii")


class LuaJitDaemon:
    """Manages a single warm persistent LuaJIT daemon process with lock serialization,
    timeout recovery, and automatic crash restart."""

    def __init__(self, pob2_dir: str, driver_path: str, boot_timeout: int = BOOT_TIMEOUT, calc_timeout: int = CALC_TIMEOUT, on_before_start=None, runtime_lock=None,
                 lock_timeout: int = LOCK_TIMEOUT):
        self.pob2_dir = pob2_dir
        self.driver_path = driver_path
        self.boot_timeout = boot_timeout
        self.calc_timeout = calc_timeout
        self.lock_timeout = lock_timeout
        self.on_before_start = on_before_start
        self.lock = runtime_lock if runtime_lock is not None else threading.RLock()
        self.cache_lock = threading.Lock()
        self.proc = None
        self._buf = bytearray()
        self.restarts = 0
        self.cache_hits = 0
        self.cache_misses = 0
        self.cache = OrderedDict()
        self.calls_since_boot = 0
        self.waiting = 0  # request() calls queued on self.lock; warm_daemon yields to them
        # Per-thread stats of the last request() call, read by the HTTP handler's timing log.
        self._tls = threading.local()

    def reset_request_stats(self):
        self._tls.stats = None

    def last_request_stats(self) -> dict:
        return dict(getattr(self._tls, "stats", None) or {})

    def _stat(self, **kv):
        stats = getattr(self._tls, "stats", None)
        if stats is not None:
            stats.update(kv)

    def boot(self):
        """Start the daemon if it is not running (no job). Used by warm_daemon."""
        with self.lock:
            if not self.is_alive():
                self._start_locked()

    def is_alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def _kill_locked(self):
        self._buf.clear()
        if self.proc is not None:
            for stream in (self.proc.stdin, self.proc.stdout):
                if stream is not None:
                    try:
                        stream.close()
                    except Exception:
                        pass
            try:
                self.proc.kill()
                self.proc.wait(timeout=3)
            except Exception:
                pass
            self.proc = None

    def _read_line_with_timeout(self, timeout_sec: float) -> str:
        deadline = time.monotonic() + timeout_sec
        fd = self.proc.stdout.fileno()
        while True:
            nl = self._buf.find(b"\n")
            if nl != -1:
                line_bytes = bytes(self._buf[: nl + 1])
                del self._buf[: nl + 1]
                return line_bytes.decode("utf-8", errors="replace")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired(cmd="luajit --daemon", timeout=timeout_sec)
            ready, _, _ = select.select([fd], [], [], min(remaining, 0.5))
            if ready:
                chunk = os.read(fd, 65536)
                if not chunk:
                    raise BrokenPipeError("LuaJIT daemon exited unexpectedly (EOF).")
                self._buf.extend(chunk)
            elif self.proc.poll() is not None:
                raise BrokenPipeError(f"LuaJIT daemon crashed with exit code {self.proc.returncode}.")

    def _start_locked(self):
        self._kill_locked()
        self.calls_since_boot = 0
        boot_t0 = time.monotonic()
        if self.on_before_start is not None:
            self.on_before_start()
        src_dir = os.path.join(self.pob2_dir, "src")
        if not os.path.isdir(src_dir):
            raise RuntimeError(f"PoB2 src directory not found: {src_dir}")
        self.proc = subprocess.Popen(
            ["luajit", self.driver_path, "--daemon"],
            cwd=src_dir,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=0,
        )
        deadline = time.monotonic() + self.boot_timeout
        try:
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(cmd="luajit --daemon", timeout=self.boot_timeout)
                line = self._read_line_with_timeout(remaining)
                if "__POB2_READY__" in line:
                    self._stat(boot_ms=int((time.monotonic() - boot_t0) * 1000))
                    return
        except subprocess.TimeoutExpired:
            self._kill_locked()
            raise RuntimeError(f"LuaJIT daemon failed to become ready within {self.boot_timeout}s.") from None
        except BaseException:
            self._kill_locked()
            raise

    def _send_locked(self, req_obj: dict) -> dict:
        if not self.is_alive():
            self._start_locked()
        self._stat(calls_since_boot=self.calls_since_boot)
        self.calls_since_boot += 1
        payload_line = (json.dumps(req_obj, separators=(",", ":")) + "\n").encode("utf-8")
        self.proc.stdin.write(payload_line)
        self.proc.stdin.flush()

        deadline = time.monotonic() + self.calc_timeout
        try:
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(cmd="luajit --daemon", timeout=self.calc_timeout)
                line = self._read_line_with_timeout(remaining)
                if line.startswith("__POB2_RESULT__"):
                    return json.loads(line[len("__POB2_RESULT__"):].strip())
                if line.startswith("__POB2_ERROR__"):
                    raise RuntimeError(line[len("__POB2_ERROR__"):].strip())
        except subprocess.TimeoutExpired:
            # The daemon is still mid-job: its eventual output would be read as the
            # next request's result. Kill it so the next request starts clean.
            self._kill_locked()
            self.restarts += 1
            raise
        except json.JSONDecodeError as exc:
            self._kill_locked()
            self.restarts += 1
            raise RuntimeError(f"LuaJIT daemon returned malformed result: {exc}") from exc

    def request(self, op: str, xml_text: str, extra: dict = None, what_if_mods: list = None, cacheable: bool = True) -> dict:
        extra = extra or {}
        clean_mods = [str(m).strip() for m in (what_if_mods or []) if str(m).strip()]
        cache_material = json.dumps(
            {"op": op, "xml": xml_text, "extra": extra, "mods": clean_mods},
            sort_keys=True,
            separators=(",", ":"),
        )
        cache_key = hashlib.sha256(cache_material.encode("utf-8")).hexdigest()
        self._tls.stats = {"daemon_op": op, "cache_hit": False}

        if cacheable:
            with self.cache_lock:
                if cache_key in self.cache:
                    self.cache.move_to_end(cache_key)
                    self.cache_hits += 1
                    self._stat(cache_hit=True)
                    return self.cache[cache_key]
                self.cache_misses += 1

        lock_t0 = time.monotonic()
        with self.cache_lock:
            self.waiting += 1
        try:
            acquired = self.lock.acquire(timeout=self.lock_timeout)
        finally:
            with self.cache_lock:
                self.waiting -= 1
        if not acquired:
            self._stat(lock_wait_ms=int((time.monotonic() - lock_t0) * 1000))
            raise WorkerBusy(f"Worker busy: another calculation held the engine for over {self.lock_timeout}s.")
        try:
            self._stat(lock_wait_ms=int((time.monotonic() - lock_t0) * 1000))
            if cacheable:
                with self.cache_lock:
                    if cache_key in self.cache:
                        self.cache.move_to_end(cache_key)
                        self.cache_hits += 1
                        self._stat(cache_hit=True)
                        return self.cache[cache_key]

            with tempfile.TemporaryDirectory(prefix="pob2_daemon_") as tmpdir:
                xml_path = os.path.join(tmpdir, "build.xml")
                with open(xml_path, "w", encoding="utf-8") as f:
                    f.write(xml_text)

                req_obj = {"op": op, "xml_path": xml_path}
                req_obj.update(extra)

                if op == "calc":
                    mods_path = os.path.join(tmpdir, "what_if.txt")
                    with open(mods_path, "w", encoding="utf-8") as f:
                        f.write("\n".join(clean_mods))
                    req_obj["what_if_path"] = mods_path
                elif op == "workbench":
                    req_path = os.path.join(tmpdir, "request.json")
                    with open(req_path, "w", encoding="utf-8") as f:
                        json.dump(extra.get("workbench_request") or {}, f, ensure_ascii=False)
                    req_obj = {"op": "workbench", "request_path": req_path}

                last_err = None
                for attempt in range(2):
                    try:
                        result = self._send_locked(req_obj)
                        if cacheable:
                            with self.cache_lock:
                                self.cache[cache_key] = result
                                if len(self.cache) > MAX_CACHE_ENTRIES:
                                    self.cache.popitem(last=False)
                        return result
                    except subprocess.TimeoutExpired:
                        raise
                    except (BrokenPipeError, OSError) as exc:
                        last_err = exc
                        self._kill_locked()
                        self.restarts += 1
                        if attempt == 0:
                            continue
                        raise RuntimeError(f"LuaJIT daemon failed after restart: {exc}") from exc
                raise RuntimeError(f"LuaJIT daemon failed: {last_err}")
        finally:
            self.lock.release()

    def shutdown(self):
        with self.lock:
            self._kill_locked()


POB2_COMMIT = resolve_pob2_commit(POB2_DIR)

RUNTIME_LOCK = threading.RLock()
# One PoB2 pin, one daemon, for every native op (ADR-0001).
DAEMON = LuaJitDaemon(
    POB2_DIR,
    LUA_DRIVER,
    BOOT_TIMEOUT,
    CALC_TIMEOUT,
    runtime_lock=RUNTIME_LOCK,
)


def warm_daemon(daemon=None, xml_path: str = WARMUP_XML_PATH) -> bool:
    """Boot the LuaJIT daemon, then, unless a user request is already queued, run one throwaway
    AutoConfig apply on the bundled sample build.

    Measured at 0.15 CPU on the sample build: daemon boot ~25s, first job ~17s, later jobs 8-12s.
    On Render free the page's /health ping usually wakes the instance well before the user's first
    apply, so both costs are paid here instead (first apply 43s -> ~10s). A request that arrives
    during boot would have paid the boot anyway; the throwaway job is skipped so it is not delayed
    further. The job uses the op and options the UI sends, so it also warms the autoconfig engine
    and group extraction. Never raises: failure is logged and the first user request boots the
    daemon as before."""
    daemon = daemon or DAEMON
    t0 = time.monotonic()
    set_warmup_state(state="booting", ms=None, boot_ms=None)
    try:
        with open(xml_path, "r", encoding="utf-8") as f:
            xml_text = validate_pob2_xml(f.read())
        daemon.boot()
        boot_ms = int((time.monotonic() - t0) * 1000)
        if daemon.waiting or DAEMON.waiting:
            set_warmup_state(state="skipped", ms=boot_ms, boot_ms=boot_ms)
            print(f"[warmup] booted ms={boot_ms}; job skipped, a request is queued", flush=True)
            return True
        set_warmup_state(state="running", boot_ms=boot_ms)
        daemon.request("autoconfig_apply", xml_text, extra={
            "profile": "sustained_boss",
            "locks": {},
            "overrides": {},
            "apply_all_profiles": False,
        })
    except Exception as exc:  # noqa: BLE001 - a failed warmup must never take the worker down
        ms = int((time.monotonic() - t0) * 1000)
        set_warmup_state(state="failed", ms=ms)
        print(f"[warmup] failed after {ms}ms: {type(exc).__name__}: {exc}", flush=True)
        return False
    ms = int((time.monotonic() - t0) * 1000)
    set_warmup_state(state="ok", ms=ms)
    print(f"[warmup] ok ms={ms} boot_ms={boot_ms}", flush=True)
    return True


def run_pob2_luajit(xml_text: str, what_if_mods: list, options=None) -> dict:
    """Entry point for /api/calc: what-if mods, flasks-off, and an optional validated scenario `overrides` map."""
    options = options or {}
    extra = {}
    if options.get("include_flasks_off"):
        extra["include_flasks_off"] = True
    if options.get("include_groups") is False:
        extra["include_groups"] = False
    if options.get("overrides"):
        extra["overrides"] = options["overrides"]
    return DAEMON.request("calc", xml_text, extra=extra, what_if_mods=what_if_mods)


def run_workbench(workbench: dict) -> dict:
    revision, directory, target_daemon = POB2_COMMIT, POB2_DIR, DAEMON
    cache_input = (1, revision, workbench)
    cache_key = hashlib.sha256(
        json.dumps(cache_input, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()

    cacheable = workbench["operation"] not in ("apply", "verify", "advisor_export")
    if cacheable:
        with target_daemon.cache_lock:
            if cache_key in target_daemon.cache:
                target_daemon.cache.move_to_end(cache_key)
                target_daemon.cache_hits += 1
                return target_daemon.cache[cache_key]
            target_daemon.cache_misses += 1

    # Run verify in a fresh one-shot process to guarantee clean reimport verification;
    # keep all interactive workbench operations warm on the persistent LuaJIT daemon.
    if workbench["operation"] == "verify":
        with target_daemon.lock:
            target_daemon.shutdown()
            with tempfile.TemporaryDirectory(prefix="pob2_calc_") as tmpdir:
                request_path = os.path.join(tmpdir, "request.json")
                with open(request_path, "w", encoding="utf-8") as f:
                    json.dump(workbench, f, ensure_ascii=False)
                src_dir = os.path.join(directory, "src")
                env = {**os.environ, "POB2_REQUEST_PATH": request_path}
                proc = subprocess.run(
                    ["luajit", LUA_DRIVER],
                    cwd=src_dir,
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=CALC_TIMEOUT,
                )
                if proc.returncode != 0:
                    print(f"LuaJIT calculation exited with code {proc.returncode}.", flush=True)
                    raise RuntimeError("PoB could not complete this calculation. Check build compatibility and retry.")
                marker = "\n__POB2_JSON_START__\n"
                _, separator, result_text = ("\n" + proc.stdout).rpartition(marker)
                if not separator:
                    raise RuntimeError("Worker did not emit JSON payload marker.")
                try:
                    result = json.loads(result_text)
                except json.JSONDecodeError as exc:
                    raise RuntimeError("Worker emitted an invalid calculation response.") from exc
    else:
        result = target_daemon.request(
            "workbench",
            workbench["xml"],
            extra={"workbench_request": workbench, "revision": revision},
            cacheable=False,
        )

    result["engine"] = "native-luajit"
    result["pob_commit"] = revision
    result["contract_version"] = 1
    if workbench["operation"].startswith("advisor"):
        result["build_id"] = hashlib.sha256(workbench["xml"].encode("utf-8")).hexdigest()
    if cacheable and result.get("status") != "partial":
        with target_daemon.cache_lock:
            target_daemon.cache[cache_key] = result
            if len(target_daemon.cache) > MAX_CACHE_ENTRIES:
                target_daemon.cache.popitem(last=False)
    return result


MAX_OVERRIDES = 64
OVERRIDE_KEY_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,63}$")


def validate_overrides(value) -> dict:
    """Shape check for the flat scenario map {configVar: value} on /api/calc. The Lua engine checks each key
    against PoB's ConfigOptions and each value against the option's type (INVALID_CONFIG -> 400)."""
    if value is None:
        return {}
    if not isinstance(value, dict) or len(value) > MAX_OVERRIDES:
        raise ValueError(f"overrides must be an object of at most {MAX_OVERRIDES} configuration keys")
    for k, v in value.items():
        if not isinstance(k, str) or not OVERRIDE_KEY_RE.match(k):
            raise ValueError(f"Invalid configuration key: {k!r}")
        if type(v) not in (bool, int, float, str) or len(str(v)) > 128:
            raise ValueError(f"Invalid value for configuration key {k}")
    return dict(value)


def is_invalid_config(exc: Exception) -> bool:
    return isinstance(exc, RuntimeError) and "INVALID_CONFIG:" in str(exc)


def invalid_config_message(exc: Exception) -> str:
    return str(exc)[str(exc).index("INVALID_CONFIG:"):]


def format_lua_timings(timings: dict) -> str:
    """Flatten timings_ms for the [timing] line: nested phases print as parent.child:ms."""
    parts = []
    for key, value in sorted(timings.items()):
        if isinstance(value, dict):
            parts.extend(f"{key}.{k}:{v}" for k, v in sorted(value.items()))
        else:
            parts.append(f"{key}:{value}")
    return ",".join(parts)

class WorkerHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # Structured minimal server logs
        print(f"[worker] {self.address_string()} - {format % args}", flush=True)

    def log_request(self, code="-", size="-"):
        # Render's health checker polls /health every few seconds; logging each 2xx buried the [timing] lines.
        # Failed health checks and every other request are still logged.
        try:
            status = int(getattr(code, "value", code))
        except (TypeError, ValueError):
            status = 0
        path = (self.path or "").split("?", 1)[0].rstrip("/")
        if self.command in ("GET", "HEAD") and path == "/health" and 200 <= status < 300:
            return
        super().log_request(code, size)

    def _send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", ALLOWED_ORIGIN)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")

    def _send_json(self, status: int, payload: dict, extra_headers: dict = None):
        self._resp_status = status
        groups = payload.get("groups") if isinstance(payload, dict) else None
        self._resp_groups = len(groups) if isinstance(groups, list) else None
        timings = payload.get("timings_ms") if isinstance(payload, dict) else None
        self._resp_lua_timings = timings if isinstance(timings, dict) else None
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        for name, value in (extra_headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _check_auth(self) -> bool:
        if not API_TOKEN:
            return True
        return self.headers.get("Authorization", "") == f"Bearer {API_TOKEN}"

    def _read_json_body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise InputValidationError("Invalid Content-Length header.")
        if length <= 0 or length > MAX_BODY_BYTES:
            raise ValueError(f"PAYLOAD_TOO_LARGE:{length}")
        raw = self.rfile.read(length).decode("utf-8")
        try:
            return json.loads(raw)
        except Exception as exc:
            raise InputValidationError(f"Invalid JSON body: {exc}") from exc

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_HEAD(self):
        if self._serve_preview(self.path.partition("?")[0]):
            return
        self.send_response(200)
        self._send_cors_headers()
        self.end_headers()

    def _serve_preview(self, path):
        if not PREVIEW_SITE_DIR:
            return False
        if path == "/":
            path = "/index.html"
        if not PREVIEW_ASSET.fullmatch(path):
            return False
        root = Path(PREVIEW_SITE_DIR).resolve()
        asset = (root / path[1:]).resolve()
        if not asset.is_relative_to(root) or not asset.is_file():
            return False
        if path == "/js/aws-endpoint.js":
            content = b"window.POB2_HOSTED_AWS_ENDPOINT = window.location.origin;\n"
        else:
            content = asset.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(asset.name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(content)
        return True

    def do_GET(self):
        if self._serve_preview(self.path.partition("?")[0]):
            return
        path = self.path.split("?", 1)[0].rstrip("/")
        if LAMBDA_MODE and path == "/readyz":
            # Lambda starts Lua on the first calculation. The request waits for the
            # daemon's boot handshake under RUNTIME_LOCK with bounded timeouts.
            ready = bool(shutil.which("luajit") and os.path.isfile(LUA_DRIVER)
                         and POB2_COMMIT != "unknown"
                         and os.path.isfile(os.path.join(POB2_DIR, "src", "HeadlessWrapper.lua"))
                         and os.access(tempfile.gettempdir(), os.W_OK))
            self._send_json(200 if ready else 503, {"status": "ok" if ready else "unavailable"})
            return
        if path == "/health":
            self._send_json(200, {
                "status": "ok",
                "engine": "PathOfBuilding-PoE2",
                "pob2_commit": POB2_COMMIT,
                "pob2_commit_short": POB2_COMMIT[:7] if POB2_COMMIT != "unknown" else "unknown",
                "pob2_src_present": os.path.isdir(os.path.join(POB2_DIR, "src")),
                "daemon_alive": DAEMON.is_alive(),
                "daemon_restarts": DAEMON.restarts,
                "cached_builds": len(DAEMON.cache),
                "cache_hits": DAEMON.cache_hits,
                "cache_misses": DAEMON.cache_misses,
                "uptime_sec": int(time.monotonic() - SERVER_START_TIME),
                # Boot warmup progress and recent POST wall-time medians (ms), for the page's phase and wait copy.
                "warmup": warmup_snapshot(),
                "recent": RECENT_TIMINGS.summary(),
                # Seconds. A client's request timeout should exceed lock + boot + calc, or it gives up on a job the
                # worker is still running (see js/live-engine.js requestTimeoutFor).
                "timeouts": {"lock": LOCK_TIMEOUT, "boot": BOOT_TIMEOUT, "calc": CALC_TIMEOUT},
                "workbench_operations": OPERATIONS,
                "autoconfig_endpoints": [
                    "/autoconfig/inspect",
                    "/autoconfig/plan",
                    "/autoconfig/apply",
                    "/autoconfig/compare",
                    "/autoconfig/export",
                ],
            })
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        path = self.path.split("?", 1)[0].rstrip("/")
        valid_paths = {
            "/api/workbench",
            "/api/calc",
            "/autoconfig/inspect",
            "/autoconfig/plan",
            "/autoconfig/apply",
            "/autoconfig/compare",
            "/autoconfig/export",
        }
        if path not in valid_paths:
            self._send_json(404, {"error": "Not found"})
            return
        if not self._check_auth():
            self._send_json(401, {"error": "Unauthorized"})
            return

        t0 = time.monotonic()
        self._timing_xml_bytes = None
        self._resp_status = None
        self._resp_groups = None
        self._resp_lua_timings = None
        DAEMON.reset_request_stats()
        try:
            self._handle_post(path)
        finally:
            self._log_timing(path, t0)

    def _log_timing(self, path: str, t0: float):
        """One line per POST so prod 504s can be diagnosed from logs: wall time, how long the job
        queued on RUNTIME_LOCK, and whether the daemon was cold (booted for, or first job since boot)."""
        stats = DAEMON.last_request_stats()
        if not stats:
            state = "-"
        elif stats.get("cache_hit"):
            state = "cache"
        elif "boot_ms" in stats or stats.get("calls_since_boot") == 0:
            state = "cold"
        else:
            state = "warm"
        fields = {
            "path": path,
            "op": stats.get("daemon_op", "-"),
            "status": self._resp_status or "-",
            "ms": int((time.monotonic() - t0) * 1000),
            "lock_wait_ms": stats.get("lock_wait_ms", 0),
            "boot_ms": stats.get("boot_ms", 0),
            "state": state,
            "calls_since_boot": stats.get("calls_since_boot", "-"),
            "xml_bytes": self._timing_xml_bytes if self._timing_xml_bytes is not None else "-",
            "groups": self._resp_groups if self._resp_groups is not None else "-",
        }
        # Per-phase Lua CPU ms (apply only). A cache hit returns the stored result's timings, so skip them there.
        if self._resp_lua_timings and state != "cache":
            fields["lua_ms"] = format_lua_timings(self._resp_lua_timings)
        RECENT_TIMINGS.record(path, fields["ms"], state, self._resp_status)
        print("[timing] " + " ".join(f"{k}={v}" for k, v in fields.items()), flush=True)

    def _handle_post(self, path: str):
        try:
            payload = self._read_json_body()
        except InputValidationError as exc:
            self._send_json(400, {"error": str(exc)})
            return
        except ValueError as exc:
            if str(exc).startswith("PAYLOAD_TOO_LARGE:"):
                self._send_json(413, {"error": f"Payload size must be between 1 and {MAX_BODY_BYTES} bytes."})
                return
            self._send_json(400, {"error": str(exc)})
            return

        try:
            xml_text = extract_xml_from_payload(payload)
        except InputValidationError as exc:
            self._send_json(400, {"error": str(exc)})
            return
        self._timing_xml_bytes = len(xml_text.encode("utf-8"))

        try:
            if path == "/api/workbench":
                try:
                    request = validate_workbench(payload)
                except ValueError as exc:
                    self._send_json(400, {"error": str(exc)})
                    return
                self._send_json(200, run_workbench(request))
                return

            if path == "/api/calc":
                try:
                    what_if_mods = validate_what_if_mods(payload.get("what_if_mods"))
                    overrides = validate_overrides(payload.get("overrides"))
                except ValueError as exc:
                    self._send_json(400, {"error": str(exc)})
                    return
                options = {}
                if payload.get("include_flasks_off"):
                    options["include_flasks_off"] = True
                if payload.get("include_groups") is False:
                    options["include_groups"] = False
                if overrides:
                    options["overrides"] = overrides
                result = run_pob2_luajit(xml_text, what_if_mods, options)
                # Go deeper's "Lua · <rev>" label (outline §4).
                self._send_json(200, {**result, "pob2_commit": POB2_COMMIT})
                return

            locks = payload.get("locks") if isinstance(payload.get("locks"), dict) else {}
            overrides = payload.get("overrides") if isinstance(payload.get("overrides"), dict) else {}

            if path == "/autoconfig/inspect":
                result = DAEMON.request("autoconfig_inspect", xml_text)
                self._send_json(200, result)
            elif path == "/autoconfig/plan":
                result = DAEMON.request("autoconfig_plan", xml_text, extra={"locks": locks, "overrides": overrides})
                self._send_json(200, result)
            elif path == "/autoconfig/apply":
                extra = {
                    "profile": str(payload.get("profile") or "sustained_boss"),
                    "locks": locks,
                    "overrides": overrides,
                    "apply_all_profiles": bool(payload.get("apply_all_profiles", True)),
                }
                result = DAEMON.request("autoconfig_apply", xml_text, extra=extra)
                self._send_json(200, result)
            elif path == "/autoconfig/compare":
                extra = {
                    "profile": str(payload.get("profile") or "sustained_boss"),
                    "locks": locks,
                    "overrides": overrides,
                }
                result = DAEMON.request("autoconfig_compare", xml_text, extra=extra)
                self._send_json(200, result)
            elif path == "/autoconfig/export":
                extra = {
                    "active_profile": str(payload.get("active_profile") or "sustained_boss"),
                    "locks": locks,
                    "overrides": overrides,
                }
                result = DAEMON.request("autoconfig_export", xml_text, extra=extra)
                exported_xml = result.get("xml", "")
                result["share_code"] = encode_pob2_code(exported_xml)
                self._send_json(200, result)
        except subprocess.TimeoutExpired:
            self._send_json(504, {"error": f"PoB2 calculation timed out after {CALC_TIMEOUT}s."})
        except WorkerBusy as exc:
            self._send_json(503, {"error": str(exc) + " Retry in a few seconds."}, extra_headers={"Retry-After": "10"})
        except Exception as exc:
            if is_invalid_config(exc):
                self._send_json(400, {"error": invalid_config_message(exc)})
                return
            self._send_json(500, {"error": str(exc)})


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", PORT), WorkerHandler)

    def _handle_shutdown(signum, _frame):
        print(f"[worker] Received signal {signum}, shutting down cleanly...", flush=True)
        threading.Thread(target=server.shutdown, daemon=True).start()

    for _sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(_sig, _handle_shutdown)
        except Exception:
            pass

    print(f"PoB2 Live Engine & AutoConfig Worker listening on 0.0.0.0:{PORT} (commit {POB2_COMMIT[:7]})", flush=True)
    if WARMUP:
        # Start after the socket is bound so Render's port scan and /health answer immediately; a user
        # request that lands mid-warmup queues on RUNTIME_LOCK, and its own timeout starts after.
        threading.Thread(target=warm_daemon, name="warmup", daemon=True).start()
    try:
        server.serve_forever()
    finally:
        server.server_close()
        DAEMON.shutdown()
