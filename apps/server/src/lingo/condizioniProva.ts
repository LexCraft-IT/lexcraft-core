/**
 * The conditions of the written test of the session being prepared (December 2026), read at the official source
 * on 3 December 2026: D.M. 3 settembre 2026 (Ministry of Justice), art. 2, comma 4 («Per lo svolgimento della
 * prova scritta sono assegnate sette ore dal momento della dettatura del tema.») and comma 2 (the written tests
 * are done «con il solo ausilio dei codici annotati con la giurisprudenza»). The detail route of a trace returns
 * them as `condizioni`, so no other component holds a legal fact of its own. A new session changes this file.
 */
export interface CondizioniProva {
  sessione: number;
  durataOre: number;
  testiAmmessi: string;
  fonte: string;
}

export const CONDIZIONI_PROVA: CondizioniProva = {
  sessione: 2026,
  durataOre: 7,
  testiAmmessi: 'i soli codici annotati con la giurisprudenza',
  fonte: 'D.M. 3 settembre 2026, art. 2, commi 2 e 4',
};
