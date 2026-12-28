"""The authorities' readers on synthetic pages (design 2026-12-12 §1, §4): the text rule, the
Garante's documents and search, the Bollettino's list and documents. No request leaves."""
import re
import pathlib
from datetime import date

import pytest
from bs4 import BeautifulSoup

from visualex_api.services.authorities import consob, garante
from visualex_api.services.authorities.html_text import blocks, join, projection
from visualex_api.services.authorities.model import Identity

FIX = pathlib.Path(__file__).parent / "fixtures" / "measures"
TODAY = date(2026, 12, 12)


def page(name: str) -> str:
    return (FIX / name).read_text(encoding="utf-8")


def element(markup: str):
    return BeautifulSoup(f"<div id='x'>{markup}</div>", "lxml").find(id="x")


# --- the text rule ------------------------------------------------------------------------

def test_a_block_is_a_run_of_text_between_block_boundaries():
    parts = blocks(element("<p>Uno</p><p>Due <strong>e</strong> <em>tre</em></p>testo sciolto<div><p>Quattro</p></div>"))
    assert parts == ["Uno", "Due e tre", "testo sciolto", "Quattro"]


def test_a_br_is_a_line_end_inside_its_block():
    assert blocks(element("<p>Registro dei provvedimenti<br/>\n n. 301 del 14 maggio 2024</p>")) == [
        "Registro dei provvedimenti\nn. 301 del 14 maggio 2024"]
    # two in a row leave no empty line
    assert blocks(element("<p>A<br><br>B</p>")) == ["A\nB"]


def test_the_markup_s_whitespace_is_one_space_and_the_edges_are_stripped():
    assert blocks(element("<p>  NELLA riunione\n     odierna,\talla   quale </p>")) == ["NELLA riunione odierna, alla quale"]


def test_a_non_breaking_space_stays_inside_a_line_and_goes_at_its_edge():
    assert blocks(element("<p> euro 10.000 </p>")) == ["euro 10.000"]
    # a paragraph of non-breaking spaces alone is no block
    assert blocks(element("<p> </p><p>   </p><p>A</p>")) == ["A"]


def test_list_items_and_table_cells_are_blocks_of_their_own():
    parts = blocks(element("<ul><li>uno;</li><li>due.</li></ul><table><tr><th>A</th><td>B</td></tr></table>"))
    assert parts == ["uno;", "due.", "A", "B"]


def test_scripts_styles_comments_and_images_give_no_text():
    parts = blocks(element("<p>A<!-- nota --><script>x()</script><style>p{}</style><img alt='figura' src='x'/>B</p>"))
    assert parts == ["AB"]


def test_an_inline_element_never_breaks_a_word():
    assert blocks(element("<p>informativa<sup>(1)</sup>, in <a href='#'>violazione</a></p>")) == ["informativa(1), in violazione"]


def test_the_projection_removes_every_line_end_and_nothing_else():
    assert projection(join(["Registro\nn. 1", "IL GARANTE"])) == "Registron. 1IL GARANTE"


# --- the Garante: a document --------------------------------------------------------------

def test_a_measure_is_its_text_from_the_register_line():
    measure = garante.read_document(page("garante_measure.html"), 9990001, TODAY)
    assert measure.identita == Identity("garante_privacy", "301", "2024-05-14")
    assert measure.identita.key() == "garante_privacy:2024-05-14:301"
    assert measure.titolo == "Provvedimento del 14 maggio 2024"
    assert measure.docweb == 9990001 and measure.data == "2024-05-14"
    assert measure.testo.startswith("Registro dei provvedimenti\nn. 301 del 14 maggio 2024\n\nIL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI\n\n")
    assert measure.testo.endswith("IL PRESIDENTE\nIL RELATORE\n\n(1) Si veda il considerando 39 del Regolamento.")
    assert "informativa(1), in violazione" in measure.testo
    assert "\n\ningiunge alla società di conformare i trattamenti entro trenta giorni;\n\ndispone la pubblicazione" in measure.testo
    assert "Violazione\n\nSanzione\n\nart. 13\n\neuro 10.000" in measure.testo
    assert "window.print" not in measure.testo and "a comment" not in measure.testo
    assert measure.fonte == {"nome": "Garante per la protezione dei dati personali",
                             "url": "https://www.garanteprivacy.it/web/guest/home/docweb/-/docweb-display/docweb/9990001"}


