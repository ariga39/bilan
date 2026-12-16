#!/usr/bin/env python3
"""Plan a private offline SQL replay of exact Codex quota intervals.

The upstream ``debitmetre`` gateway writes one canonical ``request`` audit record
per accepted request, timestamped at the end of the request lifecycle. This tool
reads those local records plus a private manifest of quota intervals and an
offline D1 snapshot, then emits SQL that replaces ``usage_interval_totals`` rows
for exactly ``(producer_id, source, account, interval_start, interval_end)``.

Each interval is ``(started_at, ended_at]`` copied verbatim from original quota
observations: requests completed at ``started_at`` are excluded, while a request
completed at ``ended_at`` is included. Requests are grouped per original request
by model, UTC pricing hour, and the Codex ``priceable_flag`` (0..15) defined by
``weekly-usage.ts``. The first and last UTC hours may therefore be partial; they
are real aggregates over the request timestamps, never prorated hourly buckets.

Audit completeness is measured before replacement. For every UTC hour touched
by a manifest interval, the full-hour audit unit count must equal the existing
``usage_buckets`` count for that producer/source/account/unit kind/accounting
basis. Boundary hours are reconciled over the whole hour, while only the
``(started_at, ended_at]`` slice is written. A trailing partial line, malformed
record, rotation gap, conflicting duplicate record, truncated rotation, changed
rotation, or any reconciliation mismatch refuses to write SQL. The plan also
embeds snapshot guards so a stale D1 snapshot aborts the import atomically.

The manifest is private JSON and identifies exact quota observations; its raw
endpoints are copied into ``interval_start`` / ``interval_end`` unchanged::

    {
      "schema_version": 1,
      "intervals": [
        {
          "account": "<lowercase sha256 account hash>",
          "started_at": "2026-11-02T00:00:00Z",
          "ended_at": "2026-11-05T12:34:56Z"
        }
      ]
    }

``ended_at`` may also be spelled ``projection_basis_ended_at`` and the
``interval_start`` / ``interval_end`` aliases are accepted. Intervals for one
account must not overlap.

Only compact aggregates leave this program. Event ids, prompts, raw requests,
machine names, and credentials are never written to the SQL or report.
"""

from __future__ import annotations

import argparse
import bisect
import gzip
import hashlib
import json
import os
import re
import sqlite3
import sys
import tempfile
from collections import defaultdict
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, Iterator, Optional

if __package__:
    from .common import (  # type: ignore[import-not-found]
        ShipperError,
        inspect_source,
        iter_log_lines,
        parse_utc_timestamp,
        utc_hour_start,
        utc_now_iso,
    )
    from .debitmetre import (  # type: ignore[import-not-found]
        ACCOUNTING_BASIS,
        ACCOUNT_HASH,
        TOKEN_COLUMNS,
        _add_token,
        _failed_without_usage,
        _label_model,
        _new_accumulator,
        _token_value,
    )
else:
    from common import (  # type: ignore[no-redef]
        ShipperError,
        inspect_source,
        iter_log_lines,
        parse_utc_timestamp,
        utc_hour_start,
        utc_now_iso,
    )
    from debitmetre import (  # type: ignore[no-redef]
        ACCOUNTING_BASIS,
        ACCOUNT_HASH,
        TOKEN_COLUMNS,
        _add_token,
        _failed_without_usage,
        _label_model,
        _new_accumulator,
        _token_value,
    )

SOURCE = "codex"
UNIT_KIND = "request"
SOURCE_VERSION = "1"
INTERVAL_TOKEN_COLUMNS = tuple(
    column
    for column in TOKEN_COLUMNS
    if column[0] in ("input_tokens", "cached_tokens", "cache_write_tokens", "output_tokens")
)

INTERVAL_COLUMNS = (
    "producer_id",
    "source",
    "account",
    "model",
    "unit_kind",
    "accounting_basis",
    "interval_start",
    "interval_end",
    "bucket_start",
    "priceable_flag",
    "unit_count",
    "coverage_gaps",
    "input_tokens",
    "input_counted",
    "cached_tokens",
    "cached_counted",
    "cache_write_tokens",
    "cache_write_counted",
    "output_tokens",
    "output_counted",
    "source_version",
    "batch_seq",
    "updated_at",
)

