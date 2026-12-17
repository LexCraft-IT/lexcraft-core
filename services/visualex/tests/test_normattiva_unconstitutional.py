"""The judgments of the Corte costituzionale read from an article's update notes (F2, 13/12).

A false «void as a whole» is the worst outcome (a rule in force read as dead): most cases below
are notes that must NOT give it."""
import time

import pytest

from visualex_api.services.normattiva_unconstitutional import paragraph_count, read_unconstitutionality

# Art. 559 c.p. as Normattiva serves it (the codes' format: the notes end the text).
CP_559 = (
    "Art. 559. \n\n (Adulterio) \n\n"
    " La moglie adultera è punita con la reclusione fino a un anno. (42) \n\n"
    " Con la stessa pena è punito il correo dell'adultera. (42) \n\n"
    " La pena è della reclusione fino a due anni nel caso di relazione adulterina. ((46))\n\n"
    " Il delitto è punibile a querela del marito. ((46))\n\n"
    "------------\nAGGIORNAMENTO (42)\n\n La Corte Costituzionale, ..."
)
NOTE_42 = {
    "numero": "42", "ordine": 1, "corte_costituzionale": True,
    "testo": "La Corte Costituzionale, con sentenza 16 - 19 dicembre 1968, n. 126 (in G.U. 1ª s.s. "
             "28/12/1968, n. 329), ha dichiarato l'illegittimità costituzionale del primo e del "
             "secondo comma del presente articolo.",
}
NOTE_46 = {
    "numero": "46", "ordine": 2, "corte_costituzionale": True,
    "testo": "La Corte Costituzionale, con sentenza 27 novembre - 3 dicembre 1969, n. 147 (in G.U. "
             "1ª s.s. 10/12/1969, n. 311), ha dichiarato la illegittimità costituzionale dell'art. "
             "559, comma terzo del Codice penale e, ai sensi dell'art. 27 della legge 11 marzo 1953, "
             "n. 87, la illegittimità costituzionale dell'art. 559, comma quarto del Codice penale.",
}
FOUR = "Art. 5.\n(Rubrica)\n1. Uno.\n2. Due.\n3. Tre.\n4. Quattro."
TWO = "Art. 5.\n(Rubrica)\n1. Uno.\n2. Due."


def note(testo, numero="1"):
    return {"numero": numero, "corte_costituzionale": True, "testo": testo}


def ruling(text):
    return f"La Corte costituzionale, con sentenza n. 10 del 2020, {text}"


def test_cp_559_is_void_as_a_whole():
    got = read_unconstitutionality([NOTE_42, NOTE_46], "559", CP_559, code="codice penale")
    assert got == {
        "intero": True,
        "pronunce": [
            {"nota": "42", "tipo": "sentenza", "numero": "126", "anno": "1968", "commi": [1, 2],
             "parziale": False, "diretta": True},
            {"nota": "46", "tipo": "sentenza", "numero": "147", "anno": "1969", "commi": [3, 4],
             "parziale": False, "diretta": True},
        ],
    }


def test_one_judgment_on_two_paragraphs_of_four_is_in_part():
    got = read_unconstitutionality([NOTE_42], "559", CP_559, code="codice penale")
    assert got["intero"] is False
    assert got["pronunce"][0]["commi"] == [1, 2]


def test_a_code_s_name_is_this_article_only_for_that_code():
    got = read_unconstitutionality([NOTE_46], "559", CP_559, code=None)
    assert got["pronunce"][0]["diretta"] is False and got["intero"] is False


def test_the_article_without_paragraphs_is_the_whole_article():
    got = read_unconstitutionality([note(ruling("ha dichiarato l'illegittimità costituzionale del presente articolo."))],
                                   "1", "Art. 1.\nUno.\nDue.")
    assert got["intero"] is True
    assert got["pronunce"][0]["numero"] == "10" and got["pronunce"][0]["anno"] == "2020"


