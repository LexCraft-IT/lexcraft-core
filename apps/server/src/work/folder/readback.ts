import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { WorkFolderFile } from '../../generated/prisma-local/client';
import { AppError } from '../../middleware/errorHandler';
import { RECURRENCE_RULE_VALUES, type RecurrenceRule } from '../../tasks/recurrence';
import { completeTask, reopenTask, serializeTask, trashTask, updateTask, type TaskExpectation } from '../../tasks/tasks';
import { hasNoNul } from '../../lingo/noNul';
import { workDb } from '../db';
import { nameKey } from '../names';
import { updateImpegno } from '../service/impegni';
import { createDiaryEntries, createDiarySchema } from '../service/diary';
import { createEvent, createEventSchema, trashEvent, updateEvent, updateEventSchema } from '../service/events';
import { anchoredTextSchema, updateAnchoredNoteText } from '../service/anchoredNotes';
import { createNote, noteTextSchema, trashNote, updateNoteText } from '../service/notes';
import { renamePractice, trashPractice, updatePractice, updatePracticeSchema } from '../service/practices';
import { trashProceeding, updateProceeding, updateProceedingSchema } from '../service/proceedings';
import { STALE_COPY, todayRome, withChangeSource } from '../service/common';
import * as v from '../validation';
import { isFlat, parseDocument } from './frontMatter';
import { KEYS, OBSIDIAN_KEYS, type Kind } from './keys';
import { ANCHORED_DIR, type FolderPlan } from './layout';
import { mergeDocs, normBody, parseDiary, practiceNotes, entryKey, sameValue, type Doc, type Merged } from './merge';
import type { FolderModel } from './model';
import { resolveInside } from './names';
import { reviewId, shown, type Conflict, type ConflictValue, type DeletedFile, type FolderReview, type IgnoredEdit, type InvalidFile } from './review';
import { fingerprintOf, pathBeforeRemoval } from './writer';
import { MAX_FILE_BYTES, readRegular } from './safeRead';

export { MAX_FILE_BYTES };

/**
 * Reads the practice folder back (spec §8.2, §8.4, §8.5): finds what a person or an agent changed outside the app and
 * applies it **through the services**, never to the database directly, so versions, `WorkChange` rows, recomputation and
 * the rules of the screens are the same as for an API write.
 *
 * - **Identity is the code in the file, not its path.** A file moved or renamed keeps its entity and its record follows the
 *   new path; the writer then puts it back in its canonical place. When the file at the recorded path is still there it is the
 *   file, and a second file with its code is the one refused; when it is gone and two or more files claim the code, all are
 *   refused, and no deletion is proposed while a file still stands for it.
 * - **Safe.** The front matter goes through the YAML core schema with no custom tags, aliases or merge keys (`frontMatter.ts`),
 *   under a size limit, and is checked against `keys.ts`: unknown keys, wrong types, values outside a closed list, an
 *   impossible date. An invalid file is applied in no part and left untouched; it is listed with a fixed Italian reason that
 *   never repeats a value.
 * - **Three-way.** The base is the text the app last wrote (`WorkFolderFile`); a field changed only in the file is applied, a
 *   field changed on both sides differently is a conflict and applied nowhere (`merge.ts`). The diary is append-only: a new
 *   entry is created, a changed or removed earlier one is a conflict.
 * - **A deleted file deletes nothing.** It is proposed for the trash; the page answers by id (`resolve.ts`).
 * - **In the trash:** a file moved to `_lexcraft/rimossi/` (`writer.ts`) is not read until it is back in its place.
 * - **Not read back at all:** `Fonti/` (rule 23: the texts are data, the writer restores them), `Scadenzario/`, the guides and
 *   `_lexcraft/` and `Documenti.md`. Their files are neither read nor accepted, so the writer keeps them as they are.
 * - **Anchored notes** (the owner chose one common folder, 2 December): `Note ancorate/` at the root holds one file per note; its
 *   body is the note's text and is read back through the annotation's own write; `passaggio`, `fonte` and `calcolato_pratiche`
 *   are the app's, and nothing in a file reaches the anchor (rule 23). The copies in a practice's folder that an earlier layout
 *   wrote are not read: the writer removes them when untouched, and one that was edited is listed (`isLegacyAnchored`).
 * - **No client data leaves.** Reasons name keys of the schema, never values; nothing here logs.
 */

/** The most a file may be for the read-back to read it, and the most the walk visits. */
const MAX_FILES = 20_000;
const MAX_DEPTH = 8;

type Entity = 'practice' | 'proceeding' | 'event' | 'task' | 'diary' | 'note' | 'anchored-note';
const READ_ENTITIES: ReadonlySet<string> = new Set<Entity>(['practice', 'proceeding', 'event', 'task', 'diary', 'note', 'anchored-note']);
/** Recorded files the read-back knows and leaves alone: it must not take them for strangers. */
const HELD_ENTITIES: ReadonlySet<string> = new Set(['documents']);

/** `member`: the value is a member of the firm's name, given to the service as the member's id. */
type FieldDef = { field: string; required?: boolean; euros?: boolean; member?: boolean };
type Spec = { kind: Kind; identity: 'codice' | 'id' | null; fields: Record<string, FieldDef>; body: string | null };

const text = (field: string, required = false): FieldDef => ({ field, required });
const money = (field: string): FieldDef => ({ field, euros: true });
const member = (field: string): FieldDef => ({ field, member: true });

const SPECS: Record<Entity, Spec> = {
  practice: {
    kind: 'practice', identity: 'codice', body: 'notes',
    fields: {
      // The parties (`calcolato_parti`) are never read back: they change in the app only, where each is a subject of the address book.
      titolo: text('name', true), responsabile: member('responsibleMemberId'), collaboratore: member('collaboratorMemberId'), stato: text('status', true),
      esito: text('outcome'), preventivo: text('quoteStatus'), importo_preventivo: money('quoteAmountCents'), procedura_concorsuale: text('insolvencyProcedure', true),
    },
  },
  proceeding: {
    kind: 'proceeding', identity: 'codice', body: 'notes',
    fields: {
      tipo: text('type'), rito: text('rite'), grado: text('degree'), oggetto: text('subject'), ruolo_cliente: text('clientRole'), ufficio: text('court'), sezione: text('section'),
      rg: text('docketNumber'), numero_provvedimento: text('decisionNumber'), valore_causa: money('valueCents'), valore_indeterminabile: text('valueIndeterminable', true),
      spese_liquidate: money('costsAwardedCents'), spese_incassate: money('costsCollectedCents'), stato: text('status', true), esito: text('outcome'), sospensione_feriale: text('summerSuspension'),
    },
  },
  event: {
    kind: 'event', identity: 'codice', body: 'notes',
    fields: {
      tipo: text('type', true), titolo: text('title', true), data: text('date'), ora: text('time'), regola: text('rule'), data_manuale: text('manualOverride'), modalita: text('mode'),
      perentorio: text('peremptory', true), responsabile: member('responsibleMemberId'), preavviso_giorni: text('noticeDays'), da_verificare: text('toVerify', true), stato: text('status', true),
      data_adempimento: text('doneDate'), ricontrollo: text('recheckOn'), esito_udienza: text('hearingOutcome'), canale: text('channel'), ricevute_complete: text('receiptsComplete', true),
      ricevute_anomalia: text('receiptsAnomaly'),
      ricevute_archiviate: text('receiptsArchived', true), ricevute_archiviate_il: text('receiptsArchivedOn'), ora_ricezione: text('receivedAtTime'),
      importo_atteso: money('expectedAmountCents'), importo_pagato: money('paidAmountCents'),
    },
  },
  task: {
    kind: 'task', identity: 'id', body: 'description',
    fields: {
      titolo: text('title', true), priorita: text('priority', true), pianificata: text('plannedDate'), ora_pianificata: text('plannedTime'), scadenza: text('dueDate'),
      ora_scadenza: text('dueTime'), ricorrenza: text('recurrence'), completata: text('completed'), padre: text('parentId'), responsabile: member('responsibleMemberId'),
    },
  },
  note: { kind: 'note', identity: 'id', body: 'text', fields: {} },
  // Its body is the note's text; the anchor (`passaggio`, the article, the position) is the app's and never read back.
  'anchored-note': { kind: 'anchored-note', identity: 'id', body: 'text', fields: {} },
  diary: { kind: 'diary', identity: null, body: null, fields: {} },
};

