"""An article whose text lacked words is read again, whole; every other text stays as it was.

Owner's condition (root CLAUDE.md, rule 23): only the articles that lost text change. The texts of
the pages below were incomplete before December 2026, so their golden is new, not re-recorded; from
here on it is frozen like the others (`test_normattiva_extraction.py`).
"""
import hashlib

import pytest

from visualex_api.services.normattiva_completeness import missing_text, untangle_links
from visualex_api.services.normattiva_scraper import NormattivaScraper
from tests.validity_pages import page

ART_533 = "art533_cpp_first_comma_before_commi_trimmed.html"
ART_420 = "art420_cpp_link_across_rubrica_trimmed.html"
ART_129_BIS = "art129bis_cpp_link_across_insertion_trimmed.html"
ART_560 = "art560_cpp_replaced_notice_trimmed.html"
ART_452 = "art452quaterdecies_cp_link_across_insertion_trimmed.html"
ART_280 = "art280_cpp_rubrica_before_commi_trimmed.html"

FROZEN = {
    ART_280: "8a5695b50de6519a97886d3058490ed70686c089f2fd65711ea26652b659878e",
    ART_129_BIS: "867b109bf5488fc21fe02678022ec36f41f5956476d704602d0015aeeb359c8a",
    ART_420: "e451eaa67c8a01c7202a6a51216f25d107ac3ca2c25cf05f5cc9025c08011d2c",
    ART_452: "86633b5b12ae100f4b6a7d629230438bb9667217c7eb22e4a851e496c5346110",
    ART_533: "8388d7f72ac318e9a978a01764d33f9f1514c17f2b57e7eda84adfe666c49860",
    ART_560: "2992ed533a7f9d1ae6b0190b6a5162c44a4ea780138ff05e57d6ba61e4b61185",
}


@pytest.fixture(scope="module")
def scraper():
    return NormattivaScraper()


@pytest.mark.parametrize("name", sorted(FROZEN))
def test_the_text_is_whole_and_frozen(scraper, name):
    text = scraper.estrai_testo(page(name))
    assert missing_text(page(name), text) is None
    assert hashlib.sha256(text.encode("utf-8")).hexdigest() == FROZEN[name]


def test_the_first_comma_comes_before_the_second(scraper):
    text = scraper.estrai_testo(page(ART_533))
    assert text.startswith("Art. 533\nCondanna dell'imputato\n\n(( 1. Il giudice pronuncia sentenza di condanna")
    assert text.index("al di là di ogni ragionevole dubbio") < text.index("\n\n2. Se la condanna riguarda più reati")


def test_the_commi_after_a_crossed_link_are_read(scraper):
    text = scraper.estrai_testo(page(ART_420))
    assert text.startswith("Art. 420\n(Costituzione delle parti)\n\n1. L'udienza si svolge in camera di consiglio")
    assert "\n\n4. Il verbale dell'udienza preliminare" in text and "AGGIORNAMENTO" not in text


def test_the_end_of_a_code_s_article_is_read(scraper):
    text = scraper.estrai_testo(page(ART_452))
    assert "152,)) o comunque sulle strade di accesso" in text
    assert text.endswith("la disponibilità e ne ordina la confisca.")


def test_the_links_come_with_the_text(scraper):
    result = scraper.estrai_testo(page(ART_533), get_link_dict=True)
    assert result["testo"] == scraper.estrai_testo(page(ART_533)) and isinstance(result["link"], dict)


def test_a_missing_rubrica_takes_the_heading_s_place(scraper):
    """Owner, 23 December 2026: the rubriche the text lacked are added too."""
    text = scraper.estrai_testo(page(ART_280))
    assert text.startswith("Art. 280\n(Condizioni di applicabilità delle misure coercitive).\n\n1. Salvo quanto disposto")
    first = scraper._extract(page(ART_280))
    assert text.split("\n\n", 1)[1] == first.split("\n\n", 1)[1]  # the commi, to the character


@pytest.mark.parametrize("block,line", [
    ("\n( ((Effetti del silenzio)) tra amministrazioni pubbliche). \n \n", "( ((Effetti del silenzio)) tra amministrazioni pubbliche)."),
    ("(( (Conversione del ricorso in appello). )) \n\n ((", "(( (Conversione del ricorso in appello). ))\n\n(("),
    ("(( (Sentenze irrevocabili). \n", "(( (Sentenze irrevocabili)."),
])
def test_a_rubrica_is_one_line_and_leaves_the_commi_their_brackets(scraper, block, line):
    assert scraper._rubrica_line(block) == line