def test_in_the_part_in_which_is_never_the_whole_article():
    got = read_unconstitutionality([note(
        "La Corte costituzionale, con sentenza 9 - 25 luglio 2019, n. 242, ha dichiarato l'illegittimità costituzionale "
        "dell'art. 580 del codice penale, nella parte in cui non esclude la punibilità di chi agevola l'esecuzione del "
        "proposito di suicidio.", "7")], "580", "Art. 580.\n(Istigazione)\nChiunque determina.\nLe pene.", code="codice penale")
    assert got == {"intero": False, "pronunce": [{
        "nota": "7", "tipo": "sentenza", "numero": "242", "anno": "2019", "commi": None, "parziale": True,
        "diretta": True}]}


@pytest.mark.parametrize("words", [
    # Reviewer's cases (PR #912): another provision, or this one in another text.
    "ha dichiarato l'illegittimità costituzionale dell'art. 18 del D.L. 6 dicembre 2011, n. 201, che ha modificato "
    "il presente articolo.",
    "ha dichiarato l'illegittimità costituzionale dell'art. 7 della legge n. 1 del 2000, come richiamato dal presente "
    "articolo.",
    "ha dichiarato l'illegittimità costituzionale dell'art. 5 della legge 3 maggio 1990, n. 100.",
    "ha dichiarato l'illegittimità costituzionale della legge 10 maggio 1976, n. 319.",
    "ha dichiarato l'illegittimità costituzionale del presente articolo, nel testo anteriore alle modifiche apportate "
    "dalla legge n. 3 del 2019.",
    "ha dichiarato l'illegittimità costituzionale del comma 1, lettera b), del presente articolo.",
    "ha dichiarato l'illegittimità costituzionale del comma 1-bis del presente articolo.",
    "ha dichiarato l'illegittimità costituzionale del primo comma, n. 2, del presente articolo.",
    "ha dichiarato l'illegittimità costituzionale del presente articolo nei limiti di cui in motivazione.",
    "ha dichiarato l'illegittimità costituzionale dell'ultimo comma del presente articolo.",
])
def test_never_the_whole_article(words):
    got = read_unconstitutionality([note(ruling(words))], "5", FOUR)
    assert got is not None and got["intero"] is False
    assert got["pronunce"][0]["parziale"] is True


def test_another_act_s_paragraphs_do_not_cover_this_article():
    got = read_unconstitutionality([note(ruling(
        "ha dichiarato l'illegittimità costituzionale dell'art. 1, comma 2, della legge n. 42/2009, che ha sostituito "
        "il comma 1 del presente articolo."))], "1", TWO)
    assert got["intero"] is False and got["pronunce"][0] == {
        "nota": "1", "tipo": "sentenza", "numero": "10", "anno": "2020", "commi": None, "parziale": True,
        "diretta": False}


def test_a_negative_outcome_after_the_declaration_is_not_struck():
    got = read_unconstitutionality([note(ruling(
        "ha dichiarato l'illegittimità costituzionale del comma 2 del presente articolo e non fondata la questione "
        "sul comma 1."))], "5", TWO)
    assert got["intero"] is False and got["pronunce"][0]["commi"] == [2]


@pytest.mark.parametrize("words", [
    "ha dichiarato inammissibile la questione relativa al comma 1 e ha dichiarato l'illegittimità costituzionale "
    "del comma 2 del presente articolo.",
    "ha altresì dichiarato l'illegittimità costituzionale del comma 2 del presente articolo.",
    "ha dichiarato, in via consequenziale ai sensi dell'art. 27 della legge 11 marzo 1953, n. 87, e per le ragioni "
    "esposte in motivazione, l'illegittimità costituzionale del comma 2 del presente articolo.",
])
def test_declarations_that_must_be_read(words):
    got = read_unconstitutionality([note(ruling(words))], "5", FOUR)
    assert got is not None and got["pronunce"][0]["commi"] == [2] and got["pronunce"][0]["diretta"] is True


def test_paragraphs_beyond_those_counted_are_not_the_whole():
    one_line = "Art. 5.\n(R)\n1. Uno. 2. Due. 3. Tre."
    got = read_unconstitutionality([note(ruling("ha dichiarato l'illegittimità costituzionale del comma 1 del presente "
                                                "articolo."))], "5", one_line)
    assert got["intero"] is False
    got = read_unconstitutionality([note(ruling("ha dichiarato l'illegittimità costituzionale dei commi 1, 2 e 3 del "
                                                "presente articolo."))], "5", TWO)
    assert got["intero"] is False


