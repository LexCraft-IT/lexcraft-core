"""A norm typed as a lawyer types it, read into the API's parameters — the search's reading.

`/parse_query` reads one string with it before it builds the URN; `/parse_query_batch` reads
up to 200 with it and stops there (design 2026-10-29-document-analysis §4.4). One function,
so the two routes cannot drift. Tables and regexes only: no request, no log, no cache.
"""
from __future__ import annotations

import re
from datetime import date
from typing import Optional

from .act_identity import NUMBERED_ACT_TYPES, identifies_act
from .act_resolver import ambiguous_act, known_act_names, resolve_atto
from .article_clause import ARTICLE_CLAUSE_SOURCE
from .article_suffixes import (
    ARTICLE_NUMBER_SOURCE, ARTICLE_SUFFIX_ALTERNATION, canonical_article_spelling, split_dotted_paragraph, with_its_dot,
)
from .alias_resolver import get_all_presets, resolve_alias, split_article
from .act_beside_name import choose, former_code, split_name_and_act, version_of, written_first
from .nl_parser import parse_nl_query, read_article_clause
from .recital_clause import split_recital_clause
from .regional_law import local_law
from .sources import cite_act

# The acts with numbered recitals (spec 2026-11-17 §1): a regulation or a directive of the Union.
RECITAL_ACT_TYPES = frozenset({"regolamento ue", "direttiva ue"})
# The act's fields a refused recital reading keeps: never an article (or its comma, part, annex),
# so a reader that does not know `refusal` finds no article to add or open (spec §3.2).
_ACT_FIELDS = ("act_type", "act_number", "date")
# An article named in what is left, though no act was read with it: «art. 4 e considerando 26».
_ARTICLE_HEAD = re.compile(r"\bart(?:icol[oi]|t?\.)?\s*[0-9]", re.IGNORECASE)


# A law named by its number alone («legge 40», «l. 104»), with no year anywhere in the words.
_LAW_BY_NUMBER = re.compile(r"\b(?:legge|l\.)\s*(\d{1,5})\b(?!\s*(?:/|del\b|,?\s*n\.))", re.IGNORECASE)
_A_YEAR = re.compile(r"\b(?:1[89]|20)\d{2}\b")
# The article named («art. 1950»): its number is not a year.
_ARTICLE_NUMBER = re.compile(r"\bart(?:icol[oi]|t?\.)?\s*\d+\S*", re.IGNORECASE)


def _number_only_notice(query: str, params: dict) -> Optional[str]:
    """C10: the presets read a few laws by their number alone («legge 40» is the l. 40/2004, as lawyers
    say it). Every year has a law with that number, so the reading says which it took and how to ask
    for another: the one line the search shows with it (`notice`)."""
    found = _LAW_BY_NUMBER.search(query)
    if not found or _A_YEAR.search(_ARTICLE_NUMBER.sub(" ", query)) or str(params.get("act_type", "")).casefold() != "legge":
        return None
    number = found.group(1)
    year = str(params.get("date", ""))[:4]
    if params.get("act_number") != number or not year:
        return None
    return (f"«legge {number}» è letta come la legge n. {number} del {year}, la più citata con questo "
            f"numero: per un’altra scrivi anche l’anno (l. {number}/AAAA).")


# A number with no «art.» at either end of the words, with its ordinal if any: «2043 c.c.», «615-ter c.p.»,
# «615ter cp», «cp 615 ter». The words are first squeezed to single spaces and capped, and no two `\s*` touch:
# a long run of spaces costs no backtracking.
_BARE_MAX = 200
_BARE_NUMBER = r"((?!\d{6})" + ARTICLE_NUMBER_SOURCE + r")"
# «2645 ter, lett. a) c.c.»: the ordinal is the number's own, never the first word of the rest.
_BARE_ARTICLE_FIRST = re.compile(
    r"^" + _BARE_NUMBER + r"(?![\d/.]),? (?!(?:" + ARTICLE_SUFFIX_ALTERNATION + r")\b)(\D.*)$", re.IGNORECASE)
_BARE_ARTICLE_LAST = re.compile(r"^(\D*) " + _BARE_NUMBER + r"$", re.IGNORECASE)


