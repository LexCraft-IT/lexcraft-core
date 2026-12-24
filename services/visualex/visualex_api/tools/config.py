import os
from pathlib import Path

BASE_PATH = Path(__file__).resolve().parents[2]
# Where this process writes what it keeps (the caches, the indices, the decision bundles, the reviews'
# store): the service's own folder by default, as in the container; the desktop app's scrapers'
# process names the app's data folder instead (`local_app.py`), since the bundle it runs from may be
# read-only. Read once, at import: `local_app.py` sets it before it imports anything of the package.
DATA_PATH = Path(os.environ["VISUALEX_DATA_DIR"]).resolve() if os.getenv("VISUALEX_DATA_DIR") else BASE_PATH

MAX_CACHE_SIZE = 10000
# How many articles one request may expand to (a range, a comma list, the whole act), counted
# after deduplication. Each article is a page fetched from the source, so «1-3249» was a whole
# code for the price of one request (scan A.4). The callers ask far less: the archive CLI sends
# batches of 25, the web's search shows up to 50 at a time, a dossier's «Apri tutto» pages its
# groups at this same number (dossierUtils.ts MAX_ARTICLES_PER_SEARCH, which a web test reads
# from this line: change the default here and the web follows or its test fails). 150 by the
# owner's word (G-473): «art. 1-100 c.c.» is 101 articles with the bis, and must open.
MAX_ARTICLES_PER_REQUEST = max(1, int(os.getenv("MAX_ARTICLES_PER_REQUEST") or 150))
# Used by the root app.py's rate_limit_middleware (per-IP request counter).
RATE_LIMIT = int(os.getenv("RATE_LIMIT", 1000))  # Max requests allowed per IP within RATE_LIMIT_WINDOW seconds
RATE_LIMIT_WINDOW = int(os.getenv("RATE_LIMIT_WINDOW", 600))  # Window size in seconds
# How many reverse proxies sit in front of this service. 0 (the default) means the
# X-Forwarded-For header is not believed at all — see tools/client_ip.py.
TRUSTED_PROXIES = int(os.getenv("TRUSTED_PROXIES") or 0)  # unset or empty = 0

PERSISTENT_CACHE_DIR = DATA_PATH / "download" / "cache"
PERSISTENT_CACHE_TTL = int(os.getenv("PERSISTENT_CACHE_TTL", 86400))

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
REDIS_ENABLED = os.getenv("REDIS_ENABLED", "false").lower() in ("true", "1", "yes")
REDIS_CACHE_PREFIX = os.getenv("REDIS_CACHE_PREFIX", "vlx")

HTTP_MAX_CONCURRENCY = int(os.getenv("HTTP_MAX_CONCURRENCY", 3))
HTTP_MIN_INTERVAL = float(os.getenv("HTTP_MIN_INTERVAL", 0.5))
HTTP_MAX_RETRIES = int(os.getenv("HTTP_MAX_RETRIES", 4))
HTTP_BACKOFF_FACTOR = float(os.getenv("HTTP_BACKOFF_FACTOR", 2.0))
HTTP_INITIAL_BACKOFF = float(os.getenv("HTTP_INITIAL_BACKOFF", 0.5))
HTTP_JITTER = float(os.getenv("HTTP_JITTER", 0.3))
HTTP_TIMEOUT = int(os.getenv("HTTP_TIMEOUT", 30))
# Seconds a source that refused us (403, 429) is left alone (services/source_pause.py).
SOURCE_REFUSAL_PAUSE = float(os.getenv("SOURCE_REFUSAL_PAUSE", 600))
# The time budget of the article stream (`/stream_article_text`). Quart sends a response body
# under RESPONSE_TIMEOUT (60 s) and, past it, closes the body with a 200 and no error: a stream
# of 20-40 articles or more was cut silently. The route sets its own budget instead: the
# number of articles × STREAM_SECONDS_PER_ARTICLE, never more than STREAM_MAX_SECONDS; past it
# the stream ends with an error line naming what was not sent. Most articles take 1.5-3 s; the
# allowance leaves room for the HTTP client's retries. The cap bounds what one request may hold
# open (a client that never reads holds its generator). The defaults give 180 articles their
# full allowance, above the per-request article ceiling (150), so the cap never cuts a request
# that ceiling lets through; raise the cap with the ceiling if it ever goes past 180.
STREAM_SECONDS_PER_ARTICLE = max(1.0, float(os.getenv("STREAM_SECONDS_PER_ARTICLE") or 30))
# A short request keeps at least the 60 s it had under the framework's own limit.
STREAM_MIN_SECONDS = 60.0
STREAM_MAX_SECONDS = max(60.0, float(os.getenv("STREAM_MAX_SECONDS") or 5400))

