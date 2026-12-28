# Act names, citations and the search's reading (`services/visualex`)

## Article suffixes

- `article_suffixes.py` — the ordinal table (`bis` … `quinquagies`, 2 to 50) every
  article-number regex reads, longest-first so a short entry cannot claim the
  head of a longer one. A leaf module, imported by `nl_parser`,
  `citation_linker`, `alias_resolver` and `services/akn_parser`; mirrored by
  `apps/web/app/src/utils/articleSuffixes.ts`. Nine private copies each stopped at
  `decies`, so "art. 25-terdecies" resolved to art. 25-ter — an article that
  exists, which is why nothing looked broken. `ORDINAL_SPELLINGS` pairs the two
  spellings of 9, 15, 16, 18, 19 and 20 (`other_ordinal_spelling`): Normattiva uses one
  per act («391 novies» c.p.p., «21 nonies» l. 241/1990), so `create_norma_visitata_from_data`
  takes the act's spelling when the other one was asked (`_source_spelling`) and the URN
  is the act's; `normalize_article_key` keeps the spelling it is given, since its keys
  are what `/fetch_rubriche` and the fingerprints answer
- `ARTICLE_NUMBER_SOURCE` (same file) — one article's number as a citation writes it, **the one pattern** every reader of
  articles embeds: the search (`alias_resolver`, `nl_parser`, `norm_query`), the links in a text (`citation_linker`),
  `regional_law`, the Corte costituzionale's notes. It reads the dotted numbers whole: 648-ter.1 and 601.1 c.p., 473-bis.12
  c.p.c., 25-octies.1 d.lgs. 231/2001, 154.5, 190.1-bis and 60-bis.4-bis TUF; until 24 December 2026 each reader stopped at the dot
  and opened another article (autoriciclaggio, 648-ter.1, as 648-ter). Also the ordinals of two words (135-septies-decies
  cod. consumo), and arts. 314/2-314/28 c.c.
  Two figures at most after a dot: three are thousands («art. 2.043»), a second dot is a date's
- **A change of these readers is judged against the version of today**: `python3 tools/citations/compare.py [--web ../lexcraft-web]`
  reads some 50,000 citations with both, in about fifteen seconds, and fails when one read right is lost or one opens another
  article. Run it by hand before the pull request; the CI runs the fixed table (`test_clause_never_the_article.py`)
- `canonical_article_spelling` writes it as a request does. In the acts that number no article with a dot (the EU's, the
  Costituzione) the dot is the paragraph: «art. 6.1 GDPR» is art. 6, comma 1 (`split_dotted_paragraph`)
- What the search reads only in part («648-ter.100», an ordinal of no table) opens nothing: never the article its first
  figures name (`nl_parser._NUMBER_GOES_ON`)
