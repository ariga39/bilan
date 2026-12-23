"""Refresh the signed-in AGY account once, then flush the normal shipper outbox."""

import json
import re
import subprocess
import sys

import agy
from agy_local import arguments, settings
from agy_statusline import BUCKETS, capture
from common import LockHeldError, ShipperError, parse_utc_timestamp


def query(executable, *args):
    return subprocess.run(
        [executable, *args],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        encoding="utf-8",
        timeout=45,
        check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    ).stdout


def account(executable):
    status = query(executable, "login", "--status")
    match = re.fullmatch(r"Signed in as (\S+@\S+) \(Google OAuth\)\.", status.strip())
    if not match:
        raise ValueError("unknown login status")
    return match[1].lower()


def refresh(args):
    config, directory = settings(args)
    email = account(args.agy)
    result = json.loads(query(args.agy, "usage", "--json"))
    if account(args.agy) != email:
        raise ValueError("account changed during quota query")
    command = result["command"]
    if result["status"] != "SUCCESS" or command["name"] != "usage":
        raise ValueError("usage unavailable")
    quota = {}
    for group in command["data"]["groups"]:
        for bucket in group["buckets"]:
            slot = bucket["id"]
            fraction = bucket["remaining_fraction"]
            if slot in quota or type(fraction) not in (int, float) or not 0 <= fraction <= 1:
                raise ValueError("invalid quota bucket")
            if bucket.get("reset_time") is not None:
                parse_utc_timestamp(bucket["reset_time"])
            quota[slot] = bucket
    if not BUCKETS.keys() <= quota.keys():
        raise ValueError("incomplete quota")
    capture(config, directory, {"email": email, "quota": quota}, origin="agy-usage")
    agy.run(args)


if __name__ == "__main__":
    parser = arguments(__doc__)
    parser.add_argument("--agy", default="agy")
    parser.set_defaults(no_heartbeat=True, backfill=False, brain_dir=None)
    try:
        refresh(parser.parse_args())
    except LockHeldError:
        pass
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, ShipperError) as exc:
        sys.exit("AGY refresh failed: " + type(exc).__name__)
