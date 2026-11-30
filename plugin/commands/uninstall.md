---
description: Remove the settings Claude Lean added to your Claude Code user settings (keeps everything else)
disable-model-invocation: true
---
Remove Claude Lean's settings from the Claude Code user settings file, `~/.claude/settings.json`.

Follow these steps exactly. Change nothing else in the file.

1. Read `~/.claude/settings.json`. If it doesn't exist or has no `env.CLAUDE_LEAN_V2_ADDED`, tell the user there is nothing to remove and stop.
2. Write an exact copy of its current contents to `~/.claude/settings.json.claude-lean.bak`.
3. `env.CLAUDE_LEAN_V2_ADDED` is a comma-separated list. For each item, remove only what it names, and only if it still holds Claude Lean's value (a value the user changed since is theirs; keep it):
   - `env:NAME`: remove `env.NAME` if it is one of `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION` = `"false"`, `CLAUDE_CODE_ENABLE_AWAY_SUMMARY` = `"0"`, `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` = `"1"`, `CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES` = `"1"`, `CLAUDE_CODE_GOAL_CHECKIN_MINUTES` = `"0"`, `DISABLE_AUTOUPDATER` = `"1"`.
   - `setting:NAME`: remove the top-level key if it is `idleCompaction` = `false`, `skillListingMaxDescChars` = `200`, `fastModePerSessionOptIn` = `true` or `promptCacheTtl` = `"1h"`.
   - `deny:ListAgents`: remove `"ListAgents"` from `permissions.deny`.
4. Remove `env.CLAUDE_LEAN_V2_ADDED`. Then remove `permissions.deny` if it is now empty, `permissions` if it is now empty, and `env` if it is now empty.
5. Write the file back as JSON with 2-space indentation, and tell the user in one short sentence what you removed and that they can now uninstall the plugin with /plugin.
