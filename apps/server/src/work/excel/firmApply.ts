import crypto from 'node:crypto';
import { AppError } from '../../middleware/errorHandler';
import { logChanges, type WorkTx } from '../service/common';
import { createCollectionIn, updateCollectionIn } from '../service/collections';
import { createFeeNoteIn, updateFeeNoteIn, type FeeNoteFields } from '../service/feeNotes';
import { putInsolvencyIn } from '../service/insolvency';
import { createMemberIn } from '../service/members';
import { createPartyIn } from '../service/parties';
import { updatePracticeIn } from '../service/practices';
import { createQuoteIn, updateQuoteIn } from '../service/quotes';
import { createSubjectIn } from '../service/subjects';
import { nameKey } from '../names';
import * as v from '../validation';
import { excelRefusal } from './refusals';
import type { FirmApply } from './applyOps';
import type { Op, PeopleNames } from './plan';
import { stateFingerprint } from './applyOps';

/**
 * The apply of an import of the firm's workbook (spec 2026-12-17-work-firm-workbook-format-design §3, §4, §7): the operations of the
 * plan that only this format has, and the lawyer's choices that the plan left open. It runs inside the transaction of the apply
 * (`applyOps.ts`, `executePlan`), through the services' own write paths, every change log row `import`.
 *
 * - **Choices come with the apply.** A name that is no member of the firm is *created* (an active collaborator), *is* an existing
 *   member (who then has that spelling as short name, when it has none), or is *left empty* (the rows arrive without that person); a
 *   name that could be several subjects of the address book is one of them, or a new one. The preview, which has no choices, runs the
 *   same operations with every open name left empty and every open subject made new: it writes nothing, it is rolled back.
 * - **Nothing is deleted.** A party the file no longer names stays.
 * - **A fee note's collection is one**: made when the note has none, changed when it has exactly one, and a note with several that the
 *   file's amount does not match is refused (the plan says so before).
 */

/** `shortName` is the spelling a member chosen for a name takes as its short name, when the choice settled that it should (`settlePeopleChoices`). */
export type PeopleChoice = { action: 'create' } | { action: 'member'; memberId: string; shortName?: string } | { action: 'leave' };
export type SubjectChoice = { subjectId: string | null };
export type Decisions = {
  /** By the key the preview gave each name (its `nameKey`). */
  people: ReadonlyMap<string, PeopleChoice>;
  /** By the key the preview gave each question. */
  subjects: ReadonlyMap<string, SubjectChoice>;
  /** The preview's: no choice is asked of, and none made. */
  dryRun: boolean;
};

const FIRM_KINDS = new Set(['subject', 'party', 'quote', 'feeNote', 'insolvency', 'insolvencyPractice']);

