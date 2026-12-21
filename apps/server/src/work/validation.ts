import { z } from 'zod';
import { hasNoNul } from '../lingo/noNul';
import { addDays } from '../lingo/studyDay';

/**
 * The building blocks of the request schemas of Work (spec §7.2). Every message is fixed Italian text and never repeats
 * what was sent: a title, a name or a note may name a client (errorHandler logs the messages of a refusal).
 */

const NO_NUL = { message: 'Il testo contiene un carattere non valido.' };

/** A civil day 'YYYY-MM-DD' the calendar has, from 1900 to 2199. */
export function isDay(value: string): boolean {
  try {
    addDays(value, 0);
  } catch {
    return false;
  }
  return value >= '1900-01-01' && value <= '2199-12-31';
}

export const day = z.string().refine(isDay, { message: 'Una data va scritta AAAA-MM-GG (dal 1900 al 2199).' });
export const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Un orario va scritto HH:MM.' });
export const version = z.number().int().min(1, { message: 'Versione non valida.' });
/** A text field: at most `max` characters, no NUL byte, trimmed. */
export const text = (max: number) => z.string().max(max, { message: 'Il testo è troppo lungo.' }).refine(hasNoNul, NO_NUL);
export const shortText = text(300);
export const longText = text(10_000);
/** A name of a person, a court, a list value. */
export const name = z.string().trim().min(1, { message: 'Il valore è obbligatorio.' }).max(200, { message: 'Il testo è troppo lungo.' }).refine(hasNoNul, NO_NUL);
/**
 * The name of a person or a firm (a member, the organisation; later a subject): up to 300 characters, the width the
 * written names had, and it names somebody: a letter or a digit (`cleanName` of `names.ts`).
 */
export const personName = z
  .string()
  .trim()
  .min(1, { message: 'Il nome è obbligatorio.' })
  .max(300, { message: 'Il nome è troppo lungo.' })
  .refine(hasNoNul, NO_NUL)
  .refine((value) => /[\p{L}\p{N}]/u.test(value), { message: 'Un nome contiene almeno una lettera o una cifra.' });
/**
 * A member's short name, for the rows of the views. It names somebody too, as a name does: the pseudonymiser replaces
 * the members' short names in a text, and one that is empty or a dash would match everywhere.
 */
export const shortPersonName = z
  .string()
  .trim()
  .min(1, { message: 'Il nome breve non può essere vuoto.' })
  .max(100, { message: 'Il nome breve è troppo lungo.' })
  .refine(hasNoNul, NO_NUL)
  .refine((value) => /[\p{L}\p{N}]/u.test(value), { message: 'Un nome contiene almeno una lettera o una cifra.' });
/**
 * A field of a card that may be left empty: trimmed, and nothing but spaces is no value. So a page that sends back the
 * empty box it showed clears the field, and no row keeps a blank.
 */
export const optionalText = (max: number) =>
  text(max)
    .nullable()
    .transform((value) => (value === null || value.trim() === '' ? null : value.trim()));
/** The id of a member, a group, a task, a subject, a party: a uuid. */
export const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { message: 'Identificativo non valido.' });
export const cents = z.number().int({ message: 'Un importo è un numero intero di centesimi.' }).min(0, { message: "L'importo non può essere negativo." }).max(100_000_000_000_000, { message: "L'importo è troppo grande." });
/** A closed list of values; the refusal never repeats the value. */
export const closed = <T extends readonly [string, ...string[]]>(values: T, message: string) =>
  z.enum(values as unknown as [T[number], ...T[number][]], { error: message });

// The width grows only when the number does: P-001…P-999 then P-1000, E-0001…E-9999 then E-10000. No leading zeros beyond it.
export const PRACTICE_CODE = /^P-(?:\d{3}|[1-9]\d{3,})$/;
export const PROCEEDING_CODE = /^P-(?:\d{3}|[1-9]\d{3,})-[A-Z]{1,4}$/;
export const EVENT_CODE = /^E-(?:\d{4}|[1-9]\d{4,})$/;
export const RULE_CODE = /^[A-Z0-9][A-Z0-9-]{1,39}$/;

export const practiceCode = z.string().regex(PRACTICE_CODE, { message: 'Codice pratica non valido (esempio: P-001).' });
export const proceedingCode = z.string().regex(PROCEEDING_CODE, { message: 'Codice procedimento non valido (esempio: P-001-A).' });
export const eventCode = z.string().regex(EVENT_CODE, { message: 'Codice evento non valido (esempio: E-0001).' });
export const ruleCode = z.string().regex(RULE_CODE, { message: 'Codice regola non valido (lettere maiuscole, cifre e trattini).' });

