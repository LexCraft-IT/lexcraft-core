import * as v from '../validation';

/**
 * The front matter keys of every kind of file in the practice folder (spec §8.1): the one table the files are written
 * from and the JSON Schemas of `_lexcraft/schema/` are made from, so a key an agent is told about is a key the app writes.
 * The keys are the Italian labels of the layout; the descriptions are English, for the agent that validates a file.
 *
 * Money travels in euros (a number), as the workbook shows it; the model keeps whole cents. A civil day is `YYYY-MM-DD`,
 * a time `HH:MM`. A key that begins with `calcolato_` is computed by the app: an edit to it is ignored and rewritten.
 * An empty value means «none»: the keys are written empty so that an agent sees which ones it may set.
 */

export type KeyType = 'string' | 'integer' | 'number' | 'boolean' | 'array';
export type KeyDef = {
  type: KeyType;
  description: string;
  /** Allowed values of a string key (the app's own, not translated). */
  enum?: readonly string[];
  /** `date` (`YYYY-MM-DD`), `time` (`HH:MM`), `wikilink` (`"[[Name]]"`). */
  format?: 'date' | 'time' | 'wikilink';
};

export const KINDS = ['practice', 'proceeding', 'event', 'task', 'diary', 'note', 'anchored-note', 'documents', 'view'] as const;
export type Kind = (typeof KINDS)[number];

const date = (description: string): KeyDef => ({ type: 'string', format: 'date', description });
const time = (description: string): KeyDef => ({ type: 'string', format: 'time', description });
const link = (description: string): KeyDef => ({ type: 'string', format: 'wikilink', description });
const text = (description: string): KeyDef => ({ type: 'string', description });
const closed = (values: readonly string[], description: string): KeyDef => ({ type: 'string', enum: values, description });
const flag = (description: string): KeyDef => ({ type: 'boolean', description });
const euros = (description: string): KeyDef => ({ type: 'number', description: `${description} In euros.` });
const list = (description: string): KeyDef => ({ type: 'array', description });

