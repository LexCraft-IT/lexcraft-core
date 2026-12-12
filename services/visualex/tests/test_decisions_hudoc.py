"""The ECtHR reader (design 2026-12-12-ecthr-reader): the search, the text, the lookup, the resolver.

The bodies and the search rows are synthetic, written for these tests in the shapes of the source
(no text of the Court). Real judgments are read by the `_local` freeze test, outside the repository.
"""
import asyncio
import json
from datetime import date
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest

from tests.test_decisions_curia import MemoryCache
from visualex_api.services.decisions import hudoc
from visualex_api.services.decisions.hudoc import (
    HudocReader,
    Judgment,
    SourceRefused,
    Version,
    blocks_from_paragraphs,
    case_name,
    delivered_in,
    find_query,
    formation,
    italian_name,
    judgments_from_results,
    paragraphs_of,
    text_from_body,
)
from visualex_api.services.decisions.model import Decision, Identity, InvalidReference, Reference, parse_reference
from visualex_api.services.decisions.resolver import Resolver, SourceUnavailable
from visualex_api.services.http_client import HttpResult
from visualex_api.tools.exceptions import DocumentNotFoundError, NetworkError

FIX = Path(__file__).parent / "fixtures" / "decisions"
FR = (FIX / "hudoc_synthetic_fr.html").read_text(encoding="utf-8")
EN = (FIX / "hudoc_synthetic_en.html").read_text(encoding="utf-8")
TODAY = date(2026, 12, 12)


def _row(itemid, doctype, appno="12345/20", day="2099-02-03", placeholder="False", branch="CHAMBER",
         docname=None, ecli="ECLI:CE:ECHR:2099:0203JUD001234520", respondent="ITA"):
    name = docname or ("CASE OF ALFA AND OTHERS v. ITALY" if doctype == "HEJUD" else "AFFAIRE ALFA ET AUTRES c. ITALIE")
    return {"columns": {"itemid": itemid, "doctype": doctype, "appno": appno, "kpdate": f"{day}T00:00:00",
                        "isplaceholder": placeholder, "doctypebranch": branch, "docname": name,
                        "ecli": ecli, "respondent": respondent}}


def _payload(*rows, count=None):
    return {"resultcount": len(rows) if count is None else count, "results": list(rows)}


# --- the search ------------------------------------------------------------------------------

def test_the_query_holds_the_application_and_the_two_official_languages_only():
    query = find_query(43517, 2009)
    assert 'appno:"43517/09"' in query and 'documentcollectionid2:"JUDGMENTS"' in query
    assert '(languageisocode:"ENG") OR (languageisocode:"FRE")' in query
    assert find_query(7367, 1976).count('"7367/76"') == 1 and 'appno:"23/21"' in find_query(23, 2021)


def test_an_application_year_is_read_from_its_two_digits():
    assert [hudoc.expand_application_year(yy) for yy in (55, 76, 99, 0, 9, 26, 54)] == [
        1955, 1976, 1999, 2000, 2009, 2026, 2054]
    assert hudoc.application_label(43517, 2009) == "43517/09" and hudoc.application_label(1, 2000) == "1/00"


def test_a_judgment_is_one_group_of_language_versions():
    [judgment] = judgments_from_results(_payload(
        _row("001-200", "HFJUD", "12345/20;12346/20;23/21"),
        _row("001-250", "HEJUD", "12345/20;12346/20;23/21", placeholder="True")), 12345, 2020)
    assert (judgment.numero, judgment.anno, judgment.data) == (12345, 2020, "2099-02-03")
    assert judgment.identity() == Identity("corte_edu", 12345, 2020, data="2099-02-03")
    assert judgment.identity().key() == "corte_edu:12345:2020:2099-02-03"
    assert judgment.ricorsi == ("12345/20", "12346/20", "23/21") and judgment.stati == ("ITA",)
    assert [(v.itemid, v.lingua, v.placeholder) for v in judgment.versioni] == [
        ("001-200", "fr", False), ("001-250", "en", True)]
    assert [v.itemid for v in judgment.readable()] == ["001-200"]


def test_a_joined_application_finds_the_judgment_under_the_first_one():
    [judgment] = judgments_from_results(_payload(_row("001-200", "HFJUD", "12345/20;12346/20;23/21")), 23, 2021)
    assert (judgment.numero, judgment.anno) == (12345, 2020)


def test_the_first_application_is_the_one_the_ecli_names():
    [judgment] = judgments_from_results(_payload(
        _row("001-200", "HFJUD", "12346/20;12345/20", ecli="ECLI:CE:ECHR:2099:0203JUD001234520")), 12346, 2020)
    assert (judgment.numero, judgment.ricorsi) == (12345, ("12345/20", "12346/20"))
    # an ECLI that names an application the row does not list is not trusted
    [judgment] = judgments_from_results(_payload(
        _row("001-200", "HFJUD", "12346/20;12345/20", ecli="ECLI:CE:ECHR:2099:0203JUD000000120")), 12346, 2020)
    assert judgment.numero == 12346


def test_the_loose_match_of_the_search_is_not_a_judgment_of_the_application():
    # «345/20» also answers «12345/20»: only the exact number counts
    assert judgments_from_results(_payload(_row("001-200", "HFJUD", "12345/20")), 345, 2020) == []
    assert judgments_from_results(_payload(_row("001-200", "HFJUD", "12345/20")), 12345, 1920) == []


@pytest.mark.parametrize("doctype", ["HJUDITA", "HJUDGER", "HEDEC", "HFDEC", "HFCOM", "HERES54", "CLIN", "", None])
def test_a_translation_or_another_kind_of_document_is_never_read(doctype):
    rows = _payload(_row("001-300", doctype), _row("001-200", "HFJUD"))
    [judgment] = judgments_from_results(rows, 12345, 2020)
    assert [v.itemid for v in judgment.versioni] == ["001-200"]
    assert judgments_from_results(_payload(_row("001-300", doctype)), 12345, 2020) == []


