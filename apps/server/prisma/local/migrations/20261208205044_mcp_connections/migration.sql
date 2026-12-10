-- CreateTable
CREATE TABLE "work_mcp_connections" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "client" TEXT NOT NULL,
    "access" TEXT NOT NULL DEFAULT 'full',
    "token_hash" TEXT NOT NULL,
    "last_used_at" DATETIME,
    "revoked_at" DATETIME,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_mcp_connections_client_check" CHECK ("client" IN ('claude-desktop', 'claude-code', 'other')),
    CONSTRAINT "work_mcp_connections_token_hash_check" CHECK (length("token_hash") = 64),
    CONSTRAINT "work_mcp_connections_access_check" CHECK ("access" IN ('full', 'read'))
);

-- CreateTable
CREATE TABLE "work_mcp_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "v" INTEGER NOT NULL DEFAULT 1,
    "at" DATETIME NOT NULL,
    "connection_id" TEXT NOT NULL,
    "tool" TEXT,
    "kind" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "error" TEXT,
    "status" INTEGER,
    "method" TEXT,
    "route" TEXT,
    "target" TEXT,
    "duration_ms" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_mcp_events_kind_check" CHECK ("kind" IN ('read', 'write', 'delete', 'confirm')),
    CONSTRAINT "work_mcp_events_outcome_check" CHECK ("outcome" IN ('ok', 'refused', 'failed', 'rate_limited', 'confirm_asked', 'confirm_accepted', 'confirm_declined', 'confirm_expired', 'confirm_refused'))
);

-- CreateIndex
CREATE UNIQUE INDEX "work_mcp_connections_token_hash_key" ON "work_mcp_connections"("token_hash");

-- CreateIndex
CREATE INDEX "work_mcp_connections_client_revoked_at_idx" ON "work_mcp_connections"("client", "revoked_at");

-- CreateIndex
CREATE INDEX "work_mcp_events_connection_id_at_idx" ON "work_mcp_events"("connection_id", "at");

-- CreateIndex
CREATE INDEX "work_mcp_events_connection_id_kind_outcome_at_idx" ON "work_mcp_events"("connection_id", "kind", "outcome", "at");

