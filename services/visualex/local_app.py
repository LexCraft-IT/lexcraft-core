"""The scrapers' process of the desktop app (spec docs/superpowers/specs/2026-12-12-desktop-self-hosted-sources-design.md §3).

The app's shell starts it beside the Node local server, with the bundled Python:

    python -I local_app.py --data-dir <folder> --log-dir <folder> [--cache-max-mb <n>]

The contract with the shell:

- **stdin, first line:** ``secret=<32 to 128 characters of [A-Za-z0-9_-]>``, made by the shell for this launch. It is
  never read from a file, a log, the arguments or the environment, and never written to any of them. No line within
  10 seconds, or another line, and the process exits 1 having served nothing.
- **stdout, once it listens:** ``VISUALEX_READY port=<n>``, the port the system gave on ``127.0.0.1`` (never another
  address). Nothing else is ever written to stdout: the logs go to the log folder, and anything a library prints goes
  to stderr.
- **every request** carries the secret in ``X-Lexcraft-Secret``. A request without it, with another value, with it twice,
  or with an ``Origin`` header (a page's request: the local server never sends one) is answered 401 with no body before
  any route runs, and is never logged. No CORS header is ever sent. The shell hands the same secret to the local server,
  which alone calls this process (``apps/server/src/local/sources.ts``).
- **its data** under ``--data-dir`` (the caches, the indices, the decision bundles, the reviews' store, the exported
  PDFs): it becomes the working folder and ``VISUALEX_DATA_DIR``. The Normattiva pages' ceiling is ``--cache-max-mb``
  (1024 by default on a computer, G-767; 2 GB in the container).
- **its log** at INFO in ``<log-dir>/scrapers.log`` (rotated: 5 MB, three kept), under ``services/visualex/CLAUDE.md``'s
  «What the log holds»; no access log.
- **one Hypercorn worker**, as in the container: the rate limiter and the fetch queue live in memory per process.
- **when stdin closes**, however the shell ended, the process stops serving and exits; SIGTERM and SIGINT the same.
"""
from __future__ import annotations

import argparse
import asyncio
import hmac
import logging
import logging.handlers
import os
import re
import signal
import socket
import sys
import threading
from pathlib import Path
from typing import Awaitable, Callable, Optional

SECRET_HEADER = b"x-lexcraft-secret"
SECRET_LINE = re.compile(r"^secret=([A-Za-z0-9_-]{32,128})$")
SECRET_WAIT_SECONDS = 10.0
READY_PREFIX = "VISUALEX_READY"
DEFAULT_CACHE_MAX_MB = 1024
#: a day, as every measure; the server keeps a guideline thirty (`cache_manager.GUIDELINES_TTL`)
APP_GUIDELINES_TTL = 24 * 3600
LOG_NAME = "scrapers.log"

Scope = dict
Receive = Callable[[], Awaitable[dict]]
Send = Callable[[dict], Awaitable[None]]
App = Callable[[Scope, Receive, Send], Awaitable[None]]


def parse_secret_line(line: str) -> Optional[str]:
    """The secret of the first stdin line, or None when the line is anything else."""
    match = SECRET_LINE.match(line.strip())
    return match.group(1) if match else None


class SecretGuard:
    """The ASGI application in front of the whole service: a request is let through only with the launch secret, once,
    and no ``Origin``. The header is taken out before the request goes on, so no route, hook or log ever sees it."""

    def __init__(self, app: App, secret: str) -> None:
        self._app = app
        self._secret = secret.encode("ascii")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        kind = scope.get("type")
        if kind == "lifespan":
            return await self._app(scope, receive, send)
        if kind != "http":
            # No websocket, nothing else: the local server speaks HTTP alone.
            if kind == "websocket":
                await send({"type": "websocket.close", "code": 1008})
            return
        given = [value for name, value in scope.get("headers", []) if name.lower() == SECRET_HEADER]
        has_origin = any(name.lower() == b"origin" for name, _ in scope.get("headers", []))
        if len(given) != 1 or has_origin or not hmac.compare_digest(given[0], self._secret):
            await send({"type": "http.response.start", "status": 401,
                        "headers": [(b"content-length", b"0"), (b"cache-control", b"no-store")]})
            await send({"type": "http.response.body", "body": b""})
            return
        inner = dict(scope)
        inner["headers"] = [(name, value) for name, value in scope["headers"] if name.lower() != SECRET_HEADER]
        await self._app(inner, receive, send)


def read_secret(stream, timeout: float = SECRET_WAIT_SECONDS) -> Optional[str]:
    """The first line of ``stream`` within ``timeout`` seconds, parsed; None on a wrong line, the end or the time."""
    found: list[str] = []
    done = threading.Event()

    def reader() -> None:
        try:
            found.append(stream.readline())
        except Exception:  # noqa: BLE001 - a broken stdin is a missing line
            pass
        done.set()

    threading.Thread(target=reader, name="secret-reader", daemon=True).start()
    if not done.wait(timeout) or not found:
        return None
    return parse_secret_line(found[0])


def watch_stdin(stream, on_end: Callable[[], None]) -> None:
    """Calls ``on_end`` once ``stream`` ends: the shell is gone. Any line after the secret is ignored."""

    def reader() -> None:
        try:
            while stream.readline():
                pass
        except Exception:  # noqa: BLE001 - a broken stdin is an ended one
            pass
        on_end()

    threading.Thread(target=reader, name="stdin-watch", daemon=True).start()


