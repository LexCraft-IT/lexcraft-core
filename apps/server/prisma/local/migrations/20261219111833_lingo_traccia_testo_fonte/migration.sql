-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_lingo_tracce" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "materia" TEXT NOT NULL,
    "tipo_prova" TEXT NOT NULL DEFAULT 'ATTO_GIUDIZIARIO',
    "sotto_tipo_atto" TEXT NOT NULL,
    "titolo" TEXT NOT NULL,
    "testo_traccia" TEXT NOT NULL,
    "norme_riferimento" JSONB NOT NULL,
    "questioni_forma" JSONB NOT NULL,
    "questioni_sostanza" JSONB NOT NULL,
    "fonte_traccia" TEXT NOT NULL,
    "testo_fonte" TEXT NOT NULL DEFAULT 'MINISTERO_GIUSTIZIA',
    "raccolta_nome" TEXT,
    "raccolta_url" TEXT,
    "attiva" BOOLEAN NOT NULL DEFAULT true,
    "difficolta" INTEGER NOT NULL DEFAULT 3,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))
);
INSERT INTO "new_lingo_tracce" ("attiva", "created_at", "difficolta", "fonte_traccia", "id", "materia", "norme_riferimento", "questioni_forma", "questioni_sostanza", "sotto_tipo_atto", "testo_traccia", "tipo_prova", "titolo") SELECT "attiva", "created_at", "difficolta", "fonte_traccia", "id", "materia", "norme_riferimento", "questioni_forma", "questioni_sostanza", "sotto_tipo_atto", "testo_traccia", "tipo_prova", "titolo" FROM "lingo_tracce";
DROP TABLE "lingo_tracce";
ALTER TABLE "new_lingo_tracce" RENAME TO "lingo_tracce";
CREATE INDEX "lingo_tracce_materia_tipo_prova_sotto_tipo_atto_idx" ON "lingo_tracce"("materia", "tipo_prova", "sotto_tipo_atto");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

