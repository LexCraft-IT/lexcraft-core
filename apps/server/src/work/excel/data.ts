import { byEffectiveDate } from '../alarms';
import { areasByType } from '../service/lists';
import type { WorkTx } from '../service/common';
import { loadPeople, memberRef } from '../service/people';
import { EVENT_INCLUDE, viewEvents } from '../service/read';
import * as v from '../validation';
import { LABELS, MODEL_OF, NOT_IN_WORKBOOK, labelOf, partiesCell, sheetOf, type Column, type SheetId } from './layout';
import type { Row } from './xlsx';

/**
 * The rows of the export (spec §5.10), read from one register: what the lawyer sees in the app, as the layout names it
 * (`layout.ts`), the computed columns filled by the same code the views use (`service/read.ts`, `alarms.ts`), so the file
 * says what the page says. Only live rows: a row in the trash, or under a practice, proceeding or event in the trash, is
 * not in the file. Tasks and task templates are not here (spec §2.8), the task that IS an event least of all: the event is
 * its row. The firm's members are written by name, the parties of a practice and of a proceeding in one cell each (`Parti`).
 *
 * The order is stable: codes in natural order (P-999 before P-1000), the rest by the date and the position the app shows,
 * so the same data gives the same file.
 */

const collator = new Intl.Collator('en', { numeric: true });
const byCode = <T extends { code: string }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => collator.compare(a.code, b.code));

/** The sheet each entity of the change log belongs to, by name. Task templates are not in the workbook, nor in its log. */
const ENTITY_SHEET: Readonly<Record<string, SheetId>> = {
  practice: 'practices',
  proceeding: 'proceedings',
  event: 'events',
  diary: 'diary',
  rule: 'rules',
  holiday: 'holidays',
  list: 'lists',
};

/** The code a log row is shown under: a list's name in Italian, every other as it is (a practice, a proceeding, an event, a rule, a day). */
const logCode = (entity: string, code: string): string => (entity === 'list' ? ((LABELS.list as Record<string, string>)[code] ?? code) : code);

/** The change log's text for a value: the Italian label when its column keeps a fixed list, else as it was written. */
function logged(column: Column | undefined, value: string | null): string | null {
  return value === null || !column?.labels ? value : labelOf(column, value);
}

