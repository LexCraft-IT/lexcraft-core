-- Deleting a bookmark no longer deletes the notes and highlights linked to it: they stay, unlinked.
ALTER TABLE "annotations" DROP CONSTRAINT "annotations_bookmark_id_fkey";
ALTER TABLE "annotations" ADD CONSTRAINT "annotations_bookmark_id_fkey" FOREIGN KEY ("bookmark_id") REFERENCES "bookmarks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "highlights" DROP CONSTRAINT "highlights_bookmark_id_fkey";
ALTER TABLE "highlights" ADD CONSTRAINT "highlights_bookmark_id_fkey" FOREIGN KEY ("bookmark_id") REFERENCES "bookmarks"("id") ON DELETE SET NULL ON UPDATE CASCADE;
