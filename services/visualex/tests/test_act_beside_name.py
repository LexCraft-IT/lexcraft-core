"""A code's name and an act with its number side by side in a text (24 December 2026): the link goes to the version the
number says, and in doubt there is none. The web's twin: `actBesideName.test.ts`; the search: `test_query_readings.py`."""
import time

import pytest

from visualex_api.tools.citation_linker import extract_citations


@pytest.mark.parametrize("text,expected", [
    ("l’art. 80 del codice dei contratti pubblici (d.lgs. 18 aprile 2016, n. 50)", [("decreto legislativo", "50", "80")]),
    ("art. 80 codice dei contratti pubblici di cui al d.lgs. 50/2016", [("decreto legislativo", "50", "80")]),
    ("art. 80, comma 5, del codice dei contratti pubblici, d.lgs. n. 50 del 2016", [("decreto legislativo", "50", "80")]),
    ("art. 80 del codice dei contratti pubblici 50/2016", [("decreto legislativo", "50", "80")]),
    ("dell’art. 36, comma 4, del Codice dei contratti pubblici di cui al d.lgs. n. 36 del 2023", [("codice dei contratti pubblici", None, "36")]),
    ("art. 80 del codice dei contratti pubblici (d.lgs. 56/2017)", []),
    ("art. 2043 c.c. (r.d. 16 marzo 1942, n. 262)", [("codice civile", None, "2043")]),
    ("art. 1129 c.c. (l. 220/2012)", [("codice civile", None, "1129")]),
    ("dell'art. 366, comma 1, n. 6 c.p.c., come novellato dal d.lgs. n. 149 del 2022", [("codice di procedura civile", None, "366")]),
    ("art. 2043 c.c., l. 241/1990", [("codice civile", None, "2043")]),
    # The act says which version in other words too.
    ("art. 80 del codice dei contratti pubblici (approvato con d.lgs. n. 50/2016)", [("decreto legislativo", "50", "80")]),
    ("art. 80 del codice dei contratti pubblici, nel testo di cui al d.lgs. 50/2016", [("decreto legislativo", "50", "80")]),
    ("art. 80 del codice dei contratti pubblici adottato con il d.lgs. 50/2016", [("decreto legislativo", "50", "80")]),
    ("art. 80 del codice dei contratti pubblici [d.lgs. 50/2016]", [("decreto legislativo", "50", "80")]),
    # The act has an article of its own: two links or none, never the new code's article in the old act.
    ("L'art. 94 del codice dei contratti pubblici (d.lgs. 50/2016, art. 80)", [("decreto legislativo", "50", "80")]),
    ("art. 166 del codice della crisi (r.d. 267/1942, art. 67)", [("regio decreto", "267", "67")]),
    # Amended when the name meant another act: in doubt, no link. Amended since: the code of today.
    ("art. 80 del codice dei contratti pubblici, come modificato dal d.lgs. 56/2017", []),
    ("art. 2-ter del codice in materia di protezione dei dati personali, introdotto dal d.lgs. 101/2018", [("codice in materia di protezione dei dati personali", None, "2-ter")]),
    ("art. 186 del codice della strada (l. 120/2010)", [("codice della strada", None, "186")]),
    ("L'art. 7 l. 241/1990 e l'art. 2043 c.c.", [("legge", "241", "7"), ("codice civile", None, "2043")])])
def test_the_links_in_a_text(text, expected):
    assert [(c.act_type, c.act_number, c.article) for c in extract_citations(text) if c.article] == expected


def test_a_long_text_costs_no_backtracking():
    started = time.perf_counter()
    extract_citations("art. 5 codice della strada " + " " * 20000 + "(d.lgs. " + "1 " * 20000 + "art. 5 codice privacy (come modificato " * 4000)
    assert time.perf_counter() - started < 5
