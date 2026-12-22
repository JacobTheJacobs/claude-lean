// claude-lean report: what your Claude Code usage costs at API list prices, from the session logs Claude Code keeps in
// ~/.claude/projects. Reads local files only: nothing is written or sent anywhere.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const readline = require("readline");

// [model id contains, input, output, cache read] in $ per million tokens, from Anthropic's pricing page (2026-12-11).
// Versions are spelled out so that a new model shows up as "not priced" instead of getting an older model's price.
const PRICES = [
  [/(fable|mythos)-5-2/, 8, 40, 0.2], [/(fable|mythos)-5-1/, 10, 50, 0.25], [/(fable|mythos)-5(?!-\d\b)/, 10, 50, 1],
  [/opus-5-[56]/, 4, 20, 0.2], [/opus-5(?!-\d\b)/, 5, 25, 0.5], [/opus-4-[5-8]/, 5, 25, 0.5], [/opus-4(?!-[2-9]\b)/, 15, 75, 1.5],
  [/sonnet-5-[56]/, 2, 10, 0.1], [/sonnet-5(?!-\d\b)/, 2, 10, 0.2], [/sonnet-4(?!-[7-9]\b)/, 3, 15, 0.3],
  [/haiku-5-5/, 0.1, 0.5, 0.01], [/haiku-4-5/, 1, 5, 0.1],
];
const WRITE_5M = 1.25, WRITE_1H = 2, FAST = 2; // multiples of the normal price
const CHARS_PER_TOKEN = 2.3; // measured on Claude 5 models from how much real tool results grew the context; used for estimates only
const MAX_FIXED = 40000; // tokens of system prompt and tools; a first request with more has a copied conversation in it
// What Lean removes, in tokens, measured through a logging proxy (3-prompt chats, Claude Code 2.1.345). A suggestion
// also re-reads the whole conversation.
const SUGGESTION = { input: 506, output: 13 }, TITLE = { input: 1242, output: 15 }, SHORTER_PROMPT = 4460;
const PAID_SEARCH = 0.06; // $ per WebSearch: the search fee plus its own model request, measured on search-heavy tasks
const HOUR = 3600e3;
const UNKNOWN = "not identified";
const KEPT = "messages kept after compaction", COPIED = "conversation copied to subagents";
const GROUPS = [
  ["Claude", ["Claude's new output", "Claude's earlier replies", "Claude's earlier thinking"]],
  ["Tool results", ["shell: other", "shell: tests and builds", "logs", "images and PDFs", "file reads", "web search and fetch", "subagent reports", "MCP tools", "other tools"]],
  ["Setup", ["system prompt and tools", "CLAUDE.md and memory", "skills", "reminders"]],
  ["You and history", ["your messages and pastes", "compaction summaries", KEPT, COPIED, UNKNOWN]],
];
const BREAK = "again: break over 1 hour";
const SIZES = [[50e3, "under 50K tokens"], [100e3, "50K to 100K"], [200e3, "100K to 200K"], [400e3, "200K to 400K"], [Infinity, "over 400K"]];

function price(model, context, usage) {
  const p = PRICES.find(([re]) => re.test(model));
  if (!p) return null;
  const x = (/haiku-5-5/.test(model) && context > 100000 ? 5 : 1) * (usage.speed === "fast" ? FAST : 1) / 1e6;
  return { input: p[1] * x, output: p[2] * x, read: p[3] * x };
}

// Claude Code asks for a next-prompt suggestion in the terminal, and in VS Code since 2.1.325; not in scripts (claude -p).
function hasSuggestions(m) {
  if (m.entrypoint === "cli") return true;
  const [a, b, c] = String(m.version).split(".").map(Number);
  return m.entrypoint === "claude-vscode" && (a > 2 || (a === 2 && (b > 1 || (b === 1 && c >= 325))));
}

