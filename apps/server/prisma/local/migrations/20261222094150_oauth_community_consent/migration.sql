-- AlterTable
ALTER TABLE "oauth_grants" ADD COLUMN "community_consent_at" DATETIME;
ALTER TABLE "oauth_grants" ADD COLUMN "community_consent_version" INTEGER;

