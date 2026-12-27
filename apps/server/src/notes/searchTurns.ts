/**
 * How many searches of one person run together. Each holds a few texts in memory, which may be long: the count a
 * minute (`perUserLimit`) does not stop them from starting all at once. Two run, a few wait their turn, the rest are
 * refused. In this process's memory, as the texts are.
 */
export const RUNNING = 2;
export const WAITING = 6;

interface Turns { running: number; waiting: Array<() => void> }
const turns = new Map<string, Turns>();

/** Runs `search` in the person's turn; null, without running it, when too many wait already. */
export async function inTurn<T>(userId: string, search: () => Promise<T>): Promise<T | null> {
  const mine = turns.get(userId) ?? { running: 0, waiting: [] };
  turns.set(userId, mine);
  if (mine.running >= RUNNING) {
    if (mine.waiting.length >= WAITING) return null;
    // Who ends hands its place over: `running` does not change between the two.
    await new Promise<void>((resolve) => mine.waiting.push(resolve));
  } else mine.running += 1;
  try {
    return await search();
  } finally {
    const next = mine.waiting.shift();
    if (next) next();
    else {
      mine.running -= 1;
      if (mine.running === 0) turns.delete(userId);
    }
  }
}
