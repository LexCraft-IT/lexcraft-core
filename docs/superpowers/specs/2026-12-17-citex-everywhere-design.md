# citex wherever a link is missing (T204): inventory and design

17 December 2026. Asked by the owner through the orchestrating session. His words, 17 December:
«citex deve essere applicato ovunque possa servire un collegamento ipertestuale che non è fornito
dalla fonte originaria». On 12 December: citex «al massimo della sua capacità», on the desktop and on
the web, so that norms citing norms make the chain of links the MERL-T graph will be made of. Later on
17 December: «e potremmo renderlo facoltativo anche in locale, da scaricare e far girare
autonomamente».

**State, 24 December 2026:** the owner answered (§10), and articles, decisions, and the web's glosses and
discussions are built (core #985, #988, #989; web #260, #261, #264). Steps 7, 8 and 9 of §9 are not: in the
desktop app no text has citex's links yet. Step 4, the night's preparation, runs outside this repository.

As written on 17 December: phase 1 only, the inventory, the measurements and the design. Nothing is built
before the owner's answers (§9). citex itself is not touched while its 1.1.1 (the shared suffix table) is under way.

## 1. Where we start

- **citex 1.1.0 runs in production** (`visualex-citex`, engine `citex/1.1.0+acbd1789.dea5370253bf`,
  2 CPUs, 2 GB ceiling, 930 MB in use at rest). One surface only: the «AGGIORNAMENTO (N)» notes of a
  Normattiva article (`CITEX_SURFACES=note`). The core always asks with `deduced: false` (G-449); the
  only deduced spans it serves are its own `context_act` ones.
- **Everything else** gets its links from two regex parsers in the web (`citationMatcher.ts` for norms,
  `decisionCitationMatcher.ts` for decisions), or has none.
- **No source's own markup is kept.** Normattiva's `<a>` in an article, EUR-Lex's footnote anchors and
  the decisions' own pages are all reduced to text before they reach the reader; the scraper can collect
  Normattiva's links (`normattiva_scraper.get_link_dict`) but no route asks for them. So «a link the
  source does not give» is, today, every link in the reading text.
- **The desktop app** has no citex: G-761 (12 December) puts its weights in the self-hosted app with the
  deduced references on; the owners' note of 10 December held them on two points, now closed (§10,
  question 1).

## 2. Inventory

Read on the `develop` of the core and of lexcraft-web, 17 December. «Parser» means the web's regex
parsers above; «—» means nothing.

