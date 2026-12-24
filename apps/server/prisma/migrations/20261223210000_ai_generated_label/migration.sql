-- «Generata con l'IA» (spec 2026-12-23-ai-generated-label-design): decided by the server, never by the author.
-- A constant default: no row is rewritten, no index is touched.
ALTER TABLE "lingo_cards" ADD COLUMN "generata_con_ia" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "shared_environments" ADD COLUMN "ai_generated" BOOLEAN NOT NULL DEFAULT false;
