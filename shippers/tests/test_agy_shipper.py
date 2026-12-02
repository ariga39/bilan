import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1]


class AgyDirectPush(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.state = self.root / "state"
        self.brain = self.root / "brain"
        self.config = self.root / "config.json"
        self.settings = {
            "state_dir": str(self.state),
            "brain_dirs": [str(self.brain)],
            "machine": "machine-a",
            "email_map": {"a@example.test": "pro-a"},
        }
        self.config.write_text(json.dumps(self.settings))

    def cli(self, name, data=None, *args, check=True):
        return subprocess.run(
            [sys.executable, str(SCRIPTS / (name + ".py")), "--config", str(self.config), *args],
            input=json.dumps(data),
            text=True,
            capture_output=True,
            check=check,
            timeout=10,
            env={**os.environ, "BILAN_AGY_TOKEN": "test-token"},
        )

    def test_changed_window_emits_whole_snapshot_without_email(self):
        self.cli("agy_statusline", {})
        self.assertFalse(self.state.exists())
        tick = {
            "email": "A@example.test",
            "conversation_id": "c",
            "quota": {
                "gemini-5h": {"remaining_fraction": 0.5, "reset_in_seconds": 60},
                "gemini-weekly": {"remaining_fraction": 1, "reset_time": "1970-01-01T00:00:00Z"},
            },
        }
        self.cli("agy_statusline", tick)
        timeline = self.state / "account_timeline.json"
        initial = timeline.stat().st_mtime_ns
        tick["quota"]["gemini-5h"]["reset_in_seconds"] = 50
        self.cli("agy_statusline", tick)
        tick["quota"]["gemini-5h"]["remaining_fraction"] = 0.4
        self.cli("agy_statusline", tick)
        self.assertEqual(initial, timeline.stat().st_mtime_ns)
        raw = (self.state / "quota_spool.jsonl").read_text()
        samples = [json.loads(line) for line in raw.splitlines()]
        self.assertNotIn("@", raw + timeline.read_text())
        self.assertEqual([s["account"] for s in samples], ["pro-a", "pro-a"])
        self.assertEqual([len(s["windows"]) for s in samples], [2, 2])
        self.assertEqual(samples[-1]["windows"][0]["remaining_percent"], 40)
        self.assertIsNone(samples[-1]["windows"][1]["resets_at"])

    def test_switch_partial_lines_and_full_bucket_replay_after_rejection(self):
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        received = []
        statuses = [None, 302, 500, 200, 200]

        class Receiver(BaseHTTPRequestHandler):
            def do_POST(self):
                received.append(self.rfile.read(int(self.headers["Content-Length"])))
                status = statuses.pop(0)
                if status is None:
                    return
                self.send_response(status)
                self.end_headers()

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Receiver)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.settings["endpoint"] = "http://127.0.0.1:%d/api/v1/ingest" % server.server_port
        self.config.write_text(json.dumps(self.settings))
        self.state.mkdir()
        (self.state / "account_timeline.json").write_text(
            json.dumps(
                {
                    "conversations": {
                        "c": {
                            "events": [
                                {"observed_at": "2026-11-01T00:02:00Z", "account": "pro-a"},
                                {"observed_at": "2026-11-01T00:03:00Z", "account": "pro-b"},
                            ]
                        }
                    }
                }
            )
        )
        transcript = self.brain / "c/.system_generated/logs/transcript.jsonl"
        transcript.parent.mkdir(parents=True)

        def step(i):
            return json.dumps(
                {
                    "step_index": i,
                    "created_at": "2026-11-01T00:0%d:00Z" % i,
                    "type": "PLANNER_RESPONSE",
                    "model": "model-a",
                    "input_tokens": 10,
                    "cache_read_tokens": 0,
                    "output_tokens": 2,
                }
            )

        transcript.write_text("\n".join([step(1), step(2), step(2), "broken", step(3), step(4)]))
        for _ in range(3):
            self.assertNotEqual(self.cli("agy", {}, check=False).returncode, 0)
        with transcript.open("a") as f:
            f.write("\n")
        self.cli("agy", {}, "--no-heartbeat")
        self.assertEqual(len(set(received[:4])), 1)
        first = json.loads(received[3])["usage_buckets"]
        self.assertEqual(
            {r["account"]: r["unit_count"] for r in first},
            {"unattributed": 1, "pro-a": 1, "pro-b": 1},
        )
        (updated,) = json.loads(received[4])["usage_buckets"]
        self.assertEqual(
            (updated["account"], updated["unit_count"], updated["cached_tokens"]), ("pro-b", 2, 0)
        )
        self.assertIsNone(updated["uncached_tokens"])
        self.cli("agy", {}, "--backfill", "--no-heartbeat")
        self.assertEqual(len(received), 5)

    def test_hook_returns_empty_object_on_broken_config(self):
        self.config.unlink()
        self.assertEqual(json.loads(self.cli("agy_hook", {"hookEventName": "Stop"}).stdout), {})

    def test_unmapped_alias_switch_and_hook_flush_after_cooldown(self):
        import queue
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        pushed = queue.Queue()

        class Receiver(BaseHTTPRequestHandler):
            def do_POST(self):
                pushed.put(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
                self.send_response(200)
                self.end_headers()

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Receiver)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.settings["endpoint"] = "http://127.0.0.1:%d/api/v1/ingest" % server.server_port
        self.config.write_text(json.dumps(self.settings))
        for email in ("a@example.test", "new@example.test"):
            self.cli(
                "agy_statusline",
                {
                    "email": email,
                    "conversation_id": "c",
                    "quota": {"gemini-5h": {"remaining_fraction": 1}},
                },
            )
        timeline = (self.state / "account_timeline.json").read_text()
        events = json.loads(timeline)["conversations"]["c"]["events"]
        self.assertEqual(events[0]["account"], "pro-a")
        self.assertRegex(events[1]["account"], "^acct-[0-9a-f]{12}$")
        self.assertNotIn("@", timeline)
        (self.state / "last_attempt").touch()
        self.assertEqual(json.loads(self.cli("agy_hook", {"hookEventName": "Stop"}).stdout), {})
        with self.assertRaises(queue.Empty):
            pushed.get(timeout=0.25)
        self.assertEqual(
            json.loads(self.cli("agy_hook", {"hookEventName": "SessionStart"}).stdout), {}
        )
        sample = pushed.get(timeout=5)
        self.assertEqual(len(sample["quota_observations"]), 2)
        import time

        deadline = time.monotonic() + 5
        while (self.state / "pending.json").exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertEqual((self.state / "quota_spool.jsonl").stat().st_size, 0)
