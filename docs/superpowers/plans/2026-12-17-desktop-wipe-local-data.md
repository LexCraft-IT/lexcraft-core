# Plan: «Cancella i dati di questo computer» (T201)

Spec: `docs/superpowers/specs/2026-12-17-desktop-wipe-local-data-design.md`. Three pull requests, each with its tests and an
independent review; the app's release (0.4.2 or later) carries them together, pinning the core and the web that hold them.

1. **core** (this repository): `ROOT_ENTRIES` in `work/folder/layout.ts`, checked against the layout; `POST /api/local/wipe`
   (`src/local/wipe.ts`), mounted behind the guards; the line documented in `src/local/main.ts`.
2. **lexcraft-app**: `sidecar` parses `LEXCRAFT_WIPE`; `wipe.rs` runs the steps (stop, data, key, folder, the window's
   storage, restart) with the stop at the first failure and the dialog that says what remained; leftover
   `.cancellazione-*` folders removed at start. Tests on temporary folders and keyring-core's mock store; the system
   keychain only in the ignored test, on a service of its own.
3. **lexcraft-web**: the form in Impostazioni → Dati e privacy, in the app only; `POST /local/wipe`; the waiting state.
