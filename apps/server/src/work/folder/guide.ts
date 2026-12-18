import * as v from '../validation';
import { SCHEMA_FILES } from './keys';

/**
 * The texts the app writes at the top of the practice folder (spec §8.1, §8.6): `AGENTS.md` for an agent, `CLAUDE.md`
 * that points to it, `README.md` for a person. Italian, plain. The first lines of `AGENTS.md` and `README.md` say that the
 * folder is plain text and that an agent reading it sends what it reads to its model's provider (§8.6): the app's
 * encryption stops at the database, and no switch of the local MCP server reaches this folder.
 */

const list = (values: readonly string[]): string => values.map((value) => `\`${value}\``).join(', ');

const PLAIN_TEXT = `**Questa cartella è testo semplice, non cifrato.** Qualsiasi agente che la legge invia ciò che legge al fornitore del proprio modello: i nomi dei clienti, i fatti delle pratiche, le note. Prima di aprirla a un agente, scegli quale e con quali condizioni.`;

export const AGENTS_MD = `${PLAIN_TEXT}

# Come si lavora in questa cartella

Questa è la cartella delle pratiche di LexCraft. L'app tiene i dati nel suo database cifrato e li scrive qui come file di testo: un file per cosa, con i campi in testa (front matter YAML piatto) e il testo sotto. Le modifiche fatte qui l'app le rilegge, le controlla con le stesse regole delle sue schermate e le applica; ciò che non è valido non viene applicato e resta elencato in \`_lexcraft/conflitti.md\`.

## Dove sta cosa

- \`Pratiche/<codice> <titolo>/\`: una cartella per pratica (con l'impostazione dei soli codici, solo \`<codice>\`).
  - \`P-001.md\`: la pratica. Sotto i campi, le sue note. I blocchi tra \`<!-- lexcraft:begin … -->\` e \`<!-- lexcraft:end -->\` li scrive l'app: non vanno modificati.
  - \`P-001-A.md\`: un file per procedimento.
  - \`Eventi/E-0001.md\`: un file per evento (udienze, termini, controlli).
  - \`Compiti/<id>.md\`: i compiti della pratica.
  - \`Diario.md\`: il diario, una voce per titolo.
  - \`Note/\`: le note libere, con qualsiasi nome.
  - \`Fonti/\`: i testi delle norme come l'app li ha salvati.
  - \`Documenti.md\`: i collegamenti ai documenti del cliente dove si trovano, mai copie.
- \`Note ancorate/\`: le note su un passaggio di una fonte, un file ciascuna, uguale per tutte le pratiche che hanno quell'articolo (una nota ancorata appartiene all'articolo, non a una pratica). Il file mostra il passaggio, la fonte e le pratiche che la contengono; ogni pratica ha un collegamento alla nota nel blocco «Note ancorate» del suo file.
- \`Scadenzario/\`: \`Settimana.md\`, \`Mese.md\`, \`Allarmi.md\`, \`Regole.md\`. Sono viste scritte dall'app, in sola lettura: per sapere cosa scade non serve girare ogni pratica.
- \`_lexcraft/\`: i file dell'app. In \`_lexcraft/rimossi/\` stanno i file di ciò che è nel cestino (una pratica, un evento…): non sono pratiche in corso e l'app non li rilegge; se la scheda viene ripristinata, il suo file torna al suo posto.

## Cosa si può modificare

- I campi del front matter, **tranne** quelli che iniziano con \`calcolato_\`: sono calcolati dall'app, una modifica viene ignorata e riscritta.
- Il testo delle note: il corpo di \`Note/*.md\`, il testo della pratica, del procedimento, dell'evento e del compito sotto il front matter. Una nota nuova è un file \`Note/<qualsiasi nome>.md\`, anche senza front matter. Anche il corpo di \`Note ancorate/*.md\` è il testo di una nota e si può modificare.
- Un evento nuovo: un file \`Eventi/nuovo-<qualsiasi cosa>.md\` senza \`codice\`, con almeno \`procedimento\`, \`tipo\` e \`titolo\`, e la \`data\` se la si sa: senza \`data\` (vuota o assente) l'evento nasce «Senza data» e l'app lo segnala finché non gli si dà una data. L'app assegna il codice successivo, rinomina il file e lo registra.
- Se un file non è valido, o la stessa cosa è cambiata sia qui sia nell'app, l'app non lo applica e non lo tocca: lo elenca in \`_lexcraft/conflitti.md\` e lo si risolve nell'app. Un file cancellato non cancella nulla: l'app propone il cestino e attende conferma.
- Il diario: aggiungere una voce **in fondo** a \`Diario.md\`, con un titolo \`## AAAA-MM-GG · nota\` (oppure \`· esito\`) e il testo sotto. Una voce già scritta non si cambia né si toglie: sarebbe un conflitto, perché il diario è la storia della pratica.

## Cosa non si tocca mai

- \`Fonti/\`: i testi delle norme sono dati e il file è in sola lettura. Un testo modificato anche di una virgola sposterebbe ogni evidenziazione e ogni nota ancorata su quell'articolo, per ogni utente, senza modo di accorgersene.
- Le chiavi \`passaggio\`, \`fonte\` e \`calcolato_pratiche\` di \`Note ancorate/\`: sono il passaggio su cui la nota è ancorata, l'articolo e le pratiche che lo contengono; l'àncora vive solo nell'app. Si modifica il testo della nota, mai l'àncora: una modifica lì viene ignorata e il file riscritto. Una nota ancorata nuova non si crea da un file.
- \`_lexcraft/\` e \`Scadenzario/\`.
- I campi \`codice\` e \`id\`: sono l'identità del file, non il nome.
- Le parti (\`calcolato_parti\`: cliente, controparte, avvocati, giudice…): si cambiano solo nell'app, dove ogni parte è un soggetto della rubrica.

## Come si scrive un file

- Le chiavi sono i nomi italiani che si leggono nel file: \`codice\`, \`responsabile\`, \`stato\`, \`data\`, \`regola\`, \`calcolato_da\`…
- \`responsabile\` e \`collaboratore\` sono membri dello studio, scritti con il nome che l'app mostra: un nome che non è di un membro rende il file non valido, e nessun membro nuovo nasce da un file.
- Date \`AAAA-MM-GG\`, orari \`HH:MM\`, importi in euro come numero (\`1500.50\`). Un valore vuoto significa «nessuno».
- I collegamenti sono wikilink tra virgolette: \`procedimento: "[[P-001-A]]"\`. Obsidian ne ricava il grafo della pratica.
- Valori dei campi chiusi. Stato della pratica: ${list(v.PRACTICE_STATUSES)}. Stato dell'evento: ${list(v.EVENT_STATUSES)}. Tipo di evento: ${list(v.EVENT_TYPES)}. Sospensione feriale: \`yes\` o \`no\`.
- **Prima di scrivere un file, controllalo** con lo schema JSON in \`_lexcraft/schema/\` (un file per tipo: ${Object.values(SCHEMA_FILES).map((file) => `\`${file}\``).join(', ')}). Ogni chiave vi è descritta, con il tipo e i valori ammessi.
- Non riformattare un file per gusto: l'app riscrive un file solo quando ha qualcosa da cambiarvi, e un editor o un agente può averlo aperto.
`;

export const CLAUDE_MD = `Leggi \`AGENTS.md\`: dice come si lavora in questa cartella e cosa non si tocca.

${PLAIN_TEXT}
`;