| Surface | Links from the source | Links today | citex today | What is missing |
| --- | --- | --- | --- | --- |
| Normattiva article, text | none kept (the text is escaped) | parser over the text (`ArticleTabContent.tsx:797`) | no | what the parser misses: bare «art. 5» of another act named earlier, «comma 2 del medesimo articolo», «la legge citata», abbreviations it does not know |
| Normattiva article, notes | none kept (link text only, `normattiva_notes.py:53`) | citex, the parser fills its gaps | **yes**, when `CITEX_ENABLED` | the deduced references (off) |
| Same article in the dossier reader and in Study Mode | none | — (`DossierItemReader.tsx`, `StudyMode/*` draw plain text) | no | every link |
| EU act articles | none (footnotes flattened, `eurlex_scraper.py:272`) | parser | no (no notes region) | references to other EU acts and articles of the same act |
| EU recitals | link to the page only | — | no | every link (recitals spec defers it to «the citex round», G-521) |
| Cassazione, Corte costituzionale, CGUE / Tribunale UE, CdS / CGARS / TAR, Corte EDU | link to the decision's own page only | parser for norms and decisions (`DecisionReadingSurface.tsx:201`) | no | what the parser misses, which in decisions is most of it: «art. 360, primo comma, n. 3, cod. proc. civ.», «l'art. 2 cit.», «Sez. U, n. …» without year |
| Massimario: massime | none | — in the text; the decision via `DecisionLink` | no | the norms and decisions cited inside the massima |
| Massimario: rassegne | **yes**: the portal's norm links are kept (`massimario/paragraphs.py`) and its URNs read; decisions by a `Rv.` grammar (`massimario/citations.py`) | server spans as non-clickable `<mark>` (`RassegnaPassage.tsx:22`); decisions as chips | no | the norm marks are not links; decisions cited without `Rv.` |
| Garante, CONSOB | link to the measure's page; no reader (G-531: never an archive) | — | no | out of scope: the text is read at the source |
| Forum glosses and discussions | user-written | — (`ArticleDiscussionPanel.tsx`, `CommunityThreadView.tsx`, plain text) | no | every link (an application's note on a passage, `GlossCard.tsx`, is the user's own: out, question 3) |
| User notes (dossier, anchored notes) | user-written | — («No link is ever drawn from a note», `NoteText.tsx:17`) | no | stays out of citex (question 3) |
| Learn: tracce | none | — (`TracePage.tsx`) | no | every link (the trace's `normeRiferimento` are a list, not links in the text) |
| Learn: corrections | — | not shown in the web (made by the user's own AI app) | no | out of scope on the web |
| «Analizza documento» | the file's own links are kept in the DOCX (`already_linked`) | parser, then `/parse_query_batch` and `/fetch_norm_links`; decisions found but not linked | no (G-445's design is on an unmerged branch) | the parser's misses; decisions in the output |
| Practice documents in the app (Work) | — | — | no, and never online | everything, only with a local citex (§6) |
| MCP (web and app) | — | text and citation strings, no URLs (`courses.ts:57` forbids links) | no | the edges, if a tool ever returns «what this article cites» (§8) |

Two rows in the web's code are worth a fix of their own whatever is decided here: the dossier reader
and Study Mode show an article with no links at all, and the rassegne mark norms they already know the
URN of without making them links.

## 3. Measurements on the deployment host

citex 1.1.0 on the deployment host (8 cores, the container capped at 2 CPUs), 17 December, load 0.3;
the client of the core, one reading at a time, the whole text sent.

| Text | Characters | Seconds, `deduced` off | Seconds, on | Spans (on) |
| --- | ---: | ---: | ---: | --- |
| art. 2059 c.c. | 129 | 0.9 | 0.8 | 0 |
| art. 2043 c.c. | 186 | 2.0 | 1.2 | 0 |
| art. 1453 c.c. | 590 | 4.2 | 2.7 | 0 |
| art. 2495 c.c. | 956 | 5.3 | 4.4 | 1 rinvio |
| art. 640 c.p. | 2,314 | 14.6 | 16.8 | 6 norme, 3 rinvii, 1 decisione |
| art. 360 c.p.c. | 4,827 | 16.3 | 19.2 | 16 norme, 10 rinvii, 1 generico |
| art. 183 c.p.c. | 5,250 | 32.2 | 56.4 | 17 norme, 39 rinvii |
| Cass. civ. n. 31310/2024, whole text in 4 windows | 44,631 | 181 | 177 | 82 norme, 53 decisioni, 7 rinvii, 7 generici, 1 provvedimento; 2 deduced |

Each text was fetched from the host's own cache in under 3 s.

What follows from them:

- **3.4 to 7 ms per character on the host** (2 CPUs), in line with the 4.5 ms of the
  30,000-character reading on a test machine in November. A short article of the Civil Code takes a few seconds, a long article of the Code of
  Civil Procedure half a minute, and a decision three minutes.
- So **nothing but the notes can be read while the reader waits**, as today. Everything else is read
  before (public texts, §4) or after (texts written by users, §5), and the parser's links stay until
  citex's arrive.
- **citex's own deduced references add almost nothing here**: 2 spans out of 150 in the decision
  and none in the articles. The 39 «rinvii» of art. 183 c.p.c. («art. 116, secondo comma») are
  `unresolved, act_named_elsewhere` for citex, which does not know which act is being read. The core's
  `context_act` rule resolves them, and today it does so only in the notes. So «al massimo» means,
  first, the core's rule over the whole text; citex's deduced references come second. Their cost is
  within the noise of one reading at a time, except art. 183 (32 s and 56 s).

## 4. Public texts: read once, kept beside the text

Public texts are stable: an article's text changes when the law does. citex's answer is already kept
on disk per engine and text (`{engine id}|{sha256 of the region}`, one year); what changes is **who
asks** and **how much is read**.

1. **The whole article, not only its notes.** A new surface `article` reads `article_text` from its
   first character; `note` stays for the notes of the formats that keep them outside the text. A text
   over `CITEX_MAX_CHARS` is read in windows cut at a paragraph break, the spans moved back to the
   whole text's offsets (the core's `Offsets` already counts both UTF-16 and the projection). The
   windows overlap by one paragraph (up to 2,000 characters), so that the antecedent of «ivi», «cit.»
   or `same_act` is read with the reference; where two windows find the same span, the first wins.
   What is still lost at a cut is measured on the decisions of §3 and written in the PR. The core's
   own rules (`contract_spans`, `context_act`, the amending act) run once on the whole text, after the
   windows are joined, not per window.
