# Shared passages of court decisions (T212)

Date: 21 December 2026. Status: decided by the owner (D1–D7 and the Forum section), built (core #1013, #1016; web #286, #288, #291).

## 1. What the owner asked and decided

Guglielmo, 21 December: «Figo se nell'ambito della lettura delle sentenze l'utente potesse evidenziare la massima
o comunque l'elemento che gli è stato utile per poi condividerlo con la comunità.» After the inventory, his
answer, word for word: «Sia le proposte e poi vorrei che ci fosse anche una sezione nella pagina forum sul web.»

| # | Question | Decision |
| --- | --- | --- |
| D1 | What is shared | A short glossa: the passage, and one optional line. No title, no body required. |
| D2 | Label | A closed list: «Massima», «Principio di diritto», «Passaggio utile». |
| D3 | «Highlighted by N readers» from personal highlights | No. Only shared passages and their votes are counted. |
| D4 | Where it shows | In the decision's reader, and in the Forum as glosse. |
| D5 | Web or app | Shared from the web; the desktop app shows them read-only (G-677). |
| D6 | Learn | «Crea scheda» in the decision's reader, a separate pull request coordinated with learn-schede (t116). |
| + | Forum | A section of the web's Forum, «Passaggi delle sentenze»: the shared passages, filtered by label, court and subject, the most voted or the latest first, each linking to the decision opened on its passage. A view on the glosse, not a new container. |

## 2. What exists (core 1.86.0 + develop, web develop)

- **Personal highlights** on decisions: `highlights` with `norma_key` = the decision key, `article_id` = '',
  anchored by `(start_offset, text)` in the decision's projection (root rule 23). Private; not touched here.
- **Glosse on a decision passage**: `article_threads` with `target_kind = 'decision'`, `decision_key`,
  `passage_quote/start/prefix/suffix`, `text_hash`. Created from «Discuti con i colleghi» in `SelectionPopup`.
  The create schema already makes the title optional when a passage is quoted; the body is required (3+ chars).
- Votes (`score`, kept by a trigger), reports, moderation, validations with a threshold, the CC BY 4.0 licence
  accepted once (`forum/licence.ts`), citex on glosse, `materia`.
- **The Community feed** `GET /article-discussions/feed` already filters by `kind=decision`, `court`, `materia`,
  and sorts `recent` / `popular` / `active`. The web's Community page (`/forum/community`) lists it.
- **Withheld quotations** (G-291, spec 2026-10-05 §«Words a court withdrew»): a decision's quotation is shown to
  others only by the reader's panel, which checks it against the text it holds and fails closed. Everywhere
  without the text (the Community feed) it is withheld from everyone but its author and the admins, unless an
  admin released it (`passage_released_at`).
- The server already reads a decision and computes its projection (`assistant/entryText.ts`, `readDecision`,
  `POST /fetch_decision` on the Python API).
- **Key passages** (`utils/decisionKeyPassages.ts`): principle, operative part, decision, found by rules on the
  screen, never stored. Not reused as labels: a label is the reader's judgement, a key passage is a rule's.

## 3. Design

### 3.1 The short glossa (core)

- `POST /article-discussions` accepts, **for a decision thread with a passage only**, an empty or missing body and no
  title. The «one line» is the web composer's limit (280 characters); the server keeps the glossa's 10 000, since a
  short glossa and «Discuti» on a decision's passage are the same row. Every other thread keeps today's rules. A short glossa
  is an ordinary `article_threads` row: replies, votes, reports, moderation, licence, export and account deletion
  work unchanged.
- New column `passage_label` (text, nullable). Values `massima | principio | utile`. CHECK: not null only with
  `target_kind = 'decision'` and `passage_quote IS NOT NULL`. Settable at creation and by the author's edit (a new
  label counts as a new text: «modificata», validations withdrawn). A moderator hides a wrong one as any glossa.
- Emptied threads (`deleted_at`) already have `title = '' AND body = ''`: nothing reads an empty body as
  «deleted» except through `deleted_at` (to verify in PR 1: grep every `body === ''` / `!body`).
- The feed's view gains `passageLabel` and `passage.start`, beside the decision's label it already has; `excerpt` is
  empty for a short glossa and the row shows the quotation instead.

### 3.2 The feed for the Forum section (core)

`GET /article-discussions/feed` gains `passages=true` (decision threads with a passage, not emptied) and
`label=massima|principio|utile`. With `passages=true` the sort defaults to `popular`. No new route.

### 3.3 Showing the quotation away from the text (D7)