def _read_bare_article(query: str, day: Optional[date]) -> Optional[tuple[dict, str]]:
    """«2043 c.c.», «615-ter c.p.», «cp 615 ter»: an act with no number or year of its own (a code,
    the Constitution) and one number beside it with no «art.»: the number is the article, never a
    year or an act number (the owners' walkthrough, 12 December 2026: «se io inverto cc e 2043 non lo
    piglia»; the web's search reads it so too). None when the rest names a numbered act, or holds a
    digit of its own («cp 575 e 576», «cost. 1 comma 2»: which number is the article is not guessed)."""
    words = with_its_dot(" ".join(query.split()))
    if len(words) > _BARE_MAX:
        return None
    found = _BARE_ARTICLE_FIRST.match(words)
    if found:
        number, rest = found.group(1), found.group(2)
    else:
        found = _BARE_ARTICLE_LAST.match(words)
        if not found:
            return None
        rest, number = found.group(1), found.group(2)
    if re.search(r"\d", rest):
        return None
    params, source = _read_named(rest, day)
    if (not params or not params.get("act_type") or params.get("article") or params.get("annex")
            or str(params["act_type"]).casefold() in NUMBERED_ACT_TYPES):
        return None
    return {**params, "article": canonical_article_spelling(number)}, source


_ASK = "ask"


def _name_and_act(query: str, day: Optional[date] = None) -> Optional[tuple[str, dict, dict]]:
    """(what stands, the name's reading, the act's) for a code's name followed by another act written in full
    (`act_beside_name`): "name", "act" or "ask". None for every other query, two articles included."""
    words = " ".join(query.split())
    split = split_name_and_act(words) if len(words) <= _BARE_MAX else None
    if split is None:
        return None
    head, rest, act, amending = split
    if not _ARTICLE_HEAD.search(rest) or len(re.findall(r"\bart(?:icol[oi]|t?\.)", rest, re.IGNORECASE)) > 1:
        return None
    named, _ = _read_named(head, day)
    if not named or not named.get("act_type") or named.get("annex"):
        return None
    stands = choose(named, act)
    if stands is None:
        return None
    params, _ = _read_named(rest, day)
    if not params or not params.get("article") or params.get("act_type") != named["act_type"]:
        return None
    clause = {k: v for k, v in params.items() if k in ("article", "comma", "parte")}
    return "name" if amending else stands, params, {**version_of(str(named["act_type"]), act).params(), **clause}


def name_beside_act(query: str, day: Optional[date] = None) -> Optional[tuple[dict, dict]]:
    """(the reading that stands, the other one) for a code's name and another act side by side; None when there are not
    two. The caller asks when it knows that the first has no such article."""
    found = _name_and_act(query, day)
    if found is None or found[0] in (_ASK, "same"):
        return None
    return (found[1], found[2]) if found[0] == "name" else (found[2], found[1])


def _the_act_beside_the_code(query: str, params: dict) -> dict:
    """The act written before a code's name, or the version of it that the number typed with the name says."""
    if params.get("annex") or len(re.findall(r"\bart(?:icol[oi]|t?\.)", query, re.IGNORECASE)) > 1:
        return params
    code = str(params.get("act_type") or "")
    act = former_code(code, params.get("act_number"), params.get("date")) or written_first(" ".join(query[:_BARE_MAX].split()), code)
    if act is None:
        return params
    read = act.params()
    if str(params.get("date") or "").startswith(f"{act.year}-"):
        read["date"] = params["date"]
    return {**{k: v for k, v in params.items() if k != "notice"}, **read}


