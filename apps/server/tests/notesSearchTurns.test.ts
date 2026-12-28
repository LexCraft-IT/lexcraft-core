import { describe, expect, it } from 'vitest';
import { RUNNING, WAITING, inTurn } from '../src/notes/searchTurns';

describe('inTurn', () => {
  it('runs a few, keeps a few waiting, refuses the rest, and gives every turn back, a failed one too', async () => {
    const ends: Array<() => void> = [];
    const search = () => new Promise<string>((resolve, reject) => {
      const n = ends.length;
      ends.push(() => (n === 0 ? reject(new Error('failed')) : resolve('done')));
    });
    const asked = Array.from({ length: RUNNING + WAITING + 3 }, () => inTurn('u', search).catch(() => 'failed'));
    await expect(Promise.all(asked.slice(-3))).resolves.toEqual([null, null, null]);
    expect(ends).toHaveLength(RUNNING);
    await expect(inTurn('other', async () => 'free')).resolves.toBe('free');
    for (let i = 0; i < RUNNING + WAITING; i += 1) {
      ends[i]();
      await asked[i];
      await Promise.resolve();
      expect(ends.length).toBe(Math.min(RUNNING + i + 1, RUNNING + WAITING));
    }
    await expect(inTurn('u', async () => 'again')).resolves.toBe('again');
  });
});
