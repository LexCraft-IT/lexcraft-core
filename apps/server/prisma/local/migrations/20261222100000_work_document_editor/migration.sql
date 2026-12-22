-- CreateTable
CREATE TABLE "work_document_drafts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "member_id" TEXT NOT NULL,
    "base_number" INTEGER NOT NULL,
    "file_name" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "wrapped_key" BLOB NOT NULL,
    "session" TEXT NOT NULL,
    "held_until" DATETIME NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_document_drafts_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_document_drafts_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "work_documents" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_document_drafts_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "work_members" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_document_drafts_size_check" CHECK ("size" >= 1 AND "size" <= 104857600),
    CONSTRAINT "work_document_drafts_base_number_check" CHECK ("base_number" >= 1)
);

-- By hand (T189): SQLite adds a CHECK no other way, so work_documents and work_document_versions are rebuilt with the
-- CHECKs of prisma/local/checks.sql, as Prisma rebuilds a table it redefines. Every row is copied; the new columns are null.
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_work_documents" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "practice_id" TEXT NOT NULL,
    "proceeding_id" TEXT,
    "event_id" TEXT,
    "name" TEXT NOT NULL,
    "folder" TEXT NOT NULL DEFAULT '',
    "date" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    "copy_of_id" TEXT,
    "copy_of_number" INTEGER,
    "made_by" TEXT,
    "act_type" TEXT,
    CONSTRAINT "work_documents_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_documents_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_documents_proceeding_id_fkey" FOREIGN KEY ("proceeding_id") REFERENCES "work_proceedings" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_documents_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "work_events" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_documents_name_check" CHECK (length("name") BETWEEN 1 AND 255 AND instr("name", char(0)) = 0),
    CONSTRAINT "work_documents_folder_check" CHECK (length("folder") <= 200 AND instr("folder", char(0)) = 0),
    CONSTRAINT "work_documents_made_by_check" CHECK ("made_by" IS NULL OR "made_by" IN ('annotations', 'pdf')),
    CONSTRAINT "work_documents_act_type_check" CHECK ("act_type" IS NULL OR "act_type" IN ('atto-introduttivo', 'memoria', 'note-127-ter'))
);
INSERT INTO "new_work_documents" ("id", "register_id", "practice_id", "proceeding_id", "event_id", "name", "folder", "date", "version", "created_at", "updated_at", "deleted_at") SELECT "id", "register_id", "practice_id", "proceeding_id", "event_id", "name", "folder", "date", "version", "created_at", "updated_at", "deleted_at" FROM "work_documents";
DROP TABLE "work_documents";
ALTER TABLE "new_work_documents" RENAME TO "work_documents";
CREATE INDEX "work_documents_practice_id_date_idx" ON "work_documents"("practice_id", "date");
CREATE INDEX "work_documents_register_id_date_idx" ON "work_documents"("register_id", "date");
CREATE INDEX "work_documents_proceeding_id_idx" ON "work_documents"("proceeding_id");
CREATE INDEX "work_documents_event_id_idx" ON "work_documents"("event_id");
CREATE UNIQUE INDEX "work_documents_copy_of_id_copy_of_number_made_by_key" ON "work_documents"("copy_of_id", "copy_of_number", "made_by");
CREATE TABLE "new_work_document_versions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "file_name" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "wrapped_key" BLOB NOT NULL,
    "member_id" TEXT,
    "note" TEXT,
    "preview" TEXT,
    "pixels" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "template_id" TEXT,
    "template_key" TEXT,
    "template_number" INTEGER,
    "source" TEXT,
    "base_number" INTEGER,
    "signature" TEXT,
    CONSTRAINT "work_document_versions_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_document_versions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "work_documents" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_document_versions_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_document_versions_number_check" CHECK ("number" >= 1),
    CONSTRAINT "work_document_versions_size_check" CHECK ("size" >= 1 AND "size" <= 104857600),
    CONSTRAINT "work_document_versions_preview_check" CHECK ("preview" IS NULL OR "preview" IN ('pdf', 'image', 'docx')),
    CONSTRAINT "work_document_versions_pixels_check" CHECK ("pixels" IS NULL OR "pixels" >= 1),
    CONSTRAINT "work_document_versions_source_check" CHECK ("source" IS NULL OR "source" IN ('editor-close', 'editor-manual', 'editor-recovered', 'copy', 'signature')),
    CONSTRAINT "work_document_versions_signature_check" CHECK ("signature" IS NULL OR "signature" IN ('pades', 'cades', 'xades'))
);
INSERT INTO "new_work_document_versions" ("id", "register_id", "document_id", "number", "file_name", "size", "sha256", "wrapped_key", "member_id", "note", "preview", "pixels", "version", "created_at", "updated_at", "template_id", "template_key", "template_number") SELECT "id", "register_id", "document_id", "number", "file_name", "size", "sha256", "wrapped_key", "member_id", "note", "preview", "pixels", "version", "created_at", "updated_at", "template_id", "template_key", "template_number" FROM "work_document_versions";
DROP TABLE "work_document_versions";
ALTER TABLE "new_work_document_versions" RENAME TO "work_document_versions";
CREATE INDEX "work_document_versions_template_id_idx" ON "work_document_versions"("template_id");
CREATE INDEX "work_document_versions_register_id_idx" ON "work_document_versions"("register_id");
CREATE INDEX "work_document_versions_member_id_idx" ON "work_document_versions"("member_id");
CREATE UNIQUE INDEX "work_document_versions_document_id_number_key" ON "work_document_versions"("document_id", "number");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "work_document_drafts_register_id_idx" ON "work_document_drafts"("register_id");
CREATE INDEX "work_document_drafts_member_id_idx" ON "work_document_drafts"("member_id");
CREATE UNIQUE INDEX "work_document_drafts_document_id_key" ON "work_document_drafts"("document_id");
