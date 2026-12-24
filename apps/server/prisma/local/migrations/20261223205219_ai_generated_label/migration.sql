-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_shared_environments" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "content" JSONB NOT NULL,
    "include_notes" BOOLEAN NOT NULL DEFAULT true,
    "include_highlights" BOOLEAN NOT NULL DEFAULT true,
    "category" TEXT NOT NULL,
    "tags" JSONB NOT NULL DEFAULT '[]',
    "view_count" INTEGER NOT NULL DEFAULT 0,
    "download_count" INTEGER NOT NULL DEFAULT 0,
    "current_version" INTEGER NOT NULL DEFAULT 1,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "replaced_by_id" TEXT,
    "withdrawn_by_admin_at" DATETIME,
    "ai_generated" BOOLEAN NOT NULL DEFAULT false,
    "source_dossier_id" TEXT,
    "user_id" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "shared_environments_source_dossier_id_fkey" FOREIGN KEY ("source_dossier_id") REFERENCES "dossiers" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "shared_environments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_shared_environments" ("category", "content", "created_at", "current_version", "description", "download_count", "id", "include_highlights", "include_notes", "is_active", "replaced_by_id", "source_dossier_id", "tags", "title", "updated_at", "user_id", "view_count", "withdrawn_by_admin_at") SELECT "category", "content", "created_at", "current_version", "description", "download_count", "id", "include_highlights", "include_notes", "is_active", "replaced_by_id", "source_dossier_id", "tags", "title", "updated_at", "user_id", "view_count", "withdrawn_by_admin_at" FROM "shared_environments";
DROP TABLE "shared_environments";
ALTER TABLE "new_shared_environments" RENAME TO "shared_environments";
CREATE UNIQUE INDEX "shared_environments_source_dossier_id_key" ON "shared_environments"("source_dossier_id");
CREATE INDEX "shared_environments_user_id_idx" ON "shared_environments"("user_id");
CREATE INDEX "shared_environments_category_idx" ON "shared_environments"("category");
CREATE INDEX "shared_environments_created_at_idx" ON "shared_environments"("created_at");
CREATE INDEX "shared_environments_is_active_idx" ON "shared_environments"("is_active");
CREATE TABLE "new_lingo_cards" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "autore_id" TEXT,
    "materia" TEXT NOT NULL,
    "istituto" TEXT NOT NULL,
    "tipo" TEXT NOT NULL DEFAULT 'ISTITUTO_DEFINIZIONE',
    "domanda" TEXT NOT NULL,
    "risposta" TEXT NOT NULL,
    "spiegazione" TEXT,
    "stato" TEXT NOT NULL DEFAULT 'BOZZA_PERSONALE',
    "authority_score" REAL NOT NULL DEFAULT 0,
    "is_controversa" BOOLEAN NOT NULL DEFAULT false,
    "created_by_client_id" TEXT,
    "created_by_client_name" TEXT,
    "generata_con_ia" BOOLEAN NOT NULL DEFAULT false,
    "formato" TEXT NOT NULL DEFAULT 'DOMANDA_RISPOSTA',
    "vero" BOOLEAN,
    "senza_dati_personali_il" DATETIME,
    "nascosta_il" DATETIME,
    "nascosta_motivo" TEXT,
    "punteggio" INTEGER NOT NULL DEFAULT 0,
    "proposta_testo_id" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "modulo_id" TEXT,
    "da_percorso" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "lingo_cards_autore_id_fkey" FOREIGN KEY ("autore_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "lingo_cards_proposta_testo_id_fkey" FOREIGN KEY ("proposta_testo_id") REFERENCES "lingo_testi_versioni" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "lingo_cards_modulo_id_fkey" FOREIGN KEY ("modulo_id") REFERENCES "lingo_corsi_moduli" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_lingo_cards" ("authority_score", "autore_id", "created_at", "created_by_client_id", "created_by_client_name", "da_percorso", "domanda", "formato", "id", "is_controversa", "istituto", "materia", "modulo_id", "nascosta_il", "nascosta_motivo", "proposta_testo_id", "punteggio", "risposta", "senza_dati_personali_il", "spiegazione", "stato", "tipo", "updated_at", "vero") SELECT "authority_score", "autore_id", "created_at", "created_by_client_id", "created_by_client_name", "da_percorso", "domanda", "formato", "id", "is_controversa", "istituto", "materia", "modulo_id", "nascosta_il", "nascosta_motivo", "proposta_testo_id", "punteggio", "risposta", "senza_dati_personali_il", "spiegazione", "stato", "tipo", "updated_at", "vero" FROM "lingo_cards";
DROP TABLE "lingo_cards";
ALTER TABLE "new_lingo_cards" RENAME TO "lingo_cards";
CREATE INDEX "lingo_cards_materia_istituto_stato_idx" ON "lingo_cards"("materia", "istituto", "stato");
CREATE INDEX "lingo_cards_stato_idx" ON "lingo_cards"("stato");
CREATE INDEX "lingo_cards_stato_punteggio_idx" ON "lingo_cards"("stato", "punteggio");
CREATE INDEX "lingo_cards_autore_id_idx" ON "lingo_cards"("autore_id");
CREATE INDEX "lingo_cards_modulo_id_idx" ON "lingo_cards"("modulo_id");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