def test_two_judgments_of_one_application_are_told_apart_by_their_day():
    chamber = [_row("001-100", "HFJUD", day="2098-11-03", ecli="ECLI:CE:ECHR:2098:1103JUD001234520"),
               _row("001-101", "HEJUD", day="2098-11-03", ecli="ECLI:CE:ECHR:2098:1103JUD001234520")]
    grand = [_row("001-401", "HFJUD", branch="GRANDCHAMBER"), _row("001-400", "HEJUD", branch="GRANDCHAMBER")]
    first, second = judgments_from_results(_payload(*grand, *chamber), 12345, 2020)
    assert (first.data, first.formazione) == ("2098-11-03", "CHAMBER")
    assert (second.data, second.formazione) == ("2099-02-03", "GRANDCHAMBER")
    assert first.identity().key() != second.identity().key()
    # the version first published, whatever the order of the rows
    assert [v.itemid for v in second.readable()] == ["001-400", "001-401"]


@pytest.mark.parametrize("payload", [
    None, [], {}, {"results": []}, {"resultcount": "2", "results": []}, {"resultcount": True, "results": []},
    {"resultcount": 1, "results": ["x"]}, {"resultcount": 1, "results": [{"columns": None}]}])
def test_an_answer_the_reader_cannot_read_is_an_error_never_none_found(payload):
    with pytest.raises(ValueError):
        judgments_from_results(payload, 12345, 2020)


def test_an_answer_that_holds_more_rows_than_it_gave_is_an_error():
    with pytest.raises(ValueError):
        judgments_from_results(_payload(_row("001-200", "HFJUD"), count=51), 12345, 2020)


@pytest.mark.parametrize("change", [{"itemid": "002-7400"}, {"itemid": None}, {"kpdate": ""}, {"kpdate": "03/02/2099"}])
def test_a_judgment_without_a_readable_identifier_or_day_is_an_error(change):
    row = _row("001-200", "HFJUD")
    row["columns"].update(change)
    with pytest.raises(ValueError):
        judgments_from_results(_payload(row), 12345, 2020)


def test_a_judgment_travels_through_the_cache_unchanged():
    [judgment] = judgments_from_results(_payload(
        _row("001-200", "HFJUD", "12345/20;23/21"), _row("001-250", "HEJUD", "12345/20;23/21", placeholder="True")), 12345, 2020)
    assert Judgment.from_dict(json.loads(json.dumps(judgment.to_dict()))) == judgment


# --- the text --------------------------------------------------------------------------------

def test_the_old_layout_is_read_into_its_three_blocks():
    testo, _ = text_from_body(FR)
    assert testo["epigrafe"].startswith("DEUXIÈME SECTION\n\nAFFAIRE ALFA ET AUTRES c. ITALIE\n\n(Requêtes nos 12345/20, 12346/20 et 23/21)")
    assert testo["epigrafe"].endswith("Rend l’arrêt que voici, adopté à cette date\xa0:")
    assert testo["motivazione"].startswith("PROCÉDURE\n\n1.\xa0\xa0A l’origine")
    assert testo["motivazione"].endswith("4.\xa0\xa0La Cour d’essai conclut qu’il n’y a rien à conclure.")
    assert testo["dispositivo"].startswith("PAR CES MOTIFS, LA COUR, À L’UNANIMITÉ,\n\n1.\xa0\xa0Décide de joindre les requêtes\xa0;")
    assert testo["dispositivo"].endswith("[1].\xa0\xa0Une note d’essai.")


def test_the_script_the_site_appends_is_never_text():
    for markup in (FR, EN):
        whole = "".join(text_from_body(markup)[0].values())
        assert "__CF" not in whole and "function" not in whole and "font-size" not in whole
        assert "commentaire" not in whole


def _hidden(address: str, key: int = 0x5A) -> str:
    return bytes([key] + [byte ^ key for byte in address.encode("utf-8")]).hex()


def test_an_address_the_delivery_network_hid_is_read_back_never_its_placeholder():
    markup = ('<p>JUDGMENT</p><p>Write to <a href="/cdn-cgi/l/email-protection" class="__cf_email__" '
              f'data-cfemail="{_hidden("cancelleria@example.org")}">[email&#160;protected]</a>, please.</p>')
    testo, _ = text_from_body(markup)
    assert testo == {"motivazione": "JUDGMENT\n\nWrite to cancelleria@example.org, please."}
    for broken in ("", "zz", "5a", _hidden("a\x00b")):
        with pytest.raises(ValueError):
            text_from_body(markup.replace(_hidden("cancelleria@example.org"), broken))


def test_a_line_break_makes_lines_and_a_line_feed_of_the_markup_is_a_space():
    testo, _ = text_from_body(FR)
    assert "Prima Giudice, présidente,\nSecondo Giudice,\nTerzo Giudice, juges,\net de Quarto Cancelliere, greffier de section," in testo["epigrafe"]
    assert "n’est pas un texte de la Cour. Il a été écrit pour un test." in testo["epigrafe"]
    assert "Les faits de l’essai sont simples : rien ne s’est passé." in testo["motivazione"]


def test_the_sources_characters_stay():
    testo, _ = text_from_body(FR)
    # the no-break spaces inside a line, the non-breaking hyphen, superscripts as letters, the note's call
    assert "(«\xa0les requérants\xa0»)" in testo["motivazione"] and "§§ 10‑12" in testo["motivazione"]
    assert "(nos\xa012345/20" in testo["motivazione"] and "1er avril 2098" in testo["motivazione"]
    assert "convention d’essai[1], tel qu’interprété dans l’arrêt Gamma c. Italie (no 1/55" in testo["motivazione"]
    assert "Quarto Cancelliere\xa0Prima Giudice\nGreffier\xa0Présidente" in testo["dispositivo"]


