# What an article answer says: request, validity, versions, notes, commi, errors (`services/visualex`)

## Reading the validity of a page

- `normattiva_validity.py` — what a Normattiva article page says about its own
  validity: the window ("Testo in vigore dal … al …"), the version number, the
  act's last update, and a state (`current`, `historical`, `not_yet`,
  `abrogated`; `historical` means the window ended before today in Rome, a
  window ending today or later is `current` with its `valid_to` kept). Read
  from the raw page the scraper already keeps in its persistent cache (the key
  is the URN `get_document` returns), so it costs no request and never
  touches `article_text` (root rule 23). A repealed article keeps its update notes
  and their markers on the page and they are not its text (art. 183-bis c.p.c.),
  so `abrogated` does not require an empty body; a whole-article or whole-act notice
  ("ARTICOLO ABROGATO", "PROVVEDIMENTO ABROGATO") is recognised by its words in any
  `ins-akn`, not by the `art_abrogato-akn` class (the class only matters to the structural
  fallback). Best effort: a page it cannot read yields no `validity` key at all, never a
  guess. It also holds the request guard `reject_future_version_date`, and
  `is_historical_request`, which guarded the Brocardi calls and has no caller since
  they stopped (D-078).

## The models

- `norma.py` — core models `Norma` / `NormaVisitata` (both with
  `to_dict()`/`from_dict()`; `NormaVisitata` implements hash/equality and is
  the primary container across the API)

## The routes

- `/fetch_norma_data` — build norm structure from params
- `/fetch_article_text` — fetch article text (array response)
- `/stream_article_text` — stream results as NDJSON, one object per line; with `"end_line": true`
  in the body, every stream the server ends itself closes with `{"kind": "end", "sent": N,
  "total": M}` (after a `time_budget` line too), so a body that stops without it was cut on the way
  (G-488). Only on request: the search panel as it is and the archive read every line as an article
- `/fetch_brocardi_info` — 410 Gone: Brocardi is no longer a source (D-078)
- `/fetch_all_data` — article text and `norma_data` (and `validity`) in one call

## Update notes

