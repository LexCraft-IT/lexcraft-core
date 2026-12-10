"""giustizia-amministrativa.it: the search form, the result list and the document (the CdS/TAR
design note of 12 October 2026). Synthetic pages in the source's shapes; no real decision."""
from pathlib import Path

import pytest

from visualex_api.services.decisions import giustizia_amministrativa as ga
from visualex_api.services.decisions.giustizia_amministrativa import (
    GiustiziaAmministrativaReader,
    SourceChanged,
    document_format,
    read_document,
    read_results,
    read_search_form,
    search_fields,
)

FIX = Path(__file__).parent / "fixtures" / "decisions"
PAGE = (FIX / "ga_search_page.html").read_text(encoding="utf-8")
RESULTS = (FIX / "ga_results.html").read_text(encoding="utf-8")
DOCUMENT = (FIX / "ga_document.xml").read_text(encoding="utf-8")
RENDERED = (FIX / "ga_document_rendered.html").read_text(encoding="utf-8")
# the answer to a search that found nothing: the form, then the banner
NOTHING = PAGE.replace("</form></body>", ('<div class="results__heading"><div class="banner__noresult" role="alert">\n<p class="banner__noresult-text">\n'
           '0<span>&#32;risultati trovati!</span>\n</p>\n</div></div></form></body>'))
PREFIX = "_decisioni_pareri_web_DecisioniPareriWebPortlet_INSTANCE_Test123_"


def test_the_form_is_read_from_the_page_with_its_action_and_prefix():
    form = read_search_form(PAGE)
    assert form.prefix == PREFIX
    assert form.action.startswith("https://www.giustizia-amministrativa.it/it/web/guest/decisione-e-pareri?")
    assert form.action.endswith(f"&{PREFIX}jakarta.portlet.action=search")
    # with the ampersands written as entities, the same action
    assert read_search_form(PAGE.replace("&p_p", "&amp;p_p").replace("&_dec", "&amp;_dec")).action == form.action


@pytest.mark.parametrize("page", [
    "<html><body>manutenzione</body></html>",
    PAGE.replace("form-provvedimenti", "altro"),
    PAGE.replace("https://www.giustizia-amministrativa.it/it/web/guest/decisione-e-pareri", "https://example.org/x"),
    PAGE.replace("https://www.giustizia-amministrativa.it/it/web/guest/decisione-e-pareri", "http://www.giustizia-amministrativa.it/x"),
    PAGE.replace("portlet.action=search", "portlet.action=altro"),
])
def test_a_page_without_the_known_form_is_a_changed_source(page):
    with pytest.raises(SourceChanged):
        read_search_form(page)


def test_the_search_fields_ask_for_seat_number_and_year_in_the_provv_mode():
    fields = search_fields(read_search_form(PAGE), "Consiglio di Stato", 42, 2099)
    assert fields[f"{PREFIX}sedeProvvedimenti"] == "Consiglio di Stato"
    assert fields[f"{PREFIX}numeroProvvedimenti"] == "42" and fields[f"{PREFIX}DataYearItem"] == "2099"
    assert fields[f"{PREFIX}asSearchMode"] == fields[f"{PREFIX}searchMode"] == "provv"


def test_every_measure_is_listed_with_its_kind_and_link_on_the_document_host():
    results = read_results(RESULTS)
    assert [(r.kind, r.sezione, r.anno, r.numero, r.nrg, r.ecli) for r in results] == [
        ("ORDINANZA CAUTELARE", "SEZIONE 6", 2099, 42, "209900001", "ECLI:IT:CDS:2099:42OCAU"),
        ("SENTENZA", "SEZIONE 6", 2099, 42, "209800002", "ECLI:IT:CDS:2099:42SENT"),
    ]
    assert results[1].sede == "CONSIGLIO DI STATO"
    assert results[1].url.startswith("https://mdp.giustizia-amministrativa.it/visualizza/?")
    assert document_format(results[1].url) == "html"


def test_an_answer_with_no_count_is_a_changed_source_and_a_count_of_zero_is_none():
    with pytest.raises(SourceChanged):
        read_results("<html><body>errore</body></html>")
    with pytest.raises(SourceChanged):
        read_results("<html><body>Nessun risultato trovato</body></html>")
    with pytest.raises(SourceChanged):
        read_results(PAGE)  # the search page served again
    assert read_results(NOTHING) == []
    with pytest.raises(SourceChanged):  # «0» above a list
        read_results(NOTHING + RESULTS[RESULTS.index('<div class="container-fluid'):])


