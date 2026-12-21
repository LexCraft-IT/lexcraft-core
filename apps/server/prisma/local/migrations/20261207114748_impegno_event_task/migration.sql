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
    "is_event_task" BOOLEAN NOT NULL DEFAULT false,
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
INSERT INTO "new_tasks" ("assignee_id", "completed_at", "created_at", "deleted_at", "description", "dossier_id", "dossier_item_id", "due_date", "due_time", "duration_minutes", "id", "labels", "origin", "parent_id", "planned_date", "planned_time", "position", "priority", "recurrence", "recurrence_day", "recurrence_from", "title", "updated_at", "user_id", "work_assignee_member_id", "work_event_id") SELECT "assignee_id", "completed_at", "created_at", "deleted_at", "description", "dossier_id", "dossier_item_id", "due_date", "due_time", "duration_minutes", "id", "labels", "origin", "parent_id", "planned_date", "planned_time", "position", "priority", "recurrence", "recurrence_day", "recurrence_from", "title", "updated_at", "user_id", "work_assignee_member_id", "work_event_id" FROM "tasks";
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

