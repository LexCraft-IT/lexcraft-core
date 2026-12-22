import { recordActivity, type ActivityData, type ActivityType } from '../activity';
import { workDb } from '../db';
import { resultOf } from './refusals';

/**
 * The typed events of a practice's documents (`src/work/activity.ts`): one for each action, however it ends. Counts,
 * closed names and yes or no only: never a name, a folder, a note, a practice's code, a document's id or any text.
 */

export type DocumentEvent = Exclude<Extract<ActivityType, `document_${string}`>, 'document_generated'>;
/** What the action itself fills in, as it learns it: how it ended and how long it took are added here. */
export type DocumentFacts<T extends DocumentEvent> = Omit<ActivityData<T>, 'result' | 'ms'>;

/**
 * Records an event in the user's register, outside any transaction of the action (the one connection). The register is
 * looked up, not made: recording a refusal writes nothing else. Never throws.
 */
async function record<T extends DocumentEvent>(userId: string, type: T, data: ActivityData<T>): Promise<void> {
  const register = await workDb.workRegister.findFirst({ where: { userId, kind: 'main' }, select: { id: true } }).catch(() => null);
  if (register) await recordActivity(workDb, register.id, type, data);
}

/** Runs `action`, then records it: `facts` starts as what is known before it and is filled by it. */
export async function recorded<T extends DocumentEvent, R>(userId: string, type: T, facts: DocumentFacts<T>, action: (facts: DocumentFacts<T>) => Promise<R>): Promise<R> {
  const start = performance.now();
  const ended = (result: ActivityData<DocumentEvent>['result']) =>
    record(userId, type, { ...facts, result, ms: Math.round(performance.now() - start) } as unknown as ActivityData<T>);
  let answer: R;
  try {
    answer = await action(facts);
  } catch (error) {
    await ended(resultOf(error));
    throw error;
  }
  await ended('done');
  return answer;
}

/** An import's and a new version's facts before their file is read. */
export const importFacts = (): DocumentFacts<'document_imported'> => ({ fileType: null, preview: null, bytes: 0, named: false, folderDepth: 0, proceeding: false, event: false });
export const versionFacts = (): DocumentFacts<'document_version_added'> => ({ fileType: null, typeChanged: false, preview: null, bytes: 0, number: 0, note: false, renamed: false });

/** A file refused before its action began, because it is too large: `bytes` is the size the request declared. */
export async function recordTooLarge(userId: string, newVersion: boolean, declared: number): Promise<void> {
  const bytes = Number.isFinite(declared) ? Math.min(Math.max(0, Math.trunc(declared)), 1_000_000_000) : 0;
  if (newVersion) await record(userId, 'document_version_added', { ...versionFacts(), bytes, result: 'document_too_large', ms: 0 });
  else await record(userId, 'document_imported', { ...importFacts(), bytes, result: 'document_too_large', ms: 0 });
}

/** Whole days since an instant. */
export const daysSince = (from: Date, now: Date = new Date()): number => Math.max(0, Math.floor((now.getTime() - from.getTime()) / 86_400_000));

/** How many levels a folder has: 0 is «Da smistare». */
export const folderDepth = (folder: string): number => (folder === '' ? 0 : folder.split('/').length);
