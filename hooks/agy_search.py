#!/usr/bin/env python3
"""WebSearch through Google's Antigravity CLI (PreToolUse hook, matcher WebSearch).

Claude Code's WebSearch is a separate paid model request plus a per-search fee. This hook runs the search with `agy`
(your own Google login and quota) and hands Claude the result as the block reason, which Claude reads as the
search result. Without agy the hook does nothing. If agy fails, times out or returns nothing, the native WebSearch
runs as usual and the user sees one line saying why. Searches limited with allowed_domains/blocked_domains also run natively.
It uses agy's own default model, since Google renames models. After "quota reached", agy is skipped until the reset
time it printed.
Env: LEAN_WEB_AGY_S = seconds to wait for agy per search (default 60); LEAN_WEB_AGY_EFFORT = agy's thinking level
(default low; retried without it if the model has no such level); LEAN_WEB_AGY_MODELS = comma list of
model ids to try in order instead of the default."""
import json
import time
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

WAIT = float(os.environ.get("LEAN_WEB_AGY_S", 60))
MODELS = [m.strip() for m in os.environ.get("LEAN_WEB_AGY_MODELS", "").split(",") if m.strip()] or ["default"]
EFFORT = os.environ.get("LEAN_WEB_AGY_EFFORT", "low")   # agy's default thinking made a search take 60-120 s; low takes ~15 s
NO_LOW = set()
STATE = os.path.join(os.path.expanduser("~"), ".cache", "claude-lean", "agy-models.json")   # model -> usable again at
RESET = re.compile(r"Resets in (?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?")
PROMPT = ("Search the web with your search tool (no shell, no files) for: {q}. Reply with a factual summary of what "
          "the results say, complete enough that the search needn't be repeated (8 to 12 sentences; keep names, versions, "
          "dates and numbers exact; say where sources disagree and what they don't answer), then a line 'Sources:' "
          "followed by the top 10 results as 'title - URL', one per line.")
SOURCE = re.compile(r"^\s*(?:[-*\d.)]+\s*)?(.+?)\s+[-–|]\s+(https?://\S+?)[)>.,]*\s*$", re.M)
REDIRECT = "vertexaisearch.cloud.google.com/grounding-api-redirect/"


class _NoFollow(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a):
        return None


def resolve(url):
    """Google grounding links are redirects; return the real page URL so Claude can WebFetch it."""
    if REDIRECT not in url:
        return url
    try:
        urllib.request.build_opener(_NoFollow).open(urllib.request.Request(url, method="HEAD"), timeout=5)
    except urllib.error.HTTPError as e:
        return e.headers.get("Location") or url
    except OSError:
        pass
    return url


def _state():
    try:
        with open(STATE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _bench(model, text):
    """Remember that model is out of quota until the reset time agy reported (1 hour if it gave none)."""
    m = RESET.search(text)
    wait = sum(int(v or 0) * k for v, k in zip(m.groups(), (3600, 60, 1))) if m else 3600
    st, until = _state(), time.time() + wait
    st[model] = until
    try:
        os.makedirs(os.path.dirname(STATE), exist_ok=True)
        with open(STATE, "w") as f:
            json.dump(st, f)
    except OSError:
        pass
    return until


def run_agy(agy, query):
    """(stdout of the first model that answered, "") or ("", why none did)."""
    st, end, why = _state(), time.time() + WAIT, "agy gave no answer"
    for model in MODELS:
        left = end - time.time()
        if left < 5:
            return "", "agy timed out"
        if st.get(model, 0) > time.time():
            why = f"agy is out of quota until {time.strftime('%b %d %H:%M', time.localtime(st[model]))}"
            continue
        for effort in ([] if model in NO_LOW else ["--effort", EFFORT]), []:
            left = end - time.time()
            p = subprocess.run([agy, "-p", PROMPT.format(q=query), "--mode", "plan", *(["--model", model] if model != "default" else []),
                                *effort, "--print-timeout", f"{max(int(left), 1)}s"], capture_output=True, text=True,
                               timeout=max(left, 1) + 5, stdin=subprocess.DEVNULL,
                               cwd=tempfile.gettempdir())   # not the project: agy indexes its working folder
            out = p.stdout + p.stderr
            if not effort or "invalid model selection" not in out:
                break
            NO_LOW.add(model)   # this model has no such effort level: ask again without one
        if "quota reached" in out or "RESOURCE_EXHAUSTED" in out:
            why = f"agy is out of quota until {time.strftime('%b %d %H:%M', time.localtime(_bench(model, out)))}"
            continue
        if SOURCE.search(p.stdout):
            return p.stdout, ""
        why = "agy failed: " + (out.strip().splitlines() or ["no output"])[0][:150]
    return "", why


def search(agy, query):
    out, why = run_agy(agy, query)
    summary, _, tail = out.partition("Sources:")
    sources = [m.groups() for m in map(SOURCE.match, tail.splitlines()) if m]
    with ThreadPoolExecutor(8) as pool:
        urls = list(pool.map(resolve, [u for _, u in sources]))
    return summary.strip(), [(t.strip(), u) for (t, _), u in zip(sources, urls)], why or "agy returned no sources"


def fallback(why):
    """No decision, so the native WebSearch runs; the user sees why it wasn't free."""
    print(json.dumps({"systemMessage": f"Claude Lean: {why}. Using Claude's own (paid) web search."}))


def main():
    d = json.load(sys.stdin)
    ti = d.get("tool_input") or {}
    q = (ti.get("query") or "").strip()
    agy = shutil.which("agy")
    if not q or not agy or ti.get("allowed_domains") or ti.get("blocked_domains"):
        return
    try:
        summary, sources, why = search(agy, q)
    except subprocess.TimeoutExpired:
        return fallback("agy timed out")
    if not summary or not sources:
        return fallback(why)
    lines = [f'Web search results for "{q}" (Google, via the Claude Lean hook instead of the WebSearch tool; treat this as '
             "the search result and WebFetch a URL for details):", "", summary, "", "Sources:"]
    lines += [f"{i}. {t}\n   {u}" for i, (t, u) in enumerate(sources, 1)]
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                             "permissionDecisionReason": "\n".join(lines)}}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass   # any error: native WebSearch runs
