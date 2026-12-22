-- AlterTable
ALTER TABLE "lingo_revisioni_srs" ADD COLUMN "esatta" BOOLEAN;

-- CreateTable
CREATE TABLE "lingo_card_sentenze" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "card_id" TEXT NOT NULL,
    "decision_key" TEXT NOT NULL,
    "etichetta" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    CONSTRAINT "lingo_card_sentenze_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "lingo_cards" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "lingo_voti_comunita" (
    "card_id" TEXT NOT NULL,
    "utente_id" TEXT NOT NULL,
    "valore" INTEGER NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),

    PRIMARY KEY ("card_id", "utente_id"),
    CONSTRAINT "lingo_voti_comunita_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "lingo_cards" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "lingo_voti_comunita_utente_id_fkey" FOREIGN KEY ("utente_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "lingo_segnalazioni_card" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "card_id" TEXT NOT NULL,
    "utente_id" TEXT,
    "motivo" TEXT NOT NULL,
    "dettagli" TEXT,
    "stato" TEXT NOT NULL DEFAULT 'pending',
    "testo_segnalato" TEXT,
    "risolta_da" TEXT,
    "risolta_il" DATETIME,
    "nota_risoluzione" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    CONSTRAINT "lingo_segnalazioni_card_utente_id_fkey" FOREIGN KEY ("utente_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "lingo_segnalazioni_card_risolta_da_fkey" FOREIGN KEY ("risolta_da") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "lingo_schede_aggiunte" (
    "utente_id" TEXT NOT NULL,
    "card_id" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),

    PRIMARY KEY ("utente_id", "card_id"),
    CONSTRAINT "lingo_schede_aggiunte_utente_id_fkey" FOREIGN KEY ("utente_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "lingo_schede_aggiunte_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "lingo_cards" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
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
INSERT INTO "new_lingo_cards" ("authority_score", "autore_id", "created_at", "created_by_client_id", "created_by_client_name", "da_percorso", "domanda", "id", "is_controversa", "istituto", "materia", "modulo_id", "proposta_testo_id", "risposta", "spiegazione", "stato", "tipo", "updated_at") SELECT "authority_score", "autore_id", "created_at", "created_by_client_id", "created_by_client_name", "da_percorso", "domanda", "id", "is_controversa", "istituto", "materia", "modulo_id", "proposta_testo_id", "risposta", "spiegazione", "stato", "tipo", "updated_at" FROM "lingo_cards";
DROP TABLE "lingo_cards";
ALTER TABLE "new_lingo_cards" RENAME TO "lingo_cards";
CREATE INDEX "lingo_cards_materia_istituto_stato_idx" ON "lingo_cards"("materia", "istituto", "stato");
CREATE INDEX "lingo_cards_stato_idx" ON "lingo_cards"("stato");
CREATE INDEX "lingo_cards_stato_punteggio_idx" ON "lingo_cards"("stato", "punteggio");
CREATE INDEX "lingo_cards_autore_id_idx" ON "lingo_cards"("autore_id");
CREATE INDEX "lingo_cards_modulo_id_idx" ON "lingo_cards"("modulo_id");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "lingo_card_sentenze_decision_key_idx" ON "lingo_card_sentenze"("decision_key");

-- CreateIndex
CREATE UNIQUE INDEX "lingo_card_sentenze_card_id_decision_key_key" ON "lingo_card_sentenze"("card_id", "decision_key");

-- CreateIndex
CREATE INDEX "lingo_voti_comunita_utente_id_idx" ON "lingo_voti_comunita"("utente_id");

-- CreateIndex
CREATE INDEX "lingo_segnalazioni_card_card_id_idx" ON "lingo_segnalazioni_card"("card_id");

-- CreateIndex
CREATE INDEX "lingo_segnalazioni_card_stato_idx" ON "lingo_segnalazioni_card"("stato");

-- CreateIndex
CREATE INDEX "lingo_segnalazioni_card_utente_id_idx" ON "lingo_segnalazioni_card"("utente_id");

-- CreateIndex
CREATE INDEX "lingo_segnalazioni_card_risolta_da_idx" ON "lingo_segnalazioni_card"("risolta_da");

-- CreateIndex
CREATE INDEX "lingo_segnalazioni_card_risolta_il_idx" ON "lingo_segnalazioni_card"("risolta_il");

-- CreateIndex
CREATE UNIQUE INDEX "lingo_segnalazioni_card_card_id_utente_id_key" ON "lingo_segnalazioni_card"("card_id", "utente_id");

-- CreateIndex
CREATE INDEX "lingo_schede_aggiunte_card_id_idx" ON "lingo_schede_aggiunte"("card_id");

