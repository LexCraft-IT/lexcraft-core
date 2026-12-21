"""Where each comma of an article begins in its served text (rifinitura R2, G-809).

The texts are public statutes, shortened; the served text is shaped as the HTML extractor
shapes it (a code's commi and the items of its lists both separated by an empty line), the
export's rendering as `akn_parser` renders it (commi apart, items of a list on single lines).
"""
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from visualex_api.services import akn_fetch
from visualex_api.services.comma_starts import comma_openings, fold, locate_commas

#: The real ones: the suite puts a «none kept» and a no-op in their place (conftest).
REAL_CACHED_ACT_INDEX = akn_fetch.cached_act_index
REAL_WARM_ACT_INDEX = akn_fetch.warm_act_index

# art. 163 c.p.c., shortened: four commi, the third holding a list of seven items.
CPC_163_SERVED = (
    "Art. 163. \n\n (Contenuto della citazione). \n\n"
    " La domanda si propone mediante citazione a comparire a udienza fissa. \n\n"
    " Il presidente del tribunale stabilisce al principio dell'anno giudiziario i giorni. \n\n"
    " L'atto di citazione deve contenere: \n\n"
    " 1° l'indicazione del tribunale davanti al quale la domanda è proposta; \n\n"
    " 2° il nome, il cognome e la residenza dell'attore; ((178))\n\n"
    " 3-bis) l'indicazione dell'assolvimento degli oneri; (171) (173) \n\n"
    " 7) l'indicazione del giorno dell'udienza di comparizione. \n\n"
    " L'atto di citazione, sottoscritto a norma dell'art. 125, è consegnato all'ufficiale giudiziario."
)
CPC_163_AKN = (
    "### Art. 163\n\nArt. 163.\n(Contenuto della citazione).\n\n"
    "La domanda si propone mediante citazione a comparire a udienza fissa.\n\n"
    "Il presidente del tribunale stabilisce al principio dell'anno giudiziario i giorni.\n\n"
    "L'atto di citazione deve contenere:\n"
    "1° l'indicazione del tribunale davanti al quale la domanda e' proposta;\n"
    "2° il nome, il cognome e la residenza dell'attore; 178\n"
    "3-bis) l'indicazione dell'assolvimento degli oneri; (171) (173)\n"
    "7) l'indicazione del giorno dell'udienza di comparizione.\n\n"
    "L'atto di citazione, sottoscritto a norma dell'art. 125, e' consegnato all'ufficiale giudiziario.\n\n"
    "--------------\nAGGIORNAMENTO (67)\nLa L. 26 novembre 1990, n. 353 ha disposto: che le disposizioni si applicano."
)

# art. 1 l. 241/1990, shortened: the act prints its numbers, one comma inserted between (( )).
L241_1_SERVED = (
    "Art. 1\n(Principi generali dell'attività amministrativa)\n\n"
    "1. L'attività amministrativa persegue i fini determinati dalla legge.\n\n"
    "1-bis. La pubblica amministrazione agisce secondo le norme di diritto privato.\n\n"
    "2. La pubblica amministrazione non può aggravare il procedimento.\n\n"
    "((2-bis. I rapporti tra il cittadino e la pubblica amministrazione sono improntati alla buona fede))"
)
L241_1_AKN = (
    "### Art. 1. (Principi generali dell'attivita' amministrativa)\n\n"
    "1. L'attivita' amministrativa persegue i fini determinati dalla legge.\n\n"
    "1-bis. La pubblica amministrazione agisce secondo le norme di diritto privato.\n\n"
    "2. La pubblica amministrazione non puo' aggravare il procedimento.\n\n"
    "2-bis. I rapporti tra il cittadino e la pubblica amministrazione sono improntati alla buona fede"
)


def _check_slices(text, found):
    projection = text.replace("\n", "")
    for comma in found:
        assert text[comma["inizio"]:].startswith(comma["testo"])
        assert projection[comma["inizio_proiezione"]:].startswith(comma["testo"].replace("\n", ""))


def test_a_list_is_not_a_comma():
    found = locate_commas(CPC_163_SERVED, comma_openings(CPC_163_AKN))
    assert [(c["numero"], c["testo"]) for c in found] == [
        ("1", "La domanda si propone me"),
        ("2", "Il presidente del tribun"),
        ("3", "L'atto di citazione deve"),
        ("4", "L'atto di citazione, sot"),
    ]
    _check_slices(CPC_163_SERVED, found)