function tokens(u) {
  const input = u.input_tokens || 0, write = u.cache_creation_input_tokens || 0, read = u.cache_read_input_tokens || 0;
  const write1h = (u.cache_creation || {}).ephemeral_1h_input_tokens || 0;
  return { input, write, write1h, read, output: u.output_tokens || 0, context: input + write + read };
}

function costOf(t, p) {
  return {
    "cache reads": t.read * p.read,
    "cache writes": ((t.write - t.write1h) * WRITE_5M + t.write1h * WRITE_1H) * p.input,
    output: t.output * p.output,
    "uncached input": t.input * p.input,
  };
}

const list = (x) => (Array.isArray(x) ? x : []);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function size(c) {
  if (typeof c === "string") return c.length / CHARS_PER_TOKEN;
  if (Array.isArray(c)) return sum(c.map(size));
  if (!c || typeof c !== "object") return 0;
  if (c.type === "image") return 1500;
  if (c.type === "document") return 5000;
  if (c.type === "thinking" || c.type === "redacted_thinking") return 0;
  if (typeof c.text === "string") return c.text.length / CHARS_PER_TOKEN;
  if (c.content !== undefined) return size(c.content);
  return JSON.stringify(c).length / CHARS_PER_TOKEN;
}

const LOG = /\.log\b|\.output\b|\btail\b|journalctl|docker logs|\/logs?\//;
const TEST = /pytest|npm (run )?(test|build|i\b|install)|node --test|\bmake\b|pip install|tsc\b|playwright|cargo|go test/;
function toolKind(name, input) {
  const file = String(input.file_path || ""), cmd = String(input.command || "");
  if (name === "Bash") return TEST.test(cmd) ? "shell: tests and builds" : LOG.test(cmd) ? "logs" : "shell: other";
  if (name === "Read") return LOG.test(file) ? "logs" : /\.(png|jpe?g|webp|gif|pdf)$/i.test(file) ? "images and PDFs" : "file reads";
  if (name === "WebSearch" || name === "WebFetch") return "web search and fetch";
  if (name === "Agent" || name === "Task" || name === "SendMessage") return "subagent reports";
  return name.startsWith("mcp__") ? "MCP tools" : "other tools";
}

// What an attachment in the log adds to the conversation, as [kind, size]. The rest (hook output, prompt snapshots, tool
// records) is bookkeeping that isn't sent as such.
const REMINDERS = { edited_text_file: "snippet", plan_file_reference: "planContent", hook_additional_context: "content",
  deferred_tools_delta: "addedLines", agent_listing_delta: "addedLines", total_tokens_reminder: "text", todo_reminder: "content", task_reminder: "content" };
function attachment(a) {
  if (a.type === "queued_command") return ["your messages and pastes", size(a.prompt)];
  if (a.type === "file") return ["file reads", size(a.content?.file?.content ?? a.content)];
  if (a.type === "instructions") return ["CLAUDE.md and memory", sum(list(a.files).map((f) => size(f?.content)))];
  if (a.type === "nested_memory") return ["CLAUDE.md and memory", size(a.content?.content)];
  if (a.type === "skill_listing") return ["skills", size(a.content)];
  if (a.type === "invoked_skills") return ["skills", sum(list(a.skills).map((k) => size(k?.content)))];
  return REMINDERS[a.type] ? ["reminders", size(a[REMINDERS[a.type]])] : null;
}

// Who answered a WebSearch: "agy" (Lean's Google search hook, free), "paid" (Claude's own), or null when it isn't a search result.
function searchKind(content) {
  const text = typeof content === "string" ? content : String(list(content)[0]?.text || "");
  if (/Claude Lean hook instead of the WebSearch tool/.test(text.slice(0, 1000))) return "agy";
  return text.startsWith("Web search results for query:") ? "paid" : null;
}

function listLogs(dir, since, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listLogs(p, since, out);
    else if (e.name.endsWith(".jsonl")) {
      try { if (fs.statSync(p).mtimeMs >= since) out.push(p); } catch {}
    }
  }
  return out;
}

