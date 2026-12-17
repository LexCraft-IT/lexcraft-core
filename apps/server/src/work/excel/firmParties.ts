import { cleanName, kindOfName, nameKey, searchNameOf } from '../names';
import type { WorkTx } from '../service/common';
import { LABELS, type Column } from './layout';
import type { Change, Op, SubjectRef } from './plan';
import type { ReadId } from './rows';

/**
 * The parties of the firm's workbook (spec 2026-12-17-work-firm-workbook-format-design §3): the cells of names a practice, a
 * proceeding or an insolvency holds, turned into subjects of the address book and parties, by the rules of the one-time step
 * `subjects_from_names` (`upgrade/subjectsFromNames.ts`), which this file takes up for the firm's own words:
 *
 * - **One cell, several names**: split on «;» only (never on «e», «,» or «/», which are in company names); the n-th PEC goes to the n-th
 *   lawyer. A PEC with no lawyer's name is a subject named after the address, for the lawyer to rename.
 * - **The same subject in two rows**: by the name as the address book searches it (`searchNameOf`: case, accents and titles set
 *   aside). A name equal to one subject of the address book is that subject; equal to several is **asked**, never guessed (the
 *   preview lists the candidates and the lawyer chooses one, or a new one). A name equal in several rows of the file is one subject.
 * - **A lawyer is also told by the PEC**: the same name with another PEC is another subject; the same name with no PEC is the first
 *   one; a subject of the address book that has no PEC takes the one the file gives.
 * - **The kind** is `organisation` when the name ends in a company form (`kindOfName`).
 * - **Re-import**: a party the practice already has (same subject, role and place) is left; a name the practice lacks is added; one the
 *   file no longer names is **not removed**: the row says «nell'app ma non nel file».
 *
 * Nothing here writes: it answers the operations the apply runs, in the order they must run (a subject before its party).
 */

type Subject = { id: string; name: string; searchName: string; pec: string | null; kind: string; createdAt: Date };
/** A subject this import makes: named by the first row that names it. */
type Virtual = { ref: string; name: string; searchName: string; pec: string | null };
type AppParty = { practice: string; proceeding: string | null; role: string; subjectId: string; position: number };

/** What a party column of a sheet is: the role, and the column of PECs that goes with it, when it has one. */
export type PartySpec = { key: string; role: string; pecKey?: string };

const ROLE_LABEL = LABELS.partyRole as Record<string, string>;

/** The names of a cell, split on «;» only, each cleaned; a name written twice in the cell is one. */
export function splitNames(text: unknown): string[] {
  if (typeof text !== 'string') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of text.split(';')) {
    const name = cleanName(piece);
    if (name === null || seen.has(searchNameOf(name))) continue;
    seen.add(searchNameOf(name));
    out.push(name);
  }
  return out;
}

/** The PECs of a cell in the order written; an empty piece keeps its place (the n-th PEC is the n-th lawyer's). */
const pecsOf = (text: unknown): (string | null)[] => (typeof text === 'string' ? text.split(';').map((piece) => cleanName(piece)) : []);

type Asked = { name: string; rows: number; candidates: Subject[] };

export class PartyBook {
  private readonly bySearch = new Map<string, Subject[]>();
  private readonly byId = new Map<string, Subject>();
  private readonly virtuals = new Map<string, Virtual[]>();
  /** The operation that makes each subject of this import, so that a later row that gives the lawyer's PEC can complete it. */
  private readonly makes = new Map<string, Extract<Op, { kind: 'subject'; mode: 'create' }>>();
  private readonly asking = new Set<string>();
  private readonly pecSet = new Set<string>();
  private readonly asked = new Map<string, Asked>();
  private madeCount = 0;
  /** The search names of every party named in the file or held by the address book, and each of their words: what a person's name must not be. */
  readonly partyNames = new Set<string>();
  readonly partyWords = new Set<string>();
  private readonly appParties = new Map<string, AppParty[]>();