def test_an_ordered_list_takes_the_number_the_browser_draws():
    testo, _ = text_from_body(FR)
    assert ("OPINION CONCORDANTE DU JUGE SECONDO\n\n1. Je souscris à la conclusion.\n\n2. Je m’écarte du raisonnement."
            "\n\nUne incise entre deux listes.\n\n3. Voilà pourquoi.") in testo["dispositivo"]
    testo, _ = text_from_body(EN)
    assert "THE LAW\n\nI. ALLEGED VIOLATION OF ARTICLE 99" in testo["motivazione"]
    assert "II. APPLICATION OF ARTICLE 98" in testo["motivazione"]
    assert testo["dispositivo"].startswith(
        "FOR THESE REASONS, THE COURT, UNANIMOUSLY,\n\n1. Declares the application admissible;\n\n2. Holds,\n\n"
        "a. that the respondent State is to pay the following amounts:\n\ni. EUR 1 (one euro), in respect of nothing;\n\n"
        "ii. EUR 2 (two euros), in respect of costs;\n\nb. that no interest is payable;\n\n7. Dismisses the remainder.\n\n"
        # an item with no words of its own: its number alone, as the browser draws it
        "8.\n\n9. A last item, after an empty one.")


def test_a_bullet_is_not_written_and_an_unknown_kind_of_list_is_numbered_in_figures():
    testo, _ = text_from_body(EN)
    assert testo["motivazione"].endswith(
        "a point of an unordered list;\n\n1. an item of a list of a kind no browser knows, numbered in figures.")


def test_list_numbers_in_letters_and_roman_numerals():
    assert [hudoc._list_label("1", n) for n in (1, 12, 0, -1, 4000)] == ["1.", "12.", "0.", "-1.", "4000."]
    assert [hudoc._list_label("a", n) for n in (1, 26, 27, 52)] == ["a.", "z.", "aa.", "az."]
    assert [hudoc._list_label("A", n) for n in (3, 28)] == ["C.", "AB."]
    assert [hudoc._list_label("i", n) for n in (4, 9, 14, 40, 3999)] == ["iv.", "ix.", "xiv.", "xl.", "mmmcmxcix."]
    assert hudoc._list_label("I", 19) == "XIX."
    # what a kind cannot write is written in figures, as a browser does
    assert [hudoc._list_label("a", 0), hudoc._list_label("I", 4000), hudoc._list_label("i", -2)] == ["0.", "4000.", "-2."]


def _flat(markup: str) -> list[str]:
    return [" / ".join(lines) for lines in paragraphs_of(markup)]


@pytest.mark.parametrize("markup,expected", [
    # the attributes as HTML reads them
    ('<ol start="3"><li>x</li><li>y</li></ol>', ["3. x", "4. y"]),
    ('<ol start=" +3abc"><li>x</li></ol>', ["3. x"]),
    ('<ol start="1_0"><li>x</li></ol>', ["1. x"]),
    ('<ol start="３"><li>x</li></ol>', ["1. x"]),
    ('<ol start="abc"><li>x</li></ol>', ["1. x"]),
    ('<ol start="0"><li>x</li><li>y</li></ol>', ["0. x", "1. y"]),
    ('<ol start="-1"><li>x</li></ol>', ["-1. x"]),
    ('<ol type="a" start="0"><li>x</li><li>y</li></ol>', ["0. x", "a. y"]),
    ('<ol type="x"><li>x</li></ol>', ["1. x"]),
    ('<ol type="I"><li>x</li><li value="9">y</li><li>z</li></ol>', ["I. x", "IX. y", "X. z"]),
    # an item's own kind, and a bullet asked for one item
    ('<ol><li type="a">x</li><li>y</li><li type="disc">z</li><li type="?">w</li></ol>', ["a. x", "2. y", "z", "4. w"]),
    ('<ul><li>x</li><li type="1">y</li></ul>', ["x", "2. y"]),
    # counting down
    ('<ol reversed><li>x</li><li>y</li><li>z</li></ol>', ["3. x", "2. y", "1. z"]),
    ('<ol reversed start="2"><li>x</li><li>y</li><li>z</li></ol>', ["2. x", "1. y", "0. z"]),
    ('<ol reversed><li>x<ol><li>in</li></ol></li><li>y</li></ol>', ["2. x", "1. in", "1. y"]),
    # an item of the list that is not its child is still its item
    ('<ol><div><li>a</li></div><li>b</li></ol>', ["1. a", "2. b"]),
    # a number with no words of its own stands alone: an empty item, an item that opens with a list
    ('<ol start="2"><li><span>&#xa0;</span></li></ol>', ["2."]),
    ('<ol start="3"><li><ol type="a"><li>x</li></ol></li><li>y</li></ol>', ["3.", "a. x", "4. y"]),
    ('<ol><li>x<ul><li>p</li></ul>tail</li></ol>', ["1. x", "p", "tail"]),
    ('<ol><li><p>one</p><p>two</p></li></ol>', ["1. one", "two"]),
    # words inside a list and outside its items are kept
    ('<ol>stray words<li>x</li>more</ol>', ["stray words", "1. x", "more"]),
    ('<li>alone</li>', ["alone"]),
])
def test_an_item_takes_the_number_a_browser_draws_for_it(markup, expected):
    assert _flat(markup) == expected


@pytest.mark.parametrize("markup,expected", [
    ("<div>before<hr>after</div>", ["before", "after"]),
    ("<p>one<br>two <br/> three</p>", ["one / two / three"]),
    ("<pre>first\nsecond  line\r\nthird</pre>", ["first / second line / third"]),
    ("<div>Text <figure>figure</figure> more</div>", ["Text", "figure", "more"]),
    ("<div>a <span>b <p>c</p> d</span> e</div>", ["a", "b", "c", "d", "e"]),
    ("<p>a<a href='#x'><span>b</span></a> <sup>c</sup></p>", ["ab c"]),
    ("<table><tr><td>bare cell</td><td><table><tr><td><p>inner</p></td></tr></table></td></tr></table>", ["bare cell", "inner"]),
    ("<h2>Heading</h2><blockquote>quoted<p>para</p></blockquote>", ["Heading", "quoted", "para"]),
    ("<p>kept</p><!-- not text --><style>p{}</style><script>x()</script><noscript>no</noscript><template>t</template>", ["kept"]),
    ("<p title='not text' data-x='nor this'>words</p>", ["words"]),
    ("<p>\u00a0 edge spaces \u00a0</p><p> \u00a0 </p>", ["edge spaces"]),
])
def test_what_is_a_paragraph_a_line_and_not_text(markup, expected):
    assert _flat(markup) == expected


