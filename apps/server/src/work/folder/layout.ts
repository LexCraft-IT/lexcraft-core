import { renderDocument, wikilink, type FrontMatter } from './frontMatter';
import { escapeDiaryText } from './merge';
import { AGENTS_MD, CLAUDE_MD, DOCUMENTS_BODY, README_MD } from './guide';
import { KINDS, SCHEMA_FILES, schemaFor } from './keys';
import type { AnchoredNoteData, EventData, FolderModel, PartyData, PracticeData, ProceedingData, TaskData, ViewEventData } from './model';
import { safeName, shortId, uniqueNames } from './names';
import { conflictsDocument, type FolderReview } from './review';

/**
 * The practice folder as a list of files (spec §8.1), from the model alone: no database, no disk. `layoutFolder` is the one
 * place paths, names and keys are decided.
 *
 * - Who owns a file: `app` (the app's alone: the guides, the schemas, the views, the conflicts list: rewritten whenever its
 *   text differs), `editable` (a person or an agent may edit it: the app does not write over a copy that was changed
 *   outside), `source` (the stored text of a norm, byte for byte, read-only on disk, spec §8.5).
 * - Names: a code and a short title by default; with `names: 'codes'` only the codes, so a path, which shows up in logs,
 *   indexes and sync clients, carries no name (spec §8.1).
 */

export type FileOwner = 'app' | 'editable' | 'source';
export type FolderFile = {
  /** Relative to the folder's root, always with `/`. */
  path: string;
  /** What kind of file: guide, schema, conflicts, view, practice, proceeding, event, task, diary, note, anchored-note, source, documents. */
  entity: string;
  /** The code or id of what it shows. */
  code: string | null;
  content: string;
  owner: FileOwner;
};
export type FolderPlan = { files: FolderFile[]; dirs: string[] };
export type NameStyle = 'titles' | 'codes';
/**
 * The names the app first wrote files under (read from `WorkFolderFile` by the writer, only those of the style in force):
 * a practice's folder by its code, and a note's or a source's file stem by `<entity>:<id>`. Names, paths and the links that
 * name them all come from this one table, so a link always points at the file that exists.
 */
export type Pins = { folders?: ReadonlyMap<string, string>; stems?: ReadonlyMap<string, string> };

/** Where the app's own files sit. */
export const APP_DIR = '_lexcraft';
export const SCHEMA_DIR = `${APP_DIR}/schema`;
/** Where the writer keeps what was in the folder before it wrote over it (`writer.ts`): the lawyer's own files. */
export const PREEXISTING_DIR = `${APP_DIR}/preesistenti`;
export const SCADENZARIO = 'Scadenzario';
export const PRACTICES_DIR = 'Pratiche';
/** The anchored notes, one file each, beside `Pratiche/`: a note is the lawyer's, not one practice's (it has no dossier, only an article's key). */
export const ANCHORED_DIR = 'Note ancorate';

/**
 * Everything the layout puts at the folder's root (the guides beside the folders): the only names «Cancella anche le
 * cartelle delle pratiche» removes there (T201, `src/local/wipe.ts`); the root itself and anything else stay.
 */
export const ROOT_ENTRIES: readonly string[] = [APP_DIR, PRACTICES_DIR, ANCHORED_DIR, SCADENZARIO, 'AGENTS.md', 'CLAUDE.md', 'README.md'];

/** The marks around what the app writes inside a file a person also edits (the practice's file). */
export const BLOCK_BEGIN = (name: string): string => `<!-- lexcraft:begin ${name} -->`;
export const BLOCK_END = '<!-- lexcraft:end -->';

const euros = (cents: number | null): number | null => (cents === null ? null : cents / 100);
const link = (code: string | null): string | null => (code === null ? null : wikilink(code));

