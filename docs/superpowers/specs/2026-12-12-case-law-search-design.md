# Case-law search: a kind selector, every court, a legal database's filters, one «Giurisprudenza» panel

Round opened 2026-12-12 (tsk T158). Source: the owners' walkthrough of the Ricerca screen in production (1.80.1),
recorded on 12 December at 15:54. The transcript is rough and does not say who speaks; the quotes below are its words.
This design covers points 2–5 of the brief. Point 6 (the layout fault) is fixed in its own web pull request, point 1
(decision citations typed freely) in the parser's own pull requests, point 7 (the palette's look) is a proposal for
the web owner only.

It builds on `2026-10-05-norms-decisions-search-design.md` (one search space for norms and decisions),
`2026-10-12-case-law-section-design.md` («Giurisprudenza» under an article), `2026-10-13-fixed-search-design.md` (the
fixed field and ⌘K) and `2026-11-01-rassegne-search-page-design.md`.

## What they asked

| # | Their words | What it means here |
|---|---|---|
| 2 | «piuttosto che "scegli l'atto", un selettore Norma / Sentenza / Tema … il sistema non si confonde. Questo sicuramente va introdotto»; «qui è buono che ci sia una barra, il control k … lasciamolo» | Inside the palette, a three-way selector over the list «Scegli l'atto». The single bar and ⌘K stay. |
| 3 | «Solo la Cassazione, ultimi cinque anni» (the limits line); «cerchiamo anche una corte costituzionale»; «in teoria abbiamo tutto, tranne la giurisprudenza di merito e Cassazione anteriore al 2021» | A topic searches every court we read that offers a search, not the Cassazione alone. |
| 4 | «non basta civile e penale»; «altre parole all'interno della sentenza»; «la possibilità di mettere parole, maschere … da banca dati giuridica» | Filters and masks like a legal database: words that must (or must not) be in the text, section, date, number, judge — where the source gives them. |
| 5 | «Cassazione: menzionano l'articolo … Cerca nell'archivio della Cassazione … Cerca sentenze sul tema dell'articolo … è un po' ripetitivo»; «ne farei un tutt'uno»; «filtra per parola pure è importante … cerchi un tema e poi raffini con la parola più specifica»; «va fatto con tutte le giurisdizioni» | One «Giurisprudenza» panel under the article: one list, the year filter kept, a word filter added, every jurisdiction. |

## What each source allows (as read by the core today)