def test_the_portal_s_lines_above_a_measure_are_served_apart():
    measure = garante.read_document(page("garante_measure.html"), 9990001, TODAY)
    assert measure.intestazione == ("VEDI ANCHE\n\n- Comunicato del 16 maggio 2024\n\n- English version\n\n"
                                    "[doc. web n. 9990001]\n\nProvvedimento del 14 maggio 2024")
    assert "VEDI ANCHE" not in measure.testo and "Comunicato" not in measure.testo


def test_a_link_added_above_the_measure_moves_no_character_of_its_text():
    """Root rule 23: the portal adds links to that list over time."""
    before = garante.read_document(page("garante_measure.html"), 9990001, TODAY)
    grown = page("garante_measure.html").replace(
        '<p style="text-align: right;">[doc. web n. 9990001]</p>',
        '<p style="text-align: right;">- <a href="/garante/doc.jsp?ID=9990009">Comunicato del 2 dicembre 2026</a></p>'
        '<p style="text-align: right;">[doc. web n. 9990001]</p>')
    after = garante.read_document(grown, 9990001, TODAY)
    assert after.intestazione != before.intestazione
    assert after.testo == before.testo


def test_a_document_with_no_register_line_begins_at_the_garante_s_heading_and_is_identified_by_its_web_document():
    measure = garante.read_document(page("garante_old_document.html"), 1990001, TODAY)
    # G-752: the web document number and the day its title bears
    assert measure.identita == Identity("garante_privacy", None, "2009-03-03", docweb=1990001)
    assert measure.identita.key() == "garante_privacy:docweb:1990001"
    # the portal's links and the title are outside the text, as above a register line
    assert measure.intestazione == ("[doc. web n. 1990001]\n\nvedi anche [comunicato stampa]\n\nProvvedimento generale sugli archivi di prova - 3 marzo 2009"
                                    "\n(Gazzetta Ufficiale n.\u00a060 del 13 marzo 2009)")
    assert measure.titolo == "Provvedimento generale sugli archivi di prova - 3 marzo 2009"
    assert measure.data == "2009-03-03"
    assert measure.testo.startswith("IL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI\n\nCome indicato nel Registro")
    # a register number quoted inside a paragraph is not the document's register line
    assert "Registro dei provvedimenti n. 5 del 2008" in measure.testo


def test_the_register_line_may_be_two_paragraphs():
    split = page("garante_measure.html").replace(
        "Registro dei provvedimenti<br/>\nn. 301 del 14 maggio 2024</p>",
        'Registro dei provvedimenti</p><p style="text-align: right;">n.  301 del 14 maggio 2024</p>')
    measure = garante.read_document(split, 9990001, TODAY)
    assert measure.identita == Identity("garante_privacy", "301", "2024-05-14")
    assert measure.testo.startswith("Registro dei provvedimenti\n\nn. 301 del 14 maggio 2024\n\nIL GARANTE")


@pytest.mark.parametrize("line,expected", [
    ("n. 301 del 1° aprile 2022", "2022-04-01"),
    ("n. 301 dell'8 maggio 2014", "2014-05-08"),
    ("n.  301 del 30/12/2011", "2011-12-30"),
    # a typing mistake of the source: the title's day stands in
    ("n. 301 del 30 diembre 2011", "2024-05-14"),
])
def test_the_day_is_the_register_line_s_or_the_title_s(line, expected):
    text = page("garante_measure.html").replace("n. 301 del 14 maggio 2024</p>", line + "</p>")
    assert garante.read_document(text, 9990001, TODAY).identita.data == expected


@pytest.mark.parametrize("line", [
    "n. 31 del 25 gennaio&nbsp;2012",             # doc. web 1870212
    "n.&nbsp;031 del 25&nbsp;gennaio&nbsp;2012",  # as in doc. web 1793203
    "n. 31 del&nbsp;25 gennaio &nbsp;2012",
])
def test_a_no_break_space_in_the_register_line_s_day_does_not_lose_the_identity(line):
    source = (page("garante_measure.html")
              .replace("Provvedimento del 14 maggio 2024 [9990001]", "Linee guida di prova [9990001]"))
    text = source.replace("n. 301 del 14 maggio 2024</p>", line + "</p>")
    measure = garante.read_document(text, 9990001, TODAY)
    assert measure.identita.key() == "garante_privacy:2012-01-25:31" and measure.data == "2012-01-25"
    # root rule 23: the text keeps the source's own spaces
    assert measure.testo.startswith("Registro dei provvedimenti\n" + line.replace("&nbsp;", "\u00a0") + "\n\nIL GARANTE")


