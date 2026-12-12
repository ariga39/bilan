import tempfile
import unittest
from pathlib import Path

from shippers.git_repo import canonical_repo, resolve_repo


class GitRepo(unittest.TestCase):
    def test_only_clean_allowlisted_network_remotes(self):
        for url in (
            "git@github.com:Acme/Demo.git",
            "https://github.com/acme/demo",
            "ssh://git@github.com/Acme/Demo.git",
            "ssh://git@ssh.github.com:443/Acme/Demo.git",
        ):
            self.assertEqual(canonical_repo(url), "acme/demo")
        custom = "https://git.example.com/Acme/Demo"
        self.assertIsNone(canonical_repo(custom))
        self.assertEqual(canonical_repo(custom, ["git.example.com"]), "git.example.com/acme/demo")
        for url in (
            "file:///tmp/demo",
            "/tmp/demo",
            r"C:\src\demo",
            r"\\host\share",
            "../demo",
            "https://user:pass@github.com/a/b",
            "https://token@github.com/a/b",
            "https://github.com/a/b?key",
            "https://github.com/a/b#x",
            "git@github.com:../demo",
            "https://github.com/a/b c",
        ):
            self.assertIsNone(canonical_repo(url))

    def test_worktree_uses_common_config_and_applies_local_privacy_rules(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            git = root / "main/.git"
            pointer = git / "worktrees/topic"
            pointer.mkdir(parents=True)
            (pointer / "commondir").write_text("../..")
            sub = root / "topic/src"
            sub.mkdir(parents=True)
            (sub.parent / ".git").write_text("gitdir: ../main/.git/worktrees/topic")
            self.assertEqual(resolve_repo(sub), ("__local__", "local_no_remote"))
            config = git / "config"
            for name in ("fork", "upstream", "origin"):
                with config.open("a") as handle:
                    handle.write(f'[remote "{name}"]\n url = git@github.com:Acme/{name}.git\n')
                self.assertEqual(resolve_repo(sub), ("acme/" + name, "remote"))
            self.assertEqual(
                resolve_repo(sub, exclude_repos=["acme/origin"]), ("__excluded__", "excluded")
            )
            self.assertEqual(resolve_repo(root / "main"), ("acme/origin", "remote"))
            aliases = {str(sub.parent): "scratch"}
            self.assertEqual(resolve_repo(sub, path_repo_map=aliases), ("alias:scratch", "alias"))
            aliases[str(sub.parent)] = "../demo"
            self.assertEqual(
                resolve_repo(sub, path_repo_map=aliases), ("__unattributed__", "unattributed")
            )
