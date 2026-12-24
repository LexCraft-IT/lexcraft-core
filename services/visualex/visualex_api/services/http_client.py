import asyncio
import random
import time
from typing import Dict, Optional
from urllib.parse import urljoin, urlparse

import aiohttp
import structlog

from ..tools.config import (
    HTTP_BACKOFF_FACTOR,
    HTTP_INITIAL_BACKOFF,
    HTTP_JITTER,
    HTTP_MAX_CONCURRENCY,
    HTTP_MAX_RETRIES,
    HTTP_MIN_INTERVAL,
    HTTP_TIMEOUT,
)
from ..tools.egress import is_allowed
from ..tools import config
from ..tools.exceptions import DocumentNotFoundError, NetworkError, SourceRefusedError, SourceSuspendedError
from ..tools.single_flight import SingleFlight
from .source_pause import MAX_STATED, REFUSAL_PAUSE, REFUSALS, fingerprint, source_pauses, stated_wait

log = structlog.get_logger()


def _host_of(url: str) -> Optional[str]:
    """The host alone, for the lines above debug: a source's address names the act asked
    (Normattiva's URN in the query), and the norms of a filing pass here (/fetch_norm_links)."""
    try:
        return urlparse(url).hostname
    except ValueError:
        return None


def redirect_guard() -> aiohttp.TraceConfig:
    """Checks every redirect against the allow-list before aiohttp follows it (item 15 of the
    security inventory). Without it only the first address was checked, and a declared source that
    redirected elsewhere took the scraper to any host, an internal one included."""

    async def on_redirect(_session, _ctx, params) -> None:
        # The header aiohttp follows: Location, else URI (aiohttp's own fallback). With neither it stops.
        location = params.response.headers.get("Location") or params.response.headers.get("URI")
        if not location:
            return
        target = urljoin(str(params.url), location)
        if not is_allowed(target):
            log.error("Blocked redirect to undeclared host", host=_host_of(target))
            raise NetworkError(f"Rinvio verso un host non consentito: {_host_of(target) or '?'}", status_code=403)

    trace = aiohttp.TraceConfig()
    trace.on_request_redirect.append(on_redirect)
    return trace


def new_session(**kwargs) -> aiohttp.ClientSession:
    """An aiohttp session whose redirects are checked (`redirect_guard`). Every session passed to
    `ThrottledHttpClient.request` must come from here."""
    return aiohttp.ClientSession(trace_configs=[redirect_guard()], **kwargs)


# Seconds the home page of a site in doubt has to answer (`ThrottledHttpClient.refusal`).
HOME_TIMEOUT = 10


class HttpResult:
    def __init__(self, text: str, status: int, headers: Dict[str, str]) -> None:
        self.text = text
        self.status = status
        self.headers = headers


