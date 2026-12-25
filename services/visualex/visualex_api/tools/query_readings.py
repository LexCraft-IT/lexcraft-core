"""How many citations the words of a search hold, and what they are (design of 25 December 2026).

One article of one act is read as before. With more, nothing opens by itself: each reading is a row and the person
chooses («art. 7 l. 241/1990 e art. 2043 c.c.» opened art. 7 of the codice civile). The rule is written the safe way
round: what may open alone is listed in `_one_less`, here and nowhere else, and everything else asks.

1. An act written twice, by its name and its number: «statuto dei lavoratori (l. 300/1970)», «codice dei contratti
   pubblici (d.lgs. 50/2016)» (a version of a name that has had several).
2. «… come modificato / sostituito / introdotto / aggiunto da …»: the act written before stands, except a name that has
   had several versions, since the amended one may be the old one.
3. A decree-law and the law that converted it: the decree-law.

Tables and regexes only: no request, no log.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from typing import Callable, Optional

from .act_beside_name import ACT_SOURCE, CONTRACTS, OWN, VERSIONS, version_in
from .act_identity import NUMBERED_ACT_TYPES, identifies_act
from .act_resolver import AMBIGUOUS_NAMES, act_typed_with, ambiguous_act, known_act_names
from .alias_resolver import get_all_presets
from .article_clause import ARTICLE_CLAUSE_SOURCE
from .article_suffixes import ARTICLE_NUMBER_SOURCE, ARTICLE_SUFFIX_ALTERNATION, NUMBER_GOES_ON
from .map import ANNEX_SIGLE, NORMATTIVA_SEARCH
from .nl_parser import build_eu_act_pattern
from .sources import cite_act, cite_article

# As `parse_nl_query`: longer words are no citation.
MAX_CHARS = 500
# How far before an act the words that tie it to an article or to another act are looked for.
_NEAR = 160
MAX_CHOICES = 8

Reader = Callable[[str], tuple[Optional[dict], Optional[str]]]

# Names that are also a subject or a common word («art. 195 c.p.c. CTU», «c.c. locazioni abitative»): an act only
# right after an article.
_ALSO_WORDS = frozenset(
    "ctu cap cam cad cdc cce cra com cn cnd dora mica nis cbc camb prel tur tus cpo cpt cts".split()
    + [re.sub(r"[.\s]", "", name) for name in (
        "accertamento con adesione", "affido condiviso", "ammortizzatori sociali", "consenso informato e dat", "contratto a tutele crescenti",
        "equa riparazione", "equo canone", "locazioni abitative", "orario di lavoro", "orario lavoro", "ordinamento forense",
        "proprietà coltivatrice", "reati tributari", "ricorsi amministrativi", "tutele crescenti", "responsabilità sanitaria", "lavoro agile",
        "smart working", "mediazione civile", "unioni civili", "whistleblowing", "sanzioni amministrative tributarie",
        "diritto internazionale privato", "responsabilità amministrativa degli enti", "responsabilità professionale del personale sanitario",
        "responsabilità 231")])
# «art. 166 c.p.c. costituzione del convenuto»: a party's appearance, not the Constitution.
_AN_APPEARANCE = re.compile(r" (?:in giudizio|in mora|di |tardiva|del(?:l['’]| |la |le |lo ) ?(?!repubblica))", re.IGNORECASE)
# Spellings the tables lack, each with one they have.
_MORE_NAMES = {
    "c.d.s.": "cds", "c.c.i.i.": "ccii", "c.c.i.": "cci", "cod. proc. civ.": "c.p.c.", "l.f.": "legge fallimentare", "l. fall.": "legge fallimentare",
    "l.fall.": "legge fallimentare", "l. fallimentare": "legge fallimentare", "codice dei contratti": "codice dei contratti pubblici", "codice contratti": "codice dei contratti pubblici",
    "cod. contratti pubblici": "codice dei contratti pubblici", "cod. contr. pubbl.": "codice dei contratti pubblici", "cod. appalti": "codice appalti",
    "codice della privacy": "codice privacy", "c. privacy": "codice privacy", "cod. priv.": "codice privacy", "cod. privacy": "codice privacy", "codice protezione dati": "codice privacy", "codice strada": "codice della strada",
    "cod. della strada": "codice della strada", "disp. att. e trans. c.c.": "disp. att. c.c.", "disp. att. e trans. c.p.c.": "disp. att. c.p.c.", "carta costituzionale": "costituzione",
    "codice della crisi d'impresa": "codice della crisi", "codice della crisi dell'impresa": "codice della crisi", "cod. crisi": "codice della crisi",
    "stat. lav.": "st. lav.", "statuto lav.": "st. lav.", "ord. pen.": "ordinamento penitenziario", "c. cons.": "codice del consumo", "cod. cons.": "codice del consumo",
}

# Acts the tables do not read: beside another one they are a second citation all the same.
_UNREAD = ("cedu", "convenzione edu", "convenzione europea dei diritti dell'uomo", "ccnl")


def _key(name: str) -> str:
    return re.sub(r"[.\s]", "", name.lower().replace("’", "'"))


def _spelled(name: str) -> str:
    """A name as people type it: every dot left out, or all of them followed by a space («c. p. c.»)."""
    name = re.sub(r"\s+", " ", name.strip().lower().replace("’", "'"))
    if re.fullmatch(r"[a-z]{2,5}", name) and name not in ("cost", "mica", "dora", "prel"):
        return r"\.?".join(name) + r"\.?"  # «cpi», «c.p.i.»
    loose = re.sub(r"\\\.(?:\\ )?(?=.)", r"\\.? ?", re.escape(name)) if " " in name else re.escape(name).replace(r"\.", r"\.?")
    loose = re.sub(r"\\\.$", r"\\.?", loose)
    spaced = r"\. ".join(re.escape(p) for p in name.rstrip(".").split(".")) + r"\." if "." in name and " " not in name else ""
    return "|".join(p.replace("'", "['’] ?") for p in (spaced, loose) if p)


@lru_cache(maxsize=1)
def _names() -> dict[str, str]:
    """Every name of an act the tables read alone, by its letters."""
    kinds = {k.lower() for k, v in NORMATTIVA_SEARCH.items() if v.lower() in NUMBERED_ACT_TYPES}
    known = [*known_act_names(), *get_all_presets(), *ANNEX_SIGLE.values()]
    names = {_key(n): n.lower() for n in known if n.lower() not in kinds and n.lower().rstrip(".") not in kinds and not re.search(r"\d+/\d+", n)}
    return {**{_key(n): act for n, act in _MORE_NAMES.items()}, **names}


@lru_cache(maxsize=1)
def _mention() -> re.Pattern:
    kinds = {k.lower() for k, v in NORMATTIVA_SEARCH.items() if v.lower() in NUMBERED_ACT_TYPES} - {"l"}
    known = {n.lower() for n in [*known_act_names(), *get_all_presets(), *ANNEX_SIGLE.values()]} | set(_MORE_NAMES) | set(AMBIGUOUS_NAMES) | set(_UNREAD)
    typed = "|".join(_spelled(n) for n in sorted(known, key=lambda n: (-len(n), n)) if _key(n) in _names() or n in AMBIGUOUS_NAMES or n in _UNREAD)
    bare = "|".join(_spelled(k) for k in sorted(kinds, key=lambda n: (-len(n), n)))
    return re.compile(
        r"(?P<number>" + ACT_SOURCE + r"|" + build_eu_act_pattern() + r")"
        r"|(?P<name>(?<![\w.])(?:" + typed + r")(?![\w'’])(?!\.\w))(?P<version> ?(?:n\.? ?)?\d{2,3} ?/ ?(?:1933|1959|1996|2003|2006|2016|2019|2023)\b)?"
        # A kind and a number, with no year: «legge 104», «d.lgs. n. 231».
        r"|(?P<alone>(?<![\w.])(?:" + bare + r")(?![a-zà-ù]) ?(?:n\.? ?)?\d{1,5}\b(?![./]\d))", re.IGNORECASE)


_ITEM = ARTICLE_NUMBER_SOURCE + r"(?![\d/])"
# «2 comma» counts a paragraph, «9 co. 1» is an article with one.
_NEXT = _ITEM + r"(?! ?[°º]| (?:comma|co\.)(?! ?\d))"
_OF = r"(?: ?,)? ?(?:del(?:la |lo |l['’] ?| ))?"
_HEAD = re.compile(r"(?<![\w.])(?P<art>artt?\.? ?|articol[oi] )(?P<rest>" + _ITEM + r"(?:(?: ?, ?| ed? | ?- ?)" + _NEXT + r")*" + ARTICLE_CLAUSE_SOURCE + r")", re.IGNORECASE)
_LISTED = _ITEM + r"(?:(?: ?, ?| ed? | ?- ?)" + _NEXT + r")*"
_BARE = r"(?P<rest>" + _ITEM + r"(?:(?: ?, ?| ed? )" + _NEXT + r")*" + ARTICLE_CLAUSE_SOURCE + r")"
# «2043 c.c. e 2059 c.c.», «… c.c. e 2059»: a number that can only be an article.
_BARE_BEFORE = re.compile(r"(?:^|[,;(] ?|\be ?(?=\d)|\bed |\bo(?:vvero|ppure)? |\bex )" + _BARE + _OF + r"$", re.IGNORECASE)
_BARE_AFTER = re.compile(r" ?(?:[,;] ?|ed? )(?P<rest>" + _NEXT + r")(?= ?(?:$|[,;)]| ed? ))", re.IGNORECASE)
_AFTER_AN_ARTICLE = re.compile(r"(?:" + _HEAD.pattern.replace("?P<art>", "?:").replace("?P<rest>", "?:") + r"|^" + _ITEM + ARTICLE_CLAUSE_SOURCE + r")" + _OF + r"$", re.IGNORECASE)
_CLAUSE = re.compile(ARTICLE_CLAUSE_SOURCE, re.IGNORECASE)

# Between the two spellings of one act: punctuation, «di cui al», «approvato con».
_THE_SAME = re.compile(r"[ ,(\[–-]*(?:(?:di cui |approvat[oa] )(?:al(?:la|l['’])?|con(?: il| la| l['’])?)|recante(?: il| lo)?|c\.? ?d\.|cosiddett[oa])? *[“”«\"]? ?", re.IGNORECASE)
_OF_ITS_ARTICLE = r"(?:(?:artt?\.? ?|articol[oi] )" + _ITEM + ARTICLE_CLAUSE_SOURCE + _OF + r")?"
_BY = r"da(?:l|lla|ll['’]|gli|i|lle)? ?(?:successiv[oa] )?" + _OF_ITS_ARTICLE + r"$"
_AMENDED_BY = re.compile(
    r"(?<![ ,(])[ ,(]*+(?:(?:da ultimo |poi )?(?:così )?come |così |poi |quale |nel testo )?(?:mod(?:if)?\.|(?:modificat|sostituit|introdott|aggiunt|inserit|novellat)[oaie])"
    r"(?: ed? integrat[oaie])?,?(?: (?:da ultimo|in ultimo|poi|successivamente),?)? (?:ad opera (?:del(?:la |l['’]|) ?" + _OF_ITS_ARTICLE + r"|dell['’] ?" + _OF_ITS_ARTICLE + r")$|" + _BY + r")"
    # «modificato con d.l. 225/2010», never «ha sostituito con».
    r"|(?<![ ,(])[ ,(]*+(?:(?:così )?come |così |poi )?(?<!ha )(?<!aveva )(?:modificat|sostituit)[oaie] con(?: il| la| l['’])? ?$", re.IGNORECASE)
_AND_BY = re.compile(r" ?(?:,|,? ed?|,? e poi|,? nonché) " + _BY, re.IGNORECASE)
_CONVERTED = re.compile(
    r"(?<![ ,()])[ ,()]*+(?:come |poi )?(?:conv\.|conv(?= )|convertit[oa]\b)(?:[ ,(]*(?:con\b|mod(?:if)?\.|modif\b|modificazion[ei]\b|modifiche\b|in\b|nella\b|nell['’]|dalla\b|dall['’]|"
    r"legge\b|(?:artt?\.? ?|articolo )" + _ITEM + ARTICLE_CLAUSE_SOURCE + r"(?: ?,)? della\b))*[ ,)]*", re.IGNORECASE)
_NOTHING_NAMED = re.compile(
    r"(?:[ ,;.()°º\d-]|\b(?:ed?|o|nonché|comm[ai]|co|c|nn?|numer[oi]|lett|letter[ae]|[a-z]\)|periodo|capoverso|cpv|par|ss|segg?|seguenti|ex|v|cfr|"
    r"primo|secondo|terzo|quarto|quinto|ultimo|" + ARTICLE_SUFFIX_ALTERNATION + r"|in relazione|in combinato disposto|in riferimento|(?:[dns]|a|co)?[ae]?l(?:la|lo|l['’])?|con|de[il])(?![\wà-ù]))*", re.IGNORECASE)
_TO_ITS_CODE = re.compile(r" ?(?:,|al|del)? ?", re.IGNORECASE)


@dataclass(frozen=True)
class _Act:
    start: int
    end: int
    # The words to read it by: a name in the tables' spelling, or the act as typed.
    text: str
    numbered: bool
    # A name that has had several versions, typed with no number.
    several: Optional[str]
    pair: tuple[str, str]
    kind: str
    # None for a spelling of two acts («tua»).
    read: Optional[dict]


@dataclass(frozen=True)
class _Head:
    start: int
    end: int
    rest: str
    # «art.» is written before it, not only its number.
    said: bool = True


def _acts(words: str, reader: Reader) -> tuple[list[_Act], list[tuple[int, int]]]:
    """The acts the words name, and where a name stands that is there as a common word."""
    out, common = [], []
    for m in _mention().finditer(words):
        text, end = m.group(0), m.end()
        if m["name"]:
            key = _key(m["name"])
            if (key in _ALSO_WORDS or key == "costituzione" and _AN_APPEARANCE.match(words, end)) and not _AFTER_AN_ARTICLE.search(words, max(0, m.start() - _NEAR), m.start()):
                common.append((m.start(), end))
                continue
            text = m["name"] if ambiguous_act(m["name"]) else _names().get(key, m["name"]) + (m["version"] or "")
        read = reader(text)[0]
        kind = str((read or {}).get("act_type") or "").casefold()
        pair = (str((read or {}).get("act_number") or ""), str((read or {}).get("date") or "")[:4])
        several = None
        if m["name"]:
            if kind in OWN:
                pair = OWN[kind]
            several = None if m["version"] else kind if kind in VERSIONS else CONTRACTS if re.search("appalti", text) else None
        out.append(_Act(m.start(), end, text, not m["name"], several, pair, kind, read))
    return out, common


def _heads(words: str, acts: list[_Act]) -> list[_Head]:
    def free(start: int, end: int, heads: list[_Head]) -> bool:
        return not any(x.start < end and start < x.end for x in (*acts, *heads))

    heads = [_Head(m.start(), m.end(), m["rest"]) for m in _HEAD.finditer(words) if free(m.start(), m.start("rest") + 1, [])]
    for i, act in enumerate(acts):
        since = acts[i - 1].end if i else 0
        bare = _BARE_BEFORE.search(words, max(since, act.start - _NEAR), act.start)
        # «artt. 2, comma 1, e 13 c.p.», never «art. 61 n. 1 bis e 2 c.p.»: after an article, only past a comma.
        led = words[:bare.start("rest")].rstrip() if bare else ""
        led = led[:-2].rstrip() if led.endswith(" e") else led
        if bare and any(h.start >= since and h.end <= bare.start("rest") for h in heads) and not led.endswith(","):
            continue
        if bare and free(bare.start("rest"), bare.end("rest"), heads):
            heads.append(_Head(bare.start("rest"), bare.end("rest"), bare["rest"], False))
    for act in acts:
        after = _BARE_AFTER.match(words, act.end)
        if after and heads and heads[0].start < act.start and free(after.start("rest"), after.end("rest"), heads):
            heads.append(_Head(after.start("rest"), after.end("rest"), after["rest"], False))
    return sorted(heads, key=lambda h: h.start)


def _same(a: _Act, b: _Act, day: Optional[date]) -> bool:
    if not a.numbered and not b.numbered:
        return a.read is not None and b.read is not None and (a.kind, a.pair, a.read.get("annex")) == (b.kind, b.pair, b.read.get("annex"))
    if a.pair[0] and a.pair[0] == b.pair[0] and (a.pair[1] == b.pair[1] or not (a.pair[1] and b.pair[1])):
        return True  # also «legge 40 (l. 40/2004)», «codice della crisi, d.lgs. n. 14»
    # A spelling of two acts, or a name whose act changes with the day: «TUA (d.lgs. 152/2006)», «TUIR (d.P.R. 917/1986)».
    return any(not name.numbered and all(act.pair) and (name.read is None or name.read.get("notice")) and act_typed_with(name.text, *act.pair, day)
               for name, act in ((a, b), (b, a)))


def _without(words: str, start: int, end: int) -> str:
    left, right = words[:start], words[end:]
    if words[start:end].count("(") > words[start:end].count(")"):
        right = right.replace(")", " ", 1)
    return re.sub(r"\( *\)", " ", re.sub(r" +(?=[,;)])", "", " ".join(f"{left} {right}".split()))).strip(" ,;")


def _one_less(words: str, acts: list[_Act], heads: list[_Head], day: Optional[date]) -> Optional[str]:
    """The words without an act that one of the safe forms says is no second citation; None when none does."""
    for i in range(len(acts) - 1, 0, -1):
        before, act = acts[i - 1], acts[i]
        between = words[before.end:act.start]
        if before.kind.endswith("decreto legge") and act.kind == "legge" and _CONVERTED.fullmatch(between):
            return _without(words, before.end, act.end)
        first = i
        while first > 1 and _AND_BY.fullmatch(words[acts[first - 1].end:acts[first].start]):
            first -= 1
        led = _AMENDED_BY.search(words, max(0, acts[first].start - _NEAR), acts[first].start)
        if led and led.start() >= acts[first - 1].end:
            if acts[first - 1].several:
                continue
            return _without(words, led.start(), act.end)
        if before.kind == "preleggi" and act.kind == "codice civile" and _TO_ITS_CODE.fullmatch(between):
            return _without(words, before.end, act.end)
        tied = _THE_SAME.fullmatch(between)
        if _same(before, act, day):
            # A code is read by its name (the c.c. is an annex of its decree), any other act by its number and year.
            named = next((a for a in (before, act) if not a.numbered and (a.kind in OWN or (a.read or {}).get("annex"))), None)
            keep = named or next((a for a in (act, before) if a.numbered and a.pair[1]), before)
            if tied:
                return _without(words, before.end, act.end) if keep is before else _without(words, before.start, act.start)
            if len(heads) < 2:
                gone = act if keep is before else before
                return _without(words, gone.start, gone.end)
        elif tied:
            name, other = (before, act) if before.several else (act, before)
            if name.several and other.numbered and other.pair in VERSIONS[name.several]:
                return _without(words, before.end, act.end) if name is act else _without(words, before.start, act.start)
    return None


def _pairs(words: str, heads: list[_Head], acts: list[_Act]) -> list[tuple[Optional[_Head], _Act]]:
    """Each article with the act, or the acts, it may be of."""
    if not heads:
        return [(None, act) for act in acts]
    if len(heads) == 1:
        after = [a for a in acts if a.start > heads[0].start]
        return [(heads[0], a) for a in after + [a for a in acts if a not in after]]
    out: list[tuple[Optional[_Head], _Act]] = []
    act_first = acts[0].start < heads[0].start  # «l. 241/1990, art. 7, e c.c., art. 2043»
    for i, head in enumerate(heads):
        since, until = heads[i - 1].end if i else 0, heads[i + 1].start if i + 1 < len(heads) else None
        before = [a for a in acts if since <= a.start < head.start]
        after = [a for a in acts if a.start > head.start and (until is None or a.start < until)]
        own = (before or (after if until is None else [])) if act_first else after
        if act_first and until is None and before:
            own = before + after
        # «art. 7 e art. 8 l. 241/1990», «art. 2043 c.c. e art. 2059». Never past words that name something unread.
        if not own and _NOTHING_NAMED.fullmatch(words[head.end:until]):
            earlier, later = [a for a in acts if a.start < head.start][-1:], [a for a in acts if a.start > head.start][:1]
            own = earlier if act_first else later + earlier if later and not since == 0 and earlier else later or earlier
        out += [(head, a) for a in own]
    return out


def _choices(words: str, acts: list[_Act], heads: list[_Head], reader: Reader) -> tuple[list[dict], bool]:
    """(each reading as `{name, parsed, display}`, in the order written; whether every one was read)."""
    found: list[dict] = []
    seen: set[tuple] = set()
    every = True

    def add(params: Optional[dict], typed_act: str) -> None:
        nonlocal every
        if not params or not params.get("act_type"):
            every = False
            return
        parsed = {k: v for k, v in params.items() if k != "notice"}
        # The same act by its name and by its number is one row.
        kind = str(parsed["act_type"]).casefold()
        number = (parsed.get("act_number"), str(parsed.get("date") or "")[:4])
        same = (OWN.get(kind) or (number if number[0] else kind), parsed.get("article"), parsed.get("annex"), kind == "preleggi")
        if same in seen:
            return
        seen.add(same)
        norm = {"tipo_atto": parsed["act_type"], "numero_atto": parsed.get("act_number"), "data": parsed.get("date"), "allegato": parsed.get("annex")}
        whole = identifies_act(parsed)
        display = cite_act(norm) if whole else typed_act
        article = str(parsed.get("article") or "").replace(",", ", ")
        name = (cite_article({**norm, "numero_articolo": article}) if whole else f"art. {article} {display}") if article else display
        found.append({"name": name.replace("art. ", "artt. ", 1) if "," in article else name, "parsed": parsed, "display": display})

    pairs = _pairs(words, heads, acts)
    every = all(any(head is h for h, _ in pairs) for head in heads)
    for head, act in pairs:
        clause = _CLAUSE.match(words, act.end).group(0) if head and head.start < act.start else ""
        typed = f"art. {head.rest} {{}}{clause}" if head else "{}"
        names = [act.text] if act.read is not None else list(ambiguous_act(act.text) or ())
        every = every and bool(names)
        for name in names:
            add(reader(typed.format(name))[0], act.text)
        if act.several:
            for other in acts:
                version = version_in(act.several, other.pair[1]) if other is not act and other.numbered else None
                if version and (version.act_number, version.year) not in [a.pair for a in acts]:
                    alone = reader(f"art. {head.rest}{clause} c.c.")[0] if head else {}
                    add({**{k: v for k, v in (alone or {}).items() if k in ("article", "comma", "parte")}, **version.params()}, "")
    return found, every


def _alone(words: str, acts: list[_Act], heads: list[_Head], reader: Reader) -> str:
    """The words left with one act, or that act and its article where the reader does not follow the rest («cod. cons.»)."""
    if not acts or not heads or reader(words)[0]:
        return words
    listed = re.match(_LISTED, heads[0].rest, re.IGNORECASE).group(0)
    if re.search(r",| ed? ", listed):
        return f"artt. {listed} {acts[0].text}"
    clause = _CLAUSE.match(words, acts[0].end).group(0) if heads[0].start < acts[0].start else ""
    return f"art. {heads[0].rest} {acts[0].text}{clause}"


def readings(query: str, reader: Reader, day: Optional[date] = None) -> tuple[Optional[str], list[dict]]:
    """(the words of the one citation to read, []) or (None, its readings to choose from: none when they cannot be told).

    `reader` reads one citation. The words come back as typed when they hold one act and one article."""
    words = " ".join(query.split())
    if len(words) > MAX_CHARS:
        return query, []
    typed = words
    for _ in range(12):
        acts, common = _acts(words, reader)
        if acts and common:
            words = _without(words, *common[-1])
            continue
        heads = _heads(words, acts)
        if len(acts) < 2 and len(heads) < 2:
            if words != typed:
                return _alone(words, acts, heads, reader), []
            # «art. 166 c.p.c. del convenuto»: the reader stops at the words after a code; the citation is one all the same.
            # Never past a number left over, which may be another act's («jobs act n. 22/2015») or another article.
            named = len(acts) == len(heads) == 1 and heads[0].said and not acts[0].numbered and acts[0].kind != "costituzione"
            left = "".join(c if not any(x.start <= i < x.end for x in (*acts, *heads)) else " " for i, c in enumerate(words)) if named else "0"
            return (_alone(words, acts, heads, reader) if not re.search(r"\d", left) and not NUMBER_GOES_ON.match(words, heads[0].end) else query), []
        if len(acts) == 1 and heads[0].said and not any(h.said for h in heads[1:]) and all(h.start < acts[0].start for h in heads):
            # «artt. 2, comma 1, e 3 Cost.»: a list, as «artt. 2 e 3 Cost.».
            numbers = [re.match(_LISTED, h.rest, re.IGNORECASE).group(0) for h in heads]
            return f"artt. {', '.join(numbers)} {acts[0].text}", []
        shorter = _one_less(words, acts, heads, day)
        if shorter is None or shorter == words:
            break
        words = shorter
    if not acts:
        return query, []
    choices, every = _choices(words, acts, heads, reader)
    if every and len(choices) == 1:
        parsed = choices[0]["parsed"]
        return f"art. {parsed['article']} {acts[0].text}" if parsed.get("article") else acts[0].text, []
    return None, choices if len(choices) <= MAX_CHOICES else []
