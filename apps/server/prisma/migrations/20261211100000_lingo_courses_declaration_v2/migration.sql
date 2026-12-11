-- Version 2 of the declaration MATERIALE_STUDIO: version 1 (20261029100001) word for word, with the product's name
-- «LexCraft» in place of «VisuaLex», twice. Version 1 stays as it is: whoever accepted it points at it.
-- An administrator may have saved a later version from the admin's texts page already: then nothing is written.
INSERT INTO "lingo_testi_versioni" ("id", "chiave", "versione", "titolo", "corpo", "conferma", "azione", "autore_id")
SELECT
    'c4a91d52-7e08-4b6f-a3d7-5f20b8e61c94',
    'MATERIALE_STUDIO',
    2,
    'Il tuo materiale di studio',
    'Per creare un percorso usi materiale tuo, o che hai il diritto di usare per studiare. I file che dai al tuo assistente non arrivano a LexCraft: li legge il fornitore dell''assistente, alle sue condizioni. LexCraft conserva solo ciò che l''assistente scrive nel percorso (lezioni, domande, schede), visibile solo a te. Un percorso tratto da lezioni o materiali di altri resta privato: per pubblicarlo serve il consenso del loro autore.',
    'Dichiaro di avere il diritto di usare il materiale da cui creo i miei percorsi',
    'Accetto',
    NULL
WHERE NOT EXISTS (
    SELECT 1 FROM "lingo_testi_versioni" WHERE "chiave" = 'MATERIALE_STUDIO' AND "versione" >= 2
);