def test_a_measure_its_title_already_dated_keeps_its_key():
    """Its register line has a no-break space and another day: the key saved so far is the title's."""
    text = page("garante_measure.html").replace("n. 301 del 14 maggio 2024</p>", "n. 301 del 16 maggio&nbsp;2024</p>")
    assert garante.read_document(text, 9990001, TODAY).identita.key() == "garante_privacy:2024-05-14:301"


def test_a_paragraph_that_opens_by_quoting_another_measure_s_line_is_not_the_register_line():
    text = page("garante_old_document.html").replace(
        "<p>Come indicato nel Registro dei provvedimenti n. 5 del 2008, il titolare",
        "<p>Registro dei provvedimenti n. 5 del 3 marzo 2008: così era indicato il provvedimento con cui il titolare")
    measure = garante.read_document(text, 1990001, TODAY)
    assert measure.identita.key() == "garante_privacy:docweb:1990001"
    assert measure.testo.startswith("IL GARANTE PER LA PROTEZIONE")


def test_a_document_whose_title_bears_no_day_has_no_identity():
    text = page("garante_old_document.html").replace(" - 3 marzo 2009 [1990001]", " [1990001]")
    measure = garante.read_document(text, 1990001, TODAY)
    assert measure.identita is None and measure.testo.startswith("IL GARANTE PER LA PROTEZIONE")


def deliberation(line: str, title: str = "Linee guida di prova") -> str:
    """An old document whose register is the deliberations', with a title that bears no day."""
    return (page("garante_old_document.html")
            .replace("Provvedimento generale sugli archivi di prova - 3 marzo 2009 [1990001]", f"{title} [1990001]")
            .replace("<p>IL GARANTE PER", line + "\n<p>IL GARANTE PER"))


@pytest.mark.parametrize("line", [
    "<p>Registro delle deliberazioni<br/>\nDel. n. 13 del 1&deg; marzo 2007</p>",
    "<p>Registro delle Deliberazioni n. 13 del 1&deg; marzo 2007</p>",
    "<p>Registro delle deliberazioni</p><p>Deliberazione n.&nbsp;13 del 1&deg;&nbsp;marzo&nbsp;2007</p>",
    "<p>Registro delle deliberazioni: Delib. n&deg; 13 del 01/03/2007.</p>",
])
def test_the_deliberations_register_gives_its_day_to_a_document_its_title_does_not_date(line):
    measure = garante.read_document(deliberation(line), 1990001, TODAY)
    # another register: the web document identifies it, never the number
    assert measure.identita == Identity("garante_privacy", None, "2007-03-01", docweb=1990001)
    assert measure.identita.key() == "garante_privacy:docweb:1990001" and measure.data == "2007-03-01"
    # the text begins at that line, the portal's links apart
    assert measure.testo.startswith("Registro delle ") and "[doc. web n. 1990001]" in measure.intestazione


def test_a_document_its_title_already_dated_keeps_its_identity_beside_a_deliberation_s_line():
    text = deliberation("<p>Registro delle deliberazioni n. 13 del 1&deg; marzo 2007</p>", "Linee guida di prova - 3 marzo 2009")
    measure = garante.read_document(text, 1990001, TODAY)
    assert measure.identita == Identity("garante_privacy", None, "2009-03-03", docweb=1990001)
    assert measure.data == "2009-03-03"


