# Learn: the exam trace bank and the correction

## The trace bank and its import

**LingoLex trace bank** (first slice of the study layer; plan in
`docs/superpowers/plans/2026-09-30-lingolex-foundation.md`): `LingoTraccia`
(`lingo_tracce`) holds exam traces and references no other model. Nothing
writes to it through the API; rows arrive by
`npx tsx src/utils/importLingoTracce.ts <file.json> [--apply]` (dry run
unless `--apply`; it prints the counts by subject, kind of test and
session). The file's contract is `schemas/lingo/traccia.ts`, strict
on purpose: every row carries a `provenienza` block that is checked, and
two states enter: `ufficiale_verificato` (the text read on the official
source) and `da_verificare_ufficiale` (T210: a trace the Ministry never
published, taken trace by trace from a third-party collection, which the row
must name in `raccolta` and `url`; only with `fonte: "terzi"`). Material with
`fonte: "terzi"` can never be `ufficiale_verificato`, so a collection cannot
pass by being labelled official. Of `provenienza` the bank keeps who
published the text (`testoFonte`: `MINISTERO_GIUSTIZIA`, the default of the
2000-2009 rows, `TERZI`, `ORIGINALE`) and the collection (`raccoltaNome`,
`raccoltaUrl`), rewritten with the text; the rest is not stored. The official
text wins: a third party's text for a key whose stored text is the Ministry's
refuses the file, and an official row replaces a third party's one.
One bad row refuses the whole file. The repository is public and the
collections of traces found around are mostly other people's work, so a
file of unknown origin never lands by omission. A row's id derives from its
`chiave` (`tracciaIdFromChiave`): importing again updates in place — the
text and classification always, but the answer key, the difficulty and
`attiva` only when the file names them, since they are curated after the
import and the contract's defaults would otherwise wipe them. `runImportCli`
returns the exit code (0 done or dry run, 1 file refused, 2 unreadable).

## The trace routes

**LingoLex trace routes** (`routes/lingoSimulazioni.ts`, mounted in `app.ts`
at `/api/lingo/simulazioni` **before** the catch-all routers, like MERL-T's,
so a request authenticates once): `GET /tracce` (filters `materia`,
`tipoProva`, `sottoTipoAtto`; `limit` 1–100, default 50; `offset` 0–100000) and
`GET /tracce/:id`. They serialise an explicit `select`, never the answer key
(`normeRiferimento`, `questioniForma`, `questioniSostanza`: what the
correction compares an essay against) and never an inactive trace (404, like
a missing one). The list carries no text; the detail does. Keep it that way
when adding fields: a new column stays hidden until someone shows it.

## The correction through MCP

**The correction through MCP** (spec `docs/superpowers/specs/2026-12-03-learn-exam-traces-design.md`,
part 1a; nothing stored, no model called, the essay never reaches the server). The whole router is behind
the switch `lingo_traces` (`GET /features` answers `lingoTraces`; off, every route 404, for a session too) and
the three routes are in the delegated table under the scope `lingo:traces:read` (worded on the consent page
in `SCOPE_LABELS`; offered as soon as the core is released, whatever the switch says). Both answers carry
`origine` (`lingo/tracciaOrigine.ts`, derived from `fonteTraccia`, which stays in them, and from
`testoFonte`, `raccoltaNome` and `raccoltaUrl`, which are read for it and never answered as columns:
«Ministero della giustizia, sessione 2005», or «Esame di avvocato, sessione 2015» for a third party's text;
`daAttualizzare` is true for a session before 2023; `raccolta` `{ nome, url }` or null; `avviso` is
«Testo da una raccolta di terzi, non verificato sul testo ufficiale» for a third party's text, else null; a
trace that is not of a session has a label, `sessione` null and `daAttualizzare` false). The list also
carries `sessioniSenzaScritto` (2022, 2021, 2020, each «Nessuna prova scritta (orale rafforzato)»), so the
gap reads as the exam's. The detail also has `condizioni`
(`lingo/condizioniProva.ts`: the next session's duration and admitted texts, with the article of the decree
they come from; a new session changes that file). `GET /tracce/:id/correzione` (two points) answers a
connected application only (a session gets 403) with `{ guida, traccia, origine, chiave }`: `guida` is
`lingo/guidaCorrezione.ts`, one versioned Italian text addressed to a model, quoting the criteria of art. 9
and the pass mark of art. 10 of the D.M. 3 settembre 2026 (the decree states no maximum total, and the code
states none; raise `versione` when the words change); `chiave` is the key as stored, empty lists when the
bank has none (every act today). The route has its own `select`, so the key is shown nowhere else.
`router.param('id')` makes an id that is not a uuid a 404 on the detail and the correction; an id with a
`%00` never reaches it from a connected application, whose path fails the delegated table's segment
pattern first (403, default deny).