# art. 1453 c.c.: the codice civile's export puts the rubrica on a block of its own.
CC_1453_SERVED = (
    "Art. 1453. \n\n (Risolubilità del contratto per inadempimento). \n\n"
    " Nei contratti con prestazioni corrispettive, quando uno dei contraenti non adempie le sue obbligazioni,"
    " l'altro può a sua scelta chiedere l'adempimento o la risoluzione del contratto. \n\n"
    " La risoluzione può essere domandata anche quando il giudizio è stato promosso per ottenere l'adempimento. \n\n"
    " Dalla data della domanda di risoluzione l'inadempiente non può più adempiere la propria obbligazione."
)
CC_1453_AKN = (
    "### Art. 1453\n\nArt. 1453.\n\n(Risolubilita' del contratto per inadempimento).\n\n"
    "Nei contratti con prestazioni corrispettive, quando uno dei contraenti non adempie le sue obbligazioni,"
    " l'altro puo' a sua scelta chiedere l'adempimento o la risoluzione del contratto.\n\n"
    "La risoluzione puo' essere domandata anche quando il giudizio e' stato promosso per ottenere l'adempimento.\n\n"
    "Dalla data della domanda di risoluzione l'inadempiente non puo' piu' adempiere la propria obbligazione."
)


def test_a_rubrica_on_a_block_of_its_own_is_not_a_comma():
    found = locate_commas(CC_1453_SERVED, comma_openings(CC_1453_AKN))
    assert [(c["numero"], c["testo"]) for c in found] == [
        ("1", "Nei contratti con presta"),
        ("2", "La risoluzione può esser"),
        ("3", "Dalla data della domanda"),
    ]
    _check_slices(CC_1453_SERVED, found)


def test_a_rubrica_rewritten_by_an_amendment_is_not_a_comma():
    # art. 2380-bis c.c., shortened: the export drops the markers and leaves «). .»
    akn = ("### Art. 2380-bis\n\nArt. 2380-bis.\n\n(Amministrazione della societa'). .\n\n"
           "La gestione dell'impresa spetta esclusivamente agli amministratori.\n\n"
           "L'amministrazione della societa' puo' essere affidata anche a non soci.")
    served = ("Art. 2380-bis. \n\n(( (Amministrazione della società).)). \n\n"
              "((La gestione dell'impresa spetta esclusivamente agli amministratori. \n\n"
              " L'amministrazione della società può essere affidata anche a non soci.))")
    found = locate_commas(served, comma_openings(akn))
    assert [c["testo"] for c in found] == ["((La gestione dell'impre", "L'amministrazione della "]


def test_a_rubrica_with_brackets_inside_is_still_a_rubrica():
    akn = "### Art. 8\n\nArt. 8.\n\n(Effetti (della sentenza)).\n\nPrimo comma del testo qui."
    served = "Art. 8. \n\n (Effetti (della sentenza)). \n\n Primo comma del testo qui."
    assert [c["testo"] for c in locate_commas(served, comma_openings(akn))] == ["Primo comma del testo qu"]
    assert locate_commas(served, [fold("Effetti (della sentenza)"), fold("Primo comma del testo")]) is None


def test_a_printed_comma_between_markers_is_not_a_rubrica():
    served = "Art. 3\n\n1. Testo del primo comma.\n\n((2. Testo del secondo comma.))"
    found = locate_commas(served, [fold("1. Testo del primo comma"), fold("2. Testo del secondo comma")])
    assert [c["numero"] for c in found] == ["1", "2"]


def test_a_start_on_a_rubrica_is_never_given():
    served = "Art. 7. \n\n (Rubrica lunga dell'articolo). \n\n Primo comma del testo qui."
    assert locate_commas(served, [fold("Rubrica lunga dell'articolo"), fold("Primo comma del testo")]) is None


def test_a_served_block_that_reads_as_a_comma_and_is_not_a_start_says_nothing():
    # the Costituzione's export does not part its commi: one opening, four commi served
    served = ("Art. 24\n\nTutti possono agire in giudizio per la tutela dei propri diritti.\n\n"
              "La difesa è diritto inviolabile in ogni stato e grado del procedimento.")
    assert locate_commas(served, [fold("Tutti possono agire in giudizio per la tutela")]) is None


