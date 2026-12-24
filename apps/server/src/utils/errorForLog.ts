import { describeUnexpectedError } from '../middleware/errorHandler';

/**
 * What a log line says of an error caught where it happened: its kind, its code and, when the error carries one, the
 * HTTP status that caused it, on one line. Never the error itself nor its message. Printed whole, a Prisma error can quote the query's
 * arguments, a Redis one lists its command's (the limiters' keys hold the caller's address), and one of MERL-T's
 * quotes the first characters of its answer. `tests/unit/errorForLog.test.ts` refuses a log call that does it.
 */
export function errorForLog(err: unknown): string {
  const [line] = describeUnexpectedError(err).replace(' (stack omitted)', '').split('\n');
  const status = err instanceof Error ? (err as { status?: unknown }).status : undefined;
  return typeof status === 'number' ? `${line}, status ${status}` : line;
}
