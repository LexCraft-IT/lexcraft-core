"""An EU act's dates from CELLAR (collaudo F20): the answer read, the cache, the failures."""

import asyncio

import pytest

from visualex_api.services import eurlex_dates
from visualex_api.services.eurlex_dates import dates_from_sparql, eu_act_dates, is_dated, sparql_query

EV = "{EV|http://publications.europa.eu/resource/authority/fd_335/EV}"
MA = "{MA|http://publications.europa.eu/resource/authority/fd_335/MA}"


def _row(k, d, t=None):
    row = {"k": {"type": "literal", "value": k}, "d": {"type": "literal", "value": d}}
    if t:
        row["t"] = {"type": "literal", "value": t}
    return row


def _answer(*rows):
    return {"results": {"bindings": list(rows)}}


def test_a_regulation_s_entry_into_force_and_its_days_of_application():
    # the AI Act as CELLAR answered on 13 December 2026
    payload = _answer(_row("eif", "2024-08-01", EV), _row("eif", "2026-08-02", MA), _row("eif", "2027-08-02", MA),
                      _row("eif", "2025-08-02", MA), _row("eif", "2025-02-02", MA), _row("eov", "9999-12-31"))
    assert dates_from_sparql(payload) == {
        "entrata_in_vigore": "2024-08-01",
        "applicazione": ["2025-02-02", "2025-08-02", "2026-08-02", "2027-08-02"],
        "recepimento": [],
        "fine_validita": None,
    }


def test_a_directive_s_deadlines_to_transpose():
    payload = _answer(_row("eif", "2019-12-16", EV), _row("tr", "2023-12-17"), _row("tr", "2021-12-17"),
                      _row("eov", "9999-12-31"))
    out = dates_from_sparql(payload)
    assert out["entrata_in_vigore"] == "2019-12-16"
    assert out["recepimento"] == ["2021-12-17", "2023-12-17"]


def test_an_end_of_validity_is_said():
    out = dates_from_sparql(_answer(_row("eif", "1995-12-13", EV), _row("eov", "2018-05-24")))
    assert out["fine_validita"] == "2018-05-24"


def test_an_untyped_date_is_the_entry_into_force_only_when_it_is_the_only_one():
    assert dates_from_sparql(_answer(_row("eif", "2010-01-01")))["entrata_in_vigore"] == "2010-01-01"
    assert dates_from_sparql(_answer(_row("eif", "2010-01-01"), _row("eif", "2012-01-01"))) is None


@pytest.mark.parametrize("payload", [
    None, {}, {"results": {}}, {"results": {"bindings": "x"}}, _answer(),
    _answer(_row("eif", "not a day", EV)), _answer(_row("eov", "9999-12-31")), _answer("row"),
])
def test_an_answer_with_no_date_that_can_be_read_is_none(payload):
    assert dates_from_sparql(payload) is None


@pytest.mark.parametrize("celex, asked", [
    ("32016R0679", True), ("32019L1937", True), ("32024R1689", True),
    ("12016E/TXT", False), ("62018CJ0311", False), ("02016R0679-20160504", False), ("32016D0001", False),
    ('32016R0679" } ; DROP', False), (None, False), (32016, False),
])
def test_only_sector_three_regulations_and_directives_are_asked(celex, asked):
    assert is_dated(celex) is asked
    if asked:
        assert f'"{celex}"' in sparql_query(celex)
    else:
        with pytest.raises(ValueError):
            sparql_query(celex)


class _Cache:
    def __init__(self, held=None):
        self.held = dict(held or {})

    async def get(self, key):
        return self.held.get(key)

    async def set(self, key, value):
        self.held[key] = value


class _Manager:
    def __init__(self, cache):
        self.cache = cache

    def get_persistent(self, namespace):
        assert namespace == eurlex_dates.EU_DATES_NS
        return self.cache


@pytest.fixture
def cache(monkeypatch):
    monkeypatch.setattr(eurlex_dates, "_failed_until", {})
    held = _Cache()
    monkeypatch.setattr(eurlex_dates, "get_cache_manager", lambda: _Manager(held))
    return held


def test_the_source_is_asked_once_then_the_cache_answers(monkeypatch, cache):
    calls = []

    async def query(sparql):
        calls.append(sparql)
        return _answer(_row("eif", "2016-05-24", EV), _row("eif", "2018-05-25", MA))

    monkeypatch.setattr(eurlex_dates, "_query", query)
    first = asyncio.run(eu_act_dates("32016R0679"))
    again = asyncio.run(eu_act_dates("32016R0679"))
    assert first == again == {"entrata_in_vigore": "2016-05-24", "applicazione": ["2018-05-25"],
                              "recepimento": [], "fine_validita": None}
    assert len(calls) == 1


def test_an_act_with_no_dates_is_kept_as_such(monkeypatch, cache):
    calls = []

    async def query(sparql):
        calls.append(sparql)
        return _answer()

    monkeypatch.setattr(eurlex_dates, "_query", query)
    assert asyncio.run(eu_act_dates("32016R0679")) is None
    assert asyncio.run(eu_act_dates("32016R0679")) is None
    assert len(calls) == 1


@pytest.mark.parametrize("error", [ValueError("SPARQL: risposta parziale"), asyncio.TimeoutError(), OSError("down")])
def test_a_source_that_fails_gives_none_and_nothing_is_kept(monkeypatch, cache, error):
    async def query(sparql):
        raise error

    monkeypatch.setattr(eurlex_dates, "_query", query)
    assert asyncio.run(eu_act_dates("32016R0679")) is None
    assert cache.held == {}


def test_an_act_not_asked_never_reaches_the_source(monkeypatch, cache):
    async def query(sparql):
        raise AssertionError("asked")

    monkeypatch.setattr(eurlex_dates, "_query", query)
    assert asyncio.run(eu_act_dates("12016E/TXT")) is None
    assert asyncio.run(eu_act_dates(None)) is None


def test_after_a_failure_the_act_is_not_asked_again_for_a_while(monkeypatch, cache):
    calls = []

    async def query(sparql):
        calls.append(sparql)
        raise OSError("down")

    monkeypatch.setattr(eurlex_dates, "_query", query)

    async def twice():
        return await eu_act_dates("32016R0679"), await eu_act_dates("32016R0679")

    assert asyncio.run(twice()) == (None, None)
    assert len(calls) == 1


def test_an_eu_article_s_answer_carries_its_act_s_dates(monkeypatch, cache):
    """`_page_extras_for` gives an EUR-Lex article its act's dates, by the CELEX of its page."""
    import app as app_module
    from visualex_api.services.eurlex_scraper import EurlexScraper

    asked = []

    async def query(sparql):
        asked.append(sparql)
        return _answer(_row("eif", "2016-05-24", EV), _row("eif", "2018-05-25", MA))

    monkeypatch.setattr(eurlex_dates, "_query", query)
    scraper = EurlexScraper.__new__(EurlexScraper)
    extras = asyncio.run(app_module.NormaController._page_extras_for(
        scraper, None, "https://eur-lex.europa.eu/eli/reg/2016/679/oj/ita", "testo"))
    assert extras == {"eu_dates": {"entrata_in_vigore": "2016-05-24", "applicazione": ["2018-05-25"],
                                   "recepimento": [], "fine_validita": None}}
    assert '"32016R0679"' in asked[0]