- A range takes them too: «473-bis.12-473-bis.15», «25-bis-25-ter» (`text_op._range_ends`, by the order of the act's index)
- MERL-T has its own copy (`merlt/utils/article_suffixes.py`), the web too (`utils/articleSuffixes.ts`)

## The act tables

- `map.py` — act-type mappings, plus the act tables the resolver reads
  (`ATTI_NOTI` 61 aliases, `ATTI_DENOMINATI` 200 aliases over 81 acts, built
  from the reviewable `_ATTI_DENOMINATI_SPEC` rows) and `codice_urn(name)`,
  the **case-insensitive** lookup into `NORMATTIVA_URN_CODICI` — six keys
  carry capitals ("codice del Terzo settore"), so a bare `in` test missed
  them and those codici lost their default annex. `ANNEXED_ACTS` (with
  `act_default_annex`) does the same for an act cited by type, date and number whose text
  is its annex: the TULPS is annex 1 of r.d. 773/1931 (G-351), so «r.d. 773/1931, art. 86»
  is stored and keyed with `allegato: "1"` and its URN is `…;773:1~art86`; so are the legge
  fallimentare (r.d. 267/1942), the c.p.p. minorile (d.P.R. 448/1988) and the testo unico sulle
  successioni e donazioni (d.lgs. 346/1990), whose decree's own art. 1 approves the annexed text
  (found on 25 October 2026; no other act of the codes table or of `ATTI_DENOMINATI` has that shape). A code's
  default annex and such an act's annex are never named in a citation (`sources.py`, and
  the server's, the web's and MERL-T's copies); the TS mirrors and MERL-T's copy of
  `ANNEXED_ACTS` are pinned to this one by their tests. `ANNEX_SIGLE` / `ANNEX_HEADINGS`
  (keyed «<decree>:<annex>») give an annex of a code's decree, or an act of the codes table,
  a sigla and a heading of its own (G-369: «disp. att. c.p.a.», «c.p.m.g.», «disp. att. c.p.p.»);
  `sources._named` reads the sigla by the annex a norm sits in, so another annex of a code's
  decree is never the code, and an annex with no sigla is cited by the decree with
  «(Allegato N)». The parser reads each sigla back as the code and its annex; the same
  copies are pinned the same way

## Resolving an act's name

- `act_resolver.py` — `resolve_atto(name)` maps an act named the way a lawyer
  writes it ("statuto dei lavoratori", "TUSL", "del D.Lgs. 231/2001") to
  `{tipo_atto, data, numero_atto}`, over the `ATTI_NOTI` / `ATTI_DENOMINATI`
  tables in `map.py`. It **never guesses**: an unrecognised name returns `None`
  and `suggest_acts()` offers near misses. Chained after the exact-match paths
  in `alias_resolver` and `nl_parser`, so nothing that resolved before changes.
  `AMBIGUOUS_NAMES` («T.U.E.», «TUA») resolve to nothing: `ambiguous_act` names, for each act,
  a name the tables resolve, which `/parse_query` offers as `ambiguous` (G-577).
  «vecchio codice appalti», «degli appalti», «(dei) contratti pubblici» are the d.lgs. 163/2006 or
  the 50/2016 (G-880): a closed list, found wherever it stands in the words
  (`OLD_PROCUREMENT_CODE`; the web's `citationParser.ts` holds the same pattern and leaves the
  words to the server). `SUCCESSIVE_NAMES`: «codice degli appalti» is the code in force, as
  «codice appalti» is, and beside a number or a year the code that has them
- `code_versions.py` — `former_code(words)`, read by the search before the parser: a code's name with
  the number or the year of an act it meant before, written right beside it («vecchio codice dei
  contratti pubblici (d.lgs. 50/2016)», «codice appalti del 2016»), is that act: a code's address does
  not use the number typed beside its name, and the code in force opened in silence. Contracts (163/2006,
  50/2016), privacy (675/1996), road (393/1959). A year between two codes («del 2019») is asked, like
  «vecchio codice appalti» with a number of neither. The name stays as typed past the former act's last
  article, in «nuovo codice (ex d.lgs. 50/2016)», beside an amending act other than the d.lgs. 56/2017 and 152/2008, and
  after another act («art. 1 l. 11/2016 (delega codice appalti 2016)»: the code is only spoken of). Limits, still read
  as the code in force: the codes of 1865, 1889 and 1930, «codice della crisi (r.d. 267/1942)». Twin of the web's `utils/codeVersions.ts`

## Names whose act follows the date

- `dated_names.py` — the names whose act follows the date (G-577): «TUIR», «TUR», «TUIVA» and
  their long names are the old d.p.r. until 31 December 2026 and the new testo unico, the annex
  («allegato 1») of d.lgs. 117/2026, 123/2025 and 10/2026, from 1 January 2027, each span with a
  one-line `notice`. `resolve_atto(name, day)` and every reader above it take the day; today in
  Rome when none. Only a typed name is read this way: a saved note holds the act's fields, and
  the fetch never consults the table. They are not presets, since the YAML layer is read first
  and is fixed. A name typed with an act's number or year is that act on any day
  (`act_resolver.act_typed_with`: «art. 81 TUIR 917/1986» is the d.p.r., «TUA 152/2006» the
  codice dell'ambiente), and with another act's number reads nothing.

## Regional and provincial laws

- `regional_law.py` — `local_law`, `cites_local_law`, `local_act_type_refusal` (G-577; the
  regional patterns are mcp-legal-it's, LI-086): a regional law, or a law of the Province of
  Trento or Bolzano («l.p. 9/2018», «legge 9/2018 della Provincia autonoma di Trento»,
  «Landesgesetz»), is never read as a State law. The search's reading refuses it first
  (`refusal: "regional_law"` or `"provincial_law"`), `parse_nl_query` and `resolve_atto` read
  nothing, the fetch answers 400 with the kind's sentence (`LOCAL_LAW_REFUSALS`) and
  `/fetch_norm_links` `not_linkable`, so no Normattiva address is built for one (Normattiva
  would answer the State's act of that number). `citation_linker` takes each such citation
  (`local_law_spans`, the article before it included, a list of articles too) before its
  passes, and ends the context there.

## Identity and labels of a source

- `sources.py` — the convention for legal sources as this API holds it (spec
  `docs/superpowers/specs/2026-10-04-source-convention-design.md`, golden file
  `conventions/sources/golden.json`, `tests/test_sources_golden.py`):
  `normalize_norm_urn` (any spelling of a norm → its identity: the resolver wrapper,
  version markers cut, Normattiva's alias form of a code, `decreto legislativo` /
  `decreto-legge` tokens, a ministry-form decree), `eu_identity` (`celex:32016R0679~art5`;
  `generate_urn` keeps building the EUR-Lex page) and `cite_article` / `cite_act`, the
  owner's citation style with every form he decided (the web's `utils/citation.ts` and
  the server's `norms/citation.ts` take the forms decided on 4 October, and the golden
  file, with the plan's PRs 1 and 2). `/parse_query`'s `display` is `cite_article`, or
  `cite_act` for a query with no article. A year-only URN and anything that is not a NIR
  URN pass through `normalize_norm_urn` unchanged

## The query parser

- `nl_parser.py` — natural-language query parser ("art. 3 cc" → params),
  exposed at `POST /parse_query`. Every label the source convention writes reads
  back to the norm it was written from (`tests/test_nl_parser_convention.py`, driven
  by the golden file): «d.l.», «l. cost.», «r.d.l.», «d.lgs.lgt.», «1° settembre»,
  and «(Allegato A)» / «(All. A)», sent on as `annex`. A single article's comma
  («art. 1, comma 773, l. 296/2006», «co. 773») is sent on as `comma`, a part's
  label («art. 1, commi 701-800, …», «art. 1 (commi 701-800) …») as `parte`; after a
  list or a range of articles neither. The Costituzione has no
  number and no date: a type that reads as it next to either is refused, never
  guessed («l. cost.» was once read as `cost.`)

- `alias_resolver.py` + `preset_aliases.yaml` — preset aliases (`gdpr` →
  Regolamento UE 2016/679); runs before the NL parser
- `norm_query.py` — `read_norm_query(query)`: the search's reading, the preset aliases then the
  parser, which `/parse_query` and `/parse_query_batch` share so they cannot drift; and
  `act_names()`, the names that name an act on their own (`/fetch_alias_catalog`'s `act_names`)
- A clause after the act's name belongs to the article («art. 4 GDPR n. 7», «art. 18 st. lav., comma 4»:
  `_read_with_clause`). A bare number stays the act's when it may be one: three digits, a law or a decree-law known
  by its name, a name of several acts («jobs act n. 22»); beside the Costituzione it is refused
- `act_identity.py` — `identifies_act(params)`: a reading names an act when its type needs no
  number, or has its number and its date («art. 2 d.m.» reads and names none). The types that
  need them are a copy of `conventions/sources/numbered-act-types.json`
  (`tests/test_act_identity.py` compares them); the citation linker's context reads the same list
- `article_clause.py` — the clause after an article («comma 1», «secondo comma», «par. 1», «n. 3»,
  «lett. b)»), one source for `nl_parser` and `citation_linker`: a clause is the article's, never
  the act's («art. 4, n. 7, GDPR» was regulation n. 7; «art. 82, par. 1, GDPR» read as nothing).
  A «n.» followed by «/» or «del» is an act's number and is left to the act
- `act_resolver.AMBIGUOUS_NAMES` — spellings that name two acts, refused by the resolver and the
  parser so the search asks instead of guessing; kept by hand and short («T.U.E.»: the testo unico
  edilizia or the Treaty; «TUE» without dots stays the Treaty; «vecchio codice appalti»: 2006 or 2016)

## The citation linker

- `citation_linker.py` — citation detection in article text, emits
  `{start, end, display_text, article, act_type, date, act_number}`; exposed at
  `POST /extract_citations`. EU acts ("regolamento (UE) 2016/679, art. 5",
  "art. 5 del regolamento (UE) 2016/679", "direttiva 2002/58/CE") go
  through `nl_parser`'s shared pattern, with the marker mandatory for
  regulations — a bare "regolamento n. 5/2020" in a text is a national
  one. A bare "art. 7" after a numbered act inherits its number and year,
  not only its type. An ordinal suffix is read spaced, joined or hyphenated
  («615 bis», «615bis», «615-bis») and always emitted as `615-bis`; before
  2026-10-07 only the hyphen was read and the other two came out as art. 615,
  so MERL-T's citation edges built from them may point at the wrong article

## `/parse_query`, `/extract_citations`

- `/parse_query`, `/extract_citations` — NL parsing and citation detection. `/parse_query`
  answers `identifies_act` beside `recognized` (`act_identity.py`). A dated name («art. 1 tuir»,
  `tools/dated_names.py`) is read at today's date in Rome: `parsed.annex` when the act's text is an
  annex, and a top-level `notice`, the one line to show with it. A regional or a provincial law is
  not recognised, with `refusal: "regional_law"` or `"provincial_law"`. An ambiguous name («art. 1 tua», «T.U.E.») is not recognised, and
  `ambiguous` lists `{name, parsed, display}` for each act it could mean (G-577). Words that begin with two
  whole citations, each with its article and its act, joined by «e», «nonché», a comma or a semicolon («art. 7
  l. 241/1990, art. 2043 c.c.») are not recognised, with `refusal: "several_citations"` (`tools/second_citation.py`,
  and its twin in the web): that module only refuses, and reads nothing. A comma does not refuse the same act twice, the same article
  number («art. 122 codice del consumo, d.lgs. 206/2005, art. 122»: a limit, two acts may share it) or the law
  written after the act it converts or amends. A recital clause
  («considerando 26 GDPR», «cons. 26 reg. 2016/679», lists and ranges up to 150; spec
  `docs/superpowers/specs/2026-11-17-eu-recitals-design.md` §3) is taken out first by
  `tools/recital_clause.py` and the rest read as today (`read_norm_query`): the answer is
  recognised with `parsed.recital` and no `urn`; `display` is the recital's citation
  (`sources.cite_recital`), «considerando 26» with no act, nothing when refused. A top-level
  `refusal` is `recital_not_eu` (not an EU regulation or directive) or `recital_with_article`; a
  refused `parsed` keeps the act's fields only, never `article`. A clause with no act read is
  `source: "recital"`. An article of an act with no recitals («art. 2043 c.c. considerando 5
  anni») reads as before, the clause ignored: there «considerando» is the gerund

  The query is at most 500 characters, the blanks around it aside (the parser's own ceiling), and the body 8 KB: a longer one is a 400
  that says so, before anything reads it (`tests/test_bounded_reading.py`)

## `/parse_query_batch`

- `/parse_query_batch` — `{"queries": [...]}`, 1 to 200 strings of 1 to 200 characters, the body
  at most 48 KB (anything else a 400 that names the limit) → `{"results": [{recognized, parsed,
  source, identifies_act}]}` in order: each read as `/parse_query` reads one (`read_norm_query`),
  a recital clause and a regional or provincial law answered as not recognised, a dated name's `notice` beside
  `parsed`, and no further — no URN, so no request leaves, nothing cached or kept. It logs the count, the
  failures and the duration, never a string, and an error by its type only: the strings are the
  citations of a document the user may hold confidential (`tests/test_parse_query_batch.py`
  captures the records). Priced 3 points by the server's scrape gate; routed by the ingress's
  `/parse_query*` and Vite's prefix. For «Analizza documento»
  (`docs/superpowers/specs/2026-10-29-document-analysis-design.md` §4.4)

## `/fetch_alias_catalog`

- `GET /fetch_alias_catalog` — `act_names` (the names that name an act on their own, no bare
  type word: what «Analizza documento» looks for in the browser), the presets we ship plus the act names the
  resolver already understands. A GET, like `/fetch_massimario`; a POST answers 405

## Article id formatting (gotcha 9)

9. **Article id formatting (`-bis` / `-ter`)** — the tree API and the scraper
   disagree (`"1-bis"` vs `"1 bis"`). Server-side both are now canonicalised
   through `normalize_article_key` (`services/akn_parser.py`), which reads the
   ordinal from `tools/article_suffixes.py` and falls back to "any alphabetic
   tail" for anything that table does not list — Normattiva goes well past
   `decies` ("2409 octiesdecies" c.c.). On the frontend the tolerant
   `findArticleByNormalizedId` is still required: a naive `===` silently misses
   and falls back to the first article. Always use it, then canonicalise with
   `getUniqueArticleId(match)` before storing in state. The accepted forms now
   include the dotted sub-number (`270-bis.1`, `171-octies.1`), the slash
   (`314/2`) and multi-token ordinals (`135-sex-decies`), on both the server
   normaliser and the archive (`tools/archivio-normativo/archivio_normativo/hierarchy.py`).
   `parse_article_input` also takes a table suffix joined to its number, as
   Normattiva's URNs spell it (`615bis` → `615-bis`); a joined word outside the
   table (`5a`) is still refused.
