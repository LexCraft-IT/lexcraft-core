# Work: the practice folder and its read-back

## The folder: where, when, which files

The practice folder (spec §8, G-629; `src/work/folder/`), written by the app and read back (see «The read-back» below). On only when the shell passes `LEXCRAFT_FOLDER_DIR`
(absolute, chosen with its native dialog like `LEXCRAFT_DATA_DIR`; `folderRootProblem` in `main.ts` refuses the
filesystem root and anything that holds or sits in the data folder, `tests/local/folderRoot.test.ts`). `LEXCRAFT_FOLDER_NAMES=codes` names the practices' folders by code alone (default:
code and short title): an environment flag, because the app keeps no settings table yet. `job.ts` writes at start-up and,
debounced, after each Work write (`notifier.ts`), reached from `main.ts` through `localFolderJob()` in `src/local/work.ts`
(loosely typed `require`, never an import); a failure is logged by error code only and never fails a Work write.
`GET /api/work/folder` (state) and `POST /api/work/folder/rewrite`; no route takes a path (spec §5.8).
`model.ts` is the plain data, `load.ts` reads it from the database (the only file here that does), `layout.ts` is a pure
function from the model to the list of files (paths, names, keys), `keys.ts` the one table of front matter keys the files
and the JSON Schemas of `_lexcraft/schema/` are both made from, `guide.ts` the text of `AGENTS.md`, `names.ts` the
sanitising of every name that becomes a path (`safeName`) and the lock (`resolveInside`), `frontMatter.ts` the flat YAML
(the `yaml` package, core schema, no custom tags; keys are Italian labels, computed ones `calcolato_*`, links wikilinks),
`writer.ts` the atomic write.

### What the writer may touch

The writer touches only a file whose text changed, never writes over an editable file
changed or removed outside (`heldBack`; a rewrite on request brings back the removed ones), keeps a practice's folder and
a note's or source's name once written but only a name of the style in force (`pinsFrom`: with `codes` no title is ever
carried over, and when the style changes the files nobody touched are moved to their new names), and takes the names from
one table passed to `layoutFolder`, so files and wikilinks agree (a pinned name is never given to another item, in any
case). It never reads, changes or replaces through a link at the file itself (`ELINK`) and checks the real path of the
deepest existing folder before every `mkdir` (`EOUTSIDE`). `Fonti/` is the stored `article_text` byte for byte, `0o444`;
one changed outside is put back and its copy kept in `_lexcraft/fonti-modificate/` (an update of the stored text keeps no
copy: rule 23). A file of the app's own that was in a chosen folder before it (a vault's README) is copied to
`_lexcraft/preesistenti/` first. The job also runs every 60 s, so a write that does not go through `/api/work` (a task, a
dossier entry, an anchored note, the MCP server) reaches the folder within a minute. `WorkFolderFile` (local only) is the base the read-back
compares with: path, content and fingerprint are personal and never mirrored.

### What the files carry; safe reading and replacing

The files carry members and parties,
never the old texts: `responsabile` and `collaboratore` (and an event's or a task's `responsabile`) are a member's
name, the parties of a practice and of a proceeding are `calcolato_parti` («Cliente: name», read-only: parties
change in the app only), and the task that IS an event (`Task.isEventTask`) is the event's file, never a task's.
`AGENTS.md` and `README.md` say what the read-back (below) reads and applies. A trouble that stays the same (a failure, the same error codes) is told once
in the log and as an event, not once a pass. Before a file is read or replaced its folder is checked to be the root's
once links are resolved (`assertParentInside`), and an editable file is replaced only if its size and last change are
still those read (spec §5.7). `folderRootProblem` compares real paths, case-folded on Windows and macOS. Every file of the folder is read through `safeRead.ts`'s
`readRegular`: no link, no hard link, no FIFO or device, at most a bound read from the open handle (`ETOOBIG`). With
`codes`, a source that has no citation (its name would be the title the lawyer typed) is `fonte-<id>`.
The job starts after the one-time steps' gate, as the alert job does. Each pass that writes, puts back or fails is a
typed event `folder_written` of `src/work/activity.ts` (below). The pure tests are
`tests/work/folderLayout.test.ts` and `tests/work/folderMerge.test.ts`; the ones that write are `tests/work/folderWrite.test.ts`.

### Same document in other words; `force`