def _read(query: str, day: Optional[date] = None) -> tuple[Optional[dict], Optional[str]]:
    beside = _name_and_act(query, day)
    if beside is not None:
        stands, name, act = beside
        if stands == _ASK:
            return None, None
        if stands == "act":
            return act, "nl_parser"
        if stands == "same":
            written = str((_read_named(query, day)[0] or {}).get("date") or "")
            # The day written in full is kept.
            return ({**name, "date": written} if written.startswith(f"{act['date'][:4]}-") else name), "alias"
        other = f"{act['act_type']} n. {act['act_number']} del {act['date'][:4]}"
        return {**name, "notice": name.get("notice") or f"È letto l’articolo dell’atto che hai nominato. Per quello dell’altro scrivi: art. {name['article']} {other}."}, "alias"
    params, source = _read_named(query, day)
    if params:
        params = _the_act_beside_the_code(query, params)
    # Only where the first reading named no article and no annex, and no numbered act: «codice appalti 2006»
    # is the d.lgs. 163/2006, «cpa allegato 1» the c.p.a.'s annex, never an article.
    if params is None or not (params.get("article") or params.get("annex")
                              or str(params.get("act_type") or "").casefold() in NUMBERED_ACT_TYPES):
        bare = _read_bare_article(query, day)
        if bare is not None:
            params, source = bare
    # «art. 6.1 GDPR»: article 6, its first paragraph.
    typed = (params or {}).get("article")
    article, paragraph = split_dotted_paragraph(typed, (params or {}).get("act_type"))
    if article != typed:
        params = {**params, "article": article}
        if paragraph:
            params.setdefault("comma", paragraph)
    return params, source


# «art. 4 GDPR n. 7», «art. 4 TUB, comma 1, lett. a)»: the clause after the act's name. Its number was read as the
# act's (the reg. UE n. 7 of 2016), or the name was not found behind it. And «art. 18, comma 4, st. lav.»: a name
# only the presets know, which they read alone.
_ONE_ARTICLE = r"^((?:ex )?(?:art\.?|articolo) ?" + ARTICLE_NUMBER_SOURCE + r")"
_ACT_NAME = r"((?:del(?:la|lo|l['’])? ?)?[^\W\d][^\d,]*?(?:(?<=[a-z])\d| \d{1,3})?)"
_NAME_THEN_CLAUSE = re.compile(
    _ONE_ARTICLE + r",? " + _ACT_NAME + r"(?=,? (?:n|comm|co|c\.|par|lett|§|prim|second|terz|quart|quint))"
    r"(" + ARTICLE_CLAUSE_SOURCE + r")$", re.IGNORECASE)
_CLAUSE_THEN_NAME = re.compile(_ONE_ARTICLE + r"(" + ARTICLE_CLAUSE_SOURCE + r"),? " + _ACT_NAME + r"$", re.IGNORECASE)
# Beside these names a number alone may be another act's: «jobs act n. 22» is the d.lgs. 22/2015, «legge biagi n. 30»
# the l. 30/2003, «codice appalti n. 50» the code of 2016.
_NAMES_SEVERAL_ACTS = re.compile(r"\b(?:legge(?! fall)|decreto|riforma|(?<!ai )act|appalti|contratti)\b", re.IGNORECASE)


def _may_be_the_act_s(clause: str, name: str, act: dict) -> bool:
    """Whether the number that opens the clause may be an act's own, and not a point of the article: of a law or a
    decree-law known by its name («cura Italia n. 27» is its conversion), of a name of several acts, of three
    digits («codice privacy n. 101»), beside the Costituzione («art. 3 Cost. n. 1», refused by rule)."""
    point = re.match(r"(?i)nn?\. ?(\d+)", clause)
    if not point or point.group(1) == act.get("act_number") or name.endswith(f" {act.get('act_number')}"):
        return False
    kind = str(act["act_type"]).casefold()
    return (len(point.group(1)) > 2 or kind == "costituzione" or bool(_NAMES_SEVERAL_ACTS.search(name))
            or kind in ("legge", "decreto legge") and "lav" not in name.casefold())


def _read_with_clause(query: str, day: Optional[date], name_first: bool) -> Optional[tuple[dict, str]]:
    """The reading of an article, its clause and the name of an act that is one by its name alone, in either
    order; None for any other words."""
    words = re.sub(r"(?i)(?<= )(nn?) (?=\d)", r"\1. ", " ".join(query.split()))  # «n 7» is «n. 7»
    found = (_NAME_THEN_CLAUSE if name_first else _CLAUSE_THEN_NAME).match(words) if len(words) <= _BARE_MAX else None
    if not found:
        return None
    article, name, clause = found.group(1), found.group(2 if name_first else 3).strip(" ,"), found.group(3 if name_first else 2).strip(" ,")
    if not clause:
        return None
    act, source = _read_words(name, day)
    if not act:
        act, source = _read_words(re.sub(r"(?i)^del(?:la |lo |l['’] ?| )", "", name), day)
    if not act or act.get("article") or not identifies_act(act) or (name_first and _may_be_the_act_s(clause, name, act)):
        return None
    number, comma, part = read_article_clause(f"{article}, {clause}")
    if not number:
        return None
    return {**act, "article": number, **({"parte": part} if part else {"comma": comma} if comma else {})}, source


