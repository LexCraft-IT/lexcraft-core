import { romeDay, startOfRomeDay } from '../lingo/studyDay';

/**
 * Rome's clock for the alerts (spec §6.3): a day and a time written in Rome, as an instant, and the end of a Rome day.
 * Pure. The planner's `startOfRomeDay` gives midnight; this adds the time of day without being wrong on the two days a
 * year the clocks change.
 */

const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Minutes since local midnight in Rome at an instant. */
export function romeMinutes(at: Date): number {
  const parts = timeFormat.formatToParts(at);
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? 'NaN');
  return pick('hour') * 60 + pick('minute');
}

/** The instant at which a Rome clock reads `time` ('HH:MM') on `day`. */
export function romeInstant(day: string, time: string): Date {
  const [hours, minutes] = time.split(':').map(Number);
  const target = hours * 60 + minutes;
  let at = startOfRomeDay(day).getTime() + target * 60_000;
  for (let pass = 0; pass < 2; pass += 1) {
    // The difference between what the clock reads and what was asked, wrapped to the nearest way round the clock.
    const diff = ((((target - romeMinutes(new Date(at))) + 720) % 1440) + 1440) % 1440 - 720;
    if (diff === 0) break;
    at += diff * 60_000;
  }
  return new Date(at);
}

/** The last millisecond of a Rome day. */
export const endOfRomeDay = (day: string): Date => new Date(startOfRomeDay(day, 1).getTime() - 1);

/**
 * The server's clock for the alerts. Every request reads it, and no request can set it: a client that could name «now» could
 * walk round the snooze limits (spec §6.3). Only a test replaces it (`setWorkClock`, never reachable from HTTP).
 */
let clock: (() => Date) | null = null;
export const workNow = (): Date => (clock ? clock() : new Date());
export function setWorkClock(next: (() => Date) | null): void {
  clock = next;
}

export { romeDay };
