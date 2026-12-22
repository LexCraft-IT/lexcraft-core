# Searching decisions and massime (`services/visualex`)

## `/search_decisions`

- `/search_decisions` — the decisions that mention an article or a topic:
  `{norma?, tema? | maschera?, corte?: cassazione | corte_costituzionale | giustizia_amministrativa | corte_edu, archivio?: civile | penale, modo?: indice | testo, pagina?, anno_dal?, anno_al?}`.
  `maschera` (G-738) is `{tutte?, frase?, nessuna?}`, each at most 200 characters: every word, these words in
  order, none of these words, each term quoted (Solr `ocr`, FTS5), so no syntax of the user's reaches a source;
  a topic and a mask together are a 400, a mask with no word to look for too.

### Corte costituzionale

`corte: "corte_costituzionale"`
(words only; a `norma` is a 400) answers from a local index of the court's open data, 1956 to today
(`decisions/corte_cost_search.py`: SQLite FTS5 over the text `to_decision` serves without the court's head, so a
judge's name never finds every decision they sat on, built from the range bundles
on disk into `download/cache/corte_cost/index-v2.sqlite3`, rebuilt when a bundle is newer or after a day; 18,554
decisions 1981–2026 in 21 s and 451 MB, measured 12 December 2026; the build writes year by year, one year's rows
in memory at a time, into `.building` and `os.replace`s it). A search takes 2–10 ms for a rare word and 20–65 ms for
a common one («danno», 3,193 matches: 17 ms; «di», every decision: 65 ms), measured on that index through
`_search` once the OS cache is warm (the first query after a cold read takes 0.3–0.5 s); `snippet()` runs on the
page's 20 ids only (it ran on every match before and a common word took 0.5–3.4 s). Each mask field is at most 80
characters and 12 words (a word at most 40 characters), for every court: more is a 400 `richiesta_non_valida` on
`maschera`, because the sources would cut it unseen (the topic is still cut). While the first build runs past 25 s
the route answers 503 `fonte_non_raggiungibile` with `in_preparazione: true`; a build that fails is logged
(`failure(exc)`) and not retried for an hour, the old index serving meanwhile, and with none the 503 has no
`in_preparazione`.

### Giustizia amministrativa

