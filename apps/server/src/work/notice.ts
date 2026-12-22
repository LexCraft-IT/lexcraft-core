import type { AlertKind } from './alerts';

/**
 * The sidecar's notice (spec §6.3): the text of a system notification and the stdout line that carries it to the shell.
 * The text names no client, no counterparty and no event: it counts alerts by kind, in Italian («2 scadenze oggi, 1 udienza
 * domani»). What is behind it opens in the app. Pure, and the one place the text is made, so one test can hold it to that.
 */

/** What the notice needs of an alert: its kind, the event's type and how many days are left. Nothing that names anyone. */
export type NoticeItem = { kind: AlertKind; eventType: string; daysLeft: number | null };

type Noun = { one: string; many: string; feminine: boolean };
const NOUNS: Record<string, Noun> = {
  deadline: { one: 'scadenza', many: 'scadenze', feminine: true },
  hearing: { one: 'udienza', many: 'udienze', feminine: true },
  check: { one: 'monitoraggio', many: 'monitoraggi', feminine: false },
};
const EVENT: Noun = { one: 'evento', many: 'eventi', feminine: false };
const nounOf = (eventType: string): Noun => NOUNS[eventType] ?? EVENT;
const ORDER = ['deadline', 'hearing', 'check'];
const orderOf = (eventType: string): number => (ORDER.includes(eventType) ? ORDER.indexOf(eventType) : ORDER.length);

const count = (n: number, noun: Noun): string => `${n} ${n === 1 ? noun.one : noun.many}`;

/** The items that fall in each bucket, by event type. */
function byType(items: readonly NoticeItem[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.eventType, (counts.get(item.eventType) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => orderOf(a[0]) - orderOf(b[0]));
}

/**
 * The notification's text for the alerts that are new: ordered by what is already wrong first, then by when it falls.
 * An empty list gives an empty text (no notification).
 */
export function noticeText(items: readonly NoticeItem[]): string {
  const of = (kinds: readonly AlertKind[]) => items.filter((item) => kinds.includes(item.kind));
  const parts: string[] = [];

  for (const [type, n] of byType(of(['overdue']))) {
    const noun = nounOf(type);
    parts.push(`${count(n, noun)} ${noun.feminine ? (n === 1 ? 'scaduta' : 'scadute') : n === 1 ? 'scaduto' : 'scaduti'}`);
  }
  for (const [type, n] of byType(of(['hearing_without_outcome', 'held_without_outcome']))) parts.push(`${count(n, nounOf(type))} senza esito`);

  const due = of(['due']);
  const when: Array<[string, (item: NoticeItem) => boolean]> = [
    ['oggi', (item) => item.daysLeft === 0],
    ['domani', (item) => item.daysLeft === 1],
    ['nei prossimi giorni', (item) => item.daysLeft !== 0 && item.daysLeft !== 1],
  ];
  for (const [label, inBucket] of when) for (const [type, n] of byType(due.filter(inBucket))) parts.push(`${count(n, nounOf(type))} ${label}`);

  const rechecks = of(['recheck']).length;
  if (rechecks > 0) parts.push(`${count(rechecks, NOUNS.check)} da ricontrollare`);
  const noDate = of(['no_date']).length;
  if (noDate > 0) parts.push(`${count(noDate, EVENT)} senza data`);
  const missing = of(['receipt_missing']).length;
  if (missing > 0) parts.push(`${missing} ${missing === 1 ? 'deposito' : 'depositi'} senza accettazione`);
  const toArchive = of(['receipt_to_archive']).length;
  if (toArchive > 0) parts.push(`${toArchive} ${toArchive === 1 ? 'ricevuta' : 'ricevute'} da archiviare`);
  const anomalies = of(['receipt_anomaly']).length;
  if (anomalies > 0) parts.push(`${anomalies} ${anomalies === 1 ? 'anomalia' : 'anomalie'} nelle ricevute`);

  return parts.join(', ');
}

/** What the notice keeps of each alert: the kind, the event's type and the days left, and nothing else. */
export const noticeItems = (alerts: ReadonlyArray<{ kind: AlertKind; daysLeft: number | null; event: { type: string } }>): NoticeItem[] =>
  alerts.map((alert) => ({ kind: alert.kind, eventType: alert.event.type, daysLeft: alert.daysLeft }));

/** The prefix of the line the shell reads on the sidecar's stdout (documented in `src/local/main.ts`). */
export const NOTIFY_PREFIX = 'LEXCRAFT_NOTIFY';

/** One line for the shell: `LEXCRAFT_NOTIFY count=<n> text=<base64 of the UTF-8 text>`, newline included. */
export function noticeLine(alerts: number, text: string): string {
  return `${NOTIFY_PREFIX} count=${alerts} text=${Buffer.from(text, 'utf8').toString('base64')}\n`;
}
