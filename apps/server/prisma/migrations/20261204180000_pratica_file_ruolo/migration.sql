-- A case file's role: an act of the firm or an outside source the user brings (proposal: the dossier's page has three
-- tabs, Fonti, Atti, Quadro). Additive: one enum and one column with a default, so every existing file is an `atto`
-- and nothing is rewritten. The rollback is in the pull request:
--   ALTER TABLE "pratica_files" DROP COLUMN "ruolo"; DROP TYPE "PraticaFileRuolo";
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261204180000_pratica_file_ruolo';

-- CreateEnum
CREATE TYPE "PraticaFileRuolo" AS ENUM ('atto', 'fonte');

-- AlterTable
ALTER TABLE "pratica_files" ADD COLUMN "ruolo" "PraticaFileRuolo" NOT NULL DEFAULT 'atto';
