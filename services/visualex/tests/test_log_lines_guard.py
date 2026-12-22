"""Every log line of the service that the deployed app writes, read in the source: none can carry
what a request asked for (services/visualex/CLAUDE.md, «What the log holds»; G-621, G-678).

`test_request_logs.py` and `test_fetch_norm_links_logs.py` run the routes and read the log; this
file reads the code, so a line on a path those tests do not walk is held to the same rule:

- a field's name is one of `FIELDS`: a new one is added there by someone who checked that it holds
  a route, an outcome, a count or a source, never a body, a text, a norm, a decision or a word;
- a failure is logged with `**failure(exc)` (its class and where it was raised): never
  `log.exception`, `exc_info` or the exception's message, which quote the address or the words;
- an interpolated message holds counts only.

Debug lines are not read: the deployed app does not write them (the last test).
"""
import ast
import subprocess
import sys
from pathlib import Path

SERVICE = Path(__file__).parent.parent
SOURCES = [SERVICE / "app.py", *sorted((SERVICE / "visualex_api").rglob("*.py"))]
# Switched off (D-078): no route calls it, and it stays only until it is deleted.
SWITCHED_OFF = {"brocardi_scraper.py"}

LEVELS = {"info", "warning", "error", "exception", "critical"}
LOGGERS = {"log", "logger", "logging"}

# What a line at INFO or above may name.
FIELDS = {
    # the route and the outcome
    "route", "endpoint", "path", "method", "status", "state", "reason", "request_in_window",
    "error_type", "where", "has_metadata",
    # counts, sizes and times
    "articles", "failed", "count", "parts", "queries", "norms", "distinct", "acts", "reasons",
    "presets", "known_acts", "act_names", "removed", "kept", "expired", "sent", "missing", "budget",
    "length", "size", "size_mb", "bytes", "freed_mb", "kept_mb", "tokens", "duration", "duration_ms", "spans", "dropped", "windows",
    "attempt", "slots", "waited_s", "timeout_ms", "unread", "in_text",
    # the source asked, never what it was asked for
    "source", "fonte", "corte", "archivio", "bundle", "host", "extra",
    # the service's own parts
    "extractor", "classes", "element", "anchor", "pool", "namespace", "namespaces", "backend",
    "redis_enabled",
    # only over the rate limit, and only the address (kept as it is: the limiter needs it)
    "client_ip",
}
# What an interpolated message may hold: a length, or one of these counters.
COUNTERS = {"count", "count_articles", "MAX_ARTICLES_PER_REQUEST"}


def _log_calls():
    for path in SOURCES:
        if path.name in SWITCHED_OFF:
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                    and node.func.attr in LEVELS and isinstance(node.func.value, ast.Name)
                    and node.func.value.id in LOGGERS):
                yield f"{path.relative_to(SERVICE)}:{node.lineno}", node


def _is_count(expr):
    if isinstance(expr, ast.Name):
        return expr.id in COUNTERS
    return isinstance(expr, ast.Call) and isinstance(expr.func, ast.Name) and expr.func.id == "len"


def _is_class_name(expr):
    """`type(exc).__name__`."""
    return (isinstance(expr, ast.Attribute) and expr.attr == "__name__"
            and isinstance(expr.value, ast.Call) and isinstance(expr.value.func, ast.Name)
            and expr.value.func.id == "type")


def test_the_guard_reads_the_lines():
    calls = list(_log_calls())
    assert len(calls) > 150
    assert any(where.startswith("app.py") for where, _ in calls)
    assert any("normattiva_scraper.py" in where for where, _ in calls)


def test_a_field_is_one_the_log_may_hold():
    unknown = []
    for where, call in _log_calls():
        for keyword in call.keywords:
            if keyword.arg is None:
                # `**failure(exc)` and nothing else may be spread into a line.
                spread = keyword.value
                if not (isinstance(spread, ast.Call) and isinstance(spread.func, ast.Name)
                        and spread.func.id == "failure"):
                    unknown.append(f"{where}: **{ast.unparse(spread)}")
            elif keyword.arg not in FIELDS:
                unknown.append(f"{where}: {keyword.arg}=")
    assert unknown == [], "\n".join(unknown)


def test_no_line_carries_a_traceback():
    """A traceback ends with the exception's message."""
    found = [where for where, call in _log_calls()
             if call.func.attr == "exception" or any(k.arg == "exc_info" for k in call.keywords)]
    assert found == [], "\n".join(found)


def test_a_message_holds_counts_only():
    found = []
    for where, call in _log_calls():
        if not call.args:
            found.append(f"{where}: no message")
            continue
        message, *rest = call.args
        if isinstance(message, ast.JoinedStr):
            held = [v.value for v in message.values if isinstance(v, ast.FormattedValue)]
            found += [f"{where}: {{{ast.unparse(v)}}}" for v in held if not _is_count(v)]
        elif not (isinstance(message, ast.Constant) and isinstance(message.value, str)):
            found.append(f"{where}: {ast.unparse(message)}")
        # The standard module's `%s`: the exception's class, nothing else.
        found += [f"{where}: {ast.unparse(arg)}" for arg in rest if not _is_class_name(arg)]
    assert found == [], "\n".join(found)


def test_the_deployed_app_does_not_write_debug_lines():
    """The lines that name a norm are at debug. The deployed app (`asgi:app`) logs at INFO because
    the root logger's first configuration, by a module app.py imports, asks for INFO: this fails
    if an import or a configuration moves that to DEBUG."""
    code = "import logging, asgi; print(logging.getLogger().getEffectiveLevel())"
    done = subprocess.run([sys.executable, "-c", code], cwd=SERVICE, capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stderr[-2000:]
    assert done.stdout.strip().splitlines()[-1] == str(20), done.stdout[-500:]
