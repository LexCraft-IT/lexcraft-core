-- The community's cards in Learn (T209, spec docs/superpowers/specs/2026-12-19-learn-community-cards-design.md §3):
-- the formats true/false and fill-in-the-blank, cards about a court decision or about no source at all, the
-- community's votes, reports and additions to one's review, the per-proposal declaration of no personal data, the
-- hiding by a moderator, and the licence CC BY 4.0 for new proposals and for the Forum (Guglielmo, 19 December 2026:
-- «a, e CC BY 4.0 anche per il Forum»). Nothing existing changes meaning: every card is DOMANDA_RISPOSTA by default.

-- CreateEnum
CREATE TYPE "LingoCardFormato" AS ENUM ('DOMANDA_RISPOSTA', 'VERO_FALSO', 'COMPLETAMENTO');
-- AlterTable
ALTER TABLE "lingo_cards" ADD COLUMN     "formato" "LingoCardFormato" NOT NULL DEFAULT 'DOMANDA_RISPOSTA',
ADD COLUMN     "nascosta_il" TIMESTAMP(3),
ADD COLUMN     "nascosta_motivo" TEXT,
ADD COLUMN     "punteggio" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "senza_dati_personali_il" TIMESTAMP(3),
ADD COLUMN     "vero" BOOLEAN;
-- AlterTable
ALTER TABLE "lingo_revisioni_srs" ADD COLUMN     "esatta" BOOLEAN;
-- CreateTable
CREATE TABLE "lingo_card_sentenze" (
    "id" TEXT NOT NULL,
    "card_id" TEXT NOT NULL,
    "decision_key" TEXT NOT NULL,
    "etichetta" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lingo_card_sentenze_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "lingo_voti_comunita" (
    "card_id" TEXT NOT NULL,
    "utente_id" TEXT NOT NULL,
    "valore" SMALLINT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lingo_voti_comunita_pkey" PRIMARY KEY ("card_id","utente_id")
);
-- CreateTable
CREATE TABLE "lingo_segnalazioni_card" (
    "id" TEXT NOT NULL,
    "card_id" TEXT NOT NULL,
    "utente_id" TEXT,
    "motivo" TEXT NOT NULL,
    "dettagli" TEXT,
    "stato" TEXT NOT NULL DEFAULT 'pending',
    "testo_segnalato" TEXT,
    "risolta_da" TEXT,
    "risolta_il" TIMESTAMP(3),
    "nota_risoluzione" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lingo_segnalazioni_card_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "lingo_schede_aggiunte" (
    "utente_id" TEXT NOT NULL,
    "card_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lingo_schede_aggiunte_pkey" PRIMARY KEY ("utente_id","card_id")
);
-- CreateIndex
CREATE INDEX "lingo_card_sentenze_decision_key_idx" ON "lingo_card_sentenze"("decision_key");
-- CreateIndex
CREATE UNIQUE INDEX "lingo_card_sentenze_card_id_decision_key_key" ON "lingo_card_sentenze"("card_id", "decision_key");
-- CreateIndex
CREATE INDEX "lingo_voti_comunita_utente_id_idx" ON "lingo_voti_comunita"("utente_id");
-- CreateIndex
CREATE INDEX "lingo_segnalazioni_card_stato_idx" ON "lingo_segnalazioni_card"("stato");
-- CreateIndex
CREATE INDEX "lingo_segnalazioni_card_utente_id_idx" ON "lingo_segnalazioni_card"("utente_id");
-- CreateIndex
CREATE INDEX "lingo_segnalazioni_card_risolta_da_idx" ON "lingo_segnalazioni_card"("risolta_da");
-- CreateIndex
CREATE INDEX "lingo_segnalazioni_card_risolta_il_idx" ON "lingo_segnalazioni_card"("risolta_il");
-- CreateIndex
CREATE INDEX "lingo_segnalazioni_card_card_id_idx" ON "lingo_segnalazioni_card"("card_id");
-- CreateIndex
CREATE UNIQUE INDEX "lingo_segnalazioni_card_card_id_utente_id_key" ON "lingo_segnalazioni_card"("card_id", "utente_id");
-- CreateIndex
CREATE INDEX "lingo_schede_aggiunte_card_id_idx" ON "lingo_schede_aggiunte"("card_id");
-- AddForeignKey
ALTER TABLE "lingo_card_sentenze" ADD CONSTRAINT "lingo_card_sentenze_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "lingo_cards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "lingo_voti_comunita" ADD CONSTRAINT "lingo_voti_comunita_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "lingo_cards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "lingo_voti_comunita" ADD CONSTRAINT "lingo_voti_comunita_utente_id_fkey" FOREIGN KEY ("utente_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "lingo_segnalazioni_card" ADD CONSTRAINT "lingo_segnalazioni_card_utente_id_fkey" FOREIGN KEY ("utente_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "lingo_segnalazioni_card" ADD CONSTRAINT "lingo_segnalazioni_card_risolta_da_fkey" FOREIGN KEY ("risolta_da") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "lingo_schede_aggiunte" ADD CONSTRAINT "lingo_schede_aggiunte_utente_id_fkey" FOREIGN KEY ("utente_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "lingo_schede_aggiunte" ADD CONSTRAINT "lingo_schede_aggiunte_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "lingo_cards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A true/false card carries its truth, and only it does.
ALTER TABLE "lingo_cards" ADD CONSTRAINT "lingo_cards_vero_check"
  CHECK (("formato" = 'VERO_FALSO') = ("vero" IS NOT NULL));

-- Hidden with its category (the Forum's closed list), or not hidden.
ALTER TABLE "lingo_cards" ADD CONSTRAINT "lingo_cards_nascosta_check"
  CHECK (("nascosta_il" IS NULL) = ("nascosta_motivo" IS NULL));
ALTER TABLE "lingo_cards" ADD CONSTRAINT "lingo_cards_nascosta_motivo_check"
  CHECK ("nascosta_motivo" IS NULL OR "nascosta_motivo" IN ('offensivo', 'dati_personali', 'spam', 'fuori_tema', 'diritti', 'altro'));

-- A draft declares nothing: the declaration belongs to a proposal.
ALTER TABLE "lingo_cards" ADD CONSTRAINT "lingo_cards_senza_dati_personali_check"
  CHECK ("stato" <> 'BOZZA_PERSONALE' OR "senza_dati_personali_il" IS NULL);

-- A decision's key and citation, as the dossier's resolver writes them.
ALTER TABLE "lingo_card_sentenze" ADD CONSTRAINT "lingo_card_sentenze_etichetta_check"
  CHECK (char_length("etichetta") BETWEEN 1 AND 600 AND char_length("decision_key") BETWEEN 1 AND 300);

ALTER TABLE "lingo_voti_comunita" ADD CONSTRAINT "lingo_voti_comunita_valore_check"
  CHECK ("valore" IN (-1, 1));

-- The Forum's report shape (migration 20261031100001).
ALTER TABLE "lingo_segnalazioni_card" ADD CONSTRAINT "lingo_segnalazioni_card_motivo_check"
  CHECK ("motivo" IN ('offensivo', 'dati_personali', 'spam', 'fuori_tema', 'diritti', 'altro'));
ALTER TABLE "lingo_segnalazioni_card" ADD CONSTRAINT "lingo_segnalazioni_card_stato_check"
  CHECK ("stato" IN ('pending', 'resolved', 'dismissed'));
ALTER TABLE "lingo_segnalazioni_card" ADD CONSTRAINT "lingo_segnalazioni_card_dettagli_check"
  CHECK ("dettagli" IS NULL OR char_length("dettagli") <= 1000);
ALTER TABLE "lingo_segnalazioni_card" ADD CONSTRAINT "lingo_segnalazioni_card_risoluzione_check"
  CHECK ("risolta_da" IS NULL OR "risolta_il" IS NOT NULL);

-- A card's score is the sum of its votes, kept by the database as the Forum's (migration 20261116100000): a vote
-- written, changed or deleted (by its author, or by the cascade of an account's deletion) moves it.
CREATE FUNCTION "lingo_card_vote_score"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    UPDATE "lingo_cards" SET "punteggio" = "punteggio" - OLD."valore" WHERE "id" = OLD."card_id";
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE "lingo_cards" SET "punteggio" = "punteggio" + NEW."valore" WHERE "id" = NEW."card_id";
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "lingo_voti_comunita_punteggio"
AFTER INSERT OR DELETE OR UPDATE OF "valore", "card_id" ON "lingo_voti_comunita"
FOR EACH ROW EXECUTE FUNCTION "lingo_card_vote_score"();

CREATE INDEX "lingo_cards_stato_punteggio_idx" ON "lingo_cards"("stato", "punteggio");

-- The moderation log names a card too (C3 of the plan).
ALTER TABLE "forum_moderation_log" DROP CONSTRAINT "forum_moderation_log_target_kind_check";
ALTER TABLE "forum_moderation_log" ADD CONSTRAINT "forum_moderation_log_target_kind_check"
  CHECK ("target_kind" IN ('thread', 'comment', 'report', 'user', 'profile', 'card'));

-- A new version of the notice a card is proposed under: CC BY 4.0, public with the Forum name, the declaration asked
-- every time. Numbered one above the highest stored, so that a version an administrator saved from the admin screen
-- is never overwritten nor collided with. Cards already proposed keep the version they were proposed under.
INSERT INTO "lingo_testi_versioni" ("id", "chiave", "versione", "titolo", "corpo", "conferma", "azione", "autore_id")
SELECT
    '3b8e5f2a-1c47-4d93-a6e0-9f2d7c41b856',
    'PROPOSTA_SCHEDA',
    COALESCE(MAX("versione"), 0) + 1,
    'Pubblica la scheda nella comunità',
    'La scheda sarà pubblica: la vedono tutti gli utenti di LexCraft, con il nome del tuo profilo del Forum, e chiunque potrà aggiungerla al proprio ripasso, votarla e segnalarla.

Pubblicandola la metti a disposizione con la licenza Creative Commons Attribuzione 4.0 Internazionale (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/deed.it): chiunque può riprodurla e rielaborarla, indicando te come autore. La licenza non si revoca per le copie che altri hanno già fatto.

Non scrivere nelle schede dati personali, tuoi, dei tuoi clienti o di altre persone. A ogni proposta te lo chiediamo di nuovo.

Finché non è validata puoi ritirarla e tornerà una tua bozza. Se viene validata resta anche se cancelli il tuo account, senza il tuo nome.',
    'Ho letto e accetto',
    'Pubblica',
    NULL
FROM "lingo_testi_versioni" WHERE "chiave" = 'PROPOSTA_SCHEDA';

-- A new version of the text a Forum contributor accepts: version 1 word for word, with CC BY 4.0 in place of
-- CC BY-SA 4.0 (the licence the privacy notice states) and «LexCraft» in place of «VisuaLex». Numbered as above.
INSERT INTO "lingo_testi_versioni" ("id", "chiave", "versione", "titolo", "corpo", "conferma", "azione", "autore_id")
SELECT
    '9d41c6b7-2e85-4f1a-b3c9-6a7e0d58f214',
    'CONTRIBUTO_COMMUNITY',
    COALESCE(MAX("versione"), 0) + 1,
    'Scrivere nella Community',
    'Le glosse, le risposte e i commenti che scrivi nella Community sono pubblici: li leggono tutti gli utenti di LexCraft, con il tuo nome utente.

Pubblicandoli li metti a disposizione con la licenza Creative Commons Attribuzione 4.0 Internazionale (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/deed.it): chiunque può riprodurli, citarli e rielaborarli, indicando te come autore. La licenza vale per quello che scrivi da quando la accetti. Se questo testo cambia, ti chiediamo di nuovo di accettarlo.

Scrivi solo ciò che puoi pubblicare. Non inserire dati personali di altre persone (nomi di clienti o di controparti, codici fiscali, recapiti) né testi di altri oltre la citazione.

Puoi modificare o cancellare i tuoi contributi quando vuoi. Se altri hanno già risposto a una tua glossa, cancellandola ne resta il posto senza il tuo testo, perché le risposte appartengono ai loro autori. La licenza non si revoca per le copie che altri hanno già fatto.

Se elimini l''account, i contributi che non hai cancellato prima restano visibili, senza il tuo nome, come «utente cancellato». Cancella quindi, prima di eliminarlo, ciò che non vuoi lasciare; dopo, puoi ancora chiederne la cancellazione ai responsabili di LexCraft.

I moderatori possono nascondere un contributo contrario alle regole della Community. Ogni loro intervento è registrato, con il motivo.',
    'Ho letto e accetto',
    'Pubblica',
    NULL
FROM "lingo_testi_versioni" WHERE "chiave" = 'CONTRIBUTO_COMMUNITY';