const editableKeys = (entity: Entity): ReadonlySet<string> => new Set(Object.keys(SPECS[entity].fields));

// --- Types ----------------------------------------------------------------------------------------------------------

export type ReadbackInput = {
  userId: string;
  root: string;
  registerId: string;
  model: FolderModel;
  /** What the app would write now: the third side of every merge. */
  plan: FolderPlan;
  rows: readonly WorkFolderFile[];
  /** The firm's members not in the trash: a name in a file is one of theirs, or the file is invalid. */
  members: ReadonlyArray<FolderMember>;
  now: () => Date;
};

export type FolderMember = { id: string; name: string; shortName: string | null; state: string };

/**
 * A member's id from the name a file gives (spec 2026-12-03 §3.3): the same name ignoring case (`nameKey`), or the
 * short name. No member is ever made from a file; a member who left the firm takes nothing new. The reasons name the
 * key, never the value.
 */
export function memberOf(members: ReadonlyArray<FolderMember>, key: string, name: string): Converted {
  const wanted = nameKey(name);
  const found = members.filter((m) => nameKey(m.name) === wanted || (m.shortName !== null && nameKey(m.shortName) === wanted));
  const ids = [...new Set(found.map((m) => m.id))];
  if (ids.length === 0) return fail(`«${key}» non è il nome di un membro dello studio: i membri si aggiungono dall’app.`);
  if (ids.length > 1) return fail(`«${key}» è il nome di più membri dello studio: va scritto il nome completo di uno solo.`);
  if (found[0].state === 'left') return fail(`«${key}» è un membro che ha lasciato lo studio.`);
  return { ok: true, value: ids[0] };
}

export type Outcome = {
  /** The file's path now (relative, `/`). */
  path: string;
  entity: string;
  code: string | null;
  /** Its text, or null when it is not there. */
  text: string | null;
  rowId: string | null;
  /** The recorded path it was found away from. */
  movedFrom: string | null;
  practice: string | null;
  invalid: string | null;
  conflicts: ConflictValue[];
  ignored: string[];
  deleted: { actions: Array<'trash' | 'keep'> } | null;
  /** The service calls this file needs, validated already; in order. */
  run: (() => Promise<void>) | null;
  /** Once applied, the file's text becomes the base: the app writes over it from then on. */
  accept: boolean;
  /** To trash what the file stood for (a deletion proposal answered «trash»). */
  trash: (() => Promise<void>) | null;
};

/** `budgetExhausted`: the pass stopped reading for its byte budget (files after the cut were not read; no deletion proposed). */
export type Scan = { outcomes: Outcome[]; at: string; budgetExhausted?: boolean };

const blank = (path: string, entity: string, code: string | null, over: Partial<Outcome> = {}): Outcome => ({
  path, entity, code, text: null, rowId: null, movedFrom: null, practice: null, invalid: null, conflicts: [], ignored: [], deleted: null, run: null, accept: false, trash: null, ...over,
});

// --- Reading a file --------------------------------------------------------------------------------------------------

/** A key name fit to be echoed in a reason: a label of the schema, not whatever an agent wrote. */
const safeKey = (key: string): string => (/^[A-Za-z0-9_-]{1,40}$/.test(key) ? key : '(chiave illeggibile)');

function describeError(error: unknown): string {
  const e = error as { name?: string; message?: string; code?: string; linePos?: Array<{ line: number }> };
  switch (e?.message) {
    case 'no front matter': return 'Manca il front matter: le righe tra due «---» in cima al file.';
    case 'front matter not closed': return 'Il front matter non è chiuso da una riga «---».';
    case 'front matter too large': return 'Il front matter supera la dimensione consentita.';
    case 'front matter is not a mapping': return 'Il front matter deve essere un elenco di campi «chiave: valore».';
    case 'front matter has a custom tag': return 'Il front matter usa un tag YAML personalizzato («!!…»), che non è ammesso.';
    default: break;
  }
  // The loader refuses aliases and anchors outright (a resource-exhaustion attack is made of them).
  if (e?.name === 'ReferenceError') return 'Il front matter usa alias o ancore YAML, che non sono ammessi.';
  if (e?.name === 'YAMLParseError') return `Il front matter non è YAML valido (riga ${(e.linePos?.[0]?.line ?? 0) + 1}${e.code ? `, ${e.code}` : ''}).`;
  return 'Il file non si riesce a leggere come front matter e testo.';
}

/** A file's text as a document. A note may have no front matter at all: then the whole text is its body. */
function readDoc(raw: string, allowNoFront: boolean): Doc {
  const clean = raw.replace(/^﻿/, '');
  if (allowNoFront && !/^---[ \t]*(\r?\n|$)/.test(clean)) return { front: {}, body: clean };
  return parseDocument(clean);
}