WARNING_TRAILING_PARTIAL = "trailing_partial_line"
WARNING_MALFORMED = "malformed_line"
WARNING_ROTATION_GAP = "rotation_gap"


@dataclass(frozen=True)
class AuditFile:
    path: str
    name: str
    compressed: bool
    active: bool


@dataclass(frozen=True)
class Interval:
    index: int
    account: str
    started_at_raw: str
    ended_at_raw: str
    started_at: datetime
    ended_at: datetime
    hours: tuple[tuple[str, datetime], ...]


def _warn(message: str) -> None:
    print("debitmetre-intervals: %s" % message, file=sys.stderr)


def _hour_floor(value: datetime) -> datetime:
    return value.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)


def _hour_starts(start: datetime, end: datetime) -> tuple[tuple[str, datetime], ...]:
    current = _hour_floor(start)
    last = _hour_floor(end)
    hours: list[tuple[str, datetime]] = []
    while current <= last:
        hours.append((current.strftime("%Y-%m-%dT%H:00:00Z"), current))
        current += timedelta(hours=1)
    return tuple(hours)


def _load_manifest(path: str) -> list[Interval]:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            raw = json.load(handle)
    except FileNotFoundError as exc:
        raise ShipperError("manifest not found") from exc
    except (OSError, ValueError) as exc:
        raise ShipperError("cannot read manifest: %s" % exc.__class__.__name__) from exc
    if not isinstance(raw, dict) or raw.get("schema_version") != 1:
        raise ShipperError("unsupported manifest schema")
    entries = raw.get("intervals")
    if not isinstance(entries, list) or not entries:
        raise ShipperError("manifest contains no intervals")

    intervals: list[Interval] = []
    for index, entry in enumerate(entries):
        if not isinstance(entry, dict):
            raise ShipperError("manifest interval %d is not an object" % index)
        account = entry.get("account")
        if not isinstance(account, str) or ACCOUNT_HASH.fullmatch(account) is None:
            raise ShipperError(
                "manifest interval %d requires a lowercase hexadecimal account hash" % index
            )
        started_at_raw = entry.get("started_at", entry.get("interval_start"))
        ended_at_raw = entry.get(
            "ended_at", entry.get("interval_end", entry.get("projection_basis_ended_at"))
        )
        try:
            started_at = parse_utc_timestamp(started_at_raw)
            ended_at = parse_utc_timestamp(ended_at_raw)
        except ValueError as exc:
            raise ShipperError("manifest interval %d has an invalid UTC endpoint" % index) from exc
        if started_at >= ended_at:
            raise ShipperError("manifest interval %d is not a forward interval" % index)
        intervals.append(
            Interval(
                index=index,
                account=account,
                started_at_raw=str(started_at_raw),
                ended_at_raw=str(ended_at_raw),
                started_at=started_at,
                ended_at=ended_at,
                hours=_hour_starts(started_at, ended_at),
            )
        )

    by_account: Dict[str, list[Interval]] = defaultdict(list)
    for interval in intervals:
        by_account[interval.account].append(interval)
    for account_intervals in by_account.values():
        account_intervals.sort(key=lambda item: item.started_at)
        for previous, current in zip(account_intervals, account_intervals[1:]):
            if current.started_at < previous.ended_at:
                raise ShipperError("manifest intervals overlap for one account")
    return intervals


def _discover_audit_files(roots: Iterable[str]) -> tuple[list[AuditFile], set[str]]:
    entries: list[AuditFile] = []
    warnings: set[str] = set()
    seen: set[str] = set()

    for root in roots:
        absolute = os.path.abspath(root)
        directory = os.path.dirname(absolute)
        base = os.path.basename(absolute)
        found = False

        if os.path.isfile(absolute):
            identity = os.path.realpath(absolute)
            if identity not in seen:
                seen.add(identity)
                entries.append(AuditFile(absolute, base, False, True))
            found = True

        pattern = re.compile(r"^" + re.escape(base) + r"\.(\d+)(\.gz)?$")
        numbers: set[int] = set()
        archives: list[tuple[int, bool, str, str]] = []
        try:
            names = os.listdir(directory)
        except FileNotFoundError:
            names = []
        for name in names:
            match = pattern.match(name)
            if match is None:
                continue
            path = os.path.join(directory, name)
            if not os.path.isfile(path):
                continue
            number = int(match.group(1))
            compressed = match.group(2) is not None
            numbers.add(number)
            archives.append((number, compressed, path, name))

        if numbers:
            found = True
            ordered_numbers = sorted(numbers)
            if ordered_numbers[0] != 1 or any(
                current != previous + 1
                for previous, current in zip(ordered_numbers, ordered_numbers[1:])
            ):
                warnings.add(WARNING_ROTATION_GAP)
            for number, compressed, path, name in sorted(archives):
                identity = os.path.realpath(path)
                if identity in seen:
                    continue
                seen.add(identity)
                entries.append(AuditFile(path, name, compressed, False))

        if not found:
            raise ShipperError("usage log not found; nothing to replay")

    return entries, warnings


