#!/usr/bin/env python3
"""Self-contained offline unit tests for worker/server.py and worker/workbench_request.py."""

import json
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import server
import workbench_request


SAMPLE_XML = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<PathOfBuilding2><Build level="92" className="Monk"/><Skills/><Items/><Config/></PathOfBuilding2>'
)


class TestEncodingAndValidation(unittest.TestCase):
    def test_encode_decode_roundtrip_preserves_xml(self):
        code = server.encode_pob2_code(SAMPLE_XML)
        decoded = server.decode_pob2_code(code)
        self.assertEqual(decoded, SAMPLE_XML)

    def test_decode_rejects_short_or_illegal_code(self):
        with self.assertRaises(server.InputValidationError):
            server.decode_pob2_code("abc")
        with self.assertRaises(server.InputValidationError):
            server.decode_pob2_code("not valid base64 with spaces!!")

    def test_validate_xml_rejects_wrong_root(self):
        with self.assertRaises(server.InputValidationError):
            server.validate_pob2_xml("<NotPoB/>")
        with self.assertRaises(server.InputValidationError):
            server.validate_pob2_xml("<PathOfBuilding2><Unclosed>")

    def test_extract_xml_from_payload_accepts_xml_or_code(self):
        code = server.encode_pob2_code(SAMPLE_XML)
        self.assertEqual(server.extract_xml_from_payload({"xml": SAMPLE_XML}), SAMPLE_XML)
        self.assertEqual(server.extract_xml_from_payload({"code": code}), SAMPLE_XML)
        with self.assertRaises(server.InputValidationError):
            server.extract_xml_from_payload({})


class TestWorkbenchRequestValidation(unittest.TestCase):
    def test_valid_review_and_compare_requests(self):
        req = {
            "xml": SAMPLE_XML,
            "operation": "review",
            "scope": {"1": True, "15": False},
            "manual": {"boss": {"enemyIsBoss": "Pinnacle", "conditionCritRecently": True}},
        }
        self.assertEqual(workbench_request.validate(req)["operation"], "review")

        compare_req = {
            "xml": SAMPLE_XML,
            "operation": "compare",
            "profiles": {
                "mapping": {"enemyIsBoss": "None"},
                "boss": {"enemyIsBoss": "Pinnacle"},
            },
            "candidates": [
                {"kind": "gear", "slot": "Helmet", "target": True},
                {"kind": "gear", "slot": "Helmet", "raw": "Rarity: RARE\nTest Helm"},
            ],
        }
        self.assertEqual(workbench_request.validate(compare_req)["operation"], "compare")

    def test_rejects_invalid_operation_or_mixed_slots(self):
        with self.assertRaises(ValueError):
            workbench_request.validate({"xml": SAMPLE_XML, "operation": "unknown_op"})
        with self.assertRaises(ValueError):
            workbench_request.validate({
                "xml": SAMPLE_XML,
                "operation": "compare",
                "profiles": {"mapping": {}, "boss": {}},
                "candidates": [
                    {"kind": "gear", "slot": "Helmet", "target": True},
                    {"kind": "gear", "slot": "Ring 1", "target": True},
                ],
            })


