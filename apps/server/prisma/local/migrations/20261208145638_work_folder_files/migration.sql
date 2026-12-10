-- CreateTable
CREATE TABLE "work_folder_files" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "code" TEXT,
    "fingerprint" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "written_at" DATETIME NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_folder_files_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "work_activity" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "register_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "at" DATETIME NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "work_activity_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "work_registers" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "work_folder_files_register_id_entity_code_idx" ON "work_folder_files"("register_id", "entity", "code");

-- CreateIndex
CREATE UNIQUE INDEX "work_folder_files_register_id_path_key" ON "work_folder_files"("register_id", "path");

-- CreateIndex
CREATE INDEX "work_activity_register_id_type_at_idx" ON "work_activity"("register_id", "type", "at");

