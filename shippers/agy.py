"""Ship AGY planner steps and passive quota snapshots to bilan."""

import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from agy_local import arguments, settings
from common import (
    MAX_PAYLOAD_BYTES,
    MAX_PAYLOAD_ROWS,
    InstanceLock,
    LockHeldError,
    ShipperError,
    atomic_write_json,
    canonical_json_bytes,
    envelope,
    file_identity,
    inspect_source,
    iter_log_lines,
    load_json_file,
    parse_utc_timestamp,
    post_envelope,
    utc_hour_start,
    utc_now_iso,
)

COUNTERS = {"input": "input_tokens", "cached": "cache_read_tokens", "output": "output_tokens"}


def attribution(events, created):
    for instant, account, version in reversed(events):
        if instant <= created:
            return account, version
    return "unattributed", "unknown"


def account_events(directory):
    timeline = load_json_file(directory / "account_timeline.json") or {}
    streams = {}
    for conversation, stream in timeline.get("conversations", {}).items():
        streams[conversation] = sorted(
            (
                parse_utc_timestamp(event["observed_at"]),
                event["account"],
                stream.get("agy_version", "unknown"),
            )
            for event in stream["events"]
        )
    return streams, sorted(event for stream in streams.values() for event in stream)


def add_step(row, record):
    row["unit_count"] += 1
    gap = False
    for column, field in COUNTERS.items():
        count = record.get(field)
        if type(count) is int and count >= 0:
            row[column + "_tokens"] = (row[column + "_tokens"] or 0) + count
            row[column + "_counted"] += 1
        else:
            gap = True
    row["coverage_gaps"] += int(gap)


def new_bucket(machine, account, model, hour, version):
    row = {
        "source": "agy",
        "account": account,
        "model": model,
        "effort": "",
        "actor_kind": "machine",
        "actor_id": machine,
        "bucket_start": hour,
        "unit_count": 0,
        "unit_kind": "step",
        "coverage_gaps": 0,
        "accounting_basis": "agy-transcript-v1",
        "source_version": version,
    }
    for name in ("input", "cached", "output", "uncached", "cache_write", "reasoning"):
        row[name + "_tokens"] = None
        row[name + "_counted"] = 0
    return row


def records(path, cursors, backfill=False):
    key = str(path)
    saved = cursors.get(key, {})
    cursor = saved.get("offset", 0)
    end, identity, restarted = inspect_source(key, cursor, saved.get("identity"))
    for _, _, line in iter_log_lines(key, 0 if restarted or backfill else cursor, end):
        try:
            data = json.loads(line)
        except (ValueError, UnicodeError):
            continue
        if isinstance(data, dict):
            yield data
    cursors[key] = {"identity": identity, "offset": end}


def collect(config, directory, state, roots, backfill):
    timelines, global_events = account_events(directory)
    touched = {}
    for root in roots:
        for path in sorted(
            Path(root).expanduser().glob("*/.system_generated/logs/transcript.jsonl")
        ):
            conversation = path.parents[2].name
            seen = None
            for record in records(path, state["files"], backfill):
                index = record.get("step_index")
                if record.get("type") != "PLANNER_RESPONSE" or type(index) is not int:
                    continue
                if seen is None:
                    seen = set(state["steps"].get(conversation, []))
                if index in seen:
                    continue
                try:
                    created = parse_utc_timestamp(record.get("created_at"))
                except (OverflowError, ValueError):
                    continue
                account, version = attribution(timelines.get(conversation, global_events), created)
                hour = utc_hour_start(created)
                model = str(record.get("model") or "unknown")[:128]
                key = json.dumps([account, config["machine"], model, hour])
                if key not in state["buckets"]:
                    state["buckets"][key] = new_bucket(
                        config["machine"], account, model, hour, version
                    )
                row = state["buckets"][key]
                add_step(row, record)
                touched[key] = row
                seen.add(index)
            if seen is not None:
                state["steps"][conversation] = sorted(seen)
    spool = directory / "quota_spool.jsonl"
    observations = list(records(spool, state["files"])) if spool.exists() else []
    return list(touched.values()), observations