type Claim = { entity: string | null; code: string; bad?: boolean };
const LINK = /^\[\[([^\[\]|#]+)\]\]$/;

/** The identity a file states in its front matter, if any. */
function claimOf(front: Record<string, unknown>): Claim | null {
  const codice = typeof front.codice === 'string' ? front.codice.trim() : '';
  if (codice !== '') {
    if (v.PRACTICE_CODE.test(codice)) return { entity: 'practice', code: codice };
    if (v.PROCEEDING_CODE.test(codice)) return { entity: 'proceeding', code: codice };
    if (v.EVENT_CODE.test(codice)) return { entity: 'event', code: codice };
    return { entity: null, code: codice, bad: true };
  }
  const id = typeof front.id === 'string' ? front.id.trim() : '';
  if (id !== '') return { entity: 'id', code: id };
  const practice = typeof front.pratica === 'string' ? LINK.exec(front.pratica.trim())?.[1] : undefined;
  if (practice && front.tipo === 'diario') return { entity: 'diary', code: practice };
  if (practice && front.tipo === 'documenti') return { entity: 'documents', code: practice };
  return null;
}

// --- Values -----------------------------------------------------------------------------------------------------------

type Converted = { ok: true; value: unknown } | { ok: false; reason: string };
const fail = (reason: string): Converted => ({ ok: false, reason });

/** One front matter value as the service takes it, or the reason it cannot be. */
function convert(kind: Kind, key: string, raw: unknown, def: FieldDef): Converted {
  const value = raw === '' ? null : raw;
  if (value === null || value === undefined) return def.required ? fail(`«${key}» non può restare vuoto.`) : { ok: true, value: null };
  const keyDef = KEYS[kind][key];
  if (!keyDef) return fail(`«${key}» non è modificabile.`);
  switch (keyDef.type) {
    case 'string':
      if (typeof value !== 'string') return fail(`«${key}» è un testo: va scritto tra virgolette.`);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') return fail(`«${key}» deve essere true o false.`);
      break;
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) return fail(`«${key}» deve essere un numero intero.`);
      break;
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail(`«${key}» deve essere un numero.`);
      const cents = Math.round(value * 100);
      if (Math.abs(value * 100 - cents) > 1e-6) return fail(`«${key}» è un importo in euro con al massimo due decimali.`);
      return { ok: true, value: cents };
    }
    default:
      return fail(`«${key}» non è modificabile.`);
  }
  if (keyDef.enum && !keyDef.enum.includes(value as string)) return fail(`«${key}» ha un valore non previsto (i valori ammessi sono nello schema, in _lexcraft/schema/).`);
  if (keyDef.format === 'date' && !v.isDay(value as string)) return fail(`«${key}» è una data non valida: va scritta AAAA-MM-GG (dal 1900 al 2199).`);
  if (keyDef.format === 'time' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value as string)) return fail(`«${key}» è un orario non valido: va scritto HH:MM.`);
  return { ok: true, value };
}

/** The service input from the fields to apply, or the reasons. */
function buildInput(entity: Entity, apply: ReadonlyArray<{ key: string; value: unknown }>, members: ReadonlyArray<FolderMember>): { input: Record<string, unknown>; errors: string[]; keyOf: Map<string, string> } {
  const spec = SPECS[entity];
  const input: Record<string, unknown> = {};
  const errors: string[] = [];
  const keyOf = new Map<string, string>();
  for (const { key, value } of apply) {
    const def = spec.fields[key];
    let converted = convert(spec.kind, key, value, def);
    if (converted.ok && def.member && typeof converted.value === 'string') converted = memberOf(members, key, converted.value);
    if (!converted.ok) errors.push(converted.reason);
    else input[def.field] = converted.value;
    keyOf.set(def.field, key);
  }
  return { input, errors, keyOf };
}

function reasonOf(error: z.ZodError, keyOf: ReadonlyMap<string, string>): string {
  return error.issues
    .slice(0, 3)
    .map((issue) => {
      const field = String(issue.path[0] ?? '');
      const label = field === 'notes' || field === 'description' || field === 'text' ? 'testo' : keyOf.get(field);
      // zod's own messages are English and never echo a value; the services' are fixed Italian.
      const message = /^(Invalid|Too |Unrecognized|Required)/.test(issue.message) ? 'valore non valido.' : issue.message;
      return label ? `«${label}»: ${message}` : message;
    })
    .join(' ');
}

const bodyOrNull = (body: string): string | null => (body === '' ? null : body);

// --- The walk -----------------------------------------------------------------------------------------------------------

/**
 * The Markdown files under `Pratiche/` (never `Fonti/`, nor a practice's `Note ancorate/` of an earlier layout) and in the common
 * `Note ancorate/`, relative to the root; never through a link.
 */
async function walk(root: string): Promise<Map<string, number>> {
  const found = new Map<string, number>();
  const visit = async (relative: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || found.size >= MAX_FILES) return;
    let entries;
    try {
      entries = await fs.readdir(resolveInside(root, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || found.size >= MAX_FILES) continue;
      const child = `${relative}/${entry.name}`;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (depth >= 1 && (entry.name === 'Fonti' || entry.name === 'Note ancorate')) continue;
        await visit(child, depth + 1);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        try {
          found.set(child, (await fs.lstat(resolveInside(root, child))).size);
        } catch {
          // Gone between the listing and the stat.
        }
      }
    }
  };
  try {
    const [rootReal, practicesReal] = await Promise.all([fs.realpath(root), fs.realpath(resolveInside(root, 'Pratiche'))]);
    if (practicesReal !== rootReal && !practicesReal.startsWith(rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep)) return found;
  } catch {
    return found;
  }
  await visit('Pratiche', 0);
  // The anchored notes sit in one folder of their own, at the root.
  try {
    const [rootReal, anchoredReal] = await Promise.all([fs.realpath(root), fs.realpath(resolveInside(root, ANCHORED_DIR))]);
    if (anchoredReal === rootReal || anchoredReal.startsWith(rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep)) await visit(ANCHORED_DIR, 1);
  } catch {
    // Not there yet.
  }
  return found;
}

/** A path as the file system compares it: without regard to case on macOS and Windows, as it is elsewhere. */
const foldPath = (relative: string): string => (process.platform === 'darwin' || process.platform === 'win32' ? relative.toLowerCase() : relative);

/** Whether anything is at a path, a link or a folder included. */
async function exists(root: string, relative: string): Promise<boolean> {
  try {
    await fs.lstat(resolveInside(root, relative));
    return true;
  } catch {
    return false;
  }
}

/**
 * A regular file's text; null when it is not there, is not a regular file, or its folder leads outside the root (a link in the
 * path): what is outside the practice folder is never read, whatever the records say.
 */
async function readText(root: string, relative: string, budget: Budget, head = false): Promise<string | null> {
  if (budget.bytes <= 0) {
    budget.exhausted = true;
    return null;
  }
  try {
    const target = resolveInside(root, relative);
    if (!(await fs.lstat(target)).isFile()) return null;
    const [rootReal, folderReal] = await Promise.all([fs.realpath(root), fs.realpath(path.dirname(target))]);
    if (folderReal !== rootReal && !folderReal.startsWith(rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep)) return null;
    // One open handle: no link, no hard link, no FIFO, never past the bound however the file grew (safeRead.ts).
    const text = await readRegular(target, head ? { maxBytes: HEAD_BYTES, head: true } : { maxBytes: MAX_FILE_BYTES });
    budget.bytes -= Buffer.byteLength(text, 'utf8');
    return text;
  } catch {
    return null;
  }
}

/**
 * What one pass may read and create: a folder is anyone's, and thousands of large files must not exhaust the memory of
 * the app or flood it with new rows. What is left is read on the next pass.
 */
type Budget = { bytes: number; creations: number; exhausted: boolean };
export const PASS_LIMITS = { bytes: 64 * 1024 * 1024, creations: 100 };
/** Enough of a file to read its front matter (at most 256 KiB): what a file elsewhere in a practice's folder is read for. */
const HEAD_BYTES = 260 * 1024;

// --- The scan --------------------------------------------------------------------------------------------------------------

type Ctx = {
  input: ReadbackInput;
  prefer: ReadonlySet<string>;
  planBy: Map<string, { path: string; content: string }>;
  folderToPractice: Map<string, string>;
  rowsByIdentity: Map<string, WorkFolderFile>;
  versions: { practice: Map<string, number>; proceeding: Map<string, number>; event: Map<string, number> };
  taskIds: Map<string, Set<string>>;
};

const practiceOfPath = (ctx: Ctx, relative: string): string | null => {
  const [top, folder] = relative.split('/');
  return top === 'Pratiche' ? (ctx.folderToPractice.get(folder ?? '') ?? null) : null;
};

/** An anchored note's file in a practice's folder, as an earlier layout wrote it: not read, see `scanFolder`. */
export const isLegacyAnchored = (row: { entity: string; path: string }): boolean => row.entity === 'anchored-note' && row.path.startsWith('Pratiche/');

