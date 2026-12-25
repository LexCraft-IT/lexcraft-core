"""Two whole citations in the words of one search, each with its article and its act (25 December 2026).

«art. 7 l. 241/1990 e art. 2043 c.c.» opened art. 7 of the codice civile: two citations read as one name an article
nobody wrote. `two_citations` only refuses: it never reads one, and any words it does not know are left to the readers.

A twin of the web's `utils/secondCitation.ts`: keep the two in step. Patterns only: no table, no import from the readers.
"""
from __future__ import annotations

import re

MAX_CHARS = 500
_SUFFIX = r"(?:[ -]?(?:bis|ter|quater|quinquies|quinques|sexies|septies|octies|novies|nonies|[a-z]{0,7}decies|vicies|[a-z]{2,6}vicies)\b)"
_NUMBER = r"\d{1,4}" + _SUFFIX + r"*(?:\.\d{1,2})?(?![\d/])"
_ORDINAL = r"(?:prim|second|terz|quart|quint|sest|settim|ottav|non|decim|ultim|penultim)[oaie]|[ivx]+"
_PART = r"(?:comm[ai]\b|co\b\.?|cpv\b\.?|capovers[oi]\b|period[oi]\b)"
# What follows an article's number: its clause, or more numbers. One item at a time, each read in one way only, or a long
# list would be split every way it could.
_REST = (
    r"(?:(?: ?,(?: e)?| ed?| a| ?-) ?" + _NUMBER + r"(?! ?[°º]| ?(?:comma|co\.|co\b(?!\.)|cpv|capoverso)(?! ?\d))"
    r"|(?: ?,| ed?)? ?(?:(?:comm[ai]|co\b\.?|c\.(?= ?\d)|nn?\b\.?|numer[oi]|parr?\b\.?|paragraf[oi]|§) ?\d{1,4}" + _SUFFIX + r"?[°º)]?(?![\d/])"
    r"|(?:comma|co\.) (?:" + _ORDINAL + r")\b|(?:" + _ORDINAL + r")(?:(?: ?,| e) (?:" + _ORDINAL + r"))* " + _PART + r"(?! ?\d| (?:" + _ORDINAL + r")\b)"
    r"|\d{1,2}(?: ?[°º])? ?" + _PART + r"(?! ?\d)|(?:lett\b\.?|letter[ae]) ?[a-z]\b\)?(?:(?: ?,| ed?) ?[a-z]\))*|cpv\b\.?|capoverso\b|ss\b\.?|segg?\b\.?))*"
)
_ARTICLE = r"(?<![\w.])(?:artt?\b\.? ?|articol[oi] )" + _NUMBER + _REST
_MONTH = r"(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)"
_DAY = r"\d{1,2} ?[°º]?(?: ?" + _MONTH + r" ?|[/.-]\d{1,2}[/.-])\d{2,4}"
_KIND = (
    r"(?:d\.? ?lgs\b\.?(?: ?lgt\.?)?|d\.? ?p\.? ?c\.? ?m\b\.?|d\.? ?p\.? ?r\b\.?|r\.? ?d\.? ?l\b\.?|r\.? ?d\b\.?|d\.? ?l\b\.?|d\.? ?m\b\.?|l\b\.?(?: ?cost\b\.?)?"
    r"|legge(?: cost\b\.?| costituzionale)?|regio decreto(?:[ -]legge)?|decreto(?:[ -]legge| legislativo| ministeriale| del presidente della repubblica| del presidente del consiglio dei ministri))"
)
# The acts written by name: a closed list. «contratto», «regolamento», «codice disciplinare», «legge» are words that stand
# beside an article as well («art. 1351 contratto preliminare e art. 2932 c.c.»), and are no act here.
_NAMED = (
    r"(?:codice|cod\.) (?:civile|civ\.|penale|pen\.|(?:di )?(?:procedura|proc\.) (?:civile|civ\.|penale|pen\.)|(?:della )?strada|(?:del )?consumo|(?:della )?privacy"
    r"|(?:degli )?appalti|(?:dei )?contratti pubblici|(?:dell['’])?ambiente|(?:della )?crisi(?: d['’]impresa)?(?: e dell['’]insolvenza)?|(?:del )?processo (?:amministrativo|tributario)"
    r"|(?:della )?navigazione|(?:del )?terzo settore|(?:del )?turismo|antimafia|(?:delle )?assicurazioni(?: private)?|(?:dei )?beni culturali(?: e del paesaggio)?"
    r"|(?:della )?proprietà industriale|dell['’]amministrazione digitale|(?:deontologico|deont\.) forense)"
    r"|vecchio codice (?:(?:degli )?appalti|(?:dei )?contratti pubblici)"
    r"|(?:legge|l\.) (?:fallimentare|pinto)|(?:ordinamento|ord\.) (?:penitenziario|penit\.|pen\.)|statuto (?:dei diritti )?del contribuente"
    r"|convenzione europea dei diritti dell['’]uomo|(?:convenzione|conv\.) edu|carta di nizza|carta dei diritti fondamentali(?: dell['’]unione europea)?"
    r"|(?:testo unico|t\. ?u\.) (?:bancario|(?:dell['’])?edilizia|(?:sull['’])?immigrazione|(?:sugli )?stupefacenti|(?:degli )?enti locali|(?:della )?finanza)"
)
_ACT = (
    r"(?<![\w.])(?:" + _KIND + r" ?(?:del(?:l['’]| ) ?)?(?:" + _DAY + r",? ?n(?:r|um)?\b[.°]? ?\d{1,5}|(?:n(?:r|um)?\b[.°]? ?)?\d{1,5}(?: ?/ ?\d{2,4}|,? (?:del(?:l['’]| ) ?)?(?:" + _DAY + r"|\d{4}))?)(?![\d/])"
    r"|(?:regolamento|reg\.|direttiva|dir\.) ?(?:\(?(?:ue|cee?)\)? ?)?(?:n\. ?)?\d{1,4}/\d{1,4}(?:/(?:ue|cee?))?(?![\d/])"
    r"|(?:disp\. ?|disposizioni di )(?:att|prel|trans)[a-z]*\.? (?:del )?(?:cod(?:ice|\.) [a-zà-ù. ]{3,20}?|c\. ?[cp]\.(?: ?[cp]\.)?)"
    r"|c\. ?c\. ?i\.(?: ?i\.)?|c\. ?d\. ?s\.|c\. ?a\. ?d\.|c\. ?p\. ?[acip]\.|c\. ?[cp]\.|cc|cp|cp[acip]|cci|ccii|cad|cds|cost\b\.?|costituzione|preleggi|l\. ?f(?:all)?\."
    r"|tu(?:b|e|el|f|ir|lps|r|s|sl|sp|ssl)|tfue|gdpr|cedu|cdfue|pidcp|n\. ?t\. ?a\.|(?:statuto|st\.|stat\.) (?:dei )?lav(?:oratori|\.)"
    r"|" + _NAMED + r")(?![a-zà-ù\d])"
)
_OF = r" ?,? ?(?:(?:del(?:la|lo|l['’])?|dei|di cui al(?:la|l['’])?) ?)?(?:(?:citat|predett|medesim|stess|suddett|richiamat|menzionat|nuov)[oa] |vigente )?"
_WHOLE = re.compile(_ARTICLE + _OF + _ACT + r"|" + _ACT + r" ?,? ?" + _ARTICLE, re.IGNORECASE)
_BARE_FIRST = re.compile(r"\s*(?:ex )?" + _NUMBER + _REST + _OF + _ACT, re.IGNORECASE)
# What joins two citations: «e», «ed», «nonché», and the article or preposition after it («e l'art.»). The list is
# closed: any other word, or a comma alone, may make the second a part of the first («d.lgs. 231/2001 (a norma dell'art. 11
# della l. 300/2000)», «dall'art. 1 l. 92/2012, legge Fornero»), and refuses nothing.
_JOIN = (
    r"(?: ?,)? (?:ed?|nonché) (?:(?:dell|all|l)['’] ?"
    r"|(?:il|lo|la|i|gli|le|del|dello|della|dei|degli|delle|al|allo|alla|ai|agli|alle) )?"
)
_JOINED = re.compile(_REST + _JOIN, re.IGNORECASE)
# The second with no «art.», right after the first act: «art. 185 c.p. e 2059 c.c.».
_BARE_NEXT = re.compile(_JOIN + _NUMBER + _REST + _OF + _ACT, re.IGNORECASE)
# «statuto del contribuente art. 6-bis e art. 7 l. 212/2000», «TUB art. 117 e art. 119 d.lgs. 385/1993»: a name first and a
# number after may be one act, and are not refused. The four codes and the Costituzione are never cited by number.
_NEVER_BY_NUMBER = re.compile(r"cod(?:ice|\.) (?:civ|pen|(?:di )?proc)|c\.? ?[cp]\b(?!\.? ?[ai]\b)|cp[cp]\b|cost", re.IGNORECASE)
_BY_NUMBER = re.compile(r"(?<![\w.])(?:" + _KIND + r"|(?:regolamento|reg\.|direttiva|dir\.) ?(?:\(?(?:ue|cee?)\)?)?) ?(?:del(?:l['’]| ) ?)?(?:n\b|\d)", re.IGNORECASE)
_AN_ARTICLE = re.compile(r"\s*(?:ex )?(?:art|\d|reg|dir)", re.IGNORECASE)
_CONVERTED = re.compile(r"[ ,(]*conv(?:\.|ertit[oa])[a-zà-ù ,.'’]{0,60}?" + _ACT + r"\)?", re.IGNORECASE)
# Beside «D. L.» any word that may be an act counts: there the words are left as typed.
_ANY_ACT = re.compile(
    _ACT + r"|(?<![\w.])(?:t\. ?u\.|testo unico|cod\.|codice|legge|l\.(?= [a-zà-ù]{3})|convenzione|conv\. (?:edu|eur)|carta|contratto|ordinamento|regolamento|statuto)(?![a-zà-ù\d])",
    re.IGNORECASE)