def bind_loopback() -> socket.socket:
    """A listening socket on 127.0.0.1, on a port the system chooses. On Windows no other process may share it."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    sock.setblocking(False)
    sock.set_inheritable(False)
    return sock


ANSI = re.compile(r"\x1b\[[0-9;]*m")


class PlainFormatter(logging.Formatter):
    """The log is a file: the console renderer's colour codes (structlog, configured by `app.py`) are taken out."""

    def format(self, record: logging.LogRecord) -> str:
        return ANSI.sub("", super().format(record))


def configure_logging(log_dir: Path) -> None:
    """The root logger to the log folder at INFO, before the package is imported: its modules' own ``basicConfig``
    then changes nothing (the first configuration wins), and nothing reaches stdout."""
    log_dir.mkdir(parents=True, exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(log_dir / LOG_NAME, maxBytes=5 * 1024 * 1024, backupCount=3,
                                                   encoding="utf-8")
    handler.setFormatter(PlainFormatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
    root = logging.getLogger()
    for old in list(root.handlers):
        root.removeHandler(old)
    root.addHandler(handler)
    root.setLevel(logging.INFO)


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="local_app.py", description="The desktop app's scrapers' process.")
    parser.add_argument("--data-dir", required=True, type=Path)
    parser.add_argument("--log-dir", required=True, type=Path)
    parser.add_argument("--cache-max-mb", type=int, default=DEFAULT_CACHE_MAX_MB)
    args = parser.parse_args(argv)
    if not args.data_dir.is_absolute() or not args.log_dir.is_absolute():
        parser.error("--data-dir and --log-dir must be absolute")
    if args.cache_max_mb < 64:
        parser.error("--cache-max-mb is at least 64")
    return args


async def serve(app: App, sock: socket.socket, stopped: asyncio.Event, ready: Callable[[int], None]) -> None:
    """One Hypercorn worker on ``sock`` until ``stopped`` is set. ``ready`` is told the port once the application has
    started (its ``before_serving`` hooks run first, as in the container); the socket listens from the start, so a
    request that comes early waits in its backlog."""
    from hypercorn.asyncio.run import worker_serve
    from hypercorn.config import Config, Sockets
    from hypercorn.utils import wrap_app

    config = Config()
    config.workers = 1
    config.accesslog = None
    config.errorlog = logging.getLogger("hypercorn.error")
    config.include_server_header = False
    # The local server opens a connection per request (`sources.ts`): none is kept waiting for a next one.
    config.keep_alive_timeout = 5
    port = sock.getsockname()[1]

    class Announce:
        """Tells the shell once the lifespan startup is complete."""

        def __init__(self, inner: App) -> None:
            self.inner = inner

        async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
            if scope.get("type") != "lifespan":
                return await self.inner(scope, receive, send)

            async def send_and_announce(message: dict) -> None:
                await send(message)
                if message.get("type") == "lifespan.startup.complete":
                    ready(port)

            return await self.inner(scope, receive, send_and_announce)

    sockets = Sockets(secure_sockets=[], insecure_sockets=[sock], quic_sockets=[])
    await worker_serve(wrap_app(Announce(app), config.wsgi_max_body_size, "asgi"), config, sockets=sockets,
                       shutdown_trigger=stopped.wait)


def build_app(cache_max_mb: int) -> App:
    """The service with the computer's limits, set before `app` is imported: a cache takes its lifetime when it is made."""
    from visualex_api.tools import cache_manager

    cache_manager.NORMATTIVA_CACHE_MAX_BYTES = cache_max_mb * 1024 * 1024
    cache_manager.GUIDELINES_TTL = APP_GUIDELINES_TTL
    from app import NormaController

    return NormaController(cors_origins=[]).app


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    # The shell's channel is stdout, kept on a descriptor of its own: whatever a library prints, and whatever a
    # subprocess writes to the descriptor it inherits, goes to stderr instead.
    sys.stdout.flush()
    out = os.fdopen(os.dup(1), "w", encoding="ascii", newline="\n")
    os.dup2(2, 1)
    sys.stdout = sys.stderr

    secret = read_secret(sys.stdin)
    if secret is None:
        sys.stderr.write("[visualex] no secret line on stdin: not started\n")
        return 1

    data_dir = args.data_dir.resolve()
    data_dir.mkdir(parents=True, exist_ok=True)
    configure_logging(args.log_dir.resolve())
    os.chdir(data_dir)
    os.environ["VISUALEX_DATA_DIR"] = str(data_dir)
    # No file of its own beside the modules: the root logger above is the only one.
    os.environ["VISUALEX_LOG_FILE"] = ""
    # The package is beside this file, whatever the working folder and with `-I`.
    here = str(Path(__file__).resolve().parent)
    if here not in sys.path:
        sys.path.insert(0, here)

    app = SecretGuard(build_app(args.cache_max_mb), secret)

    sock = bind_loopback()
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    stopped = asyncio.Event()

    def stop() -> None:
        loop.call_soon_threadsafe(stopped.set)

    watch_stdin(sys.stdin, stop)
    for name in ("SIGTERM", "SIGINT", "SIGBREAK"):
        if hasattr(signal, name):
            try:
                loop.add_signal_handler(getattr(signal, name), stopped.set)
            except (NotImplementedError, RuntimeError):
                signal.signal(getattr(signal, name), lambda *_: stop())

    def ready(port: int) -> None:
        out.write(f"{READY_PREFIX} port={port}\n")
        out.flush()
        logging.getLogger("visualex.local").info("Scrapers' process ready")

    try:
        loop.run_until_complete(serve(app, sock, stopped, ready))
    finally:
        sock.close()
        loop.close()
    logging.getLogger("visualex.local").info("Scrapers' process stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