function context(input: ReadbackInput, prefer: ReadonlySet<string>): Ctx {
  const planBy = new Map<string, { path: string; content: string }>();
  const folderToPractice = new Map<string, string>();
  for (const file of input.plan.files) {
    if (file.owner !== 'editable' || !file.code) continue;
    planBy.set(`${file.entity}:${file.code}`, { path: file.path, content: file.content });
    if (file.entity === 'practice') folderToPractice.set(file.path.split('/')[1], file.code);
  }
  const rowsByIdentity = new Map<string, WorkFolderFile>();
  for (const row of input.rows) if (row.code && (READ_ENTITIES.has(row.entity) || HELD_ENTITIES.has(row.entity)) && !isLegacyAnchored(row)) rowsByIdentity.set(`${row.entity}:${row.code}`, row);
  const versions = { practice: new Map<string, number>(), proceeding: new Map<string, number>(), event: new Map<string, number>() };
  const taskIds = new Map<string, Set<string>>();
  for (const practice of input.model.practices) {
    versions.practice.set(practice.code, practice.version);
    for (const proceeding of practice.proceedings) versions.proceeding.set(proceeding.code, proceeding.version);
    for (const event of practice.events) versions.event.set(event.code, event.version);
    taskIds.set(practice.code, new Set(practice.tasks.map((task) => task.id)));
  }
  return { input, prefer, planBy, folderToPractice, rowsByIdentity, versions, taskIds };
}

function unknownKeys(kind: Kind, front: Record<string, unknown>): string[] {
  const known = new Set<string>([...Object.keys(KEYS[kind]), ...OBSIDIAN_KEYS]);
  return Object.keys(front).filter((key) => !known.has(key));
}

/** Checks of a document's shape that hold for any kind of file: known keys, flat front matter. */
function shapeProblem(kind: Kind, front: Record<string, unknown>): string | null {
  const unknown = unknownKeys(kind, front);
  if (unknown.length > 0) return `Chiavi non previste: ${unknown.slice(0, 5).map(safeKey).join(', ')}. Lo schema in _lexcraft/schema/ elenca quelle ammesse.`;
  if (!isFlat(front)) return 'Il front matter deve essere piatto: niente campi annidati, solo testo, numeri, vero/falso o elenchi di testi.';
  return null;
}

const display = (value: unknown): string | null => shown(value);

function conflictsOf(merged: Merged): ConflictValue[] {
  const out: ConflictValue[] = merged.conflicts.map((c) => ({ field: c.key, file: display(c.file), database: display(c.database) }));
  if (merged.bodyConflict) out.push({ field: 'testo', file: display(merged.bodyConflict.file), database: display(merged.bodyConflict.database) });
  return out;
}

/** The Merge of a file with its record: the three documents, the practice's body reduced to its own notes. */
function sides(entity: Entity, base: Doc, file: Doc, ours: Doc): { base: Doc; file: Doc; ours: Doc } | null {
  if (entity !== 'practice') return { base, file, ours };
  const [b, f, o] = [practiceNotes(base.body), practiceNotes(file.body), practiceNotes(ours.body)];
  if (f === null) return null;
  return { base: { ...base, body: b ?? '' }, file: { ...file, body: f }, ours: { ...ours, body: o ?? '' } };
}

async function evaluate(ctx: Ctx, row: WorkFolderFile, relative: string, raw: string, movedFrom: string | null): Promise<Outcome | null> {
  const entity = row.entity as Entity;
  const planned = ctx.planBy.get(`${entity}:${row.code}`);
  // Not in the database any more (in the trash): the file is a leftover, and the writer leaves it.
  if (!planned) return null;
  const practice = practiceOfPath(ctx, planned.path);
  const outcome = blank(relative, entity, row.code, { text: raw, rowId: row.id, movedFrom, practice });
  const invalid = (reason: string): Outcome => ({ ...outcome, invalid: reason });
  const spec = SPECS[entity];

  let file: Doc;
  try {
    file = readDoc(raw, entity === 'note');
  } catch (error) {
    return invalid(describeError(error));
  }
  const problem = shapeProblem(spec.kind, file.front);
  if (problem) return invalid(problem);
  if (spec.identity) {
    const claimed = file.front[spec.identity];
    if (claimed !== undefined && claimed !== null && claimed !== '' && claimed !== row.code) return invalid(`«${spec.identity}» non coincide con quello registrato per questo file: l'identità di una scheda non si cambia.`);
  }
  let base: Doc;
  let ours: Doc;
  try {
    ours = readDoc(planned.content, entity === 'note');
    base = (() => {
      try {
        return readDoc(row.content, entity === 'note');
      } catch {
        return ours;
      }
    })();
  } catch {
    return null;
  }

  if (entity === 'diary') return evaluateDiary(ctx, outcome, base, file, ours);

  const three = sides(entity, base, file, ours);
  if (three === null) return invalid('Un blocco scritto dall’app («<!-- lexcraft:begin … -->») è rimasto senza la sua chiusura: va ripristinato intero.');
  // A member written by short name or in other letters is the same member as the plan's name: not a change, nor a conflict.
  for (const [key, def] of Object.entries(spec.fields)) {
    const [fileName, oursName] = [three.file.front[key], three.ours.front[key]];
    if (!def.member || typeof fileName !== 'string' || typeof oursName !== 'string' || fileName === oursName) continue;
    const [a, b] = [memberOf(ctx.input.members, key, fileName), memberOf(ctx.input.members, key, oursName)];
    if (a.ok && b.ok && a.value === b.value) three.file.front[key] = oursName;
  }
  const merged = mergeDocs(three.base, three.file, three.ours, { editable: editableKeys(entity), readOnly: (key) => !editableKeys(entity).has(key), identity: spec.identity ? [spec.identity] : [] }, ctx.prefer.has(relative));
  outcome.ignored = merged.ignored;
  outcome.conflicts = conflictsOf(merged);

  const built = buildInput(entity, merged.apply, ctx.input.members);
  if (built.errors.length > 0) return invalid(built.errors.slice(0, 3).join(' '));
  if (merged.body && spec.body) built.input[spec.body] = bodyOrNull(merged.body.apply);

  const planRun = planUpdate(ctx, entity, row.code as string, practice, three.ours, built);
  if ('invalid' in planRun) return invalid(planRun.invalid);
  outcome.run = planRun.run;
  outcome.accept = outcome.conflicts.length === 0;
  return outcome;
}

type Planned = { run: (() => Promise<void>) | null } | { invalid: string };

