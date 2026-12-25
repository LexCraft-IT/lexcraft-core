"""What anyone may send is bounded before it is read, and read in a time that follows its length."""
import random
import re
import time

import pytest

import app as root_app
from visualex_api.services.citex import spans
from visualex_api.tools.norm_query import ambiguous_choices, read_norm_query


@pytest.fixture
def client():
    return root_app.NormaController(cors_origins=[]).app.test_client()


@pytest.mark.asyncio
@pytest.mark.parametrize("query", ["a" * 501, "art. 1" + " " * 495 + "z", "è" * 501, "x" * 20_000])
async def test_a_query_too_long_is_refused_before_it_is_read(client, monkeypatch, query):
    monkeypatch.setattr(root_app, "read_norm_query", lambda _: pytest.fail("read"))
    answer = await client.post("/parse_query", json={"query": query})
    assert answer.status_code == 400
    assert (await answer.get_json()) == {"error": "La ricerca è troppo lunga: al massimo 500 caratteri."}


@pytest.mark.asyncio
async def test_a_body_that_declares_no_length_is_measured_too(client):
    async with client.request("/parse_query", method="POST", headers={"Content-Type": "application/json"}) as sent:
        await sent.send(b'{"query": "art. 1 cc", "x": "' + b"a" * 9_000 + b'"}')
        await sent.send_complete()
    answer = await sent.as_response()
    assert answer.status_code == 400


@pytest.mark.asyncio
async def test_a_query_at_the_limit_is_read(client):
    query = "considerando 1 " + "x" * 485
    answer = await client.post("/parse_query", json={"query": query})
    assert answer.status_code == 200
    # Escaped as JSON may write it, the longest query still fits the body's own limit.
    answer = await client.post("/parse_query", json={"query": "😀" * 500})
    assert answer.status_code == 200
    # The blanks a paste brings around a citation are not counted.
    answer = await client.post("/parse_query", json={"query": "\n" * 300 + "codice civile" + " " * 300})
    assert (await answer.get_json())["recognized"] is True


@pytest.mark.parametrize("blank", [" ", "\t", "\n"])
def test_a_long_run_of_blanks_costs_its_length(blank):
    query = "art. 1" + blank * 200_000 + "z"
    started = time.perf_counter()
    read_norm_query(query)
    ambiguous_choices(query)
    assert time.perf_counter() - started < 5


def test_an_ambiguous_name_is_told_with_its_comma_as_before():
    for query in ("art. 29, comma 1, TUA", "art. 29 bis comma 1 TUA", "art. 29 ,  comma 1  ,TUA", "art. 1 tua"):
        assert ambiguous_choices(query), query


# The expression `_other_act_after` replaced: the same phrases, read in a time that doubled with every number.
_AS_ONE_EXPRESSION = re.compile(
    r"(?:\s*,?\s*(?:e\s+)?(?:(?:comm[ai]|co\.|lett(?:era|ere|\.)|numer[oi]|n\.|punt[oi]|paragraf[oi]|period[oi]|alinea|cpv\.?)"
    r"(?:\s*[\da-z]{1,4}(?:-[a-z]+)?\)?)?|(?:prim|second|terz|quart|quint|sest|settim|ottav|ultim)[oaie]\b|\d{1,4}\b\)?))*"
    r"\s*,?\s*\(?(?:del(?:l[oae])?\b|dell['’]|degli\b|dei\b|di\s+cui\b|di\s+(?:tale|detta|detto|quest)|ivi\b|cit\b)", re.I)


def test_the_words_after_an_article_are_read_as_the_expression_read_them():
    words = ["comma", "commi", "co.", "lett.", "lettera", "numero", "n.", "punto", "cpv", "cpv.", "primo", "ultimo", "1", "12", "1234",
             "12345", "a", "bis", "-bis", ")", "(", ",", "e", "del", "dell'", "dei", "di cui", "di tale", "ivi", "cit", "DEL", "abc", ".", "\n"]
    pick = random.Random(7)
    named = 0
    for _ in range(40_000):
        text = "".join(pick.choice(words) + pick.choice(["", " ", " ", "  "]) for _ in range(pick.randint(1, 8)))
        expected = bool(_AS_ONE_EXPRESSION.match(text))
        assert spans._other_act_after(text) is expected, text
        named += expected
    assert named > 5_000


@pytest.mark.parametrize("words", ["1 ", "n. ", "n. 1 ", "comma ", "comma 1 ", "lett. a) ", "a-bis "])
def test_a_long_list_after_an_article_is_read_at_once(words):
    started = time.perf_counter()
    assert spans._names_another_act("art. 5 " + words * 80, 0, 6) is False
    assert time.perf_counter() - started < 1
