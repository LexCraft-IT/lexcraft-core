-- Publishing in the community from the desktop app (spec 2026-12-22-app-community-writes-design §4): which words of the
-- consent the person last accepted, and when. Whether the permission holds is the grant's scope (`community:write`).

-- AlterTable
ALTER TABLE "oauth_grants" ADD COLUMN     "community_consent_at" TIMESTAMPTZ(6),
ADD COLUMN     "community_consent_version" INTEGER;
