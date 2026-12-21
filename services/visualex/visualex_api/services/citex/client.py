"""The citex container's client (`citex-service/1`): one text in, its spans out.

Not `ThrottledHttpClient`: that one is for the sources on the internet, with their allow-list
and their pauses, and its retries would hold a reader for a model that is down. The address is
the operator's (`CITEX_URL`), an internal one; no URL is written here.
"""
from __future__ import annotations

from typing import Any, Optional

import aiohttp

from ...tools import config

CONTRACT = "citex-service/1"


class CitexUnavailable(Exception):
    """citex did not give a usable answer: down, loading, refused, or not its contract."""


class CitexBusy(CitexUnavailable):
    """citex is reading and its own queue is full: worth asking again soon."""


class CitexTooLong(CitexUnavailable):
    """Over citex's own ceiling (`CITEX_MAX_CHARS` there)."""


def _engine(body: Any) -> dict:
    engine = body.get("engine") if isinstance(body, dict) and body.get("contract") == CONTRACT else None
    fields = ("name", "version", "tables", "id")
    if not isinstance(engine, dict) or not all(isinstance(engine.get(f), str) and engine[f] for f in fields):
        raise CitexUnavailable("not a citex-service/1 answer")
    return {f: engine[f] for f in fields}


class CitexClient:
    """`health` and `extract`. Both raise `CitexUnavailable` (or a subclass), never anything else."""

    def __init__(self, url: Optional[str] = None, token: Optional[str] = None, timeout: Optional[float] = None) -> None:
        self.url = (url if url is not None else config.CITEX_URL).rstrip("/")
        self.token = token if token is not None else config.CITEX_TOKEN
        self.timeout = timeout if timeout is not None else config.CITEX_TIMEOUT

    async def _call(self, method: str, path: str, timeout: float, **kwargs) -> Any:
        if not self.url:
            raise CitexUnavailable("CITEX_URL is not set")
        try:
            limits = aiohttp.ClientTimeout(total=timeout, connect=3)
            # trust_env stays False and no redirect is followed: the token goes to this address only.
            async with aiohttp.ClientSession(timeout=limits) as session:
                async with session.request(method, self.url + path, allow_redirects=False, **kwargs) as response:
                    if response.status == 413:
                        raise CitexTooLong("413")
                    if response.status == 503 and path == "/extract":
                        raise CitexBusy("503")
                    if response.status != 200:
                        raise CitexUnavailable(str(response.status))
                    return await response.json()
        except CitexUnavailable:
            raise
        except (aiohttp.ClientError, TimeoutError, OSError, ValueError) as exc:
            raise CitexUnavailable(type(exc).__name__) from exc

    async def health(self) -> dict:
        """The engine that would answer now."""
        return _engine(await self._call("GET", "/health", 3))

    async def extract(self, text: str, deduced: bool = False) -> tuple[dict, list]:
        """`(engine, spans)` of `text`, read as it is. With `deduced` citex also resolves the rinvii by the
        text's own words, at the cost of one more model call each. They were off while G-449 held them
        back; the owner's answer 2(a) of 17 December 2026 turns them on, and the core keeps a deduced
        reference as a link only above a threshold (`spans.CERTAIN_RULES`)."""
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        body = await self._call("POST", "/extract", self.timeout, headers=headers,
                                json={"text": text, "deduced": bool(deduced)})
        engine = _engine(body)
        if not isinstance(body.get("spans"), list):
            raise CitexUnavailable("no spans")
        return engine, body["spans"]
