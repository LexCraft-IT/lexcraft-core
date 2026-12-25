"""Words that hold two whole citations, each with its article and its act (25 December 2026).

«art. 7 l. 241/1990 e art. 2043 c.c.» opened art. 7 of the codice civile: two citations read as one name an article
nobody wrote. This module only refuses: it says that a second whole citation is there, and the search asks for one. It
never reads one, and words it does not recognise are left to the readers as they are.

The one citation that is no second one is that of the act that amends or converts the first («art. 337-ter c.c. aggiunto
dall'art. 55 d.lgs. 154/2013»): it is taken out, and the readers read the act written before.

A twin of the web's `utils/secondCitation.ts`: keep the two in step. Patterns only: no table, no import from the readers.
"""
from __future__ import annotations

import re
from typing import Optional

MAX_CHARS = 500
_SUFFIX = r"(?:[ -]?(?:bis|ter|quater|quinquies|quinques|sexies|septies|octies|novies|nonies|[a-z]{0,7}decies|vicies|[a-z]{2,6}vicies)\b)"
_NUMBER = r"\d{1,4}" + _SUFFIX + r"*(?:\.\d{1,2})?(?![\d/])"
_ORDINAL = r"(?:prim|second|terz|quart|quint|sest|settim|ottav|non|decim|ultim|penultim)[oaie]|[ivx]+"
_PART = r"(?:comm[ai]\b|co\b\.?|cpv\b\.?|capovers[oi]\b|period[oi]\b)"
# What follows an article's number: its clause, or more numbers. One item at a time, each read in one way only, or a long
# list would be split every way it could.
_REST = (
    r"(?:(?: ?,(?: e)?| ed?| a| ?-) ?" + _NUMBER + r"(?! ?[°º]| (?:comma|co\.|cpv)(?! ?\d))"
    r"|(?: ?,| ed?)? ?(?:(?:comm[ai]|co\b\.?|c\.(?= ?\d)|nn?\b\.?|numer[oi]|parr?\b\.?|paragraf[oi]|§) ?\d{1,4}" + _SUFFIX + r"?[°º)]?(?![\d/])"
    r"|(?:comma|co\.) (?:" + _ORDINAL + r")\b|(?:" + _ORDINAL + r")(?:(?: ?,| e) (?:" + _ORDINAL + r"))* " + _PART + r"(?! ?\d| (?:" + _ORDINAL + r")\b)"
    r"|\d{1,2} ?[°º]? ?" + _PART + r"(?! ?\d)|(?:lett\b\.?|letter[ae]) ?[a-z]\b\)?(?:(?: ?,| ed?) ?[a-z]\))*|cpv\b\.?|capoverso\b|ss\b\.?|segg?\b\.?))*"
)
_ARTICLE = r"(?<![\w.])(?:artt?\b\.? ?|articol[oi] )" + _NUMBER + _REST
_MONTH = r"(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)"
_DAY = r"\d{1,2} ?[°º]?(?: ?" + _MONTH + r" ?|[/.-]\d{1,2}[/.-])\d{2,4}"
_KIND = (
    r"(?:d\.? ?lgs\b\.?(?: ?lgt\.?)?|d\.? ?p\.? ?c\.? ?m\b\.?|d\.? ?p\.? ?r\b\.?|r\.? ?d\.? ?l\b\.?|r\.? ?d\b\.?|d\.? ?l\b\.?|d\.? ?m\b\.?|l\b\.?(?: ?cost\b\.?)?"
    r"|legge(?: cost\b\.?| costituzionale)?|regio decreto(?:[ -]legge)?|decreto(?:[ -]legge| legislativo| ministeriale| del presidente della repubblica| del presidente del consiglio dei ministri))"
)
_ACT = (
    r"(?<![\w.])(?:" + _KIND + r" ?(?:del(?:l['’]| ) ?)?(?:" + _DAY + r",? ?n(?:r|um)?\b[.°]? ?\d{1,5}|(?:n(?:r|um)?\b[.°]? ?)?\d{1,5}(?: ?/ ?\d{2,4}|,? (?:del(?:l['’]| ) ?)?(?:" + _DAY + r"|\d{4}))?)(?![\d/])"
    r"|(?:regolamento|reg\.|direttiva|dir\.) ?(?:\(?(?:ue|cee?)\)? ?)?(?:n\. ?)?\d{1,4}/\d{1,4}(?:/(?:ue|cee?))?(?![\d/])"
    r"|(?:disp\. ?|disposizioni di )(?:att|prel|trans)[a-z]*\.? (?:del )?(?:cod(?:ice|\.) [a-zà-ù. ]{3,20}?|c\. ?[cp]\.(?: ?[cp]\.)?)"
    r"|c\. ?c\. ?i\.(?: ?i\.)?|c\. ?d\. ?s\.|c\. ?a\. ?d\.|c\. ?p\. ?[acip]\.|c\. ?[cp]\.|cc|cp|cp[acip]|cci|ccii|cad|cds|cost\b\.?|costituzione|preleggi|l\. ?f(?:all)?\."
    r"|tu[a-z]{1,3}|tfue|gdpr|cedu|cdfue|ccnl|pidcp|n\. ?t\. ?a\.|(?:statuto|st\.|stat\.) (?:dei )?lav(?:oratori|\.)"
    r"|(?:t\. ?u\.|testo unico|cod\.|codice|legge|l\.(?= [a-zà-ù]{3})|convenzione|conv\. (?:edu|eur)|carta|contratto|ordinamento|regolamento|statuto)"
    r"(?:(?! nonché )(?! (?:e|ed|o|artt?|articol[oi]|ex|in relazione|in combinato|come|anche|introdott|modificat|sostituit|aggiunt|inserit|conv|recante)\b)[ ][a-zà-ù'’.]+){0,8})(?![a-zà-ù\d])"
)
_OF = r" ?,? ?(?:(?:del(?:la|lo|l['’])?|dei|di cui al(?:la|l['’])?) ?)?(?:(?:citat|predett|medesim|stess|suddett|richiamat|menzionat|nuov)[oa] |vigente )?"
_WHOLE = re.compile(_ARTICLE + _OF + _ACT + r"|" + _ACT + r" ?,? ?" + _ARTICLE, re.IGNORECASE)
_ITS_ACT = re.compile(_OF + _ACT, re.IGNORECASE)
_BARE_FIRST = re.compile(r"\s*(?:ex )?" + _NUMBER + _REST + _OF + _ACT, re.IGNORECASE)
# What joins two citations: a comma, a semicolon, «e», «ed», «o», «nonché», and the article or preposition after it («e
# l'art.»). The list is closed: any other word between them may make the second a part of the first («d.lgs. 231/2001 (a
# norma dell'art. 11 della l. 300/2000)»), and refuses nothing.
_JOIN = (
    r"(?: ?[,;] ?(?:(?:ed?|o|nonché) )?| (?:ed?|o|nonché) )(?:(?:dell|all|l)['’] ?"
    r"|(?:il|lo|la|i|gli|le|del|dello|della|dei|degli|delle|al|allo|alla|ai|agli|alle) )?"
)
_JOINED = re.compile(_REST + _JOIN, re.IGNORECASE)
# The second with no «art.» only right after the act: after a clause it may be a paragraph («commi 2 e 3, statuto …»).
# Nor where it is a year («legge Gelli, 2017, l. 24/2017») or counts paragraphs («7 e 8 comma»).
_NO_ARTICLE = r"(?!(?:19\d|20[0-2])\d\b|\d{1,2}(?: ?(?:,|e) ?\d{1,2})* ?[°º]? ?comm[ai]\b(?! ?\d| (?:" + _ORDINAL + r")\b))"
_BARE_NEXT = re.compile(_JOIN + _NO_ARTICLE + _NUMBER + _REST + _OF + _ACT, re.IGNORECASE)

