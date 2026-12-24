"""
Exception hierarchy for VisuaLex API.

Provides structured error handling with specific exception types
for different failure scenarios in web scraping and document retrieval.

Example:
    from visualex_api.tools.exceptions import DocumentNotFoundError

    if response.status == 404:
        raise DocumentNotFoundError(
            "Article not found",
            urn="urn:nir:stato:legge:1990-08-07;241~art2"
        )
"""

import math
from datetime import datetime, timezone
from typing import Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


class VisuaLexError(Exception):
    """
    Base exception for all VisuaLex API errors.

    Provides a common base class with a message attribute, and the machine-readable `code`
    the API answers beside the message (`{"error": …, "code": …}`): the web words its
    notice from the code, so the reader is told what happened and what to do, not a status.
    A subclass names its own default; a raise may name a narrower one.
    """
    code = 'internal_error'

    def __init__(self, message: str, code: Optional[str] = None):
        super().__init__(message)
        self.message = message
        if code is not None:
            self.code = code


class ScraperError(VisuaLexError):
    """
    Base exception for all scraper errors.

    All custom exceptions in VisuaLex should inherit from this class
    to allow catching all scraper-related errors with a single except block.
    """
    pass


class ValidationError(VisuaLexError):
    """
    Validation error for invalid input data.
    
    Should return 400 to client.
    """
    code = 'bad_request'


class ResourceNotFoundError(VisuaLexError):
    """
    Resource not found error.
    
    Should return 404 to client.
    """
    code = 'not_found'


class ArticleNotInActError(ResourceNotFoundError):
    """
    The asked article (or every article of a list or range) is not in the act, or not in
    the part of it that was named. A 404 like any missing resource, with its own code, so
    the web can say «art. 20433 c.c. non esiste» instead of a generic «not found».

    `details` rides beside the code in the answer (`tools/article_hints.py`): the part's
    `last_article` and, for a slip of one key, its `nearest_article` (collaudo C1).
    """
    code = 'article_not_in_act'

    def __init__(self, message: str, code: Optional[str] = None, details: Optional[dict] = None):
        super().__init__(message, code)
        self.details = dict(details or {})


class RateLimitExceededError(VisuaLexError):
    """
    Rate limit exceeded error.
    
    Should return 429 to client.
    """
    code = 'rate_limited'


class IndexUnavailableError(VisuaLexError):
    """
    The act's index (its tree) could not be read, so a request that needs it (a range of
    articles, the whole act) cannot be answered now. Not a malformed request, not a missing
    article: should return 503 to client, with the Italian message as it is.
    """
    code = 'index_unavailable'


class ExtractionError(VisuaLexError):
    """
    Error during data extraction (e.g., PDF extraction).
    
    Should return 500 to client.
    """
    pass


class NetworkError(ScraperError):
    """
    Network-related errors (timeout, connection refused, DNS failures).

    These errors are typically transient and should trigger retry logic.

    Attributes:
        status_code: HTTP status code if available (e.g., 500, 503)

    Example:
        raise NetworkError(
            "Connection timeout after 30s",
            status_code=504
        )
    """
    def __init__(self, message: str, status_code: int = None, retry_after: float = None):
        super().__init__(message)
        self.status_code = status_code
        # The wait the source asked for (429/503) when the client gave up instead of waiting:
        # a caller that asks again itself waits at least this long.
        self.retry_after = retry_after


class SourceRefusedError(NetworkError):
    """The source refused us (403, 429), now or a little while ago: it is not asked again before
    `retry_at` (services/source_pause.py). The message is for the reader, in Rome's time."""
    code = 'source_refused'

    def __init__(self, *, status_code: int, retry_after: float, now: float):
        # to the next whole minute: «dopo le 12:40» is never early
        self.until = datetime.fromtimestamp(math.ceil((now + retry_after) / 60) * 60, timezone.utc)
        try:
            when = f"dopo le {self.until.astimezone(ZoneInfo('Europe/Rome')).strftime('%H:%M')}"
        except ZoneInfoNotFoundError:  # a computer without the time zones' table
            when = f"tra {math.ceil(retry_after / 60)} minuti"
        super().__init__(f"La fonte in questo momento rifiuta le richieste: riprova {when}.",
                         status_code=status_code, retry_after=retry_after)

    @property
    def retry_at(self) -> str:
        return self.until.strftime('%Y-%m-%dT%H:%M:%SZ')


class SourceSuspendedError(NetworkError):
    """The owners switched the automatic reading of this source off (`config.SOURCES_OFF`): no request leaves."""
    code = 'source_suspended'

    def __init__(self, source: str):
        super().__init__("La lettura automatica di questa fonte è sospesa: il testo è sul sito ufficiale.")
        self.source = source


def suspension_in(exc: Optional[BaseException]) -> bool:
    """Whether a suspended source is behind an error, however many times it was wrapped."""
    seen: set[int] = set()
    while exc is not None and id(exc) not in seen:
        if isinstance(exc, SourceSuspendedError):
            return True
        seen.add(id(exc))
        exc = exc.__cause__ or exc.__context__
    return False


def refusal_in(exc: Optional[BaseException]) -> Optional[SourceRefusedError]:
    """The refusal behind an error, however many times it was wrapped on its way up."""
    seen: set[int] = set()
    while exc is not None and id(exc) not in seen:
        if isinstance(exc, SourceRefusedError):
            return exc
        seen.add(id(exc))
        exc = exc.__cause__ or exc.__context__
    return None


class DocumentNotFoundError(ScraperError):
    """
    Document not found (404, article doesn't exist, act not published).

    These errors are NOT transient - retry won't help.
    Should return 404 to client.

    Attributes:
        urn: The URN that was not found

    Example:
        raise DocumentNotFoundError(
            "Article 999 does not exist in Codice Civile",
            urn="urn:nir:stato:codice.civile:1942-03-16~art999"
        )
    """
    def __init__(self, message: str, urn: str = None):
        super().__init__(message)
        self.urn = urn


class WrongArticleError(ScraperError):
    """
    The source answered another article's page, twice, for the article asked for. The text is
    never served nor kept; the message says it in Italian, with the link to the source.

    Should return 503 to client: the article may be there, and the request may work later.
    """
    code = 'wrong_article'

    def __init__(self, message: str, urn: str = None):
        super().__init__(message)
        self.urn = urn


class ParsingError(ScraperError):
    """
    Error parsing document structure (malformed HTML, unexpected format).

    Indicates that the HTML structure changed on the external site
    and the scraper needs to be updated.

    Attributes:
        html_snippet: First 200 chars of HTML that failed to parse

    Example:
        raise ParsingError(
            "Missing expected div.bodyTesto in Normattiva response",
            html_snippet=html_content[:200]
        )
    """
    def __init__(self, message: str, html_snippet: str = None):
        super().__init__(message)
        self.html_snippet = html_snippet[:200] if html_snippet else None


def get_exception_for_status(status_code: int, message: str = None) -> VisuaLexError:
    """
    Get the appropriate exception for an HTTP status code.
    
    Args:
        status_code: HTTP status code
        message: Optional error message
        
    Returns:
        Appropriate VisuaLexError subclass instance
    """
    default_message = message or f"HTTP error {status_code}"
    
    if status_code == 400:
        return ValidationError(default_message)
    elif status_code == 404:
        return ResourceNotFoundError(default_message)
    elif status_code == 429:
        return RateLimitExceededError(default_message)
    elif status_code >= 500:
        return NetworkError(default_message, status_code=status_code)
    else:
        return VisuaLexError(default_message)