@pytest.mark.parametrize("line", [
    "<p>Registro delle deliberazioni n. 13 del 1&deg; marzo 2007: così era indicata la delibera precedente</p>",
    "<p>Vista la Deliberazione n. 13 del 1&deg; marzo 2007</p>",
    "<p>Deliberazione n. 13 del 1&deg; marzo 2007</p>",
    "<p>Registro delle deliberazioni n. 13 del 1&deg; marzo 2007, che si allega</p>",
    "<p>Registro delle deliberazioni n. 13 del 1&deg; marzo 2007 (citata)</p>",
    "<p>Registro delle deliberazioni n. 13 del 2007, in G.U. 5 maggio 2008</p>",
    "<p>Registro delle deliberazioni n. 13 del 31 febbraio 2007</p>",
    "<p>Registro delle deliberazioni n. 13 del 1&deg; marzo 2107</p>",
])
def test_words_that_are_not_a_deliberation_s_register_line_give_no_identity(line):
    measure = garante.read_document(deliberation(line), 1990001, TODAY)
    assert measure.identita is None and measure.data is None


LINK = '<p>vedi anche <a href="/x">[Comunicato stampa del 1 dicembre 2026]</a></p>\n'
HEADING = "<p>IL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI</p>"


@pytest.mark.parametrize("markup", [
    page("garante_measure.html"), page("garante_old_document.html"),
    deliberation("<p>Registro delle deliberazioni<br/>\nDel. n. 13 del 1&deg; marzo 2007</p>"),
    page("garante_old_document.html").replace(HEADING, ""),  # begins at its title
])
def test_a_link_added_at_any_place_above_the_text_moves_no_character(markup):
    before = garante.read_document(markup, 1990001, TODAY)
    top = markup.index('id="interna-webcontent">') + len('id="interna-webcontent">')
    first = markup.index(before.testo.split("\n")[0], top)
    places = [top] + [m.end() for m in re.finditer("</p>", markup) if top < m.end() < first]
    assert len(places) > 2
    for at in places:
        after = garante.read_document(markup[:at] + LINK + markup[at:], 1990001, TODAY)
        assert after.testo == before.testo and after.intestazione != before.intestazione


REGISTER = '<p style="text-align: right;">Registro dei provvedimenti<br/>\nn. 301 del 14 maggio 2024</p>'


@pytest.mark.parametrize("markup", [
    page("garante_measure.html"), page("garante_old_document.html"), page("garante_old_document.html").replace(HEADING, ""),
    deliberation("<p>Registro delle deliberazioni n. 13 del 1&deg; marzo 2007</p>"),
])
def test_however_many_links_the_portal_adds_on_top_the_text_begins_where_it_did(markup):
    before = garante.read_document(markup, 1990001, TODAY)
    top = markup.index('id="interna-webcontent">') + len('id="interna-webcontent">')
    titled = '<p><a href="/x">Provvedimento generale sugli archivi di prova - 3 marzo 2009: la scheda</a></p>\n'
    after = garante.read_document(markup[:top] + titled + LINK * 40 + markup[top:].replace("9990001", "1990001"), 1990001, TODAY)
    assert after.testo == before.testo and after.inizio == before.inizio


def test_a_document_with_neither_heading_nor_title_is_its_whole_element():
    markup = page("garante_old_document.html").replace(HEADING, "").replace("generale sugli archivi di prova - 3 marzo 2009 [", "diverso [")
    measure = garante.read_document(markup, 1990001, TODAY)
    assert measure.inizio == "documento" and measure.intestazione is None and measure.testo.startswith("[doc. web n. 1990001]")


TITLE = "Provvedimento generale sugli archivi di prova - 3 marzo 2009"


# In doubt the text begins earlier: none of these may leave the document's own words out.
def test_a_title_written_again_below_the_act_does_not_open_the_text():
    markup = page("garante_old_document.html").replace("<strong>" + TITLE, "<strong>Un titolo corretto").replace("<p>Il presente", f"<p>{TITLE}</p><p>Il presente")
    measure = garante.read_document(markup, 1990001, TODAY)
    assert measure.inizio == "intestazione" and measure.testo.startswith("IL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI\n\nCome indicato")


@pytest.mark.parametrize("title", ["Risposta di prova a un quesito", "Un altro titolo di prova"])
def test_a_signature_is_not_the_act_s_heading(title):
    markup = page("garante_old_document.html").replace(TITLE + " [", title + " [").replace("<strong>" + TITLE, "<strong>Risposta di prova a un quesito").replace(HEADING, "")
    markup = markup.replace("<p>Il presente provvedimento sostituisce quello del 2004.</p>", "<p>Cordiali saluti.</p><p>Il Garante per la protezione dei dati personali</p>")
    measure = garante.read_document(markup, 1990001, TODAY)
    assert "Come indicato nel" in measure.testo and measure.testo.endswith("Il Garante per la protezione dei dati personali")