export const PRACTICE_STATUSES = ['active', 'in_decision', 'waiting', 'suspended', 'closed'] as const;
/** A practice's quote status: its latest quote's, or typed when it has none. «Rifiutato» since the firm's workbook (T199). */
export const QUOTE_STATUSES = ['to_do', 'sent', 'accepted', 'rejected', 'not_needed'] as const;
/** A quote document's states (spec 2026-12-17-work-firm-workbook-format-design §2.5). */
export const QUOTE_DOCUMENT_STATUSES = ['to_do', 'sent', 'accepted', 'rejected'] as const;
/** The claim's state in an insolvency proceeding (the firm's «Stato della domanda», spec 2026-12-17 §2.6). */
export const CLAIM_STATUSES = ['to_file', 'filed', 'late_to_file', 'late_filed', 'admitted', 'partly_admitted', 'excluded', 'closed'] as const;
export const PROCEEDING_STATUSES = ['open', 'closed'] as const;
export const EVENT_TYPES = ['hearing', 'deadline', 'check'] as const;
export const EVENT_STATUSES = ['to_do', 'draft', 'done', 'filed', 'accepted', 'held', 'postponed', 'not_due'] as const;
export const EVENT_MODES = ['in_person', 'written', 'remote'] as const;
/** How a filing or a notice went: «Notifica UNEP» and «Altro» since the firm's workbook (T199); they have no receipts to follow. */
export const EVENT_CHANNELS = ['telematic', 'pec', 'unep', 'other'] as const;
export const RULE_DIRECTIONS = ['forward', 'backward'] as const;
export const RULE_UNITS = ['days', 'months', 'years'] as const;
export const HOLIDAY_POLICIES = ['extend', 'anticipate'] as const;
/** The firm's lists. The «persons» list is gone: the members are the list (spec 2026-12-03 §1). */
export const LISTS = ['courts', 'proceeding_types', 'rites', 'client_roles', 'hearing_modes'] as const;
export const SCOPES = ['firm', 'mine'] as const;
export const AREAS = ['judicial', 'out_of_court', 'enforcement', 'insolvency'] as const;
export const DIARY_KINDS = ['note', 'outcome'] as const;
export const MEMBER_ROLES = ['owner', 'associate', 'collaborator', 'trainee', 'staff'] as const;
export const MEMBER_STATES = ['active', 'invited', 'left'] as const;
export const VISIBILITIES = ['firm', 'group', 'own'] as const;
/**
 * An amount of time and fees (spec 2026-12-07): whole cents, at most one billion euro. Lower than the bound of Work's
 * other amounts (`cents`) on purpose: these are summed by the database, and a sum past what a number holds exactly
 * (2^53) is not a wrong figure but an error Prisma throws (P2023), which every page that totals them would answer as
 * a 500. Ninety-one rows at `cents`' bound reach it (measured through the routes); at this one it takes ninety
 * thousand. A total is a sum of rows: computed, never stored.
 */
export const MONEY_MAX = 100_000_000_000;
export const money = cents.max(MONEY_MAX, { message: "L'importo è troppo grande." });
/**
 * An hourly rate, in cents: at most ten million euro an hour, so that a day's minutes by the rate is still a whole
 * number a double holds exactly (`money.ts`, `timeValue`).
 */
export const hourlyRate = z.number().int({ message: 'Una tariffa è un numero intero di centesimi.' }).min(0, { message: 'La tariffa non può essere negativa.' }).max(1_000_000_000, { message: 'La tariffa è troppo grande.' });
export const ENTRY_KINDS = ['time', 'expense', 'fee'] as const;
/** An expense's kind for a document's lines (spec 2026-12-13 §2.2): advanced in the client's name, or taxable. */
export const EXPENSE_KINDS = ['exempt', 'taxable'] as const;
/** How a practice is billed (spec 2026-12-13 §2.3). */
export const BILLING_MODES = ['hourly', 'flat', 'per_act'] as const;
export const TAX_REGIMES = ['ordinary', 'flat_rate'] as const;
/** A percentage in basis points (1500 = 15%), from 0 to 100%. */
export const basisPoints = z.number().int({ message: 'Una percentuale è in centesimi di punto, un numero intero.' }).min(0, { message: 'La percentuale non può essere negativa.' }).max(10000, { message: 'La percentuale non supera il 100%.' });
export const ENTRY_BILLINGS = ['not_billable', 'to_bill', 'drafted', 'billed'] as const;
export const FEE_DOCUMENT_KINDS = ['proforma', 'invoice'] as const;
export const FEE_DOCUMENT_STATES = ['draft', 'issued', 'part_collected', 'collected', 'invoiced', 'cancelled'] as const;
export const SUBJECT_KINDS = ['person', 'organisation'] as const;
/** The parties' roles, each with its default side (spec 2026-12-03 §2.2). The tables' CHECKs hold the same sets. */
export const PARTY_ROLES = ['client', 'counterparty', 'counterparty_lawyer', 'co_counsel', 'domiciliary', 'judge', 'expert', 'third_party', 'trustee', 'other'] as const;
export const PARTY_SIDES = ['ours', 'theirs', 'neutral'] as const;
export const DEFAULT_SIDE: Record<(typeof PARTY_ROLES)[number], (typeof PARTY_SIDES)[number]> = {
  client: 'ours',
  counterparty: 'theirs',
  counterparty_lawyer: 'theirs',
  co_counsel: 'ours',
  domiciliary: 'ours',
  judge: 'neutral',
  expert: 'neutral',
  third_party: 'neutral',
  trustee: 'neutral',
  other: 'neutral',
};

export type Area = (typeof AREAS)[number];
export type ListName = (typeof LISTS)[number];

// --- Who a person is: a subject's and a member's ---------------------------------------------------------------

/** A box sent back empty clears its field: nothing but spaces is no value. */
export const blankIsNull = <T extends z.ZodType>(schema: T) => z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? null : value), schema.nullable());

/** A codice fiscale: 16 letters and digits (a person's, a sole trader's) or 11 digits (a company's). Its shape only. */
export const taxCode = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .refine((value) => /^(?:[A-Z0-9]{16}|[0-9]{11})$/.test(value), { message: 'Un codice fiscale ha 16 lettere e cifre, oppure 11 cifre.' });
export const vatNumber = z.string().trim().regex(/^[0-9]{11}$/, { message: 'Una partita IVA ha 11 cifre.' });