def _iter_entry_lines(entry: AuditFile, warnings: set[str]) -> Iterator[bytes]:
    if entry.active:
        extent, identity, _restarted = inspect_source(entry.path, 0, None)
        if os.path.getsize(entry.path) > extent:
            warnings.add(WARNING_TRAILING_PARTIAL)
        for _start, _end, raw in iter_log_lines(entry.path, 0, extent):
            yield raw
        new_extent, new_identity, restarted = inspect_source(entry.path, 0, identity)
        if restarted or new_identity != identity or new_extent != extent:
            raise ShipperError("audit log changed while replaying; retrying is required")
        return

    before = os.stat(entry.path)

    if entry.compressed:
        try:
            with gzip.open(entry.path, "rb") as handle:
                for raw in handle:
                    if not raw.endswith(b"\n"):
                        raise ShipperError("audit rotation %s is truncated" % entry.name)
                    yield raw
        except (OSError, EOFError) as exc:
            raise ShipperError(
                "audit rotation %s could not be read completely" % entry.name
            ) from exc
    else:
        try:
            with open(entry.path, "rb") as handle:
                for raw in handle:
                    if not raw.endswith(b"\n"):
                        raise ShipperError("audit rotation %s is truncated" % entry.name)
                    yield raw
        except OSError as exc:
            raise ShipperError(
                "audit rotation %s could not be read completely" % entry.name
            ) from exc

    after = os.stat(entry.path)
    if (
        before.st_size,
        before.st_mtime_ns,
        before.st_dev,
        before.st_ino,
    ) != (
        after.st_size,
        after.st_mtime_ns,
        after.st_dev,
        after.st_ino,
    ):
        raise ShipperError("audit rotation %s changed while replaying" % entry.name)


def _parse_line(raw: bytes) -> tuple[str, Optional[dict[str, Any]]]:
    if raw.endswith(b"\r"):
        raw = raw[:-1]
    if not raw.strip():
        return "malformed", None
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return "malformed", None
    if not isinstance(value, dict):
        return "malformed", None
    if value.get("kind") != "request":
        return "ignored", None
    if value.get("schema_version") != 1:
        return "malformed", None
    try:
        parse_utc_timestamp(value.get("timestamp"))
    except ValueError:
        return "malformed", None
    event_id = value.get("event_id")
    if not isinstance(event_id, str) or not event_id:
        return "malformed", None
    return "request", value