def test_what_is_not_a_declaration_is_nothing():
    not_upheld = note(ruling("ha dichiarato non fondata la questione di legittimità costituzionale del presente "
                             "articolo."))
    question = note(ruling("ha dichiarato manifestamente infondata la questione di illegittimità costituzionale del "
                           "presente articolo."))
    amended = {"numero": "3", "corte_costituzionale": False,
               "testo": "Il D.Lgs. 10 marzo 2023, n. 31 ha disposto (con l'art. 2) la modifica dell'art. 1."}
    assert read_unconstitutionality([not_upheld, question, amended], "1", "Art. 1.\nUno.") is None
    assert read_unconstitutionality([], "1", "Art. 1.\nUno.") is None
    assert read_unconstitutionality(None, "1", "Art. 1.\nUno.") is None


def test_the_patterns_stay_cheap_on_a_hostile_note():
    hostile = note("ha dichiarato l'illegittimità costituzionale dei " + "1, " * 5000)
    started = time.perf_counter()
    read_unconstitutionality([hostile] * 20, "5", FOUR)
    assert time.perf_counter() - started < 1.0


def test_paragraph_count_reads_lines_without_heading_rubric_and_notes():
    assert paragraph_count(CP_559) == 4
    assert paragraph_count("") == 0
    assert paragraph_count("1. Uno.\n2. Due.\n3. Tre.") == 3


def test_the_act_being_read_named_by_kind_number_and_year():
    words = ruling("ha dichiarato l'illegittimità costituzionale dell'art. 3, comma 1, del decreto legislativo 4 marzo "
                   "2015, n. 23.")
    this = read_unconstitutionality([note(words)], "3", TWO, act=("23", "2015", "decreto legislativo"))
    assert this["pronunce"][0]["diretta"] is True and this["pronunce"][0]["commi"] == [1]
    # The same number and year of another kind, or of another year: not this act.
    law = read_unconstitutionality([note(words)], "3", TWO, act=("23", "2015", "legge"))
    assert law["pronunce"][0]["diretta"] is False
    other_year = read_unconstitutionality([note(words)], "3", TWO, act=("23", "2016", "decreto legislativo"))
    assert other_year["pronunce"][0]["diretta"] is False


# Second review of #912: words after the article, other acts in other spellings, open-ended restrictions.
@pytest.mark.parametrize("words", [
    "ha dichiarato l'illegittimità costituzionale del presente articolo, primo comma.",
    "ha dichiarato l'illegittimità costituzionale del presente articolo, comma 2.",
    "ha dichiarato l'illegittimità costituzionale del presente articolo, secondo e terzo comma.",
])
def test_paragraphs_after_the_article_are_read(words):
    got = read_unconstitutionality([note(ruling(words))], "5", FOUR)
    assert got["intero"] is False and got["pronunce"][0]["commi"] and got["pronunce"][0]["diretta"] is True


@pytest.mark.parametrize("words", [
    "ha dichiarato l'illegittimità costituzionale dell'art. 5 del citato decreto-legge 1/2020.",
    "ha dichiarato l'illegittimità costituzionale dell'art. 5 del predetto d.l.",
    "ha dichiarato l'illegittimità costituzionale dell'art. 5 del suddetto d.lgs.",
    "ha dichiarato l'illegittimità costituzionale dell'art. 5 del medesimo decreto-legge.",
    "ha dichiarato l'illegittimità costituzionale dell'art. 5 della direttiva 2000/78/CE.",
    "ha dichiarato l'illegittimità costituzionale dell'art. 5 D.Lgs. 285/1992.",
    "ha dichiarato l'illegittimità costituzionale dell'art. 5 c.p.c.",
])
def test_another_act_in_any_spelling_is_not_this_article(words):
    got = read_unconstitutionality([note(ruling(words))], "5", FOUR)
    assert got["intero"] is False and got["pronunce"][0]["diretta"] is False


