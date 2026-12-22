-- Self-service sign-up and password recovery (spec 2026-12-13-auth-self-service-design).

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "token_version" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "auth_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "auth_tokens_token_hash_key" ON "auth_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "auth_tokens_user_id_purpose_idx" ON "auth_tokens"("user_id", "purpose");

-- CreateIndex
-- At most one live link of each kind per account, held by Postgres: the floor between two mails in
-- issueToken() is a read before a write, and two requests at once would both pass it. The loser of the race
-- meets this index and sends nothing. Prisma cannot express a partial unique index: it exists only here
-- (see the note on `model AuthToken`).
CREATE UNIQUE INDEX "auth_tokens_one_live_per_purpose" ON "auth_tokens"("user_id", "purpose") WHERE "used_at" IS NULL;

-- CreateTable
CREATE TABLE "username_holds" (
    "username" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "username_holds_pkey" PRIMARY KEY ("username")
);

-- AddForeignKey
ALTER TABLE "auth_tokens" ADD CONSTRAINT "auth_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateIndex
-- Addresses are looked up without regard to case by `lower("email") =` (never ILIKE, where `_` and `%`
-- are wildcards). Prisma cannot express an index on an expression: it exists only here.
CREATE INDEX "users_email_lower_idx" ON "users"(lower("email"));

-- Everyone who can sign in today, or ever signed in, keeps their address confirmed: sign-in now also
-- asks for one. Confirming never activates an account: one waiting for an administrator, or disabled,
-- stays so; one never approved confirms its address after an administrator approves it.
UPDATE "users" SET "is_verified" = true WHERE "is_active" = true OR "last_login_at" IS NOT NULL;
