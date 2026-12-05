-- CreateTable
CREATE TABLE "work_subjects" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "search_name" TEXT NOT NULL,
    "tax_code" TEXT,
    "vat_number" TEXT,
    "address" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "pec" TEXT,
    "notes" TEXT,
    "merged_into_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_subjects_merged_into_id_fkey" FOREIGN KEY ("merged_into_id") REFERENCES "work_subjects" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_subjects_kind_check" CHECK ("kind" IN ('person', 'organisation')),
    CONSTRAINT "work_subjects_name_check" CHECK (instr("name", char(0)) = 0 AND length(trim("name", char(9, 10, 11, 12, 13, 32, 133, 160, 8203, 8232, 8233, 12288, 65279))) > 0 AND "name" GLOB '*[^ -/:-@[-`{-~]*'),
    CONSTRAINT "work_subjects_tax_code_check" CHECK ("tax_code" IS NULL OR (instr("tax_code", char(0)) = 0 AND ("tax_code" GLOB '[A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9]' OR "tax_code" GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'))),
    CONSTRAINT "work_subjects_vat_number_check" CHECK ("vat_number" IS NULL OR (instr("vat_number", char(0)) = 0 AND "vat_number" GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]')),
    CONSTRAINT "work_subjects_not_merged_into_self_check" CHECK ("merged_into_id" IS NULL OR "merged_into_id" <> "id")
);

-- CreateTable
CREATE TABLE "work_subject_aliases" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "subject_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "search_name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_subject_aliases_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "work_subjects" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_subject_aliases_name_check" CHECK (instr("name", char(0)) = 0 AND length(trim("name", char(9, 10, 11, 12, 13, 32, 133, 160, 8203, 8232, 8233, 12288, 65279))) > 0 AND "name" GLOB '*[^ -/:-@[-`{-~]*')
);

-- CreateTable
CREATE TABLE "work_parties" (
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
    CONSTRAINT "work_parties_role_check" CHECK ("role" IN ('client', 'counterparty', 'counterparty_lawyer', 'co_counsel', 'domiciliary', 'judge', 'expert', 'third_party', 'other')),
    CONSTRAINT "work_parties_side_check" CHECK ("side" IN ('ours', 'theirs', 'neutral'))
);

-- CreateTable
CREATE TABLE "work_organisations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_organisations_name_check" CHECK (instr("name", char(0)) = 0 AND length(trim("name", char(9, 10, 11, 12, 13, 32, 133, 160, 8203, 8232, 8233, 12288, 65279))) > 0 AND "name" GLOB '*[^ -/:-@[-`{-~]*')
);

-- CreateTable
CREATE TABLE "work_members" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organisation_id" TEXT NOT NULL,
    "user_id" TEXT,
    "name" TEXT NOT NULL,
    "short_name" TEXT,
    "email" TEXT,
    "role" TEXT NOT NULL DEFAULT 'collaborator',
    "state" TEXT NOT NULL DEFAULT 'active',
    "claim_pending" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_members_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "work_organisations" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_members_role_check" CHECK ("role" IN ('owner', 'associate', 'collaborator', 'trainee', 'staff')),
    CONSTRAINT "work_members_state_check" CHECK ("state" IN ('active', 'invited', 'left')),
    CONSTRAINT "work_members_name_check" CHECK (instr("name", char(0)) = 0 AND length(trim("name", char(9, 10, 11, 12, 13, 32, 133, 160, 8203, 8232, 8233, 12288, 65279))) > 0 AND "name" GLOB '*[^ -/:-@[-`{-~]*')
);

-- CreateTable
CREATE TABLE "work_groups" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organisation_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_groups_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "work_organisations" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_groups_name_check" CHECK (instr("name", char(0)) = 0 AND length(trim("name", char(9, 10, 11, 12, 13, 32, 133, 160, 8203, 8232, 8233, 12288, 65279))) > 0 AND "name" GLOB '*[^ -/:-@[-`{-~]*')
);

