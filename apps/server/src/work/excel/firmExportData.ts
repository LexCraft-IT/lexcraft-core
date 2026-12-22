import type { WorkTx } from '../service/common';

/**
 * What the export into the firm's template reads of one register (spec 2026-12-17-work-firm-workbook-format-design §2): only live
 * rows, a row under a practice, a proceeding or an event in the trash is not here. Nothing is shaped for the template yet
 * (`firmExport.ts` does that, with the template in hand); this is the register as the services keep it, in a stable order: codes in
 * natural order (P-999 before P-1000).
 */

const collator = new Intl.Collator('en', { numeric: true });
export const byCode = <T extends { code: string }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => collator.compare(a.code, b.code));

export type PartyData = { role: string; name: string; pec: string | null; practiceId: string; proceedingId: string | null };

export async function loadRegister(tx: WorkTx, registerId: string) {
  const livePractice = { deletedAt: null };
  const members = await tx.workMember.findMany({ where: { deletedAt: null }, orderBy: [{ position: 'asc' }, { name: 'asc' }, { id: 'asc' }] });
  const memberName = new Map((await tx.workMember.findMany({ select: { id: true, name: true } })).map((row) => [row.id, row.name]));

  const practices = byCode(await tx.workPractice.findMany({ where: { registerId, deletedAt: null } }));
  const proceedings = byCode(await tx.workProceeding.findMany({ where: { registerId, deletedAt: null, practice: livePractice }, include: { practice: { select: { code: true } } } }));
  const events = byCode(
    await tx.workEvent.findMany({
      where: { registerId, deletedAt: null, proceeding: { deletedAt: null, practice: livePractice } },
      include: { proceeding: { select: { code: true, summerSuspension: true, court: true } }, originEvent: { select: { code: true, date: true } } },
    }),
  );
  const diary = await tx.workDiaryEntry.findMany({ where: { registerId, deletedAt: null, practice: livePractice }, include: { practice: { select: { code: true } } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });

  const partyRows = (
    await tx.workParty.findMany({
      where: { registerId, deletedAt: null, practice: livePractice, OR: [{ proceedingId: null }, { proceeding: { deletedAt: null } }] },
      select: { practiceId: true, proceedingId: true, role: true, position: true, createdAt: true, id: true, subject: { select: { name: true, pec: true } } },
    })
  ).sort((a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  const parties: PartyData[] = partyRows.map((row) => ({ role: row.role, name: row.subject.name, pec: row.subject.pec, practiceId: row.practiceId, proceedingId: row.proceedingId }));

  const quotes = await tx.workQuote.findMany({ where: { registerId, deletedAt: null, practice: livePractice }, include: { practice: { select: { code: true } }, proceeding: { select: { code: true, deletedAt: true } } } });
  const documents = await tx.workFeeDocument.findMany({ where: { registerId, deletedAt: null, practice: livePractice }, include: { practice: { select: { code: true } }, proceeding: { select: { code: true, deletedAt: true } } } });
  const collectionRows = await tx.workCollection.findMany({ where: { registerId, deletedAt: null, feeDocumentId: { not: null }, practice: livePractice }, select: { feeDocumentId: true, date: true, amountCents: true }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });
  const collections = new Map<string, { date: string; amountCents: number }[]>();
  for (const row of collectionRows) collections.set(row.feeDocumentId as string, [...(collections.get(row.feeDocumentId as string) ?? []), { date: row.date, amountCents: row.amountCents }]);
  const insolvencies = await tx.workInsolvency.findMany({ where: { registerId, deletedAt: null, proceeding: { deletedAt: null, practice: livePractice } }, include: { proceeding: { select: { id: true, code: true } } } });

  const rules = byCode(await tx.workRule.findMany({ where: { deletedAt: null } }));
  const holidays = await tx.workHoliday.findMany({ where: { deletedAt: null }, orderBy: [{ date: 'asc' }, { court: 'asc' }, { id: 'asc' }] });
  const lists = await tx.workListItem.findMany({ where: { deletedAt: null }, orderBy: [{ list: 'asc' }, { position: 'asc' }, { value: 'asc' }, { id: 'asc' }] });
  return { members, memberName, practices, proceedings, events, diary, parties, quotes, documents, collections, insolvencies, rules, holidays, lists };
}

export type RegisterData = Awaited<ReturnType<typeof loadRegister>>;