def test_a_table_gives_its_cells_in_order_and_text_outside_a_paragraph_is_kept():
    from bs4 import BeautifulSoup
    walker = hudoc._Walker()
    walker.walk(BeautifulSoup(FR, "lxml").body)
    assert walker.stray == 1  # «Un mot hors de tout paragraphe.»: counted, so the log can say it
    testo, _ = text_from_body(FR)
    assert ("TABLEAU DES AFFAIRES\n\nNuméro de requête\n\nPrénom et nom du requérant,\n\net nationalité\n\n1.\n\n12345/20\n\n"
            "Primo ALFA\n\nItalienne\n\n2.\n\n12346/20\n\nSeconda BETA") in testo["dispositivo"]
    assert "3. Voilà pourquoi.\n\nUn mot hors de tout paragraphe.\n\nTABLEAU" in testo["dispositivo"]


def test_the_layout_since_2020_is_read_into_its_three_blocks():
    testo, paragraphs = text_from_body(EN)
    assert testo["epigrafe"].endswith("Delivers the following judgment, which was adopted on that date:")
    assert "Art 99 • Test obligations • A summary written for a test, not a text of the Court" in testo["epigrafe"]
    assert testo["motivazione"].startswith("INTRODUCTION\n\n1.\xa0\xa0This case concerns nothing at all.")
    assert testo["dispositivo"].endswith("pursuant to Rule\xa077 §§\xa02 and 3 of the Rules of Court.")
    assert ["Prima Giudice, President,", "Secondo Giudice, judges,"] in paragraphs


def test_a_judgment_without_its_headings_keeps_every_line():
    paragraphs = [["FIRST SECTION"], ["JUDGMENT"], ["One paragraph."], ["Another one."]]
    assert blocks_from_paragraphs(paragraphs) == {"motivazione": "FIRST SECTION\n\nJUDGMENT\n\nOne paragraph.\n\nAnother one."}
    paragraphs = [["Cover"], ["THE FACTS"], ["1. A fact."], ["FOR THESE REASONS, THE COURT"], ["Holds."]]
    assert blocks_from_paragraphs(paragraphs) == {
        "epigrafe": "Cover", "motivazione": "THE FACTS\n\n1. A fact.", "dispositivo": "FOR THESE REASONS, THE COURT\n\nHolds."}
    # words that open like the operative heading before the reasons begin are not it
    paragraphs = [["FOR THESE REASONS, a title"], ["PROCEDURE"], ["1. A step."]]
    assert blocks_from_paragraphs(paragraphs) == {"epigrafe": "FOR THESE REASONS, a title", "motivazione": "PROCEDURE\n\n1. A step."}


def test_the_covers_word_is_read_in_any_case():
    assert text_from_body("<p>Judgment</p><p>Words.</p>")[0] == {"motivazione": "Judgment\n\nWords."}
    assert text_from_body("<p>Arrêt (Satisfaction équitable)</p>")[0] == {"motivazione": "Arrêt (Satisfaction équitable)"}


@pytest.mark.parametrize("markup", [
    "", "<html><body><p>Service unavailable</p></body></html>",
    "<html><head><title>Just a moment...</title></head><body><div>Checking your browser</div><script>x()</script></body></html>",
    "<p>The judgment of the Court is not here</p>"])
def test_a_page_that_is_not_a_judgment_is_never_read_as_one(markup):
    with pytest.raises(ValueError):
        text_from_body(markup)


def test_the_projection_does_not_depend_on_where_the_blocks_are_cut():
    testo, paragraphs = text_from_body(FR)
    whole = {"motivazione": "\n\n".join("\n".join(p) for p in paragraphs)}
    strip = " \t\n\r\f\v"
    joined = lambda t: "".join((t.get(k) or "").strip(strip) for k in ("epigrafe", "motivazione", "dispositivo")).replace("\n", "")  # noqa: E731
    assert joined(testo) == joined(whole)


# --- what the text says of itself ------------------------------------------------------------

@pytest.mark.parametrize("line,expected", [
    ("Done in English, and notified in writing on 4 March 2099, pursuant to Rule 77.", {"en"}),
    ("Done in French, and notified in writing on 4 March 2099.", {"fr"}),
    ("Done in English and in French, and delivered at a public hearing.", {"en", "fr"}),
    ("Done in English and French, and delivered at a public hearing.", {"en", "fr"}),
    ("Done in English and in French, the French text being authentic, at Strasbourg.", {"fr"}),
    ("Fait en français, puis communiqué par écrit le 3 février 2099.", {"fr"}),
    ("Fait en anglais, puis communiqué par écrit le 3 février 2099.", {"en"}),
    ("Fait en français et en anglais, puis prononcé en audience publique.", {"fr", "en"}),
    ("Fait en français et en anglais, le texte anglais faisant foi, à Strasbourg.", {"en"}),
])
def test_the_closing_formula_says_which_language_the_judgment_was_done_in(line, expected):
    assert delivered_in([["FOR THESE REASONS, THE COURT"], ["1. Holds."], [line]]) == expected


def test_a_text_without_the_formula_says_nothing():
    assert delivered_in([["THE FACTS"], ["It was done in English, they said."]]) is None
    # the formula is the operative part's: words before it are not read as it
    assert delivered_in([["Done in French, a quotation."], ["FOR THESE REASONS, THE COURT"], ["Done in English, and notified."]]) == {"en"}
    assert delivered_in(text_from_body(FR)[1]) == {"fr"} and delivered_in(text_from_body(EN)[1]) == {"en"}


@pytest.mark.parametrize("cover,branch,expected", [
    ("SECOND SECTION", "CHAMBER", "II"), ("DEUXIÈME SECTION", "CHAMBER", "II"), ("FORMER FIFTH SECTION", "CHAMBER", "V"),
    ("ANCIENNE PREMIÈRE SECTION", "COMMITTEE", "I"), ("QUATRIÈME SECTION", "CHAMBER", "IV"), ("THIRD SECTION", "CHAMBER", "III"),
    ("COURT (PLENARY)", "CHAMBER", "plenaria"), ("COUR (PLÉNIÈRE)", "CHAMBER", "plenaria"),
    ("GRAND CHAMBER", "GRANDCHAMBER", "grande"), ("anything", "GRANDCHAMBER", "grande"),
    ("COURT (CHAMBER)", "CHAMBER", None), ("SECTION", "CHAMBER", None), ("FIRST AND SECOND SECTION", "CHAMBER", None),
])
def test_the_formation_is_read_from_the_cover_or_left_out(cover, branch, expected):
    assert formation([[cover], ["CASE OF ALFA v. ITALY"]], branch) == expected


