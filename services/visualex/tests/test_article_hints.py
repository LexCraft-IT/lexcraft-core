"""A missing article's refusal says where the act ends and, for a slip of one key, which
article was meant (collaudo 13/12, C1)."""
from unittest.mock import AsyncMock, patch

import pytest

from app import NormaController
from visualex_api.tools.article_hints import article_hints
from visualex_api.tools.exceptions import ArticleNotInActError


def _code(last=2969, annex="2"):
    """A code's tree: the dispositivo's articles, then the code in its annex."""
    rows = [{"numero": "1", "allegato": None}, {"numero": "2", "allegato": None}]
    rows += [{"numero": str(n), "allegato": annex} for n in range(1, last + 1)]
    rows.insert(5, "Libro primo")  # a label, as the tree carries them
    return rows


def test_a_slip_of_one_key_names_the_article_meant():
    assert article_hints(_code(), "20433", "2") == {"last_article": "2969", "nearest_article": "2043"}


def test_twenty_four_hundred_is_not_the_guess():
    # 20433 is 2043 with the 3 pressed twice, 2433 with the 0 dropped: the first is the slip
    assert article_hints(_code(), "20433", "2")["nearest_article"] == "2043"


def test_two_neighbours_swapped():
    rows = [{"numero": str(n), "allegato": None} for n in (1, 2, 12, 30)]
    assert article_hints(rows, "21", None) == {"last_article": "30", "nearest_article": "12"}


def test_of_several_slips_the_closest_in_value():
    # 3000 on a code ending at 2969: 300 (a key pressed twice) before 2000 (one changed)
    assert article_hints(_code(), "3000", "2") == {"last_article": "2969", "nearest_article": "300"}
    # 9999: one digit all along is no slip, and only the last article is said
    assert article_hints(_code(), "9999", "2") == {"last_article": "2969"}
    # no key pressed twice nor swapped: the closest in value of the plain slips
    rows = [{"numero": str(n), "allegato": None} for n in (84, 804, 1840)]
    assert article_hints(rows, "840", None)["nearest_article"] == "804"


def test_far_from_every_article_no_guess():
    rows = [{"numero": str(n), "allegato": None} for n in range(1, 41)]
    assert article_hints(rows, "777", None) == {"last_article": "40"}


def test_a_one_character_number_is_never_guessed():
    rows = [{"numero": str(n), "allegato": None} for n in (1, 2, 4)]
    assert article_hints(rows, "3", None) == {"last_article": "4"}


def test_the_part_asked_is_the_part_answered():
    # the dispositivo of the c.c.'s decree ends at art. 2, the code at 2969, the preleggi at 31
    rows = _code() + [{"numero": str(n), "allegato": "1"} for n in range(1, 32)]
    assert article_hints(rows, "20433", "2")["last_article"] == "2969"
    assert article_hints(rows, "40", "1")["last_article"] == "31"
    assert article_hints(rows, "40", "")["last_article"] == "2"
    # the whole act asked: the dispositivo, when there is one
    assert article_hints(rows, "40", None)["last_article"] == "2"


def test_suffixed_articles_are_spelled_as_the_tree_spells_them():
    rows = [{"numero": n, "allegato": None} for n in ("1", "2", "2 bis", "3")]
    assert article_hints(rows, "2-tis", None) == {"last_article": "3", "nearest_article": "2-bis"}
    # «3-bis» is not there: its own number, art. 3, before the slip 2-bis (T203)
    assert article_hints(rows, "3-bis", None) == {"last_article": "3", "nearest_article": "3"}
    rows = [{"numero": n, "allegato": None} for n in ("1", "21", "21 bis")]
    assert article_hints(rows, "211-bis", None)["nearest_article"] == "21-bis"


def test_the_tree_s_spaces_become_a_request_s_hyphen():
    rows = [{"numero": n, "allegato": None} for n in ("1", "840", "840 sexiesdecies")]
    assert article_hints(rows, "8400", None) == {"last_article": "840-sexiesdecies", "nearest_article": "840"}


