import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

if __package__:
    from .test_codex_repo import CodexFixture, count
else:
    from test_codex_repo import CodexFixture, count


class CodexHook(CodexFixture):
    def setUp(self):
        super().setUp()
        self.state = self.root / "state"
        self.config = self.root / "config.json"
        self.config.write_text(json.dumps(self.settings), encoding="utf-8-sig")

    def hook(self, *args, payload=""):
        script = Path(__file__).resolve().parents[1] / "codex_hook.py"
        result = subprocess.run(
            [sys.executable, str(script), "--config", str(self.config), *args],
            env=self.env,
            input=payload, capture_output=True, text=True, timeout=3,
        )
        self.assertEqual((result.returncode, result.stdout), (0, "{}\n"), result.stderr)

    def wait_for(self, condition):
        deadline = time.monotonic() + 5
        while not condition():
            if time.monotonic() >= deadline:
                self.fail("Timed out waiting for detached shipper")
            time.sleep(0.02)

    def test_session_start_returns_before_receiver_ack(self):
        self.write("a", count(1))
        release = threading.Event()
        self.on_post = lambda: release.wait(5)
        try:
            self.hook("--event", "SessionStart")
        finally:
            release.set()
        self.wait_for(lambda: (self.state / "state.json").exists()
                      and not (self.state / "pending.json").exists())
        self.assertEqual(self.rows()[0]["repo_key"], "acme/demo")

    def test_large_stop_after_empty_session_start(self):
        self.write("a")
        self.hook(payload='{"hookEventName":"SessionStart"}')
        self.wait_for(lambda: (self.state / "state.json").exists())
        self.assertFalse((self.state / "last_attempt").exists())
        self.write("a", count(1))
        self.hook("--event", "Stop", payload=json.dumps({"last_assistant_message": "x" * 150000}))
        self.wait_for(lambda: self.received and not (self.state / "pending.json").exists())
        self.assertEqual(self.rows()[0]["unit_count"], 1)

    def test_invalid_input_and_missing_config_only_log_error_types(self):
        self.hook(payload='{"hook_event_name":"Other"}')
        self.hook(payload="invalid-private-data")
        self.config.unlink()
        self.hook("--state-dir", str(self.state), "--event", "Stop")
        self.assertFalse((self.state / "dirty").exists())
        self.assertEqual((self.state / "codex-hook.log").read_text().splitlines(),
                         ["JSONDecodeError", "FileNotFoundError"])

    def test_failed_post_throttles_both_events_until_retry(self):
        self.write("a", count(1))
        self.status = 503
        self.push()
        last = self.state / "last_attempt"
        self.assertTrue(last.exists())
        self.status = 200
        self.hook(payload='{"hook_event_name":"Stop"}')
        self.hook("--event", "SessionStart")
        time.sleep(0.5)
        self.assertTrue((self.state / "dirty").exists())
        self.assertTrue((self.state / "pending.json").exists())
        self.assertEqual(len(self.received), 1)
        os.utime(last, (1, 1))
        self.hook(payload='{"hook_event_name":"Stop"}')
        self.wait_for(lambda: not (self.state / "pending.json").exists())
        self.assertEqual(self.received[0], self.received[1])