`corte:
"giustizia_amministrativa"` (words only; a `norma` or a range of years is a 400) asks the portal's own search
(`decisions/ga_search.py`, G-737): its word fields «tutte le seguenti parole», «la seguente frase», «non deve
contenere» take the mask (a topic is the phrase), a page of 20, newest first, the Consiglio di Stato, the
C.G.A.R.S. and every TAR; page N is one GET of the form's action with the words and `cur` (the portal's own
paging link, no session), after the search page for the action. Each row is read as the lookup reads one
(`read_row`, without the title's link, which this list draws as «#»), its court and seat from the name it
writes (a name the seats' table does not hold is a changed source); a parere or a row with no ECLI is left out
and counted in `esclusi`; `frammento` is the portal's snippet and its `<em>`. Cached a day under
`ga-search:v1`; `archivio_dal` null, no `anni`. Measured 12 December 2026 (11 requests): 0.4 s a request,
«perdita chance» 11,576 measures.

### Corte EDU

`corte: "corte_edu"` (words only; a `norma` is a 400; years allowed, as a range
of the judgment's day) asks HUDOC's own full-text search through the reader's `HudocReader.search_page` (its pace
and its half-hour pause after a refusal; `decisions/ecthr_search.py`): judgments only, shown in English and French
(`lingue: ["en", "fr"]`). The words are also looked for in the Italian translations (G-807, G-820; `lingue_cercate`
adds `it`), which are searched, never shown: page N of the translations gives its ECLIs only (checked to be a
judgment's before they enter a query), one more request finds the English and French rows of those ECLIs, read as
the others, and the two sets are merged, newest first; an Italian row with no ECLI or no original is counted in
`esclusi`. The translations are few (974 documents in December 2026, about half the judgments against Italy since
2015): the answer carries `avviso` saying so. Three paced requests a page, 45 s for the whole; a failure of any is
the page's 503, never the official page alone. Each word is
quoted, the phrase one quoted string, an excluded word `AND NOT ("…")`. The rows are merged per first application
and day (a judgment's English and French rows are one; the first application is the one its ECLI names, as the
reader chooses it, `hudoc.first_application`, so a hit and the judgment it opens have one identity; two rows on two
pages list it on both), the case's name in Italian in `attributi.parti`, its ECLI in `attributi.ecli`
(`italian_name`), `attributi.data_decisione` the day, `sezione: grande` for the Grand Chamber; `totale` is HUDOC's
count of documents in both languages, so `totale_approssimato: true`; no `anni`, no `frammento`; a row the reader
cannot identify is left out and counted in `esclusi`. Cached a day under `hudoc-search:v2`. Measured 13 December
2026 (2 requests): «medical negligence» 2015–2020, 465 documents.

### Cassazione

The rest of this entry is the Cassazione's:
→ `esito` risultati (a page of 20 with `totale`, `modo`, `archivio_dal`, `anni` (`[{anno, n}]`,
the matches per year of the decision's number (its deposit year), newest first, over every year
whatever the range; absent when the archive sent no facet), and per decision its identity, attributes, `trovata` and `frammento`; cached a
day; the range bounds the deposit year as a filter query, 1900 to this year, one bound alone is
open), non_supportata, richiesta_non_valida
400, fonte_non_raggiungibile 503, errore_interno 500 (a bug: a fixed body). Italgiure only,
the last five years; the index serves codes and the Constitution, any other act goes to the
text search, and an act no way can phrase (an EU act among them) answers non_supportata. Design:
docs/superpowers/specs/2026-10-05-norms-decisions-search-design.md

## `/search_eu_case_law`

- `/search_eu_case_law` — the decisions of the Court of Justice and the General Court that cite an
  article of a regulation, a directive or a decision of the Union: `{celex, articolo}` (the act's CELEX,
  `32016R0679`; the article as digits, 1 to 9999; both checked against strict patterns before they enter
  the SPARQL query) → `esito` risultati (`decisioni`: `{corte, causa, ecli, data, tipo, celex, identita}`
  newest first, `identita` = `{corte, numero, anno}` as `/fetch_decision` takes it, `tipo` JUDG | ORDER |
  OPIN_AG, the Advocates General's opinions included; `totale`; `troncato` when the query hit its 500-row
  limit; cached 3 days per act and article, `cache_manager.EU_CASE_LAW_TTL`), non_supportata 200 (a
  well-formed CELEX that is not `3YYYY[RLD]NNNN`: a treaty such as `12012E/TXT` gave no row on 13 October
  2026 and an empty list would read as «no case law»; never queried, never cached), richiesta_non_valida
  400, fonte_non_raggiungibile 503 (`fonte: curia`; a timeout, a partial, malformed or unreadable answer:
  never an empty list, never cached), errore_interno 500 (a bug: a fixed body).
  CELLAR reifies a decision's citation of an act as an `owl:Axiom` (`owl:annotatedSource` the decision,
  `owl:annotatedTarget` the act, `annotation:fragment_cited_target` a literal such as `A06P1L1LB`); the
  fragment is matched `^A0?<n>($|[PL])`, so article 6 never finds `A60`. The list is not complete: the
  fragments arrive late for recent cases and are thin before 2021. Decisions of other types (a notice,
  an opinion under art. 218 TFEU) and of the Civil Service Tribunal (closed 2016) are left out.
  Only a judgment opens with `/fetch_decision`'s CGUE reader (it finds CELEX types CJ and TJ by case):
  an order or an Advocate General's opinion opens on EUR-Lex by its `celex` (decided 13 October 2026).
  Measured on 13 October 2026 for a regulation or a directive: 0.06 to 0.8 s, 35 to 114 decisions
  (5 to 25 KB with `identita`). Design: docs/superpowers/specs/2026-10-12-case-law-section-design.md

## `/search_corte_cost_massime`

- `/search_corte_cost_massime` — the Corte costituzionale's massime that name an article (G-281):
  `{urn, pagina?, ruolo?}` (`urn` the article's `norma_data.urn`, read through `normalize_norm_urn`; a State
  act's article only; `ruolo` `norma` or `parametro` keeps the massime that name it in that role, each still
  with all its `ruoli`, and `totale` counts those, while `per_ruolo` counts both: the web asks
  `parametro` on the Costituzione and offers `norma`, G-376) → `esito` risultati (a page of 20, newest decision first: per massima its
  `numero`, `titolo`, `testo` verbatim, `ruoli` — `norma` when the article is a provision at issue,
  `parametro` when it is what one was measured against — and `pronuncia` with `identita`, `tipo`,
  dates and the Court's page; `totale`, `per_ruolo`, `fonte`, `attribuzione` «Massime: Corte
  costituzionale — dati aperti, CC BY-SA 3.0», `aggiornato_al`), richiesta_non_valida 400,
  fonte_non_raggiungibile 503 (`in_preparazione` while the first index is built: 25 s of waiting,
  then the build goes on in the background), errore_interno 500. The source is asked in bulk only:
  three bundles (about 24 MB), the closed ranges kept 30 days and the current one 24 hours, a
  failed refresh not retried for an hour, and the index on disk (about 110 MB, built in about 2 s)
  served meanwhile. The mapping (`reference_identity`) reads the codes by name through
  `codice_urn`, the State acts by type, number and date (a code cited by its enacting decree, the
  c.p.a. as d.lgs. 104/2010, lands in its annex, and so does an act whose text is its annex,
  `act_default_annex`: the TULPS as r.d. 773/1931, the legge fallimentare as r.d. 267/1942), and an ordinal suffix from
  `article_suffixes` (in quotes, in two words or with a note after it too); regional acts, statutes, treaties,
  the repealed codes, an ordinal it cannot read and the article of an annex or a tariff name nothing.
  Measured on 22 December 2026: 46,705 massime (1956 to 2026), 148,260 links to an article or an act,
  37,861 entries left unmapped; the first build, downloads included, 12 s. The index's file is named by its version (`INDEX_NAME`, raised when the
  mapping or the shape changes); a build removes the files of the other versions. The massime
  are not anchors (root rule 23 does not bind them yet). Routed by the ingress's `@legal` behind the
  login at the default price (1 point), forwarded by the local mode (`SOURCE_ROUTES`, `BODY_FIELDS`)
