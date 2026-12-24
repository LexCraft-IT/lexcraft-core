# The desktop app's MCP serves everything the app does: sources and study too (T214)

Status: built (core #1015, #1020–#1022; lexcraft-mcp #33, #34, #37, #38; web #293; app #62). Guglielmo, 21 December 2026, relayed by Alfred (T158): «Poi nel momento in cui io ho l'app
per la ricerca delle sentenze e di tutto il resto, voglio che lo scripting pure possa essere locale, quindi deve essere
facoltativo l'utilizzo del web.» His answers to the questions of the installation survey (T214, D1 and D2): yes, one
server per surface; yes, the app's channel widened route by route to the sources and to study.

This revises the split of `2026-12-13-mcp-web-app-design.md` (T170: «LexCraft (web) holds the study dossiers,
LexCraft (app) holds Work»). The new rule is **each server serves what its surface does**. The data still decide
where a thing lives: a client's practice never goes online. The public sources, though, can be read from both sides.

## 1. What the user gets

A lawyer who has only the app connects **one AI application to one server**, `lexcraft-app`, and the AI can:

- do Work, as today (65 `work_*` tools);
- read norms and decisions: Italian and EU norms, Italian courts, the EU courts, the Massimario's volumes, the
  measures of the Garante and of CONSOB;
- search the case law;
- keep **study dossiers** on the computer: create them, add norms, decisions and notes, read them, and send them to
  the trash with the lawyer's yes;
- read and add the lawyer's highlights and notes on norms and decisions.

All of this works without a LexCraft account and without the web. What stays online only is what is, by nature,
the community's or the account's: Learn (cards, courses, exam traces; G-776), the community's glosses, the Forum.
`lexcraft-web` keeps serving those, for anyone, app or not.

## 2. The tools

The same name as the online tool wherever the thing is the same: an AI that knows one server knows the other.

| Tool | What | Route of the local server | Phase |
| --- | --- | --- | --- |
| `lexcraft_leggi_norma` | a norm written in words («art. 2043 c.c.», «art. 6 GDPR») → its text, its URN, the version read | `POST /parse_query`, `POST /fetch_article_text` | 1 |
| `lexcraft_cerca_sentenze` | the case law by subject, court, years, norm | `POST /search_decisions` | 1 |
| `lexcraft_leggi_sentenza` | one decision's text | `POST /fetch_decision` | 1 |
| `lexcraft_giurisprudenza_ue` | the EU courts' case law on an EU act and article | `POST /search_eu_case_law` | 1 |
| `lexcraft_leggi_volumi_massimario` | as online | `POST /fetch_rassegne_volumi`, `…_indice`, `…_capitolo` | 1 |
| `lexcraft_cerca_provvedimenti`, `lexcraft_leggi_provvedimento` | Garante and CONSOB | `POST /search_measures`, `POST /fetch_measure` | 1 |
| `lexcraft_elenca_dossier`, `lexcraft_leggi_dossier`, `lexcraft_crea_dossier`, `lexcraft_aggiungi_norme_dossier`, `lexcraft_aggiungi_sentenze_dossier`, `lexcraft_aggiungi_nota_dossier`, `lexcraft_leggi_testo_voce` | the study dossiers, as online | `/api/dossiers…` | 2 |
| `lexcraft_elimina_voci_dossier`, `lexcraft_elimina_dossier` | to the trash, with the lawyer's yes in the app's window, as Work's deletions | `POST /api/dossiers/:id/trash-items`, `…/trash` | 2 |
| `lexcraft_note_norma` | the lawyer's highlights and notes on one norm or decision | `GET /api/highlights`, `GET /api/annotations` | 3 |
| `lexcraft_aggiungi_nota_norma` | a note on a whole article or decision (no anchor) | `POST /api/annotations` | 3 |
| `lexcraft_evidenzia` | a highlight of a passage the AI quotes; the server finds the passage, never the AI's offset | `POST /api/highlights` | 3, after rule 23 is checked (§6) |

A connection made «Solo leggere» lists only the reads, as for Work.

## 3. The channel

Today the channel (`apps/server/src/local/mcp.ts`) lets through only its list of `/api/work` routes; anything else
gets 404. It gains two lists. **Each entry is a security decision**, made here and nowhere else:

- **sources**: `POST` on the source routes of §2, at the server's root, exactly those. These are reads: the method
  is `POST` because the body carries the reference. A «Solo leggere» connection is let through for these, by name,
  not by method;
- **study** (phase 2–3): `GET`, `POST`, `PATCH` on `/api/dossiers…`, `/api/highlights…`, `/api/annotations…`,
  route by route as Work's. A dossier's or an entry's trash is a confirmed write (`CONFIRMED_WRITES`), as a
  practice's.

What stays out: the account's routes, the export, the sharing of a dossier (publishing is the web's), anything that
sends a dossier online.