/** A block the app writes inside a body, between marks, or nothing when it has no lines. */
function block(name: string, heading: string, lines: readonly string[]): string {
  if (lines.length === 0) return '';
  return [BLOCK_BEGIN(name), `## ${heading}`, '', ...lines, BLOCK_END].join('\n');
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** A passage quoted in a list: a line, at most `max` characters. */
const excerpt = (text: string, max = 200): string => {
  const line = oneLine(text);
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : line;
};

/** A note's file name in the `codes` style: no word of the lawyer's in it. */
export const noteCodeName = (id: string): string => `N-${shortId(id, 8)}`;
/** An anchored note's, in the same style. */
export const anchoredCodeName = (id: string): string => `A-${shortId(id, 8)}`;

/** The folder of a practice: its code and a short title, or its code alone. */
export function practiceFolder(practice: Pick<PracticeData, 'code' | 'title'>, names: NameStyle, pins: Pins = {}): string {
  const pinned = pins.folders?.get(practice.code);
  if (pinned !== undefined) return pinned;
  if (names === 'codes') return practice.code;
  const title = safeName(practice.title, '');
  return title === '' ? practice.code : `${practice.code} ${title}`;
}

// --- Fronts of each kind -------------------------------------------------------------------------------------------

/** The role of a party as the app's pages say it. */
const PARTY_ROLE_LABELS: Record<string, string> = {
  client: 'Cliente',
  counterparty: 'Controparte',
  counterparty_lawyer: 'Avvocato di controparte',
  co_counsel: 'Codifensore',
  domiciliary: 'Domiciliatario',
  judge: 'Giudice',
  expert: 'Consulente tecnico',
  third_party: 'Terzo',
  trustee: 'Curatore',
  other: 'Altro',
};

/** A party as one line: «Cliente: name»; a role «other» says its own words when it has them. */
export const partyLine = (party: PartyData): string =>
  `${party.role === 'other' && party.label ? oneLine(party.label) : (PARTY_ROLE_LABELS[party.role] ?? party.role)}: ${oneLine(party.name)}`;

function practiceFront(p: PracticeData): FrontMatter {
  return {
    codice: p.code,
    titolo: p.title,
    responsabile: p.responsible,
    collaboratore: p.collaborator,
    stato: p.status,
    esito: p.outcome,
    preventivo: p.quoteStatus,
    importo_preventivo: euros(p.quoteAmountCents),
    procedura_concorsuale: p.insolvencyProcedure,
    calcolato_prossima_data: p.nextEventDate,
    calcolato_prossimo_evento: link(p.nextEventCode),
    calcolato_allarme: p.alarm,
    calcolato_parti: p.parties.map(partyLine),
  };
}

function proceedingFront(practice: string, p: ProceedingData): FrontMatter {
  return {
    codice: p.code,
    pratica: link(practice),
    tipo: p.type,
    rito: p.rite,
    grado: p.degree,
    oggetto: p.subject,
    ruolo_cliente: p.clientRole,
    ufficio: p.court,
    sezione: p.section,
    rg: p.docketNumber,
    numero_provvedimento: p.decisionNumber,
    valore_causa: euros(p.valueCents),
    valore_indeterminabile: p.valueIndeterminable,
    spese_liquidate: euros(p.costsAwardedCents),
    spese_incassate: euros(p.costsCollectedCents),
    stato: p.status,
    esito: p.outcome,
    sospensione_feriale: p.summerSuspension,
    calcolato_parti: p.parties.map(partyLine),
  };
}

function eventFront(practice: string, e: EventData): FrontMatter {
  return {
    codice: e.code,
    pratica: link(practice),
    procedimento: link(e.proceeding),
    tipo: e.type,
    titolo: e.title,
    data: e.date,
    ora: e.time,
    regola: e.rule,
    data_manuale: e.manualOverride,
    modalita: e.mode,
    perentorio: e.peremptory,
    responsabile: e.responsible,
    preavviso_giorni: e.noticeDays,
    da_verificare: e.toVerify,
    stato: e.status,
    data_adempimento: e.doneDate,
    ricontrollo: e.recheckOn,
    esito_udienza: e.hearingOutcome,
    canale: e.channel,
    ricevute_complete: e.receiptsComplete,
    ricevute_anomalia: e.receiptsAnomaly,
    ricevute_archiviate: e.receiptsArchived,
    ricevute_archiviate_il: e.receiptsArchivedOn,
    ora_ricezione: e.receivedAtTime,
    importo_atteso: euros(e.expectedAmountCents),
    importo_pagato: euros(e.paidAmountCents),
    calcolato_da: link(e.origin),
    calcolato_data: e.computedDate,
    calcolato_data_effettiva: e.effectiveDate,
    calcolato_giorni_mancanti: e.daysLeft,
    calcolato_allarme: e.alarm,
    calcolato_regola_validata: e.ruleValidated,
    calcolato_segnalazioni: e.marks,
    calcolato_compiti_aperti: e.openTaskIds.map((id) => wikilink(id)),
  };
}

function taskFront(practice: string, t: TaskData): FrontMatter {
  return {
    id: t.id,
    pratica: link(practice),
    titolo: t.title,
    padre: t.parentId === null ? null : wikilink(t.parentId),
    priorita: t.priority,
    pianificata: t.plannedDate,
    ora_pianificata: t.plannedTime,
    scadenza: t.dueDate,
    ora_scadenza: t.dueTime,
    ricorrenza: t.recurrence,
    completata: t.completedOn,
    responsabile: t.responsible,
    calcolato_evento: link(t.eventCode),
  };
}

// --- The practice's files ------------------------------------------------------------------------------------------

/** The line that lists an event in a view or in the practice. */
const eventLine = (e: ViewEventData, practice = true): string =>
  `- ${e.effectiveDate ?? 'senza data'} · ${wikilink(e.code)} · ${e.type} · ${oneLine(e.title)}${practice ? ` · ${wikilink(e.practice)}` : ''}${e.alarm ? ` · ${oneLine(e.alarm)}` : ''}`;

function diaryBody(p: PracticeData): string {
  // By date only, and the sort is stable: entries of one day stay in the order they were written.
  const sorted = [...p.diary].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return ['# Diario', ...sorted.map((entry) => [`## ${entry.date} · ${entry.kind === 'outcome' ? 'esito' : 'nota'}`, `<!-- id:${entry.id} -->`, ...(entry.author ? [`*${oneLine(entry.author)}*`] : []), '', escapeDiaryText(entry.text.trim())].join('\n'))].join('\n\n');
}

/** The practice's folder: every file of it, and the folders to make. */
function practiceFiles(p: PracticeData, names: NameStyle, pins: Pins, anchoredStems: ReadonlyMap<string, string>, files: FolderFile[], dirs: string[]): void {
  const base = `${PRACTICES_DIR}/${practiceFolder(p, names, pins)}`;
  const pinned = (entity: string, ids: readonly string[]): Map<string, string> => new Map(ids.flatMap((id) => (pins.stems?.has(`${entity}:${id}`) ? [[id, pins.stems.get(`${entity}:${id}`) as string] as [string, string]] : [])));
  for (const sub of ['Eventi', 'Compiti', 'Note', 'Fonti']) dirs.push(`${base}/${sub}`);
  dirs.push(base);

  // Sources first: the anchored notes and the highlights link to their files.
  const withText = p.sources.filter((source) => source.text !== null);
  // A citation names a norm, not a client; a title the lawyer typed, standing in for one, is kept out of a path with the
  // codes setting, a name kept from before included.
  const uncited = (source: (typeof withText)[number]) => names === 'codes' && source.cited === false;
  const stems = uniqueNames(
    withText.map((source) => ({ key: source.id, base: uncited(source) ? `fonte-${shortId(source.id)}` : safeName(source.citation, 'fonte') })),
    pinned('source', withText.filter((source) => !uncited(source)).map((source) => source.id)),
  );
  const stemOf = (sourceId: string | null): string | null => (sourceId === null ? null : (stems.get(sourceId) ?? null));
  const citationOf = new Map(p.sources.map((source) => [source.id, source.citation]));
  const sourceRef = (sourceId: string | null): string | null => {
    const stem = stemOf(sourceId);
    if (stem !== null) return wikilink(stem);
    return sourceId === null ? null : (citationOf.get(sourceId) ?? null);
  };

  for (const source of p.sources) {
    const stem = stemOf(source.id);
    if (stem === null || source.text === null) continue;
    // The file IS the stored text: no front matter, no added newline, not one character different.
    files.push({ path: `${base}/Fonti/${stem}.md`, entity: 'source', code: source.id, content: source.text, owner: 'source' });
  }

  // The practice.
  const sourceLines = p.sources.map((source) => (stemOf(source.id) !== null ? `- ${wikilink(stemOf(source.id) as string)}` : `- ${oneLine(source.citation)}`));
  const proceedingLines = p.proceedings.map((proc) => `- ${wikilink(proc.code)}${proc.type ? ` · ${oneLine(proc.type)}` : ''}${proc.court ? ` · ${oneLine(proc.court)}` : ''}`);
  const highlightLines = p.highlights.map((h) => {
    const ref = sourceRef(h.sourceId);
    return `- ${ref ? `${ref}: ` : ''}«${excerpt(h.text)}»${h.color ? ` (${h.color})` : ''}${h.note ? ` — ${excerpt(h.note)}` : ''}`;
  });
  // One link to each anchored note on the articles the practice holds: the note itself is one file for all of them.
  const anchoredLines = p.anchoredNotes.flatMap((note) => (anchoredStems.has(note.id) ? [`- ${wikilink(anchoredStems.get(note.id) as string)} · «${excerpt(note.passage, 120)}»`] : []));
  const documentLines = p.documents.map((doc) => `- ${oneLine(doc.name)} · versione ${doc.version} · ${doc.addedOn}`);
  const practiceBody = [
    (p.notes ?? '').trim(),
    block('procedimenti', 'Procedimenti', proceedingLines),
    block('fonti', 'Fonti', sourceLines),
    block('note-ancorate', 'Note ancorate (collegamenti)', anchoredLines),
    block('evidenziazioni', 'Evidenziazioni (in sola lettura)', highlightLines),
    block('documenti-nell-app', 'File della pratica nell’app (in sola lettura)', documentLines),
  ].filter((part) => part !== '').join('\n\n');
  files.push({ path: `${base}/${p.code}.md`, entity: 'practice', code: p.code, content: renderDocument(practiceFront(p), practiceBody), owner: 'editable' });

  for (const proceeding of p.proceedings) {
    files.push({ path: `${base}/${proceeding.code}.md`, entity: 'proceeding', code: proceeding.code, content: renderDocument(proceedingFront(p.code, proceeding), proceeding.notes ?? ''), owner: 'editable' });
  }
  for (const event of p.events) {
    files.push({ path: `${base}/Eventi/${event.code}.md`, entity: 'event', code: event.code, content: renderDocument(eventFront(p.code, event), event.notes ?? ''), owner: 'editable' });
  }
  for (const task of p.tasks) {
    files.push({ path: `${base}/Compiti/${task.id}.md`, entity: 'task', code: task.id, content: renderDocument(taskFront(p.code, task), task.description ?? ''), owner: 'editable' });
  }
  files.push({ path: `${base}/Diario.md`, entity: 'diary', code: p.code, content: renderDocument({ tipo: 'diario', pratica: link(p.code) }, diaryBody(p)), owner: 'editable' });
  files.push({ path: `${base}/Documenti.md`, entity: 'documents', code: p.code, content: renderDocument({ tipo: 'documenti', pratica: link(p.code) }, DOCUMENTS_BODY), owner: 'editable' });

  // The dossier's free notes, one file each, named by their title and a short id (the id alone with `codes`).
  const noteNames = uniqueNames(p.notesFree.map((note) => ({ key: note.id, base: names === 'codes' ? noteCodeName(note.id) : safeName(note.title, 'Nota') })), pinned('note', p.notesFree.map((note) => note.id)));
  for (const note of p.notesFree) {
    const front: FrontMatter = { id: note.id, pratica: link(p.code), riferita_a: sourceRef(note.aboutSourceId) };
    files.push({ path: `${base}/Note/${noteNames.get(note.id)}.md`, entity: 'note', code: note.id, content: renderDocument(front, note.text), owner: 'editable' });
  }
}

/**
 * The anchored notes of the whole folder: one file for each annotation, however many practices hold its article, with the
 * practices that do as links. The name is «Nota su» and the article's citation (the code alone with `codes`), so it never shares a
 * name with the article's own file in `Fonti/` (a wikilink names a file by its name alone), pinned once written, and unique in
 * the folder. Returns the files and each note's file name, which the practices link to.
 */
function anchoredFiles(practices: readonly PracticeData[], names: NameStyle, pins: Pins): { files: FolderFile[]; stems: Map<string, string> } {
  const first = new Map<string, AnchoredNoteData>();
  const holders = new Map<string, string[]>();
  for (const practice of practices) {
    for (const note of practice.anchoredNotes) {
      if (!first.has(note.id)) first.set(note.id, note);
      holders.set(note.id, [...(holders.get(note.id) ?? []), practice.code]);
    }
  }
  const notes = [...first.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const pinned = new Map(notes.flatMap((note) => (pins.stems?.has(`anchored-note:${note.id}`) ? [[note.id, pins.stems.get(`anchored-note:${note.id}`) as string] as [string, string]] : [])));
  const stems = uniqueNames(notes.map((note) => ({ key: note.id, base: names === 'codes' ? anchoredCodeName(note.id) : safeName(note.citation === '' ? 'Nota ancorata' : `Nota su ${note.citation}`, 'Nota ancorata') })), pinned);
  const files = notes.map((note): FolderFile => {
    const front: FrontMatter = {
      id: note.id,
      fonte: note.citation === '' ? null : note.citation,
      passaggio: note.passage,
      calcolato_pratiche: [...new Set(holders.get(note.id))].sort().map((code) => wikilink(code)),
    };
    return { path: `${ANCHORED_DIR}/${stems.get(note.id)}.md`, entity: 'anchored-note', code: note.id, content: renderDocument(front, note.text), owner: 'editable' };
  });
  return { files, stems };
}

// --- The views, the guides, the schemas --------------------------------------------------------------------------------

function viewFile(name: string, heading: string, today: string, events: readonly ViewEventData[], lines: readonly string[]): FolderFile {
  const body = [`# ${heading}`, lines.length === 0 ? 'Nessun evento.' : lines.join('\n')].join('\n\n');
  return { path: `${SCADENZARIO}/${name}.md`, entity: 'view', code: null, content: renderDocument({ tipo: 'vista', calcolato_il: today, calcolato_eventi: events.length }, body), owner: 'app' };
}

function views(model: FolderModel): FolderFile[] {
  const month = model.month;
  const days = [...new Set(month.events.map((event) => event.effectiveDate ?? ''))].sort();
  const monthLines = days.flatMap((day) => [`### ${day}`, ...month.events.filter((event) => (event.effectiveDate ?? '') === day).map((event) => eventLine(event))]);
  const rules = model.rules.map((rule) => `- \`${rule.code}\` · ${oneLine(rule.description)} · ${rule.direction === 'forward' ? 'in avanti' : 'all’indietro'} ${rule.quantity} ${rule.unit}${rule.reference ? ` · ${oneLine(rule.reference)}` : ''} · ${rule.validated ? 'validata' : 'non validata'}`);
  return [
    viewFile('Settimana', `Settimana, dal ${model.today}`, model.today, model.week, model.week.map((event) => eventLine(event))),
    viewFile('Mese', `Mese, dal ${month.first} al ${month.last}`, model.today, month.events, monthLines),
    viewFile('Allarmi', 'Allarmi', model.today, model.alarms, model.alarms.map((event) => eventLine(event))),
    {
      path: `${SCADENZARIO}/Regole.md`,
      entity: 'view',
      code: null,
      content: renderDocument({ tipo: 'vista', calcolato_il: model.today, calcolato_eventi: 0 }, ['# Regole dei termini', rules.length === 0 ? 'Nessuna regola.' : rules.join('\n')].join('\n\n')),
      owner: 'app',
    },
  ];
}

function appFiles(review: FolderReview | undefined): FolderFile[] {
  const app = (path: string, entity: string, content: string): FolderFile => ({ path, entity, code: null, content, owner: 'app' });
  return [
    app('AGENTS.md', 'guide', AGENTS_MD),
    app('CLAUDE.md', 'guide', CLAUDE_MD),
    app('README.md', 'guide', README_MD),
    app(`${APP_DIR}/conflitti.md`, 'conflicts', conflictsDocument(review)),
    ...KINDS.map((kind) => app(`${SCHEMA_DIR}/${SCHEMA_FILES[kind]}`, 'schema', `${JSON.stringify(schemaFor(kind), null, 2)}\n`)),
  ];
}

/**
 * The whole folder, from the model. Paths are unique: a practice's code is, and so is each name within its folder. `review`
 * is what the read-back found and left for the lawyer: it is all `_lexcraft/conflitti.md` says.
 */
export function layoutFolder(model: FolderModel, names: NameStyle = 'titles', pins: Pins = {}, review?: FolderReview): FolderPlan {
  const files: FolderFile[] = [...appFiles(review), ...views(model)];
  const dirs: string[] = [APP_DIR, SCHEMA_DIR, SCADENZARIO, PRACTICES_DIR, ANCHORED_DIR];
  const practices = [...model.practices].sort((a, b) => (a.code < b.code ? -1 : 1));
  const anchored = anchoredFiles(practices, names, pins);
  for (const practice of practices) practiceFiles(practice, names, pins, anchored.stems, files, dirs);
  files.push(...anchored.files);
  return { files, dirs };
}
