-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_pratica_files" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "user_id" TEXT NOT NULL,
    "dossier_id" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "peso" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "versione_di" TEXT,
    "versione" INTEGER NOT NULL DEFAULT 1,
    "autore" TEXT NOT NULL DEFAULT 'utente',
    "ruolo" TEXT NOT NULL DEFAULT 'atto',
    "created_by_client_id" TEXT,
    "created_by_client_name" TEXT,
    "pseudonimizzato" BOOLEAN NOT NULL DEFAULT false,
    "chiave_cifrata" BLOB NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "pratica_files_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_pratica_files" ("autore", "chiave_cifrata", "created_at", "created_by_client_id", "created_by_client_name", "deleted_at", "dossier_id", "id", "mime", "nome", "peso", "pseudonimizzato", "sha256", "updated_at", "user_id", "versione", "versione_di") SELECT "autore", "chiave_cifrata", "created_at", "created_by_client_id", "created_by_client_name", "deleted_at", "dossier_id", "id", "mime", "nome", "peso", "pseudonimizzato", "sha256", "updated_at", "user_id", "versione", "versione_di" FROM "pratica_files";
DROP TABLE "pratica_files";
ALTER TABLE "new_pratica_files" RENAME TO "pratica_files";
CREATE INDEX "pratica_files_user_id_dossier_id_idx" ON "pratica_files"("user_id", "dossier_id");
CREATE INDEX "pratica_files_versione_di_idx" ON "pratica_files"("versione_di");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

