-- The learner's own notes on a lesson's words (spec 2026-12-22-learn-courses-community-design §4): tied to the
-- enrolment, gone with it (the account, the course) and with the block.
CREATE TABLE "lingo_corsi_note" (
    "id" TEXT NOT NULL,
    "iscrizione_id" TEXT NOT NULL,
    "blocco_id" TEXT NOT NULL,
    "inizio" INTEGER NOT NULL,
    "citazione" TEXT NOT NULL,
    "testo" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lingo_corsi_note_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "lingo_corsi_note_iscrizione_id_idx" ON "lingo_corsi_note"("iscrizione_id");
CREATE INDEX "lingo_corsi_note_blocco_id_idx" ON "lingo_corsi_note"("blocco_id");

ALTER TABLE "lingo_corsi_note" ADD CONSTRAINT "lingo_corsi_note_iscrizione_id_fkey" FOREIGN KEY ("iscrizione_id") REFERENCES "lingo_corsi_iscrizioni"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lingo_corsi_note" ADD CONSTRAINT "lingo_corsi_note_blocco_id_fkey" FOREIGN KEY ("blocco_id") REFERENCES "lingo_corsi_blocchi"("id") ON DELETE CASCADE ON UPDATE CASCADE;