_DL_SPACED = re.compile(r"(?<![\w.])(?<!r\. )d\. l\.? ?(?=n|\d)", re.IGNORECASE)
# The letter d of a list: «lett. d. l. 241/1990», «lettere c. e d. l. 104/1992».
_A_LETTER = re.compile(r"\blet(?:t|tera|tere)?\b[\sa-z,.]{0,20}$", re.IGNORECASE)
# Written small it is the decree-law only at the start, after its preposition or right after the article: anywhere else it
# may be the letter d («lett. a) e d. l. 241/1990», «punto d. l. 241/1990»).
_BEFORE_SMALL = re.compile(r"(?:^|\b(?:del|nel|dal|sul|il) |(?:^|(?<![\w.])(?:artt?\b\.? ?|articol[oi] ))" + _NUMBER + r"(?:(?: ?,| e) " + _NUMBER + r")* ?,? ?)$", re.IGNORECASE)


def two_citations(words: str) -> bool:
    """The first whole citation of the words is joined to another by «e» or «nonché»."""
    if len(words) > MAX_CHARS:
        return False
    words = " ".join(words.split())
    whole, bare = _WHOLE.search(words), _BARE_FIRST.match(words)
    first = bare if bare and (not whole or whole.start() > 0) else whole
    if not first:
        return False
    after = _WHOLE.search(words, first.end())
    second = _BARE_NEXT.match(words, first.end()) or (after if after and _JOINED.fullmatch(words, first.end(), after.start()) else None)
    if not second:
        return False
    named = not any(p.match(words, first.start()) for p in (_AN_ARTICLE, _NEVER_BY_NUMBER, _BY_NUMBER))
    return not (named and _BY_NUMBER.search(second.group(0)))


def decree_law(words: str) -> str:
    """«art. 83 D. L. n. 18/2020» with the «d.l.» the readers know: from its «L.» they read the legge n. 18. Only where
    it is the one act of the words: beside another the readers would mix the two. Its conversion («conv. in l. 27/2020»)
    is left out, or they would take the number of that law."""
    spaced = _DL_SPACED.search(words)
    if not spaced or len(words) > MAX_CHARS or _A_LETTER.search(words, 0, spaced.start()):
        return words
    if spaced.group(0)[0] == "d" and not _BEFORE_SMALL.search(words[:spaced.start()]):
        return words
    joined = _DL_SPACED.sub("d.l. ", words)
    act = _ANY_ACT.search(joined)
    if not act or not act.group(0).lower().startswith("d.l."):
        return words
    converted = _CONVERTED.match(joined, act.end())
    end = converted.end() if converted else act.end()
    return words if _ANY_ACT.search(joined, end) else f"{joined[:act.end()]}{joined[end:]}"
