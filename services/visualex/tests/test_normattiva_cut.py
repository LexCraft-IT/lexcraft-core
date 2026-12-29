"""A page cut before its article's box gives the box the whole page gives, or is not cut (G-894).

`article_text` is the space every stored note is anchored in (root CLAUDE.md, rule 23), so what is
compared is the box itself, element by element and string by string, and then every text read from it.
The pages are the captures in `fixtures/normattiva/`; most are trimmed, so an index is put before them.
"""
import random

import pytest
from bs4 import BeautifulSoup
from structlog.testing import capture_logs

from tests.validity_pages import page
from visualex_api.services import normattiva_cut, normattiva_scraper
from visualex_api.services.normattiva_cut import MIN_HEAD, article_soup
from visualex_api.services.normattiva_scraper import NormattivaScraper

WHOLE_PAGES = ["akn_comma_div.html", "akn_just_text.html", "attachment.html", "fallback.html", "abrogato.html"]
BODIES = [
    "art533_cpp_first_comma_before_commi_trimmed.html", "art420_cpp_link_across_rubrica_trimmed.html",
    "art452quaterdecies_cp_link_across_insertion_trimmed.html", "art280_cpp_rubrica_before_commi_trimmed.html",
    "cp_524_abrogato_malformed_trimmed.html", "cp_544_abrogato_trimmed.html", "art2043_cc_fragment.html",
    "dlgs23_2015_art3_update_notes_trimmed.html", "l296_2006_art1_part_701-800_trimmed.html",
]
#: The index of an act, as its page writes it before the article.
INDEX = '<li><a class="numero_articolo" href="#" onclick="return showArticle(\'/atto/x?a=1&amp;b=2\')"> art. 1</a><br></li>\r\n' * 200


def framed(body, before=""):
    return (f'<!DOCTYPE html><html><head><title>Atto</title><script>if (a < b) go("x");</script></head><body><div><ul>{INDEX}</ul>'
            f'{before}{body}</div></body></html>')


def box(inner):
    return f'<div class="bodyTesto"><h2 class="article-num-akn">Art. 7</h2><div class="art-comma-div-akn">{inner}</div></div>'


def nodes(soup):
    body = soup.find("div", class_="bodyTesto")
    return [(type(n).__name__, n.name, getattr(n, "attrs", None) if n.name else str(n), len(list(n.parents)) - len(list(body.parents)))
            for n in body.descendants]


def outcome(read, *args):
    try:
        return read(*args)
    except Exception as exc:  # noqa: BLE001 - an error is an outcome too
        return type(exc).__name__, str(exc), getattr(exc, "html_snippet", None)


def every_text(html):
    reader = NormattivaScraper()
    return [outcome(reader._extract, html, links, before) for links in (False, True) for before in (False, True)] + [
        outcome(reader.estrai_testo, html), outcome(reader.estrai_testo, html, None, True)]


def assert_same(html, monkeypatch):
    """Every text of `html` is the whole page's; so is the box, when the page was cut."""
    soup = article_soup(html)
    if soup is not None:
        assert nodes(soup) == nodes(BeautifulSoup(html, "html.parser"))
    cut = every_text(html)
    with monkeypatch.context() as patch:
        patch.setattr(normattiva_scraper, "article_soup", lambda _page: None)
        assert cut == every_text(html)
    return soup is not None


class TestTheSameText:
    @pytest.mark.parametrize("name", WHOLE_PAGES)
    def test_a_saved_page(self, name, monkeypatch):
        assert_same(page(name), monkeypatch)

    @pytest.mark.parametrize("name", BODIES)
    def test_an_article_after_an_index(self, name, monkeypatch):
        html = page(name)
        assert_same(framed(html[html.index("<div class=\"bodyTesto"):]), monkeypatch)

    @pytest.mark.parametrize("name", ["akn_comma_div.html", "attachment.html"])
    def test_a_real_page_with_its_index_is_cut(self, name):
        """The reason for the module: if the portal's pages stop fitting the grammar, this says so."""
        assert article_soup(page(name)) is not None

    def test_damaged_pages(self, monkeypatch):
        bits = ["</a>", "<a>", "</div>", "<div>", "</span>", "</p>", "<br/>", "</br>", "&nbsp;", "&#", "&#12a;", "&", "<", ">", '"',
                "'", "<!--", "-->", "-- >", "--!>", "<pre>", "</pre>", "<title>", "<script>", "</script>", "<template>",
                "<textarea>", "<![CDATA[x]]>", "</ x>", "<div class='bodyTesto'>", "<div class=bodyTesto>", "\n \n", "\u00a0"]
        rnd = random.Random(894)
        monkeypatch.setattr(normattiva_cut, "MIN_HEAD", 0)
        source = page("art2043_cc_fragment.html")
        cuts = 0
        for _ in range(400):
            html = source
            for _ in range(rnd.randint(1, 3)):
                at = rnd.randrange(len(html))
                html = html[:at] + (rnd.choice(bits) + html[at:] if rnd.random() < .7 else html[at + rnd.randint(1, 20):])
            cuts += assert_same(html, monkeypatch)
        assert 50 < cuts < 350


