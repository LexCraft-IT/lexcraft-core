"""How the authorities' readers reach their sites: one request at a time, paced, sent once.

The shared `ThrottledHttpClient` allows three requests at once to a host, half a second apart,
and retries a refusal. These sites are owed less (design 2026-12-12 §4): the readers go through a
gate of their own, one per site.

- **One request at a time**, and at least `interval` seconds after the one before it ended:
  consob.it's `robots.txt` asks for three (`Crawl-delay: 3`).
- **Sent once** (`max_retries=0`): a timeout or a refusal is the answer, not the first of several.
- **A refusal is not insisted on**: a 403 or a 429 pauses the request, or the site, in the client
  underneath (`services/source_pause.py`), for these sites as for every other.

The client underneath is a `ThrottledHttpClient` of the readers' own, so the egress allow-list,
the redirect check and the honest User-Agent are the ones every source gets.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any

from ..decisions.http import http_headers
from ..http_client import ThrottledHttpClient

authorities_http_client = ThrottledHttpClient()


class SiteGate:
    def __init__(self, source: str, interval: float, timeout: float = 30.0, client: ThrottledHttpClient | None = None,
                 clock=time.monotonic, sleep=asyncio.sleep) -> None:
        self.source, self.interval, self.timeout = source, interval, timeout
        self._client = client or authorities_http_client
        self._clock, self._sleep = clock, sleep
        self._lock = asyncio.Lock()
        self._last_end: float | None = None

    async def get(self, url: str, params: dict[str, str] | None = None) -> str:
        """The body of one GET. Raises whatever the client raises (a `NetworkError`, a
        `DocumentNotFoundError` for a 404)."""
        async with self._lock:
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
            finally:
                self._last_end = self._clock()
            return result.text
