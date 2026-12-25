/**
 * The reader's own notes and highlights, newest first, all of them or those that hold the words asked (G-877): the
 * search menu's group «Le tue note» and the Cronologia's list. Always one person's rows (`userId` in every query),
 * never an assistant's marks (`createdByClientId: null`, as `GET /highlights`).
 *
 * The words are compared here and not in SQL: Postgres and the desktop app's SQLite fold accents differently, or not at
 * all. The reading is bounded: `TEXTS` rows' text in memory at a time, and a request stops after `MAX_ROWS` rows or
 * `MAX_CHARS` characters, handing back where it stopped, so a page may hold fewer rows than asked and still have a next.
 */
import { setImmediate as othersTurn } from 'node:timers/promises';
import { prisma } from '../lib/prisma';
import { ReadText, type Snippet } from './matchWords';

const IDS = 400;
const TEXTS = 5;
const MAX_ROWS = 2_000;
const MAX_CHARS = 1_000_000;
/** After this many characters read in one go the other requests have their turn. */
const TURN = 100_000;

type Kind = 'note' | 'highlight';

/** The last row a page read: the next one begins after it. */
export interface Position { at: Date; kind: Kind; id: string }

export interface OwnNote {
  kind: Kind;
  id: string;
  normaKey: string;
  createdAt: Date;
  /** A highlight's colour; null for a note. */
  color: string | null;
  /** The note, or the words highlighted. */
  text: Snippet;
  /** The words a note is written on; null for a note on the whole text, and for a highlight. */
  passage: Snippet | null;
}

/** The end of the year 9999: past it SQLite's dates, which are text, no longer sort. */
const LAST_INSTANT = 253_402_300_799_999;
const CURSOR = /^(\d{1,15})\.(note|highlight)\.([0-9a-zA-Z-]{1,64})$/;

export const writeCursor = ({ at, kind, id }: Position): string => `${at.getTime()}.${kind}.${id}`;

export function readCursor(value: string): Position | null {
  const match = CURSOR.exec(value);
  if (!match) return null;
  const at = Number(match[1]);
  return at > LAST_INSTANT ? null : { at: new Date(at), kind: match[2] as Kind, id: match[3] };
}

/** The rows of one table after `from`. At the same instant the notes come first, then the highlights, each by id. */
function after(from: Position | null, kind: Kind) {
  if (!from) return {};
  const sameInstant = kind === from.kind ? [{ createdAt: from.at, id: { lt: from.id } }]
    : kind === 'highlight' ? [{ createdAt: from.at }] : [];
  return { OR: [{ createdAt: { lt: from.at } }, ...sameInstant] };
}

async function nextRows(userId: string, from: Position | null): Promise<{ rows: Position[]; last: boolean }> {
  const page = { select: { id: true, createdAt: true }, orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }], take: IDS };
  const [notes, highlights] = await Promise.all([
    prisma.annotation.findMany({ where: { userId, ...after(from, 'note') }, ...page }),
    prisma.highlight.findMany({ where: { userId, createdByClientId: null, ...after(from, 'highlight') }, ...page }),
  ]);
  const rows: Position[] = [
    ...notes.map((row) => ({ at: row.createdAt, kind: 'note' as const, id: row.id })),
    ...highlights.map((row) => ({ at: row.createdAt, kind: 'highlight' as const, id: row.id })),
    // A stable sort: at the same instant the notes stay first, each table in its own order.
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  // Past the first `IDS` the other table may hold rows not read yet.
  return { rows: rows.slice(0, IDS), last: rows.length < IDS };
}

interface Row { normaKey: string; color: string | null; text: string; passage: string | null }

async function readTexts(userId: string, rows: readonly Position[]): Promise<Map<string, Row>> {
  const ids = (kind: Kind) => rows.filter((row) => row.kind === kind).map((row) => row.id);
  const [notes, highlights] = await Promise.all([
    prisma.annotation.findMany({
      where: { userId, id: { in: ids('note') } },
      select: { id: true, normaKey: true, content: true, textContext: true, position: true },
    }),
    prisma.highlight.findMany({
      where: { userId, createdByClientId: null, id: { in: ids('highlight') } },
      select: { id: true, normaKey: true, text: true, color: true },
    }),
  ]);
  return new Map<string, Row>([
    // The web draws a note on a passage only with both the words and their place.
    ...notes.map((n): [string, Row] => [`note.${n.id}`, {
      normaKey: n.normaKey, color: null, text: n.content, passage: n.position === null ? null : n.textContext || null,
    }]),
    ...highlights.map((h): [string, Row] => [`highlight.${h.id}`, { normaKey: h.normaKey, color: h.color, text: h.text, passage: null }]),
  ]);
}

function match(row: Row, query: readonly string[]): Pick<OwnNote, 'text' | 'passage'> | null {
  const text = new ReadText(row.text);
  const passage = row.passage === null ? null : new ReadText(row.passage);
  const found = text.holds(query);
  const missing = query.filter((word) => !found.has(word));
  if (missing.length > 0) {
    // A word may be in the note and another in the passage it is written on.
    const there = passage?.holds(missing);
    if (!there || missing.some((word) => !there.has(word))) return null;
  }
  return { text: text.snippet(query), passage: passage?.snippet(query) ?? null };
}

export async function searchOwnNotes(
  userId: string,
  { query, limit, from, gone = () => false }: { query: readonly string[]; limit: number; from: Position | null; /** Nobody waits for the answer any more. */ gone?: () => boolean },
): Promise<{ items: OwnNote[]; next: string | null }> {
  const items: OwnNote[] = [];
  let position = from;
  let readRows = 0;
  let readChars = 0;
  let sinceTurn = 0;
  for (;;) {
    const { rows, last } = await nextRows(userId, position);
    for (let at = 0; at < rows.length; at += TEXTS) {
      if (gone()) return { items, next: null };
      const batch = rows.slice(at, at + TEXTS);
      const texts = await readTexts(userId, batch);
      for (const [i, row] of batch.entries()) {
        position = row;
        readRows += 1;
        const read = texts.get(`${row.kind}.${row.id}`);
        // Removed meanwhile.
        if (!read) continue;
        const length = read.text.length + (read.passage?.length ?? 0);
        readChars += length;
        sinceTurn += length;
        if (sinceTurn >= TURN) {
          sinceTurn = 0;
          await othersTurn();
        }
        const hit = match(read, query);
        if (hit) items.push({ kind: row.kind, id: row.id, normaKey: read.normaKey, createdAt: row.at, color: read.color, ...hit });
        const end = last && at + i === rows.length - 1;
        if (!end && (items.length === limit || readRows >= MAX_ROWS || readChars >= MAX_CHARS)) return { items, next: writeCursor(row) };
      }
    }
    if (last) return { items, next: null };
  }
}
