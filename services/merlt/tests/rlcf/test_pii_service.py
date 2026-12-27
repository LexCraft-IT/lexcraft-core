"""The masking of a comment's personal data: what it covers, and the time it takes."""

import importlib
import time

import pytest
from pydantic import ValidationError

from merlt.rlcf.pii_service import PIIMaskingService

mask = PIIMaskingService().mask_text


@pytest.mark.parametrize(
    "number",
    [
        "3331234567",
        "333 1234567",
        "333-123-4567",
        "333 . 123 . 4567",
        "+39 333 1234567",
        "+393331234567",
        "0039 06 123 4567",
        "0432 123456",
        "333      123      4567",
        "333\t123\n4567",
        "333\u00a0123\u00a04567",  # the blank a paste from a web page brings
        "333 \u0661\u0662\u0663 \u0664\u0665\u0666\u0667",  # digits of another script
    ],
)
def test_a_phone_number_is_masked_however_it_is_spaced(number):
    masked = mask(f"Chiamare:{number}, grazie")
    assert masked == "Chiamare:[TELEFONO], grazie"


def test_what_is_not_a_phone_number_stays():
    text = "Art. 2043 c.c., comma 3; Cass. 12345 del 2020: 333 pagine"
    assert mask(text) == text


def test_the_blanks_around_the_numbers_stay_as_written():
    text = "a  b\t\n333  123\t4567 \u00a0 c\n\n+39  06 1234567\n d  "
    assert mask(text) == "a  b[TELEFONO] \u00a0 c\n\n[TELEFONO]\n d  "


def test_a_number_ends_where_its_digits_end():
    assert mask("Prot. 033312345678901") == "Prot. 033312[TELEFONO]"


def test_the_other_data_are_masked():
    assert mask("RSSMRA80A01H501U, mario@example.it, 1/2/2020") == "[CF], [EMAIL], [DATA]"


@pytest.mark.parametrize("blanks", [30, 130])
def test_a_comment_of_blanks_and_digits_takes_no_time(blanks):
    run = " " * blanks
    text = f"{run}333{run}333{run}x"
    start = time.process_time()
    assert mask(text) == text
    assert time.process_time() - start < 0.5


@pytest.mark.parametrize("text", ["a." * 500 + "@" + "a." * 499, "a@" + "a" * 1998])
def test_the_longest_comment_is_masked_at_once(text):
    start = time.process_time()
    assert mask(text) == text
    assert time.process_time() - start < 0.5


def test_a_comment_longer_than_the_gateway_lets_through_is_refused():
    # The package gives this name to the router: the module is asked for by its own.
    api = importlib.import_module("merlt.api.experts_router")

    ids = {"trace_id": "t", "user_id": "u"}
    for model, fields in (
        (api.DetailedFeedbackRequest, {"retrieval_score": 1, "reasoning_score": 1, "synthesis_score": 1}),
        (api.ExpertPreferenceFeedbackRequest, {"preferred_expert": "literal"}),
        (api.RelationPreferenceFeedbackRequest, {"relation_type": "modifica"}),
    ):
        assert model(**ids, **fields, comment="x" * 2000).comment
        with pytest.raises(ValidationError):
            model(**ids, **fields, comment="x" * 2001)