def test_an_export_that_parts_the_items_of_a_list_says_nothing():
    akn = "### Art. 640\n\nArt. 640.\n(Truffa).\n\nChiunque inganna e' punito.\n\nLa pena e' maggiore:\n\n1° se il fatto e' commesso a danno dello Stato;"
    assert comma_openings(akn) is None


def test_a_comma_opening_in_brackets_inserted_later_is_a_comma():
    # «((Contro l'ordinanza …))» (art. 669-terdecies c.p.c.): the export drops the markers
    akn = "### Art. 9\n\nArt. 9.\n(Reclamo).\n\nContro l'ordinanza e' ammesso reclamo.\n\nIl reclamo si propone."
    served = "Art. 9. \n\n (Reclamo). \n\n ((Contro l'ordinanza è ammesso reclamo.)) \n\n Il reclamo si propone."
    assert [c["testo"] for c in locate_commas(served, comma_openings(akn))] == [
        "((Contro l'ordinanza è a", "Il reclamo si propone."]


def test_the_numbers_the_act_prints():
    found = locate_commas(L241_1_SERVED, comma_openings(L241_1_AKN))
    assert [c["numero"] for c in found] == ["1", "1-bis", "2", "2-bis"]
    assert found[3]["testo"] == "((2-bis. I rapporti tra "
    _check_slices(L241_1_SERVED, found)


def test_the_heading_and_the_update_notes_are_not_commi():
    openings = comma_openings(CPC_163_AKN)
    assert len(openings) == 4
    assert openings[0].startswith(fold("La domanda"))
    assert not any("aggiornamento" in o for o in openings)
    assert comma_openings(None) is None
    assert comma_openings("### Art. 5\n\nArt. 5.\n(Rubrica).") is None


def test_a_comma_the_export_left_out_says_nothing():
    """An inserted comma outside the export's paragraphs would shift every number after it."""
    without = L241_1_AKN.rsplit("\n\n", 1)[0]
    assert locate_commas(L241_1_SERVED, comma_openings(without)) is None


def test_an_opening_not_in_the_served_text_says_nothing():
    other = CPC_163_AKN.replace("Il presidente del tribunale", "Il giudice istruttore")
    assert locate_commas(CPC_163_SERVED, comma_openings(other)) is None


def test_an_opening_only_inside_a_line_is_not_a_start():
    served = "Art. 9. \n\n (Rubrica). \n\n Il giudice decide. Il giudice provvede con ordinanza. \n\n Altro comma qui."
    akn = "### Art. 9\n\nArt. 9.\n(Rubrica).\n\nIl giudice decide. Il giudice provvede con ordinanza.\n\nIl giudice provvede con ordinanza e poi."
    assert locate_commas(served, comma_openings(akn)) is None


def test_a_short_opening_is_never_looked_for():
    assert locate_commas("Art. 1\n\nAbc.", ["abc"]) is None


def test_offsets_count_utf16_and_the_projection():
    served = "Art. 2\n(Rubrica 𝔄)\n\n1. Primo comma del testo.\n\n2. Secondo comma del testo."
    akn = "### Art. 2. (Rubrica)\n\n1. Primo comma del testo.\n\n2. Secondo comma del testo."
    found = locate_commas(served, comma_openings(akn))
    python_index = served.index("2. Secondo")
    assert found[1]["inizio"] == python_index + 1  # the astral character is two UTF-16 units
    assert found[1]["inizio_proiezione"] == python_index + 1 - served[:python_index].count("\n")


def test_the_index_keeps_the_openings_only():
    act = SimpleNamespace(
        title="T", order=["163"], structure="component", articles={"163": CPC_163_AKN}, dates={},
        parts={"CODICE": SimpleNamespace(order=["163"], articles={"163": CPC_163_AKN}, dates={})},
        rubriche=lambda part=None: {}, abrogati=lambda part=None: [])
    index = akn_fetch._to_index(act, "X", "19401028")
    assert index.commi == {"163": comma_openings(CPC_163_AKN)}
    assert index.parts_commi == {"CODICE": {"163": comma_openings(CPC_163_AKN)}}
    assert all(len(o) <= 48 for o in index.commi["163"])
    assert "commi" not in str(index.parts_detail)


def _nv(**over):
    base = dict(numero_articolo="163", data_versione=None, versione=None, parte=None,
                urn="https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1940-10-28;1443:1~art163",
                norma=SimpleNamespace(url="https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1940-10-28;1443"))
    base.update(over)
    return SimpleNamespace(**base)