@pytest.mark.parametrize("markup", [page("garante_old_document.html"), page("garante_old_document.html").replace(HEADING, "").replace("generale sugli archivi di prova - 3 marzo 2009 [", "diverso [")])
def test_a_number_at_the_foot_of_the_page_takes_nothing_away(markup):
    number = "<p>[doc. web n. 1990001]</p>\n"
    moved = markup.replace(number, "").replace("quello del 2004.</p>", "quello del 2004.</p>" + number + "<p>Stampa</p>")
    assert "Come indicato nel Registro" in garante.read_document(moved, 1990001, TODAY).testo


@pytest.mark.parametrize("own", [3, 10, 30])
@pytest.mark.parametrize("line", ["<p>Registro delle deliberazioni n. 46 del 26 giugno 2008</p>", REGISTER])
def test_a_document_that_reproduces_an_act_with_its_heading_keeps_its_own_words(own, line):
    markup = page("garante_old_document.html").replace(HEADING, "<p>parole proprie</p>" * own + line + HEADING)
    measure = garante.read_document(markup, 1990001, TODAY)
    assert measure.inizio == "titolo" and measure.testo.startswith(TITLE)


def test_a_link_below_the_number_that_repeats_the_title_lets_links_in_and_loses_nothing():
    markup = page("garante_old_document.html").replace("<p>vedi anche", f'<p><a href="/x">{TITLE}</a></p>' + LINK * 3 + "<p>vedi anche")
    measure = garante.read_document(markup, 1990001, TODAY)
    assert measure.inizio == "titolo" and measure.testo.endswith(garante.read_document(page("garante_old_document.html"), 1990001, TODAY).testo)


@pytest.mark.parametrize("heading", ["", "<p>IL GARANTE PER LA</p><p>PROTEZIONE DEI DATI PERSONALI</p>", HEADING.replace("</p>", " (1)</p>")])
def test_an_annex_with_the_same_title_does_not_open_the_text_when_the_heading_is_not_read(heading):
    markup = page("garante_old_document.html").replace(HEADING, heading).replace("<p>Il presente", f"<p>Roma, 3 marzo 2009</p><p>{TITLE}</p><p>Il presente")
    measure = garante.read_document(markup, 1990001, TODAY)
    assert measure.testo.startswith(TITLE) and "Come indicato nel Registro" in measure.testo


def test_a_title_written_again_right_before_the_act_keeps_the_words_above_it():
    markup = page("garante_old_document.html").replace(HEADING, "<p>parole proprie</p>" * 4 + f"<p>{TITLE}</p>" + HEADING)
    assert garante.read_document(markup, 1990001, TODAY).testo.count("parole proprie") == 4


@pytest.mark.parametrize("entries", [3, 8, 9, 30])
def test_an_index_between_the_title_and_the_heading_stays_in_the_text_however_long(entries):
    markup = page("garante_old_document.html").replace(HEADING, "<p>voce del sommario</p>" * entries + HEADING)
    measure = garante.read_document(markup, 1990001, TODAY)
    assert measure.inizio == "titolo" and measure.testo.startswith("Provvedimento generale sugli archivi di prova - 3 marzo 2009")


@pytest.mark.parametrize("line", ["<p>Registro delle deliberazioni n. 46 del 26 giugno 2008</p>", REGISTER])
def test_a_register_line_of_an_act_reproduced_further_down_does_not_take_the_text_away(line):
    markup = page("garante_old_document.html").replace("<p>Il presente provvedimento sostituisce", line + "<p>Il presente provvedimento sostituisce")
    measure = garante.read_document(markup, 1990001, TODAY)
    assert measure.inizio == "intestazione" and measure.testo.startswith("IL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI\n\nCome indicato")


def test_a_deliberation_that_reproduces_a_measure_begins_at_its_own_line():
    markup = deliberation("<p>Registro delle deliberazioni n. 13 del 1&deg; marzo 2007</p>").replace("<p>Il presente provvedimento", REGISTER + "<p>Il presente provvedimento")
    assert garante.read_document(markup, 1990001, TODAY).testo.startswith("Registro delle deliberazioni n. 13")


