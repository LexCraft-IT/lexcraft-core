"""Whether a Cassazione decision is one the court obscures, and whether a file is its obscured copy.

One rule, closed by default: when anything says the decision is obscured and the file's name does not
carry the court's mark, the PDF is neither read nor offered, and the archive's text stands with its notice.
The signs were collected on the 560 field texts and 768 PDFs held in development on 25/12: the wording
changes, words come glued and apostrophes go missing, so they are looked for in the letters and digits alone.
"""
from __future__ import annotations

import re

# The court's mark in a file's name: `snciv@s30@a2024@n10901@tO@oY.pdf`.
_MARK = re.compile(r"@oY(?=@|\.)")

# The archive's notices («in fase di oscuramento* disposto d ufficio», «… d Ufficio», «… imposto dalla legge»,
# «in fase di valutazione oscuramento», the stamp «Oscuramento disposto» on every page) and the court's own
# words («va disposto l'oscuramento dei dati», «la sentenza deve essere oscurata»).
_OBSCURING = re.compile(r"oscurament|oscurat[aeio]|oscurare")
# «in caso di diffusione del presente provvedimento siano omesse le generalità e gli altri dati
# identificativi», «disposta l'omissione …», «sia omessa l'indicazione …», «omettere le generalità …».
_OMIT = re.compile(r"(?:omett|omess|omission|anonim).{0,140}?(?:generalit|identificativ|datisignificativ|nominativ)")
_SPREAD = re.compile(r"diffusione|riproduzione|divulgazione|utilizzazione")
_SPREAD_WITHIN = 160
# Art. 52 of the privacy code, named either way round.
_ART_52 = re.compile(r"art(?:icolo|t)?52(?!\d).{0,70}?(?:196|codiceprivacy|codiceinmateriadiprotezione)"
                     r"|196(?:del)?(?:20)?03.{0,30}?art(?:icolo)?52(?!\d)")

# What takes the names' place in the archive's text: asterisks («* *»), or initials followed by the gap the
# substitution leaves («L.R. , M.Y. ,»). The abbreviations the texts write with the same gap are not names.
_ASTERISKS = re.compile(r"\*\s?\*")
_INITIALS = re.compile(r"(?<![\w.])(?!(?:R\.G|S\.U|C\.F|S\.R\.L|S\.P\.A|S\.A\.S|S\.N\.C|R\.G\.N)\.\s)[A-Z]\.[A-Z]\.(?:[A-Z]\.)?\s+,")


def has_mark(filename: str) -> bool:
    return _MARK.search(filename) is not None


def orders_obscuring(text: str) -> bool:
    """Whether a text, the archive's or a PDF's, says that the decision is obscured or is to be."""
    flat = "".join(ch for ch in text.lower() if ch.isalnum())
    if _OBSCURING.search(flat) or _ART_52.search(flat):
        return True
    return any(_SPREAD.search(flat[max(0, m.start() - _SPREAD_WITHIN):m.end() + _SPREAD_WITHIN])
               for m in _OMIT.finditer(flat))


def field_is_obscured(field: str) -> bool:
    """The same for the archive's text, where the names already replaced are a sign too."""
    return (orders_obscuring(field) or len(_ASTERISKS.findall(field)) >= 2
            or _INITIALS.search(field) is not None)
