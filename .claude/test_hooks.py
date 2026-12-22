import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

HOOKS = Path(__file__).resolve().parent


class GitCheck(unittest.TestCase):
    def status(self, command):
        event = json.dumps({"tool_input": {"command": command}})
        return subprocess.run([HOOKS / "git-check"], input=event, text=True, capture_output=True).returncode

    def test_blocks_commands_that_destroy_work(self):
        for command in (
            "git reset --hard", "git reset -q --hard HEAD~1", "git -C /tmp/x reset --har", "cd x && git reset --hard",
            "git push -f", "git push -uf origin main", "git push --force-with-lease", "git push origin +main",
            "git push --mirror", "git -c a.b=c push --forc", "GIT_TRACE=1 git push \\\n  --force", "echo hi\ngit push -f",
            "bash -c 'git push -f'", 'sh -lc "cd x; git reset --hard"', "(git push -f)", "/usr/bin/git push -f",
            "echo it's fine\ngit push --force", "true|git push -f", "sudo git push -f",
            "git push -4f origin main", "if true; then git reset -q --hard; fi", "env -i git push --mirror",
            "env -u HOME git push -f", "git push 2>&1 --mirror", "git push &>log -f", "{ git push -f; }",
            "while true; do git push -f; done", "! git push -f", "xargs -n 1 git push -f",
            "git -c remote.origin.mirror=true push origin", "git -c remote.origin.push=+main push",
            "git --config-env=remote.origin.mirror=X push", "git --config-env remote.origin.push=X push",
            "git -c remote.origin.mirror push", "git reset --hard>/dev/null", "git &>log push --mirror",
            "git push 2>/dev/null --mirror", "git push >log -f", "true;>log git push -f", "sudo -u git git push --mirror",
            "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.mirror GIT_CONFIG_VALUE_0=true git push origin",
            "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.mirror GIT_CONFIG_VALUE_0=true sh -c 'git push origin'",
            "GIT_CONFIG_PARAMETERS=\"'remote.origin.mirror=true'\" git push origin", "git 2>&1 push -f",
            "git 2>&1 reset --hard", "git -c remote.origin.push=+HEAD:refs/heads/dev.push push origin",
        ):
            self.assertEqual(self.status(command), 2, command)

    def test_allows_everything_else(self):
        for command in (
            "git push", "git push -u origin feature-f", "git reset --soft HEAD~1", "git reset -q HEAD file",
            "grep -f names.txt x && git push origin main", "git commit -m 'stop git push --force'",
            "echo 'git push -f'", "git push origin main | grep -f x", "git log --format=+%h", "ls -f; git status",
            "git push -ofoo origin main", "git push -o ci.skip origin main", "git push origin main 2>&1 | tail -1",
            "git -c user.name=x push", "git -c remote.origin.mirror=true fetch", "echo if git push -f",
            "git -c remote.origin.mirror=false push origin main", "git -c remote.origin.push=main push origin",
            "git push origin main > -f", "git push origin main 2>&1 >log",
        ):
            self.assertEqual(self.status(command), 0, command)


class StopCheck(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name) / "repo"
        self.log = Path(folder.name) / "runs"
        (self.root / ".claude").mkdir(parents=True)
        self.hook = self.root / ".claude/stop-check"
        self.hook.write_bytes((HOOKS / "stop-check").read_bytes())
        self.hook.chmod(0o755)
        self.file = self.root / "work.txt"
        self.file.write_text("good")
        self.git("init", "-q")
        self.git("add", ".")

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True, text=True).stdout

    def stop(self, again=False, session="one"):
        event = json.dumps({"cwd": str(self.root), "session_id": session, "stop_hook_active": again})
        command = f"echo run >> '{self.log}'; grep -q good work.txt"
        return subprocess.run([self.hook, command], input=event, text=True, capture_output=True, cwd=self.root).returncode

    def runs(self):
        return len(self.log.read_text().split()) if self.log.exists() else 0

    def test_a_pass_is_reused_until_any_content_changes(self):
        draft = self.root / "draft.txt"
        draft.write_text("aaaa")
        self.assertEqual([self.stop(), self.stop(), self.runs()], [0, 0, 1])
        times = draft.stat()
        draft.write_text("bbbb")
        os.utime(draft, ns=(times.st_atime_ns, times.st_mtime_ns))
        self.assertEqual([self.stop(), self.runs()], [0, 2])

    def test_a_name_that_starts_with_a_space_is_tracked(self):
        draft = self.root / " draft.js"
        draft.write_text("one")
        self.stop()
        draft.write_text("two")
        self.assertEqual([self.stop(), self.runs()], [0, 2])

    def test_a_name_with_a_carriage_return_is_tracked(self):
        draft = self.root / "a\rb.js"
        draft.write_text("one")
        self.stop()
        draft.write_text("two")
        self.assertEqual([self.stop(), self.runs()], [0, 2])

    def test_damaged_state_does_not_block_forever(self):
        self.file.write_text("bad 0")
        self.assertEqual(self.stop(), 2)
        [state] = (self.root / ".git").glob("stop-check-*.json")
        for version, damage in enumerate(("[]", "", '{"failed": "x"}', '{"failed": "x", "blocks": "2"}', '{"failed": "x", "blocks": -10}', "[" * 100000)):
            state.write_text(damage)
            self.file.write_text(f"bad again {version}")
            self.assertEqual(self.stop(True), 0, damage)

    def test_writes_nothing_to_the_git_store(self):
        before = self.git("count-objects")
        self.file.write_text("good draft")
        (self.root / "draft.txt").write_text("private")
        self.assertEqual(self.stop(), 0)
        self.assertEqual(self.git("count-objects"), before)

    def test_a_failure_blocks_and_every_new_version_is_checked(self):
        self.file.write_text("bad 0")
        self.assertEqual(self.stop(), 2)
        self.assertEqual([self.stop(True), self.runs()], [0, 1])
        for version, status in ((1, 2), (2, 2), (3, 0)):
            self.file.write_text(f"bad {version}")
            self.assertEqual(self.stop(True), status, version)
        self.assertEqual(self.runs(), 4)
        self.file.write_text("good again")
        self.assertEqual([self.stop(True), self.runs()], [0, 5])

    def test_another_session_does_not_reset_the_limit(self):
        self.file.write_text("bad 0")
        self.assertEqual(self.stop(), 2)
        for version, status in ((1, 2), (2, 2), (3, 0)):
            self.file.write_text(f"bad {version}")
            self.assertEqual(self.stop(session="two"), 2)
            self.assertEqual(self.stop(True), status, version)

    def test_a_read_only_store_neither_fails_a_pass_nor_blocks_forever(self):
        (self.root / ".git").chmod(0o555)
        self.addCleanup((self.root / ".git").chmod, 0o755)
        self.assertEqual(self.stop(), 0)
        self.file.write_text("bad")
        self.assertEqual([self.stop(), self.stop(True)], [2, 0])

    def test_state_that_cannot_be_read_back_does_not_block_forever(self):
        self.file.write_text("bad 0")
        self.assertEqual(self.stop(), 2)
        for state in (self.root / ".git").glob("stop-check-*.json"):
            state.chmod(0o222)
        self.file.write_text("bad 1")
        self.assertEqual(self.stop(True), 0)


if __name__ == "__main__":
    unittest.main()