@pytest.mark.parametrize("cut,line,expected", [
    ("Provvedimento generale sugli arch...", "Provvedimento generale sugli archivi di prova - 3 marzo 2009", "2009-03-03"),
    ("Provvedimento generale sugli arch…", "Provvedimento generale sugli archivi di prova - 3&nbsp;marzo 2009", "2009-03-03"),
    # not cut: a title that bears no day has none
    ("Provvedimento generale sugli archivi", "Provvedimento generale sugli archivi di prova - 3 marzo 2009", None),
    # a day inside the title is another act's
    ("Provvedimento generale sugli arch...", "Provvedimento generale sugli archivi del 3 marzo 2009 e altri", None),
])
def test_the_day_of_a_title_the_portal_cut_is_read_where_the_page_writes_it_whole(cut, line, expected):
    markup = page("garante_old_document.html").replace("Provvedimento generale sugli archivi di prova - 3 marzo 2009 [", cut + " [").replace(
        "<strong>Provvedimento generale sugli archivi di prova - 3 marzo 2009</strong>", f"<strong>{line}</strong>")
    measure = garante.read_document(markup, 1990001, TODAY)
    assert measure.data == expected and (measure.identita is None) == (expected is None)


def test_a_measure_whose_day_cannot_be_read_has_no_identity_and_keeps_its_text():
    text = (page("garante_measure.html").replace("n. 301 del 14 maggio 2024</p>", "n. 301 del 30 diembre 2011</p>")
            .replace("Provvedimento del 14 maggio 2024 [9990001]", "Provvedimento [9990001]"))
    measure = garante.read_document(text, 9990001, TODAY)
    assert measure.identita is None
    assert measure.testo.startswith("Registro dei provvedimenti\nn. 301 del 30 diembre 2011")


def test_a_number_the_register_cannot_hold_gives_no_identity():
    text = page("garante_measure.html").replace("n. 301 del 14 maggio 2024</p>", "n. 30100 del 14 maggio 2024</p>")
    assert garante.read_document(text, 9990001, TODAY).identita is None


def test_the_portal_s_own_no_content_page_is_no_document():
    assert garante.read_document(page("garante_unavailable.html"), 99999999, TODAY) is None


def test_a_page_the_reader_does_not_know_is_an_error_never_no_document():
    with pytest.raises(garante.SourceChanged):
        garante.read_document("<html><body><h1>Manutenzione</h1></body></html>", 9990001, TODAY)


# --- the Garante: the search --------------------------------------------------------------

def test_the_cards_of_a_results_page():
    found = garante.read_results(page("garante_results.html"))
    assert found.totale == 2
    assert [c.docweb for c in found.risultati] == [9990001, 9990010]
    first = found.risultati[0]
    assert first.titolo == "Provvedimento del 14 maggio 2024" and first.data == "2024-05-14"
    assert first.tipologia == "Ordinanza ingiunzione o revoca" and first.argomenti == ("Informativa", "Marketing")
    assert first.estratto.startswith("o del 14 maggio 2024 Registro dei provvedimenti n. 301")
    assert found.risultati[1].to_dict() == {
        "docweb": 9990010, "titolo": "Parere su uno schema di decreto di prova - 2 febbraio 2024",
        "data": "2024-02-02", "tipologia": "Parere del Garante",
        "estratto": "[doc. web n. 9990010] Parere su uno schema di decreto di prova"}


def test_nothing_found_is_said_by_the_portal_in_words():
    assert garante.read_results(page("garante_no_results.html")) == garante.SearchPage(0, [])


def test_a_results_page_the_reader_does_not_know_is_an_error():
    with pytest.raises(garante.SourceChanged):
        garante.read_results("<html><body><div class='risultati'></div></body></html>")


def test_the_search_sends_a_family_whole_and_the_dates_as_the_form_reads_them():
    ids = garante.kind_ids(None)
    assert ids[0] == "10533" and "10527" in ids and "2024563" in ids and "10490" not in ids
    assert garante.kind_ids("10527") == ["10527"]
    params = garante.search_params('"Registro dei provvedimenti n. 301 del"', [], "2024-05-14", "2024-05-14", 1)
    prefix = "_g_gpdp5_search_GGpdp5SearchPortlet_"
    assert params[prefix + "text"] == '"Registro dei provvedimenti n. 301 del"'
    assert params[prefix + "dataInizio"] == params[prefix + "dataFine"] == "2024-05-14"
    assert params[prefix + "idsTipologia"] == "" and params[prefix + "cur"] == "1"


