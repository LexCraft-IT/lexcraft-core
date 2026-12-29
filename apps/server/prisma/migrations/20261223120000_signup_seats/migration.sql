-- How many may sign up (spec 2026-12-23-signup-seats-design): one row, empty limits close nothing.
CREATE TABLE "signup_settings" (
    "id" TEXT NOT NULL,
    "seats" INTEGER,
    "load_limit" INTEGER,
    "alerted" TEXT NOT NULL DEFAULT 'none',
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" TEXT,

    CONSTRAINT "signup_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "signup_settings_one_row" CHECK ("id" = 'signup'),
    CONSTRAINT "signup_settings_seats" CHECK ("seats" IS NULL OR "seats" >= 0),
    CONSTRAINT "signup_settings_load_limit" CHECK ("load_limit" IS NULL OR "load_limit" BETWEEN 30 AND 400),
    CONSTRAINT "signup_settings_alerted" CHECK ("alerted" IN ('none', 'near', 'full'))
);