class TestOverridesValidation(unittest.TestCase):
    def test_shape_validation(self):
        self.assertEqual(server.validate_overrides(None), {})
        ok = {"enemyIsBoss": "Pinnacle", "enemyLevel": 83, "conditionOnConsecratedGround": True, "x_1": 1.5}
        self.assertEqual(server.validate_overrides(ok), ok)
        for bad in ([("enemyLevel", 83)], "enemyLevel=83", {"bad key": 1}, {"1st": 1}, {"enemyLevel": [83]},
                    {"enemyLevel": None}, {"enemyIsBoss": "x" * 129}, {f"k{i}": 1 for i in range(65)}):
            with self.assertRaises(ValueError, msg=bad):
                server.validate_overrides(bad)

    def test_calc_forwards_overrides_and_maps_invalid_config_to_400(self):
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.WorkerHandler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{httpd.server_address[1]}"

        def post(path, body):
            req = urllib.request.Request(url + path, data=json.dumps(body).encode(),
                                         headers={"Content-Type": "application/json"}, method="POST")
            try:
                with urllib.request.urlopen(req, timeout=5) as resp:
                    return resp.status, json.loads(resp.read())
            except urllib.error.HTTPError as exc:
                return exc.code, json.loads(exc.read())

        try:
            with mock.patch.object(server.DAEMON, "request", return_value={"groups": []}) as req:
                self.assertEqual(post("/api/calc", {"xml": SAMPLE_XML, "overrides": {"enemyLevel": 80}})[0], 200)
                self.assertEqual(req.call_args.kwargs["extra"], {"overrides": {"enemyLevel": 80}})
                status, _ = post("/api/calc", {"xml": SAMPLE_XML, "overrides": {"bad key": 1}})
                self.assertEqual(status, 400)
            err = RuntimeError("[string] INVALID_CONFIG: Unknown configuration key: notAKey")
            with mock.patch.object(server.DAEMON, "request", side_effect=err):
                for path, body in (("/api/calc", {"overrides": {"notAKey": 1}}),
                                   ("/autoconfig/plan", {"overrides": {"*": {"notAKey": 1}}})):
                    status, data = post(path, {"xml": SAMPLE_XML, **body})
                    self.assertEqual(status, 400, path)
                    self.assertEqual(data["error"], "INVALID_CONFIG: Unknown configuration key: notAKey")
            with mock.patch.object(server.DAEMON, "request", side_effect=RuntimeError("boom")):
                self.assertEqual(post("/api/calc", {"xml": SAMPLE_XML})[0], 500)
        finally:
            httpd.shutdown()
            httpd.server_close()


class TestDaemonLockingAndCache(unittest.TestCase):
    def test_shared_rlock_prevents_deadlock_between_two_daemons(self):
        shared_lock = threading.RLock()
        events = []

        d1 = None
        d2 = None
        d1 = server.LuaJitDaemon("/tmp/d1", "/tmp/driver.lua", on_before_start=lambda: d2.shutdown(), runtime_lock=shared_lock)
        d2 = server.LuaJitDaemon("/tmp/d2", "/tmp/driver.lua", on_before_start=lambda: d1.shutdown(), runtime_lock=shared_lock)

        def fake_send_factory(daemon, label):
            def _send(req_obj):
                if daemon.on_before_start:
                    daemon.on_before_start()
                time.sleep(0.01)
                events.append(label)
                return {"ok": True, "label": label}
            return _send

        d1._send_locked = fake_send_factory(d1, "d1")
        d2._send_locked = fake_send_factory(d2, "d2")

        errors = []
        def worker(daemon, idx):
            try:
                res = daemon.request("calc", SAMPLE_XML, extra={"i": idx})
                self.assertTrue(res["ok"])
            except Exception as exc:
                errors.append(exc)

        threads = [
            threading.Thread(target=worker, args=(d1 if i % 2 == 0 else d2, i))
            for i in range(12)
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=5)
            self.assertFalse(t.is_alive(), "Deadlock detected between DAEMON and WORKBENCH_DAEMON")
        self.assertEqual(errors, [])
        self.assertEqual(len(events), 12)

    def test_cache_hit_and_miss_counters(self):
        d = server.LuaJitDaemon("/tmp/d", "/tmp/driver.lua")
        calls = {"n": 0}
        def fake_send(req_obj):
            calls["n"] += 1
            return {"groups": [], "defences_live": {"TotalEHP": 1000}}
        d._send_locked = fake_send

        r1 = d.request("calc", SAMPLE_XML)
        r2 = d.request("calc", SAMPLE_XML)
        self.assertEqual(r1, r2)
        self.assertEqual(calls["n"], 1)
        self.assertEqual(d.cache_misses, 1)
        self.assertEqual(d.cache_hits, 1)


FAKE_DAEMON = r"""
import json, sys, time
print("__POB2_READY__", flush=True)
for line in sys.stdin:
    req = json.loads(line)
    if req.get("tag") == "slow":
        time.sleep(float(req.get("sleep", 3)))
    print("__POB2_RESULT__" + json.dumps({"tag": req.get("tag")}), flush=True)
"""


