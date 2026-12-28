"""The desktop app's scrapers' process (`local_app.py`, spec 2026-12-12-desktop-self-hosted-sources §3): the secret on
every request, no CORS, a port on 127.0.0.1 told on stdout and nothing else there, its data and log where the shell
says, and the end of stdin as the end of the process."""
from __future__ import annotations

import io
import os
import select
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

import local_app
from local_app import SecretGuard, parse_args, parse_secret_line, read_secret

SECRET = "s3cret_Value-0123456789abcdefghijklmnop"
HERE = Path(local_app.__file__).resolve().parent


# --- The secret line -----------------------------------------------------------------------------------------------

@pytest.mark.parametrize("line,expected", [
    (f"secret={SECRET}\n", SECRET),
    (f"secret={SECRET}", SECRET),
    ("secret=short", None),
    (f"secret={'a' * 129}", None),
    (f"secret={SECRET} extra", None),
    (f"key={SECRET}", None),
    ("secret=abc def ghi jkl mno pqr stu vwx yz0", None),
    ("secret=" + "é" * 40, None),
    ("", None),
])
def test_secret_line(line, expected):
    assert parse_secret_line(line) == expected


def test_secret_read_from_the_stream():
    assert read_secret(io.StringIO(f"secret={SECRET}\nlater\n")) == SECRET
    assert read_secret(io.StringIO("")) is None


def test_no_secret_in_time_is_none():
    read_end, write_end = os.pipe()
    stream = os.fdopen(read_end, "r")
    started = time.monotonic()
    try:
        assert read_secret(stream, timeout=0.2) is None
        assert time.monotonic() - started < 2
    finally:
        # The writer first: the reader thread then meets the end and lets the stream go.
        os.close(write_end)
        time.sleep(0.1)
        stream.close()


def test_folders_must_be_absolute(tmp_path):
    assert parse_args(["--data-dir", str(tmp_path), "--log-dir", str(tmp_path)]).cache_max_mb == 1024
    with pytest.raises(SystemExit):
        parse_args(["--data-dir", "relative", "--log-dir", str(tmp_path)])
    with pytest.raises(SystemExit):
        parse_args(["--data-dir", str(tmp_path), "--log-dir", "relative"])
    with pytest.raises(SystemExit):
        parse_args(["--data-dir", str(tmp_path), "--log-dir", str(tmp_path), "--cache-max-mb", "10"])


# --- The guard -----------------------------------------------------------------------------------------------------

class Inner:
    def __init__(self):
        self.scopes = []

    async def __call__(self, scope, receive, send):
        self.scopes.append(scope)
        if scope["type"] == "http":
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"ok"})


async def _call(guard, headers, kind="http"):
    sent = []

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent.append(message)

    await guard({"type": kind, "path": "/fetch_tree", "headers": headers}, receive, send)
    return sent


@pytest.mark.parametrize("headers", [
    [],
    [(b"x-lexcraft-secret", b"wrong")],
    [(b"x-lexcraft-secret", SECRET.encode()[:-1])],
    [(b"x-lexcraft-secret", SECRET.encode() + b"x")],
    [(b"x-lexcraft-secret", SECRET.encode()), (b"x-lexcraft-secret", SECRET.encode())],
    [(b"x-lexcraft-secret", SECRET.encode()), (b"origin", b"http://127.0.0.1:47310")],
    [(b"X-Lexcraft-Secret", SECRET.encode()), (b"Origin", b"null")],
    [(b"authorization", f"Bearer {SECRET}".encode())],
])
async def test_refused_before_any_route(headers):
    inner = Inner()
    sent = await _call(SecretGuard(inner, SECRET), headers)
    assert inner.scopes == []
    assert sent[0]["status"] == 401
    assert sent[1]["body"] == b""
    assert not any(name == b"access-control-allow-origin" for name, _ in sent[0]["headers"])


async def test_let_through_without_the_secret_header():
    inner = Inner()
    sent = await _call(SecretGuard(inner, SECRET), [(b"X-Lexcraft-Secret", SECRET.encode()), (b"content-type", b"application/json")])
    assert sent[0]["status"] == 200
    assert inner.scopes[0]["headers"] == [(b"content-type", b"application/json")]


