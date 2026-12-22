# Work: «Esporta tutto» and «Importa tutto»

## The encrypted zip (`aesZip.ts`)

The encrypted zip of «Esporta tutto» (`docs/superpowers/specs/2026-12-17-desktop-export-all-design.md`, «Encryption»;
`src/work/archive/aesZip.ts`, over `node:crypto` and `node:zlib`, since fflate does not encrypt): WinZip's AES format,
every entry AES-256 AE-2 (PBKDF2-SHA1 1,000 rounds, AES-CTR with a little-endian counter from 1, HMAC-SHA1 cut to
10 bytes), so 7-Zip, Keka, WinRAR and libarchive open it and the Finder's Archive Utility does not. The writer streams
each entry into a new file it creates exclusively (mode 600, never through a link) and writes its sizes back into its
header, and removes the file at `abort()`; the caller writes under a temporary name and renames; an entry past 4 GB is refused, an archive past 4 GB or 65,535 entries gets the Zip64
records. The reader takes AE-1 and AE-2, AES-128 to 256 and entries in clear, refuses ZIP's old cipher, checks the
password on the verifier, and streams an entry from its offset, throwing `ZipIntegrityError` at the end when the MAC,
the CRC (AE-1) or the size fail, so what it gives is written somewhere that can be thrown away. `strict` (the import)
refuses at `open` an entry in clear, a name given twice and an unsafe one: no MAC protects an entry in clear. A writer
whose entry failed half-way can only be aborted. Names are never encrypted: they carry codes and numbers only.
`tests/work/aesZip.test.ts` reads archives 7-Zip, bsdtar and pyzipper wrote, and holds the writer to archives the three
opened (`tests/work/fixtures/aesZip/README.md`).

## «Esporta tutto»

«Esporta tutto» (the same spec; plan `docs/superpowers/plans/2026-12-18-desktop-export-all.md`; `src/work/archive/`,
`GET /api/work/archive`, `POST /archive/password`, `POST /archive/export`). `tables.ts` names every model of the local
schema as exported or left out with a reason, and for an exported one the columns never written (the keys bound to this
computer), the links written as null (to a table not in the archive) and the links to a user (the profile as
`"<profile>"`, another user as null); `tests/work/archiveTables.test.ts` holds both lists to the schema, so a new table
is decided in the change that adds it. `rows.ts` (pure, so the server job tests it) makes a row and the files' list
as the archive holds them; `collect.ts` reads every row in one transaction (the Work tables whole; of the
others, the practices' dossiers, their items, snapshots, atti, instructions and files' metadata, the tasks of those
dossiers and of events with their subtasks (one moved to a study dossier comes back in the general list), the notes and
highlights on their sources, their assistant's note versions, the trash entries of those dossiers), then `export.ts` reads the
files after it, one at a time, each checked against its `sha256` (a version is written once, so it is the same moment);
a file that does not read refuses the whole export. Entries are named by codes and numbers only
(`documenti/P-001/D-001-v1.pdf`, `documenti/P-001/atti/F-001-v1.pdf`; an extension only if it is a known type, else
`bin`, since «Procura Avv.Bianchi» ends in a name); `lexcraft-work.json` indexes each file by its row's id (`files`);
the real names are in the encrypted
`LEGGIMI.txt` (`leggimi.ts`). The password is checked before the dialog (`passwords.ts`: 16 characters or four words,
not known, not one run repeated; the phrase is five of BIP-39's 2,048 Italian words, `wordsIt.ts`, MIT), never stored
or logged, and handed to the shell's keychain only when asked (`LEXCRAFT_ARCHIVE_PASSWORD`, `src/local/main.ts`). The
archive is written beside the target under a temporary name and put in place by `excel/file.ts`'s `placeFile`. One at a
time; the typed event `archive_exported` holds counts only. `dati-personali.json` is `accountExportData` of
`controllers/authController.ts`, what `GET /api/auth/export` answers.

## «Importa tutto»

«Importa tutto» (the same spec, «Importa tutto»; `src/work/archive/import.ts`, `format.ts`; `POST /api/work/archive/import/preview`
with the password or `useSaved` (the one the shell's keychain sends with the path, ` saved=`, for an archive of that name),
then `.../:previewId/apply`). Only while Work is empty: every Work table holds only what first start made, unchanged
(`isEmptyWork`, checked again inside the apply's transaction), since the import replaces it. The preview opens the archive the shell's «Open» dialog gave in strict mode, brings `lexcraft-work.json` to
the current format (`format.ts`: `CURRENT`, one adapter per older version with its test; a later version, or a later
local migration than this app's, is refused with words), reads every file through against the index's size and
`sha256`, writes nothing and holds what it found, with the password, for 15 minutes in memory. The apply checks the
disk's room, writes the files first under their rows' ids with this computer's keys (names no row points to yet), then
one transaction (10 minutes; foreign keys checked at its commit) that clears what first start made, writes
every row as it was (ids kept, `"<profile>"` made this profile, instants and bytes revived from the table's `dates` and
`bytes`, a null of a nullable JSON column as `DbNull`, `NULLABLE_JSON` held to the schema by its test) and adds the
catalogue's rules the archive lacks. Any failure removes the files written and leaves Work as it was. One export or
import at a time (`lock.ts`); the typed event `archive_imported` holds counts only. `tests/work/archiveImport.test.ts`
exports, empties Work, changes the stores' keys (another computer) and imports under another profile.