| Source | Reader | Search the core does today | What the source can give for search and filters | Gaps |
|---|---|---|---|---|
| Cassazione, Italgiure public archive (SentenzeWeb, Solr) | `decisions/italgiure.py`, `search.py`, `search_route.py` | by article (the index of cited norms `rnc-*`, or the text) and by topic (one quoted phrase in `ocr`); archive civil/penal; deposit years (facet) | Solr fields already read: `numdec`, `anno`, `datdep`, `szdec` (section), `tipoprov` (sentenza/ordinanza/decreto), `materia`, `relatore`, `presidente`, `kind` (snciv/snpen), `ocr` (full text). So: several words (AND), excluded words (NOT), a phrase, section, kind of measure, deposit date range, number, judge rapporteur and president, subject. | Public archive only from 2021 (the five-year window); nothing earlier. Topic words are sent as one phrase today (`topic_clause`): a mask of several terms is new query building, words only (no field, operator or local parameter from the user, as today). |
| Corte costituzionale, open data (dati.cortecostituzionale.it) | `decisions/corte_cost.py` | by number and year only (the identity) | The whole archive, 1956–today, as per-year JSON bundles kept on disk: the text (`testo`, `epigrafe`), the kind, the date, the judge rapporteur, the president, the norms the decision rules on (to measure: the open data carry the challenged provisions and their parameters). Search is ours: a local index over the bundles (words, phrase, kind, year, judge). | No search route exists; an index must be built and kept fresh (the current year's bundle is regenerated daily). The court's own site is bot-protected and never contacted. |
| Consiglio di Stato, CGARS, TAR (giustizia-amministrativa.it) | `decisions/giustizia_amministrativa.py` | by seat, number and year only (form mode «provv») | The portal's «Decisioni e pareri» form has an advanced mode (`isAdvancedSearch`, `asSearchMode`): to measure whether it takes words in the text, a date range, a section and a kind. | Not measured on 12 December: the page gave an empty answer from this machine. A free-text mode would be one more form post per page; the portal's tokens are read from the page each time, as today. |
| Court of Justice and General Court (CELLAR) | `decisions/curia.py`, `eu_case_law.py` | by case (CJ, TJ) and by cited article (SPARQL over the cited-fragment axioms) | SPARQL can select on date, kind (judgment, order, opinion), the court, and the subject matter codes; the full text is in CELLAR's manifestations, not indexed for words by SPARQL. | Words in the text are not a SPARQL query: either EUR-Lex's own search (behind its firewall from a server, measured 12 October) or none. Proposal: topic search not offered for the EU courts in this round; the article panel keeps «citano l'articolo». |
| European Court of Human Rights (HUDOC) | T155 (core #889, #892 draft) | by application number (T155) | HUDOC's own query service takes full-text words, the respondent state, the article of the Convention, the date and the importance level. | Its own round (T155): this design only reserves its place in the list and the selector. |
| Rassegne del Massimario (local store) | `services/massimario/`, `/search_rassegne` | words in every volume (the page «Rassegne»); passages by article | Words, the volume's year, the subject. | Already ours; it joins the one panel as one more block. |
| Garante, CONSOB (soft law, T157) | T157 (core #890) | by measure (T157) | To be read in T157's design. | Its own round: the selector names it «Prassi» only once T157 lands (question Q2). |

Merit courts (tribunali, corti d'appello) are not read: no public source (the owners' own words: «tranne la
giurisprudenza di merito»).

## Design

### A. The selector in the palette (point 2)

- At the top of the palette, under the field, a segmented control of three: **Norma**, **Sentenza**, **Tema**. Nothing
  else moves: the bar, ⌘K, the aliases, the history, «Filtri avanzati».
- **Automatic by default**: with no choice made the palette reads the input as today (norm first, then decision, then
  topic) and the control shows which reading won, pressed but not locked. Pressing one **locks** the reading for this
  opening of the palette: the input is read only as that kind, and an input that kind cannot read says why
  («Non riconosco una sentenza: scrivi la corte, il numero e l'anno, es. Cass. civ. 10787/2024») instead of falling
  back to a topic. This is what «il sistema non si confonde» asks: the fall-back to «Tema» that the walkthrough hit
  three times («sent n. 42 2026 corte costituzionale», «corte costituzionale», «consiglio di stato») cannot happen
  under «Sentenza».
- Under **Norma** the list stays «Scegli l'atto» (Fonti primarie, Codici, …). Under **Sentenza** the same place lists
  the courts we read: Cassazione (civile, penale), Corte costituzionale, Consiglio di Stato, CGARS, TAR (by seat),
  Corte di giustizia UE, Tribunale UE, Corte EDU (once T155 lands). Choosing a court fills the court's head in the field
  («Corte cost. »), as choosing an act fills the act today, and the hint shows that court's form
  («n. 42/2026»). Under **Tema** the list shows the courts the topic will search, each a toggle (point 3), and the
  filters (point 4).
- Keyboard: the selector is reached with Tab from the field and changed with the arrows; `⌥1/⌥2/⌥3` switch it from the
  field (to confirm with the web owner: the palette's shortcuts).
- The backend is ready for it («penso il back end sia già pronto»): the palette already has the three readings; the
  change is in the web alone, plus point 1's parser.

### B. A topic searches every court that offers a search (point 3)

- New route `POST /search_case_law` (the Python API), a fan-out over the sources that can search words: the
  Cassazione (Italgiure, today's query), the Corte costituzionale (a local index, below), the administrative courts
  (if the portal's advanced mode takes words: to measure, Q4). Each source answers on its own, with its own count and
  its own limits line («Cassazione: archivio pubblico dal 2021»; «Corte costituzionale: dal 1956»), and a source that
  fails is said as failed, never as «nessuna decisione» (as `search_decisions` does today).
- The list in the topic window becomes one list with a court column, newest first, or grouped by court (Q3). The
  limits line names each court and its window.
- **The Corte costituzionale index.** Built from the open-data bundles the reader already keeps, on the API's disk
  (SQLite FTS5, as the Massimario's store): text, epigrafe, kind, date, number, judge rapporteur, president. Rebuilt
  when a bundle is refreshed (the current year daily). No contact with the court's site. The texts indexed are the
  reader's own projection, so a hit opens the same text the reader shows (root rule 23 untouched: the index reads,
  never writes, the text).
- Each search a user runs records an event with MERL-T's granularity (the kind of search, the courts asked, the
  filters used, the count) without the words typed.

### C. Filters and masks (point 4)

One filter set, the same in the topic window and in the article's panel, each filter shown only for the sources that
give it (a filter a source cannot apply greys that source's count with «filtro non disponibile per questa corte»):

| Filter | Cassazione | Corte cost. | Giust. amm. | Notes |
|---|---|---|---|---|
| Tutte queste parole | `ocr` AND | FTS AND | to measure | the mask's first row |
| Questa frase esatta | `ocr` phrase | FTS phrase | to measure | today's only mode |
| Nessuna di queste parole | `ocr` NOT | FTS NOT | to measure | |
| Archivio / sezione | `kind`, `szdec` | — | section of the CdS | civile/penale stays |
| Tipo di provvedimento | `tipoprov` | kind (sentenza/ordinanza) | kind (ECLI suffix) | |
| Data di deposito (dal–al) | `datdep` | date | year | the years' chips stay |
| Numero | `numdec` | number | number | |
| Relatore / presidente | `relatore`, `presidente` | judge rapporteur, president | to measure | |
| Materia | `materia` | — | — | Italgiure's subject codes |

Words only reach a source as words: each term is quoted and escaped, the user writes no field, operator or local
parameter (the rule of `search.py`'s topic clause, kept). «Maschere» are the first three rows, drawn as a small form
under «Filtri avanzati», not as a query syntax to learn (Q5).

### D. One «Giurisprudenza» panel under the article (point 5)

Today the panel stacks four blocks: «Nelle rassegne della Cassazione», «Cassazione: menzionano l'articolo» (with its
button «Cerca nell'archivio della Cassazione»), «Cerca sentenze sul tema dell'articolo», and for an EU act the Court of
Justice. They become **one list** with one set of controls:

- At its head: the year chips (kept), **«Filtra per parola»** (kept, today it narrows the rows loaded) and the courts
  as toggles (Cassazione, Corte cost., Giust. amm., Corte UE, Corte EDU, Rassegne), each with its count.
- The list is asked on opening, not behind «Cerca nell'archivio» (one press less; the request is the same one the
  button sends today). Each row says why it is there: «cita l'articolo (indice della Cassazione)», «menziona
  l'articolo nel testo», «nelle rassegne del Massimario», «sul tema dell'articolo».
- «Sul tema dell'articolo» stops being a separate link: the rubric becomes a toggle in the list («anche le decisioni
  sul tema «Risarcimento per fatto illecito»»), off by default, which adds the topic search's rows to the list, marked.
  Then «Filtra per parola» refines both — «cerchi un tema e poi raffini con la parola più specifica».
- A decision opened from the list opens where it does today (in the panel with «Indietro» in the «lettura pulita», or
  beside), unchanged.

### E. Not in this round

The palette's look (point 7): a proposal with a mockup for the web owner, no restyle. Merit courts. Cassazione before
2021 (not public). EU courts by words.

## The owners' answers (12 December 2026, on Guglielmo's plancia)

| # | Question | Answer, verbatim |
|---|---|---|
| Q1 (G-734) | The selector: automatic with a lock on press, or always chosen first? | «Automatico, bloccato quando lo premi» |
| Q2 (G-735) | Garante and CONSOB in the selector | «Sotto «Sentenza», come «Autorità»» |
| Q3 (G-736) | The topic list across courts | «Raggruppati per corte» — not the single list this design proposed: §B is amended below |
| Q4 (G-737) | Measuring the administrative portal's advanced search | «Sì, poche richieste» |
| Q5 (G-738) | «Maschere»: the form only, or also an expert syntax? | «Anche la sintassi per esperti» — §C is amended below |
| Q6 (G-739) | The article's panel asks the Cassazione on opening | «Sì, con la cache della sessione» |
| (G-740) | Two windows beside on a laptop: the panel gives way | «Il pannello lascia il posto e le sezioni vanno sotto il testo» · nota «Vede Luca» |

**Amendments.**
- §B: the topic window lists **one group per court** (Cassazione, Corte costituzionale, giustizia amministrativa…),
  each with its own count, limits line and «Altri risultati»; the courts' toggles stay at the head, and the word
  filter and the years narrow every group.
- §C: beside the form, the field takes an **expert syntax**: `+parola` (must be there), `-parola` (must not),
  `"frase esatta"`, plain words all required. It is read in the browser into the same three lists the form fills, so
  the source still receives words only (each quoted and escaped, never a field or an operator of its own); a syntax
  error is said in words and nothing is sent.

## Build order (a working base for the web owner to refine)

1. Web: the selector (A) over today's readings; the one panel (D) over today's routes (Cassazione, rassegne, EU).
2. API: the Corte costituzionale index and its search; `/search_case_law` fan-out with the Cassazione's masks (B, C).
3. Web: the topic window and the panel on the new route; the filters form.
4. The administrative courts after Q4's measure; Corte EDU and the authorities as their rounds land.

Each step its own pull request, «base da rifinire (Luca)» for the web ones.
