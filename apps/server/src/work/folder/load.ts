import { normaOfContent, buildItemKey, uniqueArticleIdFromNorma } from '../../assistant/entryText';
import { citeStoredItem } from '../../norms/decisionCitation';
import { decisionKeyOf } from '../../norms/resolveDecisions';
import { romeDay } from '../../lingo/studyDay';
import { dateToDay } from '../../lingo/studyDays';
import { isRecitalContent } from '../../schemas/recitalEntry';
import { parseDecisionItemContent } from '../../schemas/decisionItem';
import { wireNormaKey } from '../../services/studyImport';
import { inWork, todayRome, type WorkTx } from '../service/common';
import { listRules } from '../service/rules';
import { EVENT_INCLUDE, viewEvents } from '../service/read';
import { alarmsView, monthView, weekView } from '../views';
import type { EventData, FolderModel, PracticeData, SourceData, ViewEventData } from './model';

/**
 * Reads the main register into the model the folder is written from (`model.ts`): live practices, proceedings, events (as
 * the page reads them: effective date, alarm, marks), the practice's tasks, diary, free notes, anchored notes, highlights,
 * sources and the app's own files. One transaction for the practices, then the views, which open their own.
 *
 * What a dossier's entries give: a norm with a stored `article_text` is a source with its text, byte for byte (the text
 * the reader pinned the anchors to, rule 23); a norm without one, and a decision (whose text the dossier never stores), is
 * listed by citation only. A note written by an assistant and not yet validated is not the lawyer's: it stays out.
 */

const CHUNK = 500;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += CHUNK) out.push(items.slice(at, at + CHUNK));
  return out;
}

const timeOf = (date: Date | null): string | null => (date ? date.toISOString().slice(11, 16) : null);
const dayOf = (date: Date | null): string | null => (date ? dateToDay(date) : null);

/** The key under which the web stores a note or a highlight on an entry, or null when the entry takes none. */
function wireKeyOfEntry(itemType: string, content: unknown): string | null {
  try {
    if (itemType === 'norm') {
      if (isRecitalContent(content)) return null;
      const norma = normaOfContent(content);
      return norma ? wireNormaKey(buildItemKey(norma), uniqueArticleIdFromNorma(norma)) : null;
    }
    if (itemType === 'sentenza') {
      const { _dossierMeta: _meta, ...stored } = content && typeof content === 'object' ? (content as Record<string, unknown>) : {};
      return wireNormaKey(decisionKeyOf(parseDecisionItemContent(stored)), '');
    }
  } catch {
    // An entry that names nothing readable takes no anchors.
  }
  return null;
}

/** The text stored with a norm entry, exactly as stored; null when there is none. */
function storedText(itemType: string, content: unknown): string | null {
  if (itemType !== 'norm' || !content || typeof content !== 'object' || Array.isArray(content)) return null;
  const text = (content as Record<string, unknown>).article_text;
  return typeof text === 'string' && text.length > 0 ? text : null;
}

const viewEventData = (view: { code: string; practice: string; title: string; type: string; effectiveDate: string | null; daysLeft: number | null; alarm: { text: string } | null; status: string }): ViewEventData => ({
  code: view.code,
  practice: view.practice,
  title: view.title,
  type: view.type,
  effectiveDate: view.effectiveDate,
  daysLeft: view.daysLeft,
  alarm: view.alarm?.text ?? null,
  status: view.status,
});

