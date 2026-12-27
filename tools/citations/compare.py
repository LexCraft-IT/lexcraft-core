#!/usr/bin/env python3
"""Reads some 50,000 citations with two versions of the search and says what changed.

A change of the citation readers (`nl_parser`, `norm_query`, the web's `citationParser.ts`) is judged against the
version of today, not against a table made by its author: on 24 December 2026 such a table was all green while
«d.lgs. 9 aprile 2008, n. 81, art. 5» had stopped opening. The CI runs the fixed samples
(`tests/test_clause_never_the_article.py`, the web's `citationParser.clauses.test.ts`); this is run by hand:

    python3 tools/citations/compare.py [--ref origin/develop] [--web ../lexcraft-web] [--python <venv python>]

Two kinds of citations: generated, whose act and article are known (every clause, in every order), and
`by-hand.txt`, whose differences are listed for a person to read. Exit 1 when a citation read right before is
lost, or when one opens another act or article. No request leaves: parsers only.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]

ACTS = {'codice civile':(['c.c.','cc','cod. civ.','codice civile'],['2043','1','2645-ter']),'codice penale':(['c.p.','cp','codice penale'],['61','625','612-bis','648-ter.1']),
'codice di procedura civile':(['c.p.c.','cpc','cod. proc. civ.'],['360','473-bis.12']),'codice di procedura penale':(['c.p.p.','cpp'],['533','391-bis']),'costituzione':(['Cost.','cost'],['3','111']),
'preleggi':(['preleggi'],['12']),'codice della strada':(['cod. strada'],['186']),'codice del processo amministrativo':(['c.p.a.'],['29']),"codice della crisi d'impresa e dell'insolvenza":(['c.c.i.i.'],['2']),
'decreto legislativo|81|2008':(['d.lgs. 81/2008','d.lgs. 9 aprile 2008, n. 81','D.Lgs.n. 81/2008','d.lgs. n. 81 del 2008'],['5','14-bis']),'legge|24|2017':(['l. 8 marzo 2017, n. 24','L.n. 24/2017','legge n. 24 del 2017'],['7']),
'regio decreto|12|1941':(['r.d. 30 gennaio 1941, n. 12'],['5']),'legge|296|2006':(['l. 296/2006','l. 27 dicembre 2006, n. 296'],['1']),'decreto del presidente della repubblica|380|2001':(['d.P.R. 6 giugno 2001, n. 380','dpr 380/01'],['31'])}
CLAUSES = ['','n. 2','n 5','nn. 1 e 2','nn. 3) e 5)','n. 4-bis','n. 8 bis','n. 11 quater','lett. a)','lett. f-bis)','co. 1','comma 1','c. 1','c. 4 e 5','c. 4-7','1° comma','1° e 2° comma','2° c.','2° periodo','2° capoverso','II co.','primo comma','secondo e terzo comma','terzo comma n. 2','comma 2, lett. b)','comma 1, lett. a), n. 2','cpv.','co. 1 cpv','comma 2 bis','ultimo comma','commi 1 e 2','commi 1180 e 1181','commi 1180-1185','commi 773, 774 e 1180','comma 1180, lett. a)','e ss.','secondo periodo','par. 1']
ORDERS = ['art. {a}{q} {c}','art. {a},{q}, {c}','ex art. {a}{q} {c}','artt. {a} e 9{q} {c}','{c}, art. {a}{q}','{c} art. {a},{q}','art. {a} {c}{q}','art. {a} {c},{q}','{q1}art. {a} {c}',"{q1}dell'art. {a} {c}",'art. {a}{q} del {c}','{a}{q} {c}','{a},{q} {c}','{c} {a}{q}','{a} {c}{q}','articolo {a}{q}, {c}','v. art. {a}{q} {c}']
EXPECTED = """artt. 2 e 3 c.c.=2,3|artt. 1, 2 e 3 c.p.=1,2,3|artt. 1-5 c.c.=1-5|art. 2043, 2059 c.c.=2043,2059|artt. 1218 e 2043 cod. civ.=1218,2043|art. 6 par. 1 lett. f) GDPR=6|art. 6, par. 1, lett. f), reg. UE 2016/679=6|GDPR art. 13=13|art. 82 § 1 GDPR=82|art. 267 TFUE=267|art. 3 co 3 l. 104/92=3|l. 104/1992 art. 3 comma 3=3|art. 33, co. 3, l. 5 febbraio 1992, n. 104=33|art. 1, comma 41, l. 28 giugno 2012, n. 92=1|art. 18 st. lav.=18|art. 640, co. 2, n. 1 c.p.=640|625, n. 7, c.p.=625|art. 576, comma 1, n. 5.1 c.p.=576|c.p. 61 nn. 1 e 5=61|art. 416-bis.1 c.p.=416-bis.1|art 416 bis co 3 cp=416-bis|360, 1° co., n. 5 c.p.c.=360|360 c.p.c. n. 3=360|ex art. 700 cpc=700|art. 96, III co., c.p.c.=96|art. 91 c.p.c. e ss.=91|art. 606 lett. b) ed e) c.p.p.=606|530 cpv cpp=530|art. 111 Cost., comma 7=111|art. 117, secondo comma, lett. l), Cost.=117|disp. att. c.c. art. 67 comma 1=67|art. 12, comma 2, disp. prel. c.c.=12|186 co 2 lett c codice della strada=186|1990 c.c.=1990|cc 1990=1990|art. 1950 c.c. comma 1=1950|art. 73, comma 5, d.P.R. 309/90=73|art. 80 d.lgs. 9 aprile 2008, n. 81, comma 1=80|d.lgs. 9 aprile 2008, n. 81, art. 18, comma 1, lett. a)=18|art. 21 octies, co. 2, l. n. 241/1990=21-octies|art. 3, co. 1, n. 2, l. 1 dicembre 1970, n. 898=3|art. 9 l. 1 dicembre 1970 n. 898=9|art. 4 n. 2 l. 898/1970=4|art. 2948 n. 4 c.c.=2948|c.c. 2947 III comma=2947|art. 13, comma 1-quater, d.P.R. 30 maggio 2002, n. 115=13|art. 1 TUB=1|art. 187-bis TUF=187-bis|art. 81 TUIR=81|art. 194 TUEL=194|art. 194, comma 1, lett. a), TUEL=194|art. 5 legge 40=5|art. 3 dir. 2002/58/CE=3|art. 5 reg. (CE) n. 1/2003=5|artt. 624 e 625 n. 2 c.p.=624,625|art. 110 e 575 c.p.=110,575|art. 2 l. 14 gennaio 1994, n. 20=2|l. 14 gennaio 1994, n. 20, art. 1, comma 1=1|d.l. 17 marzo 2020, n. 18, art. 83, comma 7, lett. h)=83|d.m. 10 marzo 2014, n. 55, art. 4, comma 5=4|art. 4, comma 5, d.m. 10 marzo 2014, n. 55=4|l. 5/1990 art. 2=2|art. 13 d.P.R. 30 maggio 2002, n. 115, comma 1-quater=13"""


def generated():
    rows, seen = [], set()
    for act, (names, articles) in ACTS.items():
        for name in names:
            for article in articles:
                for written in {article, article.replace("-", " ")}:
                    for clause in CLAUSES:
                        for order in ORDERS:
                            if not clause and (",{q}" in order or "{q1}" in order):
                                continue
                            text = order.format(a=written, c=name, q=f" {clause}" if clause else "", q1=f"{clause} " if clause else "")
                            if text not in seen:
                                seen.add(text)
                                rows.append((text, act, article + ",9" if "artt." in order else article))
    for pair in EXPECTED.split("|"):
        text, article = pair.rsplit("=", 1)
        rows.append((text, None, article))
    return rows


READ_API = """
import json, logging, sys
sys.path.insert(0, sys.argv[1]); logging.disable(50)
import structlog; structlog.configure(wrapper_class=structlog.make_filtering_bound_logger(50))
from visualex_api.tools.norm_query import read_norm_query
fields = ("act_type", "act_number", "date", "article")
json.dump([(lambda p: p and [p.get(f) for f in fields])(read_norm_query(q)[0]) for q in json.load(open(sys.argv[2]))], open(sys.argv[3], "w"))
"""
READ_WEB = """
import { it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseLegalCitation as now } from './citationParser';
import { parseLegalCitation as before } from './zzBefore';
const f = (p: any) => p && [p.act_type ?? null, p.act_number ?? null, p.date ?? null, p.article ?? null];
it('reads', () => { const q = JSON.parse(readFileSync(process.env.CITATIONS_IN!, 'utf8')) as string[];
  writeFileSync(process.env.CITATIONS_OUT!, JSON.stringify([q.map((s) => f(before(s))), q.map((s) => f(now(s)))])); }, 170000);
