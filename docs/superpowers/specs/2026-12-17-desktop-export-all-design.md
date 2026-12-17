# «Esporta tutto» and «Importa tutto» in the desktop app (T201)

Status: draft for the owner (17 Dec 2026). The direction is the owner's («B»: first «Esporta tutto», then «Cancella i dati
di questo computer»); the choices marked **to decide** wait for his answer.

## Why

«Cancella i dati di questo computer» proposes an export first. None today holds Work: «Esporta i miei dati»
(`/auth/export`) copies searches, dossiers, notes and bookmarks; the Excel export copies the register (practices,
proceedings, events, diary, rules), without the address book, the accounting, the tasks or a single document. A lawyer
who exports and then deletes would lose the practices' documents. The same archive moves a practice's whole Work to
another computer.

## What the archive holds

One file, `LexCraft-tutto-<date>.zip`, written where the lawyer chooses in the system's own dialog (`LEXCRAFT_PICK`
`mode=save`, the extension `zip` added to the ones `pick.ts` accepts); never a folder the app picks.

| Entry | What |
| --- | --- |
| `LEGGIMI.txt` | What is in the archive, in Italian; how to open it without LexCraft; the table from each document's name in the archive to its real name, practice and version. |
| `lexcraft-work.json` | All of Work, complete and versioned (below). It is what «Importa tutto» reads. |
| `documenti/<practice code>/<document number>-v<version>.<ext>` | Each version of each practice's document, decrypted, by the practice's code: `documenti/P-001/D-003-v2.pdf`. The atti's files (`PraticaFile`) the same way, under `documenti/<practice code>/atti/`. |
| `scadenzario.xlsx` | The register in the app's Excel format (`excel/layout.ts`, `LAYOUT_VERSION` 1): `collectWorkbookRows(tx, registerId, today, includeLog)` then `writeWorkbook(rows)`, inside the export's own read, not `exportWorkbook` (which adds the dialog). Readable with Excel or LibreOffice. The firm's workbook format is scadenzario-studio's (T199), a separate export, not part of this archive. |
| `dati-personali.json` | What «Esporta i miei dati» copies today (`/auth/export`), so that «tutto» is everything this computer holds of the lawyer. Not imported. |

Names inside a zip can be read without the password even when the contents are encrypted. So no entry name carries a
client's name or a document's title: only codes and numbers. The real names are in `LEGGIMI.txt` and the JSON, which are
encrypted.

### `lexcraft-work.json`

`{ "format": "lexcraft-work", "version": 1, "exportedAt", "appVersion", "migration": <the last local migration>,
"tables": { "<Model>": [rows…] } }`. Every row of every Work table as stored, deleted rows and `WorkChange` included (they
hold the codes already given, `codes.ts`, so that a code is never given twice after a restore), with these exceptions:

- **left out**: the keys bound to this computer (`WorkDocumentVersion.wrappedKey`, `PraticaFile.chiaveCifrata`: the
  files are in `documenti/`, each with its `sha256`), `WorkMcpConnection`/`WorkMcpEvent` (the AI applications' tokens),
  `WorkUpgrade`, `WorkActivity`, `WorkAlertState` (made again);
- **the local profile's id** is written as `"<profile>"`: on import it becomes the new computer's (`userId` of
  `WorkRegister`, `Task`, `Dossier`, `Atto`, `Annotation`, `WorkMember.userId`);
- binary columns (`WorkLetterhead`'s logo) as base64.

The tables: the register (`WorkRegister`), practices, proceedings, insolvency, events, diary, changes, rules, holidays,
lists, task templates, subjects, aliases, parties, the organisation, members, groups, entries, fee documents,
collections, quotes (`WorkQuote`, `PP-001`) and insolvencies (`WorkInsolvency`, both from migration
`20261217085449_work_firm_workbook`, with the new columns of fee documents and events), documents and their versions, document templates and their versions, the letterhead, the practices'
dossiers and their items, their tasks, atti and instructions and their files' metadata, the anchored notes of those
practices. A test lists every model of `prisma/local/schema.prisma` and fails on one that is neither exported nor named
as left out, so a table added later cannot be forgotten.

## «Importa tutto»

Impostazioni → Dati e privacy, in the app, only while Work is empty (no practice, no subject, no entry, no quote; the
catalogue's rules and the self member made at first start do not count).

1. The file chosen in the system's dialog (`LEXCRAFT_PICK mode=open`), the password asked.
2. **Preview**, read-only: the format's version, the date, the counts per kind (practices, events, documents, fee
   documents…), the documents whose `sha256` does not match (refused), what will not be imported (`dati-personali.json`).
3. **Import**, one transaction: the rows written as they are (ids kept, `"<profile>"` replaced, firm rules merged by code
   with the catalogue's), then each document re-encrypted with this computer's keys. The files are written before the
   commit, under names no row points to yet. If the transaction fails, they are removed and Work stays empty.
4. A JSON of a newer `version` than the app reads is refused with words; an older one is brought up to date by the
   adapters, one per version, each with a test.

## Encryption: what I propose (**to decide**)

The archive holds clients' data and documents in clear, so it is encrypted by default, with a password the lawyer chooses
and types twice. LexCraft never stores it. A lost password means a lost archive: the form says so before writing.

**Option 1 (proposed): a standard encrypted zip (AES-256, the WinZip «AE-2» format).**
- Opens without LexCraft with 7-Zip, Keka, WinRAR or The Unarchiver. It does not open with the system's own tool: the
  Finder's Archive Utility and Windows Explorer do not read AES zips. `LEGGIMI.txt` cannot say this, since it is inside;
  the export form says it.
- The format's key derivation is weak (PBKDF2-SHA1, 1000 rounds): a short password falls to an offline attack. The
  form therefore asks for a long one (at least 16 characters, or four words) and refuses the common ones.
- The names of the entries stay readable: no names of clients, only codes (above).
- No library in the server writes it (fflate has no encryption): about 300 lines over `node:crypto` (AES-CTR,
  HMAC-SHA1, PBKDF2), tested against archives made by 7-Zip.

**Option 2: LexCraft's own encrypted file (`.lexcraft`, scrypt + AES-256-GCM).** Stronger key derivation, and the names
encrypted too. But only LexCraft opens it, so the Excel and the documents are not «leggibili senza LexCraft».

**Option 3: a plain zip.** Opens everywhere. Every client document then sits in clear wherever the file is copied (a USB
key, a cloud folder, an email). I advise against it, at most as an explicit choice with a warning.

## Limits

- Size: written as a stream, never whole in memory; no limit but the disk. The Excel import's 20 MB limit does not apply
  to «Importa tutto», which reads the zip as a stream too.
- One export or import at a time. Work stays writable during an export: the JSON and the documents are read in one read
  transaction, so the archive is one moment.
- Not a backup schedule: it runs when the lawyer asks.

## Order of work

1. core: the export (JSON, documents, Excel, LEGGIMI, zip, encryption), `pick.ts` with `zip`, the route; the test of
   the tables' list.
2. core: the import (preview, transaction, files, adapters).
3. lexcraft-app: the shell's dialog accepts `.zip` (`pick.rs`).
4. lexcraft-web: «Esporta tutto…» and «Importa tutto…» in Impostazioni → Dati e privacy (the app); then the wipe's form
   (T201) offers «Esporta tutto» first, and its pull request is merged.
