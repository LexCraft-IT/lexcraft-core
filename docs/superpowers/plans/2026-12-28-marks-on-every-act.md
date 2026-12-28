# Plan: marks on every act a search opens

Spec: `docs/superpowers/specs/2026-12-28-marks-on-every-act-design.md`. One pull request per step, each reviewed by
someone who did not write it; the web's after the core's it reads. Migrations are reserved in the owners' register first.

## Already on `develop`

- Of two Garante pages with one register number, the one asked for is served (core #1103), and the web's links name the
  web document (web #355).
- A no-break space in the register line's day no longer costs the identity (c7c716d67).

## Phase 1 — before the design is approved

| # | Repository | What | Waits for |
|---|---|---|---|
| 1 | core | This spec and plan | — |
| 2 | core | A deliberation whose title bears no day takes it from its register line (#1115). No text changes, saved keys stay | — |

**Stop.** The orchestrator shows the design to both owners.

## Phase 2 — the Garante and CONSOB

| # | Repository | What | Waits for |
|---|---|---|---|
| 3 | core | Where a document with no register line begins (spec §6); the parts and headings as ranges beside the text; the frozen values set once more, on the real pages | the design, B |
| 4 | contracts | `sources/mark-keys.json`; measures in `contract/anchors.json`, with the cases of spec §5. Additions only: a minor | the design, A |
| 5 | core | `/fetch_measure` answers the text's SHA-256; the migration (three columns, two tables, and the local schema); the server's checks; export, import, trash, environments, study import | 4, a reserved migration |
| 6 | web | The common surface taken out of `DecisionReadingSurface`; nothing changes on screen, the decisions' tests untouched | the design |
| 7 | web | Highlights and notes on a measure, the list of those not found, the measure's name in the Cronologia, in ⌘K and wherever a mark names its act. **From this merge the text is frozen** | 3, 5, 6, A, B |
| 8 | core, web | A guideline opens on its text, the adopting measure folded above (G-869) | 3, 7 |
| 9 | core, then web | Glosses: the target `measure` (a migration), the Forum's lists and links | 7 |

Alone, whenever C is answered: the life of a guideline's copy (core).

Step 7 is released only after step 5 is online: an older server would store the marks without their context.

## Phase 3 — the others, each a pull request on the same surface

Recitals (PR 4a and 4b of `2026-11-17-eu-recitals.md`, on the common surface), then the Massimario, once it is known how a
rebuild of its archive changes the text. The test of spec §7 («no source without a key») comes with the last of them.

Saving a part of an act (norms and decisions included) and the Garante's PDFs are plans of their own.

## Tests each step must bring

- **3** The frozen projections, synthetic and real (`_local`); a link added at every place above the text moves no
  character; a range never changes the text.
- **4** The contract's comparison says «minor»; the cases: same text, moved once, repeated, withdrawn, spaces changed.
- **5** A mark on these keys without its context, or with a malformed key, is refused; the marks of articles and decisions
  are answered as today; an export imported again gives the same rows, on both databases.
- **6** No test of a decision changes.
- **7** The text nodes spell the projection with marks and signs on; drawn plus listed is stored; a browser pass at 1280
  and 390 px, light and dark, on synthetic «[PROVA]» data.
- **9** The three targets each refuse the other two's fields; moderation and withdrawal as on a decision.