The update notes ride next to `article_text` in the three handlers that serve an article (`/stream_article_text`,
`/fetch_article_text`, `/fetch_all_data`), for a Normattiva article
(`_page_extras_for`; an EU act has none of the keys; it has `eu_dates` instead, `docs/api/eu-acts.md`): `note_aggiornamento` (the list, `[]` when the page has none,
null when the page cannot be read or the text is the AKN export's, which opens with «### » and holds its notes),
`note_non_lette` (true when some note, or the page, could not be read: «note di aggiornamento non lette: verificare
su Normattiva») and `note_nel_testo` (true when `article_text` already holds them: the codes, the AKN export). They
are read from the served page, today's when a later version was set aside.

## Constitutional illegitimacy

From those notes, `illegittimita_costituzionale` (F2, 13/12; absent when no note declares anything):
`{intero, pronunce: [{nota, tipo, numero, anno, commi, parziale, diretta}]}`
(`normattiva_unconstitutional.py`). Normattiva serves an article the Court struck down as «in vigore»
(art. 559 c.p.). The reading is cautious, because a false `intero` tells a lawyer that a rule in force is
dead: a judgment on another provision (the law that amended the article) is `diretta: false` and in part;
`intero` only for a direct declaration with no paragraph and no words («nella parte in cui», «nel testo…»),
or when the paragraphs struck are exactly those counted in the text. Its failure costs nothing else.

## Where each comma begins

Also read from outside the page's text, `commi` (rifinitura R2, G-809; `comma_starts.py`; contract `conventions/contract/article-fields.json`):
`[{numero, inizio, inizio_proiezione, testo}]`, where each comma begins in `article_text`, in UTF-16 units and in
the anchors' projection (every `\n` removed), with the served characters found there. Each opening the act's AKN
index keeps is aligned, in order and at the start of a line, on `article_text`; the AKN text is never served
(rule 23). All or nothing: one comma that does not align, or a line printing a comma's number that is not a start,
and the field is absent, because a wrong comma number ends up in a citation. Only the text in force from the HTML
page, never a part, a dated or original version or an EU act; the index is read only if kept (`cached_act_index`),
a cold one is fetched apart (`warm_act_index`) and the next read carries the field. `numero` is the number the line
prints, the position when the article prints none, null for an unprinted comma among printed ones.

## An article not in the act

A refusal of one article that is not in the act (`code: article_not_in_act`, 404) carries beside `error` and
`code`, when the act's tree could be read, `last_article` (the last of the part looked in, «840-sexiesdecies») and
`nearest_article` (for an article with a Latin ordinal, its own number with no ordinal, else the same number with
the closest ordinal, T203; otherwise only an article a single slip away: a key pressed twice, two swapped, one
dropped, added or changed; `tools/article_hints.py`, collaudo C1). The tree is the one the existence check has just read.

## Parts and partial text

Beside `article_text` too, for an article Normattiva splits into parts (G-387), `parti` (`[{progressivo, commi_dal, commi_al, url}]`
ordered by `progressivo`, `[]` for an article listed whole, null when the page has no tree, cannot be read (a
dated request's page after a restart: no notice then, unlike the notes) or the text is the AKN export's, which holds
the whole article) and `testo_parziale` (true when the text is one part: the first, the one the
article's URN serves, or the part asked, whose `norma_data.parte` names it). A client says so: «testo
parziale: commi 1-100 di 1364 (diviso in 14 parti)», or «commi 701-800 di 1364» for part 8
(`normattiva_parts.partial_notice`). The page is read once for both (`_page_extras_for`), and one reader's failure
leaves the other's answer.

`testo_mancante` says that the text lacks words the page prints as the article: `"testo"` (a comma, or part of
one; `testo_parziale` is then true, with `parti` `[]`) or `"rubrica"` (the rubrica alone; `testo_parziale` stays as
it was). Absent when the text is whole or the page cannot be read. `normattiva_completeness.missing_text` reads the
raw `div.bodyTesto` a second time, with no knowledge of its layout, and looks for each run of text in the served
one; the act's preamble, its closing, the editorial notes and the update notes are not the article. The answer is about the page: a text kept in
memory from an older page differs from it and lacks nothing. Measured on
23 December 2026 on the 6,353 articles of the five codes and the Constitution: 16 «testo», 74 «rubrica», all in the
c.p.p. but one, and no comma of the AKN exports missing from a text it calls whole. A client says so and links the source.

## Validity

`validity` rides next to `article_text` in `/stream_article_text`,
`/fetch_article_text` and `/fetch_all_data` (Normattiva only; absent when the page
cannot be read): `{state, valid_from, valid_to, version_number, act_updated,
request_in_window}`, dates in ISO form. It is the source's own statement of which
version came back; `norma_data.data_versione` is only the date the caller sent (except for
`upcoming: true`, «Which version is served», where it is the later text's first day). A
`version_date` after today (Europe/Rome) is a 400 — Normattiva would answer with the
current text and say nothing — and so is one that cannot be read as a date, and one with
`version: "originale"` (a date asks for the text in force that day, G-353; mcp-legal-it refuses the pair too).

## Which version is served

A date always asks for the text in force on that day, with or without «vigente» (owner,
G-353; a request pairing it with «originale» is refused, and inside the API the date
still wins: `append_version_info` writes `!vig=<day>`, and the AKN
fallback reads the export at that day, never the original from today's). A request
with no date is the text in force: Normattiva answers it with its latest version, also
one not in force yet (art. 3 d.P.R. 131/1986 on 21 October 2026: repealed from 1
January 2027). When the page's window starts after today (`starts_after_today`), the
handlers read the article at today (`!vig=<today>`) and serve that text, its `url` and
its `validity`, with the later version in `upcoming` (owner, G-355;
`NormaController._document_in_force`): `{change: "abrogated" | "amended" | "inserted",
valid_from, version_number}`, absent otherwise, with `versions_between: n` when the version
numbers show `n` other versions not in force yet before it: Normattiva's undated page is the
latest version and a date after today answers today's text, so those cannot be read, and a
request for a day they cover says so («Non so dire quale versione … sia in vigore il …»). `norma_data` stays the request's (no
date), so the key notes and highlights are stored under does not move. When nothing is
in force today (today's page is `not_yet`: an article inserted from a later day) the
later text is served as before, with `upcoming.change` `"inserted"` and `not_in_force:
true` (G-358): it is the text that will come into force, so the request's key stays. The
first page stands as before, its `validity` saying when it starts, when today's cannot
be read or itself starts after today. The later text of an article can be asked for
explicitly with `upcoming: true` (G-357; alone, or with a `version_date` after today, which
is otherwise a 400): the undated page, always with `not_in_force: true`, `upcoming`
describing it (`change` `null` when today's page cannot be read, since an amendment then
cannot be told from an insertion), its `validity` with `request_in_window: true`, and
`norma_data` dated to the day it comes into force (`versione: "vigente"`, `data_versione:
valid_from`; `norma_data.urn` stays the undated page's, as `url`), so it reads as a text at
a day, never as the text in force. None published, none in force on the day named, or a
page that cannot be read is the article's error, in a 200 like any other («Nessuna
versione non ancora in vigore …», «… entra in vigore il …», «Non riesco a leggere la
vigenza …»). `upcoming` with «originale», or with a day up to today, is a 400. A web that
reopens a saved text dated after today must send `upcoming: true` with it, and must not
cache the answer under the key of an undated request. The text comes from
the scraper's memory and the page from the persistent cache, which can expire first after a restart: for an undated request whose
page has left the cache it is read once more, so a later version is never served
unrecognised (and a watched norm does not flip between two texts).

## Errors

`app.py` maps failures through `_error_response`, so the status carries
meaning: `ValidationError` → 400 (missing `act_type`/`article`, malformed article
input), `ResourceNotFoundError` → 404 (the article is not in the act; a request whose ranges
find no article in the act's index and that names nothing else), `RateLimitExceededError` → 429, `IndexUnavailableError` → 503 (a
range, or a whole act, whose index `get_tree` could not read answers
«Non riesco a leggere ora l'indice di quest'atto, quindi non posso aprire gli artt. 1-5: …»;
`parse_article_input` returns its error dict with a `kind`, turned into the exception by
`article_input_error`), everything else 500, except `/fetch_decision`,
whose handler answers every failure with `esito` and never with the exception's text.
The body is `{"error": <message>, "code": <code>}` (T172): each class of `exceptions.py` names its code —
`bad_request`, `not_found`, `rate_limited`, `index_unavailable`, `wrong_article` (503: Normattiva answered another
article's page, which is never served, `normattiva-pages.md`), and `article_not_in_act`
(`ArticleNotInActError`, a `ResourceNotFoundError`: no asked article is in the act or in the part named) —
and an exception of no `VisuaLexError` class is `internal_error`. The web words its notice from the code (what
happened, why, what to do), never from the status alone; the message stays as it was, which the server's
`resolveReference.ts` reads («non presente»).
What the handler does not write is not its own, on that route too: the per-IP rate
limit's 429 `{"error": …}`, the login gate's 401/429 through the ingress, and the
framework's own 405, 408 and 413 pages.

## The request

```json
{
  "act_type": "codice civile",
  "date": "1990-08-07",         // optional
  "act_number": "241",           // optional
  "article": "2043",             // required: single, list "1,2", or range "3-5"
  "version": "vigente",          // optional: "vigente" | "originale"
  "version_date": "2024-01-15",  // optional
  "annex": "A",                  // optional (allegato)
  "celex_consolidated": "02002L0058-20091219"  // optional, EU acts only: serve this consolidated version
}
```

Request fields are `act_type/act_number/date`; the `norma_data` in responses uses
`tipo_atto/numero_atto/data`. The mismatch is real — map, don't assume.

## The window a page states (gotcha 31)

31. **The window a page states is the only statement of which version came back.**
    `NormaVisitata.data_versione` is the date the caller *sent*, echoed (a request for the
    later text, `upcoming: true`, answers its first day instead). Normattiva
    answers a date after today with the current text and no sign (hence
    `reject_future_version_date`), and a date before an article existed with a page
    whose text reads "NON ANCORA ESISTENTE O VIGENTE". Read the window from the page
    (`normattiva_validity.py`), never from the request, and say nothing when the page
    cannot be read. A closed window is `historical` only when its last day is before
    today (Europe/Rome): a window ending today or later is the text in force, `current`
    with `valid_to` as stated, and `request_in_window` still judges the request against it.
    A repealed article keeps its update notes and their markers on the page and they are
    not its text (art. 183-bis c.p.c.): `abrogated` does not require an empty body. The
    whole-article and whole-act notices ("ARTICOLO ABROGATO", "PROVVEDIMENTO ABROGATO") are
    recognised by their words in any `ins-akn`: the portal does not always give them the
    `art_abrogato-akn` class (art. 155-ter c.c., every article of a repealed act).
    The window says which text was in force, not which discipline
    governs a fact: transitional provisions and retroactive rules are not on the page.
    `version` is read stripped and lower-cased wherever it is read
    (`is_historical_request`, `append_version_info`): a spelling read as a past
    text must also build the URN of the past text, or the text in force goes out
    labelled as a past one.
    `tests/test_normattiva_validity_live.py` (`-m live`) re-checks the extraction
    against the portal.
