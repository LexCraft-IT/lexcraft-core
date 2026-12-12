# The two views of Ricerca: the community's on the web, the lawyer's in the app

Status: proposal (T164, phase C). Nothing is built from it before the owners answer §6.

## 1. Why

The owners' guidelines (G-775, the note «Web e app: una funzione per ciascuno», 12-12) give Ricerca two views
instead of one screen twice:

- **Web, the community's view:** the text with the glosse and the discussion of the norm, ordered by votes; glosse
  are written there.
- **App, the personal view:** notes and highlights, the comparison, the articles by parts, «Aggiungi a una pratica»;
  under the norm the three glosse with most votes, read from the server, and «Vedi tutta la discussione», which opens
  the web.

Phases A and B (lexcraft-web #151, #153) made one table, `app/src/config/surfaces.ts`, the place that says where each
function lives. This phase adds the reader's functions to it and has the reader read them.

## 2. What exists

- The reader (`ArticleTabContent`, `ArticleBody`, `SelectionPopup`, `ReadingToolbar`, `NotesHighlightsButtons`,
  `HighlighterButton`) draws notes, highlights, the comparison, the parts and the discussion on both surfaces.
- `ArticleDiscussionPanel` lists an article's discussions; its order is `recent` by default, with `active` and
  `popular` offered. In the app it reads only (`useInDesktopApp`), through the desktop token's `community:read`
  (`DESKTOP_COMMUNITY_READ`: an article's discussions, its passages', one discussion, the feed).
- The app's local server never tells the page the online address (desktop sources token design, the redirect rules),
  and an outside link would open inside the app's window: the app's pages say «… si legge sul web di LexCraft» without
  a link (`ONLINE_SECTION_NOTES`).

## 3. Proposal

### 3.1 The table

New rows in `config/surfaces.ts`, read by the reader's components through `useShownHere` / `useFeaturePresence`:

| Row | Web | App |
|---|---|---|
| `personalMarks` (notes and highlights on the text, their lists, the notes' peek) | absent | full |
| `compare` («Confronta articoli») | absent | full |
| `articleParts` (the parts' switch of a split article) | absent | full |
| `addToDossier` («Aggiungi a…» from the reader) | full: a dossier di studio | full: a practice |
| `glosse` (already there) | full, the reader's main column | read: the top three |

### 3.2 Web

- The discussion panel opens with the article, ordered by votes (`popular`) by default; the order menu stays.
- The selection popup offers «Discuti» (a glossa on the passage) and «Copia»; no highlight or note.
- Nothing stored is removed: notes and highlights already saved stay on the server, unseen on the web. The anchors
  contract (root rule 23) is untouched: the text is rendered as today, with no marks.

### 3.3 App

- The reader keeps everything it has, minus the discussion panel, which becomes a short block under the article:
  the three glosse with most votes (one read of `/api/article-discussions?sort=popular`, the first three), their
  author and votes, read only.
- «Vedi tutta la discussione» opens the norm's discussion **in the system browser**. That needs one new thing in the
  desktop app: a command of the shell that opens a LexCraft web page by its path (the shell knows the online origin;
  the page never does). The same command serves Learn's «Apri nel browser» (G-776: Learn on the web, the app opens the
  browser) and every `ONLINE_SECTION_NOTES` line, which could then carry a link.

## 4. Order of work

1. lexcraft-app: the shell's «open on the web» command (path in, system browser out; paths allowed by a list), and its
   local-server route for the page.
2. lexcraft-web: the table's rows and the reader reading them (web view, then app view), with the top-three block.
3. lexcraft-web: «Apri nel browser» in Learn's and the online sections' notes, once 1 is there.

Each a pull request, «base da rifinire (Luca)».

## 5. Risks

- Rule 23: hiding the marks must not change a character of the rendered text; `articleRender.test.ts` stays the guard.
- The popular order needs votes: with few glosse the web's first screen is a short or empty list; its empty state
  invites to write the first glossa.
- The app's top three are a read of the online server: offline, the block says so in one line, as today's note does.

## 6. Questions for the owners

1. On the web, notes and highlights disappear from the reader (the note's table). Students on the web then have no
   personal marks at all: is that the intent, or do the study dossiers (Learn) keep them?
2. On the web, «Aggiungi a…» from the reader adds to a dossier di studio: keep it, or only in Learn's pages?
3. The comparison and the parts on the web: off as the table says, or kept as plain reading tools (they write nothing)?
4. The shell's «open on the web» command (§3.3): agreed, with the allowed paths listed in the app?