2. **Read before anyone asks.** The machine that prepares the codes' cache every night (T195) reads the
   same articles with citex and delivers the answers with the texts, under the same key. Since the key
   is the text's fingerprint, a night reads only what is new or changed: the first night reads the
   prepared list, the following ones almost nothing. How, in §4.7.
3. **While a reader waits**, nothing changes: a text whose answer is not on disk gets the parser's
   links and, if it is short (the notes, the ceiling of today), a reading starts for the next reader.
   Long texts (decisions, long articles) go to a queue read when the host is quiet, one at a time, so
   the second reader gets them.
4. **Decisions** get the surface `decision`: the text the reader serves (`testo`: epigrafe, motivazione,
   dispositivo), one fingerprint per block, each read in windows. Their projection is the one of
   `decisionRender.ts` (each block stripped at its edges, joined, `\n` removed): `Offsets` hides only
   `\n` today, so it learns the blocks' edges, and a contract test checks its projection against the
   web's `decisionProjection` on the same cases. Decisions are kept 30 days in the
   cache and never archived; their citex answers follow the same key and live as long as the text does.
5. **EU acts and recitals** come after a measurement: citex was trained on Italian national texts, and
   the Italian version of an EU act cites other acts in its own way («regolamento (UE) 2016/679»). If the
   measurement on a sample of articles and recitals is poor, they keep the parser.
6. **Massime and rassegne** come last: the rassegne already carry the portal's links, which win over
   citex wherever both mark the same words.
