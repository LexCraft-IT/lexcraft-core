"""A code's name with the number or the year of an act it meant before (28 December 2026).

«art. 80 vecchio codice dei contratti pubblici (d.lgs. 50/2016)» opened the code in force: a code's address does not use
the number typed beside its name. `former_code` writes the act in the place of the name, and the readers read that act.
A year in which no version was made («codice appalti del 2019») leaves the old code's name, and the search asks (G-880).

Only names that have meant several acts, and only an act written right beside the name: «come modificato dal d.lgs.
56/2017» speaks of the code. A twin of the web's `utils/codeVersions.ts`: keep the two in step.
"""
from __future__ import annotations

import re

MAX_CHARS = 500
OLD_NAME = "vecchio codice appalti"
_CONTRACTS = r"(?:codice|cod\.) (?:dei |degli )?(?:contratti pubblici|contratti|appalti pubblici|appalti)"
# name, its former acts as (kind, number, year, last article): past the last article the words speak of the code in
# force («art. 226 codice dei contratti pubblici, d.lgs. 50/2016 abrogato»). Not «C.d.S.», which is the Consiglio di Stato too.
_CODES = (
    (_CONTRACTS, (("d.lgs.", "50", "2016", 220), ("d.lgs.", "163", "2006", 257))),
    (r"codice (?:della )?privacy|codice in materia di protezione dei dati personali", (("l.", "675", "1996", 45),)),
    (r"codice (?:della )?strada", (("d.p.r.", "393", "1959", None),)),
)
_LED = r"(?<![\w.])(?:(?P<led>vecchio|previgente|precedente|nuovo|attuale|vigente) )?"
_TIE = r"(?: ?,| -| –)? ?(?P<open>[(\[] ?)?(?:ex |di cui al |approvato con |abrogato |previgente )?"
_KIND = r"(?:(?P<kind>d\.? ?lgs\b\.?|decreto legislativo|d\.? ?p\.? ?r\b\.?|decreto del presidente della repubblica|l\.|legge) ?)?(?:del(?:l['’]anno)? ?)?"
_MONTH = r"(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)"
_DAY = r"\d{1,2}(?: " + _MONTH + r" |[/.-]\d{1,2}[/.-])"
_N = r"n(?:r|um)?\b\.? ?"
_ACT = (
    _KIND + r"(?:" + _DAY + r"(?P<y1>\d{4}),? " + _N + r"(?P<n1>\d{1,3})|(?:" + _N + r")?(?P<n2>\d{1,3}) ?/ ?(?P<y2>\d{4}|\d{2})"
    r"|(?:" + _N + r")?(?P<n3>\d{1,3}),? del (?:" + _DAY + r")?(?P<y3>\d{4})|" + _N + r"(?P<n4>\d{1,3})(?! ?/| del |,? \d)"
    r"|(?:" + _DAY + r")?(?P<y4>\d{4})(?!,? n\b))(?![\d/]|[-.]\d)"
)
_AFTER = tuple(re.compile(_LED + r"(?:" + name + r")" + _TIE + _ACT, re.IGNORECASE) for name, _ in _CODES)
# «d.lgs. 50/2016 (codice dei contratti pubblici)», «d.lgs. 50/2016, art. 80, codice dei contratti pubblici».
_BEFORE = tuple(re.compile(
    r"(?<![\w.])" + _ACT + r"(?P<between>(?:,? art(?:t?\.|icol[oi])? ?\d[\w .,°-]{0,40}?)?)(?: ?,| -| –)? ?(?:[(\[] ?)?(?:del )?"
    r"(?:(?P<led>vecchio|previgente|precedente|nuovo|attuale|vigente) )?(?:" + name + r")(?![\w.])[)\]]?", re.IGNORECASE)
    for name, _ in _CODES)
# «vecchio codice appalti, come modificato dal d.lgs. 56/2017»: the amending act is not the code.
_AMENDED = re.compile(r"(?<![\w.])(vecchio (?:" + _CONTRACTS + r"))(?: ?,)? ?\(?(?:così )?(?:come )?(?:modificat|integrat|corrett)o(?: ed? integrato)? "
                      r"(?:dal(?:la |l['’]| )|con (?:il |la |l['’])?) ?" + _ACT + r"\)?", re.IGNORECASE)
_NEW = ("nuovo", "attuale", "vigente")
_ARTICLE = re.compile(r"(?:^|(?<![\w.])(?:artt?\b\.? ?|articol[oi] ))(\d{1,4})", re.IGNORECASE)


def _typed(found: re.Match) -> tuple[str, str, str]:
    said = found.groupdict()
    kind = re.sub(r"[. ]", "", (said["kind"] or "").lower())
    kind = {"decretolegislativo": "dlgs", "decretodelpresidentedellarepubblica": "dpr", "legge": "l"}.get(kind, kind)
    year = said["y1"] or said["y2"] or said["y3"] or said["y4"] or ""
    if len(year) == 2:
        year = ("20" if int(year) < 50 else "19") + year
    return kind, said["n1"] or said["n2"] or said["n3"] or said["n4"] or "", year


def _version(versions: tuple, found: re.Match, article: int) -> str:
    """The former act that has the number and the year typed, as the readers read it; or nothing."""
    kind, number, year = _typed(found)
    for its_kind, its_number, its_year, last in versions:
        if (kind in ("", its_kind.replace(".", "")) and number in ("", its_number) and year in ("", its_year)
                and not (last and article > last)):
            return f"{its_kind} {its_number}/{its_year}"
    return ""


def former_code(words: str) -> str:
    """The words with a code's name replaced by the former act its number or year says; any other words as typed."""
    if len(words) > MAX_CHARS:
        return words
    typed, words = words, " ".join(words.split())
    if amended := _AMENDED.search(words):
        return words[:amended.start()] + amended.group(1) + words[amended.end():]
    named = _ARTICLE.search(words)
    article = int(named.group(1)) if named else 0
    for (_, versions), after, before in zip(_CODES, _AFTER, _BEFORE):
        found = after.search(words)
        if found and (found.group("led") or "").lower() not in _NEW:
            act = _version(versions, found, article)
            _, number, year = _typed(found)
            if not act and versions is _CODES[0][1] and not number and "2006" < year < "2023" and article <= 220:
                act = OLD_NAME
            if act:
                tail = words[found.end():]
                return words[:found.start()] + act + (re.sub(r"[)\]]", "", tail, count=1) if found.group("open") else tail)
        found = before.search(words)
        if found and _typed(found)[1] and _typed(found)[2] and (found.group("led") or "").lower() not in _NEW:
            act = _version(versions, found, article)
            if act:
                return words[:found.start()] + act + found.group("between") + words[found.end():]
    return typed
