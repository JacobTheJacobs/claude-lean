import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

class Install(unittest.TestCase):
    def run_install(self, cfg, *a):
        subprocess.run(["bash", str(ROOT / "install.sh"), *a], env={**os.environ, "CLAUDE_CONFIG_DIR": cfg},
                       check=True, capture_output=True)
        return json.loads((Path(cfg) / "settings.json").read_text())

    def test_upgrade_removes_old_hooks_keeps_other_tools(self):
        with tempfile.TemporaryDirectory() as cfg:
            other = {"type": "command", "command": "python3 /home/u/.claude-lean/hooks/web_guard.py"}
            old = [{"type": "command", "command": f"python3 /x/boostv2/hooks/{n}"} for n in ("agy_search.py", "web_guard.py")]
            moved = {"type": "command", "command": "test -f /gone/hooks/cache_guard.py && python3 /gone/hooks/cache_guard.py; "
                                                   "exit 0 # claude-lean-v2"}
            (Path(cfg) / "settings.json").write_text(json.dumps({"hooks": {"PreToolUse": [
                {"matcher": "WebSearch", "hooks": [other, *old]}, {"matcher": "Edit", "hooks": [moved]}]}}))
            cmds = [h["command"] for g in self.run_install(cfg, "--no-agy")["hooks"]["PreToolUse"] for h in g["hooks"]]
            self.assertEqual(cmds, [other["command"]])

    def test_missing_hook_never_blocks(self):
        with tempfile.TemporaryDirectory() as cfg:
            c = self.run_install(cfg, "--agy")["hooks"]["PreToolUse"][0]["hooks"][0]["command"]
            r = subprocess.run(["sh", "-c", c.replace(str(ROOT), "/nowhere")], input='{"tool_input": {"query": "x"}}',
                               capture_output=True, text=True)
            self.assertEqual((r.returncode, r.stdout), (0, ""))

    def test_old_marker_migrates(self):
        with tempfile.TemporaryDirectory() as cfg:
            (Path(cfg) / "settings.json").write_text(json.dumps({"idleCompaction": False, "permissions": {"deny": ["ListAgents"]},
                                                                 "env": {"BOOSTV2_ADDED": "setting:idleCompaction,deny:ListAgents"}}))
            s = self.run_install(cfg)
            self.assertNotIn("BOOSTV2_ADDED", s["env"])
            self.assertNotIn("idleCompaction", s)                      # ours from an earlier version: back to the default
            self.assertNotIn("idleCompaction", s["env"]["CLAUDE_LEAN_V2_ADDED"])
            self.assertEqual(self.run_install(cfg, "--uninstall"), {})

    def test_value_changed_after_install_is_kept(self):
        with tempfile.TemporaryDirectory() as cfg:
            s = self.run_install(cfg)
            s["skillListingMaxDescChars"] = 500
            s["env"]["CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION"] = "true"
            (Path(cfg) / "settings.json").write_text(json.dumps(s))
            s = self.run_install(cfg)
            self.assertEqual((s["skillListingMaxDescChars"], s["env"]["CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION"]), (500, "true"))
            s = self.run_install(cfg, "--uninstall")
            self.assertEqual(s, {"skillListingMaxDescChars": 500, "env": {"CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION": "true"}})

    def test_roundtrip_keeps_user_settings(self):
        with tempfile.TemporaryDirectory() as cfg:
            mine = {"model": "sonnet", "env": {"FOO": "1"}, "permissions": {"deny": ["Read(./.env)"]},
                    "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "x"}]}]}}
            (Path(cfg) / "settings.json").write_text(json.dumps(mine))
            s = self.run_install(cfg, "--pin", "--cache-1h")
            s = self.run_install(cfg, "--pin", "--cache-1h")          # idempotent
            matchers = [g["matcher"] for g in s["hooks"]["PreToolUse"]]
            self.assertEqual(matchers, ["Bash", "WebSearch"])
            self.assertEqual(s["env"]["DISABLE_AUTOUPDATER"], "1")
            self.assertEqual(s["promptCacheTtl"], "1h")
            self.assertEqual(s["env"]["CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION"], "false")
            self.assertEqual(s["skillListingMaxDescChars"], 200)
            self.assertNotIn("idleCompaction", s)
            self.assertEqual(s["permissions"]["deny"], ["Read(./.env)", "ListAgents"])
            s = self.run_install(cfg)                                  # options dropped on re-run
            self.assertNotIn("DISABLE_AUTOUPDATER", s["env"])
            self.assertNotIn("promptCacheTtl", s)
            self.assertEqual(s["permissions"]["deny"], ["Read(./.env)", "ListAgents"])
            self.assertEqual(self.run_install(cfg, "--uninstall"), mine)

    def test_keeps_users_own_values(self):
        with tempfile.TemporaryDirectory() as cfg:
            mine = {"promptCacheTtl": "5m", "skillListingMaxDescChars": 500,
                    "env": {"DISABLE_AUTOUPDATER": "0"}, "permissions": {"deny": ["ListAgents"]}}
            (Path(cfg) / "settings.json").write_text(json.dumps(mine))
            s = self.run_install(cfg, "--pin", "--cache-1h")
            self.assertEqual((s["promptCacheTtl"], s["env"]["DISABLE_AUTOUPDATER"]), ("5m", "0"))
            self.assertEqual((s["skillListingMaxDescChars"], s["permissions"]["deny"]), (500, ["ListAgents"]))
            self.assertEqual(self.run_install(cfg, "--uninstall"), mine)

    def test_background_only(self):
        with tempfile.TemporaryDirectory() as cfg:
            s = self.run_install(cfg)                                  # full install first, then switch
            s = self.run_install(cfg, "--background-only")
            self.assertEqual(s["env"]["CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION"], "false")
            for k in ("idleCompaction", "hooks", "permissions", "skillListingMaxDescChars", "fastModePerSessionOptIn"):
                self.assertNotIn(k, s)
            self.assertEqual(self.run_install(cfg, "--uninstall"), {})

    def test_users_own_idle_compaction_is_kept(self):
        with tempfile.TemporaryDirectory() as cfg:
            (Path(cfg) / "settings.json").write_text(json.dumps({"idleCompaction": False}))      # no marker: the user's
            self.assertIs(self.run_install(cfg)["idleCompaction"], False)
            self.assertEqual(self.run_install(cfg, "--uninstall"), {"idleCompaction": False})

    def test_says_when_a_rerun_drops_an_option(self):
        with tempfile.TemporaryDirectory() as cfg:
            go = lambda *a: subprocess.run(["bash", str(ROOT / "install.sh"), *a], env={**os.environ, "CLAUDE_CONFIG_DIR": cfg},
                                           check=True, capture_output=True, text=True).stdout
            go("--agy", "--pin")
            self.assertNotIn("note:", go("--agy", "--pin"))
            out = go()
            self.assertNotIn("--agy was on", out)                      # still on: it's the default
            self.assertIn("--pin was on", out)
            self.assertNotIn("note:", go())
            self.assertNotIn("note:", go("--no-agy"))                  # turned off on purpose
            go()
            self.assertIn("--agy was on", go("--background-only"))

    def test_plugin_matches_package(self):
        pkg = json.loads((ROOT / "package.json").read_text())["version"]
        plug = json.loads((ROOT / ".claude-plugin/plugin.json").read_text())
        self.assertEqual((plug["name"], plug["version"]), ("lean", pkg))
        directory = json.loads((ROOT / "plugin/.claude-plugin/plugin.json").read_text())
        self.assertEqual((directory["name"], directory["version"]), ("lean", pkg))
        for c in ("install", "uninstall"):
            self.assertIn("install.sh", (ROOT / f"commands/{c}.md").read_text())

    def test_agy_default_and_opt_out(self):
        with tempfile.TemporaryDirectory() as cfg:
            m = lambda *a: [g["matcher"] for g in self.run_install(cfg, *a).get("hooks", {}).get("PreToolUse", [])]
            self.assertEqual(m(), ["WebSearch"])                       # on by default
            self.assertEqual(m("--agy"), ["WebSearch"])
            self.assertEqual(m("--no-agy"), [])
            self.assertEqual(m("--no-hook"), [])
            self.assertEqual(m("--background-only"), [])
            self.assertEqual(m("--background-only", "--agy"), ["WebSearch"])
            self.run_install(cfg, "--agy")
            self.assertEqual(self.run_install(cfg, "--uninstall"), {})


class AgySearch(unittest.TestCase):
    """The hook against a fake agy that logs the model it was asked for and runs the given shell snippet."""

    def ask(self, home, snippet=None):
        if snippet is not None:
            agy = Path(home) / "agy"
            agy.write_text(f'''#!/bin/sh
M=default; while [ $# -gt 0 ]; do [ "$1" = --model ] && M=$2; shift; done; echo "$M" >> "{home}/used"
{snippet}
''')
            agy.chmod(0o755)
        r = subprocess.run([sys.executable, str(ROOT / "hooks/agy_search.py")], capture_output=True, text=True,
                           env={"PATH": f"{home}:/usr/bin:/bin" if snippet is not None else "/nonexistent", "HOME": home},
                           input=json.dumps({"tool_name": "WebSearch", "tool_input": {"query": "x"}}))
        self.assertEqual(r.returncode, 0)
        used = Path(home) / "used"
        return json.loads(r.stdout or "{}"), used.read_text().split() if used.exists() else []

    def fell_back(self, d, why):
        self.assertNotIn("hookSpecificOutput", d)          # no decision: the native WebSearch runs
        self.assertIn(why, d["systemMessage"])

    def test_answers_with_agys_default_model(self):
        with tempfile.TemporaryDirectory() as h:
            d, used = self.ask(h, "printf 'Summary.\\nSources:\\n1. Title - https://example.com/a\\n'")
            self.assertEqual(used, ["default"])
            self.assertEqual(d["hookSpecificOutput"]["permissionDecision"], "deny")
            self.assertIn("https://example.com/a", d["hookSpecificOutput"]["permissionDecisionReason"])

    def test_asks_for_low_effort_and_retries_without_it(self):
        ok = "printf 'Summary.\\nSources:\\n1. Title - https://example.com/a\\n'"
        for snippet, calls in (
            (ok, ["low"]),
            ('case "$*" in *"--effort low"*) echo \'error: invalid model selection: m has no "low" effort\'; exit 1;; esac; ' + ok,
             ["low", "none"]),
        ):
            with tempfile.TemporaryDirectory() as h:
                agy = Path(h) / "agy"
                agy.write_text(f'#!/bin/sh\ncase "$*" in *"--effort low"*) echo low >> "{h}/e";; *) echo none >> "{h}/e";; esac\n{snippet}\n')
                agy.chmod(0o755)
                r = subprocess.run([sys.executable, str(ROOT / "hooks/agy_search.py")], capture_output=True, text=True,
                                   env={"PATH": f"{h}:/usr/bin:/bin", "HOME": h},
                                   input=json.dumps({"tool_name": "WebSearch", "tool_input": {"query": "x"}}))
                self.assertEqual((Path(h) / "e").read_text().split(), calls)
                self.assertEqual(json.loads(r.stdout)["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_quota_is_remembered(self):
        with tempfile.TemporaryDirectory() as h:
            quota = "echo 'Individual quota reached. Resets in 42h21m2s.' >&2; exit 1"
            d, used = self.ask(h, quota)
            self.assertEqual(used, ["default"])
            self.fell_back(d, "out of quota until")
            d, used = self.ask(h, quota)
            self.assertEqual(len(used), 1)                 # not asked again before the reset
            self.fell_back(d, "out of quota until")

    def test_says_why_it_fell_back(self):
        with tempfile.TemporaryDirectory() as h:
            self.assertEqual(self.ask(h)[0], {})           # no agy: says nothing, the native WebSearch runs
            self.fell_back(self.ask(h, "echo 'error: invalid model selection' >&2; exit 1")[0], "invalid model selection")
            self.fell_back(self.ask(h, "true")[0], "no output")


if __name__ == "__main__":
    unittest.main()
