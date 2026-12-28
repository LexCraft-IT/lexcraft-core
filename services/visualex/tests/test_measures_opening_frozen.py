"""Where a Garante text begins is frozen with its characters (root rule 23): each limit of the rule, held on
both its sides on invented pages. A limit moved by one moves the text of some page, and every mark on it."""
from datetime import date

import pytest

from visualex_api.services.authorities import garante

TODAY = date(2026, 12, 12)
NUMBER, HEADING = "[doc. web n. 9990006]", "IL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI"
TITLE = "Titolo di prova"
LINES = ["Registro dei provvedimenti n. 5 del 3 marzo 2020", "Registro delle deliberazioni n. 5 del 3 marzo 2020"]


def begins(*blocks, title=TITLE):
    """The block a page of these blocks begins at, and the rule that says so."""
    markup = "".join(f"<p>{block}</p>" for block in (*blocks, "Testo proprio."))
    measure = garante.read_document(f'<h2 class="interna-titolo">{title} [9990006]</h2><div id="interna-webcontent">{markup}</div>', 9990006, TODAY)
    return measure.testo.split("\n\n")[0], measure.inizio


def links(count):
    return [f"rinvio {index}" for index in range(count)]


def test_with_no_title_the_heading_opens_within_fifteen_blocks_of_the_number():
    assert begins(NUMBER, *links(14), HEADING) == (HEADING, "intestazione")
    assert begins(NUMBER, *links(15), HEADING) == (NUMBER, "documento")


@pytest.mark.parametrize("line", LINES)
def test_with_no_title_a_register_line_opens_within_forty(line):
    assert begins(NUMBER, *links(39), line, HEADING) == (line, "registro")
    assert begins(NUMBER, *links(40), line, HEADING) == (NUMBER, "documento")


def test_the_title_is_looked_for_within_forty():
    assert begins(NUMBER, *links(39), TITLE) == (TITLE, "titolo")
    assert begins(NUMBER, *links(40), TITLE) == (NUMBER, "documento")


@pytest.mark.parametrize("act,rule", [(HEADING, "intestazione"), (LINES[0], "registro"), (LINES[1], "registro")])
def test_the_act_opens_within_two_blocks_of_the_title(act, rule):
    assert begins(NUMBER, TITLE, "voce", act) == (act, rule)
    assert begins(NUMBER, TITLE, "voce", "voce", act) == (TITLE, "titolo")


def test_a_title_of_less_than_ten_characters_is_not_looked_for():
    assert begins(NUMBER, "rinvio", "Dieci let.", title="Dieci let.") == ("Dieci let.", "titolo")
    assert begins(NUMBER, "rinvio", "Nove lett", title="Nove lett") == (NUMBER, "documento")


def test_the_number_is_read_in_a_block_of_less_than_two_hundred_characters():
    for length, expected in ((199, (HEADING, "intestazione")), (200, ("rinvio 0", "documento"))):
        assert begins(*links(10), NUMBER.ljust(length, "x"), *links(10), HEADING) == expected


@pytest.mark.parametrize("heading", ["GARANTE PER LA PROTEZIONE DEI DATI PERSONALI", "IL GARANTE PER LA\nPROTEZIONE DEI&nbsp;DATI PERSONALI"])
def test_the_heading_is_read_with_or_without_its_article_and_whatever_its_spaces(heading):
    assert begins(NUMBER, heading)[1] == "intestazione"


@pytest.mark.parametrize("words", ["Il Garante per la protezione dei dati personali", "IL GARANTE", HEADING + " (1)", "THE " + HEADING])
def test_other_words_are_not_the_heading(words):
    assert begins(NUMBER, words) == (NUMBER, "documento")


@pytest.mark.parametrize("register", ["provvedimenti", "deliberazioni"])
def test_a_register_line_holds_at_most_forty_characters_after_del(register):
    head = f"Registro de{'i' if register == 'provvedimenti' else 'lle'} {register} n. 5 del"
    for length, expected in ((40, "registro"), (41, "intestazione")):
        line = head + " 3 marzo 2020".ljust(length, "x")
        assert begins(NUMBER, line, HEADING) == (line if expected == "registro" else HEADING, expected)


def test_the_number_of_another_document_is_not_the_page_s_own():
    # counted from the other's, the heading would be too far
    assert begins("[doc. web n. 1234567]", *links(5), NUMBER, *links(14), HEADING) == (HEADING, "intestazione")
    assert begins("[doc. web n. 1234567]", *links(14), HEADING) == ("[doc. web n. 1234567]", "documento")