def test_another_code_is_not_this_code():
    for words in ("dell'art. 559 del codice civile.", "dell'art. 559 del codice di procedura penale.",
                  "dell'art. 559 c.p.p."):
        got = read_unconstitutionality([note(ruling(f"ha dichiarato l'illegittimità costituzionale {words}"))],
                                       "559", CP_559, code="codice penale")
        assert got["pronunce"][0]["diretta"] is False, words
    same = read_unconstitutionality([note(ruling("ha dichiarato l'illegittimità costituzionale dell'art. 559 c.p."))],
                                    "559", CP_559, code="codice penale")
    assert same["intero"] is True


@pytest.mark.parametrize("tail", [
    "nelle parti in cui prevede", "nella parte che prevede", "per la parte in cui", "nella sola parte relativa",
    "laddove prevede", "là dove prevede", "qualora", "se interpretato nel senso", "escluso il comma 3",
    "ad eccezione del comma 3", "salvo il comma 3", "esclusivamente per", "nella versione originaria",
    "nella sua originaria formulazione", "nei confronti dei soggetti", "relativamente alle ipotesi", "anziché",
])
def test_any_word_after_the_article_makes_it_a_part(tail):
    got = read_unconstitutionality([note(ruling(
        f"ha dichiarato l'illegittimità costituzionale del presente articolo, {tail} qualcosa."))], "5", FOUR)
    assert got["intero"] is False and got["pronunce"][0]["parziale"] is True


@pytest.mark.parametrize("tail", ["", ", in via consequenziale", ", per contrasto con l'art. 3 Cost.",
                                  " in riferimento agli artt. 3 e 24 della Costituzione"])
def test_neutral_words_leave_it_whole(tail):
    got = read_unconstitutionality([note(ruling(
        f"ha dichiarato l'illegittimità costituzionale del presente articolo{tail}."))], "5", FOUR)
    assert got["intero"] is True


def test_lines_that_are_not_the_paragraphs_count_nothing():
    assert paragraph_count("Art. 5.\n(R)\n1. Uno. 2. Due.\n3. Tre. 4. Quattro.") == 0
    assert paragraph_count("Art. 5.\n(R)\n1. Uno.\n3. Tre.") == 0
    got = read_unconstitutionality([note(ruling("ha dichiarato l'illegittimità costituzionale dei commi 1 e 2 del "
                                                "presente articolo."))], "5", "Art. 5.\n(R)\n1. Uno. 2. Due.\n3. Tre. 4. Quattro.")
    assert got["intero"] is False


def test_the_act_read_named_whole_is_whole():
    got = read_unconstitutionality([note(ruling(
        "ha dichiarato l'illegittimità costituzionale dell'art. 5 del decreto legislativo 4 marzo 2015, n. 23."))],
        "5", FOUR, act=("23", "2015", "decreto.legislativo"))
    assert got["intero"] is True and got["pronunce"][0]["diretta"] is True


def test_a_paragraph_named_before_the_article_and_the_last_paragraph():
    got = read_unconstitutionality([note(ruling("ha dichiarato l'illegittimità costituzionale del comma 1 dell'art. 5 "
                                                "del codice penale."))], "5", FOUR, code="codice penale")
    assert got["pronunce"][0]["diretta"] is True and got["pronunce"][0]["commi"] == [1]
    last = read_unconstitutionality([note(ruling("ha dichiarato l'illegittimità costituzionale dell'ultimo comma del "
                                                 "presente articolo."))], "5", FOUR)
    assert last["pronunce"][0]["diretta"] is True and last["intero"] is False


def test_other_wordings_of_a_declaration():
    for words in ("dichiarando l'illegittimità costituzionale del presente articolo.",
                  "ha dichiarato costituzionalmente illegittimo il presente articolo."):
        got = read_unconstitutionality([note(ruling(words))], "5", FOUR)
        assert got is not None and got["intero"] is True, words


# Third review of #912: a restriction after the next provision binds this one; the fallback; other acts.
@pytest.mark.parametrize("words", [
    "del presente articolo e dell'art. 7, nella parte in cui non prevedono che il giudice possa decidere.",
    "del presente articolo e dell'art. 7 della legge n. 1 del 1990, nella parte in cui non prevedono altro.",
    "dei commi 1 e 2 del presente articolo e dell'art. 7, nella parte in cui non prevedono altro.",
    "dell'art. 5 e dell'art. 6, limitatamente alle parole «x».",
    "del presente articolo, nonché dell'art. 7, limitatamente alle parole «x».",
    "del presente articolo e della tabella allegata, nella parte in cui prevede.",
])
def test_a_restriction_after_another_provision_binds_this_one(words):
    got = read_unconstitutionality([note(ruling(f"ha dichiarato l'illegittimità costituzionale {words}"))], "5", TWO)
    assert got["intero"] is False and got["pronunce"][0]["parziale"] is True


