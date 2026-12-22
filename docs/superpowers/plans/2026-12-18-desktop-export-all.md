# Plan: «Esporta tutto» and «Importa tutto» (T207)

Spec: `docs/superpowers/specs/2026-12-17-desktop-export-all-design.md` (the owner: «B», then «zip con password,
procedi»). Six pull requests, each with its tests and an independent review, merged at green CI; no release here.

1. **core: the encrypted zip** (`src/work/archive/aesZip.ts`): AE-2 writer and reader over `node:crypto`, tested against
   archives pyzipper wrote and an archive this writer wrote that pyzipper and `bsdtar` opened.
2. **core: «Esporta tutto»** (`src/work/archive/`): the tables' list and its test, the collection, `LEGGIMI.txt`, the
   password rules and the proposed phrase, the route, `zip` in `pick.ts`, the typed event.
3. **core: «Importa tutto»**: the preview, the one transaction, the files encrypted again, the adapters.
4. **lexcraft-app**: `.zip` in `pick.rs`; the password kept in the keychain when the lawyer asks, and offered back to the
   import of a file of the same name.
5. **lexcraft-web**: «Esporta tutto…» and «Importa tutto…» in Impostazioni → Dati e privacy, in the app only.
6. **lexcraft-web**: the wipe's form (T201, `feat/app-cancella-dati-computer`) rebased, its «Esporta i miei dati» made
   «Esporta tutto»; merged after 5.

## Decisions taken while planning (within the spec)

- **One read transaction for the rows, the files after it.** The local database is one connection behind one lock
  (`src/local/database.ts`): a transaction held while thousands of documents are decrypted and compressed would stop
  every write of the app for minutes. The rows are read in one transaction (the archive is one moment); the files are
  read after it, which is the same moment because a document's version and an atto's file are written once and never
  change (`work-files/<versionId>`, `pratica-files/…/<fileId>`). A file purged in between is a refused export, said
  plainly, never an archive without it.
- **What «the practices' dossiers» brings**: the `Dossier` of every practice (live or in the trash), its items and
  snapshots; the tasks of those dossiers and the tasks made from events, with their subtasks; the atti, the
  instructions and the files' metadata of those dossiers; the notes (`Annotation`) and highlights (`Highlight`) on the
  sources of those dossiers' items (the folder's own rule, `wireKeyOfEntry`). A relation to a table not in the archive
  (a bookmark, a Forum suggestion, another author) is written as null; a relation to the local profile as
  `"<profile>"`. The access log of the atti's files (`PraticaFileAccesso`) is left out, as the AI applications'
  events are. `WorkFolderFile` is left out too: it is the record of what the folder job wrote on this computer, and the
  job writes it again on the other.
- **The files travel with an index**: `lexcraft-work.json` names, for each file, its row's id, its entry, its `sha256`
  and its size (`files`), so the import finds a file by its row and never works the entry's name out again.
- **Types travel with the file**: each table's entry names its date and binary columns (`dates`, `bytes`), so the
  import revives them without guessing from a value's look.
- **The phrase** is drawn from BIP-39's Italian list (2048 words, MIT, `src/work/archive/wordsIt.ts`): five words,
  55 bits. The server draws it and checks every password (16 characters, or four words of three letters or more; not
  one character or a run repeated; not a known password); the page shows the phrase and the rules.
- **The keychain**: after an export the lawyer asked to keep, the server writes one line to the shell,
  `LEXCRAFT_ARCHIVE_PASSWORD name=<base64 file name> secret=<base64 password>`, and nothing else ever holds it.