_AMENDS = re.compile(
    r"(?<![ ,(-])[ ,(-]*(?:(?:e|come|così|da ultimo|poi|quale|nel testo)[ ,]+)*(?:modificat|sostituit|introdott|aggiunt|inserit|novellat|integrat|riformulat)[oaie]"
    r"(?: ed? [a-z]{5,12}[oaie])?,?(?: (?:da ultimo|successivamente|poi),?)?(?: ad opera)? d[ae](?:l|lla|llo|ll['’]|i|gli)? ?$"
    r"|(?<![ ,(-])[ ,(-]*(?:come |poi |quale |nel testo )*conv(?:\.|ertit[oa])(?:[ ,]*(?:con|in legge|mod\.|modif\.|modificazion[ei]|modifiche))*[ ,]*(?:d[ae](?:l|lla|ll['’])?|in|nella) ?$"
    r"|[ ,(]*mod(?:if)?\. ?(?:d[ae](?:l|lla|ll['’]) ?)?$", re.IGNORECASE)
_AND_BY = re.compile(r" ?,? ?(?:e|ed|nonché)(?: poi)? d[ae](?:l|lla|llo|ll['’])? ?", re.IGNORECASE)
_AND_CONVERTED = re.compile(r"(?:[ ,(]*conv(?:\.|ertit[oa])[a-zà-ù ,.'’]{0,60}?|,? e (?:poi |successivamente |da ultimo )?(?:(?:modificat|sostituit)[oa] )?d[ae](?:l|lla|ll['’]) ?)" + _ACT, re.IGNORECASE)


