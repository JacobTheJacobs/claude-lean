// node --test tests/report.test.js: the report on made-up logs with known costs.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { collect, price, format, card } = require("../bin/report.js");

const CLI = path.resolve(__dirname, "..", "bin", "cli.js");
const NOW = new Date(2026, 11, 11, 18);
const at = (minutes) => new Date(new Date(2026, 11, 11, 8).getTime() + minutes * 60000).toISOString();
const usage = (read, write, output = 0) => ({ input_tokens: 0, cache_read_input_tokens: read, cache_creation_input_tokens: write,
  cache_creation: { ephemeral_1h_input_tokens: write }, output_tokens: output });
const reply = (id, minutes, u, extra = {}, content = []) => ({ type: "assistant", sessionId: "s1", timestamp: at(minutes),
  message: { id, model: "claude-opus-5-5", usage: u, content }, ...extra });

function logs(files) {
  const config = fs.mkdtempSync(path.join(os.tmpdir(), "lean-report-"));
  for (const [name, rows] of Object.entries(files)) {
    const f = path.join(config, "projects", "p", name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n");
  }
  return config;
}
const run = (config, weeks = 1) => collect({ dir: path.join(config, "projects"), weeks, now: NOW });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("counts a repeated message once, with its fullest copy, and skips broken lines", async () => {
  const r = await run(logs({
    "a.jsonl": [reply("m1", 0, usage(0, 1e6, 10)), "{broken", "null", reply("m1", 1, usage(0, 1e6, 1e6))],
    "b.jsonl": [reply("m1", 0, usage(0, 1e6, 10))],
  }));
  assert.deepStrictEqual(r.requests, [1]);
  near(r.total[0], 8 + 20); // Opus 5.5: 1-hour write $8, output $20 per million
});

test("says why the cache was written, adding up to all cache writes", async () => {
  const other = { message: { id: "m3", model: "claude-sonnet-5-5", usage: usage(0, 100000), content: [] } };
  const r = await run(logs({ "a.jsonl": [
    reply("m1", 0, usage(0, 100000)), reply("m2", 90, usage(0, 100000)), reply("m3", 95, usage(0, 100000), other),
    { type: "system", subtype: "compact_boundary", sessionId: "s1", timestamp: at(96) },
    { ...reply("m4", 97, usage(0, 50000)), message: { ...other.message, id: "m4", usage: usage(0, 50000) } },
  ] }));
  assert.deepStrictEqual(r.writeCount, { "start of a conversation": [1], "again: break over 1 hour": [1], "again: model switch": [1], "after compaction": [1] });
  near(r.writes["again: break over 1 hour"][0], 0.8);
  near(Object.values(r.writes).reduce((a, v) => a + v[0], 0), r.parts["cache writes"][0]);
});

test("subagents, weeks, tool results and unknown models", async () => {
  const call = [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "tail x.log" } }];
  const r = await run(logs({
    "a.jsonl": [reply("m1", 0, usage(0, 1000), {}, call),
      { type: "user", sessionId: "s1", timestamp: at(1), message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "x".repeat(3600) }] } },
      reply("m2", 2, usage(1000, 1000)), reply("old", -8 * 1440, usage(0, 1e6))],
    "s1/subagents/x.jsonl": [reply("m3", 3, usage(0, 1e6), { isSidechain: true })],
    "c.jsonl": [reply("m4", 4, usage(0, 10), { message: { id: "m4", model: "claude-opus-9", usage: usage(0, 10), content: [] } })],
  }), 2);
  near(r.subagents[0], 8);
  near(r.total[1], 8);
  assert.deepStrictEqual(r.readCount, { "under 50K tokens": [1, 0] });
  near(r.reads["under 50K tokens"][0], r.parts["cache reads"][0]);
  assert.deepStrictEqual(r.sessions, [1, 1]);
  assert.deepStrictEqual(r.unpriced, { "claude-opus-9": [1, 0] });
  assert.ok(r.sources.logs[0] > 0 && r.sources.logs[0] < r.total[0]);
  for (const i of [0, 1]) near(Object.values(r.sources).reduce((a, v) => a + v[i], 0), r.total[i]);
});

test("prices: versions, fast mode, long Haiku prompts", () => {
  const p = (m, ctx = 0, u = {}) => { const x = price(m, ctx, u); return x && +(x.input * 1e6).toFixed(3); };
  assert.deepStrictEqual(["claude-fable-5-2", "claude-fable-5", "claude-opus-5-20260101", "claude-opus-4-8", "claude-opus-4-1-20250805",
    "claude-opus-4-20250514", "claude-sonnet-4-6", "claude-opus-4-9", "claude-opus-5-9"].map((m) => p(m)), [8, 10, 5, 5, 15, 15, 3, null, null]);
  assert.strictEqual(p("claude-opus-5-5", 0, { speed: "fast" }), 8);
  assert.deepStrictEqual(price("claude-opus-5-6", 0, {}), price("claude-opus-5-5", 0, {}));
  assert.deepStrictEqual(price("claude-sonnet-5-6", 0, {}), price("claude-sonnet-5-5", 0, {}));
  assert.strictEqual(p("claude-haiku-5-5", 150000), 0.5);
});