export const README_MD = `${PLAIN_TEXT}

# Le pratiche di LexCraft

Questa cartella è tua: la scrive LexCraft e puoi aprirla con un editor di testo o con Obsidian. Ogni pratica ha la sua cartella, con un file per procedimento, per evento e per compito, il diario, le note e i testi delle norme.

- Puoi modificare i campi in testa a ogni file e il testo delle note. L'app rilegge le modifiche e le applica con le regole delle sue schermate.
- I campi che iniziano con \`calcolato_\` li calcola l'app: se li cambi, li riscrive.
- \`Fonti/\` e \`Scadenzario/\` sono in sola lettura. I testi delle norme non si modificano.
- \`AGENTS.md\` spiega a un agente come lavorare qui. Se lo apri a un agente, ricorda l'avvertenza in cima.
- Se un file ha un errore, l'app non lo applica e lo elenca in \`_lexcraft/conflitti.md\`.

Il database cifrato resta l'archivio di riferimento: questa cartella ne è una vista che si può modificare, non una copia di sicurezza.
`;

/** `Documenti.md`: written once, never changed by the app; the lawyer's own links to the client's documents. */
export const DOCUMENTS_BODY = `# Documenti

Qui si raccolgono i collegamenti ai documenti del cliente **dove si trovano** (un percorso, un indirizzo): mai copie dei documenti.
`;