/** The service calls for the fields to apply, validated now with the services' own schemas. */
function planUpdate(ctx: Ctx, entity: Entity, code: string, practice: string | null, ours: Doc, built: { input: Record<string, unknown>; keyOf: Map<string, string> }): Planned {
  const { userId } = ctx.input;
  const { input, keyOf } = built;
  if (Object.keys(input).length === 0) return { run: null };

  if (entity === 'practice') {
    const { name, ...patch } = input;
    let renameTo: string | undefined;
    if (name !== undefined) {
      const parsed = v.name.safeParse(name);
      if (!parsed.success) return { invalid: `«titolo»: ${parsed.error.issues[0]?.message ?? 'valore non valido.'}` };
      renameTo = parsed.data;
    }
    let update: z.infer<typeof updatePracticeSchema> | null = null;
    if (Object.keys(patch).length > 0) {
      const parsed = updatePracticeSchema.safeParse({ ...patch, version: ctx.versions.practice.get(code) ?? 0 });
      if (!parsed.success) return { invalid: reasonOf(parsed.error, keyOf) };
      update = parsed.data;
    }
    return {
      run: async () => {
        if (update) await updatePractice(userId, code, update);
        if (renameTo !== undefined) await renamePractice(userId, code, renameTo, typeof ours.front.titolo === 'string' ? ours.front.titolo : '');
      },
    };
  }
  if (entity === 'proceeding') {
    const parsed = updateProceedingSchema.safeParse({ ...input, version: ctx.versions.proceeding.get(code) ?? 0 });
    if (!parsed.success) return { invalid: reasonOf(parsed.error, keyOf) };
    return { run: async () => void (await updateProceeding(userId, code, parsed.data)) };
  }
  if (entity === 'event') {
    if (input.status === 'held' || input.status === 'postponed') return { invalid: '«stato»: «tenuta» e «rinviata» si impostano dall’app, con l’azione dell’udienza.' };
    const parsed = updateEventSchema.safeParse({ ...input, version: ctx.versions.event.get(code) ?? 0 });
    if (!parsed.success) return { invalid: reasonOf(parsed.error, keyOf) };
    return { run: async () => void (await updateEvent(userId, code, parsed.data)) };
  }
  if ((entity === 'note' || entity === 'anchored-note') && input.text === null) return { invalid: 'Il testo della nota è vuoto: una nota non si svuota da un file.' };
  if (entity === 'note') {
    const parsed = noteTextSchema.safeParse(input.text);
    if (!parsed.success) return { invalid: reasonOf(parsed.error, keyOf) };
    return { run: async () => updateNoteText(userId, practice as string, code, parsed.data, normBody(ours.body)) };
  }
  if (entity === 'anchored-note') {
    const parsed = anchoredTextSchema.safeParse(input.text);
    if (!parsed.success) return { invalid: reasonOf(parsed.error, keyOf) };
    return { run: async () => updateAnchoredNoteText(userId, code, parsed.data, normBody(ours.body)) };
  }
  if (entity === 'task') return planTask(ctx, code, practice, ours, input, keyOf);
  return { run: null };
}

const taskPatchSchema = z
  .object({
    title: z.string().max(500).refine((value) => value.trim().length > 0, { message: 'Il titolo è obbligatorio.' }).refine(hasNoNul, { message: 'Il testo contiene un carattere non valido.' }),
    description: z.string().max(10_000, { message: 'Il testo è troppo lungo.' }).refine(hasNoNul, { message: 'Il testo contiene un carattere non valido.' }).nullable(),
    priority: z.number().int().min(1, { message: 'La priorità va da 1 a 4.' }).max(4, { message: 'La priorità va da 1 a 4.' }),
    plannedDate: v.day.nullable(),
    plannedTime: v.time.nullable(),
    dueDate: v.day.nullable(),
    dueTime: v.time.nullable(),
    recurrence: v.closed(RECURRENCE_RULE_VALUES, 'Ripetizione non prevista.').nullable(),
    parentId: z.string().min(1).max(64).nullable(),
  })
  .partial()
  .strict();

/** A task's fields as the folder says them (`ours`), by the service's names. */
function taskOurs(ours: Doc): Record<string, unknown> {
  const front = ours.front;
  const parent = typeof front.padre === 'string' ? LINK.exec(front.padre.trim())?.[1] : undefined;
  return {
    title: front.titolo, description: normBody(ours.body), priority: front.priorita, plannedDate: front.pianificata, plannedTime: front.ora_pianificata,
    dueDate: front.scadenza, dueTime: front.ora_scadenza, recurrence: front.ricorrenza, parentId: parent ?? null, completed: front.completata !== null && front.completata !== undefined && front.completata !== '',
  };
}

/** The same fields of the task as the transaction reads it now. */
function taskNow(task: Parameters<TaskExpectation>[0]): Record<string, unknown> {
  const row = serializeTask(task);
  return {
    title: row.title, description: normBody(row.description ?? ''), priority: row.priority, plannedDate: row.planned_date, plannedTime: row.planned_time,
    dueDate: row.due_date, dueTime: row.due_time, recurrence: row.recurrence, parentId: row.parent_id, completed: row.completed_at !== null,
  };
}

function planTask(ctx: Ctx, id: string, practice: string | null, ours: Doc, input: Record<string, unknown>, keyOf: Map<string, string>): Planned {
  const { userId } = ctx.input;
  const { completed, responsibleMemberId, ...rest } = input;
  const patch: Record<string, unknown> = { ...rest };
  if ('parentId' in patch && patch.parentId !== null) {
    const stem = typeof patch.parentId === 'string' ? LINK.exec(patch.parentId.trim())?.[1] : undefined;
    // A subtask sits in its parent's dossier: only a task of this practice may be named, and never itself.
    if (!stem || stem === id || !ctx.taskIds.get(practice ?? '')?.has(stem)) return { invalid: '«padre» deve essere il collegamento a un altro compito di questa pratica, come «[[id]]».' };
    patch.parentId = stem;
  }
  const parsed = taskPatchSchema.safeParse(patch);
  if (!parsed.success) return { invalid: reasonOf(parsed.error, keyOf) };
  let complete = false;
  let reopen = false;
  if ('completed' in input) {
    const was = ours.front.completata ?? null;
    if (completed === null) {
      reopen = was !== null && was !== '';
    } else if (was !== null && was !== '') {
      return { invalid: '«completata» non si cambia: per riaprire il compito si svuota il campo.' };
    } else if (completed !== todayRome()) {
      return { invalid: '«completata»: un compito si segna completato con la data di oggi.' };
    } else if (ours.front.ricorrenza !== null && ours.front.ricorrenza !== undefined && ours.front.ricorrenza !== '') {
      return { invalid: 'Un compito che si ripete si spunta dall’app.' };
    } else {
      complete = true;
    }
  }
  const data = parsed.data;
  const hasPatch = Object.keys(data).length > 0;
  const assign = responsibleMemberId !== undefined;
  const assignedTo = ctx.input.model.practices.flatMap((p) => p.tasks).find((task) => task.id === id)?.responsibleId ?? null;
  if (!hasPatch && !complete && !reopen && !assign) return { run: null };
  // A task has no version: what is about to change is checked, inside the service's own transaction, against what the scan read.
  const read = taskOurs(ours);
  const expectFields = (fields: readonly string[]): TaskExpectation => (task) => {
    const now = taskNow(task);
    if (fields.some((field) => !sameValue(now[field], read[field]))) throw new AppError(409, STALE_COPY, 'version_conflict');
  };
  const changing = [...Object.keys(data), ...(complete || reopen ? ['completed'] : [])];
  return {
    run: async () => {
      // Who the task is given to first, a member through the impegno's service (the planner's own column follows the member's
      // account), checked in its transaction against the member the plan was written with, by id (that member may have left
      // since, or share a name): a change in the app meanwhile wins.
      if (assign) await updateImpegno(userId, id, { responsibleMemberId: responsibleMemberId as string | null }, { assignee: assignedTo });
      // Each call is checked as the transaction reads the task; the first to change a field moves the rest off what was read, so the
      // fields the later calls check are those they alone change.
      if (reopen) await reopenTask(userId, id, undefined, expectFields(['completed']));
      if (hasPatch) await updateTask(userId, id, { ...data, recurrence: data.recurrence as RecurrenceRule | null | undefined }, expectFields(changing.filter((field) => field !== 'completed' && field in data)));
      if (complete) await completeTask(userId, id, undefined, undefined, false, expectFields(['completed']));
    },
  };
}

