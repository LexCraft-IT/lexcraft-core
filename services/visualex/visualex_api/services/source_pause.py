"""The pause of a site that refuses us: nobody asks it again until the pause is over.

On 24 December 2026 www.giustizia-amministrativa.it answered 403 to every computer of ours, and each
«Riprova» of a reader sent it two more requests. Now a refusal (403, 429) is never sent again at once:

- a **429** is about how much we ask: the whole site pauses, for the `Retry-After` it states (an hour at
  most) or for a minute, doubled each time it refuses again soon after, up to `REFUSAL_PAUSE` (ten minutes);
- a **403** may be about one request only: that request alone pauses, for ten minutes. When the site refuses
  `REFUSED_REQUESTS` different ones and answers none in between, it is asked for its home page, once
  (`ThrottledHttpClient.refusal`): only if that is refused too, or does not come, the site pauses. So nobody
  can turn a source off for everyone with two searches its firewall dislikes.

A site is its host and port, so every reader of it meets the same pause, whatever it calls the source.
The pauses are kept in the shared cache (`source_pauses`: Redis, or the folder on disk), so every process
that uses it stops together; without it each process keeps its own. What is kept is a digest of the request,
never its address: an address names the norm asked for. Times are the clock's, not `monotonic`'s: two
processes share them.
"""
from __future__ import annotations

import hashlib
import time
from email.utils import parsedate_to_datetime
from typing import Any, Mapping
from urllib.parse import urlsplit

import structlog

from ..tools.cache_manager import get_cache_manager
from ..tools.config import SOURCE_REFUSAL_PAUSE as REFUSAL_PAUSE
from ..tools.exceptions import SourceRefusedError

log = structlog.get_logger()

NAMESPACE = "source_pauses"
REFUSALS = frozenset({403, 429})
#: the first pause after a 429 that states no wait
BUSY_PAUSE = 60.0
#: different requests refused with a 403, none answered in between, before the whole site is doubted
REFUSED_REQUESTS = 2
#: the longest wait a site can impose with a Retry-After
MAX_STATED = 3600.0
#: how long a process trusts what it read of a site's pauses before it looks at the shared cache again
SHARED_EVERY = 2.0
_MAX_KEPT = 200


def site_of(url: str) -> str:
    try:
        parts = urlsplit(url)
        return f"{parts.hostname or ''}:{parts.port or ''}"
    except ValueError:
        return ""


def fingerprint(method: str, url: str, kwargs: Mapping[str, Any]) -> str:
    """One request, told from the others: a search page is one address for every question put to it."""
    asked = [method.upper(), url, *(repr(kwargs.get(part)) for part in ("params", "data", "json"))]
    return hashlib.sha256("\n".join(asked).encode("utf-8", "replace")).hexdigest()[:32]


def stated_wait(headers: Mapping[str, str] | None, now: float | None = None) -> float | None:
    """The seconds a `Retry-After` asks for, written as seconds or as a date; None when it says nothing readable."""
    # a header's name has no case: aiohttp keeps the site's, the browser writes it small
    raw = next((value for name, value in (headers or {}).items() if name.lower() == "retry-after"), "").strip()
    if not raw:
        return None
    try:
        wait = float(raw)
    except ValueError:
        try:
            wait = parsedate_to_datetime(raw).timestamp() - (time.time() if now is None else now)
        except (TypeError, ValueError, OverflowError):
            return None
    # not `max(0, wait)`: «nan» would pass it
    return wait if 0 <= wait < float("inf") else None