async def test_lifespan_passes_and_websocket_closes():
    inner = Inner()
    guard = SecretGuard(inner, SECRET)
    await _call(guard, [], kind="lifespan")
    assert inner.scopes[0]["type"] == "lifespan"
    sent = await _call(guard, [(b"x-lexcraft-secret", SECRET.encode())], kind="websocket")
    assert sent == [{"type": "websocket.close", "code": 1008}]
    assert len(inner.scopes) == 1


# --- The process ---------------------------------------------------------------------------------------------------

def _start(tmp_path, first_line):
    data, logs = tmp_path / "data", tmp_path / "logs"
    env = {k: v for k, v in os.environ.items() if not k.startswith("VISUALEX_")}
    proc = subprocess.Popen(
        [sys.executable, "-I", str(HERE / "local_app.py"), "--data-dir", str(data), "--log-dir", str(logs)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=str(tmp_path), env=env,
    )
    proc.stdin.write(first_line.encode())
    proc.stdin.flush()
    return proc, data, logs


def _ready_line(proc, timeout=90.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        ready, _, _ = select.select([proc.stdout], [], [], 0.5)
        if ready:
            return proc.stdout.readline().decode()
        if proc.poll() is not None:
            break
    raise AssertionError(f"no READY line; stderr: {proc.stderr.read().decode()[-2000:]}")


def _get(port, path, headers=None, method="GET"):
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(request, timeout=10) as answer:
            return answer.status, dict(answer.headers), answer.read()
    except urllib.error.HTTPError as error:
        return error.code, dict(error.headers), error.read()


def test_the_app_keeps_a_guideline_a_day_and_the_server_thirty(tmp_path):
    """A process of its own for each: the caches are made once."""
    ttl = "from visualex_api.tools.cache_manager import get_cache_manager as m; print('ttl', m().get_persistent('measures_guidelines').ttl)"
    env = {**{k: v for k, v in os.environ.items() if not k.startswith("VISUALEX_")}, "VISUALEX_DATA_DIR": str(tmp_path)}
    for start, days in (("import local_app; local_app.build_app(1024); ", 1), ("import app; ", 30)):
        done = subprocess.run([sys.executable, "-c", start + ttl], cwd=str(HERE), env=env, capture_output=True, text=True, timeout=90)
        assert f"ttl {days * 24 * 3600}" in done.stdout, done.stderr[-2000:]


@pytest.mark.skipif(sys.platform == "win32", reason="select on a pipe")
def test_the_process_end_to_end(tmp_path):
    proc, data, logs = _start(tmp_path, f"secret={SECRET}\n")
    try:
        line = _ready_line(proc)
        assert line.startswith("VISUALEX_READY port=")
        port = int(line.strip().split("=", 1)[1])

        assert _get(port, "/health")[0] == 401
        assert _get(port, "/health", {"X-Lexcraft-Secret": "nope"})[0] == 401
        assert _get(port, "/health", {"X-Lexcraft-Secret": SECRET, "Origin": "http://127.0.0.1:47310"})[0] == 401
        status, headers, body = _get(port, "/health", {"X-Lexcraft-Secret": SECRET})
        assert status == 200 and b'"ok"' in body
        # No CORS, even to a preflight carrying the secret.
        status, headers, _ = _get(port, "/fetch_tree", {"X-Lexcraft-Secret": SECRET,
                                                         "Access-Control-Request-Method": "POST"}, method="OPTIONS")
        assert not any(name.lower().startswith("access-control-") for name in headers)
        assert "server" not in {name.lower() for name in headers}
    finally:
        proc.stdin.close()
    # The end of stdin is the end of the process.
    assert proc.wait(timeout=30) == 0
    rest = proc.stdout.read().decode()
    assert rest == "", "nothing but the READY line on stdout"
    assert (data / "download").is_dir()
    log = (logs / "scrapers.log").read_text(encoding="utf-8")
    assert "ready" in log
    assert SECRET not in log
    assert "\x1b[" not in log
    assert SECRET not in proc.stderr.read().decode()
    # Nothing written beside the modules or in the folder it was started from.
    assert sorted(p.name for p in tmp_path.iterdir()) == ["data", "logs"]


@pytest.mark.parametrize("first_line", ["secret=short\n", "hello\n", f"key={SECRET}\n"])
def test_no_valid_secret_serves_nothing(tmp_path, first_line):
    proc, _, _ = _start(tmp_path, first_line)
    proc.stdin.close()
    assert proc.wait(timeout=30) == 1
    assert proc.stdout.read() == b""
