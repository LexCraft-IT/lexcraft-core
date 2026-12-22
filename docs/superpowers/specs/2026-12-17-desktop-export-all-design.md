# «Esporta tutto» and «Importa tutto» in the desktop app (T201)

Status: built (core #995, #997, #998; web #272, #273; app #57, T207). Approved by the owner on 17-18 Dec 2026: «B» (first «Esporta tutto», then «Cancella i dati di questo computer»),
and for the encryption «zip con password, procedi» (option 1 below).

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

## Encryption (decided: a standard encrypted zip)

The archive holds clients' data and documents in clear, so it is always encrypted, with a password the lawyer chooses
and types twice. LexCraft never stores it, except where the lawyer asks (below).

- **Format**: AES-256 per entry, the WinZip «AE-2» format, so the archive opens without LexCraft with 7-Zip, Keka, WinRAR
  or The Unarchiver. It does **not** open with the Finder's Archive Utility nor with Windows Explorer, which do not read
  AES zips. No library in the server writes it (fflate has no encryption): about 300 lines over `node:crypto` (AES-CTR,
  HMAC-SHA1, PBKDF2), tested against archives that 7-Zip reads, and reading archives 7-Zip writes.
- **A long password, always.** The format's key derivation is weak (PBKDF2-SHA1, 1000 rounds), so a short password falls
  to an offline attack. The form requires at least 16 characters (or four words), refuses the most common ones, and
  proposes a phrase it generates: five Italian words from a list of at least 2048, about 55 bits, which the lawyer may take
  or replace.
- **Saved in the keychain, if the lawyer wants.** A box «Salva la password nel portachiavi di questo computer» (off): the
  shell keeps it as an item of its own (service «LexCraft — archivi esportati», account the archive's file name), which the
  lawyer sees in Keychain Access or Windows Credential Manager. «Cancella i dati di questo computer» does not remove it:
  it is the key to an archive kept elsewhere, not data of this computer. The page never reads it back; «Importa tutto» on
  the same computer offers it when the file's name matches.
- **Said plainly**, in the form before writing and in the import's dialog: «Se perdi la password, l'archivio non si può
  più aprire: nessuno, nemmeno LexCraft, può recuperarla.» and «Si apre con LexCraft, 7-Zip, Keka o WinRAR; l'Archivio di
  macOS e l'Esplora risorse di Windows non lo aprono.» `LEGGIMI.txt`, inside, cannot say the second: the form says it.
- **Names**: inside the zip only codes and numbers (above): the names of the entries can be read without the password.

Rejected: LexCraft's own encrypted file (only LexCraft opens it, so the Excel and the documents would not be readable
without it); a plain zip (every client document in clear wherever the file is copied).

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
3. lexcraft-app: the shell's dialog accepts `.zip` (`pick.rs`); the password saved in the keychain when asked.
4. lexcraft-web: «Esporta tutto…» and «Importa tutto…» in Impostazioni → Dati e privacy (the app); then the wipe's form
   (T201) offers «Esporta tutto» first, and its pull request is merged.
