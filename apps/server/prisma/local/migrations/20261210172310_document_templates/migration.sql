-- AlterTable
ALTER TABLE "work_members" ADD COLUMN "address" TEXT;
ALTER TABLE "work_members" ADD COLUMN "bar" TEXT;
ALTER TABLE "work_members" ADD COLUMN "pec" TEXT;
ALTER TABLE "work_members" ADD COLUMN "phone" TEXT;
ALTER TABLE "work_members" ADD COLUMN "tax_code" TEXT;
ALTER TABLE "work_members" ADD COLUMN "title" TEXT;
ALTER TABLE "work_members" ADD COLUMN "vat_number" TEXT;

-- AlterTable
ALTER TABLE "work_document_versions" ADD COLUMN "template_id" TEXT;
ALTER TABLE "work_document_versions" ADD COLUMN "template_key" TEXT;
ALTER TABLE "work_document_versions" ADD COLUMN "template_number" INTEGER;

-- CreateTable
CREATE TABLE "work_document_templates" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "folder" TEXT NOT NULL DEFAULT '',
    "letterhead" BOOLEAN NOT NULL DEFAULT false,
    "copied_from" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_document_templates_name_check" CHECK (length("name") BETWEEN 1 AND 120 AND instr("name", char(0)) = 0),
    CONSTRAINT "work_document_templates_folder_check" CHECK (length("folder") <= 200 AND instr("folder", char(0)) = 0)
);

-- CreateTable
CREATE TABLE "work_document_template_versions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "template_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "body" JSONB NOT NULL,
    "member_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_document_template_versions_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "work_document_templates" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_document_template_versions_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_document_template_versions_number_check" CHECK ("number" >= 1)
);

-- CreateTable
CREATE TABLE "work_letterheads" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "above" JSONB NOT NULL DEFAULT '[]',
    "below" JSONB NOT NULL DEFAULT '[]',
    "logo" BLOB,
    "logo_type" TEXT,
    "logo_place" TEXT NOT NULL DEFAULT 'left',
    "page_numbers" BOOLEAN NOT NULL DEFAULT false,
    "font" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "spacing" TEXT NOT NULL,
    "margins" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_letterheads_logo_check" CHECK (("logo" IS NULL) = ("logo_type" IS NULL) AND ("logo" IS NULL OR length("logo") <= 1048576)),
    CONSTRAINT "work_letterheads_size_check" CHECK ("size" BETWEEN 10 AND 14)
);

-- CreateIndex
CREATE INDEX "work_document_template_versions_member_id_idx" ON "work_document_template_versions"("member_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_document_template_versions_template_id_number_key" ON "work_document_template_versions"("template_id", "number");

-- CreateIndex
CREATE INDEX "work_document_versions_template_id_idx" ON "work_document_versions"("template_id");

