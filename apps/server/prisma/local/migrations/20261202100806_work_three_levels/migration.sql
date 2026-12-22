-- CreateTable
CREATE TABLE "work_registers" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "parent_id" TEXT,
    "forked_at" DATETIME,
    "fork_snapshot_id" TEXT,
    "state" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_registers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_registers_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "work_registers" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    CONSTRAINT "work_registers_kind_check" CHECK ("kind" IN ('main', 'branch', 'excel')),
    CONSTRAINT "work_registers_state_check" CHECK ("state" IN ('active', 'merged', 'archived')),
    CONSTRAINT "work_registers_parent_not_self_check" CHECK ("parent_id" IS NULL OR "parent_id" <> "id"),
    CONSTRAINT "work_registers_main_no_parent_check" CHECK ("kind" <> 'main' OR "parent_id" IS NULL)
);

-- CreateTable
CREATE TABLE "work_practices" (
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
    CONSTRAINT "work_practices_status_check" CHECK ("status" IN ('active', 'in_decision', 'waiting', 'suspended', 'closed')),
    CONSTRAINT "work_practices_quote_status_check" CHECK ("quote_status" IS NULL OR "quote_status" IN ('to_do', 'sent', 'accepted', 'not_needed')),
    CONSTRAINT "work_practices_quote_amount_check" CHECK ("quote_amount_cents" IS NULL OR "quote_amount_cents" >= 0)
);

-- CreateTable
CREATE TABLE "work_proceedings" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "practice_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "type" TEXT,
    "rite" TEXT,
    "degree" TEXT,
    "subject" TEXT,
    "client_role" TEXT,
    "court" TEXT,
    "section" TEXT,
    "judge" TEXT,
    "docket_number" TEXT,
    "decision_number" TEXT,
    "value_cents" INTEGER,
    "value_indeterminable" BOOLEAN NOT NULL DEFAULT false,
    "costs_awarded_cents" INTEGER,
    "costs_collected_cents" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'open',
    "outcome" TEXT,
    "notes" TEXT,
    "summer_suspension" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_proceedings_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_proceedings_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_proceedings_status_check" CHECK ("status" IN ('open', 'closed')),
    CONSTRAINT "work_proceedings_summer_suspension_check" CHECK ("summer_suspension" IS NULL OR "summer_suspension" IN ('yes', 'no')),
    CONSTRAINT "work_proceedings_amounts_check" CHECK (("value_cents" IS NULL OR "value_cents" >= 0) AND ("costs_awarded_cents" IS NULL OR "costs_awarded_cents" >= 0) AND ("costs_collected_cents" IS NULL OR "costs_collected_cents" >= 0))
);

-- CreateTable
CREATE TABLE "work_events" (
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

-- CreateTable
CREATE TABLE "work_rules" (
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
    "notes" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'firm',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_rules_direction_check" CHECK ("direction" IN ('forward', 'backward')),
    CONSTRAINT "work_rules_unit_check" CHECK ("unit" IN ('days', 'months', 'years')),
    CONSTRAINT "work_rules_holiday_policy_check" CHECK ("holiday_policy" IN ('extend', 'anticipate')),
    CONSTRAINT "work_rules_origin_check" CHECK ("origin" IN ('lexcraft', 'example', 'firm', 'imported')),
    CONSTRAINT "work_rules_quantity_check" CHECK ("quantity" >= 0)
);

-- CreateTable
CREATE TABLE "work_holidays" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "date" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "court" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_holidays_day_format_check" CHECK (("date" IS NULL OR ("date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("date") IS "date")))
);

-- CreateTable
CREATE TABLE "work_list_items" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "list" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "extra" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_list_items_list_check" CHECK ("list" IN ('persons', 'courts', 'proceeding_types', 'rites', 'client_roles', 'hearing_modes'))
);

-- CreateTable
CREATE TABLE "work_diary_entries" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "practice_id" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "author" TEXT,
    "text" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'note',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_diary_entries_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_diary_entries_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "work_practices" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_diary_entries_day_format_check" CHECK (("date" IS NULL OR ("date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date("date") IS "date"))),
    CONSTRAINT "work_diary_entries_kind_check" CHECK ("kind" IN ('note', 'outcome', 'rule_validation', 'reconciliation'))
);

-- CreateTable
CREATE TABLE "work_changes" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "at" DATETIME NOT NULL,
    "author" TEXT,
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
    CONSTRAINT "work_changes_source_check" CHECK ("source" IN ('app', 'workbook', 'import', 'merge', 'mcp', 'folder'))
);

-- CreateTable
CREATE TABLE "work_task_templates" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "event_type" TEXT,
    "rule_code" TEXT,
    "title" TEXT NOT NULL,
    "days_before" INTEGER NOT NULL DEFAULT 0,
    "subtasks" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    "deleted_at" DATETIME,
    CONSTRAINT "work_task_templates_one_target_check" CHECK (("event_type" IS NULL) <> ("rule_code" IS NULL)),
    CONSTRAINT "work_task_templates_event_type_check" CHECK ("event_type" IS NULL OR "event_type" IN ('hearing', 'deadline', 'check')),
    CONSTRAINT "work_task_templates_days_before_check" CHECK ("days_before" >= 0)
);

