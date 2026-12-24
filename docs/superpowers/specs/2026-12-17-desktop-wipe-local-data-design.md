# «Cancella i dati di questo computer» in the desktop app (T201)

Status: built (core #969, web #273, app #51). Approved by the owner on 17 Dec 2026 («sì, fai così»), as proposed below.

## Why

The app's profile is local: it opens without a password, never closes (lexcraft-web #242) and has no account online to
delete (#246). A lawyer who gives the computer away, or who wants to start again, needs one way to remove what LexCraft
keeps on this computer. Before this there was none: only deleting folders and keychain items by hand.

## What the lawyer sees (web, the app only)

Impostazioni → Dati e privacy, at the bottom, apart from the rest: «Cancella i dati di questo computer…». It opens, in
the page, a form that:

1. proposes «Esporta tutto» first (the owner’s «B», T207: the archive with the practices and their documents, `2026-12-17-desktop-export-all-design.md`), beside a sentence that says why;
2. says what goes: the practices' archive, the documents, the profile's settings, the saved access to LexCraft online and
   the key in the keychain;
3. has a box, off by default, «Cancella anche le cartelle delle pratiche»: without it the practices' folders on the disk
   are not touched;
4. is confirmed by typing `CANCELLA`; the button «Cancella i dati di questo computer» is enabled only then.

Once sent, the page says «Cancellazione in corso…» and waits: the app stops, deletes and starts again as at its first
launch. The web online has no such entry.

## Who does what

The deletion is the shell's: it alone may stop the server, and it alone holds the keychain, the config folder and the
practices' folder path. The server checks the request and tells the shell, with what only it knows (the folder's layout).

### The local server (core)

`POST /api/local/wipe` `{ confirm: "CANCELLA", folders: boolean }`, local mode only, behind the port's and the window's
guards like every route, and the web's header as every write (`x-visualex-client: web`, else 403 `csrf_refused`):

- 400 `bad_confirm` unless `confirm` is exactly `CANCELLA` and `folders` a boolean;
- 429 `too_soon` within 5 s of the last accepted request;
- 500 `wipe_not_ready` when the manifest below could not be written (no line then);
- else, with `folders` and a practices' folder, the folder's writer stopped and `wipe-manifest.json` written in the
  data folder (`{ version: 1, files, dirs, empty }`, paths relative to the folder's root, `/`-separated), then one line
  on stdout, `LEXCRAFT_WIPE folders=<0|1>`, and 202.

The manifest lists only what LexCraft wrote: `files`, the files the folder writer recorded (`WorkFolderFile`); `dirs`,
removed whole, the folders where it keeps what it set aside (`_lexcraft/rimossi/`) and its copies of edited files
(`_lexcraft/fonti-modificate/`, `_lexcraft/versioni-sostituite/`); `empty`, the folders the layout makes (the fixed ones,
and each practice's folder with its four sub-folders, whose names carry the practice's title), removed only when empty,
with the empty folders inside them (an empty folder holds nothing of the lawyer's). A folder the lawyer chose may already hold a
`Pratiche/`, a `README.md` or an archive of their own: names alone would not tell them apart, so nothing is removed by
name. Never `_lexcraft/preesistenti/`, the lawyer's own files the writer set aside before its first write there. The
server deletes nothing: the shell stops it first.

### The shell (lexcraft-app)

On the line, from a thread of its own:

1. **Stop.** The scrapers and the server (`stop_server`), as before an update. A development run (`LEXCRAFT_DATA_DIR`)
   without a keychain service of its own (`LEXCRAFT_KEY_SERVICE`) deletes nothing: it would reach the installed app's key.
2. **Data.** The data folder (`app_local_data_dir`: the database, the practices' and Work's files, the backups, the
   sources, the MCP tokens), the config folder (`app_config_dir`: the practices' folder choice, the online registration,
   the login-item marker) and the logs folder. On Windows the window's own data (WebView2's `EBWebView`) sits in the data
   folder and stays open: there the folder's other entries are moved aside one by one, and `EBWebView` is left to step 5.
   Each folder is first renamed beside itself to `<name>.cancellazione-<time>` (one
   atomic step: from then on the app never reads it), then removed. The practices' folder path is read before.
3. **Key.** The online refresh token (revoked online when the network allows, deleted all the same) and the database key.
4. **Folder**, only with `folders=1` and a folder configured: the manifest, read before step 2 (it is in the data folder),
   each path made only of plain names. Each listed file is removed if it is a file or a link (a link as a link); each
   of `dirs` whole; never through a link on the way. Then the `empty` folders and the empty folders inside them, deepest
   first, and the root itself only if it is then empty. A file that cannot be removed (open elsewhere) does not stop the
   others: it is counted. What the lawyer added stays, and is said.
5. **The window's storage** (`clear_all_browsing_data`), then **restart** (`AppHandle::restart`): the first launch again.

**No mixed state.** The steps run in this order and the first one that fails stops the ones after it: data first, so a
failure there leaves the key that still opens what remains; then the key; the lawyer's own folder last. On a failure the
shell says, in a dialog, what was deleted and what remained (by kind and folder, never a file's content), and starts
again. A `.cancellazione-*` folder that could not be removed is removed again at the next start.

### Tests

- core: the route (shape, confirm, header, rate, the manifest before the line, none after a failure) and, on the local
  file, that the manifest lists the files the writer wrote and never the lawyer's own.
- app: the line's parser; each step on a [PROVA] profile in a temporary folder and keyring-core's mock store; the
  order and the stop at the first failure; the folder step with a manifest that tries `..`, a separator, a link on the way, and a
  root with other files; the system keychain only in the ignored test, on a service of its own
  (`it.lexcraft.app.test-<random>`), never `it.lexcraft.app`.
- web: the form (export offered, box off, button only after `CANCELLA`, the request, the waiting state); none on the web.

## Out of scope

The AI applications' entries in their own configuration (Claude's `lexcraft-app`) stay: without the MCP tokens, deleted
with the data, they connect to nothing. The multi-user work of the gestionale is apart and not hindered.