def test_the_formation_is_not_read_from_the_body():
    assert formation([["x"]] * 6 + [["SECOND SECTION"]], "CHAMBER") is None and formation([], "CHAMBER") is None


@pytest.mark.parametrize("name,stati,expected", [
    ("Torreggiani and Others v. Italy", ("ITA",), "Torreggiani e altri c. Italia"),
    ("Torreggiani et autres c. Italie", ("ITA",), "Torreggiani e altri c. Italia"),
    ("Scoppola v. Italy (no. 2)", ("ITA",), "Scoppola c. Italia (n. 2)"),
    ("Scoppola c. Italie (no 2)", ("ITA",), "Scoppola c. Italia (n. 2)"),
    ("Contrada c. Italie (n° 3)", ("ITA",), "Contrada c. Italia (n. 3)"),
    ("Paradiso and Campanelli v. Italy", ("ITA",), "Paradiso e Campanelli c. Italia"),
    ("Taddeucci et McCall c. Italie", ("ITA",), "Taddeucci e McCall c. Italia"),
    ("de Tommaso v. Italy", ("ITA",), "de Tommaso c. Italia"),
    ("G.I.E.M. S.r.l. and Others v. Italy", ("ITA",), "G.I.E.M. S.r.l. e altri c. Italia"),
    ("S. and Marper v. the United Kingdom", ("GBR",), "S. e Marper c. Regno Unito"),
    ("C. c. Italie", ("ITA",), "C. c. Italia"),
    ("V. v. the United Kingdom", ("GBR",), "V. c. Regno Unito"),
    ("M.S.S. v. Belgium and Greece", ("BEL", "GRC"), "M.S.S. c. Belgio e Grecia"),
    ("Alfa and Another v. Italy", ("ITA",), "Alfa e altro c. Italia"),
    # a State the table does not hold, or none given: the Court's own word, never a guess
    ("Alfa v. Ruritania", ("XXX",), "Alfa c. Ruritania"), ("Alfa v. Italy", (), "Alfa c. Italy"),
])
def test_a_case_name_in_the_form_italian_lawyers_cite_it(name, stati, expected):
    assert italian_name(name, stati) == expected


def test_a_name_with_no_respondent_is_not_made_up():
    assert italian_name("Guzzardi", ("ITA",)) is None and italian_name("", ("ITA",)) is None
    assert italian_name("v. Italy", ("ITA",)) is None


def test_the_name_comes_from_the_judgments_own_line_else_from_the_title():
    assert case_name(text_from_body(FR)[1], "AFFAIRE ALFA ET AUTRES c. ITALIE", ("ITA",)) == "Alfa e altri c. Italia"
    assert case_name(text_from_body(EN)[1], "CASE OF ALFA AND BETA v. ITALY", ("ITA",)) == "Alfa e Beta c. Italia"
    # the judgment's own line has the capitals right
    assert case_name([["In the case of de Tommaso v. Italy,"]], "CASE OF DE TOMMASO v. ITALY", ("ITA",)) == "de Tommaso c. Italia"
    # the old layout names no respondent in that line: the title, word by word
    old = [["In the Guzzardi case,"]]
    assert case_name(old, "CASE OF GUZZARDI v. ITALY", ("ITA",)) == "Guzzardi c. Italia"
    # a word that is not all capitals is left as the title writes it
    assert case_name([], "AFFAIRE TADDEUCCI ET McCALL c. ITALIE", ("ITA",)) == "Taddeucci e McCALL c. Italia"
    assert case_name([], "CASE OF G.I.E.M. S.R.L. AND OTHERS v. ITALY", ("ITA",)) == "G.I.E.M. S.R.L. e altri c. Italia"
    assert case_name([], "CASE OF GRANDE ORIENTE D'ITALIA v. ITALY", ("ITA",)) == "Grande Oriente D'Italia c. Italia"
    assert case_name([], "something else", ("ITA",)) is None


# --- the lookup ------------------------------------------------------------------------------

class FakeClient:
    """The decisions client: the search's answer, the bodies by itemid."""

    def __init__(self, results=None, bodies=None, error=None):
        self.results = results if results is not None else _payload()
        self.bodies, self.error, self.calls = bodies or {}, error, []

    async def request(self, method, url, **kwargs):
        parts = urlsplit(url)
        query = parse_qs(parts.query)
        self.calls.append((parts.path, query, kwargs))
        if self.error:
            raise self.error
        if parts.path.endswith("/query/results"):
            return HttpResult(json.dumps(self.results), 200, {"Content-Type": "application/json; charset=utf-8"})
        answer = self.bodies.get(query["id"][0])
        if answer is None:
            return HttpResult("", 204, {})
        if isinstance(answer, HttpResult):
            return answer
        return HttpResult(answer, 200, {"Content-Type": "text/html; charset=utf-8"})


def _use(monkeypatch, client):
    monkeypatch.setattr(hudoc, "decisions_http_client", client)
    monkeypatch.setattr(hudoc, "_MIN_INTERVAL", 0.0)
    return client


def _judgment(*versions, numero=12345, anno=2020, day="2099-02-03", branch="CHAMBER", ricorsi=("12345/20",)):
    return Judgment(numero, anno, day, "ECLI:CE:ECHR:2099:0203JUD001234520", branch, ("ITA",), tuple(ricorsi), tuple(versions))


_FR_V = Version("001-200", "fr", False, "AFFAIRE ALFA ET AUTRES c. ITALIE")
_EN_V = Version("001-250", "en", False, "CASE OF ALFA AND OTHERS v. ITALY")


