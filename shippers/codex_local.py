"""Local configuration shared by the Codex CLI entry points."""

import argparse
import json
import os
from pathlib import Path


def arguments(description):
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--config", default="~/.config/bilan-codex/config.json")
    parser.add_argument("--state-dir")
    return parser


def settings(args):
    with Path(args.config).expanduser().open(encoding="utf-8-sig") as handle:
        config = json.load(handle)
    return config, state_directory(args, config)


def state_directory(args, config):
    directory = args.state_dir or os.getenv("BILAN_CODEX_REPO_STATE_DIR") or config.get("state_dir")
    if directory:
        return Path(directory).expanduser()
    if os.name == "nt":
        return Path(os.environ["LOCALAPPDATA"]) / "bilan-codex"
    return Path.home() / ".local/state/bilan-codex"