/** `names` are the spellings the preview gave, by the key of each name: a member made for a name takes it. */
export function firmApply(decisions: Decisions, names: ReadonlyMap<string, string>): FirmApply {
  /** The id each name was given: a member made, a member chosen, or none. */
  const members = new Map<string, string | null>();
  /** The id of each subject this import made or chose, by the key of the operation that made it. */
  const subjects = new Map<string, string>();

  async function before(tx: WorkTx, registerId: string): Promise<void> {
    if (decisions.dryRun) return;
    for (const [key, choice] of decisions.people) {
      if (choice.action === 'leave') {
        members.set(key, null);
      } else if (choice.action === 'create') {
        const name = names.get(key);
        if (name === undefined) continue;
        // The member's own schema, which the service that makes one would apply: a name with a letter or a digit, at most 300 characters.
        const parsed = v.personName.safeParse(name);
        if (!parsed.success) throw new AppError(400, 'Il nome non è ammesso come nome di un membro dello studio.', 'excel_choices_invalid');
        members.set(key, (await createMemberIn(tx, registerId, { name: parsed.data, role: 'collaborator', state: 'active' })).id);
      } else {
        const member = await tx.workMember.findFirst({ where: { id: choice.memberId, deletedAt: null } });
        if (!member || member.state === 'left') throw new AppError(400, 'Il membro indicato non esiste o ha lasciato lo studio.', 'excel_choices_invalid');
        if (choice.shortName !== undefined) {
          if (member.shortName !== null) throw new AppError(409, 'Il membro scelto ha già un nome breve: sceglierne un altro, oppure lasciare vuoto.', 'excel_choices_invalid');
          await tx.workMember.update({ where: { id: member.id }, data: { shortName: choice.shortName, version: { increment: 1 } } });
          await logChanges(tx, registerId, 'member', '', member, { shortName: choice.shortName });
        }
        members.set(key, member.id);
      }
    }
  }

  const idOf = (name: string): string | null => members.get(nameKey(name)) ?? null;

  async function prepare(_tx: WorkTx, _registerId: string, op: Op): Promise<Op> {
    if (!('people' in op) || op.people === undefined) return op;
    const given: PeopleNames = op.people;
    // The members this row names, now given: created, chosen, or none. A row that already names a member keeps it when the choice is none.
    const input: Record<string, unknown> = { ...('input' in op ? op.input : {}) };
    for (const [field, name] of Object.entries(given)) {
      const id = idOf(name);
      if (id !== null) input[field] = id;
    }
    const { people: _people, ...rest } = op;
    return { ...rest, input } as Op;
  }

  function owns(op: Op): boolean {
    return FIRM_KINDS.has(op.kind);
  }

  async function run(tx: WorkTx, _userId: string, registerId: string, op: Op): Promise<'created' | 'updated' | null> {
    switch (op.kind) {
      case 'subject': {
        if (op.mode === 'pec') {
          const row = await tx.workSubject.findFirst({ where: { id: op.id, deletedAt: null } });
          if (row && row.pec === null) {
            await tx.workSubject.update({ where: { id: row.id }, data: { pec: op.pec, version: { increment: 1 } } });
            await logChanges(tx, registerId, 'subject', '', row, { pec: op.pec });
          }
          return null;
        }
        const choice = op.ask ? decisions.subjects.get(op.ask.key) : undefined;
        if (choice?.subjectId) {
          if (!(await tx.workSubject.findFirst({ where: { id: choice.subjectId, deletedAt: null }, select: { id: true } }))) throw new AppError(400, 'Il soggetto indicato non esiste.', 'excel_choices_invalid');
          subjects.set(op.ref, choice.subjectId);
          return null;
        }
        const row = await createSubjectIn(tx, registerId, { kind: op.subjectKind, name: op.name, ...(op.pec === null ? {} : { pec: op.pec }) });
        subjects.set(op.ref, row.id);
        return null;
      }
      case 'party': {
        const subjectId = 'id' in op.subject ? op.subject.id : subjects.get(op.subject.ref);
        if (subjectId === undefined) throw new AppError(409, 'Un soggetto della pratica non è stato trovato: rifare l\'anteprima.');
        try {
          await createPartyIn(tx, registerId, op.practice, { subjectId, proceeding: op.proceeding, role: op.role as never });
        } catch (error) {
          // The practice has this party already (a name written twice in the file, or two cells that are one subject): nothing to add.
          if (!(error instanceof AppError && error.code === 'party_exists')) throw error;
        }
        return null;
      }
      case 'quote': {
        if (op.mode === 'create') {
          await createQuoteIn(tx, registerId, { practice: op.practice, number: op.code, ...op.input } as never);
          return 'created';
        }
        const row = await tx.workQuote.findFirst({ where: { registerId, number: op.code, deletedAt: null } });
        if (!row) throw new AppError(409, "Il preventivo non c'è più: rifare l'anteprima.");
        await updateQuoteIn(tx, registerId, row.id, { ...op.input, version: row.version } as never);
        return 'updated';
      }
      case 'feeNote': {
        const fields = op.input as Partial<FeeNoteFields>;
        let id: string;
        if (op.mode === 'create') {
          const row = await createFeeNoteIn(tx, registerId, { practice: op.practice, number: op.code, state: op.state, issuedOn: op.issuedOn, fields: { proceeding: null, reason: null, amountCents: null, invoiceNumber: null, dueOn: null, responsibleMemberId: null, notes: null, ...fields } });
          id = row.id;
        } else {
          const row = await tx.workFeeDocument.findFirst({ where: { registerId, number: op.code, deletedAt: null } });
          if (!row) throw new AppError(409, "Il documento non c'è più: rifare l'anteprima.");
          await updateFeeNoteIn(tx, registerId, row.id, { state: op.state, issuedOn: op.issuedOn, fields });
          id = row.id;
        }
        if (op.collection) await collect(tx, registerId, id, op.collection);
        return op.mode === 'create' ? 'created' : 'updated';
      }
      case 'insolvencyPractice': {
        const row = await tx.workPractice.findFirst({ where: { registerId, code: op.practice, deletedAt: null } });
        if (!row) throw new AppError(409, "La pratica non c'è più: rifare l'anteprima.");
        await updatePracticeIn(tx, registerId, op.practice, { ...op.input, version: row.version } as never);
        return null;
      }
      case 'insolvency': {
        const proceeding = await tx.workProceeding.findFirst({ where: { registerId, code: op.proceeding, deletedAt: null }, select: { id: true } });
        if (!proceeding) throw new AppError(409, "Il procedimento non c'è più: rifare l'anteprima.");
        const row = await tx.workInsolvency.findUnique({ where: { proceedingId: proceeding.id } });
        const version = row === null || row.deletedAt !== null ? (row === null ? 0 : 0) : row.version;
        await putInsolvencyIn(tx, registerId, op.proceeding, { ...op.input, version } as never);
        return row === null || row.deletedAt !== null ? 'created' : 'updated';
      }
      default:
        throw new Error(`not an operation of the firm's format: ${op.kind}`);
    }
  }

  return { before, prepare, owns, run };
}

/**
 * The lawyer's choices for the names that are no member, held against what the apply would do, and settled: what a choice «is this
 * member» gives (the spelling as the member's short name, or nothing). Asked **before** the preview is taken out of the store, so that a
 * choice the apply could only refuse midway leaves the preview where it is, for the page to ask again.
 *
 * - a member made takes a name of the members' own kind (`v.personName`);
 * - a member chosen exists, has not left, and gets the spelling as its short name only when the spelling is not already one of its
 *   names, **is not a composite name** (never «Rossi & Bianchi» as someone's short name), has none yet and passes `v.shortPersonName`;
 * - two spellings that would each be the short name of one member are refused: it has room for one.
 */