async def test_the_search_asks_once_under_the_readers_own_name(monkeypatch):
    client = _use(monkeypatch, FakeClient(_payload(_row("001-200", "HFJUD"))))
    [judgment] = await HudocReader().find(12345, 2020)
    assert judgment.data == "2099-02-03"
    [(path, query, kwargs)] = client.calls
    assert path == "/app/query/results" and query["query"] == [find_query(12345, 2020)]
    assert (query["start"], query["length"]) == (["0"], ["50"]) and "isplaceholder" in query["select"][0]
    assert kwargs["max_retries"] == 0 and kwargs["source"] == "hudoc"
    assert kwargs["headers"]["User-Agent"].startswith("VisuaLex/")


async def test_a_loose_search_is_read_page_by_page_and_refused_past_its_pages(monkeypatch):
    class Paged(FakeClient):
        def __init__(self, total):
            super().__init__()
            self.total = total

        async def request(self, method, url, **kwargs):
            query = parse_qs(urlsplit(url).query)
            self.calls.append((urlsplit(url).path, query, kwargs))
            start, length = int(query["start"][0]), int(query["length"][0])
            rows = [_row(f"001-{1000 + i}", "HFJUD", appno=f"9{i % 10}345/20") for i in range(start, min(start + length, self.total))]
            if start <= 119 < start + length:
                rows[119 - start] = _row("001-200", "HFJUD")  # the one row that is this application's
            return HttpResult(json.dumps({"resultcount": self.total, "results": rows}), 200, {})

    client = _use(monkeypatch, Paged(total=130))
    [judgment] = await HudocReader().find(12345, 2020)
    assert [v.itemid for v in judgment.versioni] == ["001-200"]
    assert [q["start"] for _, q, _ in client.calls] == [["0"], ["50"], ["100"]]
    assert {q["sort"][0] for _, q, _ in client.calls} == {"kpdate Descending"}
    # more than the reader's pages hold: an error, never the part it read
    client = _use(monkeypatch, Paged(total=251))
    with pytest.raises(ValueError):
        await HudocReader().find(12345, 2020)
    assert len(client.calls) == 5


async def test_the_text_is_asked_for_as_utf_8(monkeypatch):
    client = _use(monkeypatch, FakeClient(_payload(_row("001-200", "HFJUD")), bodies={"001-200": FR}))
    reader = HudocReader()
    [judgment] = await reader.find(12345, 2020)
    await reader.read(judgment)
    assert [kwargs["text_encoding"] for _, _, kwargs in client.calls] == ["utf-8", "utf-8"]


async def test_a_judgment_is_read_with_its_attributes_and_text(monkeypatch):
    client = _use(monkeypatch, FakeClient(bodies={"001-200": FR}))
    decision = await HudocReader().read(_judgment(_FR_V, ricorsi=("12345/20", "12346/20", "23/21")))
    assert decision.identita == Identity("corte_edu", 12345, 2020, data="2099-02-03")
    assert (decision.tipo, decision.sezione, decision.data_decisione) == ("sentenza", "II", "2099-02-03")
    assert decision.ecli == "ECLI:CE:ECHR:2099:0203JUD001234520" and decision.parti == "Alfa e altri c. Italia"
    assert decision.cause_riunite == ["12345/20", "12346/20", "23/21"] and decision.lingua_testo == "fr"
    assert decision.testo == text_from_body(FR)[0]
    assert decision.fonte == {**hudoc.SOURCE, "url": "https://hudoc.echr.coe.int/fre?i=001-200"}
    assert [(path, query["id"]) for path, query, _ in client.calls] == [("/app/conversion/docx/html/body", ["001-200"])]
    assert Decision.from_dict(json.loads(json.dumps(decision.to_dict()))) == decision


async def test_the_version_first_published_is_the_one_read(monkeypatch):
    client = _use(monkeypatch, FakeClient(bodies={"001-200": FR, "001-250": EN}))
    decision = await HudocReader().read(_judgment(_EN_V, _FR_V))
    assert decision.lingua_testo == "fr" and [q["id"] for _, q, _ in client.calls] == [["001-200"]]


async def test_two_versions_in_one_language_do_not_hide_the_other_language(monkeypatch):
    translated = EN.replace("Done in English, and notified", "Done in French, and notified")
    first = Version("001-150", "en", False, "CASE OF ALFA AND OTHERS v. ITALY")
    again = Version("001-160", "en", False, "CASE OF ALFA AND OTHERS v. ITALY")
    client = _use(monkeypatch, FakeClient(bodies={"001-150": translated, "001-160": translated, "001-200": FR}))
    decision = await HudocReader().read(_judgment(again, _FR_V, first))
    assert decision.lingua_testo == "fr" and [q["id"] for _, q, _ in client.calls] == [["001-150"], ["001-200"]]


async def test_a_placeholder_is_never_asked_for(monkeypatch):
    placeholder = Version("001-100", "en", True, "CASE OF ALFA AND OTHERS v. ITALY")
    client = _use(monkeypatch, FakeClient(bodies={"001-200": FR}))
    decision = await HudocReader().read(_judgment(placeholder, _FR_V))
    assert decision.lingua_testo == "fr" and [q["id"] for _, q, _ in client.calls] == [["001-200"]]


async def test_a_text_done_in_the_other_language_gives_way_to_the_other_version(monkeypatch):
    translated = EN.replace("Done in English, and notified", "Done in French, and notified")
    first = Version("001-150", "en", False, "CASE OF ALFA AND OTHERS v. ITALY")
    client = _use(monkeypatch, FakeClient(bodies={"001-150": translated, "001-200": FR}))
    decision = await HudocReader().read(_judgment(first, _FR_V))
    assert decision.lingua_testo == "fr" and decision.testo == text_from_body(FR)[0]
    assert decision.fonte["url"] == "https://hudoc.echr.coe.int/fre?i=001-200"
    assert [q["id"] for _, q, _ in client.calls] == [["001-150"], ["001-200"]]


async def test_a_text_done_in_the_other_language_stays_when_there_is_no_other(monkeypatch):
    translated = EN.replace("Done in English, and notified", "Done in French, and notified")
    first = Version("001-150", "en", False, "CASE OF ALFA AND OTHERS v. ITALY")
    _use(monkeypatch, FakeClient(bodies={"001-150": translated}))
    assert (await HudocReader().read(_judgment(first))).lingua_testo == "en"
    # nor when the other version says the same of itself
    other = FR.replace("Fait en français, puis", "Fait en anglais, puis")
    _use(monkeypatch, FakeClient(bodies={"001-150": translated, "001-200": other}))
    assert (await HudocReader().read(_judgment(first, _FR_V))).lingua_testo == "en"