The channel's limits stay: 120 requests a minute per connection, which a source read spends one by one.

## 4. The sources follow the lawyer's switch

The tools do not choose where a text is read: they ask the local server, which answers as it answers the window
(`localSources`, `sources.ts`):

| The switch «Fonti» | Where a norm or a decision is read | Without what it needs |
| --- | --- | --- |
| **sul computer** | the app's own scrapers (`local_app.py`), straight from the public sources | while they start: «Le fonti sul computer si stanno avviando: riprova tra qualche secondo.» |
| **online** | LexCraft online, with the account the app holds | «Per cercare, accedi a LexCraft online… oppure scegli di leggere le fonti sul computer» |
| not chosen yet | online if an origin is set, else «Per questo testo serve la rete.» | — |

Nothing new leaves the computer: a tool's request is the request the window would make, with the same
`BODY_FIELDS` filter. With the sources online, the reference or the search words reach LexCraft online, as from the
window; the tool's description says so, so the AI does not put a client's facts in a search.

**The core's own reads go the same way.** The core reads sources itself when a dossier gets a norm «a parole», an
entry's text is read, or the Massimario is asked (`postLegalApi`, `norms/resolveReference.ts`). In local mode that
function refuses everything today: «Per questo testo serve la rete.». It will go through the switch, for the source
routes only (`SOURCE_ROUTES`). Anything else stays refused in local mode, as today: the citations' registry, the
fingerprints.

## 5. The instructions

`LOCAL_INSTRUCTIONS` (lexcraft-mcp `src/local/server.ts`) said «Studio e Learn stanno in LexCraft (web)». That is
the sentence that made the AI tell Guglielmo he needed the web to open a decision. It goes now, before the tools
(lexcraft-mcp, PR 0), replaced by what is true. Once phase 1 is in, it says that this server reads the sources.

## 6. Rule 23

Highlights and anchored notes are pinned by `(startOffset, text)` in the projection of `article_text` (root
`CLAUDE.md`, rule 23). An AI never gives an offset: `lexcraft_evidenzia` takes the passage as quoted, and the server
places it in the text it reads, in the projection, or refuses when it is not there exactly once. That is
`conventions/contract/anchors.json`'s computation, which the server already owns. Phase 3 begins with a check of that
code against the contract, before any tool writes a highlight.

## 7. Order, one pull request each

0. lexcraft-mcp: the instructions (§5). No core change.
1. core: the channel's sources list, with tests (every route, the «Solo leggere» rule, nothing else at the root).
   lexcraft-mcp: the phase-1 tools, on the local entry. lexcraft-app: the new pin, when both are tagged.
2. core: `postLegalApi` through the switch in local mode; the channel's study list. lexcraft-mcp: the dossier tools
   on the local entry, sharing the online ones' schemas and texts.
3. core and lexcraft-mcp: highlights and notes.
4. web: the «Collega» page and the app's Settings say it: «Hai l'app? Collega l'app: ha tutto.»

## 8. Tests

- core: `tests/local/mcp*.test.ts`: each new route let through, its neighbours refused (another root path, another
  method, a path under it), «Solo leggere» passes the source reads and refuses the study writes; `postLegalApi` in
  local mode: each switch position, as in `sources.test.ts`.
- lexcraft-mcp: each tool against a fake core (its request, its answer, its errors in Italian); the list in
  «Solo leggere».
- lexcraft-app: `scripts/mcp-flow.mjs` gains a source read and a dossier.
