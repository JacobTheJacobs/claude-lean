# Lean (Claude Lean as a plugin)

Makes Claude Code cheaper without changing how Claude works. After installing, run `/lean:install` once. It adds a
few settings to `~/.claude/settings.json` (backing it up first, never overriding your own values):

- Background requests off: next-prompt suggestions, session titles, recaps, agent progress summaries and idle
  check-ins.
- The rarely used ListAgents tool off, and skill descriptions capped at 200 characters (the full skill still loads).
- Fast mode (`/fast`) lasts only the session you turn it on in.

`/lean:install --background-only` adds only the background-request settings. `/lean:uninstall` removes what it added.

This is the code-free version for Anthropic's plugin directory. The npm installer (`npx claude-lean init`) and the
GitHub marketplace plugin apply the same settings with a script, and also run
web searches through Google when its agy CLI is installed (`--no-agy` turns that off).

Full project, measurements and the npm installer: https://github.com/JacobTheJacobs/claude-lean
