"""The core computes every example of `conventions/contract/article-fields.json` as the contract
states it: the commi's starts (R2) and what a missing article's refusal adds (C1)."""
import json
from pathlib import Path

import pytest

from visualex_api.services.comma_starts import comma_openings, locate_commas
from visualex_api.tools.article_hints import article_hints


def _contract() -> dict:
    for directory in Path(__file__).resolve().parents:
        candidate = directory / "conventions" / "contract" / "article-fields.json"
        if candidate.exists():
            return json.loads(candidate.read_text(encoding="utf-8"))
    raise FileNotFoundError("conventions/contract/article-fields.json not found above " + __file__)


CONTRACT = _contract()


@pytest.mark.parametrize("example", CONTRACT["commi"]["examples"], ids=lambda e: e["id"])
def test_the_commi_examples(example):
    assert locate_commas(example["article_text"], comma_openings(example["akn_article"])) == example["commi"]


@pytest.mark.parametrize("example", CONTRACT["article_not_in_act"]["examples"], ids=lambda e: e["id"])
def test_the_refusal_examples(example):
    assert article_hints(example["tree"], example["article"], example["part"]) == example["fields"]


def test_the_fields_named_are_the_fields_given():
    assert CONTRACT["commi"]["field"] == "commi"
    keys = set(CONTRACT["commi"]["item"])
    for example in CONTRACT["commi"]["examples"]:
        for comma in example["commi"] or []:
            assert set(comma) == keys
    named = set(CONTRACT["article_not_in_act"]["fields"])
    for example in CONTRACT["article_not_in_act"]["examples"]:
        assert set(example["fields"]) <= named
