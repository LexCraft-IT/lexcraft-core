-- CreateTable
CREATE TABLE "lingo_corsi_note" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "iscrizione_id" TEXT NOT NULL,
    "blocco_id" TEXT NOT NULL,
    "inizio" INTEGER NOT NULL,
    "citazione" TEXT NOT NULL,
    "testo" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "lingo_corsi_note_iscrizione_id_fkey" FOREIGN KEY ("iscrizione_id") REFERENCES "lingo_corsi_iscrizioni" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "lingo_corsi_note_blocco_id_fkey" FOREIGN KEY ("blocco_id") REFERENCES "lingo_corsi_blocchi" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "lingo_corsi_note_iscrizione_id_idx" ON "lingo_corsi_note"("iscrizione_id");

-- CreateIndex
CREATE INDEX "lingo_corsi_note_blocco_id_idx" ON "lingo_corsi_note"("blocco_id");