def test_an_article_recalled_by_this_one_is_not_this_one():
    got = read_unconstitutionality([note(ruling("ha dichiarato l'illegittimità costituzionale dell'art. 7, come "
                                                "richiamato dal presente articolo."))], "5", FOUR)
    assert got["pronunce"][0]["diretta"] is False


def test_a_regional_law_and_the_military_code_are_other_acts():
    regional = read_unconstitutionality([note(ruling("ha dichiarato l'illegittimità costituzionale dell'art. 5 della "
                                                     "legge regionale 3 maggio 2010, n. 23."))], "5", FOUR,
                                        act=("23", "2010", "legge"))
    assert regional["pronunce"][0]["diretta"] is False
    military = read_unconstitutionality([note(ruling("ha dichiarato l'illegittimità costituzionale dell'art. 5 del "
                                                     "codice penale militare di guerra."))], "5", FOUR, code="codice penale")
    assert military["pronunce"][0]["diretta"] is False


# Art. 669-terdecies c.p.c. (T202): C. cost. 253/1994 struck this very article, and the reader took
# «669-terdecies» for «669» because its suffixes stopped at «decies»: the banner said «su una
# disposizione collegata». Every suffix of the shared table names the article.
NOTE_253 = note(
    "La Corte Costituzionale con sentenza 20-23 giugno 1994, n. 253 (in G.U. 1a s.s. 29/6/1994, n. 27) ha "
    "dichiarato \"l'illegittimità costituzionale dell'art. 669-terdecies del codice di procedura civile, nella "
    "parte in cui non ammette il reclamo ivi previsto, anche avverso l'ordinanza con cui sia stata rigettata la "
    "domanda di provvedimento cautelare\".", "71")


@pytest.mark.parametrize("asked", ["669-terdecies", "669 terdecies", "669terdecies"])
def test_a_long_latin_suffix_names_this_article(asked):
    got = read_unconstitutionality([NOTE_253], asked, TWO, code="codice di procedura civile")
    assert got == {"intero": False, "pronunce": [{
        "nota": "71", "tipo": "sentenza", "numero": "253", "anno": "1994",
        "commi": None, "parziale": True, "diretta": True}]}


@pytest.mark.parametrize("article", ["669", "669-ter", "669-quaterdecies"])
def test_a_long_latin_suffix_is_not_its_head_or_a_neighbour(article):
    got = read_unconstitutionality([NOTE_253], article, TWO, code="codice di procedura civile")
    assert got["pronunce"][0]["diretta"] is False


def test_a_paragraph_with_a_long_suffix_is_not_its_head():
    # «comma 2 quinquies» is not paragraph 2: before, only bis, ter and quater were kept apart.
    for suffix in ("quinquies", "terdecies"):
        got = read_unconstitutionality([note(
            f"La Corte costituzionale, con sentenza 1 marzo 2020, n. 5, ha dichiarato l'illegittimità costituzionale "
            f"dell'art. 669, comma 2 {suffix}, del codice di procedura civile.")], "669", TWO, code="codice di procedura civile")
        # never paragraph 2; a paragraph not read leaves the judgment on the prudent side
        assert got["pronunce"][0]["commi"] is None, suffix
        assert got["intero"] is False and got["pronunce"][0]["parziale"] is True


@pytest.mark.parametrize(("written", "asked"), [("391-novies", "391-nonies"), ("391-nonies", "391 novies")])
def test_the_two_spellings_of_an_ordinal_are_one_article(written, asked):
    got = read_unconstitutionality([note(
        f"La Corte costituzionale, con sentenza 1 marzo 2020, n. 5, ha dichiarato l'illegittimità costituzionale "
        f"dell'art. {written} del codice di procedura penale, nella parte in cui non prevede l'avviso.")],
        asked, TWO, code="codice di procedura penale")
    assert got["pronunce"][0]["diretta"] is True