-- CreateTable
CREATE TABLE "work_group_members" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "group_id" TEXT NOT NULL,
    "member_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_group_members_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "work_groups" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_group_members_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "work_members" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "work_upgrades" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "done_at" DATETIME NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_tasks" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "user_id" TEXT NOT NULL,
    "dossier_id" TEXT,
    "dossier_item_id" TEXT,
    "parent_id" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 4,
    "labels" JSONB NOT NULL DEFAULT '[]',
    "planned_date" DATETIME,
    "planned_time" DATETIME,
    "due_date" DATETIME,
    "due_time" DATETIME,
    "recurrence" TEXT,
    "recurrence_from" TEXT NOT NULL DEFAULT 'pianificata',
    "recurrence_day" INTEGER,
    "duration_minutes" INTEGER,
    "assignee_id" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'lavoro',
    "completed_at" DATETIME,
    "deleted_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "work_event_id" TEXT,
    "work_assignee_member_id" TEXT,
    CONSTRAINT "tasks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tasks_dossier_id_fkey" FOREIGN KEY ("dossier_id") REFERENCES "dossiers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tasks_dossier_item_id_fkey" FOREIGN KEY ("dossier_item_id") REFERENCES "dossier_items" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "tasks_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "tasks" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tasks_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "tasks_work_event_id_fkey" FOREIGN KEY ("work_event_id") REFERENCES "work_events" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "tasks_work_assignee_member_id_fkey" FOREIGN KEY ("work_assignee_member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "tasks_priority_check" CHECK ("priority" >= 1 AND "priority" <= 4),
    CONSTRAINT "tasks_planned_time_check" CHECK ("planned_time" IS NULL OR "planned_date" IS NOT NULL),
    CONSTRAINT "tasks_due_time_check" CHECK ("due_time" IS NULL OR "due_date" IS NOT NULL),
    CONSTRAINT "tasks_duration_minutes_check" CHECK ("duration_minutes" IS NULL OR "duration_minutes" > 0),
    CONSTRAINT "tasks_recurrence_day_check" CHECK ("recurrence_day" IS NULL OR ("recurrence_day" >= 1 AND "recurrence_day" <= 31)),
    CONSTRAINT "tasks_parent_not_self_check" CHECK ("parent_id" IS NULL OR "parent_id" <> "id")
);
INSERT INTO "new_tasks" ("assignee_id", "completed_at", "created_at", "deleted_at", "description", "dossier_id", "dossier_item_id", "due_date", "due_time", "duration_minutes", "id", "labels", "origin", "parent_id", "planned_date", "planned_time", "position", "priority", "recurrence", "recurrence_day", "recurrence_from", "title", "updated_at", "user_id", "work_event_id") SELECT "assignee_id", "completed_at", "created_at", "deleted_at", "description", "dossier_id", "dossier_item_id", "due_date", "due_time", "duration_minutes", "id", "labels", "origin", "parent_id", "planned_date", "planned_time", "position", "priority", "recurrence", "recurrence_day", "recurrence_from", "title", "updated_at", "user_id", "work_event_id" FROM "tasks";
DROP TABLE "tasks";
ALTER TABLE "new_tasks" RENAME TO "tasks";
CREATE INDEX "tasks_user_id_planned_date_idx" ON "tasks"("user_id", "planned_date");
CREATE INDEX "tasks_user_id_due_date_idx" ON "tasks"("user_id", "due_date");
CREATE INDEX "tasks_dossier_id_idx" ON "tasks"("dossier_id");
CREATE INDEX "tasks_dossier_item_id_idx" ON "tasks"("dossier_item_id");
CREATE INDEX "tasks_parent_id_idx" ON "tasks"("parent_id");
CREATE INDEX "tasks_assignee_id_idx" ON "tasks"("assignee_id");
CREATE INDEX "tasks_deleted_at_idx" ON "tasks"("deleted_at");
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
    CONSTRAINT "work_practices_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_practices_dossier_id_fkey" FOREIGN KEY ("dossier_id") REFERENCES "dossiers" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_practices_responsible_member_id_fkey" FOREIGN KEY ("responsible_member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_practices_collaborator_member_id_fkey" FOREIGN KEY ("collaborator_member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_practices_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "work_groups" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_practices_status_check" CHECK ("status" IN ('active', 'in_decision', 'waiting', 'suspended', 'closed')),
    CONSTRAINT "work_practices_quote_status_check" CHECK ("quote_status" IS NULL OR "quote_status" IN ('to_do', 'sent', 'accepted', 'not_needed')),
    CONSTRAINT "work_practices_quote_amount_check" CHECK ("quote_amount_cents" IS NULL OR "quote_amount_cents" >= 0),
    CONSTRAINT "work_practices_visibility_check" CHECK ("visibility" IN ('firm', 'group', 'own')),
    CONSTRAINT "work_practices_group_visibility_check" CHECK (("visibility" = 'group') = ("group_id" IS NOT NULL))
);
INSERT INTO "new_work_practices" ("client", "code", "collaborator", "counterparty", "counterparty_lawyer", "counterparty_lawyer_pec", "created_at", "deleted_at", "dossier_id", "id", "insolvency_procedure", "notes", "outcome", "quote_amount_cents", "quote_status", "register_id", "responsible", "status", "updated_at", "version") SELECT "client", "code", "collaborator", "counterparty", "counterparty_lawyer", "counterparty_lawyer_pec", "created_at", "deleted_at", "dossier_id", "id", "insolvency_procedure", "notes", "outcome", "quote_amount_cents", "quote_status", "register_id", "responsible", "status", "updated_at", "version" FROM "work_practices";
DROP TABLE "work_practices";
ALTER TABLE "new_work_practices" RENAME TO "work_practices";
CREATE UNIQUE INDEX "work_practices_mirror_id_key" ON "work_practices"("mirror_id");
CREATE INDEX "work_practices_dossier_id_idx" ON "work_practices"("dossier_id");
CREATE INDEX "work_practices_responsible_member_id_idx" ON "work_practices"("responsible_member_id");
CREATE INDEX "work_practices_collaborator_member_id_idx" ON "work_practices"("collaborator_member_id");
CREATE INDEX "work_practices_group_id_idx" ON "work_practices"("group_id");
CREATE UNIQUE INDEX "work_practices_register_id_dossier_id_key" ON "work_practices"("register_id", "dossier_id");
CREATE UNIQUE INDEX "work_practices_register_id_code_key" ON "work_practices"("register_id", "code");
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
    CONSTRAINT "work_events_channel_check" CHECK ("channel" IS NULL OR "channel" IN ('telematic', 'pec')),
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
INSERT INTO "new_work_events" ("channel", "code", "computed_by", "computed_date", "created_at", "date", "deleted_at", "done_date", "expected_amount_cents", "hearing_outcome", "id", "manual_override", "mode", "notes", "notice_days", "origin_event_id", "paid_amount_cents", "peremptory", "proceeding_id", "receipts_archived", "receipts_archived_on", "receipts_complete", "received_at_time", "recheck_on", "register_id", "responsible", "rule_code", "status", "time", "title", "to_verify", "type", "updated_at", "version") SELECT "channel", "code", "computed_by", "computed_date", "created_at", "date", "deleted_at", "done_date", "expected_amount_cents", "hearing_outcome", "id", "manual_override", "mode", "notes", "notice_days", "origin_event_id", "paid_amount_cents", "peremptory", "proceeding_id", "receipts_archived", "receipts_archived_on", "receipts_complete", "received_at_time", "recheck_on", "register_id", "responsible", "rule_code", "status", "time", "title", "to_verify", "type", "updated_at", "version" FROM "work_events";
DROP TABLE "work_events";
ALTER TABLE "new_work_events" RENAME TO "work_events";
CREATE INDEX "work_events_proceeding_id_idx" ON "work_events"("proceeding_id");
CREATE INDEX "work_events_origin_event_id_idx" ON "work_events"("origin_event_id");
CREATE INDEX "work_events_register_id_date_idx" ON "work_events"("register_id", "date");
CREATE INDEX "work_events_responsible_member_id_idx" ON "work_events"("responsible_member_id");
CREATE UNIQUE INDEX "work_events_register_id_code_key" ON "work_events"("register_id", "code");
CREATE TABLE "new_work_rules" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "reference" TEXT,
    "direction" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit" TEXT NOT NULL,
    "summer_suspension" BOOLEAN NOT NULL DEFAULT false,
    "holiday_policy" TEXT NOT NULL DEFAULT 'extend',
    "saturday_is_holiday" BOOLEAN NOT NULL DEFAULT false,
    "follows_postponement" BOOLEAN NOT NULL DEFAULT false,
    "validated_at" DATETIME,
    "validated_by" TEXT,
    "validated_by_member_id" TEXT,
    "notes" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'firm',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_rules_validated_by_member_id_fkey" FOREIGN KEY ("validated_by_member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_rules_direction_check" CHECK ("direction" IN ('forward', 'backward')),
    CONSTRAINT "work_rules_unit_check" CHECK ("unit" IN ('days', 'months', 'years')),
    CONSTRAINT "work_rules_holiday_policy_check" CHECK ("holiday_policy" IN ('extend', 'anticipate')),
    CONSTRAINT "work_rules_origin_check" CHECK ("origin" IN ('lexcraft', 'example', 'firm', 'imported')),
    CONSTRAINT "work_rules_quantity_check" CHECK ("quantity" >= 0)
);
INSERT INTO "new_work_rules" ("code", "created_at", "deleted_at", "description", "direction", "follows_postponement", "holiday_policy", "id", "notes", "origin", "quantity", "reference", "saturday_is_holiday", "summer_suspension", "unit", "updated_at", "validated_at", "validated_by", "version") SELECT "code", "created_at", "deleted_at", "description", "direction", "follows_postponement", "holiday_policy", "id", "notes", "origin", "quantity", "reference", "saturday_is_holiday", "summer_suspension", "unit", "updated_at", "validated_at", "validated_by", "version" FROM "work_rules";
DROP TABLE "work_rules";
ALTER TABLE "new_work_rules" RENAME TO "work_rules";
CREATE UNIQUE INDEX "work_rules_code_key" ON "work_rules"("code");
CREATE INDEX "work_rules_validated_by_member_id_idx" ON "work_rules"("validated_by_member_id");
CREATE TABLE "new_work_diary_entries" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "practice_id" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "author" TEXT,
    "author_member_id" TEXT,
    "text" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'note',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_diary_entries_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_diary_entries_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_diary_entries_author_member_id_fkey" FOREIGN KEY ("author_member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_diary_entries_day_format_check" CHECK (("date" IS NULL OR ("date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("date") IS "date"))),
    CONSTRAINT "work_diary_entries_kind_check" CHECK ("kind" IN ('note', 'outcome', 'rule_validation', 'reconciliation'))
);
INSERT INTO "new_work_diary_entries" ("author", "created_at", "date", "deleted_at", "id", "kind", "practice_id", "register_id", "text", "updated_at", "version") SELECT "author", "created_at", "date", "deleted_at", "id", "kind", "practice_id", "register_id", "text", "updated_at", "version" FROM "work_diary_entries";
DROP TABLE "work_diary_entries";
ALTER TABLE "new_work_diary_entries" RENAME TO "work_diary_entries";
CREATE INDEX "work_diary_entries_practice_id_date_idx" ON "work_diary_entries"("practice_id", "date");
CREATE INDEX "work_diary_entries_register_id_idx" ON "work_diary_entries"("register_id");
CREATE INDEX "work_diary_entries_author_member_id_idx" ON "work_diary_entries"("author_member_id");
CREATE TABLE "new_work_changes" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "at" DATETIME NOT NULL,
    "author" TEXT,
    "author_member_id" TEXT,
    "entity" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "before" TEXT,
    "after" TEXT,
    "source" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_changes_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_changes_author_member_id_fkey" FOREIGN KEY ("author_member_id") REFERENCES "work_members" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "work_changes_source_check" CHECK ("source" IN ('app', 'workbook', 'import', 'merge', 'mcp', 'folder'))
);
INSERT INTO "new_work_changes" ("after", "at", "author", "before", "code", "created_at", "entity", "field", "id", "register_id", "source", "updated_at", "version") SELECT "after", "at", "author", "before", "code", "created_at", "entity", "field", "id", "register_id", "source", "updated_at", "version" FROM "work_changes";
DROP TABLE "work_changes";
ALTER TABLE "new_work_changes" RENAME TO "work_changes";
CREATE INDEX "work_changes_register_id_entity_code_idx" ON "work_changes"("register_id", "entity", "code");
CREATE INDEX "work_changes_register_id_at_idx" ON "work_changes"("register_id", "at");
CREATE INDEX "work_changes_author_member_id_idx" ON "work_changes"("author_member_id");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "work_subjects_search_name_idx" ON "work_subjects"("search_name");

