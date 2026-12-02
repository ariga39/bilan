"""Local configuration shared by the three AGY CLI entry points."""

import argparse
import json
import os
from pathlib import Path


def arguments(description):
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--config", default="~/.config/bilan-agy/config.json")
    parser.add_argument("--state-dir")
    return parser


def settings(args):
    with Path(args.config).expanduser().open(encoding="utf-8-sig") as handle:
        config = json.load(handle)
    default = (
        Path(os.environ["LOCALAPPDATA"]) / "bilan-agy"
        if os.name == "nt"
        else Path.home() / ".local/state/bilan-agy"
    )
    directory = (
        args.state_dir or os.getenv("BILAN_AGY_STATE_DIR") or config.get("state_dir", default)
    )
    return config, Path(directory).expanduser()
