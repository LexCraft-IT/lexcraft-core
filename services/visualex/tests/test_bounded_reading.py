"""What anyone may send is bounded before it is read, and read in a time that follows its length."""
import json
import time
from pathlib import Path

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


def test_the_words_after_an_article_are_read_as_before():
    """3,000 phrases with the answer of the expression `_other_act_after` replaced, recorded once from that expression
    (the last release with it in this file is v1.92.2). They are never recorded again from the code they check."""
    cases = json.loads((Path(__file__).parent / "fixtures/citex/words_after_an_article.json").read_text(encoding="utf-8"))
    assert {answer: len(texts) for answer, texts in cases.items()} == {"another_act": 1500, "no_other_act": 1500}
    for answer, texts in cases.items():
        for text in texts:
            assert spans._other_act_after(text) is (answer == "another_act"), text


@pytest.mark.parametrize("words", ["1 ", "n. ", "n. 1 ", "comma ", "comma 1 ", "lett. a) ", "a-bis "])
def test_a_long_list_after_an_article_is_read_at_once(words):
    started = time.perf_counter()
    assert spans._names_another_act("art. 5 " + words * 80, 0, 6) is False
    assert time.perf_counter() - started < 1