_ANY_ACT = re.compile(_ACT, re.IGNORECASE)
# Not the letter d of a list: «lett. d. l. 241/1990».
_DL_SPACED = re.compile(r"(?<![\w.])(?<!r\. )(?<!lett\. )(?<!lett )(?<!lettera )d\. l\.? ?(?=n|\d)", re.IGNORECASE)


def decree_law(words: str) -> str:
    """«art. 83 D. L. n. 18/2020» with the «d.l.» the readers know: from its «L.» they read the legge n. 18. Only where
    it is the one act of the words: beside another the readers would mix the two. Its conversion («conv. in l. 27/2020»)
    is left out, or they would take the number of that law."""
    joined = _DL_SPACED.sub("d.l. ", words)
    if joined == words or len(words) > MAX_CHARS or not (act := _ANY_ACT.search(joined)):
        return words
    converted = _AND_CONVERTED.match(joined, act.end())
    end = converted.end() if converted else act.end()
    if not act.group(0).lower().startswith("d.l.") or _ANY_ACT.search(joined, end):
        return words
    return f"{joined[:act.end()]}{joined[end:]}"


def _repeated(first: str, second: str, between: str) -> bool:
    """«art. 122 codice del consumo, d.lgs. 206/2005, art. 122»: after a comma alone, the same article of the act again."""
    number, again = (re.search(r"art\D*(\d+" + _SUFFIX + r"?)", words, re.IGNORECASE) for words in (first, second))
    return between.strip().endswith(",") and bool(number and again) and number[1].lower() == again[1].lower()


def one_citation(words: str) -> Optional[str]:
    """The words, without the citation of the act that amends the one they name; None when they hold a second citation,
    and as typed wherever the words between the two are not known."""
    if len(words) > MAX_CHARS:
        return words
    typed, words = words, " ".join(words.split())
    first = _WHOLE.search(words)
    bare = _BARE_FIRST.match(words)
    first = bare if bare and (not first or bare.start() < first.start()) else first
    if not first:
        return typed
    end, taken_from = first.end(), None
    while True:
        if _BARE_NEXT.match(words, end):
            return None
        after = _WHOLE.search(words, end)
        if not after:
            break
        if _JOINED.fullmatch(words, end, after.start()):
            return typed if _repeated(first.group(0), after.group(0), words[end:after.start()]) else None
        led = _AMENDS.search(words, end, after.start()) or (_AND_BY.fullmatch(words, end, after.start()) if taken_from is not None else None)
        if not led:
            return typed
        its_act = _ITS_ACT.match(words, after.end())
        if its_act and not after.group(0).lower().startswith("art"):
            # «modificato dal d.lgs. 149/2022, art. 366 c.p.c.»; after a comma it may be the same act by its name.
            return typed if "," in its_act.group(0) else None
        until = (its_act or after).end()  # «dall'art. 1 l. 92/2012, legge Fornero»: one act, two names
        taken_from = led.start() if taken_from is None else taken_from
        converted = _AND_CONVERTED.match(words, until)
        end = converted.end() if converted else until
    if taken_from is None:
        return typed
    rest = words[end:]
    if _ANY_ACT.search(rest):
        return typed  # one more act is left, and the readers would mix it with the first
    opened = words[taken_from:end]
    if opened.count("(") > opened.count(")"):
        rest = rest.replace(")", "", 1)
    return f"{words[:taken_from]} {rest.strip()}".strip()