export async function collectWorkbookRows(tx: WorkTx, registerId: string, today: string, includeLog: boolean): Promise<Partial<Record<SheetId, Row[]>>> {
  const livePractice = { deletedAt: null };
  const liveProceeding = { deletedAt: null, practice: livePractice };

  const eventRows = await tx.workEvent.findMany({ where: { registerId, deletedAt: null, proceeding: liveProceeding }, include: EVENT_INCLUDE });
  const people = await loadPeople(tx);
  const nameOf = (id: string | null): string | null => memberRef(people, id)?.name ?? null;
  const events = (await viewEvents(tx, eventRows, today, people)).sort((a, b) => collator.compare(a.code, b.code));

  const practices = byCode(await tx.workPractice.findMany({ where: { registerId, deletedAt: null } }));
  // The practice's computed columns are the card's (`practiceCard`): the events in the card's own order (by effective day,
  // undated last), the next one the first open event dated today or later, the alarm the first that has one.
  const next = (practiceCode: string, closed: boolean) => {
    const mine = events.filter((event) => event.practice === practiceCode).sort(byEffectiveDate);
    const upcoming = mine.find((event) => event.open && event.effectiveDate !== null && (event.daysLeft as number) >= 0);
    return {
      nextDate: upcoming?.effectiveDate ?? null,
      daysLeft: upcoming?.daysLeft ?? null,
      alarm: closed ? null : (mine.find((event) => event.alarm)?.alarm?.text ?? null),
    };
  };

  const proceedings = byCode(await tx.workProceeding.findMany({ where: { registerId, deletedAt: null, practice: livePractice }, include: { practice: { select: { code: true } } } }));
  const areas = await areasByType(tx);

  // The parties of the live practices, in the app's order; a proceeding's own under its id, the practice's under the practice's.
  const partyRows = (
    await tx.workParty.findMany({
      where: { registerId, deletedAt: null, practice: livePractice, OR: [{ proceedingId: null }, { proceeding: { deletedAt: null } }] },
      select: { practiceId: true, proceedingId: true, role: true, label: true, position: true, createdAt: true, id: true, subject: { select: { name: true } } },
    })
  ).sort((a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  const partiesOf = new Map<string, { role: string; label: string | null; name: string }[]>();
  for (const party of partyRows) {
    const key = party.proceedingId ?? party.practiceId;
    partiesOf.set(key, [...(partiesOf.get(key) ?? []), { role: party.role, label: party.label, name: party.subject.name }]);
  }

  const diary = await tx.workDiaryEntry.findMany({
    where: { registerId, deletedAt: null, practice: livePractice },
    include: { practice: { select: { code: true } } },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  const rules = byCode(await tx.workRule.findMany({ where: { deletedAt: null } }));
  const holidays = await tx.workHoliday.findMany({ where: { deletedAt: null }, orderBy: [{ date: 'asc' }, { court: 'asc' }, { id: 'asc' }] });
  const listRank = new Map(v.LISTS.map((name, at) => [name as string, at]));
  const lists = (await tx.workListItem.findMany({ where: { deletedAt: null } })).sort(
    (a, b) => (listRank.get(a.list) ?? 99) - (listRank.get(b.list) ?? 99) || a.position - b.position || a.value.localeCompare(b.value) || a.id.localeCompare(b.id),
  );

  const rows: Partial<Record<SheetId, Row[]>> = {
    practices: practices.map((row) => ({
      code: row.code,
      parties: partiesCell(partiesOf.get(row.id) ?? []),
      responsible: nameOf(row.responsibleMemberId),
      collaborator: nameOf(row.collaboratorMemberId),
      status: row.status,
      outcome: row.outcome,
      quoteStatus: row.quoteStatus,
      quoteAmountCents: row.quoteAmountCents,
      notes: row.notes,
      insolvencyProcedure: row.insolvencyProcedure,
      ...next(row.code, row.status === 'closed'),
    })),
    proceedings: proceedings.map((row) => ({
      code: row.code,
      practice: row.practice.code,
      type: row.type,
      area: row.type === null ? null : (areas.get(row.type) ?? null),
      rite: row.rite,
      degree: row.degree,
      subject: row.subject,
      clientRole: row.clientRole,
      court: row.court,
      section: row.section,
      parties: partiesCell(partiesOf.get(row.id) ?? []),
      docketNumber: row.docketNumber,
      decisionNumber: row.decisionNumber,
      valueCents: row.valueCents,
      valueIndeterminable: row.valueIndeterminable,
      costsAwardedCents: row.costsAwardedCents,
      costsCollectedCents: row.costsCollectedCents,
      status: row.status,
      outcome: row.outcome,
      notes: row.notes,
      summerSuspension: row.summerSuspension,
    })),
    events: events.map((event) => ({
      code: event.code,
      proceeding: event.proceeding,
      practice: event.practice,
      type: event.type,
      title: event.title,
      date: event.date,
      time: event.time,
      origin: event.origin,
      rule: event.rule,
      manualOverride: event.manualOverride,
      computedDate: event.computedDate,
      effectiveDate: event.effectiveDate,
      daysLeft: event.daysLeft,
      alarm: event.alarm?.text ?? null,
      mode: event.mode,
      peremptory: event.peremptory,
      responsible: event.responsible?.name ?? null,
      noticeDays: event.noticeDays,
      toVerify: event.toVerify,
      notes: event.notes,
      status: event.status,
      doneDate: event.doneDate,
      recheckOn: event.recheckOn,
      hearingOutcome: event.hearingOutcome,
      channel: event.channel,
      receiptsComplete: event.receiptsComplete,
      receiptsAnomaly: event.receiptsAnomaly,
      receiptsArchived: event.receiptsArchived,
      receiptsArchivedOn: event.receiptsArchivedOn,
      receivedAtTime: event.receivedAtTime,
      expectedAmountCents: event.expectedAmountCents,
      paidAmountCents: event.paidAmountCents,
    })),
    diary: diary.map((row) => ({
      practice: row.practice.code,
      date: row.date,
      // The member's name; an entry that came from a workbook or an import may hold a written name only.
      author: nameOf(row.authorMemberId) ?? row.author,
      text: row.text,
      kind: row.kind,
    })),
    rules: rules.map((row) => ({
      code: row.code,
      description: row.description,
      reference: row.reference,
      direction: row.direction,
      quantity: row.quantity,
      unit: row.unit,
      summerSuspension: row.summerSuspension,
      holidayPolicy: row.holidayPolicy,
      saturdayIsHoliday: row.saturdayIsHoliday,
      followsPostponement: row.followsPostponement,
      notes: row.notes,
      origin: row.origin,
      validated: row.validatedAt !== null,
      validatedAt: row.validatedAt,
      // The member's name; the catalogue's own mark («LexCraft (G-633)») is no member and is written as it is.
      validatedBy: nameOf(row.validatedByMemberId) ?? row.validatedBy,
    })),
    holidays: holidays.map((row) => ({ date: row.date, label: row.label, court: row.court === '' ? null : row.court })),
    lists: lists.map((row) => ({
      list: row.list,
      value: row.value,
      position: row.position,
      area: typeof (row.extra as { area?: unknown } | null)?.area === 'string' ? (row.extra as { area: string }).area : null,
    })),
  };

  if (includeLog) {
    const changes = await tx.workChange.findMany({ where: { registerId, entity: { in: Object.keys(ENTITY_SHEET) } }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
    rows.log = changes.flatMap((change): Row[] => {
      // The «persons» list is gone (the members are the list): what the one-time step logged of it names nothing now.
      if (change.entity === 'list' && change.code === 'persons') return [];
      const sheet = sheetOf(ENTITY_SHEET[change.entity]);
      // The session's member, by name; a write of the workbook, an import or the MCP server has a written name only.
      const author = nameOf(change.authorMemberId) ?? change.author;
      const base = { at: change.at, author, entity: sheet.name, code: logCode(change.entity, change.code), source: change.source };
      // The trash and the way back are shown as what they are, without the timestamp (the first column has it).
      if (change.field === 'deletedAt') return [{ ...base, field: change.after === null ? 'Ripristino' : 'Cestino', before: null, after: null }];
      // Only what the workbook has a column for: not the dossier's id, the engine's record, nor any id of a row.
      const column = sheet.columns.find((candidate) => candidate.key === change.field || candidate.field === change.field || candidate.memberField === change.field);
      const model = MODEL_OF[sheet.id];
      // A member's column logs the member's id: shown by name (an id that names nobody is no value to show). What was
      // written before the members as a name (the column's own key) is shown as it was written.
      if (column && (column.member ? change.field === column.field : change.field === column.memberField)) {
        const name = (id: string | null): string | null => (id === null ? null : nameOf(id));
        return [{ ...base, field: column.header, before: name(change.before), after: name(change.after) }];
      }
      if (column?.member && change.field === column.key) return [{ ...base, field: column.header, before: change.before, after: change.after }];
      const isLink = column !== undefined && column.field !== undefined && column.field !== column.key && change.field === column.field && change.field.endsWith('Id');
      if (!column || isLink || (model !== undefined && NOT_IN_WORKBOOK[model].includes(change.field))) return [];
      return [{ ...base, field: column.header, before: logged(column, change.before), after: logged(column, change.after) }];
    });
  }
  return rows;
}