-- CreateIndex
CREATE INDEX "work_subjects_tax_code_idx" ON "work_subjects"("tax_code");

-- CreateIndex
CREATE INDEX "work_subjects_merged_into_id_idx" ON "work_subjects"("merged_into_id");

-- CreateIndex
CREATE INDEX "work_subject_aliases_subject_id_idx" ON "work_subject_aliases"("subject_id");

-- CreateIndex
CREATE INDEX "work_subject_aliases_search_name_idx" ON "work_subject_aliases"("search_name");

-- CreateIndex
CREATE INDEX "work_parties_practice_id_position_idx" ON "work_parties"("practice_id", "position");

-- CreateIndex
CREATE INDEX "work_parties_proceeding_id_idx" ON "work_parties"("proceeding_id");

-- CreateIndex
CREATE INDEX "work_parties_subject_id_idx" ON "work_parties"("subject_id");

-- CreateIndex
CREATE INDEX "work_parties_register_id_idx" ON "work_parties"("register_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_members_user_id_key" ON "work_members"("user_id");

-- CreateIndex
CREATE INDEX "work_members_organisation_id_position_idx" ON "work_members"("organisation_id", "position");

-- CreateIndex
CREATE INDEX "work_groups_organisation_id_idx" ON "work_groups"("organisation_id");

-- CreateIndex
CREATE INDEX "work_group_members_group_id_idx" ON "work_group_members"("group_id");

-- CreateIndex
CREATE INDEX "work_group_members_member_id_idx" ON "work_group_members"("member_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_upgrades_name_key" ON "work_upgrades"("name");