# «codice appalti 2016»: the year tells which of three codes. Read apart from the name it left the one of 2023.
_CONTRACTS_CODE = re.compile(
    r"\b(?:codice|cod\.) (?:(?:degli|dei) )?(?:appalti|contratti(?: pubblici)?)(?: del)? (2006|2016|2023)\b(?! ?/)", re.IGNORECASE)
_CONTRACTS_CODES = {"2006": "d.lgs. 12 aprile 2006, n. 163", "2016": "d.lgs. 18 aprile 2016, n. 50", "2023": "codice dei contratti pubblici"}
# «l. 104» as «legge 104»: only the laws the presets know by their number alone, and with no year in the words.
_SHORT_LAW = re.compile(r"\bl\. ?(\d{2,3})\b(?! ?/| del\b|,? ?n\.? ?\d{3})", re.IGNORECASE)


def _names_in_full(query: str) -> str:
    words = _CONTRACTS_CODE.sub(lambda m: _CONTRACTS_CODES[m[1]], " ".join(query.split())) if len(query) <= _BARE_MAX else query
    if _A_YEAR.search(_ARTICLE_NUMBER.sub(" ", words)):
        return words
    known = get_all_presets()
    return _SHORT_LAW.sub(lambda m: f"legge {m[1]}" if f"legge {m[1]}" in known else m[0], words)


def _read_named(query: str, day: Optional[date] = None) -> tuple[Optional[dict], Optional[str]]:
    query = _names_in_full(query)
    read = _read_with_clause(query, day, name_first=True)
    if read is None:
        params, source = _read_words(query, day)
        read = (params, source) if params else _read_with_clause(query, day, name_first=False) or (None, None)
    return read


def _read_words(query: str, day: Optional[date] = None) -> tuple[Optional[dict], Optional[str]]:
    params = resolve_alias(query, day)
    if params:
        notice = _number_only_notice(query, params)
        if notice and not params.get("notice"):
            params = {**params, "notice": notice}
        return params, "alias"
    parsed = parse_nl_query(query, day)
    if parsed is None:
        return None, None
    return parsed.to_api_params(), "nl_parser"


def read_norm_query(query: str, day: Optional[date] = None) -> tuple[Optional[dict], Optional[str]]:
    """(parameters, source): the preset aliases first («gdpr» → regolamento UE 2016/679),
    then the parser («art 1453 cc»). (None, None) when neither reads it.

    A regional or a provincial law is never read as a State law (G-577): `({"refusal":
    "regional_law"}, "regional")` or `({"refusal": "provincial_law"}, "provincial")`, before
    anything else reads the query. A dated name («art. 1 tuir»,
    `dated_names`) is read at `day`, today in Rome when None: the reading adds `annex` when the
    act's text is an annex, and `notice`, the one line the search shows with it. An ambiguous
    name («art. 1 tua») reads nothing: `ambiguous_choices` names the acts it could mean.

    A recital clause («considerando 26», spec 2026-11-17 §3) is taken out first and the rest is
    read the same way. Its reading gains `recital` ("26", "26,27", "26-30"):
    - with an EU regulation or directive: the act's fields and `recital`;
    - with no act it can read: `recital` alone (incomplete, source "recital"), or, when an article
      is named, `refusal: "recital_with_article"`;
    - with another act: `refusal: "recital_not_eu"`;
    - with an EU act and an article: `refusal: "recital_with_article"`. A refusal keeps the act's
      fields only, never the article.
    An article of an act that has no recitals («art. 2043 c.c. considerando 5 anni») cannot sit
    beside one: the «considerando» is the gerund, and the query is read as if the clause were not
    there, as before.
    """
    refusal = local_law(query)
    if refusal:
        return {"refusal": refusal}, refusal.removesuffix("_law")
    spec, rest = split_recital_clause(query)
    if spec is None:
        return _read(query, day)
    params, source = _read(rest, day) if rest else (None, None)
    if not params or not params.get("act_type"):
        if _ARTICLE_HEAD.search(rest or ""):
            return {"recital": spec, "refusal": "recital_with_article"}, "recital"
        return {"recital": spec}, "recital"
    eu = str(params["act_type"]).casefold() in RECITAL_ACT_TYPES
    if params.get("article") and not eu:
        return _read(query, day)
    act = {k: params[k] for k in _ACT_FIELDS if params.get(k)}
    if params.get("article"):
        return {**act, "recital": spec, "refusal": "recital_with_article"}, source
    if not eu:
        return {**act, "recital": spec, "refusal": "recital_not_eu"}, source
    return {**act, "recital": spec}, source


