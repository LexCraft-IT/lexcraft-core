/**
 * Lists of ids, a piece at a time. Prisma gives SQLite 999 bound values a statement. It splits a plain `findMany` or
 * `updateMany` whose `where` holds a long `in` by itself, and a `createMany`; it does **not** split one that is also
 * ordered or limited, a `count`, a `notIn`, nor the list of a nested relation's load: those fail outright past 999
 * values (P2029), measured. A firm's register passes a thousand live events within a year or two, so a list of ids
 * that grows with the register is named in pieces of this size and put together here.
 */
export const CHUNK = 200;

export function chunks<T>(list: readonly T[], size: number = CHUNK): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < list.length; at += size) out.push(list.slice(at, at + size));
  return out;
}