"""


def read_api(queries: Path, work: Path, ref: str, python: str):
    old = work / "before"
    old.mkdir()
    archive = subprocess.run(["git", "archive", ref, "services/visualex"], cwd=ROOT, check=True, capture_output=True).stdout
    subprocess.run(["tar", "x", "-C", str(old)], input=archive, check=True)
    answers = []
    for name, tree in (("before", old), ("now", ROOT)):
        out = work / f"{name}.json"
        subprocess.run([python, "-c", READ_API, str(tree / "services/visualex"), str(queries), str(out)], check=True,
                       env={**os.environ, "VISUALEX_DATA_DIR": str(work)}, stdout=subprocess.DEVNULL)
        answers.append(json.loads(out.read_text()))
    return answers


def read_web(web: Path, queries: Path, work: Path, ref: str):
    utils = web / "app/src/utils"
    old, test, out = utils / "zzBefore.ts", utils / "zzCompare.test.ts", work / "web.json"
    try:
        old.write_text(subprocess.run(["git", "show", f"{ref}:app/src/utils/citationParser.ts"], cwd=web, check=True,
                                      capture_output=True, text=True).stdout)
        test.write_text(READ_WEB)
        subprocess.run(["npx", "vitest", "run", "--maxWorkers=1", "src/utils/zzCompare.test.ts"], cwd=web / "app", check=True,
                       env={**os.environ, "CITATIONS_IN": str(queries), "CITATIONS_OUT": str(out)}, stdout=subprocess.DEVNULL)
    finally:
        old.unlink(missing_ok=True)
        test.unlink(missing_ok=True)
    return json.loads(out.read_text())


def right(read, act, article) -> bool:
    if not read or read[3] != article:
        return False
    if act is None:
        return True
    kind, *number = act.split("|")
    return (read[0] or "").lower() == kind.lower() and (not number or (read[1] == number[0] and number[1] in (read[2] or "")))


def report(name, rows, by_hand, before, now) -> bool:
    size = len(rows)
    was = [right(b, act, art) for (_, act, art), b in zip(rows, before)]
    is_ = [right(n, act, art) for (_, act, art), n in zip(rows, now)]
    lost = [(q[0], n) for q, a, b, n in zip(rows, was, is_, now) if a and not b]
    wrong = [(q[0], n) for q, b, n in zip(rows, is_, now) if not b and n and n[0] and n[3]]
    print(f"{name}: {size} citations, read right {sum(was)} -> {sum(is_)}, lost {len(lost)}, opening something else {len(wrong)}")
    for label, found in (("lost", lost), ("else", wrong)):
        for text, read in found[:15]:
            print(f"  {label}: {text}  ->  {read}")
    changed = [(q, b, n) for q, b, n in zip(by_hand, before[size:], now[size:]) if b != n]
    print(f"  by hand: {len(changed)} of {len(by_hand)} changed, to be read one by one")
    for text, b, n in changed:
        print(f"    {text}  |  {b}  ->  {n}")
    return not lost and not wrong


def main() -> int:
    parser = argparse.ArgumentParser(description="What a change of the citation readers changes.")
    parser.add_argument("--ref", default="origin/develop")
    parser.add_argument("--web", type=Path, help="a lexcraft-web checkout, to compare its search bar too")
    parser.add_argument("--python", default=str(ROOT / "services/visualex/.venv/bin/python"))
    args = parser.parse_args()
    rows = generated()
    by_hand = (HERE / "by-hand.txt").read_text().splitlines()
    good = True
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        queries = work / "queries.json"
        queries.write_text(json.dumps([r[0] for r in rows] + by_hand))
        good &= report("API", rows, by_hand, *read_api(queries, work, args.ref, args.python))
        if args.web:
            good &= report("web", rows, by_hand, *read_web(args.web.resolve(), queries, work, args.ref))
    return 0 if good else 1


if __name__ == "__main__":
    sys.exit(main())
