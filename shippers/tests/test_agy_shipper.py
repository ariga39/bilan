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

    def test_idle_conversation_cannot_republish_unchanged_quota_after_another_advances(self):
        def report(conversation, remaining):
            self.cli("agy_statusline", {
                "email": "a@example.test",
                "conversation_id": conversation,
                "quota": {"gemini-weekly": {
                    "remaining_fraction": remaining,
                    "reset_time": "2099-01-01T00:00:00Z",
                }},
            })

        report("active", 0.98)
        report("idle", 0.98)
        report("active", 0.42)
        report("idle", 0.98)
        report("active", 0.42)
        report("idle", 0.39)
        lines = (self.state / "quota_spool.jsonl").read_text().splitlines()
        self.assertEqual(
            [json.loads(line)["windows"][0]["remaining_percent"] for line in lines],
            [98, 42, 39],
        )

    def test_expired_snapshot_does_not_refresh_quota_or_lose_account_attribution(self):
        tick = {
            "email": "a@example.test",
            "conversation_id": "idle",
            "quota": {
                "gemini-weekly": {"remaining_fraction": 0.74, "reset_time": "2001-01-01T00:00:00Z"},
                "3p-weekly": {"remaining_fraction": 1, "reset_time": "1970-01-01T00:00:00Z"},
            },
        }
        self.cli("agy_statusline", tick)
        self.assertTrue((self.state / "account_timeline.json").exists())
        self.assertFalse((self.state / "quota_spool.jsonl").exists())
        tick["quota"]["gemini-weekly"]["reset_time"] = "2099-01-01T00:00:00Z"
        self.cli("agy_statusline", tick)
        sample = json.loads((self.state / "quota_spool.jsonl").read_text())
        self.assertEqual(len(sample["windows"]), 2)

    def fake_agy(self, second="a@example.test"):
        script = self.root / "fake.py"
        script.write_text(
            """import json, sys
from pathlib import Path
seen = Path(__file__).with_suffix('.seen')
if sys.argv[1:] == ['login', '--status']:
    email = SECOND if seen.exists() else 'a@example.test'
    print(f'Signed in as {email} (Google OAuth).')
elif sys.argv[1:] == ['usage', '--json']:
    seen.touch()
    buckets = [dict(id=k, remaining_fraction=0.42, reset_time='2099-01-01T00:00:00Z')
               for k in ['gemini-5h','gemini-weekly','3p-5h','3p-weekly']]
    print(json.dumps(dict(status='SUCCESS', command=dict(name='usage',
          data=dict(groups=[dict(buckets=buckets)])))))
else:
    sys.exit(1)
""".replace("SECOND", repr(second))
        )
        if os.name == "nt":
            exe = self.root / "agy.cmd"
            exe.write_text(f'@echo off\n"{sys.executable}" "{script}" %*\n')
        else:
            exe = self.root / "agy"
            exe.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{script}" "$@"\n')
            exe.chmod(0o700)
        return str(exe)

    def test_refresh_reports_current_account_without_an_active_conversation(self):
        received = self.receiver()
        self.cli("agy_refresh", None, "--agy", self.fake_agy())
        self.assertEqual(len(received), 1)
        self.assertNotIn(b"@example.test", received[0])
        sample, = json.loads(received[0])["quota_observations"]
        self.assertEqual(sample["account"], "pro-a")
        self.assertEqual(len(sample["windows"]), 4)
        self.assertEqual(sample["windows"][0]["remaining_percent"], 42)
        self.assertEqual(json.loads(sample["windows"][0]["meta_json"])["origin"], "agy-usage")
        self.assertFalse((self.state / "account_timeline.json").exists())

    def test_refresh_rejects_account_switch_during_query(self):
        received = self.receiver()
        result = self.cli("agy_refresh", None, "--agy", self.fake_agy("b@example.test"), check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("@example.test", result.stderr)
        self.assertEqual(received, [])
        self.assertFalse((self.state / "quota_spool.jsonl").exists())

    def receiver(self, *responses):
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        received = []
        statuses = list(responses)

        class Receiver(BaseHTTPRequestHandler):
            def do_POST(self):
                received.append(self.rfile.read(int(self.headers["Content-Length"])))
                status = statuses.pop(0) if statuses else 200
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
        return received

    def test_switch_partial_lines_and_full_bucket_replay_after_rejection(self):
        received = self.receiver(None, 302, 500)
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

    def test_repo_capture_without_email_and_change_only(self):
        work = self.root / "private-worktree"
        work.mkdir()
        (work / ".git").write_text("gitdir: ../common/worktrees/a\n")
        git = self.root / "common"
        (git / "worktrees/a").mkdir(parents=True)
        (git / "worktrees/a/commondir").write_text("../..\n")
        (git / "config").write_text('[remote "origin"]\nurl = git@github.com:Org/Alpha.git\n')
        tick = {"conversation_id": "c", "cwd": str(work)}
        self.cli("agy_statusline", tick)
        timeline = self.state / "repo_timeline.json"
        initial = timeline.stat().st_mtime_ns
        self.cli("agy_statusline", dict(tick, email=""))
        self.assertEqual(timeline.stat().st_mtime_ns, initial)
        self.assertFalse((self.state / "account_timeline.json").exists())
        self.settings["exclude_repos"] = ["org/alpha"]
        self.config.write_text(json.dumps(self.settings))
        self.cli("agy_statusline", dict(tick, email="a@example.test"))
        raw = timeline.read_text()
        self.assertNotIn(work.name, raw)
        events = json.loads(raw)["conversations"]["c"]["events"]
        self.assertEqual(
            [(e["repo_key"], e["repo_match_kind"]) for e in events],
            [("org/alpha", "remote"), ("__excluded__", "excluded")],
        )
        account = json.loads((self.state / "account_timeline.json").read_text())
        self.assertEqual(events[-1]["observed_at"],
                         account["conversations"]["c"]["events"][0]["observed_at"])

    def append_step(self, conversation, index, **fields):
        path = self.brain / conversation / ".system_generated/logs/transcript.jsonl"
        path.parent.mkdir(exist_ok=True, parents=True)
        step = {
            "type": "PLANNER_RESPONSE",
            "step_index": index,
            "created_at": "2026-11-01T00:0%d:00Z" % index,
            "model": "model-a",
            "input_tokens": 10,
            "cache_read_tokens": 0,
            "output_tokens": 2,
        }
        with path.open("a") as f:
            f.write(json.dumps({**step, **fields}) + "\n")

    def test_legacy_push_omits_repo_rows_and_private_paths(self):
        received = self.receiver()
        self.append_step("c", 1)
        self.cli("agy")
        self.settings["ship_repo_usage"] = False
        self.config.write_text(json.dumps(self.settings))
        self.append_step("c", 2)
        self.cli("agy")
        self.assertEqual(len(received), 2)
        for count, body in enumerate(received, 1):
            payload = json.loads(body)
            self.assertNotIn("repo_usage_buckets", payload)
            self.assertEqual(payload["usage_buckets"][0]["unit_count"], count)
            self.assertNotIn(self.root.name, body.decode())
        self.assertNotIn(self.root.name, (self.state / ".bilan-agy-state.json").read_text())

    def repo_timeline(self):
        self.state.mkdir(exist_ok=True)
        events = [
            {"observed_at": "2026-11-01T00:02:00Z", "repo_key": "org/a", "repo_match_kind": "remote"},
            {"observed_at": "2026-11-01T00:04:00Z", "repo_key": "alias:b", "repo_match_kind": "alias"},
        ]
        (self.state / "repo_timeline.json").write_text(
            json.dumps({"version": 1, "conversations": {"c": {"events": events}}})
        )

    def test_repo_cutover_switch_and_conversation_isolation(self):
        self.settings.update(ship_repo_usage=True, repo_cutover_at="2026-11-01T00:01:00Z")
        received = self.receiver()
        self.repo_timeline()
        for index in (0, 1, 2, 2, 4):
            self.append_step("c", index)
        self.append_step("other", 3)
        self.cli("agy")
        payload = json.loads(received[0])
        self.assertEqual(payload["usage_buckets"][0]["unit_count"], 5)
        self.assertCountEqual(
            [(r["repo_key"], r["repo_match_kind"], r["unit_count"])
             for r in payload["repo_usage_buckets"]],
            [("__unattributed__", "unattributed", 2), ("org/a", "remote", 1), ("alias:b", "alias", 1)],
        )
        self.append_step("c", 5, output_tokens=None)
        self.cli("agy")
        updated = json.loads(received[1])
        self.assertEqual(updated["usage_buckets"][0]["unit_count"], 6)
        (row,) = updated["repo_usage_buckets"]
        self.assertNotIn("account", row)
        self.assertEqual(row["repo_key"], "alias:b")
        self.assertEqual(row["unit_count"], 2)
        self.assertEqual(row["coverage_gaps"], 1)
        self.assertEqual(row["input_tokens"], 20)
        self.assertEqual(row["cached_tokens"], 0)
        self.assertEqual(row["output_counted"], 1)
        self.assertIsNone(row["uncached_tokens"])
        self.assertEqual(row["uncached_counted"], 0)

    def test_late_enable_replays_only_repo_totals_and_keeps_cutover(self):
        received = self.receiver()
        self.repo_timeline()
        for index in (1, 2, 3):
            self.append_step("c", index)
        self.cli("agy")
        self.settings["ship_repo_usage"] = True
        self.config.write_text(json.dumps(self.settings))
        self.cli("agy", {}, "--no-heartbeat")
        self.assertEqual(len(received), 2)
        replay = json.loads(received[1])
        self.assertEqual(replay["usage_buckets"], [])
        (row,) = replay["repo_usage_buckets"]
        self.assertEqual((row["repo_key"], row["unit_count"]), ("org/a", 2))
        (self.state / "repo_timeline.json").unlink()
        self.append_step("other", 3)
        self.cli("agy", {}, "--backfill")
        (row,) = json.loads(received[2])["repo_usage_buckets"]
        self.assertEqual((row["repo_key"], row["unit_count"]), ("__unattributed__", 1))
        self.cli("agy", {}, "--backfill", "--no-heartbeat")
        self.assertEqual(len(received), 3)

    def test_combined_limit_and_exact_repo_retry(self):
        self.settings.update(ship_repo_usage=True, repo_cutover_at="2026-11-01T00:00:00Z")
        received = self.receiver(200, 500)
        self.cli("agy_statusline", {
            "email": "a@example.test",
            "quota": {
                "gemini-5h": {"remaining_fraction": 1},
                "gemini-weekly": {"remaining_fraction": 1},
            },
        })
        for index in range(749):
            self.append_step("c", index, created_at="2026-11-01T00:00:00Z", model=f"m{index}")
        self.assertNotEqual(self.cli("agy", {}, check=False).returncode, 0)
        self.cli("agy", {}, "--no-heartbeat")
        self.assertEqual([json.loads(b)["batch_seq"] for b in received], [1, 2, 2, 3, 4])
        self.assertEqual(received[1], received[2])
        mixed, last, quota = map(json.loads, received[2:])
        self.assertEqual(len(mixed["usage_buckets"]), 249)
        self.assertEqual(len(mixed["repo_usage_buckets"]), 251)
        self.assertEqual(len(last["repo_usage_buckets"]), 498)
        self.assertEqual(len(quota["quota_observations"]), 1)

    def test_repo_envelopes_respect_utf8_byte_limit(self):
        self.settings.update(ship_repo_usage=True, machine="m" * 116 + "\u6a21" * 12)
        received = self.receiver()
        self.repo_timeline()
        for index in range(250):
            # The combined JSON is just over 512 KiB including the repo field.
            suffix = "\u6a21" * 125 if index < 249 else "\u6a21" * 108 + "a" * 17
            self.append_step(
                "c", index, created_at="2026-11-01T00:02:00Z", model=f"{index:03}" + suffix
            )
        self.cli("agy")
        self.assertGreater(sum(map(len, received)), 512 * 1024)
        self.assertLessEqual(max(map(len, received)), 512 * 1024)
        self.assertEqual(sum(len(json.loads(b).get("repo_usage_buckets", [])) for b in received), 250)

    def test_late_enable_excludes_previously_captured_private_repo(self):
        received = self.receiver()
        git = self.root / "workspace/.git"
        git.mkdir(parents=True)
        (git / "config").write_text('[remote "origin"]\nurl = https://github.com/org/private.git\n')
        self.cli("agy_statusline", {"conversation_id": "c", "cwd": str(git.parent)})
        timeline = json.loads((self.state / "repo_timeline.json").read_text())
        captured = timeline["conversations"]["c"]["events"][0]
        self.assertEqual(captured["repo_key"], "org/private")
        self.append_step("c", 1, created_at=captured["observed_at"])
        self.cli("agy")
        self.settings.update(ship_repo_usage=True, exclude_repos=["Org/Private"])
        self.config.write_text(json.dumps(self.settings))
        self.cli("agy", {}, "--backfill")
        self.assertNotIn(b"org/private", received[-1])
        (row,) = json.loads(received[-1])["repo_usage_buckets"]
        self.assertEqual((row["repo_key"], row["repo_match_kind"]), ("__excluded__", "excluded"))
        self.assertEqual(row["unit_count"], 1)

    def test_policy_change_replaces_shipped_totals_and_tombstones_old_keys(self):
        self.settings.update(ship_repo_usage=True, allowed_hosts=["github.com", "git.example.test"])
        received = self.receiver()
        self.repo_timeline()
        path = self.state / "repo_timeline.json"
        timeline = json.loads(path.read_text())
        timeline["conversations"]["c"]["events"].append({
            "observed_at": "2026-11-01T00:05:00Z",
            "repo_key": "git.example.test/org/c",
            "repo_match_kind": "remote",
        })
        path.write_text(json.dumps(timeline))
        for index in (2, 4, 5):
            self.append_step("c", index)
        self.cli("agy")
        self.settings.update(exclude_repos=["alias:b"], allowed_hosts=[])
        self.config.write_text(json.dumps(self.settings))
        self.cli("agy", {}, "--no-heartbeat")
        self.assertEqual(len(received), 2)
        update = json.loads(received[1])
        self.assertEqual(update["usage_buckets"], [])
        rows = {r["repo_key"]: r for r in update["repo_usage_buckets"]}
        for key in ("org/a", "alias:b", "git.example.test/org/c"):
            old = rows[key]
            self.assertEqual((old["unit_count"], old["coverage_gaps"]), (0, 0))
            for name in ("input", "cached", "output", "uncached", "cache_write", "reasoning"):
                self.assertIsNone(old[name + "_tokens"])
                self.assertEqual(old[name + "_counted"], 0)
        unattributed = rows["__unattributed__"]
        self.assertEqual((unattributed["repo_match_kind"], unattributed["unit_count"]), ("unattributed", 2))
        self.assertEqual((unattributed["input_tokens"], unattributed["cached_tokens"]), (20, 0))
        self.assertIsNone(unattributed["uncached_tokens"])
        self.assertEqual(rows["__excluded__"]["unit_count"], 1)
        self.append_step("c", 6)
        self.cli("agy", {}, "--backfill")
        (row,) = json.loads(received[2])["repo_usage_buckets"]
        self.assertEqual((row["repo_key"], row["unit_count"]), ("__unattributed__", 3))

    def test_reenable_replays_disabled_steps_without_recounting_account_usage(self):
        self.settings["ship_repo_usage"] = True
        received = self.receiver()
        self.repo_timeline()
        self.append_step("c", 2)
        self.cli("agy")
        self.settings["ship_repo_usage"] = False
        self.config.write_text(json.dumps(self.settings))
        self.append_step("c", 3)
        self.cli("agy")
        disabled = json.loads(received[1])
        self.assertNotIn("repo_usage_buckets", disabled)
        self.assertEqual(disabled["usage_buckets"][0]["unit_count"], 2)
        self.settings["ship_repo_usage"] = True
        self.config.write_text(json.dumps(self.settings))
        self.cli("agy", {}, "--no-heartbeat")
        self.assertEqual(len(received), 3)
        resumed = json.loads(received[2])
        self.assertEqual(resumed["usage_buckets"], [])
        (row,) = resumed["repo_usage_buckets"]
        self.assertEqual((row["repo_key"], row["unit_count"], row["input_tokens"]), ("org/a", 2, 20))
        self.cli("agy", {}, "--backfill", "--no-heartbeat")
        self.assertEqual(len(received), 3)
