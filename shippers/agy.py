"""Ship AGY planner steps and passive quota snapshots to bilan."""

import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from git_repo import UNATTRIBUTED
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


def attribution(events, created, default=("unattributed", "unknown")):
    for instant, key, detail in reversed(events):
        if instant <= created:
            return key, detail
    return default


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


def apply_repo_policy(row, excluded, hosts):
    key, kind = row["repo_key"], row["repo_match_kind"]
    if kind in ("remote", "alias") and key.lower() in excluded:
        return "__excluded__", "excluded"
    if kind == "remote":
        host = key.split("/", 1)[0] if key.count("/") == 2 else "github.com"
        if host not in hosts:
            return "__local__", "local_no_remote"
    return key, kind


def repo_events(directory, excluded, hosts):
    timeline = load_json_file(directory / "repo_timeline.json") or {}
    return {
        conversation: sorted(
            (
                parse_utc_timestamp(event["observed_at"]),
                *apply_repo_policy(event, excluded, hosts),
            )
            for event in stream["events"]
        )
        for conversation, stream in timeline.get("conversations", {}).items()
    }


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


def new_bucket(machine, model, hour, version, **dimension):
    row = {
        "source": "agy",
        **dimension,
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


def cursor_key(path):
    return "sha256:" + hashlib.sha256(os.fsencode(path)).hexdigest()


def anonymize_cursors(state):
    state["files"] = {
        key if key.startswith("sha256:") else cursor_key(key): cursor
        for key, cursor in state["files"].items()
    }


def records(path, cursors, backfill=False):
    key = cursor_key(path)
    saved = cursors.get(key, {})
    cursor = saved.get("offset", 0)
    end, identity, restarted = inspect_source(str(path), cursor, saved.get("identity"))
    for _, _, line in iter_log_lines(str(path), 0 if restarted or backfill else cursor, end):
        try:
            data = json.loads(line)
        except (ValueError, UnicodeError):
            continue
        if isinstance(data, dict):
            yield data
    cursors[key] = {"identity": identity, "offset": end}


def reclassify_buckets(buckets, excluded, hosts):
    # Move previously shipped totals even if their transcripts have been removed.
    touched = {}
    for key, row in list(buckets.items()):
        repo, kind = apply_repo_policy(row, excluded, hosts)
        if repo == row["repo_key"]:
            continue
        machine, model, hour = row["actor_id"], row["model"], row["bucket_start"]
        touched[key] = new_bucket(
            machine,
            model,
            hour,
            row["source_version"],
            repo_key=row["repo_key"],
            repo_match_kind=row["repo_match_kind"],
        )
        del buckets[key]
        target = json.dumps([machine, repo, model, hour])
        if target not in buckets:
            buckets[target] = dict(row, repo_key=repo, repo_match_kind=kind)
        else:
            total = buckets[target]
            for field, value in row.items():
                if value is None:
                    continue
                if field in ("unit_count", "coverage_gaps") or field.endswith(
                    ("_tokens", "_counted")
                ):
                    total[field] = value if total[field] is None else total[field] + value
        touched[target] = buckets[target]
    return touched


def collect(config, directory, state, roots, backfill):
    timelines, global_events = account_events(directory)
    machine = config["machine"]
    ship_repos = state["ship_repo_usage"]
    repo_touched = {}
    if ship_repos:
        excluded = {key.lower() for key in config.get("exclude_repos", [])}
        hosts = set(config.get("allowed_hosts", ["github.com"]))
        repos = repo_events(directory, excluded, hosts)
        boundary = config.get("repo_cutover_at") or state.get("repo_cutover_at")
        if not boundary:
            first = min((events[0][0] for events in repos.values() if events), default=None)
            boundary = first.isoformat() if first else utc_now_iso()
            state["repo_cutover_at"] = boundary
        cutover = parse_utc_timestamp(boundary)
        state.setdefault("repo_steps", {})
        buckets = state.setdefault("repo_buckets", {})
        repo_touched = reclassify_buckets(buckets, excluded, hosts)
    touched = {}
    for root in roots:
        for path in sorted(
            Path(root).expanduser().glob("*/.system_generated/logs/transcript.jsonl")
        ):
            conversation = path.parents[2].name
            seen = None
            replay = backfill or (ship_repos and conversation not in state["repo_steps"])
            for record in records(path, state["files"], replay):
                index = record.get("step_index")
                if record.get("type") != "PLANNER_RESPONSE" or type(index) is not int:
                    continue
                if seen is None:
                    seen = set(state["steps"].get(conversation, []))
                    if ship_repos:
                        repo_seen = set(state["repo_steps"].get(conversation, []))
                if index in seen and (not ship_repos or index in repo_seen):
                    continue
                try:
                    created = parse_utc_timestamp(record.get("created_at"))
                except (OverflowError, ValueError):
                    continue
                account, version = attribution(timelines.get(conversation, global_events), created)
                hour = utc_hour_start(created)
                model = str(record.get("model") or "unknown")[:128]
                if index not in seen:
                    key = json.dumps([account, machine, model, hour])
                    if key not in state["buckets"]:
                        state["buckets"][key] = new_bucket(
                            machine, model, hour, version, account=account
                        )
                    touched[key] = state["buckets"][key]
                    add_step(touched[key], record)
                    seen.add(index)
                if ship_repos and created >= cutover and index not in repo_seen:
                    repo, kind = attribution(repos.get(conversation, ()), created, UNATTRIBUTED)
                    key = json.dumps([machine, repo, model, hour])
                    if key not in state["repo_buckets"]:
                        state["repo_buckets"][key] = new_bucket(
                            machine, model, hour, version, repo_key=repo, repo_match_kind=kind
                        )
                    repo_touched[key] = state["repo_buckets"][key]
                    add_step(repo_touched[key], record)
                    repo_seen.add(index)
            if seen is None:
                continue
            state["steps"][conversation] = sorted(seen)
            if ship_repos:
                state["repo_steps"][conversation] = sorted(repo_seen)
    spool = directory / "quota_spool.jsonl"
    observations = list(records(spool, state["files"])) if spool.exists() else []
    return list(touched.values()), list(repo_touched.values()), observations


def array_overhead(batch, field):
    if field not in batch:
        return len(canonical_json_bytes({field: []})) - 1  # Replace braces with a comma.
    return 1 if batch[field] else 0


def batches(seq, rows, repo_rows, samples):
    batch = envelope(seq + 1, [])
    count = 0
    size = len(canonical_json_bytes(batch))
    for field, items in (
        ("usage_buckets", rows),
        ("repo_usage_buckets", repo_rows),
        ("quota_observations", samples),
    ):
        for item in items:
            weight = 1 + len(item.get("windows", []))
            item_size = len(canonical_json_bytes(item))
            length = item_size + array_overhead(batch, field)
            if count and (count + weight > MAX_PAYLOAD_ROWS or size + length > MAX_PAYLOAD_BYTES):
                yield batch
                batch = envelope(batch["batch_seq"] + 1, [])
                count, size = 0, len(canonical_json_bytes(batch))
                length = item_size + array_overhead(batch, field)
            if weight > MAX_PAYLOAD_ROWS or size + length > MAX_PAYLOAD_BYTES:
                raise ShipperError("one AGY observation exceeds the ingest limit")
            batch.setdefault(field, []).append(item)
            count += weight
            size += length
    if count:
        yield batch


def compact_quota_spool(directory, committed):
    spool = directory / "quota_spool.jsonl"
    cursor = committed["files"].get(cursor_key(spool))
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
            anonymize_cursors(pending["next"])
            state = flush(config, directory, pending, outbox, state_path)
        previous_files = state["files"]
        previous_cutover = state.get("repo_cutover_at")
        anonymize_cursors(state)
        was_enabled = state.get("ship_repo_usage")
        enabled = bool(config.get("ship_repo_usage", False))
        state["ship_repo_usage"] = enabled
        replay = args.backfill or (enabled and not was_enabled)
        rows, repo_rows, samples = collect(config, directory, state, roots, replay)
        queue = list(batches(state["batch_seq"], rows, repo_rows, samples))
        if not queue and not args.no_heartbeat and not pending:
            queue = [envelope(state["batch_seq"] + 1, [])]
        if queue:
            state["batch_seq"] = queue[-1]["batch_seq"]
            pending = {"batches": queue, "acked": 0, "next": state}
            atomic_write_json(outbox, pending)
            flush(config, directory, pending, outbox, state_path)
        elif (
            previous_files != state["files"]
            or previous_cutover != state.get("repo_cutover_at")
            or was_enabled != enabled
        ):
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