def _fingerprint(record: dict[str, Any]) -> bytes:
    canonical = json.dumps(
        record, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    return hashlib.sha256(canonical).digest()


def _priceable_flag(record: dict[str, Any]) -> int:
    """Return the 0..15 Codex priceability bits for one original request.

    This mirrors the ``priceable`` SQL expression in ``weekly-usage.ts`` with
    Codex's cache-included and required cache-write policies. Base bit 1 needs
    complete input and output counters; cache bits are added only when that
    cache counter is complete and internally consistent with input.
    """

    usage = record.get("usage")
    if not isinstance(usage, dict):
        return 0
    input_total = _token_value(usage.get("input_total"))
    output_total = _token_value(usage.get("output_total"))
    if input_total is None or output_total is None:
        return 0
    cached = _token_value(usage.get("cache_read"))
    cache_write = _token_value(usage.get("cache_write"))
    complete_read = cached is not None
    complete_write = cache_write is not None
    flag = 1
    if complete_read and cached <= input_total:
        flag += 2
    if complete_write and cache_write <= input_total:
        flag += 4
    if complete_read and complete_write and cached + cache_write <= input_total:
        flag += 8
    return flag


def _accumulate(accumulator: Dict[str, Any], record: dict[str, Any]) -> None:
    accumulator["unit_count"] += 1
    usage = record.get("usage")
    if not isinstance(usage, dict):
        accumulator["coverage_gaps"] += 1
        return
    missing = False
    for payload_column, usage_field, counted_column in TOKEN_COLUMNS:
        value = _token_value(usage.get(usage_field))
        if value is None:
            missing = True
        else:
            _add_token(accumulator, payload_column, counted_column, value)
    if missing:
        accumulator["coverage_gaps"] += 1


def _account_index(
    intervals: list[Interval],
) -> Dict[str, tuple[list[Interval], list[datetime]]]:
    by_account: Dict[str, list[Interval]] = defaultdict(list)
    for interval in intervals:
        by_account[interval.account].append(interval)
    index: Dict[str, tuple[list[Interval], list[datetime]]] = {}
    for account, account_intervals in by_account.items():
        account_intervals.sort(key=lambda item: item.started_at)
        index[account] = (
            account_intervals,
            [item.started_at for item in account_intervals],
        )
    return index


def _find_interval(
    lookup: tuple[list[Interval], list[datetime]], timestamp: datetime
) -> Optional[Interval]:
    intervals, starts = lookup
    position = bisect.bisect_left(starts, timestamp) - 1
    if position < 0:
        return None
    interval = intervals[position]
    if timestamp <= interval.ended_at:
        return interval
    return None


@dataclass
class ScanResult:
    groups: Dict[tuple[int, str, str, int], Dict[str, Any]]
    hour_counts: Dict[tuple[str, str], int]
    requests: int
    duplicates: int
    unattributed: int
    outside_manifest: int
    earliest: Optional[datetime]
    latest: Optional[datetime]
    warnings: set[str]


def _scan(
    files: Iterable[AuditFile],
    intervals: list[Interval],
) -> ScanResult:
    index = _account_index(intervals)
    groups: Dict[tuple[int, str, str, int], Dict[str, Any]] = {}
    hour_counts: Dict[tuple[str, str], int] = defaultdict(int)
    seen: Dict[str, bytes] = {}
    warnings: set[str] = set()
    requests = 0
    duplicates = 0
    unattributed = 0
    outside_manifest = 0
    malformed = False
    earliest: Optional[datetime] = None
    latest: Optional[datetime] = None

    for entry in files:
        for raw in _iter_entry_lines(entry, warnings):
            status, record = _parse_line(raw)
            if status != "request":
                if status == "malformed":
                    malformed = True
                continue
            assert record is not None
            timestamp = parse_utc_timestamp(record.get("timestamp"))
            event_id = record["event_id"]
            fingerprint = _fingerprint(record)
            previous = seen.get(event_id)
            if previous is not None:
                if previous != fingerprint:
                    raise ShipperError(
                        "audit conflict while replaying; refusing to write SQL"
                    )
                duplicates += 1
                continue
            seen[event_id] = fingerprint
            requests += 1
            if earliest is None or timestamp < earliest:
                earliest = timestamp
            if latest is None or timestamp > latest:
                latest = timestamp

            if _failed_without_usage(record):
                continue
            account = record.get("account_hash")
            if not isinstance(account, str) or ACCOUNT_HASH.fullmatch(account) is None:
                unattributed += 1
                continue
            lookup = index.get(account)
            if lookup is None:
                outside_manifest += 1
                continue

            hour = utc_hour_start(timestamp)
            hour_counts[(account, hour)] += 1

            interval = _find_interval(lookup, timestamp)
            if interval is None:
                continue
            flag = _priceable_flag(record)
            key = (interval.index, hour, _label_model(record.get("model")), flag)
            accumulator = groups.get(key)
            if accumulator is None:
                accumulator = _new_accumulator()
                groups[key] = accumulator
            _accumulate(accumulator, record)

    if malformed:
        warnings.add(WARNING_MALFORMED)
    return ScanResult(
        groups=groups,
        hour_counts=dict(hour_counts),
        requests=requests,
        duplicates=duplicates,
        unattributed=unattributed,
        outside_manifest=outside_manifest,
        earliest=earliest,
        latest=latest,
        warnings=warnings,
    )


def _read_existing_hour_counts(
    snapshot: str, producer_id: str
) -> Dict[tuple[str, str], int]:
    try:
        with closing(
            sqlite3.connect(Path(snapshot).resolve().as_uri() + "?mode=ro", uri=True)
        ) as database:
            rows = database.execute(
                """SELECT account, bucket_start, SUM(unit_count)
                   FROM usage_buckets
                   WHERE producer_id = ? AND source = ? AND unit_kind = ?
                     AND accounting_basis = ?
                   GROUP BY account, bucket_start""",
                (producer_id, SOURCE, UNIT_KIND, ACCOUNTING_BASIS),
            )
            return {
                (str(account), str(bucket)): int(total or 0)
                for account, bucket, total in rows
            }
    except sqlite3.Error as exc:
        raise ShipperError("cannot read snapshot: %s" % exc.__class__.__name__) from exc


def _reconcile(
    intervals: list[Interval],
    hour_counts: Dict[tuple[str, str], int],
    existing: Dict[tuple[str, str], int],
) -> tuple[int, list[dict[str, Any]]]:
    checked = 0
    mismatches: list[dict[str, Any]] = []
    for interval in intervals:
        for hour, _hour_datetime in interval.hours:
            checked += 1
            audit_count = hour_counts.get((interval.account, hour), 0)
            existing_count = existing.get((interval.account, hour), 0)
            if audit_count != existing_count:
                mismatches.append(
                    {
                        "interval_index": interval.index,
                        "bucket_start": hour,
                        "audit_unit_count": audit_count,
                        "existing_unit_count": existing_count,
                    }
                )
    return checked, mismatches


def _sql_value(value: Any) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, int) and not isinstance(value, bool):
        return str(value)
    return "CAST(X'%s' AS TEXT)" % str(value).encode("utf-8").hex()


