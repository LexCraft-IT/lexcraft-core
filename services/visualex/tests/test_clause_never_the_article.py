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
           'ult. co.', 'ultimo comma', 'commi 1 e 2', 'co. 1-3', 'e ss.', 'secondo periodo', 'par. 1',]
ACTS = [("c.c.", "codice civile", None, ("2043", "1", "2645-ter")), ("cp", "codice penale", None, ("61", "648-ter.1", "612 bis")),
        ("c.p.c.", "codice di procedura civile", None, ("360", "473-bis.12")), ("Cost.", "costituzione", None, ("3",)),
        ("l. 7 agosto 1990, n. 241", "legge", "241", ("7", "21-octies")), ("d.lgs. 231/2001", "decreto legislativo", "231", ("5",))]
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


def test_an_act_with_its_own_number_keeps_it_beside_a_point():
    assert read_norm_query("art. 183 codice ambiente n. 2")[0]["act_number"] == "152"
    assert read_norm_query("art. 81 TUIR 917/1986")[0]["act_number"] == "917"
