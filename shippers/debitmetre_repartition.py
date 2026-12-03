#!/usr/bin/env python3
"""Plan the one-off Codex account cutover from private offline inputs."""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import tempfile
from collections import defaultdict
from contextlib import closing
from pathlib import Path

if __package__:
    from .common import inspect_source, parse_utc_timestamp, utc_hour_start
    from .debitmetre import ACCOUNTING_BASIS, TOKEN_COLUMNS, _backfill_rows
else:
    from common import inspect_source, parse_utc_timestamp, utc_hour_start
    from debitmetre import ACCOUNTING_BASIS, TOKEN_COLUMNS, _backfill_rows


KEY = ("actor_id", "model", "effort", "bucket_start")
TOTALS = ("unit_count", "coverage_gaps") + tuple(
    name for column, _, counted in TOKEN_COLUMNS for name in (column, counted)
)


def bucket_key(row):
    return tuple(row[column] for column in KEY)


def totals(rows):
    # SQLite SUM semantics: a wholly unmeasured token column stays NULL.
    return tuple(
        sum(values) if (values := [row[column] for row in rows if row[column] is not None]) else None
        for column in TOTALS
    )


def account_totals(rows):
    return {row["account"]: tuple(row[column] for column in TOTALS) for row in rows}


def sql_value(value):
    if value is None:
        return "NULL"
    if isinstance(value, int):
        return str(value)
    # UTF-8 hex literals safely handle quotes, line breaks, and embedded NULs.
    return "CAST(X'%s' AS TEXT)" % value.encode("utf-8").hex()


def equals(columns, row):
    return " AND ".join(f"{column} IS {sql_value(row[column])}" for column in columns)


def replacement_sql(old, rows):
    identity = ("producer_id", "source", "actor_kind", *KEY)
    same_bucket = equals(identity, old)
    same_old_row = equals(old.keys(), old)
    # Fail an import on a stale snapshot before touching this key. D1 rolls
    # back the preceding statements in the same file if the guard fires.
    yield (
        "INSERT INTO usage_buckets (unit_count) SELECT NULL WHERE "
        f"NOT EXISTS (SELECT 1 FROM usage_buckets WHERE {same_old_row}) "
        f"OR EXISTS (SELECT 1 FROM usage_buckets WHERE {same_bucket} AND account <> 'default');"
    )
    yield f"DELETE FROM usage_buckets WHERE {same_old_row};"
    for row in rows:
        stored = dict(old) | row
        yield (
            f"INSERT INTO usage_buckets ({', '.join(stored)}) VALUES "
            f"({', '.join(sql_value(value) for value in stored.values())});"
        )


def write_plan(path, statements):
    # Publish only a complete file. A partial file could omit the inserts
    # after a DELETE, and an existing plan might still be in operator use.
    fd, temporary = tempfile.mkstemp(prefix=".bilan-codex-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as output:
            output.write("\n".join(statements) + "\n")
            output.flush()
            os.fsync(output.fileno())
        os.link(temporary, path)
    finally:
        os.unlink(temporary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--usage-file", type=Path, required=True, help="completed upstream backfill")
    parser.add_argument("--snapshot", type=Path, required=True, help="offline SQLite D1 snapshot")
    parser.add_argument("--producer-id", required=True)
    parser.add_argument("--closed-before", required=True, help="exclusive UTC hour boundary")
    parser.add_argument("--sql-out", type=Path, help="new private SQL file (omit for report only)")
    args = parser.parse_args()

    try:
        cutoff = utc_hour_start(parse_utc_timestamp(args.closed_before))
    except ValueError:
        parser.error("--closed-before must be an aligned UTC hour ending in Z")
    if cutoff != args.closed_before:
        parser.error("--closed-before must be an aligned UTC hour ending in Z")

    try:
        extent, _, _ = inspect_source(str(args.usage_file), 0, None)
        staged = defaultdict(list)
        for row in _backfill_rows(str(args.usage_file), extent):
            if row["bucket_start"] < cutoff:
                staged[bucket_key(row)].append(row)

        existing = defaultdict(list)
        with closing(sqlite3.connect(args.snapshot.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            db.row_factory = sqlite3.Row
            for row in db.execute(
                """SELECT * FROM usage_buckets
                   WHERE producer_id = ? AND source = 'codex' AND actor_kind = 'machine'
                     AND bucket_start < ?
                   ORDER BY bucket_start, actor_id, model, effort, account""",
                (args.producer_id, cutoff),
            ):
                existing[bucket_key(row)].append(row)

        report = dict(replace=0, verified=0, unmatched=0, requests_to_replace=0)
        statements = []
        for key, old in existing.items():
            rows = staged.get(key, [])
            if not any(row["account"] != "default" for row in rows):
                report["unmatched"] += 1
            elif any(row["unit_kind"] != "request" or row["accounting_basis"] != ACCOUNTING_BASIS
                     for row in old):
                report["unmatched"] += 1
            elif account_totals(old) == account_totals(rows):
                report["verified"] += 1
            elif len(old) == 1 and old[0]["account"] == "default" and totals(old) == totals(rows):
                report["replace"] += 1
                report["requests_to_replace"] += old[0]["unit_count"]
                if args.sql_out:
                    statements.extend(replacement_sql(old[0], rows))
            else:
                report["unmatched"] += 1

        if statements:
            write_plan(args.sql_out, statements)
    except (OSError, sqlite3.Error) as exc:
        parser.exit(1, f"cutover planning failed ({type(exc).__name__})\n")

    print(json.dumps(report))


if __name__ == "__main__":
    main()
