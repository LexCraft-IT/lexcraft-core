# The two views of Ricerca: the community's on the web, the lawyer's in the app

Status: agreed (T164, phase C): the owners' answers of 13/12 are in §6 and the proposal follows them.

## 1. Why

The owners' guidelines (G-775, the note «Web e app: una funzione per ciascuno», 12-12) give Ricerca two views
instead of one screen twice:

- **Web, the community's view:** the text with the glosse and the discussion of the norm, ordered by votes; glosse
  are written there.
- **App, the personal view:** notes and highlights, the comparison, the articles by parts, «Aggiungi a una pratica»;
  under the norm the three glosse with most votes, read from the server, and «Vedi tutta la discussione», which opens
  the web.

The owners' answers (§6) keep the personal marks, the comparison and the parts on the web too: what differs between the
two views is the discussion (beside the text on the web, its top three in the app) and the work (the app's alone).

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
| `personalMarks` (notes and highlights on the text, their lists, the notes' peek) | full | full |
| `compare` («Confronta articoli») | read: read only | full |
| `articleParts` (the parts' switch of a split article) | read: read only | full |
| `addToDossier` («Aggiungi a…» from the reader) | full: a dossier di studio | full: a practice |
| `glosse` (already there) | full, the discussion beside the text | read: the top three |

What leaves the web is the work alone (G-775, phase B): practices, Work, «Analizza documento». A student on the web keeps
notes, highlights, the comparison and the parts.

### 3.2 Web

- The discussion panel opens with the article, ordered by votes (`popular`) by default; the order menu stays.
- The reader keeps the personal marks; the selection popup keeps «Evidenzia», «Nota», «Discuti», «Copia».
- The comparison and the parts are reading tools there: they show, they write nothing to a practice.
- «Aggiungi a…» adds to a dossier di studio (the store gives the web that kind alone, phase B).
- The anchors contract (root rule 23) is untouched.

### 3.3 App

- The reader keeps everything it has, minus the discussion panel, which becomes a short block under the article:
  the three glosse with most votes (one read of `/api/article-discussions?sort=popular`, the first three), their
  author and votes, read only.
- «Vedi tutta la discussione» opens the norm's discussion **in the system browser**, through a command of the desktop
  app's shell that opens **any page of the LexCraft web** by its path (Guglielmo 13/12: «qualunque pagina di
  app.lexcraft.it»): the shell joins the path to its own online origin and refuses anything that would leave it (an
  absolute address, a scheme, `//`, a backslash); the page never learns the origin. The same command serves Learn's
  «Apri nel browser» (G-776) and every `ONLINE_SECTION_NOTES` line, which can then carry a link.

### 3.4 Later, a piece of its own: a study dossier tied to practices

Guglielmo, 13/12: «con un modo per legarlo con pseudonimi alle pratiche e trasferire le fonti e le note, ma solo da web
all'app». Not built with this phase. Its shape, to be designed with its own spec:

- A dossier di studio on the web may be **tied to a practice in the app** by a pseudonym the app makes (PseudoCraft):
  the web holds only the pseudonym, never the client's name or the practice's code.
- The tie lets the app **pull** the study dossier's sources and notes into the practice: the flow goes from the web to
  the app only. Nothing of a practice ever goes up to the web this way.
- It meets the import from the web to the app (T159) and must not open a second sync between them (the note of 12-12:
  «non serve una sincronizzazione tra web e app»).

## 4. Order of work

1. lexcraft-app: the shell's «open on the web» command (a path of the LexCraft web in, the system browser out, the
   origin's constraint), and its local-server route for the page.
2. lexcraft-web: the table's rows; the web's reader with the discussion beside the text, by votes; comparison and
   parts read only; the app's top-three block with «Vedi tutta la discussione».
3. lexcraft-web: «Apri nel browser» in Learn's and the online sections' notes, once 1 is there.
4. Later (§3.4): the study dossier tied to practices by pseudonym, with its own spec.

## 5. Risks

- Rule 23: hiding the marks must not change a character of the rendered text; `articleRender.test.ts` stays the guard.
- Keeping the comparison and the parts read only on the web must not leave a way to write into a practice: the web
  has none (phase B), and the tests say so.
- The popular order needs votes: with few glosse the web's first screen is a short or empty list; its empty state
  invites to write the first glossa.
- The app's top three are a read of the online server: offline, the block says so in one line, as today's note does.

## 6. The owners' answers (Guglielmo, 13/12, through Alfred)

1. Notes and highlights on the web **stay**, for students too; only the pieces of work leave.
2. «Aggiungi a…» on the web **stays, towards the dossier di studio**, «con un modo per legarlo con pseudonimi alle
   pratiche e trasferire le fonti e le note, ma solo da web all'app» (§3.4, later).
3. The comparison and the parts on the web **stay, read only**.
4. The shell's command that opens a page of the web (asked as «apri sul web»; on screen «Apri nel browser» and
   «Vedi tutta la discussione»): **any page of app.lexcraft.it**, not a closed list; the origin's constraint stays.