def _guard_statement(producer_id: str, account: str, hour: str, count: int) -> str:
    return (
        "INSERT INTO usage_interval_totals (producer_id) SELECT NULL WHERE "
        "(SELECT COALESCE(SUM(unit_count), 0) FROM usage_buckets WHERE "
        "producer_id = %s AND source = %s AND account = %s AND unit_kind = %s "
        "AND accounting_basis = %s AND bucket_start = %s) IS NOT %s;"
        % (
            _sql_value(producer_id),
            _sql_value(SOURCE),
            _sql_value(account),
            _sql_value(UNIT_KIND),
            _sql_value(ACCOUNTING_BASIS),
            _sql_value(hour),
            _sql_value(count),
        )
    )


def _interval_rows(
    intervals: list[Interval],
    groups: Dict[tuple[int, str, str, int], Dict[str, Any]],
    producer_id: str,
    updated_at: str,
) -> Dict[int, list[dict[str, Any]]]:
    rows: Dict[int, list[dict[str, Any]]] = defaultdict(list)
    for (interval_index, hour, model, flag), accumulator in sorted(groups.items()):
        interval = intervals[interval_index]
        row: Dict[str, Any] = {
            "producer_id": producer_id,
            "source": SOURCE,
            "account": interval.account,
            "model": model,
            "unit_kind": UNIT_KIND,
            "accounting_basis": ACCOUNTING_BASIS,
            "interval_start": interval.started_at_raw,
            "interval_end": interval.ended_at_raw,
            "bucket_start": hour,
            "priceable_flag": flag,
            "unit_count": accumulator["unit_count"],
            "coverage_gaps": accumulator["coverage_gaps"],
            "source_version": SOURCE_VERSION,
            "batch_seq": 0,
            "updated_at": updated_at,
        }
        for payload_column, _usage_field, counted_column in INTERVAL_TOKEN_COLUMNS:
            row[payload_column] = accumulator[payload_column]
            row[counted_column] = accumulator[counted_column]
        rows[interval_index].append(row)
    return rows


