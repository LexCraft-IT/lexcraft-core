"""The pause of a site that refuses us: nobody asks it again until the pause is over.

On 24 December 2026 www.giustizia-amministrativa.it answered 403 to every computer of ours, and each
«Riprova» of a reader sent it two more requests. Now a refusal (403, 429) is never sent again at once:

- a **429** is about how much we ask: the whole site pauses, for the `Retry-After` it states (an hour at
  most) or for a minute, doubled each time it refuses again soon after, up to `REFUSAL_PAUSE` (ten minutes);
- a **403** may be about one request only: that request alone pauses, for ten minutes. When the site refuses
  `REFUSED_REQUESTS` different ones and answers none in between, it is asked for its home page, once
  (`ThrottledHttpClient.refusal`): only if that is refused too the site pauses. So nobody
  can turn a source off for everyone with two searches its firewall dislikes.

One exception, chosen: a firewall's check for a robot (`authorities/http.py`, `is_bot_check`) pauses the whole
site at its first answer. It is taken to be about who asks and how often; whether words searched can set it off is
not known, and is not to be tried on the site. If they can, a signed-in user could stop the new readings of that
site for ten minutes at a time (the copies kept are still served). Insisting with a firewall is worse.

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
from ..tools.exceptions import SourceRefusedError, refusal_in, suspension_in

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
    # nothing, or a wait of no time from a site that has just refused us, states nothing («nan» fails both)
    return wait if 0 < wait < float("inf") else None


def _merged(one: dict, two: dict) -> dict:
    """What two processes know of a site, together: the later of each thing, so neither loses a pause the
    other noted. A pause is never shortened."""
    longer = one if one["until"] >= two["until"] else two
    refused = dict(two["refused"])
    for request, (when, until) in one["refused"].items():
        there = refused.get(request, (0.0, 0.0))
        refused[request] = [max(when, there[0]), max(until, there[1])]
    return {"until": longer["until"], "status": longer["status"], "refused": refused,
            "answered": max(one["answered"], two["answered"]), "busy": max(list(one["busy"]), list(two["busy"]))}


class SourcePauses:
    """What each site has refused. A site's record: `until` and `status` of its pause; `refused`, request →
    [when, end of its own pause]; `answered`, the last answer after a refusal; `busy`, the end of the last
    pause for a 429 and how many came close together."""

    def __init__(self, clock=time.time, store=None) -> None:
        self._clock = clock
        self._store_override = store
        self._sites: dict[str, dict] = {}
        self._read_at: dict[str, float] = {}

    def _store(self):
        return self._store_override or get_cache_manager().get_persistent(NAMESPACE)

    def _mine(self, site: str) -> dict:
        return self._sites.get(site) or {"until": 0.0, "status": 0, "refused": {}, "answered": 0.0, "busy": [0.0, 0]}

    async def _read(self, site: str) -> dict:
        """This process's record with the shared one."""
        self._read_at[site] = self._clock()
        try:
            shared = await self._store().get(site)
        except Exception as exc:  # noqa: BLE001 - without the shared cache each process keeps its own
            log.warning("Shared pauses not read", error_type=type(exc).__name__)
            shared = None
        # `_mine` after the wait: another request may have noted a refusal meanwhile
        self._sites[site] = _merged(self._mine(site), shared) if _readable(shared) else self._mine(site)
        return self._sites[site]

    async def _record(self, site: str) -> dict:
        fresh = 0 <= self._clock() - self._read_at.get(site, float("-inf")) < SHARED_EVERY
        return self._mine(site) if fresh else await self._read(site)

    async def _keep(self, site: str, **change) -> None:
        """Change this process's record at once, then share it, merged with what is there by now."""
        self._sites[site] = {**self._mine(site), **change}
        record = await self._read(site)
        now = self._clock()
        kept = sorted(((key, both) for key, both in record["refused"].items() if both[1] > now), key=lambda item: item[1][1])
        record = self._sites[site] = {**record, "refused": dict(kept[-_MAX_KEPT:])}
        last = max(record["until"], record["busy"][0], *(until for _, until in record["refused"].values()), now)
        try:
            # past its end too: a 429 soon after counts as repeated
            await self._store().set(site, record, ttl=int(last - now + REFUSAL_PAUSE) + 60)
        except Exception as exc:  # noqa: BLE001
            log.warning("Shared pauses not written", error_type=type(exc).__name__)

    async def remaining(self, url: str, request: str) -> tuple[float, int]:
        """The seconds this request still has to wait, and the status that imposed them; (0, 0) for none."""
        record = await self._record(site_of(url))
        now = self._clock()
        until, status = record["until"], record["status"]
        alone = record["refused"].get(request, (0.0, 0.0))[1]
        if alone > until:
            until, status = alone, 403
        return (until - now, status) if until > now else (0.0, 0)

    async def pause(self, url: str, status: int, seconds: float) -> None:
        """The whole site pauses. A pause already longer stands."""
        site = site_of(url)
        until = self._clock() + seconds
        if until > self._mine(site)["until"]:
            await self._keep(site, until=until, status=status)
            log.warning("A source refused us: the site pauses", host=site.partition(":")[0], status=status,
                        duration=round(seconds))

    async def refused(self, url: str, request: str, status: int, headers: Mapping[str, str] | None = None,
                      pause: float | None = None) -> tuple[SourceRefusedError, bool]:
        """The site answered 403 or 429: note it. The error to raise, and whether the site itself is now in
        doubt (403s in a row), for the caller to ask its home page and `pause` it."""
        site = site_of(url)
        stated = stated_wait(headers, self._clock())
        await self._record(site)
        record, now = self._mine(site), self._clock()  # no wait from here to `_keep`: nothing is lost in between
        if status == 429:
            ended, step = record["busy"]
            if ended > now:  # sent before the pause it is in: the same refusal, not another one
                return SourceRefusedError(status_code=status, retry_after=ended - now, now=now), False
            step = step + 1 if now - ended < REFUSAL_PAUSE else 0
            if stated is not None:
                wait = min(stated, MAX_STATED)
            else:
                wait = pause if pause is not None else min(BUSY_PAUSE * 2 ** min(step, 10), REFUSAL_PAUSE)
            longer = {"until": now + wait, "status": status} if now + wait > record["until"] else {}
            await self._keep(site, busy=[now + wait, step], **longer)
            log.warning("A source refused us: the site pauses", host=site.partition(":")[0], status=status,
                        duration=round(wait))
            return SourceRefusedError(status_code=status, retry_after=wait, now=now), False
        wait = min(stated, MAX_STATED) if stated is not None else (REFUSAL_PAUSE if pause is None else pause)
        await self._keep(site, refused={**record["refused"], request: [now, now + wait]})
        record = self._mine(site)
        in_a_row = sum(when > record["answered"] for when, _ in record["refused"].values())
        log.warning("A source refused a request: it alone pauses", host=site.partition(":")[0], status=status,
                    duration=round(wait))
        return SourceRefusedError(status_code=status, retry_after=wait, now=now), in_a_row >= REFUSED_REQUESTS

    async def answered(self, url: str) -> None:
        """The site answered: the requests it refused before were about themselves, not about us."""
        site = site_of(url)
        record = self._mine(site)
        if any(when > record["answered"] for when, _ in record["refused"].values()):
            await self._keep(site, answered=self._clock())


def _numbers(values: Any, count: int) -> bool:
    return isinstance(values, (list, tuple)) and len(values) == count and all(isinstance(v, (int, float)) for v in values)


def _readable(record: Any) -> bool:
    return (isinstance(record, dict) and _numbers([record.get(key) for key in ("until", "status", "answered")], 3)
            and _numbers(record.get("busy"), 2) and isinstance(record.get("refused"), dict)
            and all(_numbers(both, 2) for both in record["refused"].values()))


source_pauses = SourcePauses()


def unreachable(fonte: str, exc: BaseException | None = None) -> dict:
    """The body of a decision's or a measure's 503. When the source refused us, `riprova_alle` says when it
    will be asked again (an instant in UTC): before then «Riprova» asks nobody. `sospesa` when its
    automatic reading is switched off (`config.SOURCES_OFF`): trying again will not help."""
    refusal = refusal_in(exc)
    body: dict = {"esito": "fonte_non_raggiungibile", "fonte": fonte}
    if suspension_in(exc):
        return {**body, "sospesa": True}
    return {**body, "riprova_alle": refusal.retry_at} if refusal else body
