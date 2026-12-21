-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_work_fee_documents" (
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
    "withholding" BOOLEAN NOT NULL DEFAULT false,
    "stamp" BOOLEAN NOT NULL DEFAULT true,
    "general_expenses_bp" INTEGER,
    "cpa_bp" INTEGER,
    "vat_bp" INTEGER,
    "withholding_bp" INTEGER,
    "tax_regime" TEXT,
    "lines_json" TEXT,
    "total_cents" INTEGER,
    "net_cents" INTEGER,
    "advance" BOOLEAN NOT NULL DEFAULT false,
    "settled_cents" INTEGER NOT NULL DEFAULT 0,
    "deductions_json" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_fee_documents_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_proforma_id_fkey" FOREIGN KEY ("proforma_id") REFERENCES "work_fee_documents" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_recipient_subject_id_fkey" FOREIGN KEY ("recipient_subject_id") REFERENCES "work_subjects" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_kind_check" CHECK ("kind" IN ('proforma', 'invoice')),
    CONSTRAINT "work_fee_documents_percentages_check" CHECK (("general_expenses_bp" IS NULL OR "general_expenses_bp" BETWEEN 0 AND 10000) AND ("cpa_bp" IS NULL OR "cpa_bp" BETWEEN 0 AND 10000) AND ("vat_bp" IS NULL OR "vat_bp" BETWEEN 0 AND 10000) AND ("withholding_bp" IS NULL OR "withholding_bp" BETWEEN 0 AND 10000)),
    CONSTRAINT "work_fee_documents_tax_regime_check" CHECK ("tax_regime" IS NULL OR "tax_regime" IN ('ordinary', 'flat_rate')),
    CONSTRAINT "work_fee_documents_totals_check" CHECK (("total_cents" IS NULL OR "total_cents" >= 0) AND ("net_cents" IS NULL OR "net_cents" >= 0) AND "settled_cents" >= 0),
    CONSTRAINT "work_fee_documents_status_check" CHECK ("status" IN ('draft', 'issued')),
    CONSTRAINT "work_fee_documents_amount_check" CHECK ("amount_cents" IS NULL OR "amount_cents" >= 0),
    CONSTRAINT "work_fee_documents_proforma_check" CHECK ("proforma_id" IS NULL OR ("kind" = 'invoice' AND "proforma_id" <> "id"))
);
INSERT INTO "new_work_fee_documents" ("amount_cents", "created_at", "deleted_at", "id", "invoice_number", "invoiced_on", "issued_on", "kind", "notes", "number", "practice_id", "proforma_id", "reason", "recipient_subject_id", "register_id", "seq", "status", "updated_at", "version") SELECT "amount_cents", "created_at", "deleted_at", "id", "invoice_number", "invoiced_on", "issued_on", "kind", "notes", "number", "practice_id", "proforma_id", "reason", "recipient_subject_id", "register_id", "seq", "status", "updated_at", "version" FROM "work_fee_documents";
DROP TABLE "work_fee_documents";
ALTER TABLE "new_work_fee_documents" RENAME TO "work_fee_documents";
CREATE INDEX "work_fee_documents_register_id_status_idx" ON "work_fee_documents"("register_id", "status");
CREATE INDEX "work_fee_documents_proforma_id_idx" ON "work_fee_documents"("proforma_id");
CREATE INDEX "work_fee_documents_recipient_subject_id_idx" ON "work_fee_documents"("recipient_subject_id");
CREATE UNIQUE INDEX "work_fee_documents_practice_id_seq_key" ON "work_fee_documents"("practice_id", "seq");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- By hand (T169): a document issued before the lines has one amount, which is its total and its net.
UPDATE "work_fee_documents" SET "total_cents" = COALESCE("amount_cents", 0), "net_cents" = COALESCE("amount_cents", 0) WHERE "status" = 'issued';
