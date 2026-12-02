"""Wake the AGY shipper from a synchronous SessionStart or Stop hook."""

import json
import os
import subprocess
import sys
import time
import threading
from pathlib import Path

from agy_local import arguments, settings


def read_event():
    # A misconfigured caller may leave the input pipe open. Reading the file
    # descriptor keeps an abandoned reader off Python's buffered stdin lock.
    payload = bytearray()

    def read():
        while len(payload) <= 65536:
            chunk = os.read(sys.stdin.fileno(), 8192)
            if not chunk:
                break
            payload.extend(chunk)

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    reader.join(0.1)
    if reader.is_alive() or not payload or len(payload) > 65536:
        return {}
    return json.loads(payload)


def main():
    directory = None
    try:
        args = arguments(__doc__).parse_args()
        config, directory = settings(args)
        event = read_event()
        name = event.get("hookEventName", event.get("hook_event_name"))
        if name not in ("Stop", "SessionStart"):
            return
        last = directory / "last_attempt"
        if (
            name == "Stop"
            and last.exists()
            and time.time() - last.stat().st_mtime < config.get("min_push_interval_seconds", 60)
        ):
            return
        command = [
            sys.executable,
            str(Path(__file__).with_name("agy.py")),
            "--config",
            str(Path(args.config).expanduser().resolve()),
            "--state-dir",
            str(directory),
            "--no-heartbeat",
        ]
        options = (
            {
                "creationflags": subprocess.DETACHED_PROCESS
                | subprocess.CREATE_NEW_PROCESS_GROUP
                | subprocess.CREATE_NO_WINDOW
            }
            if os.name == "nt"
            else {"start_new_session": True}
        )
        subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            close_fds=True,
            **options
        )
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
        if directory:
            try:
                directory.mkdir(parents=True, exist_ok=True)
                with (directory / "agy-hook.log").open("a") as log:
                    log.write(type(exc).__name__ + "\n")
            except OSError:
                pass
    finally:
        print("{}", flush=True)


if __name__ == "__main__":
    main()
