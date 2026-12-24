"""An article served without some of its words says so (December 2026: art. 533 c.p.p. without its
first comma, art. 420 as its rubrica alone, and nothing in the answer to tell).

The texts called «lost» here are what the reader served then, written out, so these tests hold
whatever the extractor does today. The pages are the captures in `fixtures/normattiva/`.
"""
import pytest

from visualex_api.services.normattiva_completeness import missing_text
from visualex_api.services.normattiva_scraper import NormattivaScraper
from tests.test_validity_wire import (  # noqa: F401 - fixtures
    ARTICLE_ENDPOINTS, ask, brocardi, no_network, controller, normattiva_serving, requested, URN,
)
from tests.validity_pages import page

ART_533 = page("art533_cpp_first_comma_before_commi_trimmed.html")
ART_420 = page("art420_cpp_link_across_rubrica_trimmed.html")
ART_280 = page("art280_cpp_rubrica_before_commi_trimmed.html")
LOST_420 = "Art. 420\n(Costituzione delle parti)"


def whole(html):
    """Everything the body prints, by a parser-free reading: a text that lacks nothing."""
    import re
    from html import unescape
    return unescape(re.sub(r"<[^>]+>", "", html))


def body(inner):
    return f'<html><body><div class="bodyTesto"><h2 class="article-num-akn">Art. 7</h2>{inner}</div></body></html>'


class TestRealPages:
    def test_a_comma_before_the_commi_is_missed(self):
        text = whole(ART_533)
        lost = text[:text.index("((")] + text[text.index("))") + 2:]
        assert "al di là di ogni ragionevole dubbio" in text and "ragionevole" not in lost
        assert missing_text(ART_533, lost) == "testo"

    def test_a_body_cut_by_a_misplaced_link_is_missed(self):
        assert missing_text(ART_420, LOST_420) == "testo"

    def test_the_end_of_an_article_is_missed(self):
        html = page("art452quaterdecies_cp_link_across_insertion_trimmed.html")
        text = whole(html)
        assert missing_text(html, text[:text.index("o comunque sulle strade")]) == "testo"

    def test_the_rubrica_alone_is_said_apart(self):
        text = whole(ART_280)
        assert missing_text(ART_280, text.replace("(Condizioni di applicabilità delle misure coercitive).", "")) == "rubrica"

    @pytest.mark.parametrize("html", [ART_533, ART_420, ART_280])
    def test_a_whole_text_lacks_nothing(self, html):
        assert missing_text(html, whole(html)) is None