function evaluateDiary(ctx: Ctx, outcome: Outcome, base: Doc, file: Doc, ours: Doc): Outcome {
  const { userId } = ctx.input;
  const practice = outcome.practice as string;
  // The two fields of its front matter are the app's: an edit is ignored.
  const front = mergeDocs({ ...base, body: '' }, { ...file, body: '' }, { ...ours, body: '' }, { editable: new Set(), readOnly: () => true, identity: [] });
  outcome.ignored = front.ignored;
  const fileEntries = parseDiary(file.body);
  const baseEntries = parseDiary(base.body);
  const oursEntries = parseDiary(ours.body);
  const ids = fileEntries.flatMap((entry) => (entry.id ? [entry.id] : []));
  if (new Set(ids).size !== ids.length) return { ...outcome, invalid: 'Una voce del diario compare due volte con lo stesso identificativo.' };
  const known = new Set([...baseEntries, ...oursEntries].flatMap((entry) => (entry.id ? [entry.id] : [])));
  if (ids.some((id) => !known.has(id))) return { ...outcome, invalid: 'Una voce del diario ha un identificativo che l’app non conosce.' };

  // History is not edited: a changed or removed earlier entry is a conflict, and nothing of the file is applied until it is settled.
  const inFile = new Map(fileEntries.flatMap((entry) => (entry.id ? [[entry.id, entry] as const] : [])));
  for (const entry of baseEntries) {
    if (!entry.id) continue;
    const now = inFile.get(entry.id);
    if (now === undefined) outcome.conflicts.push({ field: `voce del ${entry.date} (tolta)`, file: null, database: display(entry.text) });
    else if (entryKey(now) !== entryKey(entry)) outcome.conflicts.push({ field: `voce del ${entry.date} (modificata)`, file: display(now.text), database: display(entry.text) });
  }
  if (outcome.conflicts.length > 0) return outcome;

  // An entry with no id that the base already holds was created when that base was accepted (the writer has not yet put its id
  // in the file): it is not new again. A multiset, so two entries that read alike are two.
  const created = new Map<string, number>();
  for (const entry of baseEntries) if (entry.id === null) created.set(entryKey(entry), (created.get(entryKey(entry)) ?? 0) + 1);
  const fresh = fileEntries.filter((entry) => {
    if (entry.id !== null) return false;
    const left = created.get(entryKey(entry)) ?? 0;
    if (left > 0) created.set(entryKey(entry), left - 1);
    return left === 0;
  });
  const parsed: Array<z.infer<typeof createDiarySchema>> = [];
  for (const entry of fresh) {
    // The author line names a member; without one the entry is the session's member's, as in the app.
    let authorMemberId: string | undefined;
    if (entry.author !== null) {
      const found = memberOf(ctx.input.members, 'autore', entry.author);
      if (!found.ok) return { ...outcome, invalid: `Una voce nuova del diario non è valida: ${found.reason}` };
      authorMemberId = found.value as string;
    }
    const result = createDiarySchema.safeParse({ practice, text: entry.text, date: entry.date, kind: entry.kind, ...(authorMemberId === undefined ? {} : { authorMemberId }) });
    if (!result.success) return { ...outcome, invalid: `Una voce nuova del diario non è valida: ${reasonOf(result.error, new Map())}` };
    parsed.push(result.data);
  }
  outcome.accept = true;
  if (parsed.length > 0) {
    outcome.run = async () => {
      await createDiaryEntries(userId, parsed);
    };
  }
  return outcome;
}

// --- New files ------------------------------------------------------------------------------------------------------------

const stemOf = (relative: string): string => path.posix.basename(relative).replace(/\.md$/i, '');

function newEvent(ctx: Ctx, relative: string, raw: string, practice: string, file: Doc): Outcome {
  const { userId, registerId, now } = ctx.input;
  const outcome = blank(relative, 'event', null, { text: raw, practice });
  const invalid = (reason: string): Outcome => ({ ...outcome, invalid: reason });
  const problem = shapeProblem('event', file.front);
  if (problem) return invalid(problem);
  const spec = SPECS.event;
  const apply: Array<{ key: string; value: unknown }> = [];
  for (const key of Object.keys(spec.fields)) {
    const value = file.front[key];
    if (value === undefined || value === null || value === '') continue;
    apply.push({ key, value });
  }
  const built = buildInput('event', apply, ctx.input.members);
  if (built.errors.length > 0) return invalid(built.errors.slice(0, 3).join(' '));
  const link = typeof file.front.procedimento === 'string' ? LINK.exec(file.front.procedimento.trim())?.[1] : undefined;
  const proceeding = ctx.input.model.practices.find((p) => p.code === practice)?.proceedings.find((p) => p.code === link);
  if (!link || !proceeding) return invalid('Un evento nuovo indica il suo procedimento, come «procedimento: "[[P-001-A]]"», e il procedimento è di questa pratica.');
  if (built.input.type === undefined || built.input.title === undefined) return invalid('Un evento nuovo ha almeno «tipo» e «titolo».');
  // A new event without a «data» is an undated event (T199, «Senza data»); one with a rule and no date would be a computed one, which the app makes.
  if (built.input.date === undefined && built.input.rule !== undefined) return invalid('Un evento senza «data» non ha una «regola»: i termini calcolati si creano dall’app.');
  const body = normBody(file.body);
  if (body !== '') built.input.notes = body;
  const parsed = createEventSchema.safeParse({ ...built.input, proceeding: proceeding.code });
  if (!parsed.success) return invalid(reasonOf(parsed.error, built.keyOf));
  outcome.run = async () => {
    const created = await createEvent(userId, parsed.data);
    await recordNew(registerId, relative, 'event', created.code, raw, now());
  };
  return outcome;
}

async function recordNew(registerId: string, relative: string, entity: string, code: string, raw: string, at: Date): Promise<void> {
  await workDb.workFolderFile.create({ data: { registerId, path: relative, entity, code, fingerprint: fingerprintOf(raw), content: raw, writtenAt: at } });
}

function newNote(ctx: Ctx, relative: string, raw: string, practice: string, file: Doc): Outcome | null {
  const { userId, registerId, now } = ctx.input;
  const body = normBody(file.body);
  // An empty file (Obsidian makes one the moment a note is created) is not a note yet.
  if (body === '') return null;
  const outcome = blank(relative, 'note', null, { text: raw, practice });
  const problem = shapeProblem('note', file.front);
  if (problem) return { ...outcome, invalid: problem };
  const parsed = noteTextSchema.safeParse(body);
  if (!parsed.success) return { ...outcome, invalid: parsed.error.issues[0]?.message ?? 'Il testo della nota non è valido.' };
  const title = stemOf(relative).slice(0, 200).trim() || 'Nota';
  outcome.run = async () => {
    const created = await createNote(userId, practice, title, parsed.data);
    await recordNew(registerId, relative, 'note', created.id, raw, now());
  };
  return outcome;
}

// --- The whole scan ------------------------------------------------------------------------------------------------------

/**
 * Compares the folder with what the app wrote and with the database. Reads files and the model; writes nothing.
 * `prefer` holds the paths whose conflicts the lawyer settled in the file's favour.
 */
