"""Remove at once the kept copies of one document of the Garante: `python -m
visualex_api.services.authorities.forget <web document number>`.

For the day the Garante takes a name out of a page, or corrects it: the day's copy would show the
earlier text until the next reading, and a guideline's in reserve, up to thirty days, whenever the source does not
answer (G-886, G-891). It deletes both and reads nothing: the next reader gets
the page as it is then. It reaches the copies of this service only: those the desktop app keeps on its
users' computers last a day.
"""
from __future__ import annotations

import asyncio
import sys

from .model import MAX_DOCWEB
from .resolver import CacheNotWritten, get_measure_resolver


def main(argv: list[str]) -> int:
    if len(argv) != 1 or not argv[0].isascii() or not argv[0].isdigit() or not 1 <= int(argv[0]) <= MAX_DOCWEB:
        print("usage: python -m visualex_api.services.authorities.forget <web document number>", file=sys.stderr)
        return 2
    try:
        had = asyncio.run(get_measure_resolver().forget_document(int(argv[0])))
    except CacheNotWritten:
        print("NOT removed: the cache does not answer or cannot be written", file=sys.stderr)
        return 1
    print("copy removed" if had else "no copy was kept")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
