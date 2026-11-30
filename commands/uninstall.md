---
description: Remove the settings Claude Lean added to ~/.claude/settings.json (keeps everything else)
disable-model-invocation: true
allowed-tools: Bash(bash:*)
---
!`bash "${CLAUDE_PLUGIN_ROOT}/install.sh" --uninstall`

Tell the user in one short sentence what the output above says was removed, and that they can now uninstall the plugin with /plugin.
