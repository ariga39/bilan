"""Ship Codex rollout hours. Configure endpoint, machine, state_dir and token_file
(or BILAN_CODEX_REPO_TOKEN). Use a dedicated state directory per producer.
"""

import json
import os
import sys
from datetime import date
from pathlib import Path

from codex_local import arguments, settings
from common import (
    MAX_PAYLOAD_BYTES,
    MAX_PAYLOAD_ROWS,
    canonical_json_bytes,
    InstanceLock,
    LockHeldError,
    ShipperError,
    atomic_write_json,
    envelope,
    file_identity,
    load_json_file,
    parse_utc_timestamp,
    post_envelope,
    utc_hour_start,
)
from git_repo import resolve_repo

METRICS = ("input", "cached", "uncached", "cache_write", "output", "reasoning")


def bucket(machine, repo, turn, hour, version):
    key, kind = repo
    row = dict(
        source="codex",
        accounting_basis="codex-rollout-v1",
        actor_kind="machine",
        actor_id=machine,
        repo_key=key,
        repo_match_kind=kind,
        unit_kind="response",
        model=turn.get("model") or "unknown",
        effort=turn.get("effort") or "",
        bucket_start=hour,
        source_version=version or "unknown",
        unit_count=0,
        coverage_gaps=0,
    )
    for metric in METRICS:
        row[metric + "_tokens"] = None
        row[metric + "_counted"] = 0
    return row


def merge(row, contribution, sign=1):
    row["unit_count"] += sign * contribution["unit_count"]
    row["coverage_gaps"] += sign * contribution["coverage_gaps"]
    for metric in METRICS:
        counted, tokens = metric + "_counted", metric + "_tokens"
        row[counted] += sign * contribution[counted]
        total = (row[tokens] or 0) + sign * (contribution[tokens] or 0)
        row[tokens] = total if row[counted] else None


FIELDS = {
    "input": "input_tokens",
    "cached": "cached_input_tokens",
    "cache_write": "cache_write_input_tokens",
    "output": "output_tokens",
    "reasoning": "reasoning_output_tokens",
}


def response(previous, total, last):
    """Only a matching positive advance establishes a single response."""
    if not isinstance(last, dict):
        return None
    for field in (*FIELDS.values(), "total_tokens"):
        current, increment = total.get(field), last.get(field)
        if increment is not None and (type(increment) is not int or increment < 0):
            return None
        if current is None:
            continue
        before = previous.get(field, 0)
        if type(before) is not int or type(current) is not int or current < before or before < 0:
            return None
        # A matching input alone cannot explain a jump in the aggregate.
        if increment is None and field in ("input_tokens", "output_tokens", "total_tokens"):
            return None
        if increment is not None and current - before != increment:
            return None
    if not any(
        total.get(k) is not None and last.get(k)
        for k in ("total_tokens", "input_tokens", "output_tokens")
    ):
        return None
    values = {metric: last.get(field) for metric, field in FIELDS.items()}
    if values["input"] is not None and values["cached"] is not None:
        if values["cached"] > values["input"]:
            return None
        values["uncached"] = values["input"] - values["cached"]
    return values


def scan(path, config, since):
    rows = {}
    meta, turn, previous = {}, {}, {}
    repo = None
    with path.open("rb") as stream:
        for line in stream:
            if not line.endswith(b"\n"):
                break
            try:
                record = json.loads(line)
            except ValueError:
                continue
            payload = record.get("payload") if isinstance(record, dict) else None
            if not isinstance(payload, dict):
                continue
            if record.get("type") == "session_meta":
                repo = None
                meta = payload
                turn, previous = {}, {}
            elif record.get("type") == "turn_context":
                repo = None
                turn = payload
            elif record.get("type") == "event_msg" and payload.get("type") == "token_count":
                providers = config.get("allowed_model_providers")
                if providers is not None and meta.get("model_provider") not in providers:
                    continue
                info = payload.get("info")
                total = info.get("total_token_usage") if isinstance(info, dict) else None
                if not isinstance(total, dict) or not total or total == previous:
                    continue
                values = response(previous, total, info.get("last_token_usage"))
                previous = total
                if values is None:
                    continue
                try:
                    hour = utc_hour_start(parse_utc_timestamp(record.get("timestamp")))
                except ValueError:
                    continue
                if hour < since:
                    continue
                if repo is None:
                    repo = resolve_repo(
                        turn.get("cwd"),
                        session_cwd=meta.get("cwd"),
                        session_url=(meta.get("git") or {}).get("repository_url"),
                        allowed_hosts=config.get("allowed_hosts", ["github.com"]),
                        path_repo_map=config.get("path_repo_map"),
                        exclude_repos=config.get("exclude_repos", []),
                    )
                row = bucket(config["machine"], repo, turn, hour, meta.get("cli_version"))
                key = json.dumps(
                    [row[k] for k in ("actor_id", "repo_key", "model", "effort", "bucket_start")]
                )
                row = rows.setdefault(key, row)
                row["unit_count"] += 1
                for metric, value in values.items():
                    if value is None:
                        continue
                    column = metric + "_tokens"
                    row[column] = (row[column] or 0) + value
                    row[metric + "_counted"] += 1
    return rows