class SourcePauses:
    """What each site has refused. A site's record: `until` and `status` of its pause, `refused`
    (request → when its own pause ends), `streak`, the requests refused since its last answer, and
    `busy`, when the last pause for a 429 ended or will, and how many came close together."""

    def __init__(self, clock=time.time, store=None) -> None:
        self._clock = clock
        self._store_override = store
        self._sites: dict[str, dict] = {}
        self._read_at: dict[str, float] = {}

    def _store(self):
        return self._store_override or get_cache_manager().get_persistent(NAMESPACE)

    async def _record(self, site: str) -> dict:
        now = self._clock()
        mine = self._sites.get(site)
        if not 0 <= now - self._read_at.get(site, float("-inf")) < SHARED_EVERY:
            self._read_at[site] = now
            try:
                shared = await self._store().get(site)
            except Exception as exc:  # noqa: BLE001 - without the shared cache each process keeps its own
                log.warning("Shared pauses not read", error_type=type(exc).__name__)
                shared = None
            mine = self._sites.get(site)  # another request may have noted a refusal meanwhile
            if _readable(shared) and (mine is None or shared["at"] > mine["at"]):
                mine = shared
        if mine is None:
            mine = {"at": 0.0, "until": 0.0, "status": 0, "refused": {}, "streak": []}
        self._sites[site] = mine
        return mine

    async def _keep(self, site: str, record: dict) -> None:
        record["at"] = self._clock()
        self._sites[site] = record
        ends = [record["until"], *record["refused"].values()]
        try:
            # past its end too: a 429 soon after counts as repeated
            await self._store().set(site, record, ttl=max(1, int(max(ends) - self._clock() + REFUSAL_PAUSE) + 60))
        except Exception as exc:  # noqa: BLE001
            log.warning("Shared pauses not written", error_type=type(exc).__name__)

    async def remaining(self, url: str, request: str) -> tuple[float, int]:
        """The seconds this request still has to wait, and the status that imposed them; (0, 0) for none."""
        record = await self._record(site_of(url))
        now = self._clock()
        until, status = record["until"], record["status"]
        if record["refused"].get(request, 0.0) > until:
            until, status = record["refused"][request], 403
        return (until - now, status) if until > now else (0.0, 0)

    async def pause(self, url: str, status: int, seconds: float) -> None:
        """The whole site pauses. A pause already longer stands."""
        site = site_of(url)
        record = await self._record(site)
        until = self._clock() + seconds
        if until > record["until"]:
            await self._keep(site, {**record, "until": until, "status": status})
            log.warning("A source refused us: the site pauses", host=site.partition(":")[0], status=status,
                        duration=round(seconds))

    async def refused(self, url: str, request: str, status: int, headers: Mapping[str, str] | None = None,
                      pause: float | None = None) -> tuple[SourceRefusedError, bool]:
        """The site answered 403 or 429: note it. The error to raise, and whether the site itself is now in
        doubt (403s in a row), for the caller to ask its home page and `pause` it."""
        site = site_of(url)
        host = site.partition(":")[0]
        stated = stated_wait(headers, self._clock())
        record = await self._record(site)
        now = self._clock()
        if status == 429:
            busy_until, step = record.get("busy") or (0.0, 0)
            if busy_until > now:  # sent before the pause it is in: the same refusal, not another one
                return SourceRefusedError(status_code=status, retry_after=busy_until - now, now=now), False
            step = step + 1 if now - busy_until < REFUSAL_PAUSE else 0
            if stated is not None:
                wait = min(stated, MAX_STATED)
            else:
                wait = pause if pause is not None else min(BUSY_PAUSE * 2 ** min(step, 10), REFUSAL_PAUSE)
            longer = now + wait > record["until"]
            await self._keep(site, {**record, "busy": [now + wait, step],
                                    **({"until": now + wait, "status": status} if longer else {})})
            log.warning("A source refused us: the site pauses", host=host, status=status, duration=round(wait))
            return SourceRefusedError(status_code=status, retry_after=wait, now=now), False
        wait = min(stated, MAX_STATED) if stated is not None else (REFUSAL_PAUSE if pause is None else pause)
        kept = {key: until for key, until in record["refused"].items() if until > now}
        kept[request] = now + wait
        kept = dict(sorted(kept.items(), key=lambda item: item[1])[-_MAX_KEPT:])
        streak = [key for key in record["streak"] if key in kept and key != request] + [request]
        await self._keep(site, {**record, "refused": kept, "streak": streak})
        log.warning("A source refused a request: it alone pauses", host=host, status=status, duration=round(wait))
        return SourceRefusedError(status_code=status, retry_after=wait, now=now), len(streak) >= REFUSED_REQUESTS

    async def answered(self, url: str) -> None:
        """The site answered: the requests it refused before were about themselves, not about us."""
        record = self._sites.get(site_of(url))
        if record and record["streak"]:
            await self._keep(site_of(url), {**record, "streak": []})


def _readable(record: Any) -> bool:
    return (isinstance(record, dict) and isinstance(record.get("refused"), dict)
            and isinstance(record.get("streak"), list)
            and all(isinstance(record.get(key), (int, float)) for key in ("at", "until", "status"))
            and (record.get("busy") is None or (isinstance(record["busy"], (list, tuple)) and len(record["busy"]) == 2
                 and all(isinstance(value, (int, float)) for value in record["busy"]))))


source_pauses = SourcePauses()


def refusal_in(exc: BaseException | None) -> SourceRefusedError | None:
    """The refusal behind an error, however many times it was wrapped on its way up."""
    seen: set[int] = set()
    while exc is not None and id(exc) not in seen:
        if isinstance(exc, SourceRefusedError):
            return exc
        seen.add(id(exc))
        exc = exc.__cause__ or exc.__context__
    return None


def unreachable(fonte: str, exc: BaseException | None = None) -> dict:
    """The body of a decision's or a measure's 503. When the source refused us, `riprova_alle` says when it
    will be asked again (an instant in UTC): before then «Riprova» asks nobody."""
    refusal = refusal_in(exc)
    body: dict = {"esito": "fonte_non_raggiungibile", "fonte": fonte}
    return {**body, "riprova_alle": refusal.retry_at} if refusal else body