def batches(seq, rows, samples):
    batch = envelope(seq + 1, [])
    count = 0
    size = len(canonical_json_bytes(batch))
    for field, items in (("usage_buckets", rows), ("quota_observations", samples)):
        for item in items:
            weight = 1 + len(item.get("windows", []))
            length = len(canonical_json_bytes(item)) + 1
            if count and (count + weight > MAX_PAYLOAD_ROWS or size + length > MAX_PAYLOAD_BYTES):
                yield batch
                batch = envelope(batch["batch_seq"] + 1, [])
                count, size = 0, len(canonical_json_bytes(batch))
            if weight > MAX_PAYLOAD_ROWS or size + length > MAX_PAYLOAD_BYTES:
                raise ShipperError("one AGY observation exceeds the ingest limit")
            batch[field].append(item)
            count += weight
            size += length
    if count:
        yield batch


def compact_quota_spool(directory, committed):
    spool = directory / "quota_spool.jsonl"
    cursor = committed["files"].get(str(spool))
    if not cursor or not cursor["offset"]:
        return
    try:
        with InstanceLock(str(directory / "capture.lock")):
            stat = spool.stat()
            if stat.st_size == cursor["offset"] and file_identity(stat) == cursor["identity"]:
                # Replacing the file also changes its generation for the next read.
                empty = directory / "quota_spool.empty"
                empty.write_bytes(b"")
                os.replace(empty, spool)
    except (LockHeldError, FileNotFoundError):
        pass


def flush(config, directory, pending, outbox, state_path):
    token = (
        os.getenv("BILAN_AGY_TOKEN") or Path(config["token_file"]).expanduser().read_text().strip()
    )
    for index in range(pending["acked"], len(pending["batches"])):
        batch = pending["batches"][index]
        (directory / "last_attempt").touch()
        post_envelope(config["endpoint"], token, batch)
        pending["acked"] = index + 1
        atomic_write_json(outbox, pending)
    committed = pending["next"]
    committed["last_push_ok_at"] = utc_now_iso()
    committed["last_push_attempt_at"] = datetime.fromtimestamp(
        (directory / "last_attempt").stat().st_mtime, timezone.utc
    ).isoformat()
    atomic_write_json(state_path, committed)
    compact_quota_spool(directory, committed)
    outbox.unlink()
    return committed


def run(args):
    config, directory = settings(args)
    state_path = directory / ".bilan-agy-state.json"
    outbox = directory / "pending.json"
    roots = args.brain_dir or config.get("brain_dirs", ["~/.gemini/antigravity-cli/brain"])
    with InstanceLock(str(directory / "push.lock")):
        state = load_json_file(state_path) or {
            "batch_seq": 0,
            "files": {},
            "steps": {},
            "buckets": {},
        }
        pending = load_json_file(outbox)
        if pending:
            state = flush(config, directory, pending, outbox, state_path)
        previous_files = state["files"].copy()
        rows, samples = collect(config, directory, state, roots, args.backfill)
        queue = list(batches(state["batch_seq"], rows, samples))
        if not queue and not args.no_heartbeat and not pending:
            queue = [envelope(state["batch_seq"] + 1, [])]
        if queue:
            state["batch_seq"] = queue[-1]["batch_seq"]
            pending = {"batches": queue, "acked": 0, "next": state}
            atomic_write_json(outbox, pending)
            flush(config, directory, pending, outbox, state_path)
        elif previous_files != state["files"]:
            atomic_write_json(state_path, state)


if __name__ == "__main__":
    parser = arguments(__doc__)
    parser.add_argument("--brain-dir", action="append")
    parser.add_argument("--no-heartbeat", action="store_true")
    parser.add_argument("--backfill", action="store_true")
    try:
        run(parser.parse_args())
    except LockHeldError:
        pass
    except (OSError, KeyError, ValueError, ShipperError) as exc:
        sys.exit(
            "AGY push failed: "
            + (str(exc) if isinstance(exc, ShipperError) else type(exc).__name__)
        )