@pytest.mark.asyncio
async def test_the_read_carries_the_starts_from_a_kept_index():
    import app
    index = akn_fetch.AktIndex(title="T", commi={"163": comma_openings(CPC_163_AKN)})
    with patch.object(akn_fetch, "cached_act_index", new=AsyncMock(return_value=index)) as kept:
        found = await app._comma_starts_for(_nv(), CPC_163_SERVED)
    assert [c["numero"] for c in found] == ["1", "2", "3", "4"]
    # both spellings of the act's address are tried, the article's annex first
    assert kept.await_args.args[0][0].endswith(";1443:1")


@pytest.mark.asyncio
async def test_a_part_other_than_the_dominant_one_is_tried():
    import app
    index = akn_fetch.AktIndex(title="T", commi={"1": comma_openings(CPC_163_AKN)},
                               parts_commi={"Dispositivo": {"1": comma_openings(L241_1_AKN)}})
    with patch.object(akn_fetch, "cached_act_index", new=AsyncMock(return_value=index)):
        found = await app._comma_starts_for(_nv(numero_articolo="1"), L241_1_SERVED)
    assert [c["numero"] for c in found] == ["1", "1-bis", "2", "2-bis"]


@pytest.mark.asyncio
async def test_a_cold_index_is_fetched_apart_and_the_read_goes_without():
    import app
    warmed = []
    with patch.object(akn_fetch, "cached_act_index", new=AsyncMock(return_value=None)), \
            patch.object(akn_fetch, "warm_act_index", side_effect=warmed.append):
        assert await app._comma_starts_for(_nv(), CPC_163_SERVED) is None
    assert len(warmed) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("over", [
    {"data_versione": "2010-01-01"},
    {"versione": "originale"},
    {"numero_articolo": None},
])
async def test_only_the_text_in_force(over):
    import app
    kept = AsyncMock()
    with patch.object(akn_fetch, "cached_act_index", new=kept):
        assert await app._comma_starts_for(_nv(**over), CPC_163_SERVED) is None
    kept.assert_not_awaited()


@pytest.mark.asyncio
async def test_never_the_akn_fallback_text():
    import app
    from visualex_api.services.normattiva_scraper import AknArticleText
    kept = AsyncMock()
    with patch.object(akn_fetch, "cached_act_index", new=kept):
        assert await app._comma_starts_for(_nv(), AknArticleText(CPC_163_AKN)) is None
    kept.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_kept_index_is_read_without_a_request(tmp_path, monkeypatch):
    monkeypatch.setenv("AKN_ENABLED", "true")
    akn_fetch._memory.clear()
    key = ("https://x/act", akn_fetch._today_vigenza(), "index")
    akn_fetch._memory[key] = akn_fetch.AktIndex(title="T", commi={"1": ["abcdefg"]})
    try:
        assert (await REAL_CACHED_ACT_INDEX([None, "https://x/act"])).commi == {"1": ["abcdefg"]}
        persistent = SimpleNamespace(get=AsyncMock(return_value=None))
        with patch.object(akn_fetch, "get_cache_manager",
                          return_value=SimpleNamespace(get_persistent=lambda name: persistent)):
            assert await REAL_CACHED_ACT_INDEX(["https://y/act"]) is None
    finally:
        akn_fetch._memory.clear()


# --- the independent review's cases ---------------------------------------------------------

def test_a_first_comma_the_export_left_out_says_nothing():
    """A first comma missing from the export would make the second the first (review B1)."""
    served = ("Art. 5. \n\n (Rubrica). \n\n ((COMMA ABROGATO DALLA L. 28 DICEMBRE 2005, N. 262)). \n\n"
              " Il secondo comma del testo qui. \n\n Il terzo comma del testo qui.")
    akn = "### Art. 5\n\nArt. 5.\n\n(Rubrica).\n\nIl secondo comma del testo qui.\n\nIl terzo comma del testo qui."
    assert locate_commas(served, comma_openings(akn)) is None


def test_one_heading_and_one_rubrica_are_dropped_no_more():
    """A first comma that reads like a rubrica or a heading stays an opening (review B1)."""
    akn = ("### Art. 5\n\nArt. 5.\n(Rubrica).\n(Omissis del primo comma).\n\n"
           "Art. 5 della legge citata si applica.\n\nIl terzo comma del testo qui.")
    openings = comma_openings(akn)
    assert openings[0].startswith(fold("Omissis del primo"))
    assert openings[1].startswith(fold("Art. 5 della legge"))


