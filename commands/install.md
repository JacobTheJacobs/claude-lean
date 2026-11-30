---
description: Turn on Claude Lean's settings in ~/.claude/settings.json (backs it up first, never overrides your own values)
argument-hint: "[--background-only] [--agy] [--pin] [--cache-1h]"
disable-model-invocation: true
allowed-tools: Bash(bash:*)
---
!`bash "${CLAUDE_PLUGIN_ROOT}/install.sh" --no-hook $ARGUMENTS`

Tell the user in one or two short sentences what the output above says was installed (or the error), and that the settings take effect in the next Claude Code session.
