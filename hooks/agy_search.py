#!/usr/bin/env python3
"""WebSearch through Google's Antigravity CLI (PreToolUse hook, matcher WebSearch).

Claude Code's WebSearch is a separate paid model request plus a per-search fee. This hook runs the search with `agy`
(your own Google login and quota) and hands Claude the result as the block reason, which Claude reads as the
search result. If agy is missing, fails, times out or returns nothing, the hook stays silent and the native
WebSearch runs as usual. Searches limited with allowed_domains/blocked_domains also run natively.
Models rotate: the first one not out of quota is used. A model that answers "quota reached" is skipped until its
reset time (agy prints it), and the next model is tried in the same search. All Gemini models share one quota;
Claude Sonnet inside agy has its own. GPT-OSS doesn't search (it writes a plan), so it isn't in the list.
Env: LEAN_WEB_AGY_S = seconds to wait for agy (default 60); LEAN_WEB_AGY_MODELS = comma list, in order."""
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
MODELS = os.environ.get("LEAN_WEB_AGY_MODELS", "gemini-3.8-flash-low,claude-sonnet-4-6").split(",")
STATE = os.path.join(os.path.expanduser("~"), ".cache", "claude-lean", "agy-models.json")   # model -> usable again at
RESET = re.compile(r"Resets in (?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?")
PROMPT = ("Search the web with your search tool (no shell, no files) for: {q}. Reply with a factual summary of what "
          "the results say (at most 4 sentences, keep names, versions and numbers exact), then a line 'Sources:' "
          "followed by the top 10 results as 'title - URL', one per line.")
SOURCE = re.compile(r"^\s*(?:[-*\d.)]+\s*)?(.+?)\s+[-–|]\s+(https?://\S+?)[)>.,]*\s*$")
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
    st = _state()
    st[model] = time.time() + wait
    try:
        os.makedirs(os.path.dirname(STATE), exist_ok=True)
        with open(STATE, "w") as f:
            json.dump(st, f)
    except OSError:
        pass


def run_agy(agy, query):
    """stdout of the first model that isn't out of quota, or "" when none answered."""
    st, now = _state(), time.time()
    for model in [m for m in MODELS if st.get(m, 0) < now]:
        p = subprocess.run([agy, "-p", PROMPT.format(q=query), "--mode", "plan", "--model", model,
                            "--print-timeout", f"{int(WAIT)}s"], capture_output=True, text=True, timeout=WAIT + 5,
                           cwd=tempfile.gettempdir())   # not the project: agy indexes its working folder
        out = p.stdout + p.stderr
        if "quota reached" in out or "RESOURCE_EXHAUSTED" in out:
            _bench(model, out)
            continue
        return p.stdout
    return ""


def search(agy, query):
    summary, _, tail = run_agy(agy, query).partition("Sources:")
    sources = [m.groups() for m in map(SOURCE.match, tail.splitlines()) if m]
    with ThreadPoolExecutor(8) as pool:
        urls = list(pool.map(resolve, [u for _, u in sources]))
    return summary.strip(), [(t.strip(), u) for (t, _), u in zip(sources, urls)]


def main():
    d = json.load(sys.stdin)
    ti = d.get("tool_input") or {}
    q = (ti.get("query") or "").strip()
    agy = shutil.which("agy")
    if not q or not agy or ti.get("allowed_domains") or ti.get("blocked_domains"):
        return
    summary, sources = search(agy, q)
    if not summary or not sources:
        return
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
