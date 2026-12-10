-- CreateTable
CREATE TABLE "work_documents" (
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
    CONSTRAINT "work_documents_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_documents_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_documents_proceeding_id_fkey" FOREIGN KEY ("proceeding_id") REFERENCES "work_proceedings" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_documents_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "work_events" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_documents_name_check" CHECK (length("name") BETWEEN 1 AND 255 AND instr("name", char(0)) = 0),
    CONSTRAINT "work_documents_folder_check" CHECK (length("folder") <= 200 AND instr("folder", char(0)) = 0)
);

-- CreateTable
CREATE TABLE "work_document_versions" (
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
    CONSTRAINT "work_document_versions_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_document_versions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "work_documents" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_document_versions_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_document_versions_number_check" CHECK ("number" >= 1),
    CONSTRAINT "work_document_versions_size_check" CHECK ("size" >= 1 AND "size" <= 104857600),
    CONSTRAINT "work_document_versions_preview_check" CHECK ("preview" IS NULL OR "preview" IN ('pdf', 'image', 'docx')),
    CONSTRAINT "work_document_versions_pixels_check" CHECK ("pixels" IS NULL OR "pixels" >= 1)
);

-- CreateIndex
CREATE INDEX "work_documents_practice_id_date_idx" ON "work_documents"("practice_id", "date");

-- CreateIndex
CREATE INDEX "work_documents_register_id_date_idx" ON "work_documents"("register_id", "date");

-- CreateIndex
CREATE INDEX "work_documents_proceeding_id_idx" ON "work_documents"("proceeding_id");

-- CreateIndex
CREATE INDEX "work_documents_event_id_idx" ON "work_documents"("event_id");

-- CreateIndex
CREATE INDEX "work_document_versions_register_id_idx" ON "work_document_versions"("register_id");

-- CreateIndex
CREATE INDEX "work_document_versions_member_id_idx" ON "work_document_versions"("member_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_document_versions_document_id_number_key" ON "work_document_versions"("document_id", "number");