@pytest.mark.parametrize("change", [
    # a row whose link leaves the document host
    lambda page: page.replace('href="https://mdp.giustizia-amministrativa.it/visualizza/?nodeRef=&schema=cds&nrg=209800002',
                              'href="https://example.org/visualizza/?nodeRef=&schema=cds&nrg=209800002'),
    # a row with no number the reader can read
    lambda page: page.replace("numero provv.: <b>209900042</b>", "numero provv.: <b>?</b>", 1),
    # more rows than announced, and fewer
    lambda page: page.replace('summary__count">2<', 'summary__count">1<'),
    lambda page: page.replace('summary__count">2<', 'summary__count">3<'),
    # a count the reader cannot read
    lambda page: page.replace('summary__count">2<', 'summary__count">due<'),
])
def test_a_row_the_reader_cannot_read_is_a_changed_source_never_dropped(change):
    changed = change(RESULTS)
    assert changed != RESULTS
    with pytest.raises(SourceChanged):
        read_results(changed)


def test_a_seat_the_form_does_not_offer_is_a_changed_source():
    form = read_search_form(PAGE)
    assert form.seats == frozenset({"Consiglio di Stato"})
    with pytest.raises(SourceChanged):
        search_fields(form, "Roma", 1, 2020)


def test_an_empty_or_binary_document_is_a_changed_source():
    for body in (b"", b"\x00\x01\x02"):
        with pytest.raises(SourceChanged):
            read_document(body)
        with pytest.raises(SourceChanged):
            ga.published_on(body)


def test_the_count_is_read_quickly_from_a_hostile_page():
    import time
    start = time.perf_counter()
    with pytest.raises(SourceChanged):
        read_results('<div class="results__heading"><strong class="summary__count">' + " " * 50000 + "x</strong></div>")
    assert time.perf_counter() - start < 0.5


def test_results_announced_and_not_read_are_a_changed_source():
    with pytest.raises(SourceChanged):
        read_results('<div class="results__heading"><strong class="summary__count">2</strong> risultati trovati</div>')


def test_the_page_is_read_into_three_blocks_in_its_own_order():
    testo, published = read_document(RENDERED.encode("utf-8"))
    assert published == "2099-02-01"
    assert testo["epigrafe"].split("\n\n") == [
        "N. 00042/2099REG.PROV.COLL.", "N. 00007/2098 REG.RIC.", "REPUBBLICA ITALIANA",
        "IN NOME DEL POPOLO ITALIANO", "Il Consiglio di Stato", "in sede giurisdizionale (Sezione Sesta)",
        "ha pronunciato la presente", "SENTENZA", "sul ricorso proposto da",
        "Alfa Srl, rappresentata da un avvocato;", "contro", "Ministero di prova;", "per la riforma",
        "della sentenza del T.A.R. di prova"]
    assert testo["motivazione"] == "FATTO e DIRITTO\n\n1. Il primo punto: «virgolette», è."
    assert testo["dispositivo"].split("\n\n") == [
        "P.Q.M.", "Il Consiglio di Stato accoglie l'appello.", "Così deciso in Roma il 1° gennaio 2099",
        "Primo Esempio, Presidente", "L'ESTENSORE", "IL PRESIDENTE", "IL SEGRETARIO"]
    every = "".join(testo.values())
    # the head (its loose note, its style) and the comment are not text; a paragraph inside a
    # paragraph is read once
    assert "Pubblicato" not in every and "text-align" not in every and "Written for" not in every
    assert every.count("Primo Esempio") == 1


def test_the_page_changes_no_character_but_ascii_whitespace():
    page = ('<body class="corpo"><p class="registri">N. 1/2099</p>'
            '<p class="popolo">a\u00a0b \t<i>c</i>d<br>e<!-- nota --></p>'
            '<table><tr><td>\u00a0</td><td>f &amp; g</td></tr></table>'
            '<p class="fatto">P.Q.M.</p><p>h\U0001D49C</p></body>')
    testo = ga.text_from_page(page)
    # each paragraph, cell or <br> run is a line; a non-breaking space stays inside a line, a cell
    # of blanks only is no line; an inline element joins its neighbours as it stands
    assert testo == {"motivazione": "N. 1/2099\n\na\u00a0b cd\n\ne\n\nf & g",
                     "dispositivo": "P.Q.M.\n\nh\U0001D49C"}


