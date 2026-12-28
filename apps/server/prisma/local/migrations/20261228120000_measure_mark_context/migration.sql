-- The twin of prisma/migrations/20261228120000_measure_mark_context. The CHECK comes with the last column, so neither table
-- is rebuilt: SQLite keeps it on a line of its own, as init.sql writes it.
-- AlterTable
ALTER TABLE "annotations" ADD COLUMN "context_before" TEXT;
ALTER TABLE "annotations" ADD COLUMN "context_after" TEXT;
ALTER TABLE "annotations" ADD COLUMN "text_hash" TEXT
CONSTRAINT "annotations_context_check" CHECK (("context_before" IS NULL) = ("text_hash" IS NULL) AND ("context_after" IS NULL) = ("text_hash" IS NULL) AND ("text_hash" IS NULL OR length("text_hash") = 64));

-- AlterTable
ALTER TABLE "highlights" ADD COLUMN "context_before" TEXT;
ALTER TABLE "highlights" ADD COLUMN "context_after" TEXT;
ALTER TABLE "highlights" ADD COLUMN "text_hash" TEXT
CONSTRAINT "highlights_context_check" CHECK (("context_before" IS NULL) = ("text_hash" IS NULL) AND ("context_after" IS NULL) = ("text_hash" IS NULL) AND ("text_hash" IS NULL OR length("text_hash") = 64));