class TestDaemonTimeoutRecovery(unittest.TestCase):
    """A timed-out request must not leave its late result for the next request to read."""

    def setUp(self):
        import tempfile
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        (root / "src").mkdir()
        self.script = root / "fake_daemon.py"
        self.script.write_text(FAKE_DAEMON)
        real_popen = server.subprocess.Popen
        script = str(self.script)

        def popen(argv, **kw):
            return real_popen([sys.executable, script], **kw)

        self.patcher = mock.patch.object(server.subprocess, "Popen", side_effect=popen)
        self.patcher.start()
        self.daemon = server.LuaJitDaemon(str(root), "driver.lua", boot_timeout=5, calc_timeout=1)

    def tearDown(self):
        self.daemon.shutdown()
        self.patcher.stop()
        self.tmp.cleanup()

    def test_timeout_kills_daemon_and_next_request_gets_its_own_result(self):
        with self.assertRaises(server.subprocess.TimeoutExpired):
            self.daemon.request("calc", SAMPLE_XML, extra={"tag": "slow", "sleep": 2}, cacheable=False)
        self.assertEqual(self.daemon.restarts, 1)
        self.assertFalse(self.daemon.is_alive())
        time.sleep(1.5)  # long enough for a surviving daemon to emit the stale "slow" line
        res = self.daemon.request("calc", SAMPLE_XML, extra={"tag": "fast"}, cacheable=False)
        self.assertEqual(res, {"tag": "fast"})

    def test_request_stats_mark_first_job_after_boot_as_cold(self):
        self.daemon.request("calc", SAMPLE_XML, extra={"tag": "a"}, cacheable=False)
        first = self.daemon.last_request_stats()
        self.assertEqual(first["daemon_op"], "calc")
        self.assertEqual(first["calls_since_boot"], 0)
        self.assertIn("boot_ms", first)
        self.assertIn("lock_wait_ms", first)
        self.daemon.request("calc", SAMPLE_XML, extra={"tag": "b"}, cacheable=False)
        second = self.daemon.last_request_stats()
        self.assertEqual(second["calls_since_boot"], 1)
        self.assertNotIn("boot_ms", second)
        # A restart resets the counter: the next job is cold again.
        self.daemon.shutdown()
        self.daemon.request("calc", SAMPLE_XML, extra={"tag": "c"}, cacheable=False)
        self.assertEqual(self.daemon.last_request_stats()["calls_since_boot"], 0)

    def test_warm_daemon_boots_and_runs_one_job(self):
        self.assertFalse(self.daemon.is_alive())
        self.assertTrue(server.warm_daemon(self.daemon))
        self.assertTrue(self.daemon.is_alive())
        self.assertEqual(self.daemon.calls_since_boot, 1)

    def test_lock_timeout_refuses_instead_of_queueing_forever(self):
        self.daemon.lock_timeout = 0.2
        held, release = threading.Event(), threading.Event()

        def hold():
            with self.daemon.lock:
                held.set()
                release.wait(5)

        t = threading.Thread(target=hold)
        t.start()
        held.wait(5)
        try:
            with self.assertRaises(server.WorkerBusy):
                self.daemon.request("calc", SAMPLE_XML, extra={"tag": "q"}, cacheable=False)
            self.assertEqual(self.daemon.waiting, 0)
            self.assertGreaterEqual(self.daemon.last_request_stats()["lock_wait_ms"], 150)
            self.assertFalse(self.daemon.is_alive())  # the refused job never reached the daemon
        finally:
            release.set()
            t.join(5)
        # The lock was never taken by the refused call, so the next request runs normally.
        self.assertEqual(self.daemon.request("calc", SAMPLE_XML, extra={"tag": "ok"}, cacheable=False), {"tag": "ok"})

    def test_boot_timeout_raises_and_kills(self):
        self.script.write_text("import time\ntime.sleep(30)\n")
        self.daemon.boot_timeout = 1
        with self.assertRaises(RuntimeError):
            self.daemon.request("calc", SAMPLE_XML, extra={"tag": "x"}, cacheable=False)
        self.assertIsNone(self.daemon.proc)


