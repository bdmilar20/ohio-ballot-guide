import json
import os
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from runpy import run_path
from unittest.mock import Mock, patch

HOOKS = Path(__file__).resolve().parent


class GitCheck(unittest.TestCase):
    def status(self, event):
        return subprocess.run([HOOKS / "git-check"], input=event, text=True,
                              capture_output=True).returncode

    def check_commands(self, status, *commands):
        for command in commands:
            with self.subTest(command=command):
                event = json.dumps({"tool_input": {"command": command}})
                self.assertEqual(self.status(event), status)

    def test_blocks_hard_resets_and_forced_pushes(self):
        self.check_commands(2,
            "git reset -q --hard HEAD~1", "git -C /tmp/x reset --hard",
            "git --git-dir /tmp/x push -f", "git --work-tree=/tmp/x push -uf origin main",
            "git -c user.name=x push --force", "git push --force-with-lease=main",
            "git push --force-if-includes", "git push --mirror", "git push origin +main",
            "/usr/bin/git push -f", "GIT_TRACE=1 git push \\\n --force",
            "git push 2>&1 --force", "git push >log -f", "2>&1 git reset --hard",
            "git &>log push --mirror", "git reset --hard>/dev/null",
        )

    def test_blocks_in_shell_commands(self):
        self.check_commands(2,
            "cd x && git reset --hard", "true;2>log git push -f", "true|git push -f",
            "echo hi\ngit push -f", "(git push -f)", "{ git push -f; }",
            "if true; then git reset -q --hard; fi", "while true; do git push -f; done",
            "! git push -f", "echo $(git push -f)", 'echo "$(git push -f)"',
            "bash -c 'git push -f'", 'sh -lc "cd x; git reset --hard"',
            "zsh -lc 'git push --mirror'",
        )

    def test_blocks_through_wrappers(self):
        self.check_commands(2,
            "env -i VAR=x git push --mirror", "env -uHOME git push -f",
            "sudo -u git git push --mirror", "sudo -iu developer git push -f",
            "xargs -0n 1 git reset --hard", "xargs -n1 git push -f",
            "time -p git push -f", "command -p git push -f",
            "nohup git push -f", "exec -a label git push -f",
        )

    def test_allows_ordinary_commands_and_quoted_mentions(self):
        self.check_commands(0,
            "git push", "git push -u origin feature-f", "git reset --soft HEAD~1",
            "git reset -- --hard", "git commit -m 'stop git push --force'",
            "echo 'git push -f'", "echo '$(git push -f)'", "grep 'git push -f' file",
            "git push origin main | grep -f x", "git log --format=+%h",
            "git push -ofoo origin main", "git push -o ci.skip origin main",
            "git push --push-option '+test' origin main", "git push origin main > -f",
            "git push origin main 2>&1 >log", "git -c user.name=x push",
            "sudo -iu developer git log -- git push -f", "xargs -n 1 echo git push -f",
        )

    def test_arithmetic_shifts_do_not_hide_later_commands(self):
        for line in ("((mask = 1 << 3))\n", "x=$((1 << 3))\n", 'echo "$(( (1 + 2) << 3 ))"\n'):
            self.check_commands(0, line + "git push")
            self.check_commands(2, line + "git reset --hard HEAD")

    def test_shell_options_with_values_before_the_script(self):
        for shell in ("bash -e -o pipefail -c", "bash -euo pipefail -c", "bash -ceuo pipefail"):
            self.check_commands(0, shell + " 'git push origin main'")
            self.check_commands(2, shell + " 'git push --mirror origin'")

    def test_dry_runs_are_allowed(self):
        self.check_commands(0, "git push --dry-run --force-with-lease origin feature", "git push -n -f",
                            "git push -nf origin feature", "git push -fn origin feature")
        self.check_commands(2, "git push -f -onotify origin feature")

    def test_heredoc_bodies_are_ignored_and_trailing_commands_checked(self):
        body = "git push -f\nIt's a \"quoted\" example.\n"
        for command in (
            "git commit -F - <<'EOF'\n" + body + "EOF\n",
            'git commit -m "$(cat <<\'EOF\'\n' + body + 'EOF\n)"\n',
            "cat <<-'EOF'\n\tgit push -f\n\tEOF\n",
        ):
            self.check_commands(0, command)
            self.check_commands(2, command + "git push -f")
        self.check_commands(2, 'git commit -m "$(cat <<\'EOF\'\n' + body +
                            'EOF\ngit push -f\n)"')

    def test_unreadable_input_allows_command(self):
        for event in ("", "{", "[]", '{"tool_input": {"command": null}}'):
            with self.subTest(event=event):
                self.assertEqual(self.status(event), 1)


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

    def result(self, again=False, session="one", raw=None):
        event = json.dumps({"cwd": str(self.root), "session_id": session, "stop_hook_active": again})
        command = f"echo run >> '{self.log}'; grep -q good work.txt"
        return subprocess.run([self.hook, command], input=event if raw is None else raw,
                              text=True, capture_output=True, cwd=self.root)

    def stop(self, again=False, session="one"):
        return self.result(again, session).returncode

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

    def test_invalid_state_allows_a_failed_continuation(self):
        self.file.write_text("bad")
        self.assertEqual(self.stop(), 2)
        [state] = (self.root / ".git").glob("stop-check-*.json")
        for damage in ("", "[]", '["bad fingerprint"]', "[2]", "{}", "[" * 1000):
            with self.subTest(damage=damage[:30]):
                state.write_text(damage)
                self.assert_stops_with_warning(self.result(True))

    def assert_stops_with_warning(self, result):
        self.assertEqual(result.returncode, 0)
        self.assertIn("Stopping without a pass", json.loads(result.stdout)["systemMessage"])

    def test_first_failure_during_another_hooks_continuation_allows_stop(self):
        self.file.write_text("bad")
        self.assert_stops_with_warning(self.result(True))
        self.assertEqual(self.stop(), 2)
        self.assert_stops_with_warning(self.result(True, session="two"))

    def test_pass_resets_only_this_sessions_retries(self):
        for cached in (False, True):
            with self.subTest(cached=cached):
                self.file.write_text("bad")
                self.assertEqual(self.stop(), 2)
                self.assertEqual(self.stop(session="two"), 2)
                self.file.write_text(f"good {cached}")
                if cached:
                    self.assertEqual(self.stop(session="three"), 0)
                runs = self.runs()
                self.assertEqual(self.stop(True), 0)
                self.assertEqual(self.runs(), runs + (0 if cached else 1))
                self.file.write_text("bad")
                self.assertEqual(self.stop(True, session="two"), 0)
                self.assert_stops_with_warning(self.result(True))
                self.assertEqual(self.stop(), 2)

    def test_deleted_retry_state_does_not_restart_the_limit(self):
        self.file.write_text("bad 0")
        self.assertEqual(self.stop(), 2)
        [state] = (self.root / ".git").glob("stop-check-*.json")
        for version in range(1, 9):
            state.unlink(missing_ok=True)
            self.file.write_text(f"bad {version}")
            self.assert_stops_with_warning(self.result(True))
        self.assertEqual(self.runs(), 9)
        self.assertEqual(self.stop(), 2)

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

    def test_revisiting_a_blocked_version_allows_stop(self):
        for version, again in ((0, False), (1, True)):
            self.file.write_text(f"bad {version}")
            self.assertEqual(self.stop(again), 2)
        self.file.write_text("bad 0")
        self.assert_stops_with_warning(self.result(True))
        self.assertEqual(self.runs(), 2)

    def test_unreadable_input_allows_stop(self):
        for raw in ("", "{", "[]", '{"stop_hook_active": "false"}'):
            with self.subTest(raw=raw):
                result = self.result(raw=raw)
                self.assertEqual(result.returncode, 1)
                self.assertIn("nothing was checked", result.stderr)
        self.assertEqual(self.runs(), 0)

    def test_dotenv_contents_are_skipped(self):
        content = run_path(str(HOOKS / "stop-check"))["content"]
        dotenv = Mock(spec=Path)
        dotenv.name = ".env.local"
        dotenv.is_symlink.return_value = False
        dotenv.is_file.return_value = True
        self.assertIsNone(content(dotenv))
        dotenv.read_bytes.assert_not_called()

    def test_continuation_requires_read_back_and_pass_tolerates_failed_clear(self):
        functions = run_path(str(self.hook))
        main = functions["main"]
        commands = ["grep -q good work.txt"]
        self.file.write_text("bad 0")
        with redirect_stderr(StringIO()):
            self.assertEqual(main(commands, self.root, "one", False), 2)
        self.file.write_text("bad 1")
        load = functions["load"]
        # Return the old state on both reads, simulating a failed read-back.
        [state] = (self.root / ".git").glob("stop-check-*.json")
        old = load(state)
        with patch.dict(main.__globals__, load=lambda path: old if path == state else None):
            with redirect_stdout(StringIO()) as output:
                self.assertEqual(main(commands, self.root, "one", True), 0)
        self.assertIn("Stopping without a pass", output.getvalue())
        self.file.write_text("good")
        with patch.object(Path, "unlink", side_effect=OSError("read-only")):
            self.assertEqual(main(commands, self.root, "one", True), 0)
            self.assertEqual(main(commands, self.root, "one", True), 0)


class HookEntrypoints(unittest.TestCase):
    def test_unexpected_stop_error_respects_continuation(self):
        hook = run_path(str(HOOKS / "stop-check"))["hook"]
        for again, status in ((False, 2), (True, 0)):
            with self.subTest(again=again):
                stdin = StringIO(json.dumps({"stop_hook_active": again}))
                with patch("sys.stdin", stdin), patch.dict(hook.__globals__, main=Mock(
                    side_effect=RuntimeError("unexpected error")
                )), redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()) as err:
                    self.assertEqual(hook(), status)
                self.assertIn("unexpected error", out.getvalue() if again else err.getvalue())
                self.assertEqual("Stopping without a pass" in out.getvalue(), again)

    def test_stop_command_does_not_turn_launch_errors_into_blocks(self):
        settings = json.loads((HOOKS / "settings.json").read_text())
        for group in settings["hooks"]["Stop"]:
            for hook in group["hooks"]:
                self.assertNotIn("|| exit 2", hook["command"])


if __name__ == "__main__":
    unittest.main()
