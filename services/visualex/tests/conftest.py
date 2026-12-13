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