class TestWarmup(unittest.TestCase):
    def test_warmup_sends_the_same_apply_the_ui_sends(self):
        d = server.LuaJitDaemon("/tmp/d", "/tmp/driver.lua")
        sent = []
        d.boot = lambda: None
        d._send_locked = lambda req_obj: sent.append(req_obj) or {"groups": []}
        self.assertTrue(server.warm_daemon(d))
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["op"], "autoconfig_apply")
        self.assertEqual(sent[0]["profile"], "sustained_boss")
        self.assertIs(sent[0]["apply_all_profiles"], False)

    def test_warmup_skips_job_when_a_request_is_queued(self):
        d = server.LuaJitDaemon("/tmp/d", "/tmp/driver.lua")
        sent = []
        d.boot = lambda: setattr(d, "waiting", 1)  # a user request queues while the daemon boots
        d._send_locked = lambda req_obj: sent.append(req_obj) or {"groups": []}
        self.assertTrue(server.warm_daemon(d))
        self.assertEqual(sent, [])

    def test_waiting_counts_requests_queued_on_the_lock(self):
        d = server.LuaJitDaemon("/tmp/d", "/tmp/driver.lua")
        d._send_locked = lambda req_obj: {"groups": []}
        d.lock.acquire()
        t = threading.Thread(target=d.request, args=("calc", SAMPLE_XML), kwargs={"cacheable": False})
        t.start()
        deadline = time.monotonic() + 2
        while d.waiting == 0 and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertEqual(d.waiting, 1)
        d.lock.release()
        t.join(timeout=2)
        self.assertEqual(d.waiting, 0)

    def test_warmup_failure_is_swallowed(self):
        d = server.LuaJitDaemon("/tmp/d", "/tmp/driver.lua")
        def boom(_req):
            raise RuntimeError("daemon would not boot")
        d.boot = lambda: None
        d._send_locked = boom
        self.assertFalse(server.warm_daemon(d))
        self.assertFalse(server.warm_daemon(d, xml_path="/nonexistent/warmup.xml"))

    def test_warmup_reports_its_state_for_health(self):
        d = server.LuaJitDaemon("/tmp/d", "/tmp/driver.lua")
        seen = []
        d.boot = lambda: seen.append(server.warmup_snapshot()["state"])
        d._send_locked = lambda req_obj: seen.append(server.warmup_snapshot()["state"]) or {"groups": []}
        self.assertTrue(server.warm_daemon(d))
        self.assertEqual(seen, ["booting", "running"])
        snap = server.warmup_snapshot()
        self.assertEqual(snap["state"], "ok")
        self.assertIsInstance(snap["ms"], int)
        self.assertIsInstance(snap["boot_ms"], int)

        d.boot = lambda: setattr(d, "waiting", 1)
        self.assertTrue(server.warm_daemon(d))
        self.assertEqual(server.warmup_snapshot()["state"], "skipped")

        self.assertFalse(server.warm_daemon(d, xml_path="/nonexistent/warmup.xml"))
        self.assertEqual(server.warmup_snapshot()["state"], "failed")

    def test_warmup_fixture_matches_frontend_sample(self):
        """worker/ is the Docker build context, so the sample is copied in; keep the copy in sync."""
        import re
        js = Path(__file__).resolve().parent.parent / "js" / "sample-build.js"
        if not js.is_file():
            self.skipTest("js/sample-build.js not present (running outside the repo checkout)")
        sample = re.search(r"const SAMPLE_XML = `([\s\S]*?)`;", js.read_text(encoding="utf-8")).group(1)
        self.assertEqual(Path(server.WARMUP_XML_PATH).read_text(encoding="utf-8"), sample)
        server.validate_pob2_xml(sample)


