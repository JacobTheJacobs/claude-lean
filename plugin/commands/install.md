---
description: Turn on Claude Lean's settings in your Claude Code user settings (backs the file up first, never overrides your own values)
argument-hint: "[--background-only]"
disable-model-invocation: true
---
Install Claude Lean's settings into the Claude Code user settings file, `~/.claude/settings.json`. Arguments: "$ARGUMENTS".

Follow these steps exactly. Change nothing else in the file.

1. Read `~/.claude/settings.json`. If it doesn't exist, treat it as `{}`. If it isn't valid JSON, stop and tell the user to fix it first.
2. If it exists, write an exact copy of its current contents to `~/.claude/settings.json.claude-lean.bak` before changing anything.
3. Decide what to add. Always:
   - in `env`: `"CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION": "false"`, `"CLAUDE_CODE_ENABLE_AWAY_SUMMARY": "0"`, `"CLAUDE_CODE_DISABLE_TERMINAL_TITLE": "1"`, `"CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES": "1"`, `"CLAUDE_CODE_GOAL_CHECKIN_MINUTES": "0"`

   Unless the arguments contain `--background-only`, also:
   - top level: `"skillListingMaxDescChars": 200` and `"fastModePerSessionOptIn": true`
   - `"ListAgents"` in the `permissions.deny` list
   If `env.CLAUDE_LEAN_V2_ADDED` contains `setting:idleCompaction` and `idleCompaction` is `false`, remove `idleCompaction`: an earlier version added it by mistake.
4. Add each item only if that key is not already set. If the user already has a value for a key, keep theirs. For `permissions.deny`, append `"ListAgents"` only if it isn't in the list; create `permissions` and `deny` if missing. Keep every other key, value and list entry exactly as it was.
5. Record what you added in `env.CLAUDE_LEAN_V2_ADDED`: a comma-separated list, no spaces, of `env:NAME`, `setting:NAME` or `deny:ListAgents`, one per item you actually added, in the order of step 3. If it already exists, replace it. If you added nothing, don't create it.
6. Write the file back as JSON with 2-space indentation.
7. Tell the user in one or two short sentences what you added (or that everything was already set) and that it takes effect in the next Claude Code session.