class TestNoFalseAlarm:
    @pytest.mark.parametrize("name", [
        "akn_comma_div.html", "akn_just_text.html", "abrogato.html", "attachment.html", "fallback.html",
        "cp_524_abrogato_malformed_trimmed.html", "cp_544_abrogato_trimmed.html", "art2043_cc_fragment.html",
        "art155ter_cc_in_force_abrogated_plain_notice_trimmed.html", "dlgs23_2015_art3_update_notes_trimmed.html",
        "art183bis_cpc_in_force_abrogated_with_notes_trimmed.html", "l296_2006_art1_part_701-800_trimmed.html",
        "dlgs163_2006_art1_provvedimento_abrogato_trimmed.html", "dpr131_1986_art3_fragment_abrogato_2027.html",
    ])
    def test_the_frozen_pages_repealed_ones_included(self, name):
        """The extractor reads these whole, so nothing is said of them."""
        html = page(name)
        assert missing_text(html, NormattivaScraper().estrai_testo(html)) is None

    def test_what_is_not_the_article_is_not_missed(self):
        html = body('<div class="preamble-before-title-akn">Le Camere hanno approvato;</div>'
                    '<p class="formula-introduttiva">la seguente legge:</p>'
                    '<div class="art-comma-div-akn">1. Testo.</div><div class="note-akn">Note all\'art. 7</div>'
                    '<div class="art_aggiornamento-akn">AGGIORNAMENTO (3)</div>'
                    '<div class="conclusion-formula-akn">Il presente decreto</div>Dato a Roma, addì 7 maggio 2026'
                    '<div class="signature-first-akn">MATTARELLA</div>')
        assert missing_text(html, "Art. 7\n\n1. Testo.") is None

    def test_a_number_inside_a_line_is_a_citation_not_a_comma(self):
        """Art. 1 l. 60/2023: the rubrica cites «416-bis.» and links the «1» after it."""
        html = body('<div class="article-pre-comma-text-akn"><br>Delitti di cui all\'articolo 416-bis.<a href="/x">1, primo '
                    'comma</a> <br></div><div class="art-comma-div-akn">1. Testo.</div>')
        assert missing_text(html, "Art. 7\n\n1. Testo.") == "rubrica"

    def test_a_repealed_first_comma_is_a_comma(self):
        """Art. 26 l. 241/1990: the text began at «2.», with no word on the first."""
        html = body('<div class="article-pre-comma-text-akn"><br> 1.<div class="ins-akn">((COMMA ABROGATO DAL D.LGS. 33))</div>'
                    '</div><div class="art-comma-div-akn">2. Testo.</div>')
        assert missing_text(html, "Art. 7\n\n2. Testo.") == "testo"

    def test_a_rubrica_the_first_comma_repeats_is_missed_all_the_same(self):
        """Art. 9 d.P.R. 115/2002: «È dovuto il contributo unificato» was taken for the rubrica."""
        html = body('<div class="article-pre-comma-text-akn">(Contributo unificato)</div>'
                    '<div class="art-comma-div-akn">1. È dovuto il contributo unificato di iscrizione.</div>')
        assert missing_text(html, "Art. 7\n\n1. È dovuto il contributo unificato di iscrizione.") == "rubrica"
        assert missing_text(html, "Art. 7\n(Contributo unificato)\n\n1. È dovuto il contributo unificato di iscrizione.") is None

    def test_brackets_alone_are_not_text(self):
        html = body('<div class="article-pre-comma-text-akn"><br> ((</div><div class="art-comma-div-akn">1. Testo.</div>')
        assert missing_text(html, "Art. 7\n\n1. Testo.") is None

    def test_a_page_with_no_body_cannot_say(self):
        assert missing_text("<html></html>", "Art. 7") is None


    def test_an_early_closing_tag_hides_nothing(self):
        """With the page's bar after the article, an `</div>` too many does not end it."""
        html = ('<div class="bodyTesto"><div class="art-comma-div-akn">1. Testo.</div></div>'
                '<div class="art-comma-div-akn">2. Secondo.</div></div>'
                '<div class="d-flex justify-content-between px-5 my-2">articolo successivo</div>')
        assert missing_text(html, "1. Testo.") == "testo"
        assert missing_text(html, "1. Testo.\n\n2. Secondo.") is None

    def test_the_commi_are_looked_for_in_order(self):
        html = body('<div class="art-comma-div-akn">1. Uno.</div><div class="art-comma-div-akn">2. Due.</div>')
        assert missing_text(html, "Art. 7\n\n2. Due.\n\n1. Uno.") == "testo"

    @pytest.mark.parametrize("first", ["1. Primo.", "[1. Primo.]", "1 bis. Primo.", "((1.)) Primo.", "(( 1-bis. Primo. ))"])
    def test_a_first_comma_however_numbered(self, first):
        html = body(f'<div class="article-pre-comma-text-akn"><br>{first}</div><div class="art-comma-div-akn">2. Due.</div>')
        assert missing_text(html, "Art. 7\n\n2. Due.") == "testo"

    def test_a_first_comma_without_a_number_under_a_heading(self):
        html = body('<div class="article-heading-akn">(Oggetto)</div><div class="article-pre-comma-text-akn">Primo comma.</div>'
                    '<div class="art-comma-div-akn">2. Due.</div>')
        assert missing_text(html, "Art. 7\n(Oggetto)\n\n2. Due.") == "testo"

    @pytest.mark.parametrize("before,lost", [
        ("(Modifiche al decreto legislativo n.<br>231.)", "rubrica"),  # a number that closes a citation
        ("(Competenza della Regione (legge 3 febbraio 1974, n. 64, art.<br>25)", "rubrica"),
        ("<br> ((275)) ", None),                                       # a note's mark, art. 242 c.p.p.
    ])
    def test_a_number_that_is_no_comma(self, before, lost):
        html = body(f'<div class="article-pre-comma-text-akn">{before}</div><div class="art-comma-div-akn">1. Uno.</div>')
        assert missing_text(html, "Art. 7\n\n1. Uno.") == lost

    def test_what_is_signed_under_the_date_is_not_the_article(self):
        html = body('<div class="art-comma-div-akn">1. Uno.</div>Dato a Roma, addì 7 maggio 2026<br>MATTARELLA')
        assert missing_text(html, "Art. 7\n\n1. Uno.") is None

    def test_an_address_in_rome_closes_nothing(self):
        html = body('<div class="art-comma-div-akn">1. Le sedi sono:</div><p>Roma, via Po;</p><p>Milano, via Verdi.</p>')
        assert missing_text(html, "Art. 7\n\n1. Le sedi sono:") == "testo"

    def test_a_hostile_page_costs_nothing(self):
        import time
        start = time.perf_counter()
        missing_text('<div class="bodyTesto">' + "<div " * 200_000, "Art. 7")
        assert time.perf_counter() - start < 5


