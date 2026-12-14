import pytest

pytest_plugins = ("pytest_asyncio",)

from visualex_api.tools.exceptions import NetworkError

#: What ThrottledHttpClient.request raises once its own retries are spent. A 404
#: (DocumentNotFoundError) is not here: it means a moved endpoint, and fails a live test.
TRANSPORT_ERRORS = (NetworkError,)


def skip_if_unreachable(source: str, exc: Exception) -> None:
    """A live source that cannot be reached is a skip, never a failure."""
    pytest.skip(f"{source} unreachable: {exc}")


@pytest.fixture(autouse=True)
def _no_eu_act_dates_from_the_network(monkeypatch):
    """An EU article read through the app asks CELLAR for the act's dates (`eurlex_dates`, F20): in
    the suite it is never asked, and the article goes without them as when the source is down.
    `test_eurlex_dates.py` puts its own answers in place of this."""
    from visualex_api.services import eurlex_dates

    async def unreachable(_sparql):
        raise OSError("no network in the test suite")

    monkeypatch.setattr(eurlex_dates, "_query", unreachable)


@pytest.fixture(autouse=True)
def _no_akn_index_warmed_in_the_background(monkeypatch):
    """A Normattiva article read through the app with its act's AKN index cold starts fetching it
    apart, for the commi's starts of the next read (`akn_fetch.warm_act_index`, R2): in the suite
    nothing is fetched. `test_comma_starts.py` checks the call itself."""
    from visualex_api.services import akn_fetch

    monkeypatch.setattr(akn_fetch, "warm_act_index", lambda act_url: None)

    # Nor is an index read from the cache on disk a run may have left: none is kept.
    async def none_kept(act_urls, data_vigenza=None):
        return None

    monkeypatch.setattr(akn_fetch, "cached_act_index", none_kept)
