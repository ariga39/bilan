"""Behavior tests for the private offline debitmetre interval SQL replay.

The CLI reads canonical gateway request records plus an offline D1 snapshot and
emits a private SQL replacement for ``usage_interval_totals``. Tests drive the
real command line with synthetic audit files/rotations, execute the generated
SQL against SQLite, and assert the public report/SQL contract. Request
identities and other raw gateway fields must never reach the output.
"""

from __future__ import annotations

import gzip
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from typing import Any, Iterable, Optional

SCRIPT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "debitmetre_intervals.py"))
USAGE_MIGRATION = os.path.join(
    os.path.dirname(os.path.dirname(SCRIPT)), "migrations", "0003_usage_buckets.sql"
)
INTERVAL_MIGRATION = os.path.join(
    os.path.dirname(os.path.dirname(SCRIPT)), "migrations", "0007_usage_interval_totals.sql"
)
PRODUCER = "debitmetre-main"
ACCOUNT_A = "a" * 64
ACCOUNT_B = "b" * 64
BASIS = "debitmetre-audit-v1"


def usage(**overrides: Any) -> dict[str, Any]:
    value: dict[str, Any] = {
        "input_total": 100,
        "uncached": 40,
        "cache_read": 50,
        "cache_write": 10,
        "output_total": 20,
        "reasoning": 5,
        "total": 125,
    }
    value.update(overrides)
    return value


def audit_record(
    timestamp: str,
    event_id: str,
    *,
    account: Optional[str] = ACCOUNT_A,
    machine_id: str = "machine-a",
    model: str = "gpt-5",
    effort: str = "high",
    tokens: Any = None,
    **extra: Any,
) -> dict[str, Any]:
    record: dict[str, Any] = {
        "schema_version": 1,
        "kind": "request",
        "event_id": event_id,
        "timestamp": timestamp,
        "machine_id": machine_id,
        "account_hash": account,
        "operation": "response",
        "upstream_status": 200,
        "outcome": "completed",
        "model": model,
        "accounting_quality": "complete",
        "metering_error": None,
        "reasoning_effort": effort,
        "usage": usage() if tokens is None else tokens,
    }
    record.update(extra)
    return record


def write_lines(path: str, records: Iterable[dict[str, Any]]) -> None:
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        for record in records:
            handle.write(json.dumps(record, sort_keys=True) + "\n")


def write_gzip_lines(path: str, records: Iterable[dict[str, Any]]) -> None:
    with gzip.open(path, "wt", encoding="utf-8", newline="\n") as handle:
        for record in records:
            handle.write(json.dumps(record, sort_keys=True) + "\n")


