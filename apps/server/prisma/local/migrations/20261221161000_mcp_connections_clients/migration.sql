-- More AI applications the desktop app configures (T214, D6): the CHECK of work_mcp_connections.client gains cursor,
-- vscode, windsurf, codex, gemini and lm-studio. SQLite cannot change a CHECK: the table is rebuilt from init.sql's
-- DDL, every row kept. work_mcp_events names a connection by its id without a foreign key, so nothing else moves.
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_work_mcp_connections" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "client" TEXT NOT NULL,
    "access" TEXT NOT NULL DEFAULT 'full',
    "token_hash" TEXT NOT NULL,
    "last_used_at" DATETIME,
    "revoked_at" DATETIME,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_mcp_connections_client_check" CHECK ("client" IN ('claude-desktop', 'claude-code', 'cursor', 'vscode', 'windsurf', 'codex', 'gemini', 'lm-studio', 'other')),
    CONSTRAINT "work_mcp_connections_token_hash_check" CHECK (length("token_hash") = 64),
    CONSTRAINT "work_mcp_connections_access_check" CHECK ("access" IN ('full', 'read'))
);
INSERT INTO "new_work_mcp_connections" ("id", "client", "access", "token_hash", "last_used_at", "revoked_at", "version", "created_at", "updated_at") SELECT "id", "client", "access", "token_hash", "last_used_at", "revoked_at", "version", "created_at", "updated_at" FROM "work_mcp_connections";
DROP TABLE "work_mcp_connections";
ALTER TABLE "new_work_mcp_connections" RENAME TO "work_mcp_connections";
CREATE UNIQUE INDEX "work_mcp_connections_token_hash_key" ON "work_mcp_connections"("token_hash");
CREATE INDEX "work_mcp_connections_client_revoked_at_idx" ON "work_mcp_connections"("client", "revoked_at");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