export async function settlePeopleChoices(
  tx: WorkTx,
  asked: readonly { key: string; name: string; reason: 'composite' | 'party' | null }[],
  given: ReadonlyMap<string, PeopleChoice>,
): Promise<Map<string, PeopleChoice>> {
  const settled = new Map<string, PeopleChoice>();
  const takes = new Set<string>();
  for (const entry of asked) {
    const choice = given.get(entry.key);
    if (choice === undefined) continue;
    if (choice.action === 'leave') {
      settled.set(entry.key, choice);
    } else if (choice.action === 'create') {
      if (!v.personName.safeParse(entry.name).success) throw excelRefusal('excel_choices_invalid', 'Il nome non è ammesso come nome di un membro dello studio.');
      settled.set(entry.key, choice);
    } else {
      const member = await tx.workMember.findFirst({ where: { id: choice.memberId, deletedAt: null } });
      if (!member || member.state === 'left') throw excelRefusal('excel_choices_invalid', 'Il membro indicato non esiste o ha lasciato lo studio.', 400);
      const known = nameKey(member.name) === entry.key || (member.shortName !== null && nameKey(member.shortName) === entry.key);
      if (known || entry.reason === 'composite') {
        settled.set(entry.key, { action: 'member', memberId: member.id });
        continue;
      }
      if (member.shortName !== null) throw excelRefusal('excel_choices_invalid', 'Il membro scelto ha già un nome breve: sceglierne un altro, oppure lasciare vuoto.');
      if (takes.has(member.id)) throw excelRefusal('excel_choices_invalid', 'Due nomi scritti in modo diverso non possono diventare entrambi il nome breve dello stesso membro: per uno dei due scegliere un altro membro, oppure lasciare vuoto.');
      const short = v.shortPersonName.safeParse(entry.name);
      if (!short.success) throw excelRefusal('excel_choices_invalid', 'Questo nome non può diventare il nome breve di un membro: scegliere un altro membro, oppure lasciare vuoto.');
      takes.add(member.id);
      settled.set(entry.key, { action: 'member', memberId: member.id, shortName: short.data });
    }
  }
  return settled;
}

/** One collection on the note: made when it has none, changed when it has one (several are refused by the plan, and here). */
async function collect(tx: WorkTx, registerId: string, documentId: string, wanted: { cents: number; day: string }): Promise<void> {
  const held = await tx.workCollection.findMany({ where: { registerId, feeDocumentId: documentId, deletedAt: null } });
  if (held.length === 0) {
    await createCollectionIn(tx, registerId, { feeDocumentId: documentId, date: wanted.day, amountCents: wanted.cents });
    return;
  }
  if (held.length === 1) {
    if (held[0].amountCents !== wanted.cents || held[0].date !== wanted.day) await updateCollectionIn(tx, registerId, held[0].id, { date: wanted.day, amountCents: wanted.cents, version: held[0].version });
    return;
  }
  if (held.reduce((sum, row) => sum + row.amountCents, 0) !== wanted.cents) throw new AppError(409, "Nell'app ci sono più incassi su questo documento: si cambiano nell'app.");
}

/**
 * The register's state for the firm's format: what the plain fingerprint holds, and the rows only this format reads or writes (the
 * address book, the parties, the quotes, the fee notes and their collections, the insolvency data).
 */
export async function firmFingerprint(tx: WorkTx, registerId: string): Promise<string> {
  const pick = { id: true, version: true, deletedAt: true } as const;
  const [subjects, parties, quotes, documents, collections, insolvencies, entries] = await Promise.all([
    tx.workSubject.findMany({ select: pick }),
    tx.workParty.findMany({ where: { registerId }, select: pick }),
    tx.workQuote.findMany({ where: { registerId }, select: pick }),
    tx.workFeeDocument.findMany({ where: { registerId }, select: pick }),
    tx.workCollection.findMany({ where: { registerId }, select: pick }),
    tx.workInsolvency.findMany({ where: { registerId }, select: pick }),
    // The entries a fee note holds say whether the import may state it (`ownsAmounts` of `firmPlan.ts`): the document a plan read as the file's own must still be so.
    tx.workEntry.findMany({ where: { registerId, feeDocumentId: { not: null } }, select: pick }),
  ]);
  const lines = [['subject', subjects], ['party', parties], ['quote', quotes], ['feeDocument', documents], ['collection', collections], ['insolvency', insolvencies], ['entry', entries]].flatMap(([kind, rows]) =>
    (rows as { id: string; version: number; deletedAt: Date | null }[]).map((row) => `${kind as string}:${row.id}:${row.version}:${row.deletedAt === null ? 0 : 1}`),
  );
  return crypto.createHash('sha256').update(`${await stateFingerprint(tx, registerId)}\n${lines.sort().join('\n')}`).digest('hex');
}
