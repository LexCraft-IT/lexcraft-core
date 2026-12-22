-- AlterTable
ALTER TABLE "work_practices" ADD COLUMN "hourly_rate_cents" INTEGER;

-- AlterTable
ALTER TABLE "work_members" ADD COLUMN "hourly_rate_cents" INTEGER;

-- CreateTable
CREATE TABLE "work_entries" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "practice_id" TEXT NOT NULL,
    "proceeding_id" TEXT,
    "event_id" TEXT,
    "kind" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "minutes" INTEGER,
    "amount_cents" INTEGER,
    "rate_cents" INTEGER,
    "member_id" TEXT,
    "description" TEXT NOT NULL,
    "billable" BOOLEAN NOT NULL DEFAULT true,
    "fee_document_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_entries_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_entries_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_entries_proceeding_id_fkey" FOREIGN KEY ("proceeding_id") REFERENCES "work_proceedings" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_entries_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "work_events" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_entries_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_entries_fee_document_id_fkey" FOREIGN KEY ("fee_document_id") REFERENCES "work_fee_documents" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_entries_kind_check" CHECK ("kind" IN ('time', 'expense')),
    CONSTRAINT "work_entries_time_check" CHECK ("kind" <> 'time' OR ("minutes" IS NOT NULL AND "minutes" >= 1 AND "minutes" <= 1440 AND "amount_cents" IS NULL)),
    CONSTRAINT "work_entries_expense_check" CHECK ("kind" <> 'expense' OR ("amount_cents" IS NOT NULL AND "amount_cents" > 0 AND "minutes" IS NULL AND "rate_cents" IS NULL)),
    CONSTRAINT "work_entries_rate_check" CHECK ("rate_cents" IS NULL OR "rate_cents" >= 0)
);

-- CreateTable
CREATE TABLE "work_fee_documents" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "practice_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "number" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "proforma_id" TEXT,
    "invoice_number" TEXT,
    "invoiced_on" TEXT,
    "recipient_subject_id" TEXT,
    "reason" TEXT,
    "amount_cents" INTEGER,
    "issued_on" TEXT,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_fee_documents_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_proforma_id_fkey" FOREIGN KEY ("proforma_id") REFERENCES "work_fee_documents" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_recipient_subject_id_fkey" FOREIGN KEY ("recipient_subject_id") REFERENCES "work_subjects" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_kind_check" CHECK ("kind" IN ('proforma', 'invoice')),
    CONSTRAINT "work_fee_documents_status_check" CHECK ("status" IN ('draft', 'issued')),
    CONSTRAINT "work_fee_documents_amount_check" CHECK ("amount_cents" IS NULL OR "amount_cents" >= 0),
    CONSTRAINT "work_fee_documents_proforma_check" CHECK ("proforma_id" IS NULL OR ("kind" = 'invoice' AND "proforma_id" <> "id"))
);

-- CreateTable
CREATE TABLE "work_collections" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "practice_id" TEXT NOT NULL,
    "fee_document_id" TEXT,
    "date" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "note" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_collections_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_collections_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_collections_fee_document_id_fkey" FOREIGN KEY ("fee_document_id") REFERENCES "work_fee_documents" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_collections_amount_check" CHECK ("amount_cents" > 0)
);

-- CreateIndex
CREATE INDEX "work_entries_register_id_date_idx" ON "work_entries"("register_id", "date");

-- CreateIndex
CREATE INDEX "work_entries_practice_id_date_idx" ON "work_entries"("practice_id", "date");

-- CreateIndex
CREATE INDEX "work_entries_member_id_date_idx" ON "work_entries"("member_id", "date");

-- CreateIndex
CREATE INDEX "work_entries_fee_document_id_idx" ON "work_entries"("fee_document_id");

-- CreateIndex
CREATE INDEX "work_entries_proceeding_id_idx" ON "work_entries"("proceeding_id");

-- CreateIndex
CREATE INDEX "work_entries_event_id_idx" ON "work_entries"("event_id");

-- CreateIndex
CREATE INDEX "work_fee_documents_register_id_status_idx" ON "work_fee_documents"("register_id", "status");

-- CreateIndex
CREATE INDEX "work_fee_documents_proforma_id_idx" ON "work_fee_documents"("proforma_id");

-- CreateIndex
CREATE INDEX "work_fee_documents_recipient_subject_id_idx" ON "work_fee_documents"("recipient_subject_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_fee_documents_practice_id_seq_key" ON "work_fee_documents"("practice_id", "seq");

-- CreateIndex
CREATE INDEX "work_collections_practice_id_date_idx" ON "work_collections"("practice_id", "date");

-- CreateIndex
CREATE INDEX "work_collections_register_id_date_idx" ON "work_collections"("register_id", "date");

-- CreateIndex
CREATE INDEX "work_collections_fee_document_id_idx" ON "work_collections"("fee_document_id");