-- CreateTable
CREATE TABLE "work_alert_states" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "event_id" TEXT,
    "alert_key" TEXT NOT NULL,
    "snoozed_until" DATETIME,
    "last_shown_at" DATETIME,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_alert_states_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "work_alert_states_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "work_events" ("id") ON DELETE CASCADE ON UPDATE CASCADE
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
    CONSTRAINT "tasks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tasks_dossier_id_fkey" FOREIGN KEY ("dossier_id") REFERENCES "dossiers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tasks_dossier_item_id_fkey" FOREIGN KEY ("dossier_item_id") REFERENCES "dossier_items" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "tasks_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "tasks" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tasks_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "tasks_work_event_id_fkey" FOREIGN KEY ("work_event_id") REFERENCES "work_events" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "tasks_priority_check" CHECK ("priority" >= 1 AND "priority" <= 4),
    CONSTRAINT "tasks_planned_time_check" CHECK ("planned_time" IS NULL OR "planned_date" IS NOT NULL),
    CONSTRAINT "tasks_due_time_check" CHECK ("due_time" IS NULL OR "due_date" IS NOT NULL),
    CONSTRAINT "tasks_duration_minutes_check" CHECK ("duration_minutes" IS NULL OR "duration_minutes" > 0),
    CONSTRAINT "tasks_recurrence_day_check" CHECK ("recurrence_day" IS NULL OR ("recurrence_day" >= 1 AND "recurrence_day" <= 31)),
    CONSTRAINT "tasks_parent_not_self_check" CHECK ("parent_id" IS NULL OR "parent_id" <> "id")
);
INSERT INTO "new_tasks" ("assignee_id", "completed_at", "created_at", "deleted_at", "description", "dossier_id", "dossier_item_id", "due_date", "due_time", "duration_minutes", "id", "labels", "origin", "parent_id", "planned_date", "planned_time", "position", "priority", "recurrence", "recurrence_day", "recurrence_from", "title", "updated_at", "user_id") SELECT "assignee_id", "completed_at", "created_at", "deleted_at", "description", "dossier_id", "dossier_item_id", "due_date", "due_time", "duration_minutes", "id", "labels", "origin", "parent_id", "planned_date", "planned_time", "position", "priority", "recurrence", "recurrence_day", "recurrence_from", "title", "updated_at", "user_id" FROM "tasks";
DROP TABLE "tasks";
ALTER TABLE "new_tasks" RENAME TO "tasks";
CREATE INDEX "tasks_user_id_planned_date_idx" ON "tasks"("user_id", "planned_date");
CREATE INDEX "tasks_user_id_due_date_idx" ON "tasks"("user_id", "due_date");
CREATE INDEX "tasks_dossier_id_idx" ON "tasks"("dossier_id");
CREATE INDEX "tasks_dossier_item_id_idx" ON "tasks"("dossier_item_id");
CREATE INDEX "tasks_parent_id_idx" ON "tasks"("parent_id");
CREATE INDEX "tasks_assignee_id_idx" ON "tasks"("assignee_id");
CREATE INDEX "tasks_deleted_at_idx" ON "tasks"("deleted_at");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "work_registers_user_id_idx" ON "work_registers"("user_id");

-- CreateIndex
CREATE INDEX "work_registers_parent_id_idx" ON "work_registers"("parent_id");

-- CreateIndex
CREATE INDEX "work_practices_dossier_id_idx" ON "work_practices"("dossier_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_practices_register_id_dossier_id_key" ON "work_practices"("register_id", "dossier_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_practices_register_id_code_key" ON "work_practices"("register_id", "code");

-- CreateIndex
CREATE INDEX "work_proceedings_practice_id_idx" ON "work_proceedings"("practice_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_proceedings_register_id_code_key" ON "work_proceedings"("register_id", "code");

-- CreateIndex
CREATE INDEX "work_events_proceeding_id_idx" ON "work_events"("proceeding_id");

-- CreateIndex
CREATE INDEX "work_events_origin_event_id_idx" ON "work_events"("origin_event_id");

-- CreateIndex
CREATE INDEX "work_events_register_id_date_idx" ON "work_events"("register_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "work_events_register_id_code_key" ON "work_events"("register_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "work_rules_code_key" ON "work_rules"("code");

-- CreateIndex
CREATE INDEX "work_holidays_date_idx" ON "work_holidays"("date");

-- CreateIndex
CREATE INDEX "work_list_items_list_position_idx" ON "work_list_items"("list", "position");

-- CreateIndex
CREATE INDEX "work_diary_entries_practice_id_date_idx" ON "work_diary_entries"("practice_id", "date");

-- CreateIndex
CREATE INDEX "work_diary_entries_register_id_idx" ON "work_diary_entries"("register_id");

-- CreateIndex
CREATE INDEX "work_changes_register_id_entity_code_idx" ON "work_changes"("register_id", "entity", "code");

-- CreateIndex
CREATE INDEX "work_changes_register_id_at_idx" ON "work_changes"("register_id", "at");

-- CreateIndex
CREATE INDEX "work_task_templates_event_type_idx" ON "work_task_templates"("event_type");

-- CreateIndex
CREATE INDEX "work_task_templates_rule_code_idx" ON "work_task_templates"("rule_code");

-- CreateIndex
CREATE INDEX "work_alert_states_event_id_idx" ON "work_alert_states"("event_id");

-- CreateIndex
CREATE UNIQUE INDEX "work_alert_states_register_id_alert_key_key" ON "work_alert_states"("register_id", "alert_key");

