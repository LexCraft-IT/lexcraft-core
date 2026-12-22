import { randomUUID } from 'node:crypto';
import type { WorkTx } from '../service/common';
import { cleanName, kindOfName, nameKey, searchNameOf } from '../names';
import { chunks, logImport, type ImportChange, type UpgradeContext, type UpgradeCounts } from './common';

/**
 * The step `subjects_from_names` (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md §4): the
 * client, the counterparty and the counterparty's lawyer a practice had as text, and the judge of a proceeding, become
 * subjects of the address book and parties of the practice.
 *
 * 1. A subject per distinct name: names equal ignoring case, in whatever practice and role, are one subject (which is
 *    what lets the conflict check see the same person on both sides), and nothing else is joined. Its kind is a guess
 *    from the company form the name ends in. The lawyer's PEC goes on the lawyer's subject; **a lawyer of the same
 *    name with another PEC is another subject**. The address is the one sign the file gives that «Avv. Rossi» of one
 *    practice is not «Avv. Rossi» of another, two subjects can be merged by the lawyer and one cannot be split, and a
 *    PEC kept anywhere but in a subject's `pec` would not be in the list the pseudonymiser replaces.
 * 2. A party per name, with the matching role and the role's default side; the judge on its proceeding. A party is in
 *    the trash exactly when its practice or its proceeding is, with the same instant, so that restoring the one brings
 *    back the other.
 * 3. One change-log row per field written, source `import`.
 *
 * It starts from an empty address book: it is switched on with the routes that write subjects (spec §9), and runs
 * behind the gate, so before any of them can. The written names stay where they were, and nothing reads them again.
 *
 * Nothing of what a practice says is lost on the way: a PEC written without the lawyer's name becomes a subject named
 * after the address, for the lawyer to rename. What names nobody («-», a blank) is left out (`cleanName`).
 */

/** The default side of the roles this step gives (spec §2.2). */
const SIDE = { client: 'ours', counterparty: 'theirs', counterparty_lawyer: 'theirs', judge: 'neutral' } as const;
type Role = keyof typeof SIDE;

type Subject = { id: string; name: string; pec: string | null };

export async function subjectsFromNames(tx: WorkTx, { registerId, at }: UpgradeContext & { at: Date }): Promise<UpgradeCounts> {
  const changes: ImportChange[] = [];
  const practices = await tx.workPractice.findMany({
    orderBy: [{ createdAt: 'asc' }, { code: 'asc' }, { id: 'asc' }],
    select: { id: true, registerId: true, code: true, deletedAt: true, client: true, counterparty: true, counterpartyLawyer: true, counterpartyLawyerPec: true },
  });
  // The proceedings that name a judge, read on their own and joined here: never through the relation (see CHUNK).
  const judged = await tx.workProceeding.findMany({
    where: { judge: { not: null } },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
    select: { id: true, practiceId: true, code: true, judge: true, deletedAt: true },
  });
  const proceedingsOf = new Map<string, typeof judged>();
  for (const proceeding of judged) proceedingsOf.set(proceeding.practiceId, [...(proceedingsOf.get(proceeding.practiceId) ?? []), proceeding]);

  // 1. The subjects, by name: the first of a name is that name's, and each other PEC under the name is another one's.
  const subjects = new Map<string, Subject[]>();
  const subjectFor = (name: string, pec: string | null = null): Subject => {
    const key = nameKey(name);
    const sameName = subjects.get(key) ?? [];
    subjects.set(key, sameName);
    const make = (): Subject => {
      const subject = { id: randomUUID(), name, pec };
      sameName.push(subject);
      return subject;
    };
    if (sameName.length === 0) return make();
    if (pec === null) return sameName[0];
    const samePec = sameName.find((subject) => subject.pec !== null && nameKey(subject.pec) === nameKey(pec));
    if (samePec) return samePec;
    // The name written before without an address is this lawyer until an address says otherwise: it takes this one.
    if (sameName[0].pec === null) {
      sameName[0].pec = pec;
      return sameName[0];
    }
    return make();
  };

  // 2. The parties, in the order a practice shows them: client, counterparty, its lawyer, then the judges.
  const parties: Array<{
    id: string; registerId: string; practiceId: string; proceedingId: string | null; subjectId: string;
    role: Role; side: string; position: number; deletedAt: Date | null;
  }> = [];
  let withParties = 0;
  let judges = 0;
  for (const practice of practices) {
    let position = 0;
    const add = (subject: Subject, role: Role, proceeding: { id: string; code: string; deletedAt: Date | null } | null): void => {
      parties.push({
        id: randomUUID(), registerId: practice.registerId, practiceId: practice.id, proceedingId: proceeding?.id ?? null, subjectId: subject.id,
        role, side: SIDE[role], position,
        // No party is live under a practice or a proceeding in the trash.
        deletedAt: proceeding ? proceeding.deletedAt ?? practice.deletedAt : practice.deletedAt,
      });
      position += 1;
      const row = { registerId: practice.registerId, entity: 'party', code: practice.code, before: null };
      changes.push({ ...row, field: 'subjectId', after: subject.id }, { ...row, field: 'role', after: role }, { ...row, field: 'side', after: SIDE[role] });
      if (proceeding) changes.push({ ...row, field: 'proceeding', after: proceeding.code });
    };
    const client = cleanName(practice.client);
    if (client) add(subjectFor(client), 'client', null);
    const counterparty = cleanName(practice.counterparty);
    if (counterparty) add(subjectFor(counterparty), 'counterparty', null);
    const lawyer = cleanName(practice.counterpartyLawyer);
    const pec = cleanName(practice.counterpartyLawyerPec);
    const lawyerName = lawyer ?? pec;
    if (lawyerName) add(subjectFor(lawyerName, pec), 'counterparty_lawyer', null);
    for (const proceeding of proceedingsOf.get(practice.id) ?? []) {
      const judge = cleanName(proceeding.judge);
      if (!judge) continue;
      add(subjectFor(judge), 'judge', proceeding);
      judges += 1;
    }
    if (position > 0) withParties += 1;
  }

  const rows = [...subjects.values()].flat().map((subject) => ({
    id: subject.id,
    kind: kindOfName(subject.name),
    name: subject.name,
    searchName: searchNameOf(subject.name),
    pec: subject.pec,
  }));
  for (const part of chunks(rows)) await tx.workSubject.createMany({ data: part });
  for (const part of chunks(parties)) await tx.workParty.createMany({ data: part });

  // 3. The log. A subject is the firm's, whatever the register: it is logged in the profile's main one, without a code.
  for (const subject of rows) {
    const row = { registerId, entity: 'subject', code: '', before: null };
    changes.push({ ...row, field: 'kind', after: subject.kind }, { ...row, field: 'name', after: subject.name });
    if (subject.pec !== null) changes.push({ ...row, field: 'pec', after: subject.pec });
  }
  await logImport(tx, at, changes);
  return { subjects: rows.length, parties: parties.length, practices: withParties, judges };
}