export const KEYS: Record<Kind, Record<string, KeyDef>> = {
  practice: {
    codice: text('The practice code, for example P-001. Its identity: never changed.'),
    titolo: text('The practice name: the name of the dossier it belongs to.'),
    responsabile: text('The member of the firm responsible for the practice, by name: the name of a member, as the app lists them.'),
    collaboratore: text('The member of the firm who collaborates on the practice, by name.'),
    stato: closed(v.PRACTICE_STATUSES, 'The practice state. `closed` closes all its events.'),
    esito: text('The outcome of the practice.'),
    preventivo: closed(v.QUOTE_STATUSES, 'The state of the quote.'),
    importo_preventivo: euros('The amount of the quote.'),
    procedura_concorsuale: flag('Whether the practice is an insolvency procedure.'),
    calcolato_prossima_data: date("Computed. The day of the practice's next open event."),
    calcolato_prossimo_evento: link("Computed. The practice's next open event."),
    calcolato_allarme: text('Computed. The alarm the practice raises today, if any.'),
    calcolato_parti: list('Computed. The parties of the practice (client, counterparty, their lawyers…), each as «role: name», in their order. They are changed in the app only.'),
  },
  proceeding: {
    codice: text('The proceeding code, for example P-001-A. Its identity: never changed.'),
    pratica: link('The practice the proceeding belongs to.'),
    tipo: text('The proceeding type (a value of the proceeding types list).'),
    rito: text('The rite (a value of the rites list).'),
    grado: text('The degree of the proceeding.'),
    oggetto: text('The subject of the proceeding.'),
    ruolo_cliente: text('The role of the client in the proceeding (a value of the client roles list).'),
    ufficio: text('The court (a value of the courts list).'),
    sezione: text('The section of the court.'),
    rg: text('The docket number (RG).'),
    numero_provvedimento: text('The number of the decision.'),
    valore_causa: euros('The value of the case.'),
    valore_indeterminabile: flag('Whether the value of the case cannot be determined.'),
    spese_liquidate: euros('The costs awarded.'),
    spese_incassate: euros('The costs collected.'),
    stato: closed(v.PROCEEDING_STATUSES, 'The proceeding state.'),
    esito: text('The outcome of the proceeding.'),
    sospensione_feriale: closed(['yes', 'no'], 'Whether the summer suspension of terms applies. Empty means not stated: the engine then gives the earlier date and marks it.'),
    calcolato_parti: list('Computed. The parties of this proceeding alone (the judge, an expert…), each as «role: name». They are changed in the app only.'),
  },
  event: {
    codice: text('The event code, for example E-0001. Its identity: never changed. A new event has none: the app gives it the next one.'),
    pratica: link('The practice of the event.'),
    procedimento: link('The proceeding the event belongs to.'),
    tipo: closed(v.EVENT_TYPES, 'The kind of event.'),
    titolo: text('The title of the event.'),
    data: date('The date, written by hand. Empty on an event computed from another, and on an undated event («Senza data»: the app raises an alert until it has a date).'),
    ora: time('The time of the event.'),
    regola: text('The code of the term rule that computes the date from the origin event.'),
    data_manuale: date('A day written by hand over a computed date: it wins, the computed date stays visible.'),
    modalita: closed(v.EVENT_MODES, 'How a hearing is held.'),
    perentorio: flag('Whether the term is peremptory.'),
    responsabile: text("The member of the firm who answers for the event, by name. Empty: the practice's responsible answers."),
    preavviso_giorni: { type: 'integer', description: 'The alert threshold in days. Empty means 7.' },
    da_verificare: flag('Whether the date is to be verified.'),
    stato: closed(v.EVENT_STATUSES, 'The event state. The last six close it.'),
    data_adempimento: date('The day the event was received or filed.'),
    ricontrollo: date('The day to look at the event again.'),
    esito_udienza: text('The outcome of a hearing.'),
    canale: closed(v.EVENT_CHANNELS, 'The channel of a filing.'),
    ricevute_complete: flag('Whether the receipts of a telematic filing are complete.'),
    ricevute_anomalia: flag('Whether a receipt says the filing or the notice went wrong (the firm\'s «Anomalia»).'),
    ricevute_archiviate: flag('Whether the receipts are archived.'),
    ricevute_archiviate_il: date('The day the receipts were archived.'),
    ora_ricezione: time('The time a notification by PEC was received.'),
    importo_atteso: euros('The amount expected.'),
    importo_pagato: euros('The amount paid.'),
    calcolato_da: link('Computed. The event this one is computed from.'),
    calcolato_data: date('Computed. The date the rule gives.'),
    calcolato_data_effettiva: date('Computed. The date the event counts on: the hand-written day, else the computed one, else its own.'),
    calcolato_giorni_mancanti: { type: 'integer', description: 'Computed. Days from today to the effective date; negative when it is past.' },
    calcolato_allarme: text('Computed. The alarm the event raises today, if any.'),
    calcolato_regola_validata: flag('Computed. Whether the rule that gave the date is validated.'),
    calcolato_segnalazioni: list('Computed. The marks that go with the computed date (a day shifted, a rule not validated…).'),
    calcolato_compiti_aperti: list('Computed. The open tasks the event generated, as links.'),
  },
  task: {
    id: text('The id of the task. Its identity: never changed.'),
    pratica: link('The practice (dossier) the task is filed under.'),
    titolo: text('The title of the task. Its description is the body of the file.'),
    padre: link('The task this one is a subtask of.'),
    priorita: { type: 'integer', description: 'From 1, the most urgent, to 4, the default.' },
    pianificata: date('The day the task is planned for.'),
    ora_pianificata: time('The time the task is planned for.'),
    scadenza: date('The due day. On a task with `calcolato_evento` it follows the event and an edit is refused.'),
    ora_scadenza: time('The due time.'),
    ricorrenza: text('The repetition, an RFC 5545 rule of the closed subset the app knows. Not allowed on a task with `calcolato_evento`.'),
    completata: date('The day the task was completed. Empty while it is open.'),
    responsabile: text('The member of the firm the task is given to, by name.'),
    calcolato_evento: link('Computed. The event that generated the task.'),
  },
  diary: {
    tipo: closed(['diario'], 'The kind of file.'),
    pratica: link('The practice the diary belongs to.'),
  },
  note: {
    id: text('The id of the note. Its identity: never changed.'),
    pratica: link('The practice (dossier) the note belongs to.'),
    riferita_a: text('The source (an article, a decision) the note is about as a whole, as a link when the source has a file in Fonti.'),
  },
  'anchored-note': {
    id: text('The id of the note. Its identity: never changed.'),
    fonte: text('Read-only. The article the note is anchored in, as the practices cite it. An edit is rewritten: the anchor lives only in the app.'),
    passaggio: text('Read-only. The passage of the source the note is anchored on. An edit is rewritten: the anchor lives only in the app.'),
    calcolato_pratiche: list('Computed. The practices that hold the article, as links: each of their files links to this note.'),
  },
  documents: {
    tipo: closed(['documenti'], 'The kind of file.'),
    pratica: link('The practice the list belongs to.'),
  },
  view: {
    tipo: closed(['vista'], 'The kind of file.'),
    calcolato_il: date('Computed. The day the view was computed for.'),
    calcolato_eventi: { type: 'integer', description: 'Computed. How many events the view lists.' },
  },
};

/** Keys Obsidian itself adds to a note, which no schema should refuse. */
export const OBSIDIAN_KEYS = ['tags', 'aliases', 'cssclasses'] as const;

export const isComputedKey = (key: string): boolean => key.startsWith('calcolato_');

/** The JSON Schema (draft 2020-12) of a kind of file's front matter. */
export function schemaFor(kind: Kind): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const [key, def] of Object.entries(KEYS[kind])) {
    const base: Record<string, unknown> = { description: def.description };
    // An empty value is allowed everywhere: it means «none».
    base.type = [def.type, 'null'];
    if (def.type === 'array') base.items = { type: 'string' };
    if (def.enum) base.enum = [...def.enum, null];
    if (def.format === 'date') base.pattern = '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$';
    if (def.format === 'time') base.pattern = '^([01]\\d|2[0-3]):[0-5]\\d$';
    if (def.format === 'wikilink') base.pattern = '^\\[\\[[^\\[\\]]+\\]\\]$';
    properties[key] = base;
  }
  for (const key of OBSIDIAN_KEYS) properties[key] = { description: "Added by Obsidian; the app does not use it.", type: ['array', 'string', 'null'] };
  const required = kind === 'practice' || kind === 'proceeding' ? ['codice'] : kind === 'task' || kind === 'anchored-note' ? ['id'] : [];
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: `Front matter of a LexCraft file: ${kind}`,
    description: 'Flat YAML front matter. A key that begins with `calcolato_` is computed by the app: an edit to it is ignored. An empty value means none.',
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  };
}

/** The file names in `_lexcraft/schema/` and the kind each describes. */
export const SCHEMA_FILES: Record<Kind, string> = {
  practice: 'pratica.json',
  proceeding: 'procedimento.json',
  event: 'evento.json',
  task: 'compito.json',
  diary: 'diario.json',
  note: 'nota.json',
  'anchored-note': 'nota-ancorata.json',
  documents: 'documenti.json',
  view: 'vista.json',
};
