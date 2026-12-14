"""Wake the Codex repository shipper on SessionStart or Stop."""

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

from codex_local import arguments, settings, state_directory


def read_input(event):
    # Keep draining large Stop messages without retaining assistant text.
    # A caller that leaves the pipe open must not hold up interpreter shutdown.
    payload = bytearray()

    def drain():
        try:
            while chunk := os.read(sys.stdin.fileno(), 8192):
                if event is None and len(payload) <= 65536:
                    payload.extend(chunk)
        except OSError:
            payload.clear()

    reader = threading.Thread(target=drain, daemon=True)
    reader.start()
    reader.join(0.1)
    if reader.is_alive() or len(payload) > 65536:
        return None
    return payload


def main():
    directory = None
    args = None
    try:
        parser = arguments(__doc__)
        parser.add_argument("--event")
        args = parser.parse_args()
        payload = read_input(args.event)
        config, directory = settings(args)
        name = args.event
        if name is None and payload:
            data = json.loads(payload)
            name = data.get("hook_event_name", data.get("hookEventName"))
        if name not in ("Stop", "SessionStart"):
            return
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "dirty").touch()
        last = directory / "last_attempt"
        if (
            (name == "Stop" or (directory / "pending.json").exists())
            and last.exists()
            and time.time() - last.stat().st_mtime < config.get("min_push_interval_seconds", 60)
        ):
            return
        command = [
            sys.executable,
            str(Path(__file__).resolve().with_name("codex_repo.py")),
            "--config",
            str(Path(args.config).expanduser().resolve()),
            "--state-dir",
            str(directory.resolve()),
        ]
        options = (
            {
                "creationflags": subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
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
    except SystemExit:
        return
    except Exception as exc:
        # Local failures must never interrupt a Codex turn or expose payloads.
        try:
            if directory is None and args is not None:
                directory = state_directory(args, {})
            if directory:
                directory.mkdir(parents=True, exist_ok=True)
                with (directory / "codex-hook.log").open("a") as log:
                    log.write(type(exc).__name__ + "\n")
        except (OSError, KeyError, ValueError, RuntimeError):
            pass
    finally:
        print("{}", flush=True)


if __name__ == "__main__":
    main()