# Akoma Ntoso structure source. Kill switch for the whole AKN path; read at call
# time so it can be flipped without a code change.
AKN_ENABLED = os.getenv("AKN_ENABLED", "true").strip().lower() not in {"0", "false", "no"}
# Parsed indexes held in memory. An index is a few tens of KB (the codice civile
# is 3249 short keys), so this is cheap — unlike the source repo's cache, which
# held whole parsed acts.
AKN_CACHE_MAX_ACTS = int(os.getenv("AKN_CACHE_MAX_ACTS", "40"))

FETCH_QUEUE_WORKERS = int(os.getenv("FETCH_QUEUE_WORKERS", 2))
FETCH_QUEUE_DELAY = float(os.getenv("FETCH_QUEUE_DELAY", 0.3))

# citex, the model that reads the citations of the public texts this service serves
# (services/citex). Off by default: then no answer changes and nothing is contacted.
CITEX_ENABLED = os.getenv("CITEX_ENABLED", "false").strip().lower() in {"true", "1", "yes"}
# The surfaces it is on for, comma separated: «note», the «AGGIORNAMENTO (N)» notes (G-626);
# «article», the whole text of a Normattiva article; «decision», each block of a decision's text;
# «community», the glosses and discussion messages the server registers when they are written.
CITEX_SURFACES = frozenset(s.strip() for s in (os.getenv("CITEX_SURFACES") or "note").split(",") if s.strip())
CITEX_URL = (os.getenv("CITEX_URL") or "").strip()
CITEX_TOKEN = os.getenv("CITEX_TOKEN") or ""
# Over the longest reading: citex does not stop one when its caller goes away.
CITEX_TIMEOUT = float(os.getenv("CITEX_TIMEOUT") or 120)
# Code points of one reading, a «window»: a longer text is read in consecutive windows. citex takes
# 30000, but one reading at a time: that many took 135 s in the container, with 2 processors of a busy
# machine, and everyone else waited. An article's notes are far shorter.
CITEX_MAX_CHARS = int(os.getenv("CITEX_MAX_CHARS") or 12000)
# Code points of a whole text; past it the web keeps its own links. A reading costs 3 to 7 ms a
# character on the deployment host (a decision of 44,631 took 181 s, 17 December 2026), one at a time.
CITEX_MAX_TEXT_CHARS = int(os.getenv("CITEX_MAX_TEXT_CHARS") or 200000)
# Also read the rinvii citex can deduce from the text's own words (owner's answer 2(a), 17 December 2026:
# on, with a threshold in the core, `spans.CERTAIN_RULES`). Read at call time.
CITEX_DEDUCED = os.getenv("CITEX_DEDUCED", "true").strip().lower() in {"true", "1", "yes"}

# The owners' switch: the sources nobody asks automatically, comma-separated. What is in the cache is still
# served, everything else answers that the reading is suspended; it never goes back on by itself. Only the
# sources of `SUSPENDABLE_SOURCES` have it, those whose readers and pages say so. Another name stops the service
# at its start: a name misspelt would leave a source asked while everyone believes it is not.
SUSPENDABLE_SOURCES = ("giustizia_amministrativa",)


def suspended_sources(value: str | None) -> frozenset[str]:
    names = frozenset(name.strip() for name in (value or "").split(",") if name.strip())
    unknown = sorted(names - set(SUSPENDABLE_SOURCES))
    if unknown:
        raise ValueError(f"SOURCES_OFF: {', '.join(unknown)} cannot be suspended; known: {', '.join(SUSPENDABLE_SOURCES)}")
    return names


SOURCES_OFF = suspended_sources(os.getenv("SOURCES_OFF"))
