-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_annotations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "norma_key" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "annotation_type" TEXT NOT NULL DEFAULT 'note',
    "text_context" TEXT,
    "position" INTEGER,
    "bookmark_id" TEXT,
    "user_id" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "source_suggestion_id" TEXT,
    "original_author_id" TEXT,
    CONSTRAINT "annotations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "annotations_bookmark_id_fkey" FOREIGN KEY ("bookmark_id") REFERENCES "bookmarks" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "annotations_source_suggestion_id_fkey" FOREIGN KEY ("source_suggestion_id") REFERENCES "environment_suggestions" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "annotations_original_author_id_fkey" FOREIGN KEY ("original_author_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_annotations" ("annotation_type", "bookmark_id", "content", "created_at", "id", "norma_key", "original_author_id", "position", "source_suggestion_id", "text_context", "updated_at", "user_id") SELECT "annotation_type", "bookmark_id", "content", "created_at", "id", "norma_key", "original_author_id", "position", "source_suggestion_id", "text_context", "updated_at", "user_id" FROM "annotations";
DROP TABLE "annotations";
ALTER TABLE "new_annotations" RENAME TO "annotations";
CREATE INDEX "annotations_user_id_idx" ON "annotations"("user_id");
CREATE INDEX "annotations_bookmark_id_idx" ON "annotations"("bookmark_id");
CREATE INDEX "annotations_norma_key_idx" ON "annotations"("norma_key");
CREATE TABLE "new_highlights" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "norma_key" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "color" TEXT DEFAULT 'yellow',
    "start_offset" INTEGER NOT NULL,
    "end_offset" INTEGER NOT NULL,
    "note" TEXT,
    "bookmark_id" TEXT,
    "user_id" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "source_suggestion_id" TEXT,
    "original_author_id" TEXT,
    "created_by_client_id" TEXT,
    "created_by_client_name" TEXT,
    "dossier_item_id" TEXT,
    "assistant_text" TEXT,
    "assistant_start_offset" INTEGER,
    "range_edited_at" DATETIME,
    "range_edited_by" TEXT,
    "assistant_note" TEXT,
    "note_state" TEXT,
    "note_state_changed_at" DATETIME,
    "review_comment" TEXT,
    "note_edited_at" DATETIME,
    "note_edited_by" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'mark',
    CONSTRAINT "highlights_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "highlights_bookmark_id_fkey" FOREIGN KEY ("bookmark_id") REFERENCES "bookmarks" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "highlights_source_suggestion_id_fkey" FOREIGN KEY ("source_suggestion_id") REFERENCES "environment_suggestions" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "highlights_original_author_id_fkey" FOREIGN KEY ("original_author_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "highlights_assistant_mark_check" CHECK ("created_by_client_id" IS NULL OR ("dossier_item_id" IS NOT NULL AND "assistant_text" IS NOT NULL AND "assistant_start_offset" IS NOT NULL)),
    CONSTRAINT "highlights_assistant_note_check" CHECK (("assistant_note" IS NULL OR "created_by_client_id" IS NOT NULL) AND (("note_state" IS NULL) = ("assistant_note" IS NULL))),
    CONSTRAINT "highlights_gloss_colour_check" CHECK (("kind" = 'gloss') = ("color" IS NULL)),
    CONSTRAINT "highlights_gloss_note_check" CHECK ("kind" <> 'gloss' OR ("created_by_client_id" IS NOT NULL AND "note_state" IS NOT NULL AND "note" IS NOT NULL AND length(trim("note")) > 0)),
    CONSTRAINT "highlights_review_comment_check" CHECK ("review_comment" IS NULL OR (length("review_comment") <= 500 AND instr("review_comment", char(0)) = 0))
);
INSERT INTO "new_highlights" ("assistant_note", "assistant_start_offset", "assistant_text", "bookmark_id", "color", "created_at", "created_by_client_id", "created_by_client_name", "dossier_item_id", "end_offset", "id", "kind", "norma_key", "note", "note_edited_at", "note_edited_by", "note_state", "note_state_changed_at", "original_author_id", "range_edited_at", "range_edited_by", "review_comment", "source_suggestion_id", "start_offset", "text", "user_id") SELECT "assistant_note", "assistant_start_offset", "assistant_text", "bookmark_id", "color", "created_at", "created_by_client_id", "created_by_client_name", "dossier_item_id", "end_offset", "id", "kind", "norma_key", "note", "note_edited_at", "note_edited_by", "note_state", "note_state_changed_at", "original_author_id", "range_edited_at", "range_edited_by", "review_comment", "source_suggestion_id", "start_offset", "text", "user_id" FROM "highlights";
DROP TABLE "highlights";
ALTER TABLE "new_highlights" RENAME TO "highlights";
CREATE INDEX "highlights_user_id_idx" ON "highlights"("user_id");
CREATE INDEX "highlights_bookmark_id_idx" ON "highlights"("bookmark_id");
CREATE INDEX "highlights_norma_key_idx" ON "highlights"("norma_key");
CREATE INDEX "highlights_user_id_dossier_item_id_idx" ON "highlights"("user_id", "dossier_item_id");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

