-- CreateTable
CREATE TABLE "signup_settings" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seats" INTEGER,
    "load_limit" INTEGER,
    "alerted" TEXT NOT NULL DEFAULT 'none',
    "updated_at" DATETIME NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
    "updated_by" TEXT
);