def _replace_statements(
    intervals: list[Interval],
    rows_by_interval: Dict[int, list[dict[str, Any]]],
    producer_id: str,
    existing: Dict[tuple[str, str], int],
) -> list[str]:
    statements: list[str] = []
    guarded: set[tuple[str, str]] = set()
    for interval in intervals:
        for hour, _hour_datetime in interval.hours:
            key = (interval.account, hour)
            if key in guarded:
                continue
            guarded.add(key)
            statements.append(
                _guard_statement(
                    producer_id,
                    interval.account,
                    hour,
                    existing.get(key, 0),
                )
            )

    for interval in intervals:
        statements.append(
            "DELETE FROM usage_interval_totals WHERE "
            "producer_id = %s AND source = %s AND account = %s "
            "AND interval_start = %s AND interval_end = %s "
            "AND unit_kind = %s AND accounting_basis = %s;"
            % (
                _sql_value(producer_id),
                _sql_value(SOURCE),
                _sql_value(interval.account),
                _sql_value(interval.started_at_raw),
                _sql_value(interval.ended_at_raw),
                _sql_value(UNIT_KIND),
                _sql_value(ACCOUNTING_BASIS),
            )
        )
        for row in rows_by_interval.get(interval.index, []):
            statements.append(
                "INSERT INTO usage_interval_totals (%s) VALUES (%s);"
                % (
                    ", ".join(INTERVAL_COLUMNS),
                    ", ".join(_sql_value(row[column]) for column in INTERVAL_COLUMNS),
                )
            )
    return statements


def _write_plan(path: str, statements: list[str]) -> None:
    absolute = os.path.abspath(path)
    directory = os.path.dirname(absolute)
    fd, temporary = tempfile.mkstemp(prefix=".bilan-interval-", dir=directory)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as output:
            output.write("\n".join(statements) + "\n")
            output.flush()
            os.fsync(output.fileno())
        os.link(temporary, absolute)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Plan a private offline SQL replay of exact debitmetre intervals.",
    )
    parser.add_argument(
        "--usage-file",
        action="append",
        required=True,
        help="active usage.jsonl; repeat for another retired log root",
    )
    parser.add_argument(
        "--manifest",
        required=True,
        help="private JSON manifest with account and exact interval endpoints",
    )
    parser.add_argument(
        "--snapshot",
        required=True,
        help="offline SQLite D1 snapshot used for hourly reconciliation and guards",
    )
    parser.add_argument(
        "--producer-id",
        required=True,
        help="existing internal producer identity used by the hourly usage rows",
    )
    parser.add_argument(
        "--sql-out",
        help="new private SQL file to publish (omit for report only)",
    )
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not args.producer_id.strip():
        parser.error("--producer-id must not be empty")

    try:
        intervals = _load_manifest(args.manifest)
        files, warnings = _discover_audit_files(args.usage_file)
        scan = _scan(files, intervals)
        warnings |= scan.warnings
        existing = _read_existing_hour_counts(args.snapshot, args.producer_id)
        reconciled_hours, mismatches = _reconcile(intervals, scan.hour_counts, existing)

        audit_complete = not warnings
        complete = audit_complete and not mismatches

        rows_by_interval = _interval_rows(
            intervals, scan.groups, args.producer_id, utc_now_iso()
        )
        total_rows = sum(len(rows) for rows in rows_by_interval.values())
        sql_written = False
        if complete and args.sql_out:
            statements = _replace_statements(
                intervals, rows_by_interval, args.producer_id, existing
            )
            _write_plan(args.sql_out, statements)
            sql_written = True

        report: Dict[str, Any] = {
            "source": SOURCE,
            "intervals": len(intervals),
            "earliest_request_at": scan.earliest.isoformat().replace("+00:00", "Z")
            if scan.earliest is not None
            else None,
            "latest_request_at": scan.latest.isoformat().replace("+00:00", "Z")
            if scan.latest is not None
            else None,
            "reconciled_hours": reconciled_hours,
            "mismatches": len(mismatches),
            "mismatch_details": mismatches[:50],
            "rows": total_rows,
            "requests": scan.requests,
            "duplicates": scan.duplicates,
            "unattributed_requests": scan.unattributed,
            "outside_manifest_requests": scan.outside_manifest,
            "audit_complete": audit_complete,
            "warnings": sorted(warnings),
            "sql_written": sql_written,
        }
    except ShipperError as exc:
        _warn(str(exc))
        return 1
    except (OSError, sqlite3.Error) as exc:
        _warn("local I/O failure: %s" % exc.__class__.__name__)
        return 1

    print(json.dumps(report, sort_keys=True))
    if not complete:
        _warn("refusing to write SQL; audit incomplete or reconciliation failed")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