async def test_a_judgment_whose_text_is_not_there_is_found_without_text(monkeypatch):
    _use(monkeypatch, FakeClient())
    decision = await HudocReader().read(_judgment(_FR_V, branch="GRANDCHAMBER"))
    assert decision.testo == {} and decision.lingua_testo is None
    assert (decision.sezione, decision.parti) == ("grande", "Alfa e altri c. Italia")
    assert decision.fonte["url"] == "https://hudoc.echr.coe.int/fre?i=001-200"
    # an empty answer of the first version: the second is tried
    _use(monkeypatch, FakeClient(bodies={"001-250": EN}))
    assert (await HudocReader().read(_judgment(_FR_V, _EN_V))).lingua_testo == "en"


@pytest.mark.parametrize("answer", [
    HttpResult("<html/>", 300, {"Content-Type": "text/html"}),
    HttpResult(FR, 200, {"Content-Type": "application/pdf"}),
    HttpResult("<html><body><p>Service unavailable</p></body></html>", 200, {"Content-Type": "text/html"}),
    HttpResult("<html><head><title>Just a moment...</title></head><body><script>x()</script></body></html>", 200,
               {"Content-Type": "text/html; charset=UTF-8"}),
])
async def test_an_answer_that_is_not_the_judgment_is_an_error_never_its_text(monkeypatch, answer):
    _use(monkeypatch, FakeClient(bodies={"001-200": answer}))
    with pytest.raises(ValueError):
        await HudocReader().read(_judgment(_FR_V))


async def test_a_search_answer_that_is_not_200_is_an_error(monkeypatch):
    class Odd(FakeClient):
        async def request(self, method, url, **kwargs):
            return HttpResult("{}", 202, {})
    _use(monkeypatch, Odd())
    with pytest.raises(ValueError):
        await HudocReader().find(12345, 2020)


@pytest.mark.parametrize("status", [403, 429])
async def test_a_refusal_stops_every_request_for_half_an_hour(monkeypatch, status):
    client = _use(monkeypatch, FakeClient(error=NetworkError("refused", status_code=status)))
    reader = HudocReader()
    with pytest.raises(SourceRefused):
        await reader.find(12345, 2020)
    with pytest.raises(SourceRefused):
        await reader.read(_judgment(_FR_V))
    with pytest.raises(SourceRefused):
        await reader.find(1, 2020)
    assert len(client.calls) == 1  # nothing left after the refusal
    # the pause ends
    client.error = None
    reader._refused_until = 0.0
    assert await reader.find(12345, 2020) == []


async def test_another_failure_does_not_pause_the_reader(monkeypatch):
    client = _use(monkeypatch, FakeClient(error=NetworkError("timeout", status_code=None)))
    reader = HudocReader()
    for _ in range(2):
        with pytest.raises(NetworkError):
            await reader.find(12345, 2020)
    assert len(client.calls) == 2
    client.error = DocumentNotFoundError("404")
    with pytest.raises(DocumentNotFoundError):
        await reader.read(_judgment(_FR_V))
    assert len(client.calls) == 3


async def test_requests_leave_one_at_a_time(monkeypatch):
    running, most = 0, 0

    class Slow(FakeClient):
        async def request(self, method, url, **kwargs):
            nonlocal running, most
            running += 1
            most = max(most, running)
            await asyncio.sleep(0.01)
            running -= 1
            return await super().request(method, url, **kwargs)
    _use(monkeypatch, Slow(_payload(_row("001-200", "HFJUD"))))
    reader = HudocReader()
    await asyncio.gather(*(reader.find(12345, 2020) for _ in range(4)))
    assert most == 1


# --- the reference and the resolver ----------------------------------------------------------

def _ref(numero=12345, anno=2020, data=None):
    """A reference as the route hands it to the resolver (the synthetic days are in the future,
    which `parse_reference` rightly refuses)."""
    return Reference("corte_edu", numero, anno, data=data)


def test_a_reference_carries_the_application_and_perhaps_the_day():
    body = {"corte": "corte_edu", "numero": 43517, "anno": 2009}
    ref = parse_reference({**body, "data": "2013-01-08"}, TODAY)
    assert (ref.corte, ref.numero, ref.anno, ref.data) == ("corte_edu", 43517, 2009, "2013-01-08")
    assert parse_reference(body, TODAY).data is None
    old = parse_reference({"corte": "corte_edu", "numero": "7367", "anno": "1976", "data": "1980-11-06"}, TODAY)
    assert (old.numero, old.anno, old.data) == (7367, 1976, "1980-11-06")


@pytest.mark.parametrize("body,field", [
    ({"numero": 43517, "anno": 1954}, "anno"), ({"numero": 43517, "anno": 2027}, "anno"),
    ({"numero": 0, "anno": 2009}, "numero"), ({"numero": 1_000_000, "anno": 2009}, "numero"),
    ({"numero": 43517, "anno": 2009, "data": "2013-02-31"}, "data"),
    ({"numero": 43517, "anno": 2009, "data": "8 gennaio 2013"}, "data"),
    ({"numero": 43517, "anno": 2009, "data": 20130108}, "data"),
    ({"numero": 43517, "anno": 2009, "data": "2008-12-31"}, "data"),   # before the application's year
    ({"numero": 43517, "anno": 2009, "data": "2026-12-13"}, "data"),   # after today
])
def test_a_reference_that_cannot_be_is_refused(body, field):
    with pytest.raises(InvalidReference) as raised:
        parse_reference({"corte": "corte_edu", **body}, TODAY)
    assert field in raised.value.errors


def test_the_day_belongs_to_this_court_only():
    ref = parse_reference({"corte": "corte_giustizia_ue", "numero": 634, "anno": 2021, "data": "2023-12-07"}, TODAY)
    assert ref.data is None
    assert Identity("corte_giustizia_ue", 634, 2021).to_dict() == {"corte": "corte_giustizia_ue", "numero": 634, "anno": 2021}
    assert Identity("corte_edu", 43517, 2009, data="2013-01-08").to_dict() == {
        "corte": "corte_edu", "numero": 43517, "anno": 2009, "data": "2013-01-08"}


