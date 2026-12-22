-- A passage of a court decision shared with the community (spec 2026-12-21-decision-passages-design):
-- the reader's label for it, and the server's last check of the quotation against the decision's
-- current text (D7). Both only on a decision's glossa that quotes a passage; existing rows stay null.

-- AlterTable
ALTER TABLE "article_threads" ADD COLUMN     "passage_check" TEXT,
ADD COLUMN     "passage_checked_at" TIMESTAMPTZ(6),
ADD COLUMN     "passage_label" TEXT;

-- CreateIndex (the nightly check reads the oldest checks first)
CREATE INDEX "article_threads_target_kind_passage_checked_at_idx" ON "article_threads"("target_kind", "passage_checked_at");

-- Checks (not in Prisma's model)
ALTER TABLE "article_threads" ADD CONSTRAINT "article_threads_passage_label_check"
  CHECK ("passage_label" IS NULL OR "passage_label" IN ('massima', 'principio', 'utile'));

ALTER TABLE "article_threads" ADD CONSTRAINT "article_threads_passage_check_check"
  CHECK ("passage_check" IS NULL OR "passage_check" IN ('present', 'gone', 'unread'));

-- A check has its time, and the time its result.
ALTER TABLE "article_threads" ADD CONSTRAINT "article_threads_passage_check_time_check"
  CHECK (("passage_check" IS NULL) = ("passage_checked_at" IS NULL));

-- Label and check belong to a decision's glossa with a quoted passage.
ALTER TABLE "article_threads" ADD CONSTRAINT "article_threads_passage_sharing_shape_check"
  CHECK (("passage_label" IS NULL AND "passage_check" IS NULL)
    OR ("target_kind" = 'decision' AND "passage_quote" IS NOT NULL));