class ReplayCase(unittest.TestCase):
    def setUp(self) -> None:
        self.tempdir = tempfile.mkdtemp(prefix="bilan-interval-replay-")
        self.usage_path = os.path.join(self.tempdir, "usage.jsonl")
        self.manifest_path = os.path.join(self.tempdir, "intervals.json")
        self.snapshot_path = os.path.join(self.tempdir, "snapshot.sqlite3")
        self.sql_path = os.path.join(self.tempdir, "replay.sql")
        self.create_snapshot()

    def tearDown(self) -> None:
        for root, dirs, files in os.walk(self.tempdir, topdown=False):
            for name in files:
                os.unlink(os.path.join(root, name))
            for name in dirs:
                os.rmdir(os.path.join(root, name))
        os.rmdir(self.tempdir)

    def create_snapshot(self) -> None:
        with closing(sqlite3.connect(self.snapshot_path)) as db:
            for schema_path in (USAGE_MIGRATION, INTERVAL_MIGRATION):
                with open(schema_path, encoding="utf-8") as schema:
                    db.executescript(schema.read())
            db.commit()

    def insert_bucket(
        self,
        account: str,
        bucket_start: str,
        unit_count: int,
        *,
        producer: str = PRODUCER,
        actor: str = "machine-a",
        effort: str = "high",
        model: str = "gpt-5",
    ) -> None:
        with closing(sqlite3.connect(self.snapshot_path)) as db:
            db.execute(
                """INSERT INTO usage_buckets
                (producer_id, source, account, actor_kind, actor_id, model, effort,
                 bucket_start, unit_kind, unit_count, accounting_basis, updated_at)
                VALUES (?, 'codex', ?, 'machine', ?, ?, ?, ?, 'request', ?, ?, 'earlier')""",
                (producer, account, actor, model, effort, bucket_start, unit_count, BASIS),
            )
            db.commit()

    def insert_interval_row(
        self,
        *,
        producer: str = PRODUCER,
        account: str = ACCOUNT_A,
        model: str = "stale-model",
        interval_start: str = "2026-12-01T10:00:00Z",
        interval_end: str = "2026-12-01T11:00:00Z",
        bucket_start: str = "2026-12-01T10:00:00Z",
        priceable_flag: int = 15,
        unit_count: int = 9,
    ) -> None:
        with closing(sqlite3.connect(self.snapshot_path)) as db:
            db.execute(
                """INSERT INTO usage_interval_totals
                (producer_id, source, account, model, unit_kind, accounting_basis,
                 interval_start, interval_end, bucket_start, priceable_flag, unit_count, updated_at)
                VALUES (?, 'codex', ?, ?, 'request', ?, ?, ?, ?, ?, ?, 'earlier')""",
                (
                    producer,
                    account,
                    model,
                    BASIS,
                    interval_start,
                    interval_end,
                    bucket_start,
                    priceable_flag,
                    unit_count,
                ),
            )
            db.commit()

    def write_manifest(self, intervals: list[dict[str, Any]]) -> None:
        with open(self.manifest_path, "w", encoding="utf-8") as handle:
            json.dump({"schema_version": 1, "intervals": intervals}, handle)

    def interval(
        self,
        started_at: str = "2026-12-01T10:00:00Z",
        ended_at: str = "2026-12-01T11:00:00Z",
        *,
        account: str = ACCOUNT_A,
    ) -> dict[str, str]:
        return {"account": account, "started_at": started_at, "ended_at": ended_at}

    def run_cli(self, *extra: str, sql_out: bool = True) -> subprocess.CompletedProcess[str]:
        command = [
            sys.executable,
            SCRIPT,
            "--usage-file",
            self.usage_path,
            "--manifest",
            self.manifest_path,
            "--snapshot",
            self.snapshot_path,
            "--producer-id",
            PRODUCER,
        ]
        if sql_out:
            command.extend(["--sql-out", self.sql_path])
        command.extend(extra)
        return subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
            timeout=60,
        )

    def replay(self) -> tuple[subprocess.CompletedProcess[str], dict[str, Any]]:
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        return result, json.loads(result.stdout)

    def execute_sql(self) -> None:
        with open(self.sql_path, "r", encoding="utf-8") as handle:
            script = "BEGIN;\n" + handle.read() + "\nCOMMIT;"
        with closing(sqlite3.connect(self.snapshot_path)) as db:
            db.executescript(script)

    def assert_sql_rejected(self) -> None:
        with open(self.sql_path, "r", encoding="utf-8") as handle:
            script = "BEGIN;\n" + handle.read() + "\nCOMMIT;"
        with closing(sqlite3.connect(self.snapshot_path)) as db:
            with self.assertRaises(sqlite3.IntegrityError):
                db.executescript(script)
            db.rollback()

    def interval_rows(self) -> list[dict[str, Any]]:
        with closing(sqlite3.connect(self.snapshot_path)) as db:
            db.row_factory = sqlite3.Row
            return [
                dict(row)
                for row in db.execute(
                    """SELECT producer_id, source, account, model, unit_kind, accounting_basis,
                              interval_start, interval_end, bucket_start, priceable_flag,
                              unit_count, coverage_gaps, input_tokens, input_counted,
                              cached_tokens, cached_counted, cache_write_tokens,
                              cache_write_counted, output_tokens, output_counted
                       FROM usage_interval_totals
                       ORDER BY interval_start, interval_end, bucket_start, priceable_flag, model"""
                )
            ]

    def test_clips_to_the_raw_interval_and_reconciles_each_boundary_hour(self) -> None:
        write_lines(
            self.usage_path,
            [
                audit_record(
                    "2026-12-01T10:00:00Z",
                    "evt-before",
                    request_id="request-secret",
                    prompt="prompt-secret",
                ),
                audit_record("2026-12-01T10:15:00Z", "evt-at-start"),
                audit_record("2026-12-01T10:15:01Z", "evt-start-plus-one"),
                audit_record("2026-12-01T10:30:00Z", "evt-mid"),
                audit_record("2026-12-01T10:31:00Z", "evt-rejected", usage=None,
                             outcome="upstream_error", upstream_status=405),
                audit_record("2026-12-01T10:59:59Z", "evt-first-hour-end"),
                audit_record("2026-12-01T11:00:00Z", "evt-next-hour"),
                audit_record("2026-12-01T11:44:59Z", "evt-before-end"),
                audit_record("2026-12-01T11:45:00Z", "evt-at-end"),
                audit_record("2026-12-01T11:45:01Z", "evt-after-end"),
                audit_record("2026-12-01T11:59:59Z", "evt-last-hour-end"),
            ],
        )
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 5)
        self.insert_bucket(ACCOUNT_A, "2026-12-01T11:00:00Z", 5)
        self.write_manifest([self.interval("2026-12-01T10:15:00Z", "2026-12-01T11:45:00Z")])

        result, report = self.replay()
        self.assertEqual(report["duplicates"], 0)
        self.assertEqual(report["mismatches"], 0)
        self.assertTrue(report["audit_complete"])
        self.assertTrue(report["sql_written"])
        self.assertNotIn("evt-", result.stdout)
        self.assertNotIn("request-secret", result.stdout)
        with open(self.sql_path, "r", encoding="utf-8") as handle:
            sql = handle.read()
        self.assertNotIn("evt-", sql)
        self.assertNotIn("request-secret", sql)
        self.assertNotIn("prompt-secret", sql)

        self.execute_sql()
        rows = self.interval_rows()
        self.assertEqual([(row["bucket_start"], row["unit_count"]) for row in rows], [
            ("2026-12-01T10:00:00Z", 3),
            ("2026-12-01T11:00:00Z", 3),
        ])
        for row in rows:
            self.assertEqual(row["producer_id"], PRODUCER)
            self.assertEqual(row["source"], "codex")
            self.assertEqual(row["account"], ACCOUNT_A)
            self.assertEqual(row["interval_start"], "2026-12-01T10:15:00Z")
            self.assertEqual(row["interval_end"], "2026-12-01T11:45:00Z")
            self.assertEqual(row["priceable_flag"], 15)

    def test_groups_original_requests_by_priceable_flag_without_discarding_good_rows(self) -> None:
        timestamp = "2026-12-01T10:10:00Z"
        write_lines(
            self.usage_path,
            [
                audit_record(timestamp, "evt-full", tokens=usage()),
                audit_record(timestamp, "evt-no-write", tokens=usage(cache_write=None)),
                audit_record(timestamp, "evt-no-read", tokens=usage(cache_read=None)),
                audit_record(timestamp, "evt-no-cache", tokens=usage(cache_read=None, cache_write=None)),
                audit_record(timestamp, "evt-no-output", tokens=usage(output_total=None)),
            ],
        )
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 5)
        self.write_manifest([self.interval("2026-12-01T10:00:00Z", "2026-12-01T10:59:59Z")])

        _result, report = self.replay()
        self.assertEqual(report["rows"], 5)
        self.execute_sql()
        rows = {row["priceable_flag"]: row for row in self.interval_rows()}

        self.assertEqual(sorted(rows), [0, 1, 3, 5, 15])
        self.assertEqual((rows[15]["input_tokens"], rows[15]["cached_tokens"],
                          rows[15]["cache_write_tokens"], rows[15]["output_tokens"]),
                         (100, 50, 10, 20))
        self.assertEqual(rows[15]["coverage_gaps"], 0)
        self.assertEqual((rows[3]["cache_write_tokens"], rows[3]["cache_write_counted"]), (None, 0))
        self.assertEqual((rows[5]["cached_tokens"], rows[5]["cached_counted"]), (None, 0))
        self.assertEqual((rows[1]["cached_tokens"], rows[1]["cache_write_tokens"]), (None, None))
        self.assertEqual((rows[0]["output_tokens"], rows[0]["output_counted"]), (None, 0))
        self.assertEqual(rows[0]["unit_count"], 1)
        self.assertEqual(rows[0]["coverage_gaps"], 1)
        self.assertEqual(sum(row["unit_count"] for row in rows.values()), 5)

    def test_counts_boundary_hour_records_outside_the_interval_only_for_reconciliation(self) -> None:
        write_lines(
            self.usage_path,
            [
                audit_record("2026-12-01T10:10:00Z", "evt-before"),
                audit_record("2026-12-01T10:40:00Z", "evt-inside"),
                audit_record("2026-12-01T10:50:00Z", "evt-after"),
            ],
        )
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 3)
        self.write_manifest([self.interval("2026-12-01T10:30:00Z", "2026-12-01T10:45:00Z")])

        _result, report = self.replay()
        self.assertEqual(report["mismatches"], 0)
        self.execute_sql()
        self.assertEqual([(row["bucket_start"], row["unit_count"]) for row in self.interval_rows()], [
            ("2026-12-01T10:00:00Z", 1),
        ])

    def test_refuses_replacement_when_a_boundary_hour_does_not_reconcile(self) -> None:
        write_lines(
            self.usage_path,
            [audit_record("2026-12-01T10:40:00Z", "evt-inside")],
        )
        # D1 already knows about a request later in the boundary hour that the
        # audit source no longer retains: the audit is incomplete for that hour.
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 2)
        self.write_manifest([self.interval("2026-12-01T10:30:00Z", "2026-12-01T10:45:00Z")])

        result = self.run_cli()
        self.assertEqual(result.returncode, 1)
        self.assertIn("reconciliation", result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["mismatches"], 1)
        self.assertFalse(report["sql_written"])
        self.assertFalse(os.path.exists(self.sql_path))

    def test_sql_guard_blocks_a_stale_snapshot_and_replay_is_idempotent(self) -> None:
        write_lines(
            self.usage_path,
            [
                audit_record("2026-12-01T10:10:00Z", "evt-a"),
                audit_record("2026-12-01T10:20:00Z", "evt-b"),
            ],
        )
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 2)
        self.write_manifest([self.interval("2026-12-01T10:00:00Z", "2026-12-01T10:59:59Z")])

        _result, report = self.replay()
        self.assertEqual(report["rows"], 1)
        self.execute_sql()
        first = self.interval_rows()
        self.assertEqual(first[0]["unit_count"], 2)
        self.execute_sql()
        self.assertEqual(self.interval_rows(), first)

        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 1, actor="machine-b", model="gpt-5-mini")
        self.assert_sql_rejected()
        self.assertEqual(self.interval_rows(), first)

    def test_replaces_only_the_exact_producer_source_account_and_interval_scope(self) -> None:
        write_lines(self.usage_path, [audit_record("2026-12-01T10:10:00Z", "evt-a")])
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 1)
        self.insert_interval_row()
        self.insert_interval_row(producer="other-producer")
        self.insert_interval_row(account=ACCOUNT_B)
        self.insert_interval_row(interval_start="2026-11-30T10:00:00Z", interval_end="2026-11-30T11:00:00Z")
        self.write_manifest([self.interval("2026-12-01T10:00:00Z", "2026-12-01T11:00:00Z")])

        self.replay()
        self.execute_sql()
        rows = self.interval_rows()
        exact = [row for row in rows if row["producer_id"] == PRODUCER and row["account"] == ACCOUNT_A
                 and row["interval_start"] == "2026-12-01T10:00:00Z"
                 and row["interval_end"] == "2026-12-01T11:00:00Z"]
        self.assertEqual([(row["model"], row["unit_count"]) for row in exact], [("gpt-5", 1)])
        self.assertTrue(any(row["producer_id"] == "other-producer" for row in rows))
        self.assertTrue(any(row["account"] == ACCOUNT_B for row in rows))
        self.assertTrue(any(row["interval_start"] == "2026-11-30T10:00:00Z" for row in rows))
        self.assertEqual(len(rows), 4)

    def test_dedups_exact_records_across_gzip_rotations(self) -> None:
        shared = audit_record("2026-12-01T10:20:00Z", "evt-shared")
        write_gzip_lines(
            self.usage_path + ".1.gz",
            [audit_record("2026-12-01T10:10:00Z", "evt-archive"), shared],
        )
        write_lines(self.usage_path, [shared, audit_record("2026-12-01T10:30:00Z", "evt-active")])
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 3)
        self.write_manifest([self.interval("2026-12-01T10:00:00Z", "2026-12-01T10:59:59Z")])

        _result, report = self.replay()
        self.assertEqual(report["duplicates"], 1)
        self.execute_sql()
        self.assertEqual(self.interval_rows()[0]["unit_count"], 3)

    def test_rejects_conflicting_duplicate_event_identities_without_leaking_them(self) -> None:
        write_lines(
            self.usage_path,
            [
                audit_record("2026-12-01T10:10:00Z", "evt-conflict", tokens=usage(input_total=1)),
                audit_record("2026-12-01T10:20:00Z", "evt-conflict", tokens=usage(input_total=2)),
            ],
        )
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 2)
        self.write_manifest([self.interval("2026-12-01T10:00:00Z", "2026-12-01T10:59:59Z")])

        result = self.run_cli()
        self.assertEqual(result.returncode, 1)
        self.assertIn("conflict", result.stderr)
        self.assertNotIn("evt-conflict", result.stderr)
        self.assertNotIn("evt-conflict", result.stdout)
        self.assertFalse(os.path.exists(self.sql_path))

    def test_refuses_a_rotation_generation_gap(self) -> None:
        write_gzip_lines(self.usage_path + ".2.gz", [audit_record("2026-12-01T10:10:00Z", "evt-old")])
        write_lines(self.usage_path, [audit_record("2026-12-01T10:20:00Z", "evt-new")])
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 2)
        self.write_manifest([self.interval("2026-12-01T10:00:00Z", "2026-12-01T10:59:59Z")])

        result = self.run_cli()
        self.assertEqual(result.returncode, 1)
        self.assertIn("incomplete", result.stderr)
        report = json.loads(result.stdout)
        self.assertIn("rotation_gap", report["warnings"])
        self.assertFalse(os.path.exists(self.sql_path))

    def test_refuses_a_complete_but_malformed_audit_line(self) -> None:
        with open(self.usage_path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(json.dumps(audit_record("2026-12-01T10:10:00Z", "evt-good"), sort_keys=True) + "\n")
            handle.write("not-json\n")
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 1)
        self.write_manifest([self.interval("2026-12-01T10:00:00Z", "2026-12-01T10:59:59Z")])

        result = self.run_cli()
        self.assertEqual(result.returncode, 1)
        self.assertIn("incomplete", result.stderr)
        self.assertIn("malformed_line", json.loads(result.stdout)["warnings"])
        self.assertFalse(os.path.exists(self.sql_path))

    def test_refuses_an_unfinished_active_trailing_line(self) -> None:
        good = audit_record("2026-12-01T10:10:00Z", "evt-good")
        partial = json.dumps(audit_record("2026-12-01T10:20:00Z", "evt-partial"), sort_keys=True)
        with open(self.usage_path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(json.dumps(good, sort_keys=True) + "\n")
            handle.write(partial[:40])
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 1)
        self.write_manifest([self.interval("2026-12-01T10:00:00Z", "2026-12-01T10:59:59Z")])

        result = self.run_cli()
        self.assertEqual(result.returncode, 1)
        self.assertIn("incomplete", result.stderr)
        self.assertIn("trailing_partial_line", json.loads(result.stdout)["warnings"])
        self.assertFalse(os.path.exists(self.sql_path))

    def test_preserves_raw_fractional_interval_endpoints(self) -> None:
        start = "2026-12-01T10:15:00.250Z"
        end = "2026-12-01T11:45:00.750Z"
        write_lines(
            self.usage_path,
            [
                audit_record("2026-12-01T10:15:00.250Z", "evt-at-start"),
                audit_record("2026-12-01T10:15:00.251Z", "evt-after-start"),
                audit_record("2026-12-01T11:45:00.750Z", "evt-at-end"),
                audit_record("2026-12-01T11:45:00.751Z", "evt-after-end"),
            ],
        )
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 2)
        self.insert_bucket(ACCOUNT_A, "2026-12-01T11:00:00Z", 2)
        self.write_manifest([self.interval(start, end)])

        _result, report = self.replay()
        self.assertEqual(report["mismatches"], 0)
        self.execute_sql()
        rows = self.interval_rows()
        self.assertEqual({(row["interval_start"], row["interval_end"]) for row in rows}, {(start, end)})
        self.assertEqual(sum(row["unit_count"] for row in rows), 2)

    def test_report_mode_reconciles_without_writing_sql(self) -> None:
        write_lines(self.usage_path, [audit_record("2026-12-01T10:10:00Z", "evt-a")])
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 1)
        self.write_manifest([self.interval("2026-12-01T10:00:00Z", "2026-12-01T10:59:59Z")])

        result = self.run_cli(sql_out=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertTrue(report["audit_complete"])
        self.assertEqual(report["mismatches"], 0)
        self.assertFalse(report["sql_written"])
        self.assertFalse(os.path.exists(self.sql_path))

    def test_rejects_overlapping_manifest_intervals_for_one_account(self) -> None:
        write_lines(self.usage_path, [audit_record("2026-12-01T10:30:00Z", "evt-a")])
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 1)
        self.write_manifest(
            [
                self.interval("2026-12-01T10:00:00Z", "2026-12-01T11:00:00Z"),
                self.interval("2026-12-01T10:30:00Z", "2026-12-01T12:00:00Z"),
            ]
        )

        result = self.run_cli()
        self.assertEqual(result.returncode, 1)
        self.assertIn("overlap", result.stderr)
        self.assertFalse(os.path.exists(self.sql_path))

    def test_requires_a_precise_account_hash_in_the_manifest(self) -> None:
        self.write_manifest([self.interval(account="default")])
        result = self.run_cli()
        self.assertEqual(result.returncode, 1)
        self.assertIn("account", result.stderr)

    def test_refuses_an_interval_whose_earlier_hour_is_missing_from_the_audit(self) -> None:
        write_lines(self.usage_path, [audit_record("2026-12-01T10:00:00Z", "evt-first")])
        self.insert_bucket(ACCOUNT_A, "2026-12-01T09:00:00Z", 1)
        self.insert_bucket(ACCOUNT_A, "2026-12-01T10:00:00Z", 1)
        self.write_manifest([self.interval("2026-12-01T09:00:00Z", "2026-12-01T11:00:00Z")])

        result = self.run_cli()
        self.assertEqual(result.returncode, 1)
        self.assertIn("reconciliation", result.stderr)
        report = json.loads(result.stdout)
        self.assertGreaterEqual(report["mismatches"], 1)
        self.assertFalse(os.path.exists(self.sql_path))


if __name__ == "__main__":
    unittest.main()