def test_the_motivazione_opens_at_the_first_visto_and_the_dispositivo_at_the_pqm_heading():
    page = RENDERED.replace('<p class="fatto">FATTO e DIRITTO</p>',
                            '<p class="popolo">Visti gli atti;</p><p class="fatto">FATTO e DIRITTO</p>'
                            '<p class="popolo">Per questi motivi l\'appello va accolto.</p>')
    testo = ga.text_from_page(page)
    assert testo["epigrafe"].endswith("della sentenza del T.A.R. di prova")
    assert testo["motivazione"].startswith("Visti gli atti;")
    assert "\n\nPer questi motivi l'appello va accolto.\n\n" in testo["motivazione"]
    assert testo["dispositivo"].startswith("P.Q.M.")


def test_the_bolzano_sections_german_decision_has_its_own_headings():
    page = ('<body class="corpo"><p class="registri">N. 00001/2099 REG.KOLL.BESCHL</p><p>BESCHLUSS</p>'
            '<p>Nach Einsicht in den Rekurs;</p><p>Begründung.</p><p class="fatto">A.D.G.</p><p>Das Gericht.</p></body>')
    assert ga.text_from_page(page) == {
        "epigrafe": "N. 00001/2099 REG.KOLL.BESCHL\n\nBESCHLUSS",
        "motivazione": "Nach Einsicht in den Rekurs;\n\nBegründung.",
        "dispositivo": "A.D.G.\n\nDas Gericht."}


def test_the_former_xml_gives_its_day_and_no_text():
    # its projection is not the page's, and the notes are anchored to the page's (G-650)
    assert read_document(DOCUMENT.encode("utf-8")) == ({}, "2099-02-01")


def test_the_former_xml_is_read_with_no_dtd_and_no_entity():
    bomb = DOCUMENT.replace('<!DOCTYPE GA SYSTEM "galight3.dtd">',
                            '<!DOCTYPE GA [<!ENTITY x SYSTEM "file:///etc/passwd">]>').replace("FATTO e DIRITTO", "&x;")
    assert "root:" not in "".join(ga._court_xml(bomb.encode("utf-8")).itertext())
    assert read_document(bomb.encode("utf-8")) == ({}, "2099-02-01")


def test_a_rendered_page_without_the_head_note_gives_the_day_of_deposit():
    older = RENDERED.replace("Pubblicato il 01/02/2099", "").replace(
        '<p class="fatto">IL SEGRETARIO</p>',
        '<p class="fatto">DEPOSITATA IN SEGRETERIA</p>\n<p class="fatto">\nIl 03/04/2098\n</p>')
    assert read_document(older.encode("utf-8"))[1] == "2098-04-03"
    undated = RENDERED.replace("Pubblicato il 01/02/2099", "")
    assert read_document(undated.encode("utf-8"))[1] is None


def test_a_day_that_does_not_exist_is_no_day():
    assert read_document(RENDERED.replace("01/02/2099", "31/13/2099").encode("utf-8"))[1] is None
    assert ga.published_on(DOCUMENT.replace("01/02/2099", "30/02/2099")) is None


@pytest.mark.parametrize("body", [
    b"<html><body>altro</body></html>",
    b"<GA><altro/></GA>",
    RENDERED.replace('class="corpo"', 'class="errore"').encode("utf-8"),
    # the same style without the measure's number: an error or an empty document, not a decision
    b'<html><body class="corpo"><p>Documento non trovato</p></body></html>',
    # not UTF-8: a replaced character would be frozen wrong
    RENDERED.encode("latin-1"),
    b"", b"\x00\x01\x02",
])
def test_a_page_that_is_neither_the_rendered_page_nor_the_xml_is_a_changed_source(body):
    with pytest.raises(SourceChanged):
        read_document(body)


class FakeClient:
    def __init__(self, document=RENDERED.encode("utf-8").decode("latin-1")):
        # the client reads the body as latin-1 (one byte, one character): the reader gets the bytes back
        self.calls = []
        self.document = document

    async def request(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs.get("data")))
        if method == "GET" and url == ga.SEARCH_PAGE:
            text = PAGE
        elif method == "POST":
            text = RESULTS
        else:
            text = self.document
        return type("R", (), {"text": text})()


