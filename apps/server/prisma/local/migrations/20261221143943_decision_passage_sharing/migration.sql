-- AlterTable
ALTER TABLE "article_threads" ADD COLUMN "passage_check" TEXT;
ALTER TABLE "article_threads" ADD COLUMN "passage_checked_at" DATETIME;
ALTER TABLE "article_threads" ADD COLUMN "passage_label" TEXT;

-- CreateIndex
CREATE INDEX "article_threads_target_kind_passage_checked_at_idx" ON "article_threads"("target_kind", "passage_checked_at");