export async function scanFolder(input: ReadbackInput, prefer: ReadonlySet<string> = new Set()): Promise<Scan> {
  const ctx = context(input, prefer);
  const outcomes: Outcome[] = [];
  const budget: Budget = { bytes: PASS_LIMITS.bytes, creations: PASS_LIMITS.creations, exhausted: false };
  const onDisk = await walk(input.root);
  // On macOS and Windows `E-0001.md` and `e-0001.md` are one file: a rename that changes only the case is no move, and no record
  // is left stale, made twice or proposed for the trash.
  const fold = foldPath;
  const onDiskFolded = new Map([...onDisk].map(([relative, size]) => [fold(relative), size] as const));
  const rowPaths = new Set(input.rows.map((row) => fold(row.path)));
  const present = new Map<string, string>();

  // 1. The files the app recorded, where it recorded them.
  const missing: WorkFolderFile[] = [];
  for (const row of input.rows) {
    if (!row.code) continue;
    // Set aside with what is in the trash (`_lexcraft/rimossi/`): not read there, and never «deleted» from there. Once its
    // practice or event is restored the writer brings it back, and the next pass reads it in its place.
    if (pathBeforeRemoval(row.path) !== null) continue;
    if (isLegacyAnchored(row)) {
      // A copy in a practice's folder, as an earlier layout wrote them: the writer removes it when nobody touched it. One that was
      // edited is told, and never applied: which of the copies would be the note's text?
      const raw = await readText(input.root, row.path, budget);
      if (raw !== null && fingerprintOf(raw) !== row.fingerprint) {
        outcomes.push(blank(row.path, 'anchored-note', row.code, { rowId: row.id, text: raw, invalid: 'È una copia di una nota ancorata nella cartella di una pratica (le scriveva una versione precedente): ora la nota è una sola, in «Note ancorate/». Questa copia è stata modificata, non viene applicata né cancellata: si riporta la modifica nel file nuovo e poi si toglie questa.' }));
      }
      continue;
    }
    // Documenti.md is the lawyer's own and never read, but a deleted one is told, and may be put back.
    if (row.entity === 'documents') {
      if (!onDiskFolded.has(fold(row.path)) && !(await exists(input.root, row.path))) missing.push(row);
      continue;
    }
    if (!READ_ENTITIES.has(row.entity)) continue;
    const size = onDiskFolded.get(fold(row.path));
    if (size === undefined) {
      // Not in the walk: gone, or something the walk does not list (a link, a folder): only a gone file is «deleted».
      if (!(await exists(input.root, row.path))) missing.push(row);
      continue;
    }
    if (size > MAX_FILE_BYTES) {
      outcomes.push(blank(row.path, row.entity, row.code, { rowId: row.id, invalid: 'Il file è troppo grande per essere letto.' }));
      continue;
    }
    const raw = await readText(input.root, row.path, budget);
    if (raw === null) continue;
    present.set(row.path, raw);
    if (fingerprintOf(raw) === row.fingerprint) continue;
    const outcome = await evaluate(ctx, row, row.path, raw, null);
    if (outcome) outcomes.push(outcome);
  }

  // 2. The files the app did not record: moved ones, new ones, strangers.
  // A folder the person renamed is not the plan's: it is the practice whose file (its code in the front matter) sits in it.
  const folders = new Map(ctx.folderToPractice);
  for (const relative of onDisk.keys()) {
    const [, folder, ...rest] = relative.split('/');
    if (rest.length !== 1 || folders.has(folder) || (onDisk.get(relative) ?? 0) > MAX_FILE_BYTES) continue;
    // Its front matter is what tells: the head of the file is read, not the whole.
    const raw = await readText(input.root, relative, budget, true);
    if (raw === null) continue;
    try {
      const claim = claimOf(readDoc(raw, false).front);
      if (claim?.entity === 'practice' && ctx.rowsByIdentity.has(`practice:${claim.code}`)) folders.set(folder, claim.code);
    } catch {
      // Not a front matter: not a practice's file.
    }
  }
  const claims = new Map<string, string[]>();
  const strangers: Array<{ relative: string; raw: string; practice: string; doc: Doc | null; error: string | null; claim: Claim | null; area: string }> = [];
  for (const [relative, size] of onDisk) {
    if (rowPaths.has(fold(relative))) continue;
    const common = relative.startsWith(`${ANCHORED_DIR}/`);
    const practice = common ? '' : (folders.get(relative.split('/')[1] ?? '') ?? null);
    if (practice === null) continue;
    const area = common ? 'Ancorate' : (relative.split('/')[2] ?? '');
    const where = area === 'Eventi' || area === 'Note' || area === 'Compiti' || area === 'Ancorate' ? area : 'altro';
    if (size > MAX_FILE_BYTES) {
      if (where !== 'altro') outcomes.push(blank(relative, 'file', null, { invalid: 'Il file è troppo grande per essere letto.', practice }));
      continue;
    }
    // Elsewhere in a practice's folder a file is the person's unless its front matter names one of the app's own: its head is
    // read first, and the whole only for a file that claims something.
    let raw = await readText(input.root, relative, budget, where === 'altro');
    if (raw === null) continue;
    if (where === 'altro') {
      let named = false;
      try {
        named = claimOf(readDoc(raw, false).front) !== null;
      } catch {
        // No front matter: the person's.
      }
      if (!named) continue;
      raw = await readText(input.root, relative, budget);
      if (raw === null) continue;
    }
    let doc: Doc | null = null;
    let error: string | null = null;
    try {
      doc = readDoc(raw, where === 'Note');
    } catch (cause) {
      error = describeError(cause);
    }
    const claim = doc ? claimOf(doc.front) : null;
    // Elsewhere in a practice's folder only a file that names one of the app's own is of interest: the rest is the person's,
    // and its text is not kept.
    if (where === 'altro' && claim === null) continue;
    strangers.push({ relative, raw, practice, doc, error, claim, area: where });
    if (claim) {
      const row = claimedRow(ctx, claim);
      if (row) claims.set(row.id, [...(claims.get(row.id) ?? []), relative]);
    }
  }
  const moved = new Set<string>();
  for (const stranger of strangers) {
    const { relative, raw, practice, doc, error, claim, area } = stranger;
    if (doc === null) {
      // Broken YAML is the user's file unless it is where the app looks for new things.
      if (area !== 'altro') outcomes.push(blank(relative, 'file', null, { text: raw, practice, invalid: error ?? 'Il file non si riesce a leggere.' }));
      continue;
    }
    if (claim) {
      const row = claimedRow(ctx, claim);
      if (row === null) {
        if (claim.bad) outcomes.push(blank(relative, 'file', null, { text: raw, practice, invalid: '«codice» non ha la forma di un codice dell’app (P-001, P-001-A, E-0001).' }));
        else outcomes.push(blank(relative, claim.entity ?? 'file', claim.code, { text: raw, practice, invalid: area === 'Eventi' || area === 'altro' ? 'Il codice non corrisponde a nessuna scheda dell’app: una scheda nuova non porta un codice, lo assegna l’app (si crea dall’app o, per un evento, in «Eventi/» senza codice).' : 'L’identificativo non corrisponde a nessuna scheda dell’app.' }));
        continue;
      }
      // A file stands for it, so it is not «deleted», whatever else is decided about the file.
      moved.add(row.id);
      // A held file that moved is still there: not ours to follow.
      if (HELD_ENTITIES.has(row.entity)) continue;
      const same = claims.get(row.id) ?? [];
      const rowStill = present.has(row.path) || onDiskFolded.has(fold(row.path));
      if (rowStill || same.length > 1) {
        outcomes.push(blank(relative, row.entity, row.code, { text: raw, practice, rowId: row.id, invalid: 'Un altro file ha già questo codice: un codice identifica un solo file. Va cambiato o tolto uno dei due.' }));
        continue;
      }
      moved.add(row.id);
      const outcome = await evaluate(ctx, row, relative, raw, row.path);
      if (outcome) outcomes.push(outcome);
      continue;
    }
    // A pass creates a bounded number of events and notes; the others wait for the next one, as they are.
    if ((area === 'Eventi' || area === 'Note') && budget.creations <= 0) continue;
    if (area === 'Eventi' || area === 'Note') budget.creations -= 1;
    if (area === 'Eventi') outcomes.push(newEvent(ctx, relative, raw, practice, doc));
    else if (area === 'Note') {
      const note = newNote(ctx, relative, raw, practice, doc);
      if (note) outcomes.push(note);
    } else if (area === 'Ancorate') {
      outcomes.push(blank(relative, 'anchored-note', null, { text: raw, invalid: 'Una nota ancorata nuova non si crea da un file: l’àncora, il punto del testo, nasce nell’app.' }));
    } else if (area === 'Compiti') outcomes.push(blank(relative, 'task', null, { text: raw, practice, invalid: 'Un compito nuovo si crea dall’app (o dall’evento che lo genera): da un file non si crea.' }));
  }

  // 3. Recorded files that are gone and were not found elsewhere: a proposal for the trash, never a deletion.
  // A pass that stopped reading for its budget may not have seen where a file went: no deletion is proposed then.
  for (const row of budget.exhausted ? [] : missing) {
    if (moved.has(row.id) || !ctx.planBy.has(`${row.entity}:${row.code}`)) continue;
    const planned = ctx.planBy.get(`${row.entity}:${row.code}`) as { path: string };
    const practice = practiceOfPath(ctx, planned.path);
    // An anchored note is deleted from the app, where its anchor is: from the folder it is only put back (no trash holds annotations).
    const trashable = row.entity !== 'diary' && row.entity !== 'documents' && row.entity !== 'anchored-note';
    const outcome = blank(row.path, row.entity, row.code, { rowId: row.id, practice, deleted: { actions: trashable ? ['trash', 'keep'] : ['keep'] } });
    if (trashable) outcome.trash = trashFor(ctx, row.entity as Entity, row.code as string, practice);
    outcomes.push(outcome);
  }
  return { outcomes, at: input.now().toISOString(), budgetExhausted: budget.exhausted };
}