The writer also never rewrites an editable file that says what the plan says in other words (`sameDocument`: quoting, key order,
line ends, Obsidian's own keys), carries `tags`, `aliases` and `cssclasses` over a rewrite, writes no second file for an identity
whose record sits at another path where a file still is, and, for a path the lawyer settled for the app (`force`), writes the plan
over whatever is there after keeping that in `_lexcraft/versioni-sostituite/`.

## What is in the trash leaves the practices

**What is in the trash leaves the practices** (G-727, `writer.ts`): the file of a practice, proceeding, event, task, note or
source the plan has no more is renamed, never rewritten, to `_lexcraft/rimossi/<the path it had>` (`setAside`;
`copia-<n>/` before the path when that name is taken), before the pass writes anything. Its `WorkFolderFile` row follows
with its base, so an edit made by hand survives; the read-back does not read it there nor call it deleted. When the
identity is live again `moveRecorded` moves the file to its place, edited or not, and a second pass at once reads the
edit (applied, or a conflict). A file the app did not write stays where it is, and so does its practice's folder; an
empty one goes. Nothing empties `rimossi/`: it is the lawyer's to delete, and plain text like the rest of the folder.

## The read-back

**The read-back** (spec §8.2, §8.4, §8.5; `readback.ts`, `merge.ts`, `resolve.ts`, `review.ts`; PR 6). Every run of the folder job
first scans, then applies, then writes, all under one lock with the answers to it. **Identity is the code in the file, not its
path**: `codice` (practice, proceeding, event), `id` (task, note), `tipo` + `pratica` (diary, documents); a file moved or renamed,
or a practice folder renamed as a whole, keeps its record (the record follows the new path and the writer puts the file back in
its place); when the file at the recorded path is still there it is the file and only a second file with its code is refused (a copy); when it is gone and two or more files claim the code, all are refused and no deletion is proposed while a file stands for it; on macOS and Windows paths compare without regard to case, so a rename that changes only the case is no move. Front matter goes through `frontMatter.parseDocument` (YAML core
schema, no tags, no aliases, no merge keys, 256 KiB, flat) and `keys.ts`; a file over 1 MiB is not read.

### Three-way comparison, applied through the services

**Three-way** (`merge.ts`):
base = the text of `WorkFolderFile`, file = disk, ours = what the plan says now; a field changed only in the file is applied, one
changed on both sides differently is a conflict, applied nowhere (the rest of the file is applied); a key missing from the file is
no change, an empty value clears. **Applied through the services** (`updatePractice`, `updateProceeding`, `updateEvent` with the
version read with the model, so a row that moved meanwhile is a `version_conflict` and waits for the next run; `renamePractice`
for `titolo`; `updateTask`, `completeTask`, `reopenTask`; `service/notes.ts`; `createDiaryEntry`; `createEvent`), inside
`withChangeSource('folder', …)`, so the `WorkChange` rows carry source `folder`. A file with nothing left to settle becomes the base
(its text and fingerprint), after which the writer rewrites it from the database; one with a conflict or an invalid reason is left
byte for byte as it is. `calcolato_*` and every other key the app owns are never applied: the edit is reported (`ignored`) and the
file rewritten. **Invalid** (broken or tagged YAML, unknown key, wrong type, value outside a closed list, impossible date, a changed
code, a refusal of a service) is listed with an Italian reason that names keys, never values.

### The diary, deleted files, new files

**The diary is append-only**: a new
entry (`## AAAA-MM-GG · nota|esito`, no id comment) is created; a changed or removed earlier entry is a conflict and nothing of the
file is applied, and only the app's version can be kept. An entry with no id that the base already holds was created when that base was accepted, and is not new again (a multiset by `entryKey`); a line of an entry's text that looks like a heading is written with a backslash before it and read without (`escapeDiaryText`), so the text round-trips whatever it holds. A write with no `version` (a task, a note, the dossier's name for `titolo`) is checked inside the service's own transaction against what the scan read, and refused as a `version_conflict` if it changed (`TaskExpectation` for tasks). **A deleted file deletes nothing**: it is a proposal (`deletions`), answered
`trash` (the services' trash, 30 days) or `keep` (the file comes back); the diary and `Documenti.md` (never read, but a deletion is told) only `keep`. **New files**: an
event in `Eventi/` without `codice` (needs `procedimento`, `tipo`, `titolo`, `data`; it takes the next code and its file is renamed),
a note in `Note/` (any name, front matter optional, an empty file waits); a new task, a new anchored note or an unknown code is invalid.

### Anchored notes

**Anchored notes** (owner, 2 December, option b): an `Annotation` has no dossier, only an article's key, so a note is **one file
in the common `Note ancorate/` folder beside `Pratiche/`** (`layout.ts` `anchoredFiles`; identity `id`; named by the article's
citation, `A-<short id>` with `codes`, pinned like the other names), and the file of **each practice that holds the article links
to it** in its «Note ancorate» block. Its body is the note's text and is read back through `service/anchoredNotes.ts` (the
annotation route's own write: only `content`); `passaggio`, `fonte` and `calcolato_pratiche` are the app's and an edit is ignored
and reported; the anchor (`textContext`, `position`, the key) is never written from a file (rule 23, tested). A deleted file is a
proposal answered only `keep` (no trash holds annotations: a note is deleted from the app, where its anchor is). The per-practice
copies an earlier layout wrote are removed by the writer when untouched; an edited one stays, and is listed as invalid.

### What is not read back; answers by id

**Not read
back:** `Fonti/` (rule 23: restored by the writer), `Scadenzario/`, the guides, `_lexcraft/`, `Documenti.md`. Nothing is read through a link (`Pratiche/` or a folder
in a path that leads outside the root is not read). **Answers by id** (`router.ts`; no path anywhere): `GET /folder/review`,
`POST /folder/conflicts/:id/resolve {keep: database|file}`, `POST /folder/invalid/:id/restore`, `POST /folder/deletions/:id/resolve
{action: trash|keep}`; an id is a hash of the finding's kind, path and text, so it names nothing once the file changes (404), and each
answer takes a fresh scan under the lock. `_lexcraft/conflitti.md` lists the same (paths and field labels, never a value). Tests:
`tests/work/folderRead.test.ts` (local file only) and `tests/work/folderMerge.test.ts` (pure).

### Members and parties

**Members and parties**: a
`responsabile` or `collaboratore` (and an event's or a task's `responsabile`, a new diary entry's `*author*` line) is read
as the name of a member not in the trash (`memberOf`: the same name ignoring case, or the short name); none, two, or one
who left makes the file invalid with a reason that names the key, never the name, and no member is ever made from a
file. A task's member is given through `updateImpegno`. The parties (`calcolato_parti`) are never read back, and the
old keys (`cliente`, `controparte`, `avvocato_controparte`, `pec_avvocato_controparte`, `giudice`) are unknown keys.

### Typed events

**Typed events**: `folder_read` (counts by kind of file applied, created, moved, refused, the lists' sizes; recorded
when something was done or the lists changed, so a waiting conflict is one event) and `folder_settled` (the finding's
kind, the choice, the kind of file).

### Bounds

**Bounds** (the attack review): every file is read through `readRegular` (no link, no hard link, no FIFO, 1 MiB from the
open handle); a pass reads at most `PASS_LIMITS.bytes` (64 MiB: the recorded files first, then the others in the walk's
order; a folder larger than that has its last files unread pass after pass, which `folder_read` says as
`budgetExhausted`) and creates at most `PASS_LIMITS.creations` (100) events and notes, the rest on the next passes; a
pass that ran out proposes no deletion; a file elsewhere in a practice's folder is read by its head (its front
matter) and whole only when it names one of the app's own; a front matter has at most 1,000
lines; the app's blocks are cut by `indexOf`, bodies trimmed by `trimEnd` (both were quadratic as regular
expressions). A text a service refused is not sent again while it stays the same (`Refusals`); a diary file's new
entries are one transaction (`createDiaryEntries`); an answer applies or removes a file only if it still holds the
text the lawyer answered about, in a folder inside the root; a file name's control characters never leave its code
span in `conflitti.md`.

### Not atomic across services

**Not atomic across services**: a file whose fields go to several services (a task's member, fields and completion;
a practice's fields and its name) is applied one service after the other; a refusal of a later one leaves the
earlier ones written and the file listed as invalid (its «restore» rewrites it from the database). A task's member
is written first, checked in the impegno's transaction against the member the plan was written with, by id. A
member named by short name or in other letters is the same member, not a change nor a conflict.