def collect(config, state, backfill, since):
    sessions = Path(config.get("sessions_dir", "~/.codex/sessions")).expanduser()
    totals = state["buckets"]
    touched = set()
    changed = False
    for path in sorted(sessions.rglob("*.jsonl")):
        info = path.stat()
        signature = [file_identity(info), info.st_size, info.st_mtime_ns]
        name = str(path.relative_to(sessions))
        old = state["files"].get(name, {})
        # Only the scanned date range is current for this file signature.
        unchanged = old.get("signature") == signature
        prior_since = old.get("since") if unchanged else None
        if not backfill and prior_since is not None and since >= prior_since:
            continue
        changed = True
        rows = scan(path, config, since)
        # Replace this file's contribution while retaining every other rollout.
        for key, row in old.get("rows", {}).items():
            if row["bucket_start"] < since:
                continue
            merge(totals[key], row, -1)
            touched.add(key)
        for key, row in rows.items():
            if key in totals:
                merge(totals[key], row)
            else:
                totals[key] = row.copy()
            touched.add(key)
        rows.update({k: r for k, r in old.get("rows", {}).items() if r["bucket_start"] < since})
        scanned_since = since if prior_since is None else min(prior_since, since)
        state["files"][name] = {"signature": signature, "since": scanned_since, "rows": rows}
    # Previously shipped keys need tombstones even when now excluded.
    rows = [totals[k] for k in sorted(touched)]
    for key in touched:
        if not totals[key]["unit_count"]:
            del totals[key]
    return rows, changed


def batches(sequence, rows):
    while rows:
        sequence += 1
        batch = envelope(sequence, [])
        batch["repo_usage_buckets"] = chunk = []
        size = len(canonical_json_bytes(batch))
        for row in rows[:MAX_PAYLOAD_ROWS]:
            size += len(canonical_json_bytes(row)) + int(bool(chunk))
            if size > MAX_PAYLOAD_BYTES:
                break
            chunk.append(row)
        if not chunk:
            raise ShipperError("repository bucket exceeds payload limit")
        yield batch
        del rows[: len(chunk)]


def run(args):
    config, directory = settings(args)
    state_path = directory / "state.json"
    outbox = directory / "pending.json"

    def flush(pending):
        token = (
            os.getenv("BILAN_CODEX_REPO_TOKEN")
            or Path(config["token_file"]).expanduser().read_text().strip()
        )
        for index in range(pending["acked"], len(pending["batches"])):
            (directory / "last_attempt").touch()
            post_envelope(config["endpoint"], token, pending["batches"][index])
            pending["acked"] = index + 1
            atomic_write_json(outbox, pending)
        atomic_write_json(state_path, pending["next"])
        outbox.unlink()

    def dirty_time():
        try:
            return (directory / "dirty").stat().st_mtime_ns
        except FileNotFoundError:
            return None

    since = args.since.isoformat() if args.since else ""
    with InstanceLock(str(directory / "push.lock")):
        for attempt in range(3):
            pending = load_json_file(outbox)
            if pending:
                flush(pending)
            state = load_json_file(state_path) or {"batch_seq": 0, "files": {}, "buckets": {}}
            dirty_before = dirty_time()
            rows, changed = collect(config, state, args.backfill and attempt == 0, since)
            if rows:
                queue = list(batches(state["batch_seq"], rows))
                state["batch_seq"] = queue[-1]["batch_seq"]
                pending = {"batches": queue, "acked": 0, "next": state}
                atomic_write_json(outbox, pending)
                flush(pending)
            elif changed:
                atomic_write_json(state_path, state)
            dirty_after = dirty_time()
            if dirty_after is None or dirty_after == dirty_before:
                break


if __name__ == "__main__":
    parser = arguments(__doc__)
    parser.add_argument("--backfill", action="store_true")
    parser.add_argument("--since", type=date.fromisoformat, metavar="YYYY-MM-DD")
    try:
        run(parser.parse_args())
    except LockHeldError:
        pass
    except (OSError, KeyError, ValueError, ShipperError) as exc:
        sys.exit(
            "Codex push failed: "
            + (str(exc) if isinstance(exc, ShipperError) else type(exc).__name__)
        )
