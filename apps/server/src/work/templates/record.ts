import { recordActivity, type ActivityData, type ActivityType } from '../activity';
import { workDb } from '../db';

/**
 * The typed events of the templates and the letterhead (`src/work/activity.ts`): counts, names of our closed lists, yes or
 * no. A template's name, its text and its questions are words the lawyer wrote: counted, never recorded. The register is
 * the session's main one, looked up and never made; outside any transaction; never throws.
 */
export type TemplateEvent = Extract<ActivityType, `template_${string}` | 'letterhead_saved' | 'document_generated'>;

export async function recordTemplate<T extends TemplateEvent>(userId: string, type: T, data: ActivityData<T>): Promise<void> {
  const register = await workDb.workRegister.findFirst({ where: { userId, kind: 'main' }, select: { id: true } }).catch(() => null);
  if (register) await recordActivity(workDb, register.id, type, data);
}
