"""An article numbered with a dot («648-ter.1» c.p., «601.1», «60-bis.4-bis» TUF) is read whole.

Up to the dot it names another article: ~art648ter.1 was labelled «art. 648-ter», another crime. The rule is
the API's (`services/visualex/tests/test_dotted_articles.py`).
"""
import re

import pytest

from merlt.experts.query_analyzer import extract_article_numbers
from merlt.pipeline.mechanical_ingestion.parser import _ARTICLE_HEADING_RE, _LINK_RE, _article_urn, _normalize_article_number
from merlt.tools.external_source import _cited_article
from merlt.utils.article_suffixes import ARTICLE_NUMBER_SOURCE
from merlt.utils.urn_labels import article_number_from_urn
from merlt.utils.urngenerator import generate_urn

NUMBERS = ("648-ter.1", "601.1", "473-bis.12", "190.1-bis", "60-bis.4-bis", "2409-septiesdecies.1", "126-viciesbis", "2043", "30-bis")
ACT = "urn:nir:stato:regio.decreto:1930-10-19;1398:1"


@pytest.mark.parametrize("number", NUMBERS)
def test_the_urn_and_its_label_name_the_same_article(number):
    urn = _article_urn(ACT, number)
    assert urn == f"{ACT}~art{number.replace('-', '')}"
    assert article_number_from_urn(urn) == number
    assert article_number_from_urn(f"{urn}!vig=2024-01-15") == number
    assert article_number_from_urn(f"{urn}-com3") == number
    assert generate_urn("codice penale", article=number).endswith(f"~art{number.replace('-', '')}")


@pytest.mark.parametrize("number", NUMBERS)
def test_the_export_s_heading_and_links_hold_it(number):
    spaced = number.replace("-", " ")
    for written in (number, spaced, number.replace("-", "")):
        heading = _ARTICLE_HEADING_RE.match(f"### Art. {written}. — (Rubrica).")
        assert heading and heading["rubrica"] == "(Rubrica)."
        assert _normalize_article_number(heading["num"]) == number
    assert _normalize_article_number(_LINK_RE.search(f"[art.]({ACT}#art_{number})")["num"]) == number


@pytest.mark.parametrize("number", NUMBERS)
def test_a_question_and_a_citation_name_it(number):
    for written in (number, number.replace("-", " ")):
        assert extract_article_numbers(f"Che cosa punisce l'articolo {written} c.p.?") == [written]
        assert _cited_article(f"Cass. sull'art. {written} c.p.")["articolo"] == number.replace("-", "")


@pytest.mark.parametrize("text, read", [
    ("2043. Il giudice", "2043"), ("5.12.2020", "5"), ("5 bisogna", "5"), ("3/2020", "3"), ("648-ter.1.", "648-ter.1")])
def test_what_is_no_dotted_number(text, read):
    assert re.match(ARTICLE_NUMBER_SOURCE, text, re.IGNORECASE)[0] == read
