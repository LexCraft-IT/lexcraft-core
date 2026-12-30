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

**The design was approved on 28 December 2026** (G-885), and A, B and C answered (G-886): spec §10. In the tables, «B» now
means that its readings are done.

## Phase 2 — the Garante

| # | Repository | What | Waits for |
|---|---|---|---|
| 3 | core | Where a document with no register line begins (spec §6); the parts and headings as ranges beside the text; the frozen values set once more, on the real pages. The characters served change, so `CACHE_VERSION` goes up: a copy kept with the old text is not served | B |
| 4 | contracts | `sources/mark-keys.json`, and the cases of spec §5 in a file of their own, `contract/measure-marks.json` (`anchors.json` is frozen and stays untouched). Additions only: a minor | — |
| 5 | core | `/fetch_measure` answers the SHA-256 of the **projection** (`html_text.projection`, UTF-8; not of the text as served, which is what `testo_sha256` means elsewhere); the migration (three columns, two tables, and the local schema); the checks on creation and on a change of range, and the refusal of marks and glosses on CONSOB's keys; every place that carries marks (spec §4), `wireKeyOfEntry` first: it answers null for a measure today, so «Esporta tutto» and a practice's folder would leave its marks out. That they say which entries' marks could not be looked for comes with step 7, before the page offers marks | 3 frozen, 4, a reserved migration |
| 6 | web | The common surface taken out of `DecisionReadingSurface`; nothing changes on screen, the decisions' tests untouched | 5, by the orchestrator's order: the web after the server |
| 7 | web | Highlights and notes on a **Garante** measure (a CONSOB page, drawn by the same component, offers none until its own step); an entry saved without its web document gets it when its measure is opened from the dossier, and until then «Esporta tutto» and a practice's folder say that its marks could not be looked for (core, before the page offers marks); the list of those not found, no new mark where the text begins at `documento` (spec §6; a page already marked may become one, and its marks follow §5, never hidden), the list when there is no text, the filter of what leaves the account (`decisionAnchorsTravel.ts`), the dossier's PDF. In the Cronologia and in ⌘K the act is named by what its key says, «doc. web n. …». The Garante's text is frozen before it, in a pull request of its own (root rule 23) | 3, 5, 6, B |
| 8 | core, web | A guideline opens on its text, the adopting measure folded above (G-869) | 3, 7 |
| 9 | core, then web | Glosses on a **Garante** measure: the target `measure` (a migration), placed by spec §5, the Forum's lists and links | 7 |

Alone, at any time, together with the web's notice: a guideline's copy waits in reserve 30 days, shown as a copy only when the source
does not answer (C as the owner changed it, G-891; core #1117), with a command that removes one copy at once and
the day the source was read in the answer (`letto_il`). The web shows it at the foot of the measure, beside the source's
name, with step 7 or before.

Step 7 is released only after step 5 is online: an older server would store the marks without their context. A release of
the desktop app carries both or neither.

### State, 30 December 2026

| Step | Where |
|---|---|
| 1, 2 | online with 1.92.5 (#1116, #1115) |
| 3 | #1122: the start of the text and the parts, on sixteen real pages (nine read, seven saved by hand from a browser, G-888). The freeze is #1125. Online with 1.92.6 |
| 4 | on contracts' `develop` (2.5.0) |
| C | #1117, with the web's notice (web #372), which stands above the text and not at its foot. Online with 1.92.6 |
| 5 | #1128 names the key and refuses every mark; #1129 (`20261228120000_measure_mark_context`) adds the columns and lifts the refusal for the Garante's pages. Merged after the freeze, being the first that can store a mark. Online with 1.92.6. Left to do: the desktop app's route of the marks an AI reads (`/segni`) refuses an entry that is a measure before it looks for its key |
| 6 to 9 | not on `develop` |

## Phase 3 — the others, each a pull request on the same surface

CONSOB first: one real page is at hand and no change of its site was ever simulated, so its text is not frozen with the
Garante's. Its step repeats the measure of spec §2 and makes the dossier entry keep the page of a numbered act, which the
web leaves out today.

Then the recitals (PR 4a and 4b of `2026-11-17-eu-recitals.md`, on the common surface), and the Massimario, once it is known how a
rebuild of its archive changes the text. The test of spec §7 («no source without a key») comes with the last of them.

Saving a part of an act (norms and decisions included) and the Garante's PDFs are plans of their own.

## Tests each step must bring

- **3** The frozen projections, synthetic and real (`_local`); a link added at every place above the text moves no
  character; a range never changes the text.
- **4** The contract's comparison says «minor»; the cases: same text, moved once, repeated, withdrawn, spaces changed.
- **5** An anchored mark on these keys without its context, or with a malformed key, is refused, a free note is not; a
  change of range on these keys without the three fields is refused; an incomplete mark is left out and counted, refused
  and pending, or restored, as spec §4 says for each way in; a mark or a gloss on a CONSOB key is refused
  (`checkAnchor` takes one with an article for an article's today); the marks
  of articles and decisions are answered as today. The app's «Esporta tutto», imported again, gives the same rows; online,
  where an account is exported and never imported, the export holds the three fields.
- **6** No test of a decision changes.
- **7** The text nodes spell the projection with marks and signs on; drawn plus listed is the stored anchored marks, with a text and without; a mark that §5 lists never travels; a highlight cut in two has the
  context of each part; a browser pass at 1280
  and 390 px, light and dark, on synthetic «[PROVA]» data.
- **9** The three targets each refuse the other two's fields; moderation and withdrawal as on a decision.