class TestDoubt:
    """Pages where the box alone would be read otherwise, or could be: the whole page is parsed."""

    @pytest.mark.parametrize("before", [
        "<!-- ", "<!-- a -- > b -->", "<!-- a --!> b -->", "<!-->", "<script>", "<script>x</b></script>", "<SCRIPT>", "<style>",
        "<title>a<b</title>", "<textarea>", "<pre>", "<template>", "<ruby><rt>", "<iframe>", "<noscript>",
        "<a title='", '<a title="x>', "<a href=x>", "<a title='<div>'>", "<a", "</a b>", "</ a>", "<!x>", "<![CDATA[x]]>", "a < b",
        "&#", "&# x", "&#x", "&#12a;", "<div class=bodyTesto></div>", '<div class="&#98;odyTesto">Altro</div>',
        '<div class="bodyTesto">Altro</div>', """<div class="x' bodyTesto">Altro</div>""", """<div class='x" bodyTesto'>Altro</div>""",
        "<rp>", "<xmp>", "<noembed>", "<noframes>", "<!--><pre> -->", "<script><!-- </script>", "<ſ>", "<\u212a>", "<plaintext>", "<title>&#1a</title>",
        "<div class='&#98;odyTesto'>Altro</div>",
        "&#" + "1" * 5000 + ";", '<a title="&#' + "1" * 5000 + ';">x</a>',
    ])
    def test_markup_before_the_box(self, before, monkeypatch):
        html = framed(box("1. Testo.  \n <b>a</b> &# b"), before)
        assert article_soup(html) is None
        assert_same(html, monkeypatch)

    @pytest.mark.parametrize("inner", ["1. Uno.</ul> Due.", "1. Uno.</body> Due.", "1. Uno. </br> \n Due.", "1. Uno.</p> Due."])
    def test_a_closing_tag_nothing_in_the_box_opened(self, inner, monkeypatch):
        html = framed(box(inner), "<p>")
        assert article_soup(html) is None
        assert_same(html, monkeypatch)

    def test_an_insertion_opened_around_the_box(self, monkeypatch):
        """The extractor of the codes' format leaves out a block with an `ins-akn` above it, the box's own included."""
        html = framed('<div class="bodyTesto"><span class="attachment-just-text">Art. 1</span>'
                      '<div class="ins-akn">((ABROGATO))</div></div></div>', '<div class="ins-akn">')
        assert article_soup(html) is None
        assert NormattivaScraper()._extract(html) == "Art. 1"
        assert_same(html, monkeypatch)

    def test_an_outer_link_closed_in_the_box_ends_it(self, monkeypatch):
        """What the cut would get wrong if it did not look: the whole page loses «Due», the box alone keeps it."""
        html = framed(box("1. Uno.</a> Due."), "<a href='x'>")
        assert "Due" not in NormattivaScraper()._extract(html)
        assert_same(html, monkeypatch)

    @pytest.mark.parametrize("opening", ['<div class="bodytesto">', '<div class="bodyTesto-x">', """<div data-x="class='bodyTesto'">"""])
    @pytest.mark.parametrize("inside", ["<a></p>", "<pre>"])
    def test_an_opening_that_is_not_the_box(self, opening, inside, monkeypatch):
        html = framed(f"{opening}{inside}<div class=bodyTesto>Uno</a>  \n <b>x</b> Due</div></div>", "<p>")
        assert article_soup(html) is None
        assert_same(html, monkeypatch)

    def test_a_second_box_after_the_first(self):
        assert article_soup(framed(box("1. Uno.") + box("2. Due."))) is None

    def test_no_box(self):
        assert article_soup(framed("<div>niente</div>")) is None

    def test_a_small_page_is_not_cut(self):
        html = page("art2043_cc_fragment.html")
        assert html.index("bodyTesto") < MIN_HEAD and article_soup(html) is None

    def test_a_box_near_the_start_of_a_large_page_is_not_cut(self):
        html = '<div class="bodyTesto">1. Uno.</div>' + INDEX
        assert len(html) > MIN_HEAD and article_soup(html) is None

    def test_a_cut_that_fails_costs_no_text(self, monkeypatch):
        html = framed(box("1. Uno."))
        expected = NormattivaScraper()._extract(html)

        def broken(_page):
            raise RuntimeError("cut")
        monkeypatch.setattr(normattiva_scraper, "article_soup", broken)
        assert NormattivaScraper()._extract(html) == expected == "Art. 7\n\n1. Uno."


class TestTheLog:
    """If the portal changes its template the saving goes and no text does: the log is the only sign."""

    @pytest.mark.parametrize("html, reason", [
        (framed("<div>niente</div>"), "no_box"),
        (framed(box("1. Uno.") + box("2. Due.")), "two_boxes"),
        (framed(box("1. Uno."), "<a href=x>"), "head"),
        (framed(box("1. Uno.</ul> Due.")), "closing_tag"),
        (framed('<div class="bodytesto"><div class=bodyTesto>Uno</div></div>'), "not_the_box"),
    ])
    def test_a_large_page_not_cut_says_why_and_nothing_else(self, html, reason):
        with capture_logs() as logs:
            assert article_soup(html) is None
        assert logs == [{"event": "Large page not cut, parsed whole", "log_level": "warning", "reason": reason}]

    @pytest.mark.parametrize("html", [framed(box("1. Uno.")), page("art2043_cc_fragment.html"), "<p>niente</p>"])
    def test_a_cut_page_and_a_small_one_say_nothing(self, html):
        with capture_logs() as logs:
            article_soup(html)
        assert logs == []


def test_the_grammar_gives_nothing_back():
    """`re` holds the interpreter's lock: on a hostile page the match must stop, not try again."""
    import time
    for piece in ("<a ", "<!-- - ", "<a b='", "<script>< ", "&#1", "<a b = ", "<", "<title>a"):
        html = piece * 150_000 + '<div class="bodyTesto">x</div>'
        start = time.process_time()
        article_soup(html)
        assert time.process_time() - start < 3, piece


def test_broken_nesting_after_the_box_stays_linear():
    """Every closing tag nothing opened used to walk the whole stack: 119 s for 280 KB."""
    import time
    html = framed(box("1. Uno.")) + "<b>" * 20_000 + "</x>" * 20_000
    start = time.process_time()
    article_soup(html)
    assert time.process_time() - start < 5
