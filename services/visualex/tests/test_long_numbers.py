"""The long numbers of a legal text (ECLI, IBAN, protocols, case and tax numbers) are read as they are written:
none becomes an article or an act, none hides the citation beside it, and an article's own number is never cut."""
import pytest

from visualex_api.tools.citation_linker import extract_citations
from visualex_api.tools.norm_query import read_norm_query


@pytest.mark.parametrize(("text", "cited"), [
    ("Cass., ECLI:IT:CASS:2020:12345CIV, ai sensi dell'art. 2043 c.c.", ("2043", "codice civile", None, None)),
    ("CGUE, ECLI:EU:C:2014:317, art. 7 della direttiva 95/46/CE", ("7", "direttiva ue", "46", "1995")),
    ("bonifico su IBAN IT60X0542811101000000123456 (art. 1218 c.c.)", ("1218", "codice civile", None, None)),
    ("bonifico su IBAN IT60 X054 2811 1010 0000 0123 456, art. 1218 c.c.", ("1218", "codice civile", None, None)),
    ("istanza prot. n. 0012345678/2024 ex art. 22 l. 241/1990", ("22", "legge", "241", "1990")),
    ("art. 7, prot. 20240012345678", ("7", None, None, None)),
    ("ricorso R.G. n. 12345678901/2023, art. 360, comma 1, n. 3, c.p.c.", ("360", "codice di procedura civile", None, None)),
    ("P. IVA 01234567890, art. 35 d.P.R. 633/1972", ("35", "decreto del presidente della repubblica", "633", "1972")),
])
def test_a_long_number_beside_a_citation(text, cited):
    found = extract_citations(text)
    assert [(c.article, c.act_type, c.act_number, c.date) for c in found] == [cited]


@pytest.mark.parametrize("text", [
    "ECLI:IT:COST:2014:1", "IT60X0542811101000000123456", "prot. n. 0012345678/2024", "CELEX 32016R0679", "CIG 9876543210",
])
def test_a_long_number_alone_is_no_citation(text):
    assert extract_citations(text) == []


def test_an_article_s_number_is_read_whole():
    figure = "12345678901234567890"
    assert [c.article for c in extract_citations(f"art. {figure} c.c.")] == [figure]
    (one,) = extract_citations(f"art. 5, comma {figure}, c.c.")
    assert one.article == "5" and figure in one.display_text
    params, _ = read_norm_query("art. 2043 c.c.")
    assert params["article"] == "2043"