async def test_a_lookup_is_the_page_the_search_and_the_document(monkeypatch):
    client = FakeClient()
    monkeypatch.setattr(ga, "decisions_http_client", client)
    reader = GiustiziaAmministrativaReader()
    results = await reader.search("Consiglio di Stato", 42, 2099)
    sentenza = next(r for r in results if r.kind == "SENTENZA")
    testo, published = await reader.text(sentenza)
    assert testo == read_document(RENDERED.encode("utf-8"))[0] and published == "2099-02-01"
    assert [c[0] for c in client.calls] == ["GET", "POST", "GET"]
    assert client.calls[1][1].endswith("jakarta.portlet.action=search")


async def test_an_answer_to_another_search_is_a_changed_source(monkeypatch):
    # a portal that renamed a field ignores it and lists other measures: never «not found»
    monkeypatch.setattr(ga, "decisions_http_client", FakeClient())
    with pytest.raises(SourceChanged):
        await GiustiziaAmministrativaReader().search("Consiglio di Stato", 43, 2099)


async def test_a_pdf_or_a_foreign_link_is_not_fetched(monkeypatch):
    client = FakeClient()
    monkeypatch.setattr(ga, "decisions_http_client", client)
    pdf = ga.Result("SENTENZA", "CONSIGLIO DI STATO", None, 2026, 1, None, None,
                    "https://mdp.giustizia-amministrativa.it/visualizza/?nomeFile=202600001_11.pdf")
    foreign = ga.Result("SENTENZA", "x", None, 2026, 1, None, None, "https://example.org/?nomeFile=a.html")
    assert await GiustiziaAmministrativaReader().text(pdf) == ({}, None)
    assert await GiustiziaAmministrativaReader().text(foreign) == ({}, None)
    assert client.calls == []


# --- from a result to a decision ---------------------------------------------------------------

def test_the_kind_is_the_eclis_suffix_and_a_parere_is_left_out():
    sentenza, ordinanza = read_results(RESULTS)[1], read_results(RESULTS)[0]
    assert ga.kind_of(sentenza) == "sent" and ga.kind_of(ordinanza) == "ocau"
    assert ga.family_of("senb") == "sentenza" and ga.family_of("ocol") == "ordinanza" and ga.family_of("xyz") is None
    parere = ga.Result("PARERE", "CONSIGLIO DI STATO", None, 2099, 42, None, "ECLI:IT:CDS:2099:42PINTE", sentenza.url)
    assert ga.to_decision(parere, "consiglio_di_stato", None) is None
    assert ga.to_decision(ga.Result("SENTENZA", "x", None, 2099, 42, None, None, sentenza.url), "consiglio_di_stato", None) is None


@pytest.mark.parametrize("raw,section", [
    ("SEZIONE 6", "VI"), ("SEZIONE 1", "I"), ("SEZIONE 2Q", "II-quater"), ("SEZIONE 3B", "III-bis"),
    ("SEZIONE 1T", "I-ter"), ("ADUNANZA PLENARIA", "plenaria"), ("SEZIONE 2X", None), ("altro", None), (None, None),
])
def test_a_section_is_written_as_the_convention_writes_it(raw, section):
    assert ga.section_of(raw) == section


def test_a_result_becomes_a_decision_with_its_kind_section_family_and_source():
    sentenza = read_results(RESULTS)[1]
    decision = ga.to_decision(sentenza, "consiglio_di_stato", None, {"motivazione": "x"}, "2099-02-01")
    assert decision.identita.key() == "consiglio_di_stato:sent:42:2099"
    assert (decision.sezione, decision.tipo, decision.data_deposito) == ("VI", "sentenza", "2099-02-01")
    assert decision.fonte["url"].startswith("https://mdp.giustizia-amministrativa.it/")
    tar = ga.to_decision(sentenza, "tar", "roma")
    assert tar.identita.key() == "tar:roma:sent:42:2099"


def test_the_portal_names_each_seat_its_own_way():
    assert ga.portal_seat("consiglio_di_stato", None) == "Consiglio di Stato"
    assert ga.portal_seat("cgars", None) == "C.G.A.R.S"
    assert ga.portal_seat("tar", "reggio-calabria") == "Reggio Calabria"
