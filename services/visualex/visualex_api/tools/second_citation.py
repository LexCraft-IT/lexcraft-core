"""Two whole citations in the words of one search, each with its article and its act (25 December 2026).

«art. 7 l. 241/1990 e art. 2043 c.c.» opened art. 7 of the codice civile: two citations read as one name an article
nobody wrote. `two_citations` only refuses: it never reads one, and any words it does not know are left to the readers.

A twin of the web's `utils/secondCitation.ts`: keep the two in step. Patterns only: no table, no import from the readers.
"""
from __future__ import annotations

import re
from collections import Counter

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
    r"(?:codice|cod\.) (?:civile|civ\.|penale|pen\.|(?:di )?(?:procedura|proc\.) (?:civile|civ\.|penale|pen\.)|(?:della )?strada|(?:del )?consumo|cons\.|(?:della )?privacy"
    r"|(?:degli )?appalti|(?:dei )?contratti pubblici|(?:dell['’])?ambiente|(?:della )?crisi(?: d['’]impresa)?(?: e dell['’]insolvenza)?|(?:del )?processo (?:amministrativo|tributario)"
    r"|(?:della )?navigazione|(?:del )?terzo settore|(?:del )?turismo|antimafia|(?:delle )?assicurazioni(?: private)?|(?:dei )?beni culturali(?: e del paesaggio)?"
    r"|(?:della )?proprietà industriale|dell['’]amministrazione digitale|(?:deontologico|deont\.) forense)"
    r"|vecchio codice (?:(?:degli )?appalti|(?:dei )?contratti pubblici)"
    r"|(?:legge|l\.) (?:fallimentare|pinto)|(?:ordinamento|ord\.) (?:penitenziario|penit\.|pen\.)|statuto (?:dei diritti )?del contribuente"
    r"|convenzione europea dei diritti dell['’]uomo|(?:convenzione|conv\.) edu|carta di nizza|carta dei diritti fondamentali(?: dell['’]unione europea)?"
    r"|(?:testo unico|t\. ?u\.) (?:bancario|(?:dell['’])?edilizia|(?:sull['’])?immigrazione|(?:sugli )?stupefacenti|(?:degli )?enti locali|(?:della )?finanza)"
)
ACT_SOURCE = _ACT = (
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
# closed: any other word may make the second a part of the first («d.lgs. 231/2001 (a norma dell'art. 11 della
# l. 300/2000)»), and refuses nothing.
_THE = (
    r"(?:(?:dell|all|l)['’] ?"
    r"|(?:il|lo|la|i|gli|le|del|dello|della|dei|degli|delle|al|allo|alla|ai|agli|alle) )?"
)
_JOIN = r"(?: ?,)? (?:ed?|nonché) " + _THE
_JOINED = re.compile(_REST + _JOIN, re.IGNORECASE)
# A comma or a semicolon joins them too (28 December 2026), but may also write one act twice: see `_one_act`.
_LISTED = re.compile(_REST + r" ?[,;] ?" + _THE, re.IGNORECASE)
# «art. 2043 c.c., 185 c.p.»: with no «art.», only right before its act: «2, 3 co.» and «2017, l. 24/2017» are no article,
# nor is a year, unless of a code never cited by number («2059 c.c.»).
_LISTED_BARE = re.compile(
    r" ?[,;] ?(?:ex )?(?:(?!(?:19|20)\d\d )" + _NUMBER + r"(?:(?: ?,| e) " + _NUMBER + r"){0,6} (?:del(?:la|l['’])? ?)?" + _ACT
    + r"|" + _NUMBER + r" (?:del(?:la)? )?(?:c\. ?(?:c\.|p\.(?: ?[cp]\.)?)(?! ?[ai]\b)|cc|cp|cp[cp]|cost\b\.?|costituzione"
    r"|codice (?:civile|penale|di procedura (?:civile|penale)))(?![a-zà-ù\d]))", re.IGNORECASE)
# The second with no «art.», right after the first act: «art. 185 c.p. e 2059 c.c.».
_BARE_NEXT = re.compile(_JOIN + _NUMBER + _REST + _OF + _ACT, re.IGNORECASE)
# «statuto del contribuente art. 6-bis e art. 7 l. 212/2000», «TUB art. 117 e art. 119 d.lgs. 385/1993»: a name first and a
# number after may be one act, and are not refused. The four codes and the Costituzione are never cited by number.
_NEVER_BY_NUMBER = re.compile(r"cod(?:ice|\.) (?:civ|pen|(?:di )?proc)|c\.? ?[cp]\b(?!\.? ?[ai]\b)|cp[cp]\b|cost", re.IGNORECASE)
_BY_NUMBER = re.compile(r"(?<![\w.])(?:" + _KIND + r"|(?:regolamento|reg\.|direttiva|dir\.) ?(?:\(?(?:ue|cee?)\)?)?) ?(?:del(?:l['’]| ) ?)?(?:n\b|\d)", re.IGNORECASE)
_AN_ARTICLE = re.compile(r"\s*(?:ex )?(?:art|\d|reg|dir)", re.IGNORECASE)
_CONVERTED = re.compile(r"[ ,(]*conv(?:\.|ertit[oa])[a-zà-ù ,.'’]{0,60}?" + _ACT + r"\)?", re.IGNORECASE)
# «e s.m.i.», «st. lav. (l. 300/1970)»: after an act, still of it.
_STILL_IT = re.compile(r",? e (?:s\. ?m\. ?i\.|ss\. ?mm\. ?(?:e )?ii\.|succ(?:\.|essive) mod(?:\.|if\.|ifiche|ificazioni)(?: e(?:d)? int(?:\.|egr\.|egrazioni))?)| ?\(" + _ACT + r"\)", re.IGNORECASE)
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


# «art. 10 d.l. 76/2020, l. 120/2020, art. 1», «art. 33 codice del consumo, d.lgs. 206/2005, art. 34»: the act written first
# only in the second is the law that converts or amends the first, or the code's own number; the first is the one read.
_ITS_LAW = re.compile(r" ?, ?(?:l\.|legge) ?(?:del |\d|n)", re.IGNORECASE)
_DLGS_FIRST = re.compile(_ARTICLE + _OF + r"(?:d\.? ?lgs|decreto legislativo)", re.IGNORECASE)
_A_DECREE = re.compile(r" ?, ?(?:d\.? ?lgs\b|d\.? ?l\b|decreto[ -]leg)", re.IGNORECASE)
_BY_ITS_NUMBER = re.compile(r" ?, ?" + _KIND + r" ?(?:del |\d|n)", re.IGNORECASE)
_A_CODE = re.compile(_ARTICLE + _OF + r"cod", re.IGNORECASE)
# The numbers of the acts most often written both ways: «art. 117 TUB, d.lgs. 385/1993, art. 118» is one act.
_ITS_NUMBER = {
    "tub": "385/93", "tuf": "58/98", "tuel": "267/00", "tuir": "917/86", "tusl": "81/08", "cds": "285/92", "gdpr": "679/16",
    "stlav": "300/70", "cad": "82/05", "cpa": "104/10", "cci": "14/19", "ccii": "14/19", "leggepinto": "89/01", "lpinto": "89/01",
    "leggefallimentare": "267/42", "lfall": "267/42", "lf": "267/42",
    "cstrada": "285/92", "ccrisi": "14/19", "ccrisidimpresa": "14/19", "ccrisidimpresaeinsolvenza": "14/19", "cprocessoamministrativo": "104/10", "cconsumo": "206/05",
    "ccons": "206/05", "cprivacy": "196/03", "tuedilizia": "380/01", "testounicoedilizia": "380/01", "tubancario": "385/93", "testounicobancario": "385/93",
}
_FIRST_NUMBER = re.compile(r"(?:^[ ,;]*(?:ex )?|(?:artt?\b\.? ?|articol[oi] ))(" + _NUMBER + r")", re.IGNORECASE)
_LED_BY = re.compile(r"^[ ,;]*(?:(?:ed?|nonché) )?" + _THE, re.IGNORECASE)
_AN_ARTICLE_S = re.compile(_ARTICLE + r"|^[ ,;]*(?:ex )?" + _NUMBER + _REST, re.IGNORECASE)


def _act_said(citation: str) -> tuple[str, list[str]]:
    """The act of a whole citation: its letters, the four codes by their initials, and its numbers, a year by its last two."""
    act = _AN_ARTICLE_S.sub(" ", _LED_BY.sub("", citation.lower()), count=1)
    for words, letters in ((r"codice|cod\.", "c"), (r"civile|civ\.", "c"), (r"penale|pen\.", "p"), (r"(?:di )?(?:procedura|proc\.)", "p"),
                           ("costituzione", "cost"), (r"(?:statuto|stat\.|st\.) (?:dei )?lav(?:oratori|\.)", "stlav"), (r"^\W*del(?:la|lo|l['’])? ", "")):
        act = re.sub(words, letters, act)
    name = re.sub(r"[^a-zà-ù]", "", re.sub(r"\bdel(?:la|lo|l['’])? ?|\b(?:di|dei|degli|sull['’]|dell['’]) ?", "", act))
    numbers = re.findall(r"\d+", act) or re.findall(r"\d+", _ITS_NUMBER.get(name, ""))
    return name, sorted(n[-2:] if len(n) == 4 else n for n in numbers)


def _one_act(first: str, second: str) -> bool:
    """Two citations a comma divides that may be of one act: the same act, or the same article, as where the act is written
    by its name and by its number («art. 122 codice del consumo, d.lgs. 206/2005, art. 122»)."""
    (name, numbers), (other, others) = _act_said(first), _act_said(second)
    if numbers and others:
        shared = (Counter(numbers) & Counter(others)).total()
        same = shared > 1 and shared == min(len(numbers), len(others))
    else:
        same = name == other and numbers == others
    if same or ";" in second[:2]:
        return same
    if _AN_ARTICLE.match(first):
        if _A_CODE.match(first) and _BY_ITS_NUMBER.match(second) or _BY_NUMBER.search(first) and _ITS_LAW.match(second):
            return True
        if _DLGS_FIRST.match(first) and _A_DECREE.match(second):
            return True
    a, b = _FIRST_NUMBER.search(first), _FIRST_NUMBER.search(second)
    return bool(a and b) and re.sub(r"[ -]", "", a.group(1).lower()) == re.sub(r"[ -]", "", b.group(1).lower())


def two_citations(words: str) -> bool:
    """A whole citation of the words is joined to another by «e» or «nonché», or by a comma or a semicolon if of another act."""
    if len(words) > MAX_CHARS:
        return False
    words = " ".join(words.split())
    whole, bare = _WHOLE.search(words), _BARE_FIRST.match(words)
    first = bare if bare and (not whole or whole.start() > 0) else whole
    if not first:
        return False
    start, end = first.span()
    named = not any(p.match(words, start) for p in (_AN_ARTICLE, _NEVER_BY_NUMBER, _BY_NUMBER))
    second = None
    while True:
        after_all = end
        while more := _CONVERTED.match(words, after_all) or _STILL_IT.match(words, after_all):
            after_all = more.end()
        alone = second is None and after_all == end  # «e» between the first two, with nothing after the first act
        joined = _BARE_NEXT.match(words, after_all)
        after = None if joined else _WHOLE.search(words, after_all)
        if after and _JOINED.fullmatch(words, after_all, after.start()):
            joined = after
        second = joined or _LISTED_BARE.match(words, after_all) or (
            after if after and _LISTED.fullmatch(words, after_all, after.start()) else None)
        if not second:
            return False
        if named and _BY_NUMBER.search(second.group(0)):
            return False
        if joined and alone or not _one_act(words[start:end], words[after_all:second.end()]):
            return True
        start, end = second.span()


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