def choices_of(*readings: dict) -> list[dict]:
    """The readings to choose between, as `ambiguous_choices` gives them."""
    choices = []
    for each in readings:
        label = cite_act({"tipo_atto": each["act_type"], "numero_atto": each.get("act_number"), "data": each.get("date")})
        choices.append({"name": label, "parsed": {k: v for k, v in each.items() if k != "notice"}, "display": label})
    return choices


def ambiguous_choices(query: str, day: Optional[date] = None) -> Optional[list[dict]]:
    """The acts an ambiguous name could mean («art. 1 tua», «T.U.E.»), so the search can ask
    which: each as `{name, parsed, display}`, where `parsed` is the act's reading (with the
    article, when one was typed) and `display` the act's citation. None when the query names no
    ambiguous act."""
    beside = _name_and_act(query, day)
    if beside is not None and beside[0] == _ASK:
        return choices_of(beside[1], beside[2])

    if not query or not query.strip():
        return None
    with_comma = _ARTICLE_AND_COMMA.match(query.strip())
    if with_comma:
        article, name = canonical_article_spelling(with_comma.group(1)), with_comma.group(2)
    else:
        article, name = split_article(query)
    names = ambiguous_act(name)
    if not names:
        return None
    choices = []
    for each in names:
        act = resolve_atto(each, day)
        if act is None:
            continue
        parsed = {"act_type": act["tipo_atto"]}
        if act.get("numero_atto"):
            parsed["act_number"] = act["numero_atto"]
        if act.get("data"):
            parsed["date"] = act["data"]
        if act.get("allegato"):
            parsed["annex"] = act["allegato"]
        if article:
            parsed["article"] = article
        choices.append({"name": each, "parsed": parsed, "display": cite_act(act)})
    return choices or None


# «art. 29, comma 1, TUA», «art. 29 bis comma 1 TUA»: an article with its comma ahead of the name,
# which `split_article` leaves whole. The comma is dropped: the choice names the act and the article.
_ARTICLE_AND_COMMA = re.compile(
    rf"^(?:artt?\.?|articol[oi])\s*({ARTICLE_NUMBER_SOURCE})\s*,?\s*"
    r"(?:comma|co\.)\s*\d+[a-z]*\s*,?\s*(\S.*)$",
    re.IGNORECASE)


_ACT_NAMES: Optional[list[str]] = None


def act_names() -> list[str]:
    """Every name, of the presets and of the resolver's tables, that names an act on its own:
    «codice civile», «gdpr», «statuto dei lavoratori», «tusl». A bare type word («legge»,
    «d.lgs.», «dpcm») names an act only with a number, so it is left out; so is a name the
    reading refuses. Built once: the tables are fixed for the process's life."""
    global _ACT_NAMES
    if _ACT_NAMES is None:
        names = set()
        for name in set(get_all_presets()) | set(known_act_names()):
            name = name.strip()
            if len(name) < 2 or name.isdigit():
                continue
            if identifies_act(read_norm_query(name)[0]):
                names.add(name)
        _ACT_NAMES = sorted(names)
    return _ACT_NAMES
