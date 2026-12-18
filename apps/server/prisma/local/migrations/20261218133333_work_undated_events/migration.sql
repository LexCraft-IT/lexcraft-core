-- The CHECK on a work event's dates becomes «not both» (T199): an event may have a date written by hand, or be computed
-- from another event with a rule, or have neither: an undated event, which raises the «Senza data» alert. The old rule
-- (exactly one of the two) is replaced by `work_events_date_origin_check`; the other CHECKs, the links and the indexes are
-- as they were. No schema.prisma change: SQLite adds or changes a CHECK only by rebuilding the table, so the table is
-- rebuilt by hand, every row copied whole.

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
    CONSTRAINT "work_events_date_origin_check" CHECK (NOT ("date" IS NOT NULL AND "origin_event_id" IS NOT NULL)),
    CONSTRAINT "work_events_origin_rule_check" CHECK (("origin_event_id" IS NULL) = ("rule_code" IS NULL)),
    CONSTRAINT "work_events_not_own_origin_check" CHECK ("origin_event_id" IS NULL OR "origin_event_id" <> "id"),
    CONSTRAINT "work_events_override_check" CHECK ("manual_override" IS NULL OR "origin_event_id" IS NOT NULL),
    CONSTRAINT "work_events_time_with_date_check" CHECK ("time" IS NULL OR "date" IS NOT NULL),
    CONSTRAINT "work_events_notice_days_check" CHECK ("notice_days" IS NULL OR "notice_days" >= 0),
    CONSTRAINT "work_events_amounts_check" CHECK (("expected_amount_cents" IS NULL OR "expected_amount_cents" >= 0) AND ("paid_amount_cents" IS NULL OR "paid_amount_cents" >= 0))
);
INSERT INTO "new_work_events" ("id", "register_id", "proceeding_id", "code", "type", "title", "date", "time", "origin_event_id", "rule_code", "manual_override", "computed_date", "computed_by", "mode", "peremptory", "responsible", "responsible_member_id", "notice_days", "to_verify", "notes", "status", "done_date", "recheck_on", "hearing_outcome", "channel", "receipts_complete", "receipts_anomaly", "receipts_archived", "receipts_archived_on", "received_at_time", "expected_amount_cents", "paid_amount_cents", "version", "created_at", "updated_at", "deleted_at") SELECT "id", "register_id", "proceeding_id", "code", "type", "title", "date", "time", "origin_event_id", "rule_code", "manual_override", "computed_date", "computed_by", "mode", "peremptory", "responsible", "responsible_member_id", "notice_days", "to_verify", "notes", "status", "done_date", "recheck_on", "hearing_outcome", "channel", "receipts_complete", "receipts_anomaly", "receipts_archived", "receipts_archived_on", "received_at_time", "expected_amount_cents", "paid_amount_cents", "version", "created_at", "updated_at", "deleted_at" FROM "work_events";
DROP TABLE "work_events";
ALTER TABLE "new_work_events" RENAME TO "work_events";
CREATE INDEX "work_events_proceeding_id_idx" ON "work_events"("proceeding_id");
CREATE INDEX "work_events_origin_event_id_idx" ON "work_events"("origin_event_id");
CREATE INDEX "work_events_register_id_date_idx" ON "work_events"("register_id", "date");
CREATE INDEX "work_events_responsible_member_id_idx" ON "work_events"("responsible_member_id");
CREATE UNIQUE INDEX "work_events_register_id_code_key" ON "work_events"("register_id", "code");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