@pytest.mark.parametrize("sign", ["a.", "1.", "-"])
def test_items_parted_by_the_export_whatever_their_sign_say_nothing(sign):
    """A block after one closed by «:» or «;» is an item, never a comma (review B3)."""
    akn = (f"### Art. 9\n\nArt. 9.\n(Rubrica).\n\nLa pena e' aumentata nei casi seguenti:\n\n"
           f"{sign} se il fatto e' commesso di notte;\n\n{sign} se il fatto e' commesso con violenza.\n\n"
           "Il giudice tiene conto della recidiva.")
    assert comma_openings(akn) is None


def test_a_note_number_left_by_the_export_does_not_hide_a_semicolon():
    akn = ("### Art. 9\n\nArt. 9.\n(Rubrica).\n\nLa pena e' aumentata se il fatto e' commesso di notte; 178\n\n"
           "se il fatto e' commesso con violenza.")
    assert comma_openings(akn) is None


def test_many_commi_are_located_in_one_pass():
    """UTF-16 and projection offsets in one pass: 900 commi of a long text stay fast (review S1)."""
    import time
    paragraphs = [f"{n}. Testo del comma numero {n} con qualche parola in più, e 𝔄." for n in range(1, 901)]
    served = "Art. 1\n(Rubrica)\n\n" + "\n\n".join(paragraphs)
    akn = "### Art. 1. (Rubrica)\n\n" + "\n\n".join(paragraphs)
    began = time.perf_counter()
    found = locate_commas(served, comma_openings(akn))
    assert time.perf_counter() - began < 2.0
    assert len(found) == 900 and found[-1]["numero"] == "900"
    units = served.encode("utf-16-le")
    projection = served.replace("\n", "").encode("utf-16-le")
    for comma in found[-3:]:  # the offsets count UTF-16 units, as the browser does
        assert units[2 * comma["inizio"]:].decode("utf-16-le").startswith(comma["testo"])
        assert projection[2 * comma["inizio_proiezione"]:].decode("utf-16-le").startswith(comma["testo"])
    last = served.index("900. Testo")
    assert found[-1]["inizio"] == last + 899  # one astral character in each comma before it


# --- only the text in force (review B2) ----------------------------------------------------

from app import _served_in_force  # noqa: E402


@pytest.mark.parametrize("validity,extra,upcoming,expected", [
    ({"state": "current"}, {}, False, True),
    ({"state": "current"}, {}, True, False),                    # the later text asked for
    ({"state": "not_yet"}, {"not_in_force": True}, False, False),  # nothing in force today
    ({"state": "not_yet"}, {}, False, False),                   # a later text served unannounced
    ({"state": "historical"}, {}, False, False),
    (None, {}, False, False),                                   # the page states no window
])
def test_the_text_in_force_is_the_one_the_page_states_current(validity, extra, upcoming, expected):
    assert _served_in_force(validity, extra, upcoming) is expected


@pytest.mark.asyncio
async def test_the_page_extras_carry_the_starts_only_for_the_text_in_force():
    import app
    from visualex_api.services.normattiva_scraper import NormattivaScraper
    scraper = NormattivaScraper.__new__(NormattivaScraper)
    scraper.cache = None
    index = akn_fetch.AktIndex(title="T", commi={"163": comma_openings(CPC_163_AKN)})
    with patch.object(akn_fetch, "cached_act_index", new=AsyncMock(return_value=index)):
        fields = await app.NormaController._page_extras_for(scraper, _nv(), None, CPC_163_SERVED, in_force=True)
        assert [c["numero"] for c in fields["commi"]] == ["1", "2", "3", "4"]
        fields = await app.NormaController._page_extras_for(scraper, _nv(), None, CPC_163_SERVED, in_force=False)
        assert "commi" not in fields
        fields = await app.NormaController._page_extras_for(scraper, _nv(parte="2"), None, CPC_163_SERVED, in_force=True)
        assert "commi" not in fields and fields["testo_parziale"] is True
    with patch.object(akn_fetch, "cached_act_index", new=AsyncMock(side_effect=RuntimeError("boom"))):
        fields = await app.NormaController._page_extras_for(scraper, _nv(), None, CPC_163_SERVED, in_force=True)
        assert "commi" not in fields


