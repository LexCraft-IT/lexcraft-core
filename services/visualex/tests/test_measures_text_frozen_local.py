"""A measure's text is frozen, on real pages (design 2026-12-12 §4, root rule 23).

The real pages are local only (the repository is public, and the authorities' pages name the
persons they concern): `fixtures/measures/private/`, git-ignored. Without them this module is
skipped; the same check runs on synthetic pages in `test_measures_text_frozen.py`. The golden file
holds a SHA-256 and a length per page, never the text, under keys that name the site and the
document only: `garante_<web document number>`, `consob_<the Bollettino's page>`.

A page is saved as the reader receives it: `garante_<docweb>.html` (the print page),
`consob_<slug>.html` (a slug's «/» written «~»).
"""
import pathlib

import pytest

from tests.test_measures_text_frozen import GOLDEN, TODAY, fingerprint
from visualex_api.services.authorities import consob, garante

PRIVATE = pathlib.Path(__file__).parent / "fixtures" / "measures" / "private"
_PAGES = sorted(PRIVATE.glob("*.html")) if PRIVATE.exists() else []

pytestmark = pytest.mark.skipif(not _PAGES, reason="no private pages: fixtures/measures/private/ is local only")


def local_cases() -> dict:
    cases = {}
    for path in _PAGES:
        site, _, name = path.stem.partition("_")
        markup = path.read_text(encoding="utf-8")
        if site == "garante":
            cases[path.stem] = garante.read_document(markup, int(name), TODAY).testo
        elif site == "consob":
            cases[path.stem] = consob.read_document(markup, name.replace("~", "/")).testo
    return cases


CASES = local_cases()


def test_the_private_pages_are_read():
    assert CASES and all(CASES.values())


@pytest.mark.parametrize("key", sorted(CASES))
def test_the_projection_of_a_real_page_did_not_change_a_character(key):
    if key not in GOLDEN:
        pytest.skip(f"{key}: a page saved after the golden file, not frozen yet")
    assert fingerprint(CASES[key]) == GOLDEN[key]