def test_the_kinds_offered_are_the_measures_and_the_other_soft_law():
    offered = garante.kinds()
    assert offered[0] == {"id": "10533", "nome": "Provvedimenti (tutti i tipi)"}
    names = {kind["nome"] for kind in offered}
    assert {"Linee guida", "Parere del Garante", "Ordinanza ingiunzione o revoca", "FAQ", "Regole deontologiche"} <= names
    assert not names & {"Comunicato stampa", "Newsletter", "Rassegna stampa"}
    assert garante.OFFERED == {kind["id"] for kind in offered}


# --- CONSOB: the list ---------------------------------------------------------------------

def test_the_results_of_the_bollettino():
    found = consob.read_results(page("consob_results.html"))
    assert found.totale == 5
    # one line per page: the delibera listed twice is one, and so is the address outside the Bollettino
    assert [r.pagina for r in found.risultati] == [
        "delibera-n-29001", "comunicazione-n.-7/26-del-4-giugno-2026", "comunicazione-quesito-n.-0045001",
        "richiamo-di-attenzione-n-2-26-del-9-giugno-2026", "comunicazione-comunicazione-cg-n.-0-41", None]
    assert [r.identita and r.identita.key() for r in found.risultati] == [
        "consob:delibera:2026-06-03:29001", "consob:comunicazione:2026-06-04:7/26",
        "consob:comunicazione:2026-06-08:0045001", "consob:richiamo_attenzione:2026-06-09:2/26",
        # G-753: a document with no number, by its page; what it is from the start of its title
        "consob:pagina:comunicazione-comunicazione-cg-n.-0-41",
        "consob:delibera:2026-06-03:29002"]
    avviso = found.risultati[4].identita
    assert (avviso.genere, avviso.data, avviso.numero) == ("avviso", "2026-06-10", None)
    first = found.risultati[0]
    assert first.titolo.startswith("Delibera n. 29001, approvazione") and "Nota" not in first.titolo
    assert first.data == "2026-06-03" and first.data_pubblicazione == "2026-06-05"
    assert first.url == "https://www.consob.it/web/area-pubblica/-/delibera-n-29001"
    # an address that is not the Bollettino's is never passed on
    assert found.risultati[-1].url is None


def test_no_result_is_a_search_page_with_no_list():
    assert consob.read_results(page("consob_no_results.html")) == consob.SearchPage(0, [])


def test_a_list_that_does_not_state_its_total_says_so():
    untold = page("consob_results.html").replace("5 Risultati trovati - Visualizzati: 1-50", "Documenti")
    found = consob.read_results(untold)
    assert found.totale is None and len(found.risultati) == 6


def test_a_search_page_the_reader_does_not_know_is_an_error():
    with pytest.raises(consob.SourceChanged):
        consob.read_results("<html><body><h1>Sito in manutenzione</h1></body></html>")


@pytest.mark.parametrize("title,expected", [
    ("Delibera n. 23623, approvazione del documento", ("delibera", "23623")),
    ("Comunicazione n.  0104578/24 del 14 novembre 2024", ("comunicazione", "0104578/24")),
    ("Comunicazione n. dem/6064293 del 28-7-2006", ("comunicazione", "DEM/6064293")),
    ("Richiamo di attenzione n. 1/25 dell'11 febbraio 2025", ("richiamo_attenzione", "1/25")),
    ("Avviso Consob del 9 maggio 2025 (1)", None),
    ("Comunicazione congiunta Banca d'Italia/Consob del 6 marzo 2025", None),
    ("Delibera n. 23256-1", None),          # not a number a delibera has
    ("Delibera n. 0123", None),
    ("Comunicazione n. DEM", None),         # no digit: not a number
    ("Orientamenti: Delibera n. 5", None),  # the title must open with it
])
def test_a_title_names_a_kind_and_a_number_or_no_identity(title, expected):
    assert consob.designation(title) == expected


