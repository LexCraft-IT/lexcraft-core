import { TaskOrigin, TaskRecurrenceFrom } from '../lib/db';
import { z } from 'zod';
import { hasNoNul } from '../lingo/noNul';
import { addDays } from '../lingo/studyDay';
import { RECURRENCE_RULE_VALUES } from './recurrence';

/**
 * The fields of a task as a client writes them, shared by `routes/tasks.ts` (`POST` and `PUT /api/tasks`) and by the
 * impegno (`work/service/impegni.ts`), so a plain task is validated the same way whichever door it comes through.
 */
const MAX_TITLE = 500;
const MAX_DESCRIPTION = 10_000;
const MAX_LABELS = 20;
const MAX_LABEL = 50;

export const noNul = { message: 'Il testo contiene un carattere non valido.' };
export const id = z.string().min(1).max(64).refine(hasNoNul, { message: 'Identificativo non valido.' });

/** A civil day 'YYYY-MM-DD' the calendar has, from 1900 to 2199. */
function isDay(value: string): boolean {
  try {
    addDays(value, 0);
  } catch {
    return false;
  }
  return value >= '1900-01-01' && value <= '2199-12-31';
}
export const day = z.string().refine(isDay, { message: 'Una data va scritta AAAA-MM-GG (dal 1900 al 2199).' });
export const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Un orario va scritto HH:MM.' });
// The closed values answer without repeating what was sent.
export const closed = <T extends readonly [string, ...string[]]>(values: T, message: string) =>
  z.enum(values as unknown as [T[number], ...T[number][]], { error: message });

export const taskFields = {
  title: z
    .string()
    .max(MAX_TITLE)
    .refine((value) => value.trim().length > 0, { message: 'Il titolo è obbligatorio.' })
    .refine(hasNoNul, noNul),
  description: z.string().max(MAX_DESCRIPTION).refine(hasNoNul, noNul).nullable(),
  priority: z.number().int().min(1).max(4),
  labels: z
    .array(z.string().trim().min(1).max(MAX_LABEL).refine(hasNoNul, noNul))
    .max(MAX_LABELS)
    .transform((labels) => [...new Set(labels)]),
  dossierId: id.nullable(),
  dossierItemId: id.nullable(),
  parentId: id.nullable(),
  plannedDate: day.nullable(),
  plannedTime: time.nullable(),
  dueDate: day.nullable(),
  dueTime: time.nullable(),
  recurrence: closed(RECURRENCE_RULE_VALUES, 'Ripetizione non prevista.').nullable(),
  recurrenceFrom: z.nativeEnum(TaskRecurrenceFrom, { error: 'Valore non previsto.' }),
  origin: z.nativeEnum(TaskOrigin, { error: 'Origine non prevista.' }),
};

