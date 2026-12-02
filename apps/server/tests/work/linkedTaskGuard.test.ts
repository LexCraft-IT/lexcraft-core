import { afterEach, describe, expect, it } from 'vitest';
import { runLinkedTaskGuard, setLinkedTaskGuard } from '../../src/tasks/linkedTaskGuard';

/**
 * The seam the task routes reach a linked task's guard through (spec §2.8): a no-op until the desktop app's local mode fills
 * it. Pure, so the server job (online, nothing registers a guard) holds it too.
 */

afterEach(() => setLinkedTaskGuard(null));

describe('the linked task seam', () => {
  it('does nothing online, where nothing registers a guard', async () => {
    await expect(runLinkedTaskGuard({} as never, 'utente', 'compito', { dueDate: '2027-03-10' })).resolves.toBeUndefined();
    await expect(runLinkedTaskGuard({} as never, 'utente', 'compito', { dueDate: null })).resolves.toBeUndefined();
    await expect(runLinkedTaskGuard({} as never, 'utente', 'compito', { recurrence: 'FREQ=DAILY' })).resolves.toBeUndefined();
  });

  it('runs the guard the local mode registered, with what it needs, and lets its refusal through', async () => {
    const seen: unknown[] = [];
    setLinkedTaskGuard(async (_tx, userId, taskId, change) => {
      seen.push([userId, taskId, change]);
      throw new Error('refused');
    });
    await expect(runLinkedTaskGuard({} as never, 'utente', 'compito', { dueDate: '2027-03-10' })).rejects.toThrow('refused');
    expect(seen).toEqual([['utente', 'compito', { dueDate: '2027-03-10' }]]);
    setLinkedTaskGuard(null);
    await expect(runLinkedTaskGuard({} as never, 'utente', 'compito', { dueDate: '2027-03-10' })).resolves.toBeUndefined();
  });
});