#: A block no extractor knows, whatever it learns later: this page's text always lacks words.
UNKNOWN = body('<div class="art-comma-div-akn">1. Uno.</div><div class="a-block-of-tomorrow">2. Due.</div>')
LOST = "Art. 7\n\n1. Uno."


class TestOnTheWire:
    def serving(self, html, text):
        scraper = normattiva_serving(html)
        scraper.selectors = NormattivaScraper().selectors  # the page is asked for its own text too
        scraper.get_document.return_value = (text, URN)
        return scraper

    @pytest.mark.parametrize("endpoint", ARTICLE_ENDPOINTS)
    async def test_an_incomplete_text_is_partial_and_untouched(self, controller, brocardi, endpoint):
        [result] = await ask(controller, endpoint, requested(article="7"), scraper=self.serving(UNKNOWN, LOST))
        assert result["article_text"] == LOST
        assert (result["testo_mancante"], result["testo_parziale"]) == ("testo", True)

    @pytest.mark.parametrize("endpoint", ARTICLE_ENDPOINTS)
    async def test_a_missing_rubrica_is_said_but_is_not_a_partial_text(self, controller, brocardi, endpoint):
        text = whole(ART_280).replace("(Condizioni di applicabilità delle misure coercitive).", "")
        scraper = self.serving(ART_280, text)
        scraper.estrai_testo = lambda raw: text
        [result] = await ask(controller, endpoint, requested(article="280"), scraper=scraper)
        assert (result["testo_mancante"], result["testo_parziale"]) == ("rubrica", False)

    @pytest.mark.parametrize("endpoint", ARTICLE_ENDPOINTS)
    async def test_a_whole_text_carries_no_field(self, controller, brocardi, endpoint):
        [result] = await ask(controller, endpoint, requested(article="420"), scraper=self.serving(ART_420, whole(ART_420)))
        assert "testo_mancante" not in result and result["testo_parziale"] is False

    async def test_a_page_written_again_is_not_a_missing_text(self, controller, brocardi):
        """The text is kept in memory a day, its page can be replaced meanwhile (the codes' nightly
        copy): the older text differs from the page, it lacks nothing; and no wrong answer is kept."""
        newer = body('<div class="art-comma-div-akn">1. Due anni.</div>')
        for text in ("Art. 7\n\n1. Un anno.", "Art. 7\n\n1. Due anni."):
            [result] = await ask(controller, "/fetch_article_text", requested(article="7"), scraper=self.serving(newer, text))
            assert "testo_mancante" not in result and result["testo_parziale"] is False
