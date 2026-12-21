-- Who published a trace's text, and the collection it was taken from (T210).
-- The rows already in the bank are the Ministry's 2000-2009 collection: the default says so.

-- CreateEnum
CREATE TYPE "LingoTestoFonte" AS ENUM ('MINISTERO_GIUSTIZIA', 'TERZI', 'ORIGINALE');

-- AlterTable
ALTER TABLE "lingo_tracce" ADD COLUMN     "raccolta_nome" TEXT,
ADD COLUMN     "raccolta_url" TEXT,
ADD COLUMN     "testo_fonte" "LingoTestoFonte" NOT NULL DEFAULT 'MINISTERO_GIUSTIZIA';
