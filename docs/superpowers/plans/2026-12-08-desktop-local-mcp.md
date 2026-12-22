# Plan: the desktop app's local MCP (T145)

Spec: `docs/superpowers/specs/2026-12-08-desktop-local-mcp-design.md`, decided on 8 December (G-715…G-720). Each PR is small, opened into its repository's `develop`, reviewed once by an independent reader;
the attack review (spec §10) runs on PRs 1, 3 and 5 together before the app's release. This session commits, pushes
and opens PRs; it never merges.

## PR 1 — core: the MCP listener (lexcraft-core)

- `WorkMcpConnection` and `WorkMcpEvent` in the local schema (a local migration, `npm run local:migration`; reserve it in the
  owners' register first).
- `src/local/mcp.ts`: the stdin lines `mcp-grant=<id> client=<name> hash=<hex>` and `mcp-deny=<id>`, the stdout lines
  `LEXCRAFT_MCP_CONNECT`, `…_GRANTED`, `…_REFUSED`, `…_REVOKED`, the `POST /api/local/mcp/connect` and
  `GET`/`DELETE /api/local/mcp/connections` routes for the page (window guard); the store in `src/work/mcp.ts`.
- The second listener (Unix socket / named pipe), opened while a connection is live: token guard, browser-header
  refusal, the allow-list table (spec §4.2–4.3), `whenReady`, the writer's source `mcp`, the per-connection limits,
  `WorkMcpEvent` rows.
- `main.ts`'s header: the contract lines.
- Tests: spec §9, core. Runs: the touched files on the local file, then a throwaway Postgres for the server job.

Amended by the answers (core PR 1, #849): the access of a connection (`full`, `read`) in the grant and the
table; the firm's settings on the allow-list (but the member's claim); the confirmation ticket for every `DELETE` and
the rules', holidays' and lists' writes; `mcp-revoke=` from the shell; `GET /__lexcraft/mcp/connection`.

## PR 2 — lexcraft-mcp: the shared confirmation

- `src/confirmation.ts` takes `callerOf` as an option; online behaviour unchanged (its tests unchanged and green).

## PR 3 — lexcraft-mcp: the local entry, reads

- `src/local/main.ts` (stdio, SDK v2, both protocol legs), `src/local/core.ts` (HTTP over the socket, the token,
  `X-LexCraft-Tool`), the app-closed answer, the read tools of spec §4.2 and the sources' three.
- `npm run build:local`: one bundled file, its size written into the spec §2.
- Tests against the stub; one run against a real local server.

## PR 4 — lexcraft-mcp: writes and the trash

- The W and C tools, starting from `src/tools/impegni.ts` of #4 for the impegni; `work_cestina` and the rules',
  holidays' and lists' writes with the confirmation and the core's ticket, `work_ripristina`. #4's commits are kept, as #837 kept them in the core.

## PR 5 — lexcraft-app: bundle, consent, configuration

- `mcp/` submodule at a lexcraft-mcp tag, `scripts/build-resources.mjs` copies the bundled file into
  `resources/mcp/`; `scripts/check-pins.mjs` holds it.
- `src-tauri/src/mcp.rs`: the `LEXCRAFT_MCP_CONNECT` line, the native dialog, the token, the configuration writer
  (spec §7), the `mcp-grant` and `mcp-revoke` lines, the launch check of the entries.
- Tests: the writer's fixtures; `npm test`'s invariants.

## PR 6 — lexcraft-web: «App AI collegate» in Settings

- The section, local mode only: connect, the list, revoke. Its owners say when and who.

## PR 7 — B2's tools, once core #841's code is merged.

## Then

- Attack review (spec §10) on PRs 1, 3, 4, 5; findings fixed.
- Live test on an owner's Mac (spec §9, «Live»), from a .dmg of the release workflow.
- Order of release: core tag → lexcraft-mcp tag → app pins both → app release.