def test_a_text_that_stays_incomplete_is_the_first_one(scraper, monkeypatch):
    """No half correction: a text that would still lack words is not a reason to move the anchors."""
    first = scraper._extract(page(ART_420))
    monkeypatch.setattr("visualex_api.services.normattiva_scraper.untangle_links", lambda html: html)
    assert scraper.estrai_testo(page(ART_420)) == first == "Art. 420\n(Costituzione delle parti)"


def test_a_heading_of_two_lines_keeps_its_space(scraper):
    """Every article of d.P.R. 309/1990 names its source act in the heading, with a link that crosses it:
    art. 73 was its heading alone."""
    html = ('<html><body><div class="bodyTesto"><a href="/x"><h2 class="article-num-akn">Art. 5</h2>\n<div class="article-heading-akn">'
            ' (Legge 22 dicembre 1975, n. 685</a>, art. 3) <br>\n Controllo e vigilanza</div>\n<div class="art-commi-div-akn">'
            '<div class="art-comma-div-akn">1. Testo.</div></div></div></body></html>')
    assert scraper._extract(html).endswith("Controllo e vigilanza")
    assert scraper.estrai_testo(html) == "Art. 5\n(Legge 22 dicembre 1975, n. 685, art. 3) Controllo e vigilanza\n\n1. Testo."


def test_two_commi_of_one_block_stand_apart(scraper):
    html = ('<html><body><div class="bodyTesto"><h2 class="article-num-akn">Art. 7</h2><div class="article-heading-akn">(Oggetto)</div>'
            '<div class="article-pre-comma-text-akn">((1. Uno, legge n. 3. )) <br>\n((1-bis. Due.))</div>'
            '<div class="art-comma-div-akn">2. Tre.</div></div></body></html>')
    assert scraper.estrai_testo(html) == "Art. 7\n(Oggetto)\n\n((1. Uno, legge n. 3. ))\n\n((1-bis. Due.))\n\n2. Tre."


def test_a_break_of_the_source_is_no_printed_line(scraper):
    html = ('<html><body><div class="bodyTesto"><h2 class="article-num-akn">Art. 7</h2><div class="article-pre-comma-text-akn">'
            '(Modifiche alla legge n.\n231. Altre norme)</div><div class="art-comma-div-akn">1. Uno.</div></div></body></html>')
    assert scraper.estrai_testo(html) == "Art. 7\n(Modifiche alla legge n. 231. Altre norme)\n\n1. Uno."


BEFORE = '<div class="article-pre-comma-text-akn">1. Uno.</div>'


@pytest.mark.parametrize("inner,text", [
    # one lost block can be read, the other cannot: nothing moves
    (BEFORE + '<div class="art-comma-div-akn">2. Due.</div><div class="a-block-of-tomorrow">3. Tre.</div>', "Art. 7\n\n2. Due."),
    # commi inside the block: read before the others they would come twice
    ('<div class="article-pre-comma-text-akn">1. Uno.<div class="art-comma-div-akn">2. Due.</div></div>', "Art. 7\n\n2. Due."),
    # the block between two commi: read first it would stand out of its place
    ('<div class="art-comma-div-akn">2. Due.</div>' + BEFORE + '<div class="art-comma-div-akn">3. Tre.</div>',
     "Art. 7\n\n2. Due.\n\n3. Tre."),
])
def test_a_shape_the_second_reading_cannot_place_is_left_and_said(scraper, inner, text):
    html = f'<html><body><div class="bodyTesto"><h2 class="article-num-akn">Art. 7</h2>{inner}</div></body></html>'
    assert scraper.estrai_testo(html) == text
    assert missing_text(html, text) == "testo"


def test_a_failing_second_reading_leaves_the_first(scraper, monkeypatch):
    def boom(html):
        raise RuntimeError("boom")
    monkeypatch.setattr("visualex_api.services.normattiva_scraper.untangle_links", boom)
    assert scraper.estrai_testo(page(ART_420)) == "Art. 420\n(Costituzione delle parti)"


class TestUntangleLinks:
    def test_a_link_that_crosses_a_block_goes_and_the_words_stay(self):
        html = '<div class="bodyTesto"><a href="/x"><h2>Art. 1</h2><div>(Uno</a> due)</div></div>'
        assert untangle_links(html) == '<div class="bodyTesto"><h2>Art. 1</h2><div>(Uno due)</div></div>'

    def test_a_well_formed_link_stays(self):
        html = '<div class="bodyTesto"><a href="/x">art. <span>2</span></a> <div>testo</div></div>'
        assert untangle_links(html) == html

    def test_a_page_with_no_body_stays(self):
        assert untangle_links("<a><div></a></div>") == "<a><div></a></div>"
