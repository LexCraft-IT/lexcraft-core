-- A dossier can keep a measure of an independent authority, the Garante privacy or CONSOB (design
-- 2026-12-12-authorities-soft-law §7). The item stores the measure's identity and a label, never
-- its text. Postgres 16 accepts ADD VALUE inside the migration's transaction; the new value is not
-- used in this migration.
ALTER TYPE "DossierItemType" ADD VALUE IF NOT EXISTS 'provvedimento';