class ThrottledHttpClient:
    # A 403 and a 429 are no longer here: a refusal is not sent again (services/source_pause.py).
    BUSY_STATUSES = {503}
    # The longest pause a request waits out; past it the request is refused at once.
    MAX_PAUSE_WAIT = 30.0

    def __init__(self) -> None:
        # One queue per source host (owner, G-647): HTTP_MAX_CONCURRENCY requests at once and
        # HTTP_MIN_INTERVAL between two, toward each host, as the one queue gave every source
        # before. Normattiva keeps its 3 and its half second; a CELLAR or a court's request no
        # longer waits behind Normattiva's queue. Keyed by host, not by `source`, so two callers
        # that name the same host differently share its queue.
        self._semaphores: Dict[str, asyncio.Semaphore] = {}
        self._session: Optional[aiohttp.ClientSession] = None
        self._session_lock = asyncio.Lock()
        self._request_locks: Dict[str, asyncio.Lock] = {}
        self._last_request_at: Dict[str, float] = {}
        self._flights = SingleFlight()
        # the hosts whose home page is being asked, after refusals in a row (`refusal`)
        self._doubted: set[str] = set()

    async def _get_session(self) -> aiohttp.ClientSession:
        async with self._session_lock:
            if self._session is None or self._session.closed:
                timeout = aiohttp.ClientTimeout(total=HTTP_TIMEOUT)
                connector = aiohttp.TCPConnector()  # certificate verification enabled
                self._session = new_session(connector=connector, timeout=timeout)
            return self._session

    async def forget_cookies(self, url: str) -> None:
        """Drop the shared session's cookies of `url`'s host: a source that keeps a state in them
        (Normattiva's last article) starts anew."""
        host = urlparse(url).hostname
        if host and self._session is not None and not self._session.closed:
            self._session.cookie_jar.clear_domain(host.removeprefix("www."))   # its subdomains too

    async def close(self) -> None:
        if self._session and not self._session.closed:
            await self._session.close()

    async def request(
        self,
        method: str,
        url: str,
        *,
        source: str = "generic",
        text_encoding: Optional[str] = None,
        max_retries: Optional[int] = None,
        session: Optional[aiohttp.ClientSession] = None,
        refusal_pause: Optional[float] = None,
        **kwargs,
    ) -> HttpResult:
        """One request to a source (`_send`). Identical GETs sent while one is in flight share it
        (`single_flight`): one request reaches the source and every caller gets its answer, or
        its error. Only a GET with no body on the client's own session is shared; a request on
        the caller's session (cookies of its own) or with a body always goes alone."""
        if method.upper() != "GET" or session is not None or "data" in kwargs or "json" in kwargs:
            return await self._send(method, url, source=source, text_encoding=text_encoding,
                                    max_retries=max_retries, session=session,
                                    refusal_pause=refusal_pause, **kwargs)
        key = (method.upper(), url, source, text_encoding, max_retries, repr(sorted(kwargs.items())))
        result = await self._flights.run(
            key, lambda: self._send(method, url, source=source, text_encoding=text_encoding,
                                    max_retries=max_retries, refusal_pause=refusal_pause, **kwargs))
        # The body is a string, shared; the headers are a dict each caller may change.
        return HttpResult(text=result.text, status=result.status, headers=dict(result.headers))

    async def _send(
        self,
        method: str,
        url: str,
        *,
        source: str = "generic",
        text_encoding: Optional[str] = None,
        max_retries: Optional[int] = None,
        session: Optional[aiohttp.ClientSession] = None,
        refusal_pause: Optional[float] = None,
        **kwargs,
    ) -> HttpResult:
        """`text_encoding` overrides the codec that turns the body into `HttpResult.text`.
        Left at None, aiohttp guesses the charset and falls back to utf-8, as before for
        every existing caller. Pass "latin-1" for a binary body (a zip): latin-1 maps the
        bytes 0-255 one to one, so `text.encode("latin-1")` recovers them exactly.
        `max_retries` bounds the retries after the first attempt; None is the configured
        HTTP_MAX_RETRIES. `session` is the caller's own session, for a page that opens only
        with the cookies of the page read before it (a part of a Normattiva article); the
        rate limit, the host check and the retry budget are the same. `refusal_pause` is how long
        a refusal pauses this source when it states no wait; None is SOURCE_REFUSAL_PAUSE.
        Raises `SourceRefusedError` for a refusal (403, 429), and without sending while its pause lasts."""
        retries = HTTP_MAX_RETRIES if max_retries is None else max_retries
        if source in config.SOURCES_OFF:
            raise SourceSuspendedError(source)
        if not is_allowed(url):
            log.error("Blocked request to undeclared host", host=_host_of(url), source=source)
            raise NetworkError(
                f"Host non consentito: {url[:80]}",
                status_code=403,
            )

        attempt = 0
        last_status: Optional[int] = None
        retry_after: Optional[float] = None
        # Wait out a pause before taking a slot, so a paused source does not hold one.
        asked = fingerprint(method, url, kwargs)
        await self._respect_source_pause(url, asked)
        host = _host_of(url) or ""
        async with self._semaphore_for(host):
            while attempt <= retries:
                await self._respect_min_interval(host)
                await self._respect_source_pause(url, asked)
                client = session or await self._get_session()
                try:
                    async with client.request(method, url, **kwargs) as response:
                        headers = dict(response.headers)
                        status = response.status
                        self._log_response(source, url, status, headers)

                        # Before the body: a firewall's page may be cut short or in another charset,
                        # and a refusal that failed to be read was sent again as a broken answer.
                        if status in REFUSALS:
                            raise await self.refusal(url, asked, status, headers, refusal_pause,
                                                     sent=kwargs.get("headers"),
                                                     **{k: kwargs[k] for k in ("ssl",) if k in kwargs})
                        text = await response.text(encoding=text_encoding)
                        if status < 500:  # a site in trouble says nothing of whether it accepts us
                            await source_pauses.answered(url)

                        # Handle 404 explicitly - don't retry
                        if status == 404:
                            raise DocumentNotFoundError(
                                f"Document not found at {url}",
                                urn=url
                            )

                        if status in self.BUSY_STATUSES:
                            last_status = status
                            wait_time = self._retry_delay(attempt, headers)
                            log.warning(
                                "Source busy",
                                extra={
                                    "source": source,
                                    "host": _host_of(url),
                                    "status": status,
                                    "retry_after": wait_time,
                                },
                            )
                            attempt += 1
                            retry_after = wait_time
                            if stated_wait(headers) is not None:
                                await source_pauses.pause(url, status, min(wait_time, MAX_STATED))
                            # a wait too long to sit through is refused at the top of the loop
                            if stated_wait(headers) is None or wait_time <= self.MAX_PAUSE_WAIT:
                                await self._wait_before(attempt, retries, wait_time)
                            continue

                        response.raise_for_status()
                        return HttpResult(text=text, status=status, headers=headers)
                except aiohttp.ClientError as exc:
                    if isinstance(exc, aiohttp.ClientResponseError):
                        last_status = exc.status
                    retry_after = None
                    wait_time = self._retry_delay(attempt)
                    log.warning(
                        "HTTP request failed; retrying",
                        extra={"source": source, "host": _host_of(url), "attempt": attempt,
                               "error_type": type(exc).__name__},
                    )
                    attempt += 1
                    await self._wait_before(attempt, retries, wait_time)
                except asyncio.TimeoutError:
                    retry_after = None
                    wait_time = self._retry_delay(attempt)
                    log.warning(
                        "HTTP request timeout; retrying",
                        extra={"source": source, "host": _host_of(url), "attempt": attempt},
                    )
                    attempt += 1
                    await self._wait_before(attempt, retries, wait_time)
            raise NetworkError(
                f"Exceeded retry budget for {url} after {retries + 1} attempts",
                status_code=last_status,
                retry_after=retry_after,
            )

    @staticmethod
    async def _wait_before(attempt: int, retries: int, wait_time: float) -> None:
        """The wait before attempt number `attempt` (0 is the first). None when the budget is
        spent: the caller gives up at once instead of after a Retry-After it will not use.
        A wait the source stated is not lost: `source_pauses` holds its next request."""
        if attempt <= retries:
            await asyncio.sleep(wait_time)

    async def refusal(self, url: str, asked: str, status: int, headers: Dict[str, str],
                      pause: Optional[float] = None, sent: Optional[Dict[str, str]] = None,
                      **kwargs) -> SourceRefusedError:
        """Note a refusal and give back the error to raise. When different requests are refused in a row the
        site's home page is asked, once: only if that is refused too the whole site pauses. Answered, slow
        or broken (Italgiure's home times out half the time) it says nothing against us, and the requests
        refused stay paused alone: words a firewall dislikes, an odd address."""
        error, doubt = await source_pauses.refused(url, asked, status, headers, pause)
        host = _host_of(url) or ""
        if doubt and host not in self._doubted:
            self._doubted.add(host)
            try:
                if await self._home_refuses_us(url, sent, **kwargs):
                    await source_pauses.pause(url, status, REFUSAL_PAUSE if pause is None else pause)
                else:
                    await source_pauses.answered(url)
            finally:
                self._doubted.discard(host)
        return error

    async def _home_refuses_us(self, url: str, sent: Optional[Dict[str, str]] = None, **kwargs) -> bool:
        """Whether the site refuses its home page to whoever was refused (the same User-Agent)."""
        home = urljoin(url, "/")
        agent = {name: value for name, value in (sent or {}).items() if name.lower() == "user-agent"}
        if not is_allowed(home):
            return False
        await self._respect_min_interval(_host_of(url) or "")
        try:
            async with (await self._get_session()).get(
                    home, allow_redirects=False, timeout=aiohttp.ClientTimeout(total=HOME_TIMEOUT),
                    headers=agent, **kwargs) as answer:
                return answer.status in REFUSALS
        except (aiohttp.ClientError, asyncio.TimeoutError, OSError):
            return False

    async def _respect_source_pause(self, url: str, asked: str) -> None:
        """Wait out the source's pause; refuse at once when it is longer than MAX_PAUSE_WAIT,
        instead of holding the caller's request for minutes."""
        remaining, status = await source_pauses.remaining(url, asked)
        if remaining > self.MAX_PAUSE_WAIT:
            raise SourceRefusedError(status_code=status, retry_after=remaining, now=time.time())
        if remaining > 0:
            log.info("Waiting out a source's pause", host=_host_of(url), duration=round(remaining, 2))
            await asyncio.sleep(remaining)

    def _semaphore_for(self, host: str) -> asyncio.Semaphore:
        semaphore = self._semaphores.get(host)
        if semaphore is None:
            semaphore = self._semaphores[host] = asyncio.Semaphore(HTTP_MAX_CONCURRENCY)
        return semaphore

    async def _respect_min_interval(self, host: str = "") -> None:
        """HTTP_MIN_INTERVAL between two requests to the same host."""
        lock = self._request_locks.get(host)
        if lock is None:
            lock = self._request_locks[host] = asyncio.Lock()
        async with lock:
            elapsed = time.monotonic() - self._last_request_at.get(host, 0.0)
            if elapsed < HTTP_MIN_INTERVAL:
                await asyncio.sleep(HTTP_MIN_INTERVAL - elapsed)
            self._last_request_at[host] = time.monotonic()

    def _retry_delay(self, attempt: int, headers: Optional[Dict[str, str]] = None) -> float:
        retry_after = stated_wait(headers) or 0.0
        base = HTTP_INITIAL_BACKOFF * (HTTP_BACKOFF_FACTOR ** attempt)
        jitter = random.uniform(0, HTTP_JITTER)
        return max(retry_after, base + jitter)

    def _log_response(self, source: str, url: str, status: int, headers: Dict[str, str]) -> None:
        log.debug(
            "HTTP response",
            extra={
                "source": source,
                "url": url,
                "status": status,
                "retry_after": headers.get("Retry-After"),
                "rate_limit_remaining": headers.get("X-RateLimit-Remaining"),
            },
        )


http_client = ThrottledHttpClient()