class TestInputLimits(unittest.TestCase):
    def test_decode_rejects_zip_bomb(self):
        import base64, zlib
        bomb = zlib.compress(b"<PathOfBuilding2>" + b" " * (server.MAX_XML_BYTES + 10), 9)
        code = base64.urlsafe_b64encode(bomb).decode().rstrip("=")
        with self.assertRaisesRegex(server.InputValidationError, "exceeds"):
            server.decode_pob2_code(code)

    def test_decode_rejects_truncated_stream(self):
        import base64, zlib
        data = zlib.compress(SAMPLE_XML.encode() * 4)[:-6]
        code = base64.urlsafe_b64encode(data).decode().rstrip("=")
        with self.assertRaises(server.InputValidationError):
            server.decode_pob2_code(code)

    def test_what_if_mods_validation(self):
        self.assertEqual(server.validate_what_if_mods(None), [])
        self.assertEqual(server.validate_what_if_mods([" +10% x ", ""]), ["+10% x"])
        for bad in ("+10% to Fire Resistance", ["x"] * (server.MAX_WHAT_IF_MODS + 1),
                    ["x" * (server.MAX_WHAT_IF_MOD_LEN + 1)], [1], ["a\nb"], {"a": 1}):
            with self.assertRaises(ValueError):
                server.validate_what_if_mods(bad)


class TestRecentTimings(unittest.TestCase):
    def test_medians_split_cold_and_warm_and_skip_failures(self):
        r = server.RecentTimings(size=4)
        self.assertEqual(r.summary(), {"n": 0, "warm_ms_median": None, "cold_ms_median": None})
        r.record("/api/calc", 40000, "cold", 200)
        r.record("/api/calc", 2000, "warm", 200)
        r.record("/api/calc", 4000, "cache", 200)
        r.record("/api/calc", 90000, "cold", 504)   # failed: not a timing the page should promise
        r.record("/api/calc", 10, "-", 400)         # rejected before the daemon: no state
        self.assertEqual(r.summary(), {"n": 3, "warm_ms_median": 3000, "cold_ms_median": 40000})
        for ms in (1000, 1000, 1000, 1000):          # the window keeps only the last `size` runs
            r.record("/api/calc", ms, "warm", 200)
        self.assertEqual(r.summary(), {"n": 4, "warm_ms_median": 1000, "cold_ms_median": None})


class TestHttpEndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.WorkerHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def _url(self, path):
        return f"http://127.0.0.1:{self.port}{path}"

    def test_private_preview_serves_browser_advisor_and_same_origin_config(self):
        site = Path(__file__).resolve().parent.parent
        with mock.patch.object(server, "PREVIEW_SITE_DIR", str(site)):
            with urllib.request.urlopen(self._url("/js/aws-endpoint.js"), timeout=5) as response:
                self.assertIn(b"window.location.origin", response.read())
            with urllib.request.urlopen(self._url("/worker/workbench.lua?v=advisor1"), timeout=5) as response:
                self.assertEqual(response.read(), (site / "worker/workbench.lua").read_bytes())
            with self.assertRaises(urllib.error.HTTPError) as private_file:
                urllib.request.urlopen(self._url("/worker/server.py"), timeout=5)
            self.assertEqual(private_file.exception.code, 404)

        with mock.patch.object(server, "PREVIEW_SITE_DIR", None):
            with self.assertRaises(urllib.error.HTTPError) as api_only:
                urllib.request.urlopen(self._url("/js/aws-endpoint.js"), timeout=5)
            self.assertEqual(api_only.exception.code, 404)

    def test_health_endpoint_telemetry(self):
        with urllib.request.urlopen(self._url("/health"), timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            data = json.loads(resp.read().decode("utf-8"))
        self.assertEqual(data["status"], "ok")
        self.assertIn("cache_hits", data)
        self.assertIn("cache_misses", data)
        self.assertIn("uptime_sec", data)
        # One pin, one daemon (ADR-0001): no second workbench tree is reported.
        self.assertEqual(data["pob2_commit"], server.POB2_COMMIT)
        self.assertFalse([k for k in data if k.startswith("workbench_daemon") or k == "workbench_pob2_commit"])
        self.assertEqual(data["timeouts"], {"lock": server.LOCK_TIMEOUT, "boot": server.BOOT_TIMEOUT,
                                            "calc": server.CALC_TIMEOUT})
        self.assertIn(data["warmup"]["state"], ("disabled", "pending", "booting", "running", "ok", "skipped", "failed"))
        self.assertEqual(set(data["recent"]), {"n", "warm_ms_median", "cold_ms_median"})

    def test_health_checks_are_not_access_logged(self):
        import contextlib, io
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            with urllib.request.urlopen(self._url("/health"), timeout=5) as resp:
                resp.read()
            with self.assertRaises(urllib.error.HTTPError):
                urllib.request.urlopen(self._url("/nope"), timeout=5)
            deadline = time.monotonic() + 2
            while "/nope" not in out.getvalue() and time.monotonic() < deadline:
                time.sleep(0.01)
        self.assertNotIn("/health", out.getvalue())
        self.assertIn('"GET /nope HTTP/1.1" 404', out.getvalue())

    def test_unknown_route_returns_404(self):
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(self._url("/nope"), timeout=5)
        self.assertEqual(ctx.exception.code, 404)

    def test_calc_forwards_include_groups_and_flasks_off(self):
        captured = {}
        def fake_run(xml_text, what_if_mods, options=None):
            captured["options"] = options
            captured["mods"] = what_if_mods
            return {"groups": [], "defences_live": {}, "flasks_off_defences": {}, "what_if_results": []}

        with mock.patch.object(server, "run_pob2_luajit", side_effect=fake_run):
            payload = json.dumps({
                "xml": SAMPLE_XML,
                "include_groups": False,
                "include_flasks_off": True,
                "what_if_mods": ["+20% to Chaos Resistance"],
            }).encode("utf-8")
            req = urllib.request.Request(
                self._url("/api/calc"),
                data=payload,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                self.assertEqual(resp.status, 200)
        self.assertEqual(captured["options"], {"include_flasks_off": True, "include_groups": False})
        self.assertEqual(captured["mods"], ["+20% to Chaos Resistance"])

    def test_calc_rejects_string_what_if_mods(self):
        with mock.patch.object(server, "run_pob2_luajit") as run:
            payload = json.dumps({"xml": SAMPLE_XML, "what_if_mods": "+20% to Chaos Resistance"}).encode()
            req = urllib.request.Request(self._url("/api/calc"), data=payload,
                                         headers={"Content-Type": "application/json"}, method="POST")
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req, timeout=5)
            self.assertEqual(ctx.exception.code, 400)
            run.assert_not_called()

    def _post_capturing_log(self, path, body):
        import contextlib, io
        out = io.StringIO()
        req = urllib.request.Request(self._url(path), data=json.dumps(body).encode(),
                                     headers={"Content-Type": "application/json"}, method="POST")
        status = None
        with contextlib.redirect_stdout(out):
            try:
                with urllib.request.urlopen(req, timeout=5) as resp:
                    status = resp.status
            except urllib.error.HTTPError as exc:
                status = exc.code
            # The handler logs in a finally after the response is flushed: give it a moment.
            deadline = time.monotonic() + 2
            while "[timing] " not in out.getvalue() and time.monotonic() < deadline:
                time.sleep(0.01)
        lines = [l for l in out.getvalue().splitlines() if l.startswith("[timing] ")]
        self.assertEqual(len(lines), 1, out.getvalue())
        fields = dict(kv.split("=", 1) for kv in lines[0][len("[timing] "):].split(" "))
        return status, fields

    def test_timing_log_line_per_post(self):
        def fake_request(op, xml_text, extra=None, **_kw):
            server.DAEMON._tls.stats = {"daemon_op": op, "cache_hit": False, "lock_wait_ms": 7,
                                        "calls_since_boot": 3}
            return {"groups": [{}, {}], "active_config_set_id": 2}
        with mock.patch.object(server.DAEMON, "request", side_effect=fake_request):
            status, f = self._post_capturing_log("/autoconfig/apply", {"xml": SAMPLE_XML})
        self.assertEqual(status, 200)
        self.assertEqual(f["path"], "/autoconfig/apply")
        self.assertEqual(f["op"], "autoconfig_apply")
        self.assertEqual(f["status"], "200")
        self.assertEqual(f["state"], "warm")
        self.assertEqual(f["lock_wait_ms"], "7")
        self.assertEqual(f["groups"], "2")
        self.assertEqual(f["xml_bytes"], str(len(SAMPLE_XML.encode())))

    def test_timing_log_records_cold_504(self):
        def fake_request(op, xml_text, extra=None, **_kw):
            server.DAEMON._tls.stats = {"daemon_op": op, "cache_hit": False, "lock_wait_ms": 0,
                                        "boot_ms": 4000, "calls_since_boot": 0}
            raise server.subprocess.TimeoutExpired(cmd="luajit", timeout=90)
        with mock.patch.object(server.DAEMON, "request", side_effect=fake_request):
            status, f = self._post_capturing_log("/autoconfig/compare", {"xml": SAMPLE_XML})
        self.assertEqual(status, 504)
        self.assertEqual(f["status"], "504")
        self.assertEqual(f["state"], "cold")
        self.assertEqual(f["boot_ms"], "4000")
        self.assertEqual(f["groups"], "-")

    def test_busy_worker_returns_503_with_retry_after(self):
        def fake_request(op, xml_text, extra=None, **_kw):
            server.DAEMON._tls.stats = {"daemon_op": op, "cache_hit": False, "lock_wait_ms": 60000}
            raise server.WorkerBusy("Worker busy: another calculation held the engine for over 60s.")
        req = urllib.request.Request(self._url("/autoconfig/apply"), data=json.dumps({"xml": SAMPLE_XML}).encode(),
                                     headers={"Content-Type": "application/json"}, method="POST")
        with mock.patch.object(server.DAEMON, "request", side_effect=fake_request):
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req, timeout=5)
        self.assertEqual(ctx.exception.code, 503)
        self.assertEqual(ctx.exception.headers.get("Retry-After"), "10")
        self.assertIn("busy", json.loads(ctx.exception.read())["error"])

    def test_timing_log_includes_lua_phase_timings(self):
        def fake_request(op, xml_text, extra=None, **_kw):
            server.DAEMON._tls.stats = {"daemon_op": op, "cache_hit": False, "calls_since_boot": 2}
            return {"groups": [], "timings_ms": {"load": 250, "plan": 180, "groups": 80}}
        with mock.patch.object(server.DAEMON, "request", side_effect=fake_request):
            _, f = self._post_capturing_log("/autoconfig/apply", {"xml": SAMPLE_XML})
        self.assertEqual(f["lua_ms"], "groups:80,load:250,plan:180")

    def test_timing_log_flattens_nested_plan_phases(self):
        def fake_request(op, xml_text, extra=None, **_kw):
            server.DAEMON._tls.stats = {"daemon_op": op, "cache_hit": False, "calls_since_boot": 2}
            return {"groups": [], "timings_ms": {"plan": 180, "plan_phases": {"probe_recalc": 120, "catalogue": 9}}}
        with mock.patch.object(server.DAEMON, "request", side_effect=fake_request):
            _, f = self._post_capturing_log("/autoconfig/apply", {"xml": SAMPLE_XML})
        self.assertEqual(f["lua_ms"], "plan:180,plan_phases.catalogue:9,plan_phases.probe_recalc:120")

    def test_timing_log_omits_lua_timings_on_cache_hit(self):
        def fake_request(op, xml_text, extra=None, **_kw):
            server.DAEMON._tls.stats = {"daemon_op": op, "cache_hit": True}
            return {"groups": [], "timings_ms": {"load": 250}}
        with mock.patch.object(server.DAEMON, "request", side_effect=fake_request):
            _, f = self._post_capturing_log("/autoconfig/apply", {"xml": SAMPLE_XML})
        self.assertEqual(f["state"], "cache")
        self.assertNotIn("lua_ms", f)

    def test_timing_log_on_bad_request(self):
        status, f = self._post_capturing_log("/api/calc", {})
        self.assertEqual(status, 400)
        self.assertEqual(f["op"], "-")
        self.assertEqual(f["state"], "-")
        self.assertEqual(f["xml_bytes"], "-")


if __name__ == "__main__":
    unittest.main()

