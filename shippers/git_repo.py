"""Resolve local Git workspaces without invoking Git or sending paths."""

import configparser
import re
from pathlib import Path


def canonical_repo(url, allowed_hosts=("github.com",)):
    if not isinstance(url, str) or not url.isascii():
        return None
    match = re.fullmatch(
        r"(?:https://|ssh://(?:git@)?|git@)([a-z0-9.-]+)(:443)?([:/])"
        r"([a-z0-9._-]+/[a-z0-9._-]+)/?",
        url.lower(),
    )
    if not match:
        return None
    host, port, separator, path = match.groups()
    if (separator == ":") != url.lower().startswith("git@"):
        return None
    if host == "ssh.github.com" and port and url.lower().startswith("ssh://"):
        host = "github.com"
    if host not in allowed_hosts or not all(
        re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in host.split(".")
    ):
        return None
    path = path.removesuffix(".git")
    if ".." in path or any(part in ("", ".") for part in path.split("/")):
        return None
    key = path if host == "github.com" else host + "/" + path
    return key if len(key) <= 512 else None


UNATTRIBUTED = ("__unattributed__", "unattributed")


def _remote(marker):
    git = marker
    if marker.is_file():
        prefix, _, target = marker.read_text(encoding="utf8").strip().partition(":")
        if prefix != "gitdir" or not target.strip():
            raise ValueError("invalid gitdir")
        git = (marker.parent / target.strip()).resolve(strict=True)
        common = git / "commondir"
        if common.exists():
            git = (git / common.read_text(encoding="utf8").strip()).resolve(strict=True)
    config = configparser.RawConfigParser(strict=False, allow_no_value=True)
    config.read(git / "config", encoding="utf8")
    remotes = {}
    for section in config.sections():
        match = re.fullmatch(r'remote\s+"([^"]+)"', section, re.I)
        if match and config.has_option(section, "url"):
            remotes[match[1]] = (config.get(section, "url") or "").strip('"')
    return remotes.get("origin", remotes.get("upstream", next(iter(remotes.values()), None)))


def resolve_repo(
    cwd,
    *,
    session_cwd=None,
    session_url=None,
    allowed_hosts=("github.com",),
    path_repo_map=None,
    exclude_repos=()
):
    """Return only a canonical key and its match kind, never the raw remote."""
    exclude_repos = {key.lower() for key in exclude_repos}
    active = cwd or session_cwd
    url = None
    try:
        if active:
            path = Path(active)
            if not path.is_absolute() or not path.is_dir():
                return UNATTRIBUTED
            path = path.resolve()
            aliases = {Path(k).expanduser().resolve(): v for k, v in (path_repo_map or {}).items()}
            parents = (path, *path.parents)
            for parent in parents:
                if parent in aliases:
                    slug = aliases[parent].removeprefix("alias:")
                    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}", slug):
                        return UNATTRIBUTED
                    key = "alias:" + slug
                    return ("__excluded__", "excluded") if key in exclude_repos else (key, "alias")
            for parent in parents:
                marker = parent / ".git"
                if marker.exists():
                    url = _remote(marker)
                    if url is None:
                        return "__local__", "local_no_remote"
                    break
        if url is None and (not cwd or (session_cwd and path == Path(session_cwd).resolve())):
            url = session_url
    except (OSError, ValueError, configparser.Error, RuntimeError):
        return UNATTRIBUTED
    key = canonical_repo(url, allowed_hosts)
    if not key:
        return UNATTRIBUTED
    if key in exclude_repos:
        return "__excluded__", "excluded"
    return key, "remote"
