/**
 * What the practice folder is written from (spec §8.1): plain data read from the database in one place (`load.ts`) and
 * turned into files by a pure function (`layout.ts`), so the layout is tested without a database. Every field is a value as
 * the services hold it: civil days as `YYYY-MM-DD`, times as `HH:MM`, money in whole cents.
 */

export type EventData = {
  code: string;
  /** The row's version when it was read: the read-back writes with it, so a row that moved meanwhile is refused (409), never overwritten. */
  version: number;
  proceeding: string;
  type: string;
  title: string;
  date: string | null;
  time: string | null;
  /** The code of the event this one is computed from. */
  origin: string | null;
  rule: string | null;
  manualOverride: string | null;
  computedDate: string | null;
  effectiveDate: string | null;
  daysLeft: number | null;
  ruleValidated: boolean | null;
  /** The texts of the marks that go with the computed date. */
  marks: string[];
  mode: string | null;
  peremptory: boolean;
  /** Who answers for it, a member of the firm, by name: its own, not the practice's. */
  responsible: string | null;
  noticeDays: number | null;
  toVerify: boolean;
  notes: string | null;
  status: string;
  /** The text of the alarm raised today, if any. */
  alarm: string | null;
  doneDate: string | null;
  recheckOn: string | null;
  hearingOutcome: string | null;
  channel: string | null;
  receiptsComplete: boolean;
  receiptsAnomaly: boolean;
  receiptsArchived: boolean;
  receiptsArchivedOn: string | null;
  receivedAtTime: string | null;
  expectedAmountCents: number | null;
  paidAmountCents: number | null;
  /** The ids of its tasks still to do. */
  openTaskIds: string[];
  /** In a practice that is not closed and not in a closing state. */
  open: boolean;
};

export type ProceedingData = {
  code: string;
  version: number;
  type: string | null;
  rite: string | null;
  degree: string | null;
  subject: string | null;
  clientRole: string | null;
  court: string | null;
  section: string | null;
  docketNumber: string | null;
  decisionNumber: string | null;
  valueCents: number | null;
  valueIndeterminable: boolean;
  costsAwardedCents: number | null;
  costsCollectedCents: number | null;
  status: string;
  outcome: string | null;
  notes: string | null;
  summerSuspension: string | null;
  /** The parties of the proceeding alone (a judge, an expert), in their order. */
  parties: PartyData[];
};

export type TaskData = {
  id: string;
  title: string;
  description: string | null;
  parentId: string | null;
  priority: number;
  plannedDate: string | null;
  plannedTime: string | null;
  dueDate: string | null;
  dueTime: string | null;
  recurrence: string | null;
  completedOn: string | null;
  /** The code of the event that generated it. */
  eventCode: string | null;
  /** The member of the firm the task is given to, by name, and its id (what a change from the folder is checked against). */
  responsible: string | null;
  responsibleId?: string | null;
};

/** `author`: the member who wrote it, by name, or the name written with it when it came from a workbook or an import. */
export type DiaryData = { id: string; date: string; author: string | null; text: string; kind: string };

/**
 * A party of a practice or of a proceeding (spec 2026-12-03 §2.2): a subject of the address book with a role. Its
 * subject's name and the role's free words are a client's data, like everything else in the folder.
 */
export type PartyData = { role: string; label: string | null; name: string };

/** A free note of the dossier (an entry of type note). */
export type NoteData = { id: string; title: string; text: string; aboutSourceId: string | null };

/** A norm or a decision of the dossier. `text` is the stored text, byte for byte, or null when none is stored. */
export type SourceData = {
  id: string;
  kind: 'norm' | 'decision';
  citation: string;
  text: string | null;
  /** False when `citation` is the entry's title, as the lawyer typed it, for want of a citation: then it never names a file with the codes setting. */
  cited?: boolean;
};

/**
 * A note anchored on a passage: the passage and the note, the anchor itself stays in the database. One annotation is one note
 * however many practices hold its article (it has no dossier, only the article's key): each practice lists it, the folder
 * writes it once. `citation` is the article's, as the practice that lists it cites it.
 */
export type AnchoredNoteData = { id: string; sourceId: string | null; citation: string; passage: string; text: string };

export type HighlightData = { sourceId: string | null; text: string; color: string | null; note: string | null };

export type DocumentData = { name: string; version: number; addedOn: string };

export type PracticeData = {
  code: string;
  version: number;
  /** The dossier's name. */
  title: string;
  /** The parties of the whole practice, in their order; a proceeding's own are on the proceeding. */
  parties: PartyData[];
  /** Members of the firm, by name. */
  responsible: string | null;
  collaborator: string | null;
  status: string;
  outcome: string | null;
  quoteStatus: string | null;
  quoteAmountCents: number | null;
  notes: string | null;
  insolvencyProcedure: boolean;
  nextEventCode: string | null;
  nextEventDate: string | null;
  alarm: string | null;
  proceedings: ProceedingData[];
  events: EventData[];
  tasks: TaskData[];
  diary: DiaryData[];
  notesFree: NoteData[];
  anchoredNotes: AnchoredNoteData[];
  sources: SourceData[];
  highlights: HighlightData[];
  documents: DocumentData[];
};

export type RuleData = {
  code: string;
  description: string;
  reference: string | null;
  direction: string;
  quantity: number;
  unit: string;
  validated: boolean;
};

/** An event as the week, month and alarms views list it. */
export type ViewEventData = { code: string; practice: string; title: string; type: string; effectiveDate: string | null; daysLeft: number | null; alarm: string | null; status: string };

export type FolderModel = {
  /** The civil day in Rome the model is computed for. */
  today: string;
  practices: PracticeData[];
  week: ViewEventData[];
  month: { first: string; last: string; events: ViewEventData[] };
  alarms: ViewEventData[];
  rules: RuleData[];
};