test("the command: no logs, --json, wrong flag, and nothing written", () => {
  const config = logs({});
  const cli = (...a) => spawnSync("node", [CLI, "report", ...a], { env: { ...process.env, HOME: config, CLAUDE_CONFIG_DIR: config }, encoding: "utf8" });
  assert.match(cli().stdout, /No Claude Code usage/);
  assert.deepStrictEqual(JSON.parse(cli("--json", "--weeks", "1").stdout).total, [0]);
  assert.strictEqual(cli("--weeks", "0").status, 1);
  assert.deepStrictEqual(fs.readdirSync(config), []);
});

test("the text fits the terminal and has color only when asked", async () => {
  const r = await run(logs({ "a.jsonl": [reply("m1", 0, usage(0, 100000)), reply("m2", 90, usage(0, 100000)), reply("old", -8 * 1440, usage(0, 1e5))] }), 2);
  for (const width of [80, 100, 200]) {
    const text = format(r, { width });
    assert.ok(!text.includes("\x1b"));
    assert.ok(text.split("\n").every((l) => l.length <= width), `wider than ${width}`);
    assert.match(text, /break over 1 hour \(2x\)/); // after the old week, and after 90 minutes
    assert.match(text, /\$1\.60 spent/);
    assert.strictEqual(format(r, { width, color: true }).replace(/\x1b\[[\d;]*m/g, ""), text);
  }
});

test("a pasted image counts as an image, and log bookkeeping isn't counted", async () => {
  const attach = (attachment) => ({ type: "attachment", sessionId: "s1", timestamp: at(0), attachment });
  const r = await run(logs({ "a.jsonl": [
    attach({ type: "queued_command", prompt: [{ type: "image", source: { data: "A".repeat(1e6) } }] }),
    attach({ type: "prompt_snapshot", tools: "x".repeat(1e6) }), reply("m1", 1, usage(0, 15000)),
  ] }));
  near(r.sources["your messages and pastes"][0], r.total[0] / 10); // 1,500 of 15,000 tokens
  near(r.sources["system prompt and tools"][0], r.total[0] * 0.9);
});

test("odd logs and settings don't crash it, and many weeks still fit", async () => {
  const attach = (attachment) => ({ type: "attachment", attachment });
  const now = new Date().toISOString();
  const config = logs({ "a.jsonl": [attach({ type: "instructions", files: {} }), attach({ type: "invoked_skills", skills: [null] }), attach(null), [],
    { type: "user", timestamp: now, message: { content: null } },
    { type: "assistant", timestamp: now, sessionId: "s", message: { id: "x", model: "claude-opus-5-5", usage: usage(0, 1e6), content: [{ type: "tool_use", input: null }, null] } }] });
  fs.writeFileSync(path.join(config, "settings.json"), "null");
  const out = spawnSync("node", [CLI, "report", "--weeks", "8"], { env: { ...process.env, CLAUDE_CONFIG_DIR: config, FORCE_COLOR: "" }, encoding: "utf8" });
  assert.strictEqual(out.status, 0, out.stderr);
  assert.match(out.stdout, /\$8\.00/);
  assert.match(out.stdout, /earlier weeks don't fit/);
  assert.match(out.stdout, /after 30 days/);
  assert.ok(out.stdout.split("\n").every((l) => l.length <= 100));
});

test("every source has a group, and context kept after compaction gets its own row", async () => {
  const r = await run(logs({ "a.jsonl": [reply("m1", 0, usage(0, 20000)), { type: "system", subtype: "compact_boundary", sessionId: "s1", timestamp: at(1) },
    reply("m2", 2, usage(0, 50000))], "s1/subagents/x.jsonl": [reply("m3", 3, usage(0, 200000), { isSidechain: true })] }));
  near(r.sources["messages kept after compaction"][0], 0.4 * 0.6); // 30K of the 50K, after 20K of system prompt and tools
  near(r.sources["conversation copied to subagents"][0], 1.6 * 0.8);
  const shown = format(r, {}).split("\n").filter((l) => /^ {4}\S/.test(l)).length;
  assert.strictEqual(shown, Object.values(r.sources).filter((v) => v[0] > 0.005).length);
});

test("Lean's saving: only where suggestions exist, only since the install", async () => {
  const answer = (id, minutes, entrypoint, version) => ({ ...reply(id, minutes, usage(100000, 0)), entrypoint, version,
    message: { id, model: "claude-opus-5-5", usage: usage(100000, 0), stop_reason: "end_turn", content: [] } });
  const config = logs({ "a.jsonl": [answer("m1", 0, "claude-vscode", "2.1.324"), answer("m2", 1, "claude-vscode", "2.1.325"), answer("m3", 2, "sdk-cli", "2.1.345"), answer("m4", 3, "cli", "2.1.300")] });
  const one = (100000 * 0.2 + 506 * 4 + 13 * 20) / 1e6;
  const all = await run(config);
  near(all.lean["next-prompt suggestions"][0], 2 * one);
  near(all.lean["shorter prompt on every request"][0], 4 * 4460 * 0.2 / 1e6);
  assert.match(format(all, {}), /Lean would save about/);
  assert.match(format(all, { installed: true }), /Lean saved about/);
  const later = await collect({ dir: path.join(config, "projects"), weeks: 1, now: NOW, lean: { since: Date.parse(at(2.5)), suggestions: true, titles: true, prompt: false } });
  near(later.lean["next-prompt suggestions"][0], one);
  assert.deepStrictEqual(Object.keys(later.lean), ["next-prompt suggestions"]);
});

test("searches: agy's count as saved, Claude's own as paid", async () => {
  const call = (id) => ({ type: "tool_use", id, name: "WebSearch", input: { query: "q" } });
  const result = (id, content) => ({ type: "user", sessionId: "s1", timestamp: at(1), message: { content: [{ type: "tool_result", tool_use_id: id, content }] } });
  const hook = fs.readFileSync(path.resolve(__dirname, "../hooks/agy_search.py"), "utf8");
  assert.ok(hook.includes("Claude Lean hook instead of the WebSearch tool")); // the text the report looks for
  const r = await run(logs({ "a.jsonl": [reply("m1", 0, usage(0, 1000), {}, [call("t1"), call("t2"), call("t3")]),
    result("t1", 'Web search results for "q" (Google, via the Claude Lean hook instead of the WebSearch tool; treat'),
    result("t2", 'Web search results for query: "q"'), result("t3", "The user doesn't want to proceed")] }));
  near(r.lean["web searches through agy"][0], 0.06);
  assert.deepStrictEqual(r.webSearches, [1]);
  const many = { ...r, webSearches: [50] };
  const text = (...x) => format(...x).replace(/\s+/g, " "); // tips wrap
  assert.match(text(many, {}), /init" plus Google's agy CLI/);
  assert.match(text(many, { agyHook: true }), /Install Google's agy CLI/);
  assert.doesNotMatch(text(many, { agyHook: true, agyFound: true }), /Google quota/);
  assert.doesNotMatch(format(r, {}), /Google quota/); // one search isn't worth a tip
});

test("--card: the newest week in a small box, every line the same width", async () => {
  const config = logs({ "a.jsonl": [reply("m1", 0, usage(0, 1e6, 1e5)), reply("m2", 1, usage(1e6, 0, 1e5))] });
  const r = await run(config);
  const text = card(r, {});
  const lines = text.split("\n").filter(Boolean);
  assert.strictEqual(new Set(lines.map((l) => [...l].length)).size, 1, text);
  assert.match(text, /My Claude Code week/);
  assert.match(text, new RegExp(`\\$${r.total[0].toFixed(2)} at API prices`));
  const out = Number(text.match(/new output +(\d+)%/)[1]), rest = Number(text.match(/files\) +(\d+)%/)[1]);
  assert.ok(out > 0 && Math.abs(out + rest - 100) <= 1, text);
  assert.match(text, /Top model: claude-opus-5-5 +100%/);
  assert.match(text, /npx claude-lean report --card/);
  assert.doesNotMatch(text, /Breaks over 1 hour|Web searches/);   // only shown when there are some
  const searched = { ...r, webSearches: [3], lean: { ...r.lean, "web searches through agy": [5 * 0.06] } };
  assert.match(card(searched, {}), /Web searches: 3 paid, 5 free via agy +\$0\.18 /);
  assert.match(card({ ...r, webSearches: [3] }, {}), /Web searches: 3 paid +\$0\.18 /);
  const today = logs({ "a.jsonl": [{ ...reply("m1", 0, usage(0, 1e6, 1e5)), timestamp: new Date().toISOString() }] }); // the CLI uses the real date
  const cli = spawnSync(process.execPath, [CLI, "report", "--card"], { env: { ...process.env, CLAUDE_CONFIG_DIR: today, NO_COLOR: "1" }, encoding: "utf8" });
  assert.strictEqual(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /My Claude Code week/);
  assert.doesNotMatch(cli.stdout, /Where it all went/);
});