// One log as a list of small events, so a log of hundreds of MB doesn't have to fit in memory.
async function readEvents(file) {
  const events = [], inSubagents = file.split(path.sep).includes("subagents");
  const lines = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (!d || typeof d !== "object") continue;
    const time = Date.parse(d.timestamp), m = d.message;
    const base = { time, key: inSubagents ? file : d.sessionId, side: !!d.isSidechain || inSubagents, skip: !!d.isSidechain && !inSubagents };
    if (d.type === "attachment") {
      const a = attachment(d.attachment || {});
      if (a) events.push({ ...base, kind: "attachment", what: a[0], size: a[1] });
    } else if (d.subtype === "compact_boundary") events.push({ ...base, kind: "compact" });
    else if (!m || typeof m !== "object" || !time) continue;
    else if (d.type === "assistant") {
      const blocks = list(m.content);
      events.push({
        ...base, kind: "assistant", id: m.id || d.uuid, model: String(m.model || ""), usage: m.usage, size: size(blocks),
        stop: m.stop_reason, entrypoint: d.entrypoint, version: d.version,
        tools: blocks.filter((b) => b && b.type === "tool_use").map((b) => [b.id, toolKind(String(b.name || ""), b.input || {})]),
      });
    } else if (d.type === "user") {
      const results = [];
      let own = 0;
      for (const b of Array.isArray(m.content) ? m.content : [m.content]) {
        if (b && b.type === "tool_result") results.push([b.tool_use_id, size(b.content), searchKind(b.content)]);
        else own += size(b);
      }
      events.push({ ...base, kind: "user", size: own, results, what: d.isCompactSummary ? "compaction summaries" : d.isMeta ? "reminders" : "your messages and pastes" });
    }
  }
  return events;
}

// Adds `n` to table[name][week]; weeks count back from today (0 = the last 7 days).
function adder(weeks) {
  return (table, name, week, n) => { (table[name] = table[name] || Array(weeks).fill(0))[week] += n; };
}

