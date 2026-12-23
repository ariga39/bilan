"""Capture passive AGY repository and account changes and whole quota snapshots from stdin."""

import hashlib
import json
import math
import os
import sys
from datetime import datetime, timezone

from git_repo import resolve_repo
from agy_local import arguments, settings
from common import (
    InstanceLock,
    LockHeldError,
    atomic_write_json,
    canonical_json_bytes,
    load_json_file,
    parse_utc_timestamp,
)

BUCKETS = {
    "gemini-5h": ("Gemini Models", 300),
    "gemini-weekly": ("Gemini Models", 10080),
    "3p-5h": ("Claude and GPT models", 300),
    "3p-weekly": ("Claude and GPT models", 10080),
}


def quota_windows(quota, tick, origin):
    windows = []
    for slot, raw in sorted(quota.items()):
        if not isinstance(raw, dict) or not slot or len(slot) > 64:
            continue
        bucket, minutes = BUCKETS.get(slot, (slot, None))
        fraction = raw.get("remaining_fraction")
        meta = {
            "origin": origin,
            "agy_version": str(tick.get("version", ""))[:80],
            "plan_tier": str(tick.get("plan_tier", ""))[:128],
        }
        remaining = None
        if type(fraction) in (float, int) and math.isfinite(fraction):
            if not 0 <= fraction <= 1:
                meta["out_of_range"] = True
            remaining = round(max(0, min(1, fraction)) * 100, 4)
        reset = None
        try:
            instant = parse_utc_timestamp(raw.get("reset_time"))
            if instant.timestamp() > 0:
                reset = instant.strftime("%Y-%m-%dT%H:%M:%SZ")
        except (ValueError, OverflowError, OSError):
            pass
        windows.append(
            {
                "bucket_id": bucket,
                "slot": slot,
                "remaining_percent": remaining,
                "resets_at": reset,
                "window_duration_mins": minutes,
                "used_percent": None,
                "meta_json": json.dumps(meta),
            }
        )
    return windows


def capture(config, state, tick, *, origin="agy-statusline"):
    email = str(tick.get("email") or "").strip().lower()
    conversation = tick.get("conversation_id")
    cwd = tick.get("cwd")
    repo = None
    if conversation and isinstance(cwd, str) and cwd:
        repo = resolve_repo(
            cwd,
            allowed_hosts=config.get("allowed_hosts", ["github.com"]),
            path_repo_map=config.get("path_repo_map"),
            exclude_repos=config.get("exclude_repos", []),
        )
    if not email and not repo:
        return
    with InstanceLock(str(state / "capture.lock")):
        now = datetime.now(timezone.utc)
        if repo:
            path = state / "repo_timeline.json"
            timeline = load_json_file(path) or {"version": 1, "conversations": {}}
            events = timeline["conversations"].setdefault(conversation, {"events": []})["events"]
            if not events or (events[-1]["repo_key"], events[-1]["repo_match_kind"]) != repo:
                events.append({
                    "observed_at": now.isoformat(),
                    "repo_key": repo[0],
                    "repo_match_kind": repo[1],
                })
                atomic_write_json(path, timeline)
        if not email:
            return
        account = {k.lower(): v for k, v in config.get("email_map", {}).items()}.get(email)
        if not account:
            account = (
                "unattributed"
                if config.get("unmapped_account_policy") == "unattributed"
                else "acct-" + hashlib.sha256(email.encode()).hexdigest()[:12]
            )
        if conversation:
            path = state / "account_timeline.json"
            timeline = load_json_file(path) or {"version": 1, "conversations": {}}
            stream = timeline["conversations"].setdefault(conversation, {"events": []})
            if not stream["events"] or stream["events"][-1]["account"] != account:
                stream["agy_version"] = tick.get("version") or "unknown"
                stream["events"].append(
                    {
                        "observed_at": now.isoformat(),
                        "account": account,
                        "plan_tier": tick.get("plan_tier"),
                    }
                )
                atomic_write_json(path, timeline)
        if not isinstance(tick.get("quota"), dict) or not tick["quota"]:
            return
        windows = quota_windows(tick["quota"], tick, origin)
        deadlines = [w["resets_at"] for w in windows if w["resets_at"]]
        sampled_at = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        if not windows or (deadlines and max(deadlines) <= sampled_at):
            return
        fingerprint = hashlib.sha256(
            canonical_json_bytes(
                [(w["slot"], w["remaining_percent"], w["resets_at"]) for w in windows]
            )
        ).hexdigest()
        path = state / "last_quota.json"
        last = load_json_file(path) or {}
        previous = last.get(account, {})
        if isinstance(previous, str):
            previous = {"latest": previous}
        conversations = previous.setdefault("conversations", {})
        if conversation:
            if conversations.get(conversation) == fingerprint:
                return
            # Remember even a shared initial reading before another session advances.
            conversations[conversation] = fingerprint
        if previous.get("latest") == fingerprint:
            if conversation:
                last[account] = previous
                atomic_write_json(path, last)
            return
        sample = {
            "sample_id": now.isoformat() + "-" + fingerprint[:16] + "-" + account,
            "account": account,
            "sampled_at": sampled_at,
            "source": "agy",
            "observer_machine": config["machine"],
            "status": "ok",
            "interval_seconds": None,
            "windows": windows,
        }
        with (state / "quota_spool.jsonl").open("ab") as spool:
            spool.write(canonical_json_bytes(sample) + b"\n")
            spool.flush()
            os.fsync(spool.fileno())
        previous["latest"] = fingerprint
        last[account] = previous
        atomic_write_json(path, last)


if __name__ == "__main__":
    config, state = settings(arguments(__doc__).parse_args())
    try:
        capture(config, state, json.load(sys.stdin))
    except LockHeldError:
        pass
    print(config.get("statusline_output", ""))
