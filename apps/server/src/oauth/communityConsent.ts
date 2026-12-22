/**
 * The words of `community:write` on the page «Collega questo computer a LexCraft», approved by the owner word for word
 * (G-851, spec 2026-12-22-app-community-writes-design §3.1): change them only with a new approval, and then raise the
 * version. The page draws them and sends back the version it showed; the grant records it with the time.
 */
export const COMMUNITY_CONSENT_VERSION = 1;

export const COMMUNITY_CONSENT = {
  version: COMMUNITY_CONSENT_VERSION,
  label: 'Voglio pubblicare nella comunità di LexCraft da questo computer',
  intro: 'Mentre leggi una norma o una sentenza potrai pubblicare glosse, condividere passaggi, rispondere, votare e segnalare.',
  points: [
    { strong: 'Niente parte da solo.', text: ' Si pubblica solo quando premi tu il pulsante.' },
    {
      strong: 'Parte quello che vedi nel riquadro',
      text: ': il passaggio, l’etichetta, la materia e le tue parole, con gli estremi della norma o della sentenza e il punto esatto del testo. Pratiche, dossier, note personali, evidenziazioni e nomi dei file restano su questo computer.',
    },
    {
      strong: 'Lo leggono gli altri utenti di LexCraft',
      text: ', con il nome che usi nel Forum. Glosse, passaggi e risposte sono pubblicati con licenza CC BY 4.0: altri possono riusarli citando la fonte.',
    },
    {
      strong: 'Non scrivere nomi o fatti che facciano riconoscere un cliente.',
      text: ' LexCraft non controlla le tue parole prima di pubblicarle.',
    },
    { strong: 'L’IA collegata all’app non può pubblicare', text: ' con questo permesso.' },
  ],
  closing: 'Puoi togliere il permesso quando vuoi, dalle Impostazioni dell’app. Quello che hai già pubblicato resta: lo modifichi o lo elimini dal sito.',
} as const;