7. **The night** (the owner, 17 December, through the orchestrating session: the machine that prepares
   the cache every night takes this half of the work). The host keeps citex for what was not read the night before; the night machine reads
   the rest, and the host never computes it again.
   - **Same engine, same key.** The night machine runs citex outside a container, at the host's
     version, with the same weights checked by the digest of their `SHA256SUMS`. It cannot run the
     image's PyTorch (2.14: no build for its processor) and runs 2.2.2. On 24 texts read on both
     machines (articles of the four codes and of the Costituzione, from 98 to 8,142 characters) the
     spans are identical, field by field, with 2 and with 6 threads. Its engine therefore declares the
     host's id, and a new citex release is measured again before the two ids may match.
   - **The core writes the entries.** The night machine already runs the scrapers' API at the host's
     tag over a staging cache. That API is started with `CITEX_ENABLED`, `CITEX_SURFACES=note,article`
     and `CITEX_URL` pointing at the local engine (loopback only). After the night's articles are read,
     a step asks the API for the spans of each of them, as the web would: the API writes the `citex`
     entries itself, so key and format are the core's to the byte. They travel with the night's
     package and the host lays them in its cache like the pages. Nothing else is written.
   - **Bounded.** The step stops at a fixed hour before the package leaves; what is not read goes
     the next night, and what was read is never read again (the key is the text's fingerprint). It
     never stops the cache: an error of citex is counted, never fatal. The night's message carries
     four counts (texts, read, skipped, errors), never a text or a norm.
   - **Measured** on the night machine (an eight-core Intel i9, 17 December): 258 characters a
     second with 2 threads, 419 with 6, against about 200 on the host with 2. An ordinary night
     (a few hundred articles) takes minutes; a night that reads three whole codes (about 3,000
     articles) takes about three hours and may run over into the next night.

## 5. Texts written by users

Glosses, discussions and notes are written by users and are not «texts the service has served»:
G-623 lets citex read only those. Reading them means changing G-623. The owner's answer (question 3, 17 December): **glosses and
discussions only**, which are public; one's own notes stay out of citex. So:

- **When it is written, not when it is read**: the server sends the text to the scrapers when a gloss
  or a discussion message is saved or edited (an internal route, `POST /citations_register`, that the
  ingress does not route), and the scrapers start citex's reading at once, in the background. The text
  is public, so its reading is kept in the scrapers' `citex` cache like a public source's, under the
  surface `community` and the text's fingerprint, **with the text beside the spans** (and the engine),
  so that it is answered after a restart too: no migration, nothing in the database. An edit is a new
  text and a new fingerprint (the owners, through the orchestrating session, 17 December).
- **Gone with the text**: when a gloss or a message is deleted, edited, removed by moderation or by
  the deletion of its author's contributions, the server calls `POST /citations_forget` with the old
  text's fingerprint and the entry is deleted. The key holds no engine id for this surface, so one
  deletion is enough whatever engine read it; an entry read by another engine is read again.
- **A lost forget lasts a day at most** (T204): once a night, 03:00-04:59 in Rome, the server sends the scrapers
  the fingerprints of every glossa and message that still exists and is public, in one complete list
  (`POST /citations_community_keep`), and the entries of every other text are deleted; what is an hour old or less is
  left alone. A forget that fails is also retried in the process, after 1, 5 and 30 seconds.
- **The web asks as for the articles**: it computes the text's SHA-256 itself and asks
  `/extract_citations_spans` with the surface `community`; until the answer is ready, plain text as
  today. A text written before this change has no reading until the server's one-off command
  registers the existing glosses and messages.
- Only on the web's server, only through the internal network; the text is never logged, as for
  Normattiva's notes today.
- **Never a practice's text, never the app's documents** (§6).

## 6. The desktop app

**Practice texts and documents never go to the online citex.** This is a rule of the design, not an
option.

Two ways the app gets citex links, in this order:

1. **From the server, for public texts only**, when the account is linked. The app's local scrapers
   serve the same article text the server serves; the app asks the server for the spans by the text's
   fingerprint, the server answers from its disk (the precomputed reading of §4), and nothing is read
   for the app. Today an answer needs the text the process served (`_ready` computes the offsets and
   the act being read from it) and a fingerprint it has not served is `unknown`. So the reading kept on
   disk holds the text beside the spans (public texts only), and `unknown` comes to mean «a
   fingerprint whose text is neither served nor read»: a change of the contract's wording, not of its
   shape. The app sends only the fingerprints of public source texts it has just read from its
   own scrapers, never anything of a practice. Without a linked account: no citex links, the parser's
   as today.
2. **A local citex, optional** (the owner's addition of 17 December). Downloaded on request, outside
   the app's signed package, into the app's data folder beside the sources' data; started by the shell
   beside the scrapers, bound to `127.0.0.1`, with the same launch secret and the same discipline as the
   scrapers' sidecar. Then citex reads on the computer, the practice's documents too, and nothing leaves
   it.
   - **Choosing it**: at the first start, with the mode (G-764), and in the settings; the size and the
     time it takes said before the download, as for Chromium (G-765).
   - **Weight and speed**: the image's weights are 263 MB; memory 0.9 GB at rest and up to 1.5 GB at a
     long reading on Linux. On the owner's Mac and on Windows they are measured in the first PR of this
     part, not before.
   - **Where it is downloaded from**: our server, behind the account's login, and not the GitHub release
     of the private `LexCraft-IT/citex` repository (a user cannot read a private release, and a token in
     the app would give everyone the repository). The app carries in its signed code the SHA-256 of the
     weights' `SHA256SUMS` (as the host's switch-on list does); it refuses any other file, and
     citex itself refuses wrong weights (`WrongWeights`). A new citex release is a new app release with
     the new digest.
   - **The weights are the 1.1.0 ones as they are** (question 1, answer (c)), given only to users who
     have logged in, from our server. The risk the EDPB's Opinion 28/2024 (§§ 38, 43-44) describes, that
     direct access to the weights may disclose something of the training corpus (here, word pieces of
     the reduced vocabulary), was weighed by the controller, who checked and found no intelligible
     way to get personal data from them.
   - **Built after the articles and the decisions** (§9).

## 7. The deduced references, «al massimo»

citex can deduce the act of a bare reference: `definition`, `same_article`, `same_act`, `single_act`,
`ivi`, `context_act`. They are turned on everywhere public texts are read (§4). The one that counts most is the core's own
`context_act`: a bare «art. 116, secondo comma» in an article goes to the act being read, unless the
text says another act is speaking (`_speaks_for_another_act`). Today it runs on the notes only; it
runs on the whole text with the surface `article`. With:

- **A threshold**: a deduced span becomes a link only if citex's model agrees with the rule
  (`model_agrees`) or the rule is one of `same_article`, `ivi`, `context_act`, whose ground is in the
  text itself. Otherwise it is served as `unresolved` with a new reason, `not_certain`, and drawn as
  text with the dotted underline of today's `citation-open` and its reason in the tooltip: in the
  contract `deduced` always means a link. citex returns its deduced references with the status
  `deduced`, which `keep_readable` drops today: it learns to keep them before the core asks with
  `deduced: true`, or they would vanish without a sign. A reference that is not resolved with certainty is never a link.
- **A distinct look**: a certain link keeps today's style; a deduced one has a dashed underline, and its
  preview opens with one line saying why («Il testo non nomina l'atto: …» and the rule in words). This is the
  owner's choice (question 2, 17 December).
- Measured per rule on the notes and the first precomputed articles before the threshold is final;
  the figures go in the PR.

## 8. Rule 23 and the MERL-T graph

- **The links wrap the text and never change it.** Every span is checked against the slice it claims
  (the core drops it at the source, the web drops it again: `citationMarks`); `articleRender.test.ts`,
  `decisionRender.test.ts` and the contract's anchors stay green, and the new surfaces get the same
  contract tests as `note` (`citationSpans.contract.test.ts`). Where citex and the parser disagree on
  the same words, citex wins; where citex is silent, the parser stays.
- **The contract** grows by additions only: surfaces `article` and `decision`, the fields
  `article_text_surface` and a decision's `testo_sha256`, the reason `not_certain`, nothing removed, so a
  minor of lexcraft-contracts (README, «Versions»), the core alone moving with it.
- **The edges.** Every resolved or deduced span of a public text is an edge: from the article or decision
  read, to the article or decision cited, with the rule and the engine. They go in a SQLite file of the
  scrapers' own, beside the reading counts (`citations.sqlite3`), written when citex's answer is stored:
  public sources only, no user and no practice ever. MERL-T stays off; when it comes back it reads that
  file. Nothing else reads it before then.

## 9. Order of the work (phase 2, after the answers)

One small PR per surface, each with tests, an independent review and green CI:

1. lexcraft-contracts: surfaces `article` and `decision` (minor).
2. Core: surface `article`, windows over `CITEX_MAX_CHARS`, the queue of long texts, `deduced: true`
   with the threshold; the edges file.
3. Web: the whole article drawn from citex's spans, the deduced look; the dossier reader and Study Mode
   drawn as the main reader.
4. The night's preparation: citex beside the codes' cache, delivered with it (with the session of T195; §4.7).
5. Core and web: decisions.
6. Glosses and discussions on the web (not one's own notes: question 3).
7. App: spans by fingerprint from the server for a linked account.
8. The local citex (question 1: the 1.1.0 weights, from our server), measured on the owner's Mac and
   on Windows first.
9. After a measurement: EU acts and recitals; then massime and rassegne.

## 10. Questions for the owner, and the answers

Answers of 17 December, through the orchestrating session: **1 (c)**, **2 (a)**, **3 (b)**, **4 (a)**.
On question 1 the owner's words: «c, ho controllato io non ci sono modi intellegibili». The point on
Anthropic's terms is closed by G-761.


1. **citex's weights outside our servers** (the app's local citex, §6). G-761 (12 December) says «non
   siamo in conflitto con anthropic» and to put the weights in the app; the brief of 10 December still
   holds them on two points. Does G-761 close the point on Anthropic's terms? On anonymity: (a) a new
   package whose reduced vocabulary is cut on texts with no persons (norms and a dictionary), with the
   equivalence measured again — recommended; (b) the full vocabulary in fp16, about 575 MB instead of
   263; (c) the 1.1.0 weights as they are, only to logged-in users from our server.
2. **How a deduced link looks** (§7): (a) dashed underline and a line in the preview — recommended;
   (b) the same as a certain link, the preview alone says it.
3. **Texts written by users** (§5), which G-623 keeps out of citex: (a) glosses and discussions (public)
   and one's own notes on the web, read when saved — recommended; (b) only glosses and discussions;
   (c) none.
4. **How many articles to precompute** (§4): (a) the list the night's preparation already covers, growing with the
   reading counts — recommended; (b) the whole codes once (Costituzione, c.c., c.p.c., c.p., c.p.p.),
   which costs Normattiva hours of polite reading the first time and little after.
