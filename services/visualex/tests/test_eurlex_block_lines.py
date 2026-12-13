"""Where the Official Journal's article text breaks into lines (root CLAUDE.md rule 23).

A numbered paragraph is one `<div>`: a lead-in `<p>`, one `<table>` per lettered point and, after
the list, the paragraph's next subparagraph. It was read with `get_text(strip=True)`, which joins
every text node with nothing, so the points and the subparagraph ran together («…è un minore.La
lettera f) del primo comma…»). The extractor now puts a `\\n` at each boundary between blocks and
changes no character: `test_eurlex_article_text_frozen.py` compares the projection, which has no
`\\n`, and does not see where they fall, so this file does.
"""
from pathlib import Path

import pytest
from bs4 import BeautifulSoup

from visualex_api.services.eurlex_scraper import EurlexScraper, _container_lines, block_lines

FIXTURES = Path(__file__).parent / "fixtures" / "eurlex"


def soup_of(name: str) -> BeautifulSoup:
    return BeautifulSoup((FIXTURES / name).read_text(encoding="utf-8"), "html.parser")


async def test_gdpr_art_6_second_subparagraph_has_a_line_of_its_own():
    text = await EurlexScraper().extract_article_text(soup_of("gdpr_oj_art6_trimmed.html"), "6")
    lines = text.split("\n")
    assert lines[:2] == ["Articolo 6", "Liceità del trattamento"]
    assert lines[2].endswith("almeno una delle seguenti condizioni:")
    # The six points, each on its line, the marker glued to its text as the tables of the page are.
    assert [line[:2] for line in lines[3:9]] == ["a)", "b)", "c)", "d)", "e)", "f)"]
    assert lines[8].endswith("in particolare se l'interessato è un minore.")
    assert lines[9].startswith("La lettera f) del primo comma non si applica al trattamento di dati")
    assert lines[10].startswith("2.")
    assert "minore.La lettera" not in text
    # The next article is not read in.
    assert "Articolo 7" not in text


async def test_gdpr_art_17_points_are_lines():
    text = await EurlexScraper().extract_article_text(soup_of("gdpr_oj_trimmed.html"), "17")
    lines = text.split("\n")
    assert [line[:2] for line in lines[2:9]] == ["1.", "a)", "b)", "c)", "d)", "e)", "f)"]


@pytest.mark.parametrize("html, expected", [
    # A lead-in, two points, a subparagraph after them.
    ("<div><p>1. Lead:</p><table><tr><td><p>a)</p></td><td><p>one;</p></td></tr></table>"
     "<table><tr><td><p>b)</p></td><td><p>two.</p></td></tr></table><p>After.</p></div>",
     ["1. Lead:", "a)one;", "b)two.", "After."]),
    # A sub-list inside the text cell of a point: the row goes on from it.
    ("<div><table><tr><td><p>a)</p></td><td><p>head:</p><table><tr><td><p>i)</p></td>"
     "<td><p>x;</p></td></tr></table><p>tail</p></td></tr></table></div>",
     ["a)head:", "i)x;", "tail"]),
    # Inline markup does not break a line, and each text node is stripped, as before.
    ("<div><p>Il <i>Consiglio</i> , poi</p><span>x</span></div>", ["IlConsiglio, poi", "x"]),
    # No block inside: one line, as before.
    ("<div>solo <b>testo</b></div>", ["solotesto"]),
])
def test_block_lines_shape(html, expected):
    assert block_lines(BeautifulSoup(html, "html.parser").div) == expected


@pytest.mark.parametrize("name", ["gdpr_oj_trimmed.html", "gdpr_oj_art6_trimmed.html"])
def test_block_lines_never_change_a_character(name):
    for container in soup_of(name).find_all("div"):
        flat = container.get_text(strip=True)
        assert "".join(block_lines(container)) == flat
        # On real pages the lines join back on their own: the safety net below is never what keeps them true.
        assert "".join(_container_lines(container)) == flat


def test_lines_that_would_not_join_back_fall_back_to_one_line():
    # `get_text` reads a script's words, the line walker does not: the element is read the old way.
    div = BeautifulSoup("<div><p>a</p><script>x</script><p>b</p></div>", "html.parser").div
    assert "".join(_container_lines(div)) != div.get_text(strip=True)
    assert block_lines(div) == [div.get_text(strip=True)]