async function loadPractices(tx: WorkTx, userId: string, registerId: string, today: string): Promise<PracticeData[]> {
  const rows = await tx.workPractice.findMany({ where: { registerId, deletedAt: null }, include: { dossier: { select: { id: true, name: true } } }, orderBy: { code: 'asc' } });
  if (rows.length === 0) return [];
  const dossierIds = rows.map((row) => row.dossierId);
  const practiceIds = rows.map((row) => row.id);

  const proceedings = await tx.workProceeding.findMany({ where: { registerId, deletedAt: null, practiceId: { in: practiceIds } }, orderBy: { code: 'asc' } });
  const events = await tx.workEvent.findMany({ where: { registerId, deletedAt: null, proceeding: { deletedAt: null, practice: { deletedAt: null } } }, include: EVENT_INCLUDE, orderBy: { code: 'asc' } });
  const views = await viewEvents(tx, events, today);
  const diary = await tx.workDiaryEntry.findMany({ where: { registerId, deletedAt: null, practiceId: { in: practiceIds } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });
  const tasks = await tx.task.findMany({ where: { userId, dossierId: { in: dossierIds }, deletedAt: null }, include: { workEvent: { select: { code: true } } }, orderBy: [{ position: 'asc' }, { id: 'asc' }] });
  const items = await tx.dossierItem.findMany({ where: { dossierId: { in: dossierIds } }, orderBy: [{ position: 'asc' }, { id: 'asc' }] });
  const files = await tx.praticaFile.findMany({ where: { userId, dossierId: { in: dossierIds }, deletedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });

  // Each entry's wire key, to find the notes and highlights that sit on it.
  const keyOfItem = new Map(items.map((item) => [item.id, wireKeyOfEntry(item.itemType, item.content)]));
  const keys = [...new Set([...keyOfItem.values()].filter((key): key is string => key !== null))];
  const annotations = (await Promise.all(chunks(keys).map((part) => tx.annotation.findMany({ where: { userId, normaKey: { in: part }, textContext: { not: null }, position: { not: null } }, orderBy: [{ normaKey: 'asc' }, { position: 'asc' }, { id: 'asc' }] })))).flat();
  const marks = (await Promise.all(chunks(keys).map((part) => tx.highlight.findMany({ where: { userId, normaKey: { in: part }, kind: 'mark', createdByClientId: null }, orderBy: [{ normaKey: 'asc' }, { startOffset: 'asc' }, { id: 'asc' }] })))).flat();

  return rows.map((row): PracticeData => {
    const mine = views.filter((view) => view.practice === row.code);
    const eventData = mine.map((view): EventData => ({
      code: view.code,
      version: view.version,
      proceeding: view.proceeding,
      type: view.type,
      title: view.title,
      date: view.date,
      time: view.time,
      origin: view.origin,
      rule: view.rule,
      manualOverride: view.manualOverride,
      computedDate: view.computedDate,
      effectiveDate: view.effectiveDate,
      daysLeft: view.daysLeft,
      ruleValidated: view.ruleValidated,
      marks: view.marks.map((mark) => mark.text),
      mode: view.mode,
      peremptory: view.peremptory,
      responsible: view.responsible,
      noticeDays: view.noticeDays,
      toVerify: view.toVerify,
      notes: view.notes,
      status: view.status,
      alarm: view.alarm?.text ?? null,
      doneDate: view.doneDate,
      recheckOn: view.recheckOn,
      hearingOutcome: view.hearingOutcome,
      channel: view.channel,
      receiptsComplete: view.receiptsComplete,
      receiptsArchived: view.receiptsArchived,
      receiptsArchivedOn: view.receiptsArchivedOn,
      receivedAtTime: view.receivedAtTime,
      expectedAmountCents: view.expectedAmountCents,
      paidAmountCents: view.paidAmountCents,
      openTaskIds: view.openTasks.map((task) => task.id),
      open: view.open,
    }));
    // The next open event with a date from today on, as the practice's card says it.
    const next = eventData.filter((event) => event.open && event.effectiveDate !== null && (event.daysLeft as number) >= 0).sort((a, b) => ((a.effectiveDate as string) === (b.effectiveDate as string) ? (a.code < b.code ? -1 : 1) : (a.effectiveDate as string) < (b.effectiveDate as string) ? -1 : 1))[0] ?? null;

    const entries = items.filter((item) => item.dossierId === row.dossierId);
    const sources: SourceData[] = entries
      .filter((item) => item.itemType === 'norm' || item.itemType === 'sentenza')
      .map((item) => ({ id: item.id, kind: item.itemType === 'norm' ? 'norm' : 'decision', citation: citeStoredItem(item.itemType, item.content) ?? item.title, text: storedText(item.itemType, item.content) }));
    const sourceByKey = new Map<string, string>();
    for (const item of entries) {
      const key = keyOfItem.get(item.id);
      if (key && !sourceByKey.has(key)) sourceByKey.set(key, item.id);
    }
    const norms = new Set(sources.filter((source) => source.kind === 'norm').map((source) => source.id));

    return {
      code: row.code,
      version: row.version,
      title: row.dossier.name,
      client: row.client,
      counterparty: row.counterparty,
      counterpartyLawyer: row.counterpartyLawyer,
      counterpartyLawyerPec: row.counterpartyLawyerPec,
      responsible: row.responsible,
      collaborator: row.collaborator,
      status: row.status,
      outcome: row.outcome,
      quoteStatus: row.quoteStatus,
      quoteAmountCents: row.quoteAmountCents,
      notes: row.notes,
      insolvencyProcedure: row.insolvencyProcedure,
      nextEventCode: next?.code ?? null,
      nextEventDate: next?.effectiveDate ?? null,
      alarm: row.status === 'closed' ? null : (eventData.find((event) => event.alarm)?.alarm ?? null),
      proceedings: proceedings
        .filter((proceeding) => proceeding.practiceId === row.id)
        .map((p) => ({
          code: p.code, version: p.version, type: p.type, rite: p.rite, degree: p.degree, subject: p.subject, clientRole: p.clientRole, court: p.court, section: p.section,
          judge: p.judge, docketNumber: p.docketNumber, decisionNumber: p.decisionNumber, valueCents: p.valueCents, valueIndeterminable: p.valueIndeterminable,
          costsAwardedCents: p.costsAwardedCents, costsCollectedCents: p.costsCollectedCents, status: p.status, outcome: p.outcome, notes: p.notes, summerSuspension: p.summerSuspension,
        })),
      events: eventData,
      tasks: tasks
        .filter((task) => task.dossierId === row.dossierId)
        .map((task) => ({
          id: task.id, title: task.title, description: task.description, parentId: task.parentId, priority: task.priority,
          plannedDate: dayOf(task.plannedDate), plannedTime: timeOf(task.plannedTime), dueDate: dayOf(task.dueDate), dueTime: timeOf(task.dueTime),
          recurrence: task.recurrence, completedOn: task.completedAt ? romeDay(task.completedAt) : null, eventCode: task.workEvent?.code ?? null,
        })),
      diary: diary.filter((entry) => entry.practiceId === row.id).map((entry) => ({ id: entry.id, date: entry.date, author: entry.author, text: entry.text, kind: entry.kind })),
      notesFree: entries
        .filter((item) => item.itemType === 'note' && typeof item.content === 'string' && (item.noteState === null || item.noteState === 'validated'))
        .map((item) => ({ id: item.id, title: item.title, text: item.content as string, aboutSourceId: item.aboutItemId && norms.has(item.aboutItemId) ? item.aboutItemId : null })),
      anchoredNotes: annotations
        .filter((note) => sourceByKey.has(note.normaKey))
        .map((note) => ({ id: note.id, sourceId: sourceByKey.get(note.normaKey) as string, citation: sources.find((source) => source.id === sourceByKey.get(note.normaKey))?.citation ?? '', passage: note.textContext as string, text: note.content })),
      sources,
      highlights: marks
        .filter((mark) => sourceByKey.has(mark.normaKey))
        .map((mark) => ({ sourceId: sourceByKey.get(mark.normaKey) as string, text: mark.text, color: mark.color, note: mark.note })),
      documents: files.filter((file) => file.dossierId === row.dossierId).map((file) => ({ name: file.nome, version: file.versione, addedOn: romeDay(file.createdAt) })),
    };
  });
}

/** The model of the profile's main register, computed today (Rome) by the server's clock. */
export async function loadFolderModel(userId: string): Promise<FolderModel> {
  const today = todayRome();
  const practices = await inWork(userId, (tx, registerId) => loadPractices(tx, userId, registerId, today));
  const week = await weekView(userId, { today });
  const month = await monthView(userId, { today });
  const alarms = await alarmsView(userId, { today });
  const rules = await listRules(userId);
  return {
    today,
    practices,
    week: week.events.map(viewEventData),
    month: { first: month.first, last: month.last, events: month.days.flatMap((day) => day.events).map(viewEventData) },
    alarms: alarms.events.map(viewEventData),
    rules: rules.map((rule) => ({ code: rule.code, description: rule.description, reference: rule.reference, direction: rule.direction, quantity: rule.quantity, unit: rule.unit, validated: rule.validated })),
  };
}