  constructor(subjects: readonly Subject[], parties: readonly AppParty[]) {
    const ordered = [...subjects].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
    for (const subject of ordered) {
      this.byId.set(subject.id, subject);
      const list = this.bySearch.get(subject.searchName) ?? [];
      list.push(subject);
      this.bySearch.set(subject.searchName, list);
      this.noteName(subject.searchName);
    }
    for (const party of [...parties].sort((a, b) => a.position - b.position)) {
      const list = this.appParties.get(party.practice) ?? [];
      list.push(party);
      this.appParties.set(party.practice, list);
    }
  }

  private noteName(search: string): void {
    this.partyNames.add(search);
    for (const word of search.split(/\s+/)) if (word.length > 1) this.partyWords.add(word);
  }

  nameOf(id: string): string {
    return this.byId.get(id)?.name ?? '';
  }

  /** What the lawyer is asked to choose: a name that is more than one subject of the address book, with the rows that use it. */
  get questions(): { key: string; name: string; rows: number; candidates: { id: string; name: string; pec: string | null; kind: string }[] }[] {
    return [...this.asked].map(([key, ask]) => ({ key, name: ask.name, rows: ask.rows, candidates: ask.candidates.map(({ id, name, pec, kind }) => ({ id, name, pec, kind })) }));
  }

  /**
   * The subject a name, with a PEC when the role has one, stands for: an existing one, one made by this import, or a question for the
   * lawyer. The operations that make or complete a subject go in `ops`, once.
   */
  resolve(rawName: string, pec: string | null, withPec: boolean, ops: Op[], at: { sheet: ReadId; line: number }): SubjectRef {
    const name = rawName;
    const search = searchNameOf(name);
    this.noteName(search);
    const existing = this.bySearch.get(search) ?? [];
    const key = withPec && pec !== null ? `${search}|${nameKey(pec)}` : search;
    const where = at;
    const ask = (candidates: Subject[]): SubjectRef => {
      const entry = this.asked.get(key) ?? { name, rows: 0, candidates };
      entry.rows += 1;
      this.asked.set(key, entry);
      const ref = `ask:${key}`;
      if (!this.asking.has(key)) {
        this.asking.add(key);
        ops.push({ ...where, kind: 'subject', mode: 'create', ref, name, subjectKind: kindOfName(name), pec, ask: { key } });
      }
      return { ref };
    };

    if (withPec && pec !== null) {
      const same = existing.filter((subject) => subject.pec !== null && nameKey(subject.pec) === nameKey(pec));
      if (same.length === 1) return { id: same[0].id };
      if (same.length > 1) return ask(same);
      const bare = existing.filter((subject) => subject.pec === null);
      if (bare.length === 1) {
        // The subject the book has for this name had no address: it is this lawyer, and takes the one the file gives.
        if (!this.pecSet.has(bare[0].id)) {
          this.pecSet.add(bare[0].id);
          ops.push({ ...where, kind: 'subject', mode: 'pec', id: bare[0].id, pec });
        }
        return { id: bare[0].id };
      }
      if (bare.length > 1) return ask(bare);
    } else if (existing.length === 1) return { id: existing[0].id };
    else if (existing.length > 1) return ask(existing);

    // Not in the address book: one this import makes, by name (and PEC for a lawyer).
    const made = this.virtuals.get(search) ?? [];
    let found = made.find((subject) => (withPec && pec !== null ? subject.pec !== null && nameKey(subject.pec) === nameKey(pec) : true));
    if (!found && withPec && pec !== null && made.length > 0 && made[0].pec === null) {
      // Written before without an address, this lawyer takes it.
      found = made[0];
      found.pec = pec;
      const op = this.makes.get(found.ref);
      if (op) op.pec = pec;
    }
    if (found) return { ref: found.ref };
    this.madeCount += 1;
    const ref = `new:${this.madeCount}`;
    made.push({ ref, name, searchName: search, pec: withPec ? pec : null });
    this.virtuals.set(search, made);
    const create = { ...where, kind: 'subject' as const, mode: 'create' as const, ref, name, subjectKind: kindOfName(name), pec: withPec ? pec : null };
    this.makes.set(ref, create);
    ops.push(create);
    return { ref };
  }

