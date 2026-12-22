# Claude Lean — Claude Code Token & Cost Optimizer

**Reduce Claude Code token usage by cutting unnecessary background requests and repeated prompt overhead.** No new behavioral instructions. No telemetry. One command to install.

`npx claude-lean init`

![Claude Lean demo: the report card, the install, and the measured results](https://raw.githubusercontent.com/JacobTheJacobs/claude-lean/master/docs/demo.gif)

Claude Code can consume tokens on things you never explicitly asked for: next-prompt suggestions, automatic session titles, idle recaps, and repeated tool and skill metadata.

**Claude Lean is a free, open-source Claude Code optimizer** that helps reduce this hidden overhead while keeping your normal coding workflow.

### Tested on real coding tasks

| Benchmark | Result |
|---|---|
| SWE-bench Verified, Sonnet 4.6 | 20/33 tasks solved with or without Lean |
| SWE-bench execution time | 24% faster in the tested run |
| SWE-bench cost | Approximately 20% lower in the tested run |
| THOL benchmark | 12% lower cost |
| Three-prompt interactive session | 53% fewer tokens in one measured example |

Results depend on your workload, model and Claude Code version. The SWE-bench result covers 33 tasks, not the full benchmark.

### Stop spending tokens on unnecessary overhead

Claude Lean reduces background requests, removes a rarely used tool entry, shortens repeated skill descriptions, and helps avoid accidental prompt-cache invalidation.

The full skill content still loads when needed, and your existing configuration is backed up during installation.

**Free and open source · MIT licensed · No telemetry · Reversible installation**

### Install in one command

`npx claude-lean init`

Verify: `npx claude-lean doctor`

See what your Claude Code usage costs and why, from your local logs: `npx claude-lean report`

Or just the headline, for a screenshot: `npx claude-lean report --card`

```
╭────────────────────────────────────────────────────╮
│ My Claude Code week                Dec 16 - Dec 22 │
│ $936.13 at API prices                              │
│ 10 sessions, 9,646 requests                        │
│                                                    │
│ Claude's new output                            22% │
│ Reading context (prompt, chat, files)          78% │
│ Breaks over 1 hour                         $110.73 │
│ Web searches: 1,651 paid, 30 free via agy   $99.06 │
│ Top model: claude-opus-5-5                     57% │
│ Lean saved                                  $72.23 │
│                                                    │
│ npx claude-lean report --card                      │
╰────────────────────────────────────────────────────╯
```

Web searches run through Google when its agy CLI is installed, on your own quota. Turn it off with `npx claude-lean init --no-agy`.

Uninstall: `npx claude-lean uninstall`

**Smaller prompts. Fewer background requests. Less wasted context.**