async function collect({ dir, weeks, now = new Date(), lean = { since: 0, suggestions: true, titles: true, prompt: true } }) {
  const day = (back) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1 - back).getTime();
  const starts = Array.from({ length: weeks }, (_, i) => day(7 * (i + 1)));
  const weekOf = (t) => (t >= day(0) ? -1 : starts.findIndex((s) => t >= s));
  const add = adder(weeks);
  const r = { periods: starts.map((s, i) => [s, day(7 * i + 1)]), total: Array(weeks).fill(0), requests: Array(weeks).fill(0),
    sessions: Array(weeks).fill(0), subagents: Array(weeks).fill(0), webSearches: Array(weeks).fill(0),
    parts: {}, models: {}, writes: {}, writeCount: {}, reads: {}, readCount: {}, sources: {}, unpriced: {}, unreadable: 0, lean: {} };
  const messages = new Map(), compactions = new Map(), shared = new Set(), searched = new Set();

  for (const file of listLogs(dir, starts[weeks - 1])) {
    let events;
    try { events = await readEvents(file); } catch { r.unreadable++; continue; }
    const best = new Map(), visible = new Map();
    for (const e of events) {
      if (e.kind === "compact") { if (e.time) compactions.set(e.key, [...(compactions.get(e.key) || []), e.time]); continue; }
      if (e.kind !== "assistant" || !e.usage || e.model.includes("synthetic")) continue;
      visible.set(e.id, (visible.get(e.id) || 0) + e.size);
      const fuller = (u) => !u || (e.usage.output_tokens || 0) >= (u.output_tokens || 0);
      if (fuller(best.get(e.id))) best.set(e.id, e.usage);
      // A streamed reply is logged in pieces and a resumed session repeats old ones: count each id once, fullest copy.
      const old = messages.get(e.id);
      if (!old) messages.set(e.id, { first: e.time, last: e.time, key: e.key, side: e.side, model: e.model, usage: e.usage, stop: e.stop, entrypoint: e.entrypoint, version: e.version });
      else {
        old.stop = old.stop || e.stop;
        old.first = Math.min(old.first, e.time); old.last = Math.max(old.last, e.time);
        if (fuller(old.usage)) old.usage = e.usage;
      }
    }

    // Share each request's input cost between the things in its context, by estimated size. Whatever the first request
    // holds beyond the logged items is the system prompt and tool definitions, which every later request has too.
    let context = {}, fixed = null, compacted = false;
    const put = (k, n) => { context[k] = (context[k] || 0) + n; };
    const kinds = new Map(), done = new Set();
    for (const e of events) {
      if (e.kind === "compact") { context = {}; compacted = true; continue; }
      if (e.skip) continue;
      if (e.kind === "attachment") { put(e.what, e.size); continue; }
      if (e.kind === "user") {
        put(e.what, e.size);
        for (const [id, n, search] of e.results) {
          put(kinds.get(id) || "other tools", n);
          const week = weekOf(e.time);
          if (!search || week < 0 || searched.has(id)) continue;
          searched.add(id);
          if (search === "paid") r.webSearches[week]++;
          else add(r.lean, "web searches through agy", week, PAID_SEARCH);
        }
        continue;
      }
      const week = weekOf(e.time), u = best.get(e.id);
      if (u && !done.has(e.id)) {
        done.add(e.id);
        const t = tokens(u), p = price(e.model, t.context, u);
        const extra = Math.max(0, t.context - sum(Object.values(context)) - (fixed || 0));
        if (fixed === null) {
          fixed = Math.min(MAX_FIXED, extra);
          if (extra > fixed) put(e.side ? COPIED : UNKNOWN, extra - fixed);
        } else if (compacted && extra) put(KEPT, extra);
        compacted = false;
        const known = sum(Object.values(context));
        if (week >= 0 && p && t.context && !shared.has(e.id)) {
          shared.add(e.id);
          const c = costOf(t, p), inputCost = c["cache reads"] + c["cache writes"] + c["uncached input"];
          const whole = Math.max(t.context, known + fixed);
          for (const [k, n] of Object.entries(context)) add(r.sources, k, week, inputCost * n / whole);
          add(r.sources, "system prompt and tools", week, inputCost * fixed / whole);
          add(r.sources, "Claude's new output", week, c.output);
        }
        put("Claude's earlier thinking", Math.max(0, t.output - (visible.get(e.id) || 0)));
      }
      put("Claude's earlier replies", e.size);
      for (const [id, kind] of e.tools) kinds.set(id, kind);
    }
  }

  const conversations = new Map(), sessions = starts.map(() => new Set());
  for (const m of messages.values()) {
    if (!conversations.has(m.key)) conversations.set(m.key, []);
    conversations.get(m.key).push(m);
    const week = weekOf(m.first);
    if (week < 0) continue;
    const t = tokens(m.usage), p = price(m.model, t.context, m.usage);
    if (!p) { add(r.unpriced, m.model, week, 1); continue; }
    const c = costOf(t, p), usd = sum(Object.values(c));
    for (const [k, v] of Object.entries(c)) add(r.parts, k, week, v);
    add(r.models, m.model, week, usd);
    if (t.read) {
      const size = SIZES.find(([max]) => t.context < max)[1];
      add(r.reads, size, week, c["cache reads"]);
      add(r.readCount, size, week, 1);
    }
    r.total[week] += usd; r.requests[week]++;
    if (!m.side && m.first >= lean.since) {
      if (lean.suggestions && m.stop === "end_turn" && hasSuggestions(m)) {
        add(r.lean, "next-prompt suggestions", week, t.context * p.read + SUGGESTION.input * p.input + SUGGESTION.output * p.output);
      }
      if (lean.prompt && t.context) add(r.lean, "shorter prompt on every request", week, (usd - c.output) * Math.min(1, SHORTER_PROMPT / t.context));
    }
    if (m.side) r.subagents[week] += usd; else sessions[week].add(m.key);
  }
  r.sessions = sessions.map((s) => s.size);
  r.total.forEach((usd, i) => add(r.sources, UNKNOWN, i, Math.max(0, usd - sum(Object.values(r.sources).map((v) => v[i])))));

  // Why each cache write happened. Context the previous request had but this one couldn't read was written again.
  for (const [key, list] of conversations) {
    list.sort((a, b) => a.first - b.first);
    const start = list[0], startWeek = weekOf(start.first), startPrice = price(start.model, 0, {});
    if (lean.titles && !start.side && start.entrypoint === "cli" && startWeek >= 0 && startPrice && start.first >= lean.since) {
      add(r.lean, "session titles", startWeek, TITLE.input * startPrice.input + TITLE.output * startPrice.output);
    }
    let prev = null;
    for (const m of list) {
      const t = tokens(m.usage), p = price(m.model, t.context, m.usage), week = weekOf(m.first);
      if (week >= 0 && p && t.write) {
        const note = (why, n) => {
          if (!n) return;
          add(r.writes, why, week, costOf(t, p)["cache writes"] * n / t.write);
          add(r.writeCount, why, week, 1);
        };
        const lost = prev ? Math.min(t.write, Math.max(0, prev.context - t.read)) : 0, gap = prev ? m.first - prev.last : 0;
        if (!prev) note("start of a conversation", t.write);
        else if ((compactions.get(key) || []).some((c) => prev.first <= c && c <= m.last)) note("after compaction", t.write);
        else if (lost <= 2000) note("new content", t.write);
        else {
          note("new content", t.write - lost);
          note(m.model !== prev.model ? "again: model switch" : gap > HOUR ? BREAK
            : gap > HOUR / 12 && !prev.hour ? "again: break over 5 min" : "again: other", lost);
        }
      }
      prev = { first: m.first, last: m.last, context: t.context, model: m.model, hour: t.write ? t.write1h > 0 : !!(prev && prev.hour) };
    }
  }
  return r;
}