def test_no_tree_no_hints():
    assert article_hints([], "5", None) == {}
    assert article_hints(["Titolo I"], "5", None) == {}
    assert article_hints([{"numero": "1", "allegato": "3"}], "5", "2") == {}


@pytest.mark.asyncio
async def test_the_refusal_carries_them(normattiva_pages):
    tree = ([{"numero": "1", "allegato": None}, {"numero": "2", "allegato": None}]
            + [{"numero": str(n), "allegato": "2"} for n in (2042, 2043, 2044, 2969)], 6, {})
    ctrl = NormaController.__new__(NormaController)
    with patch("app.get_tree", new=AsyncMock(return_value=tree)), pytest.raises(ArticleNotInActError) as refused:
        await ctrl.create_norma_visitata_from_data({"act_type": "codice civile", "article": "20433"})
    assert refused.value.details == {"last_article": "2969", "nearest_article": "2043"}
    assert str(refused.value).startswith("Articolo 20433 non presente in ")


@pytest.mark.asyncio
async def test_a_list_of_missing_articles_carries_none(normattiva_pages):
    tree = ([{"numero": str(n), "allegato": "2"} for n in (1, 2, 3)], 3, {})
    ctrl = NormaController.__new__(NormaController)
    with patch("app.get_tree", new=AsyncMock(return_value=tree)), pytest.raises(ArticleNotInActError) as refused:
        await ctrl.create_norma_visitata_from_data({"act_type": "codice civile", "article": "40, 41"})
    assert refused.value.details == {}


@pytest.fixture(scope="module")
def client():
    return NormaController().app.test_client()


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["/fetch_norma_data", "/fetch_article_text", "/stream_article_text"])
async def test_the_answer_carries_them_beside_the_code(client, endpoint):
    boom = AsyncMock(side_effect=ArticleNotInActError(
        "Articolo 20433 non presente in codice civile",
        details={"last_article": "2969", "nearest_article": "2043", "code": "x", "error": "y"}))
    with patch.object(NormaController, "create_norma_visitata_from_data", boom):
        response = await client.post(endpoint, json={"act_type": "codice civile", "article": "20433"})
    assert response.status_code == 404
    body = await response.get_json()
    assert body == {"error": "Articolo 20433 non presente in codice civile", "code": "article_not_in_act",
                    "last_article": "2969", "nearest_article": "2043"}


def test_past_the_end_a_key_missing_is_no_slip():
    """«art. 2043 c.p.c.» on a code that ends at 840: no «243» (review)."""
    rows = [{"numero": str(n), "allegato": "1"} for n in range(1, 841)]
    assert article_hints(rows, "2043", "1") == {"last_article": "840"}
    # a key pressed twice past the end is still offered
    assert article_hints(rows, "8400", "1") == {"last_article": "840", "nearest_article": "840"}


def test_a_missing_article_with_an_ordinal_is_offered_its_own_number_first():
    # T203: «2059 bis c.c.» was offered the swapped 2509-bis
    rows = [{"numero": n, "allegato": "2"} for n in ("2058", "2059", "2060", "2509", "2509 bis", "2969")]
    assert article_hints(rows, "2059-bis", "2")["nearest_article"] == "2059"
    # no 615 alone: the closest ordinal of 615, the lower of two as close
    rows = [{"numero": n, "allegato": None} for n in ("614", "615 bis", "615 ter", "615 quinquies", "616")]
    assert article_hints(rows, "615-quater", None)["nearest_article"] == "615-ter"
    assert article_hints(rows, "615-sexies", None)["nearest_article"] == "615-quinquies"
    # an ordinal past decies, in both spellings of one number
    rows = [{"numero": n, "allegato": None} for n in ("25", "25 quindecies", "25 vicessemel", "26")]
    assert article_hints(rows, "25-sexiesdecies", None)["nearest_article"] == "25"
    rows = rows[1:]
    assert article_hints(rows, "25-sexiesdecies", None)["nearest_article"] == "25-quindecies"
    assert article_hints(rows, "25-vicesbis", None)["nearest_article"] == "25-vicessemel"
