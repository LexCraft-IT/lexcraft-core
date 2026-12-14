"""C10 (rifinitura 2): a law named by its number alone is read by the presets as the most cited one
with that number, and the reading says which it took and how to ask for another (`notice`)."""
from visualex_api.tools.norm_query import read_norm_query


def test_legge_40_says_which_year_it_took():
    params, source = read_norm_query("art. 1 legge 40")
    assert source == "alias"
    assert params["act_number"] == "40" and params["date"].startswith("2004")
    assert params["notice"] == (
        "«legge 40» è letta come la legge n. 40 del 2004, la più citata con questo numero: "
        "per un’altra scrivi anche l’anno (l. 40/AAAA)."
    )


def test_a_law_with_its_year_has_no_notice():
    for query in ("art. 1 legge 40/2004", "art. 1 l. 40/1987", "legge 19 febbraio 2004, n. 40"):
        params, _ = read_norm_query(query)
        assert "notice" not in (params or {}), query


def test_a_preset_by_name_has_no_notice():
    params, _ = read_norm_query("legge sulla procreazione medicalmente assistita")
    assert params and "notice" not in params


def test_legge_104_too():
    params, _ = read_norm_query("art. 33 legge 104")
    assert params["notice"].startswith("«legge 104» è letta come la legge n. 104 del 1992")


def test_an_article_number_is_not_a_year():
    params, _ = read_norm_query("art. 1950 legge 40")
    assert params["date"].startswith("2004")
    assert params["notice"].startswith("«legge 40» è letta come la legge n. 40 del 2004")