@pytest.mark.parametrize("href", [
    "http://www.consob.it/web/area-pubblica/-/delibera-n-1",
    "https://www.consob.it.evil.example/web/area-pubblica/-/delibera-n-1",
    "https://www.consob.it/web/consob/-/delibera-n-1",
    "https://www.consob.it/web/area-pubblica/-/../../login",
    "https://www.consob.it/web/area-pubblica/-/Delibera%20n-1",
    "https://www.consob.it/web/area-pubblica/-/",
    "javascript:alert(1)",
])
def test_only_a_page_of_the_bollettino_is_one(href):
    assert consob.page_of(href) == (None, None)


def test_the_search_asks_fifty_a_page_of_one_kind():
    params = consob.search_params("23623", "delibere", None, None, 2)
    prefix = "_it_consob_BollettinoRicercaPortlet_"
    assert params[prefix + "keywords"] == "23623" and params[prefix + "tipologia"] == "delibera"
    assert params[prefix + "startDate"] == "" and params[prefix + "delta"] == "50" and params[prefix + "cur"] == "2"
    assert set(consob.LIST_OF.values()) <= set(consob.TIPOLOGIE)
    assert [kind["id"] for kind in consob.kinds()] == list(consob._KIND_NAMES)


# --- CONSOB: a document -------------------------------------------------------------------

def test_a_document_of_the_bollettino_is_its_element_whole():
    measure = consob.read_document(page("consob_document.html"), "comunicazione-n.-7/26-del-4-giugno-2026")
    assert measure.identita is None and measure.intestazione is None  # the list says who it is, not the page
    assert measure.titolo == "Comunicazione n. 7/26 del 4 giugno 2026"
    assert measure.testo.startswith("Comunicazione n. 7/26 del 4 giugno 2026\n\nOggetto: Informativa sulle operazioni di prova")
    assert "ATTENZIONE: la Consob evidenzia che l’operazione può comportare effetti diluitivi1.\n\nPremessa\n\nRichieste di informazioni:\n\nla descrizione dell’operazione;\n\ni rischi connessi." in measure.testo
    assert measure.testo.endswith("IL PRESIDENTE\n\n1 Si veda il principio contabile applicabile.")
    assert "Indietro" not in measure.testo and "Bollettino" not in measure.testo and "Footer" not in measure.testo
    assert measure.fonte["url"] == "https://www.consob.it/web/area-pubblica/-/comunicazione-n.-7/26-del-4-giugno-2026"


def test_a_document_with_no_number_read_alone_is_identified_by_its_page_and_the_day_it_bears():
    avviso = (page("consob_document.html")
              .replace('data-analytics-asset-title="Comunicazione n. 7/26 del 4 giugno 2026"',
                       'data-analytics-asset-title="Avviso Consob del 10 giugno 2026"'))
    measure = consob.read_document(avviso, "avviso-consob-del-10-giugno-2026")
    assert measure.identita == Identity("consob", None, "2026-06-10", pagina="avviso-consob-del-10-giugno-2026", genere="avviso")
    assert measure.data == "2026-06-10"


@pytest.mark.parametrize("title,genere", [
    ("Avviso Consob del 9 maggio 2025 in merito", "avviso"),
    ("Orientamenti di vigilanza Consob-Banca d'Italia del 23 marzo 2026", "orientamenti"),
    ("Comunicazione congiunta Banca d'Italia/Consob del 6 marzo 2025", "comunicazione_congiunta"),
    ("Documento di consultazione del 1° luglio 2025", "documento"),
])
def test_what_a_document_with_no_number_is_comes_from_a_closed_list(title, genere):
    assert consob.genere_of(title) == genere


def test_the_day_a_title_bears():
    assert consob.day_in_title("Avviso Consob del 1° luglio 2025") == "2025-07-01"
    assert consob.day_in_title("Comunicazione n. 0076896 dell'8 agosto 2025") == "2025-08-08"
    assert consob.day_in_title("Avviso Consob del 31 febbraio 2025") is None
    assert consob.day_in_title("Orientamenti ESMA") is None


def test_a_page_with_no_document_element_is_an_error():
    with pytest.raises(consob.SourceChanged):
        consob.read_document("<html><body><div class='journal-content-article' data-analytics-asset-title='Footer'>x</div></body></html>", "x")