// Text for the terminal: a box with the total, then one bar per row for the newest week; earlier weeks on the right.
function format(r, { idleCompactionOff, installed = false, agyHook = false, agyFound = false, logDays = 30, color = false, width = 100 }) {
  const paint = (code) => (s) => (color && s ? `\x1b[${code}m${s}\x1b[0m` : s);
  const bold = paint("1"), dim = paint("2"), accent = paint("38;5;173"), green = paint("32"), yellow = paint("33"), blue = paint("38;5;110");
  const plain = (s) => s.replace(/\x1b\[[\d;]*m/g, "").length;
  const usd = (n) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = (n) => n.toLocaleString("en-US");
  const date = (t) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const period = ([a, b]) => `${date(a)} - ${date(b)}`;
  const total = r.total[0], weeks = r.total.length;
  const NAME = 37, COL = 17, NUMBERS = 17;
  const older = Math.min(weeks - 1, Math.max(0, Math.floor((width - 2 - NAME - NUMBERS) / COL))); // earlier weeks that fit
  const room = Math.min(26, width - 2 - NAME - NUMBERS - older * COL), bar = room >= 8 ? room : 0;
  const line = 2 + NAME + bar + NUMBERS + older * COL;
  const out = [""];

  const inner = line - 4, boxed = (l, right = "") => out.push(`  ${dim("│")} ${l}${" ".repeat(Math.max(1, inner - 2 - plain(l) - plain(right)))}${right} ${dim("│")}`);
  out.push(`  ${dim(`╭${"─".repeat(inner)}╮`)}`);
  boxed(accent(bold("Claude Code usage")), period(r.periods[0]));
  boxed(`${bold(usd(total))} spent`);
  const saved = r.total.map((_, i) => sum(Object.values(r.lean).map((v) => v[i])));
  if (saved[0] >= 0.005) {
    const inBill = installed ? 0 : (r.lean["shorter prompt on every request"] || [0])[0]; // the only part the logs already include
    const share = Math.round(100 * saved[0] / (total + saved[0] - inBill));
    boxed(`${green(bold(`Lean ${installed ? "saved" : "would save"} about ${usd(saved[0])}`))} ${dim(`(${share}% of the cost without Lean)`)}`);
  }
  boxed(dim(`${num(r.sessions[0])} session${r.sessions[0] === 1 ? "" : "s"}  ·  ${num(r.requests[0])} requests  ·  ${usd(r.subagents[0])} in subagents`));
  boxed(dim("API list prices; a subscription isn't billed this way"));
  out.push(`  ${dim(`╰${"─".repeat(inner)}╯`)}`);

  const row = (name, v, max, { group = false, tint = accent } = {}) => {
    const share = total ? v[0] / total : 0, cells = max ? Math.round(v[0] / max * bar * 2) : 0;
    const drawn = "━".repeat(cells >> 1) + (cells % 2 ? "╸" : v[0] >= 0.005 && !cells && bar ? "╸" : "");
    const percent = (share > 0 && share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`).padStart(6);
    const strong = group ? bold : (x) => x;
    out.push(`  ${strong(name.padEnd(NAME))}${tint(drawn)}${" ".repeat(bar - drawn.length)}${strong(usd(v[0]).padStart(11) + percent)}${dim(v.slice(1, 1 + older).map((n) => usd(n).padStart(COL)).join(""))}`);
  };
  const title = (text, about) => {
    out.push("", `  ${accent(bold(text))}${" ".repeat(Math.max(1, NAME + bar + NUMBERS - text.length))}${dim(r.periods.slice(1, 1 + older).map((p) => period(p).padStart(COL)).join(""))}`);
    if (about) wrap("", about, dim);
  };
  const wrap = (mark, text, style) => {
    const lines = [""];
    for (const w of text.split(" ")) {
      if (lines[lines.length - 1].length + w.length >= line - 8) lines.push("");
      lines[lines.length - 1] += (lines[lines.length - 1] ? " " : "") + w;
    }
    const pad = mark ? 6 : 0;
    lines.forEach((l, i) => out.push(`  ${i ? " ".repeat(pad) : style(mark.padEnd(pad))}${style === dim ? dim(l) : l}`));
  };
  const rowsOf = (table) => Object.entries(table).filter(([, v]) => sum(v) >= 0.005).sort((a, b) => b[1][0] - a[1][0] || sum(b[1]) - sum(a[1]));
  const section = (text, table, { label = (k) => k, about, order } = {}) => {
    const rows = rowsOf(table);
    if (!rows.length) return;
    if (order) rows.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
    title(text, about);
    for (const [k, v] of rows) row(label(k), v, Math.max(...rows.map((x) => x[1][0])));
  };

  const groups = GROUPS.map(([name, kinds]) => [name, rowsOf(Object.fromEntries(kinds.filter((k) => r.sources[k]).map((k) => [k, r.sources[k]])))])
    .filter(([, rows]) => rows.length).map(([name, rows]) => [name, rows, r.total.map((_, i) => sum(rows.map(([, v]) => v[i])))])
    .sort((a, b) => b[2][0] - a[2][0]);
  if (groups.length) {
    title("Where it all went (estimate)", "Everything counts again each time a later request re-reads it.");
    const max = Math.max(...groups.map((g) => g[2][0]));
    groups.forEach(([name, rows, v], i) => {
      if (i) out.push("");
      row(name, v, max, { group: true });
      for (const [k, x] of rows) row(`  ${k.replace("Claude's ", "")}`, x, max, { tint: blue });
    });
  }
  section(`What Lean ${installed ? "saved" : "would save"} (estimate)`, r.lean,
    { about: "From measured request sizes. On the high side: it assumes a suggestion after every answer." });
  section("Cache writes, by reason", r.writes, { label: (k) => `${k} (${num(r.writeCount[k][0])}x)`, about: "Saving the conversation for cheap re-reading. \"again\" = saved before, then lost." });
  section("Cache reads, by context size", r.reads, { label: (k) => `${k} (${num(r.readCount[k][0])}x)`, order: SIZES.map(([, k]) => k), about: "Each request re-reads the whole conversation, so long ones cost more." });
  section("By type", r.parts);
  section("By model", r.models);

  out.push("");
  if (idleCompactionOff) wrap("Tip", "Idle compaction is off in your settings. It makes breaks over 1 hour cheaper in long conversations: remove \"idleCompaction\": false.", yellow);
  else if (sum(r.writes[BREAK] || [0]) > 0.1 * sum(r.total)) wrap("Tip", "Breaks over 1 hour are a large part. Use /compact before a long break, or /clear when the next task is new.", yellow);
  const searches = sum(r.webSearches);
  if (!(agyHook && agyFound) && searches * PAID_SEARCH >= 1) wrap("Tip", `${searches} paid web searches cost about ${usd(searches * PAID_SEARCH)}. ${agyHook ? "Install Google's agy CLI and Lean" : agyFound ? "\"npx claude-lean init\"" : "\"npx claude-lean init\" plus Google's agy CLI"} runs them on your Google quota instead.`, yellow);
  wrap("Note", `Not counted, because Claude Code doesn't log them: background requests (suggestions, titles)${searches ? ` and the request behind each WebSearch (${searches} paid searches, about ${usd(searches * PAID_SEARCH)})` : ""}.`, dim);
  if (older < weeks - 1) wrap("Note", `${weeks - 1 - older} earlier weeks don't fit this window. Make it wider, or use --json.`, dim);
  if (logDays < weeks * 7) wrap("Note", `Claude Code deletes logs after ${logDays} days (cleanupPeriodDays), so the oldest weeks can be incomplete.`, dim);
  if (r.unreadable) wrap("Note", `Couldn't read ${r.unreadable} log files; they aren't counted.`, dim);
  for (const [m, v] of Object.entries(r.unpriced)) wrap("Note", `Not priced (so not in the total): ${sum(v)} request${sum(v) === 1 ? "" : "s"} on ${m || "an unnamed model"}. A newer claude-lean may know its price.`, dim);
  return out.join("\n") + "\n";
}

// A small box for a screenshot: the newest week's headline numbers, with the command that made it.
function card(r, { installed = false, color = false }) {
  const paint = (code) => (s) => (color && s ? `\x1b[${code}m${s}\x1b[0m` : s);
  const bold = paint("1"), dim = paint("2"), accent = paint("38;5;173"), green = paint("32");
  const plain = (s) => s.replace(/\x1b\[[\d;]*m/g, "").length;
  const usd = (n) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const date = (t) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const total = r.total[0], pct = (n) => `${total ? Math.round(100 * n / total) : 0}%`;
  const output = (r.parts.output || [0])[0], breaks = (r.writes[BREAK] || [0])[0];
  const saved = sum(Object.values(r.lean).map((v) => v[0]));
  const [model, spent] = Object.entries(r.models).map(([k, v]) => [k, v[0]]).sort((a, b) => b[1] - a[1])[0] || ["", 0];
  const rows = [
    [accent(bold("My Claude Code week")), `${date(r.periods[0][0])} - ${date(r.periods[0][1])}`],
    [bold(`${usd(total)} at API prices`), ""],
    [`${r.sessions[0].toLocaleString("en-US")} sessions, ${r.requests[0].toLocaleString("en-US")} requests`, ""],
    null,
    ["Claude's new output", pct(output)],
    ["Reading context (prompt, chat, files)", pct(total - output)],
  ];
  if (breaks >= 0.005) rows.push(["Breaks over 1 hour", usd(breaks)]);
  const free = Math.round((r.lean["web searches through agy"] || [0])[0] / PAID_SEARCH);
  if (r.webSearches[0] || free)   // the paid ones' cost; agy's are free (in "Lean saved")
    rows.push([`Web searches: ${r.webSearches[0].toLocaleString("en-US")} paid${free ? `, ${free.toLocaleString("en-US")} free via agy` : ""}`, usd(r.webSearches[0] * PAID_SEARCH)]);
  if (model) rows.push([`Top model: ${model}`, pct(spent)]);
  if (saved >= 0.005) rows.push([green(`Lean ${installed ? "saved" : "would save"}`), green(usd(saved))]);
  rows.push(null, [dim("npx claude-lean report --card"), ""]);
  const inner = Math.max(44, ...rows.filter(Boolean).map(([l, x]) => plain(l) + plain(x) + 3));
  const out = ["", `  ${dim(`╭${"─".repeat(inner + 2)}╮`)}`];
  for (const row of rows) {
    const [l, x] = row || ["", ""];
    out.push(`  ${dim("│")} ${l}${" ".repeat(inner - plain(l) - plain(x))}${x} ${dim("│")}`);
  }
  out.push(`  ${dim(`╰${"─".repeat(inner + 2)}╯`)}`, "");
  return out.join("\n");
}

// Which of Lean's settings are on, and since when: the installer's first backup of settings.json carries the date.
function leanState(config, settings) {
  const env = settings.env || {};
  if (!env.CLAUDE_LEAN_V2_ADDED) return { installed: false };
  const dates = [];
  try {
    for (const f of fs.readdirSync(config)) {
      const m = /^settings\.json\.claude-lean-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)\.bak$/.exec(f);
      if (m) dates.push(new Date(m[1], m[2] - 1, m[3], m[4], m[5], m[6]).getTime());
    }
  } catch {}
  try { dates.push(fs.statSync(process.env.LEAN_HOME || path.join(os.homedir(), ".claude-lean")).birthtimeMs || Date.now()); } catch {}
  return { installed: true, lean: {
    since: dates.length ? Math.min(...dates) : Date.now(),
    suggestions: String(env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION) === "false",
    titles: String(env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE) === "1",
    prompt: settings.skillListingMaxDescChars <= 200,
  } };
}

const USAGE = "usage: claude-lean report [--weeks 1-8] [--json] [--card]";
async function report(args) {
  let weeks = 2, json = false, small = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json") json = true;
    else if (args[i] === "--card") small = true;
    else if (args[i] === "--weeks" && /^[1-8]$/.test(args[i + 1] || "")) weeks = Number(args[++i]);
    else if (args[i] === "--help" || args[i] === "-h") { console.log(USAGE); return 0; }
    else { console.error(USAGE); return 1; }
  }
  const config = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  if (process.stderr.isTTY) console.error("Reading your local logs, this can take a while...");
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(path.join(config, "settings.json"), "utf8")) || {}; } catch {}
  const { installed, lean } = leanState(config, settings);
  if (small && !json) weeks = 1;
  const r = await collect({ dir: path.join(config, "projects"), weeks, lean });
  if (json) { console.log(JSON.stringify({ ...r, leanInstalled: installed, periods: r.periods.map((p) => p.map((t) => new Date(t).toISOString())) }, null, 2)); return 0; }
  if (!sum(r.requests) && !Object.keys(r.unpriced).length) { console.log(`No Claude Code usage in the last ${weeks * 7} days in ${path.join(config, "projects")}`); return 0; }
  const color = process.env.NO_COLOR ? false : process.env.FORCE_COLOR ? process.env.FORCE_COLOR !== "0" : !!process.stdout.isTTY;
  if (small) { console.log(card(r, { installed, color })); return 0; }
  console.log(format(r, { idleCompactionOff: settings.idleCompaction === false, installed, agyHook: JSON.stringify(settings.hooks || {}).includes("agy_search.py"),
    agyFound: (process.env.PATH || "").split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, "agy"))), logDays: settings.cleanupPeriodDays || 30, color, width: process.stdout.columns || 100 }));
  return 0;
}

module.exports = { report, collect, price, format, card };
