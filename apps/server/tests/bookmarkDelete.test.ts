import { describe, expect, it } from 'vitest';
import { app, authHeader, createTestUser, prisma, request, type TestUser } from './helpers';

/**
 * A bookmark is a shortcut to an article: deleting it, alone or with others, or deleting its folder, never deletes
 * the notes and highlights linked to it. They stay, with no bookmark, and are still read on the article.
 */
async function bookmarkWithMarks(user: TestUser, article: number) {
  const normaKey = `codice-civile--art-${article}`;
  const post = (path: string, body: object) => request(app).post(path).set(authHeader(user)).send(body);
  const bookmark = await post('/api/bookmarks', { normaKey, normaData: { tipo_atto: 'codice civile', numero_articolo: String(article) } });
  expect(bookmark.status).toBe(201);
  const bookmarkId = bookmark.body.id as string;
  const note = await post('/api/annotations', { normaKey, content: 'nota', bookmarkId });
  const highlight = await post('/api/highlights', { normaKey, text: 'testo', startOffset: 0, endOffset: 5, color: 'yellow', note: 'a margine', bookmarkId });
  expect([note.status, highlight.status]).toEqual([201, 201]);
  // Linked for real, or the test below would prove nothing.
  expect([note.body.bookmarkId, highlight.body.bookmarkId]).toEqual([bookmarkId, bookmarkId]);
  return { normaKey, bookmarkId, noteId: note.body.id as string, highlightId: highlight.body.id as string };
}

async function expectMarksKept(user: TestUser, marks: Awaited<ReturnType<typeof bookmarkWithMarks>>, bookmarkId: string | null = null) {
  const notes = await request(app).get('/api/annotations').query({ normaKey: marks.normaKey }).set(authHeader(user));
  const highlights = await request(app).get('/api/highlights').query({ normaKey: marks.normaKey }).set(authHeader(user));
  expect(notes.body).toEqual([expect.objectContaining({ id: marks.noteId, content: 'nota', bookmarkId })]);
  expect(highlights.body).toEqual([expect.objectContaining({ id: marks.highlightId, text: 'testo', startOffset: 0, endOffset: 5, note: 'a margine', bookmarkId })]);
}

describe('deleting bookmarks keeps the notes and highlights', () => {
  it('one bookmark', async () => {
    const user = await createTestUser('bookmark-delete');
    const marks = await bookmarkWithMarks(user, 1);
    expect((await request(app).delete(`/api/bookmarks/${marks.bookmarkId}`).set(authHeader(user))).status).toBe(204);
    expect(await prisma.bookmark.count({ where: { userId: user.id } })).toBe(0);
    await expectMarksKept(user, marks);
  });

  it('several at once: every unlinked row stands beside the others', async () => {
    const user = await createTestUser('bookmark-bulk');
    const marks = [await bookmarkWithMarks(user, 1), await bookmarkWithMarks(user, 2)];
    const deleted = await request(app).post('/api/bookmarks/bulk/delete').set(authHeader(user))
      .send({ bookmarkIds: marks.map((m) => m.bookmarkId) });
    expect(deleted.body).toEqual({ deleted_count: 2 });
    expect(await prisma.bookmark.count({ where: { userId: user.id } })).toBe(0);
    for (const one of marks) await expectMarksKept(user, one);
  });

  it('a folder with a subfolder: the folders go, the bookmark stays without a folder, with its marks', async () => {
    const user = await createTestUser('bookmark-folder');
    const parent = await request(app).post('/api/folders').set(authHeader(user)).send({ name: 'Sopra' });
    const child = await request(app).post('/api/folders').set(authHeader(user)).send({ name: 'Sotto', parent_id: parent.body.id });
    expect(child.status).toBe(201);
    const marks = await bookmarkWithMarks(user, 1);
    const moved = await request(app).patch(`/api/bookmarks/${marks.bookmarkId}/move`).set(authHeader(user)).send({ folderId: child.body.id });
    expect(moved.body.folderId).toBe(child.body.id);
    expect((await request(app).delete(`/api/folders/${parent.body.id}`).set(authHeader(user))).status).toBe(204);
    expect(await prisma.folder.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.bookmark.findUnique({ where: { id: marks.bookmarkId } })).toMatchObject({ folderId: null });
    await expectMarksKept(user, marks, marks.bookmarkId);
  });
});