The Forum section holds no decision text, so under G-291 every quotation would be withheld from other readers:
the section would list blanks. The owner chose D7a (§4):

- When a passage glossa is created, the server reads the decision (`readDecision`, the same call the assistant
  makes) and checks that the projection holds `passage_quote` at `passage_start` (the reader's panel's
  rule, `locatePassage`: exact at its offset, or whitespace-only differences, context among repeats; case counts). It stores `passage_checked_at` and
  `passage_check` (`present | gone | unread`). A failed read stores `unread`; the glossa is still created.
- A nightly job re-checks the shared passages, oldest check first, a bounded number per night (decisions are
  cached by the Python API; the scrape gate's weights apply).
- `isPassageWithheld` becomes: withheld unless released by an admin, **or** the last check is `present` and is
  no older than 7 days. It still fails closed: `gone`, `unread` and stale checks are withheld, as today.
- The reader's panel keeps its own check against the text it holds; nothing changes there.

### 3.4 The decision's reader (web)

- `SelectionPopup`, on a decision: beside «Discuti con i colleghi», **«Condividi il passaggio»**. It opens a small
  composer under the words: the three labels as a segmented choice («Passaggio utile» preselected), one optional
  line, the licence notice the first time (`CommunityLicenceHost`), «Condividi». Not in the desktop app (G-677).
  The text is never changed (rule 23): the anchor is the one «Discuti» already builds.
- In the margin, a shared passage is marked as a glossa is today, with its label as the sign's name.
- The decision's discussion panel gains a «Passaggi condivisi» list: label, quotation, line, votes, author,
  ordered by votes. A row focuses its passage in the text.
- A deep link: `?glossa=<threadId>` on the decision's address opens the decision with that thread focused and
  scrolled into view (the panel's `focusedThreadId`). If the passage no longer lands, the panel says so as today.

### 3.5 The Forum section (web)

- In `/forum/community`, a second view beside the discussions: **«Passaggi delle sentenze»**
  (`/forum/community/passaggi`). Filters: label (all / the three), court (the courts the search page lists),
  subject (`materia`, when set), and «Più votati» / «Più recenti». Each row: label, quotation (two lines),
  the line if any, the decision's short citation as a link to the decision at `?glossa=<id>`, votes, replies, author.
- A withheld quotation (D7) shows «Passaggio in verifica» and still links to the decision.
- The desktop app shows the section read-only, as it shows the Community (online only).
- Phone (390 px) and dark theme as every Forum view; Pietra tokens only.

### 3.6 Learn (web, separate PR)

`SelectionPopup`'s «Crea scheda» (`onCreateCard`) is wired in the decision's reader as it is in `ArticleBody`,
with the decision as the card's anchor (T209 already accepts a card about a decision). Coordinated with
learn-schede (t116) before it starts.

## 4. D7, decided

Guglielmo, 21 December, word for word: «a». **D7. The quotation outside the reader.** Today (G-291) a decision's quotation is shown to others only where the
text is at hand; the Forum section has no text.
- **(a) chosen** — the server checks the passage against the decision's current text when it is shared and
  again every night; the quotation shows while the last check (≤ 7 days) found it, otherwise «Passaggio in
  verifica». Two more columns in the same migration.
- (b) every shared passage waits for an admin's release (today's `passage_released_at`): safe, but a queue.
- (c) the section shows no quotation, only the label, the line and the link.

## 5. Privacy

A shared passage is public content under CC BY 4.0 (the Forum's notice, §4 of the web's privacy notice already
covers glosse). No aggregate of personal highlights is built (D3), so no new words in the privacy notice are needed.

**Personal data in the decisions' text** (asked 21 December after the browser pass: the Court of Cassation's open
archive does not always obscure names). The owner, word for word: «Non è un problema che non ha senso perché sono
comunque sentenze pubbliche che si trovano su Italgiure. le finalità per cui vengono trattate in questo caso sono
esattamente le finalità per cui sono divulgate, ovvero una discussione di diritto sul diritto, quindi non vedo alcuna
criticità. Mai è onere del tribunale e della Cassazione, Suprema Corte, quando del caso oscurare. Se non lo fa lei non
vedo perché debba preoccuparmene io.» So the composer carries no notice, no box to tick and no automatic check on
the words shared. What stays: the Forum's report, and D7's check (a passage the court obscures later is no longer in
the current text, and its quotation goes back to «in verifica»).

## 6. Out of scope

Counting personal highlights; a label on article glosse; search results showing shared passages (later).
