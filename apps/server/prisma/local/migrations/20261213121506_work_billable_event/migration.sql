-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
-- By hand (T169): SQLite adds a column but not a CHECK, and the kind of an entry gains «fee», so work_entries and
-- work_practices are rebuilt with the CHECKs of prisma/local/checks.sql, as Prisma rebuilds a table it redefines.
CREATE TABLE "new_work_practices" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "dossier_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "client" TEXT,
    "counterparty" TEXT,
    "counterparty_lawyer" TEXT,
    "counterparty_lawyer_pec" TEXT,
    "responsible" TEXT,
    "collaborator" TEXT,
    "responsible_member_id" TEXT,
    "collaborator_member_id" TEXT,
    "visibility" TEXT NOT NULL DEFAULT 'firm',
    "group_id" TEXT,
    "mirror_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "outcome" TEXT,
    "quote_status" TEXT,
    "quote_amount_cents" INTEGER,
    "notes" TEXT,
    "insolvency_procedure" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    "hourly_rate_cents" INTEGER,
    "billing_mode" TEXT,
    CONSTRAINT "work_practices_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_practices_dossier_id_fkey" FOREIGN KEY ("dossier_id") REFERENCES "dossiers" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_practices_responsible_member_id_fkey" FOREIGN KEY ("responsible_member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_practices_collaborator_member_id_fkey" FOREIGN KEY ("collaborator_member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_practices_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "work_groups" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_practices_status_check" CHECK ("status" IN ('active', 'in_decision', 'waiting', 'suspended', 'closed')),
    CONSTRAINT "work_practices_quote_status_check" CHECK ("quote_status" IS NULL OR "quote_status" IN ('to_do', 'sent', 'accepted', 'not_needed')),
    CONSTRAINT "work_practices_quote_amount_check" CHECK ("quote_amount_cents" IS NULL OR "quote_amount_cents" >= 0),
    CONSTRAINT "work_practices_visibility_check" CHECK ("visibility" IN ('firm', 'group', 'own')),
    CONSTRAINT "work_practices_group_visibility_check" CHECK (("visibility" = 'group') = ("group_id" IS NOT NULL)),
    CONSTRAINT "work_practices_billing_mode_check" CHECK ("billing_mode" IS NULL OR "billing_mode" IN ('hourly', 'flat', 'per_act'))
);
INSERT INTO "new_work_practices" ("id", "register_id", "dossier_id", "code", "client", "counterparty", "counterparty_lawyer", "counterparty_lawyer_pec", "responsible", "collaborator", "responsible_member_id", "collaborator_member_id", "visibility", "group_id", "mirror_id", "status", "outcome", "quote_status", "quote_amount_cents", "notes", "insolvency_procedure", "version", "created_at", "updated_at", "deleted_at", "hourly_rate_cents") SELECT "id", "register_id", "dossier_id", "code", "client", "counterparty", "counterparty_lawyer", "counterparty_lawyer_pec", "responsible", "collaborator", "responsible_member_id", "collaborator_member_id", "visibility", "group_id", "mirror_id", "status", "outcome", "quote_status", "quote_amount_cents", "notes", "insolvency_procedure", "version", "created_at", "updated_at", "deleted_at", "hourly_rate_cents" FROM "work_practices";
DROP TABLE "work_practices";
ALTER TABLE "new_work_practices" RENAME TO "work_practices";
CREATE UNIQUE INDEX "work_practices_mirror_id_key" ON "work_practices"("mirror_id");
CREATE INDEX "work_practices_dossier_id_idx" ON "work_practices"("dossier_id");
CREATE INDEX "work_practices_responsible_member_id_idx" ON "work_practices"("responsible_member_id");
CREATE INDEX "work_practices_collaborator_member_id_idx" ON "work_practices"("collaborator_member_id");
CREATE INDEX "work_practices_group_id_idx" ON "work_practices"("group_id");
CREATE UNIQUE INDEX "work_practices_register_id_dossier_id_key" ON "work_practices"("register_id", "dossier_id");
CREATE UNIQUE INDEX "work_practices_register_id_code_key" ON "work_practices"("register_id", "code");
CREATE TABLE "new_work_entries" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "practice_id" TEXT NOT NULL,
    "proceeding_id" TEXT,
    "event_id" TEXT,
    "kind" TEXT NOT NULL,
    "expense_kind" TEXT,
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
    CONSTRAINT "work_entries_kind_check" CHECK ("kind" IN ('time', 'expense', 'fee')),
    CONSTRAINT "work_entries_fee_check" CHECK ("kind" <> 'fee' OR ("amount_cents" IS NOT NULL AND "amount_cents" > 0 AND "minutes" IS NULL AND "rate_cents" IS NULL)),
    CONSTRAINT "work_entries_expense_kind_check" CHECK ("expense_kind" IS NULL OR ("kind" = 'expense' AND "expense_kind" IN ('exempt', 'taxable'))),
    CONSTRAINT "work_entries_time_check" CHECK ("kind" <> 'time' OR ("minutes" IS NOT NULL AND "minutes" >= 1 AND "minutes" <= 1440 AND "amount_cents" IS NULL)),
    CONSTRAINT "work_entries_expense_check" CHECK ("kind" <> 'expense' OR ("amount_cents" IS NOT NULL AND "amount_cents" > 0 AND "minutes" IS NULL AND "rate_cents" IS NULL)),
    CONSTRAINT "work_entries_rate_check" CHECK ("rate_cents" IS NULL OR "rate_cents" >= 0)
);
INSERT INTO "new_work_entries" ("id", "register_id", "practice_id", "proceeding_id", "event_id", "kind", "date", "minutes", "amount_cents", "rate_cents", "member_id", "description", "billable", "fee_document_id", "version", "created_at", "updated_at", "deleted_at") SELECT "id", "register_id", "practice_id", "proceeding_id", "event_id", "kind", "date", "minutes", "amount_cents", "rate_cents", "member_id", "description", "billable", "fee_document_id", "version", "created_at", "updated_at", "deleted_at" FROM "work_entries";
DROP TABLE "work_entries";
ALTER TABLE "new_work_entries" RENAME TO "work_entries";
CREATE INDEX "work_entries_register_id_date_idx" ON "work_entries"("register_id", "date");
CREATE INDEX "work_entries_practice_id_date_idx" ON "work_entries"("practice_id", "date");
CREATE INDEX "work_entries_member_id_date_idx" ON "work_entries"("member_id", "date");
CREATE INDEX "work_entries_fee_document_id_idx" ON "work_entries"("fee_document_id");
CREATE INDEX "work_entries_proceeding_id_idx" ON "work_entries"("proceeding_id");
CREATE INDEX "work_entries_event_id_idx" ON "work_entries"("event_id");
CREATE TABLE "new_work_organisations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "tax_regime" TEXT NOT NULL DEFAULT 'ordinary',
    "general_expenses_bp" INTEGER NOT NULL DEFAULT 1500,
    "cpa_bp" INTEGER NOT NULL DEFAULT 400,
    "vat_bp" INTEGER NOT NULL DEFAULT 2200,
    "withholding_bp" INTEGER NOT NULL DEFAULT 2000,
    "billing_mode" TEXT NOT NULL DEFAULT 'hourly',
    "time_tracking" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_organisations_name_check" CHECK (instr("name", char(0)) = 0 AND length(trim("name", char(9, 10, 11, 12, 13, 32, 133, 160, 8203, 8232, 8233, 12288, 65279))) > 0 AND "name" GLOB '*[^ -/:-@[-`{-~]*'),
    CONSTRAINT "work_organisations_tax_regime_check" CHECK ("tax_regime" IN ('ordinary', 'flat_rate')),
    CONSTRAINT "work_organisations_billing_mode_check" CHECK ("billing_mode" IN ('hourly', 'flat', 'per_act')),
    CONSTRAINT "work_organisations_percentages_check" CHECK ("general_expenses_bp" BETWEEN 0 AND 10000 AND "cpa_bp" BETWEEN 0 AND 10000 AND "vat_bp" BETWEEN 0 AND 10000 AND "withholding_bp" BETWEEN 0 AND 10000)
);
INSERT INTO "new_work_organisations" ("created_at", "id", "name", "updated_at", "version") SELECT "created_at", "id", "name", "updated_at", "version" FROM "work_organisations";
DROP TABLE "work_organisations";
ALTER TABLE "new_work_organisations" RENAME TO "work_organisations";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

