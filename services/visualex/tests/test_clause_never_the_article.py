"""No way of citing opens another article (24 December 2026): «art. 2043, 1° comma c.c.» was read as artt. 2043
and 1, «art. 7 n 2 l. 7 agosto 1990, n. 241» as the l. n. 2 of 1990. Every clause lawyers write, in every order,
beside a code and a dated act: the search and the links in a text read the article written, or nothing. The web
holds its search bar to the same table (`citationParser.clauses.test.ts`)."""
import re

import pytest

from visualex_api.tools.citation_linker import extract_citations
from visualex_api.tools.norm_query import read_norm_query

CLAUSES = ['', 'n. 2', 'n 5', 'nn. 1 e 2', 'nn. 3) e 5)', 'n. 4-bis', 'n. 5.1', 'lett. a)', 'lettera b)', 'co. 1', 'co.1', 'comma 1', 'c. 1', '1° comma', '2° co.', '1 comma',
           'II co.', 'primo comma', 'terzo comma n. 2', 'comma 2, lett. b)', 'co. 1 n. 3', 'comma 1, lett. a), n. 2', 'cpv.', 'co. 1 cpv', 'comma 1-bis', 'comma 2 bis',
           'ult. co.', 'ultimo comma', 'commi 1 e 2', 'co. 1-3', 'c. 4 e 5', 'commi 1180 e 1181', 'commi 773, 774 e 1180', '2° periodo', '2° capoverso',
           '1° e 2° comma', 'n. 8 bis', 'e ss.', 'secondo periodo', 'par. 1',]
ACTS = [("c.c.", "codice civile", None, ("2043", "1", "2645-ter")), ("cp", "codice penale", None, ("61", "648-ter.1", "612 bis")),
        ("c.p.c.", "codice di procedura civile", None, ("360", "473-bis.12")), ("Cost.", "costituzione", None, ("3",)),
        ("l. 7 agosto 1990, n. 241", "legge", "241", ("7", "21-octies")), ("d.lgs. 231/2001", "decreto legislativo", "231", ("5",)),
        # a number of one or two digits, which a point of the article also has
        ("d.lgs. 9 aprile 2008, n. 81", "decreto legislativo", "81", ("5", "14-bis"))]
FORMS = ["art. A Q C", "art. A, Q C", "ex art. A Q C", "art. A Q del C", "C art. A Q", "C, art. A, Q", "art. A C Q", "Q art. A C",
         "Q dell'art. A C", "A Q C", "A, Q C", "ex A Q C", "C A Q", "A C Q"]


@pytest.mark.parametrize("written,act,number,articles", ACTS)
def test_the_article_read_is_the_one_written(written, act, number, articles):
    wrong, read = [], 0
    for article in articles:
        for clause in CLAUSES:
            for form in FORMS:
                query = re.sub("[AQC]", lambda m: {"A": article, "Q": clause, "C": written}[m[0]], form).replace(" ,", ",").strip()
                found = read_norm_query(query)[0] or {}
                if found.get("article"):
                    read += 1
                    if (found["article"], found["act_type"]) != (article.replace(" ", "-"), act) or number and found.get("act_number") != number:
                        wrong.append((query, found))
                wrong += [(query, link.article) for link in extract_citations(query)
                          if link.article not in (None, article.replace(" ", "-"))]
    assert not wrong and read > 0


def test_a_number_typed_beside_a_name_is_never_replaced():
    """«jobs act n. 22» is the d.lgs. 22/2015, not the 23/2015 the name first means."""
    for query, number in (("art. 5 jobs act n. 22", "22"), ("art. 5 legge divorzio n. 74", "74"), ("art. 81 TUIR 917/1986", "917")):
        assert read_norm_query(query)[0]["act_number"] == number


# What the table does not make (the review of 24 December 2026).
@pytest.mark.parametrize("query,act,number,article,comma", [
    ("l. 8 marzo 2017, n. 24, art. 7, comma 1", "legge", "24", "7", "1"), ("r.d. 30 gennaio 1941, n. 12, art. 5", "regio decreto", "12", "5", None),
    ("d.lgs. 24 febbraio 1998, n. 58, artt. 1 e 2", "decreto legislativo", "58", "1,2", None),
    ("art. 625 n. 8 bis c.p.", "codice penale", None, "625", None), ("art. 625, comma 1, n. 8 bis, c.p.", "codice penale", None, "625", "1"),
    ("art. 61 n. 11 quater c.p.", "codice penale", None, "61", None), ("art. 1 c. 773 e 774 l. 296/2006", "legge", "296", "1", None),
    ("art. 1°, 2° comma, l. 604/1966", "legge", "604", "1", "2"), ("art. 2, 2° periodo, l. 604/1966", "legge", "604", "2", None),
    ("art. 5, 1°, 2° e 3° comma c.c.", "codice civile", None, "5", None), ("art. 5, 2° e 3° c., c.c.", "codice civile", None, "5", None),
    ("art. 10, 2° c., cost.", "costituzione", None, "10", "2"), ("art. 3 legge severino n. 235", "legge", "235", "3", None)])
def test_what_the_review_found(query, act, number, article, comma):
    found = read_norm_query(query)[0] or {}
    assert (found.get("act_type"), found.get("act_number"), found.get("article"), found.get("comma")) == (act, number, article, comma)


@pytest.mark.parametrize("query", ["l cost n. 1 art 3", "cost. n. 1, art. 3"])
def test_the_costituzione_with_a_number_stays_refused(query):
    assert not (read_norm_query(query)[0] or {}).get("article")
