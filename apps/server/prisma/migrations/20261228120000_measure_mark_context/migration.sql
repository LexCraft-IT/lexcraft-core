-- Marks on a measure of an authority (docs/superpowers/specs/2026-12-28-marks-on-every-act-design.md §4): the text on
-- each side of a mark's words, and the SHA-256 of the projection it was made on, so that it can be found again when the
-- authority changes the page. Additive only: every existing row keeps the three empty, as every mark on an article or
-- a decision will. The CHECKs are here, not in the Prisma model: all three or none (an empty context, at an edge of
-- the text, is not a missing one).

-- AlterTable
ALTER TABLE "annotations" ADD COLUMN     "context_before" TEXT,
ADD COLUMN     "context_after" TEXT,
ADD COLUMN     "text_hash" TEXT,
ADD CONSTRAINT "annotations_context_check" CHECK (
    ("context_before" IS NULL) = ("text_hash" IS NULL) AND ("context_after" IS NULL) = ("text_hash" IS NULL)
    AND ("text_hash" IS NULL OR length("text_hash") = 64)
);

-- AlterTable
ALTER TABLE "highlights" ADD COLUMN     "context_before" TEXT,
ADD COLUMN     "context_after" TEXT,
ADD COLUMN     "text_hash" TEXT,
ADD CONSTRAINT "highlights_context_check" CHECK (
    ("context_before" IS NULL) = ("text_hash" IS NULL) AND ("context_after" IS NULL) = ("text_hash" IS NULL)
    AND ("text_hash" IS NULL OR length("text_hash") = 64)
);
