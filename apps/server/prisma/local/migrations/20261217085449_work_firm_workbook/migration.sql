-- CreateTable
CREATE TABLE "work_quotes" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "practice_id" TEXT NOT NULL,
    "proceeding_id" TEXT,
    "number" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "date" TEXT,
    "description" TEXT,
    "amount_cents" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'to_do',
    "due_on" TEXT,
    "responsible_member_id" TEXT,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_quotes_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_quotes_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_quotes_proceeding_id_fkey" FOREIGN KEY ("proceeding_id") REFERENCES "work_proceedings" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_quotes_responsible_member_id_fkey" FOREIGN KEY ("responsible_member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_quotes_status_check" CHECK ("status" IN ('to_do', 'sent', 'accepted', 'rejected')),
    CONSTRAINT "work_quotes_amount_check" CHECK ("amount_cents" IS NULL OR "amount_cents" >= 0),
    CONSTRAINT "work_quotes_seq_check" CHECK ("seq" >= 1),
    CONSTRAINT "work_quotes_day_format_check" CHECK (("date" IS NULL OR ("date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("date") IS "date")) AND ("due_on" IS NULL OR ("due_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("due_on") IS "due_on")))
);

-- CreateTable
CREATE TABLE "work_insolvencies" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "proceeding_id" TEXT NOT NULL,
    "procedure_type" TEXT,
    "rank" TEXT,
    "claim_status" TEXT,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_insolvencies_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_insolvencies_proceeding_id_fkey" FOREIGN KEY ("proceeding_id") REFERENCES "work_proceedings" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_insolvencies_claim_status_check" CHECK ("claim_status" IS NULL OR "claim_status" IN ('to_file', 'filed', 'late_to_file', 'late_filed', 'admitted', 'partly_admitted', 'excluded', 'closed'))
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_work_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "proceeding_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "date" TEXT,
    "time" TEXT,
    "origin_event_id" TEXT,
    "rule_code" TEXT,
    "manual_override" TEXT,
    "computed_date" TEXT,
    "computed_by" TEXT,
    "mode" TEXT,
    "peremptory" BOOLEAN NOT NULL DEFAULT false,
    "responsible" TEXT,
    "responsible_member_id" TEXT,
    "notice_days" INTEGER,
    "to_verify" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'to_do',
    "done_date" TEXT,
    "recheck_on" TEXT,
    "hearing_outcome" TEXT,
    "channel" TEXT,
    "receipts_complete" BOOLEAN NOT NULL DEFAULT false,
    "receipts_anomaly" BOOLEAN NOT NULL DEFAULT false,
    "receipts_archived" BOOLEAN NOT NULL DEFAULT false,
    "receipts_archived_on" TEXT,
    "received_at_time" TEXT,
    "expected_amount_cents" INTEGER,
    "paid_amount_cents" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_events_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_events_proceeding_id_fkey" FOREIGN KEY ("proceeding_id") REFERENCES "work_proceedings" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_events_origin_event_id_fkey" FOREIGN KEY ("origin_event_id") REFERENCES "work_events" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_events_responsible_member_id_fkey" FOREIGN KEY ("responsible_member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_events_type_check" CHECK ("type" IN ('hearing', 'deadline', 'check')),
    CONSTRAINT "work_events_status_check" CHECK ("status" IN ('to_do', 'draft', 'done', 'filed', 'accepted', 'held', 'postponed', 'not_due')),
    CONSTRAINT "work_events_mode_check" CHECK ("mode" IS NULL OR "mode" IN ('in_person', 'written', 'remote')),
    CONSTRAINT "work_events_channel_check" CHECK ("channel" IS NULL OR "channel" IN ('telematic', 'pec', 'unep', 'other')),
    CONSTRAINT "work_events_day_format_check" CHECK (("date" IS NULL OR ("date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("date") IS "date")) AND ("computed_date" IS NULL OR ("computed_date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("computed_date") IS "computed_date")) AND ("manual_override" IS NULL OR ("manual_override" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("manual_override") IS "manual_override")) AND ("done_date" IS NULL OR ("done_date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("done_date") IS "done_date")) AND ("recheck_on" IS NULL OR ("recheck_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("recheck_on") IS "recheck_on")) AND ("receipts_archived_on" IS NULL OR ("receipts_archived_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("receipts_archived_on") IS "receipts_archived_on"))),
    CONSTRAINT "work_events_time_format_check" CHECK (("time" IS NULL OR "time" GLOB '[01][0-9]:[0-5][0-9]' OR "time" GLOB '2[0-3]:[0-5][0-9]') AND ("received_at_time" IS NULL OR "received_at_time" GLOB '[01][0-9]:[0-5][0-9]' OR "received_at_time" GLOB '2[0-3]:[0-5][0-9]')),
    CONSTRAINT "work_events_date_xor_check" CHECK (("date" IS NOT NULL) <> ("origin_event_id" IS NOT NULL)),
    CONSTRAINT "work_events_origin_rule_check" CHECK (("origin_event_id" IS NULL) = ("rule_code" IS NULL)),
    CONSTRAINT "work_events_not_own_origin_check" CHECK ("origin_event_id" IS NULL OR "origin_event_id" <> "id"),
    CONSTRAINT "work_events_override_check" CHECK ("manual_override" IS NULL OR "origin_event_id" IS NOT NULL),
    CONSTRAINT "work_events_time_with_date_check" CHECK ("time" IS NULL OR "date" IS NOT NULL),
    CONSTRAINT "work_events_notice_days_check" CHECK ("notice_days" IS NULL OR "notice_days" >= 0),
    CONSTRAINT "work_events_amounts_check" CHECK (("expected_amount_cents" IS NULL OR "expected_amount_cents" >= 0) AND ("paid_amount_cents" IS NULL OR "paid_amount_cents" >= 0))
);
INSERT INTO "new_work_events" ("channel", "code", "computed_by", "computed_date", "created_at", "date", "deleted_at", "done_date", "expected_amount_cents", "hearing_outcome", "id", "manual_override", "mode", "notes", "notice_days", "origin_event_id", "paid_amount_cents", "peremptory", "proceeding_id", "receipts_archived", "receipts_archived_on", "receipts_complete", "received_at_time", "recheck_on", "register_id", "responsible", "responsible_member_id", "rule_code", "status", "time", "title", "to_verify", "type", "updated_at", "version") SELECT "channel", "code", "computed_by", "computed_date", "created_at", "date", "deleted_at", "done_date", "expected_amount_cents", "hearing_outcome", "id", "manual_override", "mode", "notes", "notice_days", "origin_event_id", "paid_amount_cents", "peremptory", "proceeding_id", "receipts_archived", "receipts_archived_on", "receipts_complete", "received_at_time", "recheck_on", "register_id", "responsible", "responsible_member_id", "rule_code", "status", "time", "title", "to_verify", "type", "updated_at", "version" FROM "work_events";
DROP TABLE "work_events";
ALTER TABLE "new_work_events" RENAME TO "work_events";
CREATE INDEX "work_events_proceeding_id_idx" ON "work_events"("proceeding_id");
CREATE INDEX "work_events_origin_event_id_idx" ON "work_events"("origin_event_id");
CREATE INDEX "work_events_register_id_date_idx" ON "work_events"("register_id", "date");
CREATE INDEX "work_events_responsible_member_id_idx" ON "work_events"("responsible_member_id");
CREATE UNIQUE INDEX "work_events_register_id_code_key" ON "work_events"("register_id", "code");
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
    "proceeding_id" TEXT,
    "due_on" TEXT,
    "responsible_member_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_fee_documents_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_proforma_id_fkey" FOREIGN KEY ("proforma_id") REFERENCES "work_fee_documents" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_recipient_subject_id_fkey" FOREIGN KEY ("recipient_subject_id") REFERENCES "work_subjects" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_proceeding_id_fkey" FOREIGN KEY ("proceeding_id") REFERENCES "work_proceedings" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_responsible_member_id_fkey" FOREIGN KEY ("responsible_member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_fee_documents_kind_check" CHECK ("kind" IN ('proforma', 'invoice')),
    CONSTRAINT "work_fee_documents_percentages_check" CHECK (("general_expenses_bp" IS NULL OR "general_expenses_bp" BETWEEN 0 AND 10000) AND ("cpa_bp" IS NULL OR "cpa_bp" BETWEEN 0 AND 10000) AND ("vat_bp" IS NULL OR "vat_bp" BETWEEN 0 AND 10000) AND ("withholding_bp" IS NULL OR "withholding_bp" BETWEEN 0 AND 10000)),
    CONSTRAINT "work_fee_documents_tax_regime_check" CHECK ("tax_regime" IS NULL OR "tax_regime" IN ('ordinary', 'flat_rate')),
    CONSTRAINT "work_fee_documents_totals_check" CHECK (("total_cents" IS NULL OR "total_cents" >= 0) AND ("net_cents" IS NULL OR "net_cents" >= 0) AND "settled_cents" >= 0),
    CONSTRAINT "work_fee_documents_status_check" CHECK ("status" IN ('draft', 'issued', 'cancelled')),
    CONSTRAINT "work_fee_documents_due_on_check" CHECK ("due_on" IS NULL OR ("due_on" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("due_on") IS "due_on")),
    CONSTRAINT "work_fee_documents_amount_check" CHECK ("amount_cents" IS NULL OR "amount_cents" >= 0),
    CONSTRAINT "work_fee_documents_proforma_check" CHECK ("proforma_id" IS NULL OR ("kind" = 'invoice' AND "proforma_id" <> "id"))
);
INSERT INTO "new_work_fee_documents" ("advance", "amount_cents", "cpa_bp", "created_at", "deductions_json", "deleted_at", "general_expenses_bp", "id", "invoice_number", "invoiced_on", "issued_on", "kind", "lines_json", "net_cents", "notes", "number", "practice_id", "proforma_id", "reason", "recipient_subject_id", "register_id", "seq", "settled_cents", "stamp", "status", "tax_regime", "total_cents", "updated_at", "vat_bp", "version", "withholding", "withholding_bp") SELECT "advance", "amount_cents", "cpa_bp", "created_at", "deductions_json", "deleted_at", "general_expenses_bp", "id", "invoice_number", "invoiced_on", "issued_on", "kind", "lines_json", "net_cents", "notes", "number", "practice_id", "proforma_id", "reason", "recipient_subject_id", "register_id", "seq", "settled_cents", "stamp", "status", "tax_regime", "total_cents", "updated_at", "vat_bp", "version", "withholding", "withholding_bp" FROM "work_fee_documents";
DROP TABLE "work_fee_documents";
ALTER TABLE "new_work_fee_documents" RENAME TO "work_fee_documents";
CREATE INDEX "work_fee_documents_register_id_status_idx" ON "work_fee_documents"("register_id", "status");
CREATE INDEX "work_fee_documents_proforma_id_idx" ON "work_fee_documents"("proforma_id");
CREATE INDEX "work_fee_documents_recipient_subject_id_idx" ON "work_fee_documents"("recipient_subject_id");
CREATE INDEX "work_fee_documents_proceeding_id_idx" ON "work_fee_documents"("proceeding_id");
CREATE INDEX "work_fee_documents_responsible_member_id_idx" ON "work_fee_documents"("responsible_member_id");
CREATE UNIQUE INDEX "work_fee_documents_practice_id_seq_key" ON "work_fee_documents"("practice_id", "seq");
-- By hand (T199): SQLite adds a CHECK no other way, and the practice's quote status gains «rejected» and a party's
-- role «trustee», so work_practices and work_parties are rebuilt with the CHECKs of prisma/local/checks.sql, as
-- Prisma rebuilds a table it redefines.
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
    CONSTRAINT "work_practices_quote_status_check" CHECK ("quote_status" IS NULL OR "quote_status" IN ('to_do', 'sent', 'accepted', 'rejected', 'not_needed')),
    CONSTRAINT "work_practices_quote_amount_check" CHECK ("quote_amount_cents" IS NULL OR "quote_amount_cents" >= 0),
    CONSTRAINT "work_practices_visibility_check" CHECK ("visibility" IN ('firm', 'group', 'own')),
    CONSTRAINT "work_practices_group_visibility_check" CHECK (("visibility" = 'group') = ("group_id" IS NOT NULL)),
    CONSTRAINT "work_practices_billing_mode_check" CHECK ("billing_mode" IS NULL OR "billing_mode" IN ('hourly', 'flat', 'per_act'))
);
INSERT INTO "new_work_practices" ("id", "register_id", "dossier_id", "code", "client", "counterparty", "counterparty_lawyer", "counterparty_lawyer_pec", "responsible", "collaborator", "responsible_member_id", "collaborator_member_id", "visibility", "group_id", "mirror_id", "status", "outcome", "quote_status", "quote_amount_cents", "notes", "insolvency_procedure", "version", "created_at", "updated_at", "deleted_at", "hourly_rate_cents", "billing_mode") SELECT "id", "register_id", "dossier_id", "code", "client", "counterparty", "counterparty_lawyer", "counterparty_lawyer_pec", "responsible", "collaborator", "responsible_member_id", "collaborator_member_id", "visibility", "group_id", "mirror_id", "status", "outcome", "quote_status", "quote_amount_cents", "notes", "insolvency_procedure", "version", "created_at", "updated_at", "deleted_at", "hourly_rate_cents", "billing_mode" FROM "work_practices";
DROP TABLE "work_practices";
ALTER TABLE "new_work_practices" RENAME TO "work_practices";
CREATE UNIQUE INDEX "work_practices_mirror_id_key" ON "work_practices"("mirror_id");
CREATE INDEX "work_practices_dossier_id_idx" ON "work_practices"("dossier_id");
CREATE INDEX "work_practices_responsible_member_id_idx" ON "work_practices"("responsible_member_id");
CREATE INDEX "work_practices_collaborator_member_id_idx" ON "work_practices"("collaborator_member_id");
CREATE INDEX "work_practices_group_id_idx" ON "work_practices"("group_id");
CREATE UNIQUE INDEX "work_practices_register_id_dossier_id_key" ON "work_practices"("register_id", "dossier_id");
CREATE UNIQUE INDEX "work_practices_register_id_code_key" ON "work_practices"("register_id", "code");
CREATE TABLE "new_work_parties" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "practice_id" TEXT NOT NULL,
    "proceeding_id" TEXT,
    "subject_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "label" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_parties_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_parties_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_parties_proceeding_id_fkey" FOREIGN KEY ("proceeding_id") REFERENCES "work_proceedings" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_parties_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "work_subjects" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_parties_role_check" CHECK ("role" IN ('client', 'counterparty', 'counterparty_lawyer', 'co_counsel', 'domiciliary', 'judge', 'expert', 'third_party', 'trustee', 'other')),
    CONSTRAINT "work_parties_side_check" CHECK ("side" IN ('ours', 'theirs', 'neutral'))
);
INSERT INTO "new_work_parties" ("id", "register_id", "practice_id", "proceeding_id", "subject_id", "role", "side", "position", "label", "version", "created_at", "updated_at", "deleted_at") SELECT "id", "register_id", "practice_id", "proceeding_id", "subject_id", "role", "side", "position", "label", "version", "created_at", "updated_at", "deleted_at" FROM "work_parties";
DROP TABLE "work_parties";
ALTER TABLE "new_work_parties" RENAME TO "work_parties";
CREATE INDEX "work_parties_practice_id_position_idx" ON "work_parties"("practice_id", "position");
CREATE INDEX "work_parties_proceeding_id_idx" ON "work_parties"("proceeding_id");
CREATE INDEX "work_parties_subject_id_idx" ON "work_parties"("subject_id");
CREATE INDEX "work_parties_register_id_idx" ON "work_parties"("register_id");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "work_quotes_practice_id_idx" ON "work_quotes"("practice_id");

-- CreateIndex
CREATE INDEX "work_quotes_proceeding_id_idx" ON "work_quotes"("proceeding_id");

-- CreateIndex
CREATE INDEX "work_quotes_responsible_member_id_idx" ON "work_quotes"("responsible_member_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_quotes_register_id_number_key" ON "work_quotes"("register_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "work_insolvencies_proceeding_id_key" ON "work_insolvencies"("proceeding_id");

-- CreateIndex
CREATE INDEX "work_insolvencies_register_id_idx" ON "work_insolvencies"("register_id");