  /** What the practice holds today, by role and place (`proceeding` null is the whole practice). */
  held(practice: string, proceeding: string | null, role: string): AppParty[] {
    return (this.appParties.get(practice) ?? []).filter((party) => party.proceeding === proceeding && party.role === role);
  }
}

/** The parties a row's cells name, as the operations and the lines the preview shows. */
export function partiesOf(args: {
  book: PartyBook;
  practice: string;
  proceeding: string | null;
  specs: readonly PartySpec[];
  cell: (key: string) => unknown;
  columns: readonly Column[];
  /** Whether the file has the column at all: a column it lacks says nothing, an empty cell says «none». */
  has: (key: string) => boolean;
  sheet: ReadId;
  line: number;
}): { ops: Op[]; changes: Change[]; notes: string[] } {
  const ops: Op[] = [];
  const changes: Change[] = [];
  const notes: string[] = [];
  const header = (key: string) => args.columns.find((column) => column.key === key)?.header ?? key;
  for (const spec of args.specs) {
    if (!args.has(spec.key)) continue;
    const names = splitNames(args.cell(spec.key));
    const pecs = spec.pecKey === undefined ? [] : pecsOf(args.cell(spec.pecKey));
    // A PEC with no name is a subject named after the address; so is a PEC past the last name.
    const wanted: { name: string; pec: string | null }[] = names.map((name, at) => ({ name, pec: pecs[at] ?? null }));
    for (let at = names.length; at < pecs.length; at += 1) {
      const pec = pecs[at];
      if (pec !== null && pec !== undefined) wanted.push({ name: pec, pec });
    }
    const kept = new Set<string>();
    for (const entry of wanted) {
      const subject = args.book.resolve(entry.name, entry.pec, spec.pecKey !== undefined, ops, { sheet: args.sheet, line: args.line });
      kept.add('id' in subject ? subject.id : subject.ref);
      const held = 'id' in subject ? args.book.held(args.practice, args.proceeding, spec.role).find((party) => party.subjectId === (subject as { id: string }).id) : undefined;
      if (held) continue;
      ops.push({ sheet: args.sheet, line: args.line, kind: 'party', practice: args.practice, proceeding: args.proceeding, role: spec.role, subject });
      changes.push({ field: header(spec.key), before: null, after: entry.name });
    }
    const missing = args.book.held(args.practice, args.proceeding, spec.role).filter((party) => !kept.has(party.subjectId));
    if (missing.length > 0) notes.push(`Nell'app ma non nel file (${ROLE_LABEL[spec.role] ?? spec.role}): ${missing.map((party) => args.book.nameOf(party.subjectId)).join('; ')}.`);
  }
  return { ops, changes, notes };
}

/** The live subjects and the live parties of the register, for the book. */
export async function loadPartyBook(tx: WorkTx, registerId: string): Promise<PartyBook> {
  const subjects = await tx.workSubject.findMany({ where: { deletedAt: null }, select: { id: true, name: true, searchName: true, pec: true, kind: true, createdAt: true } });
  const parties = await tx.workParty.findMany({
    where: { registerId, deletedAt: null, practice: { deletedAt: null } },
    select: { role: true, subjectId: true, position: true, practice: { select: { code: true } }, proceeding: { select: { code: true } } },
  });
  return new PartyBook(
    subjects,
    parties.map((party) => ({ practice: party.practice.code, proceeding: party.proceeding?.code ?? null, role: party.role, subjectId: party.subjectId, position: party.position })),
  );
}