class FakeEdu:
    def __init__(self, judgments=None, error=None, testo=None):
        self.judgments, self.error = judgments or [], error
        self.testo = {"motivazione": "x"} if testo is None else testo
        self.finds, self.reads = 0, 0

    async def find(self, numero, anno):
        self.finds += 1
        if self.error:
            raise self.error
        return self.judgments

    async def read(self, judgment):
        self.reads += 1
        if self.error:
            raise self.error
        return hudoc.to_decision(judgment, judgment.readable()[0], self.testo, [["GRAND CHAMBER"]])


def _resolver(fake, cache=None):
    return Resolver(None, None, cache=cache or MemoryCache(), today=lambda: TODAY, edu=fake)


_CHAMBER = _judgment(_FR_V, day="2098-11-03")
_GRAND = _judgment(_EN_V, branch="GRANDCHAMBER")


async def test_the_resolver_answers_a_judgment_and_keeps_it():
    fake, cache = FakeEdu([_GRAND]), MemoryCache()
    first = await _resolver(fake, cache).resolve(_ref(data="2099-02-03"))
    second = await _resolver(fake, cache).resolve(_ref(data="2099-02-03"))
    assert first.esito == second.esito == "trovata" and (fake.finds, fake.reads) == (1, 1)
    assert first.avvisi == [] and first.decisione.identita.key() == "corte_edu:12345:2020:2099-02-03"
    assert ("decisions_pending", "hudoc:v1:list:12345:2020") in cache.data
    assert ("decisions_found", "hudoc:v1:corte_edu:12345:2020:2099-02-03") in cache.data
    assert first.to_dict()["identita"] == {"corte": "corte_edu", "numero": 12345, "anno": 2020, "data": "2099-02-03"}


async def test_a_reference_without_a_day_finds_the_only_judgment():
    outcome = await _resolver(FakeEdu([_GRAND])).resolve(_ref())
    assert outcome.esito == "trovata" and outcome.decisione.identita.data == "2099-02-03"


async def test_two_judgments_and_no_day_are_the_choice_offered():
    fake = FakeEdu([_CHAMBER, _GRAND])
    outcome = await _resolver(fake).resolve(_ref())
    assert outcome.esito == "ambigua" and fake.reads == 0
    candidates = outcome.to_dict()["candidati"]
    assert [c["identita"]["data"] for c in candidates] == ["2098-11-03", "2099-02-03"]
    assert candidates[1]["attributi"]["sezione"] == "grande" and "sezione" not in candidates[0]["attributi"]
    assert candidates[0]["attributi"]["parti"] == "Alfa e altri c. Italia"


async def test_the_day_picks_one_of_two_judgments():
    fake = FakeEdu([_CHAMBER, _GRAND])
    outcome = await _resolver(fake).resolve(_ref(data="2098-11-03"))
    assert outcome.esito == "trovata" and outcome.decisione.identita.data == "2098-11-03" and fake.reads == 1


async def test_a_day_no_judgment_has_names_the_only_one_and_never_opens_it():
    fake = FakeEdu([_GRAND])
    outcome = await _resolver(fake).resolve(_ref(data="2099-02-04"))
    assert (outcome.esito, outcome.motivo, fake.reads) == ("non_trovata", "inesistente", 0)
    assert outcome.to_dict()["suggerimento"] == {"corte": "corte_edu", "numero": 12345, "anno": 2020, "data": "2099-02-03"}
    outcome = await _resolver(FakeEdu([_CHAMBER, _GRAND])).resolve(_ref(data="2099-02-04"))
    assert outcome.esito == "ambigua" and len(outcome.candidati) == 2


async def test_a_joined_application_says_which_one_holds_the_judgment():
    joined = _judgment(_FR_V, ricorsi=("12345/20", "23/21"))
    outcome = await _resolver(FakeEdu([joined])).resolve(_ref(23, 2021, "2099-02-03"))
    assert outcome.esito == "trovata"
    assert outcome.avvisi == [{"tipo": "causa_riunita", "numero": "12345", "anno": "2020"}]
    assert outcome.decisione.cause_riunite == ["12345/20", "23/21"]


async def test_no_judgment_is_not_found_and_kept_an_hour():
    cache, fake = MemoryCache(), FakeEdu([])
    for _ in range(2):
        outcome = await _resolver(fake, cache).resolve(_ref())
        assert (outcome.esito, outcome.motivo) == ("non_trovata", "inesistente")
    assert cache.data[("decisions_absent", "hudoc:v1:list:12345:2020")] is True and fake.finds == 1


async def test_a_judgment_without_text_is_kept_a_day_with_its_notice():
    cache = MemoryCache()
    outcome = await _resolver(FakeEdu([_GRAND], testo={}), cache).resolve(_ref())
    assert outcome.esito == "trovata" and {"tipo": "testo_non_disponibile"} in outcome.avvisi
    assert ("decisions_pending", "hudoc:v1:corte_edu:12345:2020:2099-02-03") in cache.data
    assert ("decisions_found", "hudoc:v1:corte_edu:12345:2020:2099-02-03") not in cache.data


@pytest.mark.parametrize("error", [NetworkError("down"), SourceRefused("refused", status_code=403),
                                   ValueError("HUDOC: risposta non leggibile"), asyncio.TimeoutError(),
                                   DocumentNotFoundError("404")])
async def test_a_source_that_fails_is_unreachable_never_not_found(error):
    cache = MemoryCache()
    with pytest.raises(SourceUnavailable) as raised:
        await _resolver(FakeEdu(error=error), cache).resolve(_ref())
    assert raised.value.fonte == "hudoc" and cache.data == {}


async def test_a_text_that_fails_after_the_search_is_unreachable_too():
    class Half(FakeEdu):
        async def read(self, judgment):
            raise ValueError("HUDOC: documento non riconosciuto")
    cache = MemoryCache()
    with pytest.raises(SourceUnavailable):
        await _resolver(Half([_GRAND]), cache).resolve(_ref())
    assert [key for key in cache.data if key[0] == "decisions_found"] == []