# --- the background fetch (review S2, S3) ---------------------------------------------------

@pytest.fixture
def real_warm(monkeypatch):
    """The real warm-up, with `fetch_act_index` in the test's hands."""
    monkeypatch.setenv("AKN_ENABLED", "true")
    akn_fetch._warm_failed.clear()
    yield
    akn_fetch._warm_failed.clear()




@pytest.mark.asyncio
async def test_a_failed_warm_up_is_not_asked_again_at_once(real_warm):
    import asyncio
    calls = []

    async def fails(norma, data_vigenza=None):
        calls.append(norma.url)
        return None

    with patch.object(akn_fetch, "fetch_act_index", new=fails):
        REAL_WARM_ACT_INDEX("https://x/act:2")
        await asyncio.sleep(0)
        while akn_fetch._warming:
            await asyncio.sleep(0)
        REAL_WARM_ACT_INDEX("https://x/act:2")
        await asyncio.sleep(0)
    assert calls == ["https://x/act:2"]  # the second read did not ask again


@pytest.mark.asyncio
async def test_a_warm_up_that_raises_is_read_and_remembered(real_warm):
    import asyncio

    async def raises(norma, data_vigenza=None):
        raise OSError("down")

    with patch.object(akn_fetch, "fetch_act_index", new=raises):
        REAL_WARM_ACT_INDEX("https://x/act")
        while akn_fetch._warming or not akn_fetch._warm_failed:
            await asyncio.sleep(0)
    assert ("https://x/act", akn_fetch._today_vigenza()) in akn_fetch._warm_failed


def test_no_warm_up_without_a_loop_or_with_the_export_off(real_warm, monkeypatch):
    REAL_WARM_ACT_INDEX("https://x/act")  # no running loop: nothing, no error
    monkeypatch.setenv("AKN_ENABLED", "false")
    REAL_WARM_ACT_INDEX("https://x/act")
    assert not akn_fetch._warming


def test_a_stored_index_with_a_key_this_version_does_not_know_still_reads():
    index = akn_fetch._index_from({"title": "T", "keys": ["1"], "a_later_key": {},
                                   "format": akn_fetch.INDEX_FORMAT})
    assert index.keys == ["1"] and index.commi == {}


@pytest.mark.parametrize("stored", [
    {"title": "T", "keys": ["1"]},                    # stored before the format: no commi
    {"title": "T", "keys": ["1"], "format": 0},
    {"title": "T", "keys": ["1"], "format": "1"},
])
def test_an_index_of_an_earlier_format_counts_as_absent(stored):
    assert akn_fetch._index_from(stored) is None


def test_a_new_index_carries_the_format():
    act = SimpleNamespace(title="T", order=[], structure="flat", articles={}, dates={}, parts={},
                          rubriche=lambda part=None: {}, abrogati=lambda part=None: [])
    assert akn_fetch._to_index(act, "X", "1").format == akn_fetch.INDEX_FORMAT


@pytest.mark.asyncio
async def test_an_index_of_an_earlier_format_is_fetched_again(monkeypatch):
    """The day of the upgrade: the index stored that morning has no commi and is not served."""
    monkeypatch.setenv("AKN_ENABLED", "true")
    akn_fetch._memory.clear()
    old = {"title": "T", "keys": ["1"], "rubriche": {}}
    persistent = SimpleNamespace(get=AsyncMock(return_value=old), set=AsyncMock())
    fresh = akn_fetch.AktIndex(title="T", keys=["1"], commi={"1": ["abcdefg"]}, format=akn_fetch.INDEX_FORMAT)
    try:
        with patch.object(akn_fetch, "get_cache_manager",
                          return_value=SimpleNamespace(get_persistent=lambda name: persistent)), \
                patch.object(akn_fetch, "_fetch_and_parse", new=AsyncMock(return_value=fresh)) as fetched:
            assert await REAL_CACHED_ACT_INDEX(["https://z/act"]) is None
            assert (await akn_fetch.fetch_act_index(SimpleNamespace(url="https://z/act"))).commi == {"1": ["abcdefg"]}
        fetched.assert_awaited_once()
        assert persistent.set.await_args.args[1]["format"] == akn_fetch.INDEX_FORMAT
    finally:
        akn_fetch._memory.clear()
