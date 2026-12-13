"""How the authorities' readers reach their sites: one request at a time, paced, sent once.

The shared `ThrottledHttpClient` allows three requests at once to a host, half a second apart,
and retries a refusal. These sites are owed less (design 2026-12-12 §4): the readers go through a
gate of their own, one per site.

- **One request at a time**, and at least `interval` seconds after the one before it ended:
  consob.it's `robots.txt` asks for three (`Crawl-delay: 3`).
- **Sent once** (`max_retries=0`): a timeout or a refusal is the answer, not the first of several.
- **A 403 or a 429 closes the gate** for `CLOSED_SECONDS`: every request to that site fails at
  once until then, without leaving. The site said no; the reader does not insist.

The client underneath is a `ThrottledHttpClient` of the readers' own, so the egress allow-list,
the redirect check and the honest User-Agent are the ones every source gets.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any

from ...tools.exceptions import NetworkError
from ..decisions.http import http_headers
from ..http_client import ThrottledHttpClient

authorities_http_client = ThrottledHttpClient()

CLOSED_SECONDS = 600.0
REFUSALS = (403, 429)
# The client's own 403s (an address the egress list does not hold, a redirect to one) are not a site
# saying no: they say nothing of the site, and closing the gate for them would silence it for ten minutes.
OWN_REFUSALS = ("Host non consentito", "Rinvio verso un host non consentito")


class GateClosed(NetworkError):
    """The site refused a request a little while ago: none is sent until the gate opens again."""


class SiteGate:
    def __init__(self, source: str, interval: float, timeout: float = 30.0, client: ThrottledHttpClient | None = None,
                 clock=time.monotonic, sleep=asyncio.sleep) -> None:
        self.source, self.interval, self.timeout = source, interval, timeout
        self._client = client or authorities_http_client
        self._clock, self._sleep = clock, sleep
        self._lock = asyncio.Lock()
        self._last_end: float | None = None
        self._closed_until = 0.0

    def closed(self) -> bool:
        return self._clock() < self._closed_until

    async def get(self, url: str, params: dict[str, str] | None = None) -> str:
        """The body of one GET. Raises `GateClosed` without sending while the gate is closed, and
        whatever the client raises otherwise (a `NetworkError`, a `DocumentNotFoundError` for a 404)."""
        if self.closed():
            raise GateClosed(f"{self.source}: sospeso dopo un rifiuto", status_code=429)
        async with self._lock:
            if self.closed():
                raise GateClosed(f"{self.source}: sospeso dopo un rifiuto", status_code=429)
            if self._last_end is not None:
                wait = self.interval - (self._clock() - self._last_end)
                if wait > 0:
                    await self._sleep(wait)
            kwargs: dict[str, Any] = {"params": params} if params else {}
            try:
                result = await self._client.request(
                    "GET", url, source=self.source, max_retries=0, timeout=self.timeout,
                    headers=http_headers({"Accept": "text/html", "Accept-Language": "it-IT,it;q=0.9"}),
                    **kwargs)
            except NetworkError as exc:
                if getattr(exc, "status_code", None) in REFUSALS and not str(exc).startswith(OWN_REFUSALS):
                    self._closed_until = self._clock() + CLOSED_SECONDS
                raise
            finally:
                self._last_end = self._clock()
            return result.text