function claimedRow(ctx: Ctx, claim: Claim): WorkFolderFile | null {
  if (claim.entity === 'id') return ctx.rowsByIdentity.get(`task:${claim.code}`) ?? ctx.rowsByIdentity.get(`note:${claim.code}`) ?? ctx.rowsByIdentity.get(`anchored-note:${claim.code}`) ?? null;
  return claim.entity ? (ctx.rowsByIdentity.get(`${claim.entity}:${claim.code}`) ?? null) : null;
}

function trashFor(ctx: Ctx, entity: Entity, code: string, practice: string | null): () => Promise<void> {
  const { userId } = ctx.input;
  switch (entity) {
    case 'practice': return async () => void (await trashPractice(userId, code, ctx.versions.practice.get(code) ?? 0));
    case 'proceeding': return async () => void (await trashProceeding(userId, code, ctx.versions.proceeding.get(code) ?? 0));
    case 'event': return async () => void (await trashEvent(userId, code, ctx.versions.event.get(code) ?? 0));
    case 'task': return async () => void (await trashTask(userId, code));
    case 'note': return async () => trashNote(userId, practice as string, code);
    default: return async () => undefined;
  }
}

// --- Applying ------------------------------------------------------------------------------------------------------------

export type Applied = {
  changed: boolean;
  retry: boolean;
  /** Files an unexpected error kept from being applied. */
  failed: number;
  /** Files whose edits were applied, by kind; `created` the new ones among them (an event, a note); `refused` the ones a service refused. */
  applied: Record<Entity, number>;
  created: number;
  moved: number;
  refused: number;
};

/**
 * Applies what the scan validated, one file at a time. A service that refuses (4xx) marks that file invalid with its fixed
 * message; a row that moved meanwhile (409 `version_conflict`) is left for the next run; any other error leaves that file as it
 * is, is counted in `failed` and does not stop the rest.
 * A file with nothing left to settle becomes the app's base (its text and fingerprint), so the writer rewrites it from the
 * database; one with a conflict stays as it is.
 */
/**
 * The files a service refused, by path, with the fingerprint of the text refused and the reason: the same text is not sent
 * to the service again on every pass (the job keeps the map from one pass to the next).
 */
export type Refusals = Map<string, { fingerprint: string; reason: string }>;

export async function applyScan(outcomes: Outcome[], refusals: Refusals = new Map()): Promise<Applied> {
  const result: Applied = { changed: false, retry: false, failed: 0, applied: { practice: 0, proceeding: 0, event: 0, task: 0, diary: 0, note: 0, 'anchored-note': 0 }, created: 0, moved: 0, refused: 0 };
  for (const outcome of outcomes) {
    if (outcome.invalid || outcome.deleted || outcome.text === null) continue;
    const known = refusals.get(outcome.path);
    if (known && outcome.run && known.fingerprint === fingerprintOf(outcome.text)) {
      outcome.invalid = known.reason;
      continue;
    }
    try {
      if (outcome.movedFrom && outcome.rowId) {
        await workDb.workFolderFile.update({ where: { id: outcome.rowId }, data: { path: outcome.path } });
        result.moved += 1;
      }
      if (outcome.run) {
        await withChangeSource('folder', outcome.run);
        result.changed = true;
        if (outcome.entity in result.applied) result.applied[outcome.entity as Entity] += 1;
        if (outcome.rowId === null) result.created += 1;
      }
      if (outcome.accept && outcome.conflicts.length === 0 && outcome.rowId) {
        await workDb.workFolderFile.update({ where: { id: outcome.rowId }, data: { content: outcome.text, fingerprint: fingerprintOf(outcome.text), version: { increment: 1 } } });
      }
    } catch (error) {
      if (error instanceof AppError) {
        if (error.code === 'version_conflict') result.retry = true;
        else {
          outcome.invalid = error.message;
          result.refused += 1;
          refusals.set(outcome.path, { fingerprint: fingerprintOf(outcome.text), reason: error.message });
        }
      } else {
        // Not a refusal of a service: the file is left as it is (its text is not the base, so the writer keeps it) and the rest go on.
        outcome.invalid = 'Non è stato possibile applicare il file (errore interno): si riprova alla prossima lettura.';
        result.failed += 1;
      }
    }
  }
  return result;
}

/** What the scan found, as the lists the page and `_lexcraft/conflitti.md` show. `ignored` is only this scan's. */
export function reviewOf(outcomes: readonly Outcome[], at: string): { review: FolderReview; ignored: IgnoredEdit[] } {
  const conflicts: Conflict[] = [];
  const invalid: InvalidFile[] = [];
  const deletions: DeletedFile[] = [];
  const ignored: IgnoredEdit[] = [];
  for (const o of outcomes) {
    if (o.deleted) deletions.push({ id: reviewId('deleted', o.path, null), entity: o.entity, code: o.code, path: o.path, actions: o.deleted.actions });
    else if (o.invalid) invalid.push({ id: reviewId('invalid', o.path, o.text), entity: o.entity === 'file' ? null : o.entity, code: o.code, path: o.path, reason: o.invalid });
    else if (o.conflicts.length > 0) conflicts.push({ id: reviewId('conflict', o.path, o.text), entity: o.entity, code: o.code, path: o.path, fields: o.conflicts });
    if (o.ignored.length > 0 && !o.invalid) ignored.push({ id: reviewId('ignored', o.path, o.text), entity: o.entity, code: o.code, path: o.path, keys: o.ignored, at });
  }
  return { review: { scannedAt: at, conflicts, invalid, deletions, ignored: [] }, ignored };
}
