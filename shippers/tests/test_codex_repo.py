import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


def event(kind, **payload):
    return {"timestamp": "2026-11-01T02:12:00Z", "type": kind, "payload": payload}


def usage(n):
    return {
        "input_tokens": 10 * n,
        "cached_input_tokens": 4 * n,
        "output_tokens": 2 * n,
        "total_tokens": 12 * n,
    }


def count(n, **extra):
    return event(
        "event_msg",
        type="token_count",
        info={"total_token_usage": usage(n), "last_token_usage": {**usage(1), **extra}},
    )


class CodexFixture(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = {**os.environ, "BILAN_CODEX_REPO_TOKEN": "test-token"}
        self.env.pop("BILAN_CODEX_REPO_STATE_DIR", None)
        self.received = []
        self.status = 200
        test = self

        class Receiver(BaseHTTPRequestHandler):
            def do_POST(self):
                test.received.append(self.rfile.read(int(self.headers["Content-Length"])))
                if hasattr(test, "on_post"):
                    test.on_post()
                self.send_response(
                    200 if len(test.received) == getattr(test, "ack_at", None) else test.status
                )
                self.end_headers()

            def log_message(self, *args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Receiver)
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.settings = {
            "endpoint": f"http://127.0.0.1:{server.server_port}/api/v1/ingest",
            "state_dir": str(self.root / "state"),
            "machine": "machine-a",
            "sessions_dir": str(self.root / "sessions"),
        }
        self.sessions = self.root / "sessions/2026/11"
        self.sessions.mkdir(parents=True)
        self.meta = event(
            "session_meta",
            cwd=str(self.root),
            cli_version="1",
            model_provider="demo",
            git={"repository_url": "https://github.com/acme/demo"},
        )
        self.turn = event("turn_context", model="demo-model", effort="high")

    def write(self, name, *events):
        (self.sessions / (name + ".jsonl")).write_text(
            "".join(json.dumps(e) + "\n" for e in (self.meta, self.turn, *events))
        )

    def push(self, *args):
        config = self.root / "config.json"
        config.write_text(json.dumps(self.settings))
        script = Path(__file__).resolve().parents[1] / "codex_repo.py"
        result = subprocess.run(
            [sys.executable, str(script), "--config", str(config), *args],
            env=self.env,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(result.returncode == 0, self.status == 200, result.stderr)

    def rows(self):
        return json.loads(self.received[-1])["repo_usage_buckets"]


class CodexRepo(CodexFixture):
    def test_full_hour_across_incremental_retry_and_backfill(self):
        self.write("a", *(count(n) for n in range(1, 11)))
        self.push()
        self.assertEqual(self.rows()[0]["unit_count"], 10)
        self.write("b", *(count(n) for n in range(1, 21)))
        self.status = 500
        self.push()
        self.status = 200
        self.push()
        self.assertEqual(self.received[1], self.received[2])
        self.push()
        self.assertEqual(len(self.received), 3)
        self.push("--backfill")
        self.assertEqual([json.loads(b)["batch_seq"] for b in self.received], [1, 2, 2, 3])
        for body in self.received[1:]:
            (row,) = json.loads(body)["repo_usage_buckets"]
            self.assertEqual(
                (row["repo_key"], row["unit_count"], row["input_tokens"], row["uncached_tokens"]),
                ("acme/demo", 30, 300, 180),
            )
            self.assertNotIn(self.root.name.encode(), body)

    def test_only_matching_advances_count_and_optional_zeros_are_measured(self):
        self.write(
            "a",
            count(1),
            count(1),
            count(5),
            count(2),
            event("event_msg", type="token_count", info={"total_token_usage": usage(3)}),
            count(4, cache_write_input_tokens=0, reasoning_output_tokens=0),
            event("event_msg", type="token_count", info={"last_token_usage": usage(1)}),
            count(7),
            count(8),
        )
        self.push()
        (row,) = self.rows()
        self.assertEqual((row["unit_count"], row["input_tokens"], row["output_tokens"]), (3, 30, 6))
        self.assertEqual((row["cache_write_tokens"], row["cache_write_counted"]), (0, 1))
        self.assertEqual((row["reasoning_tokens"], row["reasoning_counted"]), (0, 1))
        self.write("a", count(1))
        self.push()
        (row,) = self.rows()
        self.assertIsNone(row["cache_write_tokens"])
        self.assertIsNone(row["reasoning_tokens"])
        self.assertEqual(row["reasoning_counted"], 0)

    def test_active_worktree_switch_deleted_directory_and_alias_reassignment(self):
        other = self.root / "other"
        (other / ".git").mkdir(parents=True)
        (other / ".git/config").write_text(
            '[remote "origin"]\n url = git@github.com:acme/other.git\n'
        )
        self.write(
            "a",
            count(1),
            event("turn_context", cwd=str(other)),
            count(2),
            event("turn_context", cwd=str(self.root / "deleted")),
            count(3),
        )
        self.push()
        self.assertEqual(
            {r["repo_key"]: r["unit_count"] for r in self.rows()},
            {"acme/demo": 1, "acme/other": 1, "__unattributed__": 1},
        )
        self.settings["path_repo_map"] = {str(other): "alias:topic"}
        self.push("--backfill")
        by_key = {r["repo_key"]: r for r in self.rows()}
        self.assertEqual(by_key["alias:topic"]["unit_count"], 1)
        self.assertEqual(by_key["acme/other"]["unit_count"], 0)
        self.assertIsNone(by_key["acme/other"]["input_tokens"])
        self.assertEqual(by_key["acme/other"]["input_counted"], 0)

    def test_since_preserves_older_hours_and_filters_providers(self):
        self.write("a", count(1), {**count(2), "timestamp": "2026-11-02T00:15:00Z"})
        self.push()
        self.meta["payload"]["model_provider"] = "other"
        self.write("b", {**count(1), "timestamp": "2026-11-02T00:25:00Z"})
        self.settings["allowed_model_providers"] = ["demo"]
        self.push("--backfill", "--since", "2026-11-02")
        (row,) = self.rows()
        self.assertEqual((row["bucket_start"], row["unit_count"]), ("2026-11-02T00:00:00Z", 1))
        self.meta["payload"]["model_provider"] = "demo"
        self.write("c", count(1))
        self.push()
        (row,) = self.rows()
        self.assertEqual(row["unit_count"], 2)

    def test_large_backfill_resumes_at_first_unacknowledged_batch(self):
        events = []
        for n in range(1, 502):
            events.extend(
                [event("turn_context", model="模型" * 60 + str(n), effort="高" * 120), count(n)]
            )
        self.write("large", *events)
        self.ack_at = 1
        self.status = 500
        self.push("--backfill")
        self.assertEqual(len(self.received), 2)
        self.status = 200
        self.push()
        self.assertEqual(self.received[1], self.received[2])
        accepted = [self.received[0], *self.received[2:]]
        self.assertTrue(all(len(body) <= 512 * 1024 for body in accepted))
        batches = [json.loads(body) for body in accepted]
        self.assertEqual([b["batch_seq"] for b in batches], list(range(1, len(batches) + 1)))
        self.assertTrue(all(len(b["repo_usage_buckets"]) <= 500 for b in batches))
        self.assertEqual(sum(len(b["repo_usage_buckets"]) for b in batches), 501)

    def test_partial_snapshot_cannot_hide_a_jump_or_reset(self):
        self.write(
            "a",
            count(1),
            event(
                "event_msg",
                type="token_count",
                info={
                    "total_token_usage": {**usage(2), "total_tokens": 1200},
                    "last_token_usage": {"input_tokens": 10},
                },
            ),
            event(
                "event_msg",
                type="token_count",
                info={"total_token_usage": usage(3), "last_token_usage": {"output_tokens": 2}},
            ),
        )
        self.push()
        (row,) = self.rows()
        self.assertEqual(row["unit_count"], 1)

    def test_backfill_moves_previously_shipped_usage_to_excluded(self):
        self.write("a", count(1), count(2))
        self.meta["payload"]["git"]["repository_url"] = "https://github.com/acme/other"
        self.write("b", count(1))
        self.push()
        self.assertEqual(
            {r["repo_key"]: r["unit_count"] for r in self.rows()},
            {"acme/demo": 2, "acme/other": 1},
        )

        self.settings["exclude_repos"] = ["acme/demo", "Acme/Other"]
        self.push("--backfill")
        self.assertCountEqual(
            [
                (r["repo_key"], r["repo_match_kind"], r["unit_count"], r["input_tokens"])
                for r in self.rows()
            ],
            [
                ("acme/demo", "remote", 0, None),
                ("acme/other", "remote", 0, None),
                ("__excluded__", "excluded", 3, 30),
            ],
        )

    def test_wider_scan_includes_unchanged_files_in_older_hour(self):
        self.write("a", count(1), {**count(2), "timestamp": "2026-11-02T00:15:00Z"})
        self.push("--since", "2026-11-02")
        (recent,) = self.rows()
        self.assertEqual(recent["bucket_start"], "2026-11-02T00:00:00Z")

        self.write("b", count(1))
        self.push()
        hours = {r["bucket_start"]: r for r in self.rows()}
        older = hours["2026-11-01T02:00:00Z"]
        self.assertEqual((older["unit_count"], older["input_tokens"]), (2, 20))

    def test_narrow_scan_of_changed_file_invalidates_prior_coverage(self):
        self.write("a", count(1))
        self.push()
        self.write("a", count(1), count(2), {**count(3), "timestamp": "2026-11-02T00:15:00Z"})
        self.push("--since", "2026-11-02")
        (recent,) = self.rows()
        self.assertEqual(recent["bucket_start"], "2026-11-02T00:00:00Z")

        self.write("b", count(1))
        self.push("--since", "2026-11-01")
        hours = {r["bucket_start"]: r["unit_count"] for r in self.rows()}
        self.assertEqual(hours["2026-11-01T02:00:00Z"], 3)

    def test_wake_during_post_includes_tail_in_same_run(self):
        self.write("a", count(1))

        def append_turn():
            if len(self.received) == 1:
                with (self.sessions / "a.jsonl").open("a") as rollout:
                    rollout.write(json.dumps(count(2)) + "\n")
                (self.root / "state/dirty").touch()

        self.on_post = append_turn
        self.push()
        self.assertEqual(
            [json.loads(body)["repo_usage_buckets"][0]["unit_count"] for body in self.received],
            [1, 2],
        )
