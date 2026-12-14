import { beforeEach, describe, expect, it } from 'vitest';
import { request, app, prisma, createTestUser, authHeader, type TestUser } from './helpers';
import { PRACTICES_IN_APP } from '../src/middleware/delegated';

/**
 * G-800 (the owner, 14 December 2026: «Sì, anche nel server»): online, a practice (a dossier of kind `lavoro`) never
 * reaches the browser, in any form. The user's own session sees study dossiers only; a practice, its entries, its
 * tasks, its acts and its trash entries are answered as things that are not there (`middleware/practiceGate.ts`).
 * Nothing is deleted: the rows stay in the database, unread. The desktop app's local mode is not filtered.
 */
const NAME = 'Rossi c. Bianchi';
const day = 24 * 60 * 60 * 1000;

describe('the practices stay in the app: the web session (G-800)', () => {
  let alice: TestUser;
  let practiceId: string;
  let studyId: string;

  beforeEach(async () => {
    alice = await createTestUser('practices-online-alice');
    practiceId = (await prisma.dossier.create({ data: { name: NAME, userId: alice.id, kind: 'lavoro' } })).id;
    studyId = (await prisma.dossier.create({ data: { name: 'GDPR', userId: alice.id, kind: 'studio' } })).id;
  });

  it('lists the study dossiers only, and says nothing of the practice', async () => {
    const listed = await request(app).get('/api/dossiers').set(authHeader(alice));
    expect(listed.status).toBe(200);
    expect(listed.body.map((d: { id: string }) => d.id)).toEqual([studyId]);
    expect(JSON.stringify(listed.body)).not.toContain(NAME);
  });

  it('makes a study dossier when the body names no kind, and refuses a practice', async () => {
    const plain = await request(app).post('/api/dossiers').set(authHeader(alice)).send({ name: 'Tema' });
    expect(plain.status).toBe(201);
    expect(plain.body.kind).toBe('studio');
    const refused = await request(app).post('/api/dossiers').set(authHeader(alice)).send({ name: 'Pratica', kind: 'lavoro' });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ detail: PRACTICES_IN_APP, error: 'practice_in_app' });
    const turned = await request(app).put(`/api/dossiers/${studyId}`).set(authHeader(alice)).send({ kind: 'lavoro' });
    expect(turned.status).toBe(403);
    expect((await request(app).post('/api/Dossiers').set(authHeader(alice)).send({ name: 'Pratica', kind: 'lavoro' })).status).toBe(403);
    expect((await request(app).put(`/api/DOSSIERS/${studyId}`).set(authHeader(alice)).send({ kind: 'lavoro' })).status).toBe(403);
    expect(await prisma.dossier.count({ where: { userId: alice.id, kind: 'lavoro' } })).toBe(1);
    expect((await prisma.dossier.findUnique({ where: { id: studyId } }))?.kind).toBe('studio');
  });

  it('answers a practice as not found on every dossier route, and changes nothing in it', async () => {
    const item = await prisma.dossierItem.create({ data: { dossierId: practiceId, itemType: 'note', title: 'Il cliente dice', content: {}, position: 0 } });
    // On, the proposals' route answers a dossier of one's own: the 404 below is the gate's.
    await prisma.appSwitch.upsert({ where: { key: 'assistant_passages' }, create: { key: 'assistant_passages', enabled: true }, update: { enabled: true } });
    const own = await prisma.dossierItem.create({ data: { dossierId: studyId, itemType: 'note', title: 'Appunto', content: {}, position: 0 } });
    expect((await request(app).get(`/api/dossiers/${studyId}/items/${own.id}/proposals`).set(authHeader(alice))).status).toBe(200);
    const base = `/api/dossiers/${practiceId}`;
    const answers = [
      await request(app).get(base).set(authHeader(alice)),
      await request(app).put(base).set(authHeader(alice)).send({ name: 'x' }),
      await request(app).delete(base).set(authHeader(alice)),
      await request(app).post(`${base}/items`).set(authHeader(alice)).send({ itemType: 'note', title: 'x', content: {} }),
      await request(app).post(`${base}/notes`).set(authHeader(alice)).send({ text: 'x' }),
      await request(app).get(`${base}/snapshots`).set(authHeader(alice)),
      await request(app).post(`${base}/trash-items`).set(authHeader(alice)).send({ itemIds: [item.id] }),
      await request(app).delete(`${base}/items/${item.id}`).set(authHeader(alice)),
      // Served by routers mounted after the dossiers' one, which the gate passes first (`app.ts`).
      await request(app).get(`${base}/items/${item.id}/proposals`).set(authHeader(alice)),
      await request(app).get(`${base}/items/${item.id}/text`).set(authHeader(alice)),
      // Any spelling Express routes: a letter escaped, the path in capitals.
      await request(app).get(`/api/dossiers/%${practiceId.charCodeAt(0).toString(16)}${practiceId.slice(1)}`).set(authHeader(alice)),
      await request(app).get(`/api/Dossiers/${practiceId}`).set(authHeader(alice)),
      await request(app).get(`/api/DOSSIERS/${practiceId}/snapshots`).set(authHeader(alice)),
      await request(app).post(`/api/Dossiers/${practiceId}/items/${item.id}/move`).set(authHeader(alice)).send({ targetDossierId: studyId }),
    ];
    expect(answers.map((a) => a.status)).toEqual(answers.map(() => 404));
    expect(answers.every((a) => !JSON.stringify(a.body).includes(NAME))).toBe(true);
    const practice = await prisma.dossier.findUnique({ where: { id: practiceId }, include: { items: true } });
    expect(practice).toMatchObject({ name: NAME, kind: 'lavoro' });
    expect(practice?.items.map((i) => i.id)).toEqual([item.id]);
  });

  it('moves nothing into or out of a practice', async () => {
    const own = await prisma.dossierItem.create({ data: { dossierId: studyId, itemType: 'note', title: 'Appunto', content: {}, position: 0 } });
    const into = await request(app).post(`/api/dossiers/${studyId}/items/${own.id}/move`).set(authHeader(alice)).send({ targetDossierId: practiceId });
    expect(into.status).toBe(404);
    expect((await prisma.dossierItem.findUnique({ where: { id: own.id } }))?.dossierId).toBe(studyId);
  });

  it('publishes no practice in the Forum', async () => {
    const content = { dossiers: [{ title: 'Pubblico', description: '', tags: [], items: [] }], quickNorms: [], annotations: [], highlights: [] };
    const published = await request(app).post('/api/shared-environments').set(authHeader(alice))
      .send({ title: 'Pubblico', description: 'x', tags: [], category: 'civil', sourceDossierId: practiceId, content });
    expect(published.status).toBe(404);
  });

  it('keeps the tasks of a practice on the server, in every view and by id', async () => {
    const hidden = await prisma.task.create({ data: { userId: alice.id, title: 'Chiamare Rossi', dossierId: practiceId, plannedDate: new Date() } });
    const shown = await prisma.task.create({ data: { userId: alice.id, title: 'Ripassare', dossierId: studyId, plannedDate: new Date() } });
    const inbox = await prisma.task.create({ data: { userId: alice.id, title: 'Comprare carta', plannedDate: new Date() } });
    const today = await request(app).get('/api/tasks?view=today').set(authHeader(alice));
    expect(today.status).toBe(200);
    expect(today.body.tasks.map((t: { id: string }) => t.id).sort()).toEqual([shown.id, inbox.id].sort());
    expect((await request(app).get(`/api/tasks?view=dossier&dossierId=${practiceId}`).set(authHeader(alice))).status).toBe(404);
    expect((await request(app).get(`/api/tasks/${hidden.id}`).set(authHeader(alice))).status).toBe(404);
    expect((await request(app).put(`/api/tasks/${hidden.id}`).set(authHeader(alice)).send({ title: 'x' })).status).toBe(404);
    expect((await request(app).post(`/api/tasks/${hidden.id}/complete`).set(authHeader(alice)).send({})).status).toBe(404);
    expect((await request(app).delete(`/api/tasks/${hidden.id}`).set(authHeader(alice))).status).toBe(404);
    expect((await request(app).post('/api/tasks/reorder').set(authHeader(alice)).send({ taskIds: [hidden.id] })).status).toBe(404);
    // Mixed with a task of another list, still not found: the one-list rule says nothing of it.
    expect((await request(app).post('/api/tasks/reorder').set(authHeader(alice)).send({ taskIds: [hidden.id, inbox.id] })).status).toBe(404);
    const filed = await request(app).post('/api/tasks').set(authHeader(alice)).send({ title: 'Nuovo', dossierId: practiceId });
    expect(filed.status).toBe(404);
    const moved = await request(app).put(`/api/tasks/${shown.id}`).set(authHeader(alice)).send({ dossierId: practiceId });
    expect(moved.status).toBe(404);
    expect(await prisma.task.findUnique({ where: { id: hidden.id } })).toMatchObject({ title: 'Chiamare Rossi', deletedAt: null, completedAt: null });
  });

  it('keeps the acts of a practice on the server', async () => {
    const hidden = await prisma.atto.create({ data: { userId: alice.id, titolo: 'Citazione Rossi', dossierId: practiceId } });
    const shown = await prisma.atto.create({ data: { userId: alice.id, titolo: 'Esercitazione', dossierId: studyId } });
    const loose = await prisma.atto.create({ data: { userId: alice.id, titolo: 'Bozza libera' } });
    const listed = await request(app).get('/api/atti').set(authHeader(alice));
    expect(listed.body.atti.map((a: { id: string }) => a.id).sort()).toEqual([shown.id, loose.id].sort());
    expect((await request(app).get(`/api/atti?dossierId=${practiceId}`).set(authHeader(alice))).status).toBe(404);
    expect((await request(app).get(`/api/atti/${hidden.id}`).set(authHeader(alice))).status).toBe(404);
    expect((await request(app).put(`/api/atti/${hidden.id}`).set(authHeader(alice)).send({ titolo: 'x' })).status).toBe(404);
    expect((await request(app).delete(`/api/atti/${hidden.id}`).set(authHeader(alice))).status).toBe(404);
    expect((await request(app).post('/api/atti').set(authHeader(alice)).send({ titolo: 'Nuovo', dossierId: practiceId })).status).toBe(404);
    expect((await request(app).put(`/api/atti/${loose.id}`).set(authHeader(alice)).send({ dossierId: practiceId })).status).toBe(404);
    expect(await prisma.atto.findUnique({ where: { id: hidden.id } })).toMatchObject({ titolo: 'Citazione Rossi' });
  });

  it('keeps the trash of a practice on the server: no title listed, nothing restored or emptied', async () => {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * day);
    // A practice trashed whole (on the web before G-800, or by a dossier stored before kinds), and entries taken from one.
    const whole = await prisma.trashEntry.create({ data: {
      userId: alice.id, kind: 'DOSSIER', dossierId: 'gone-practice', label: NAME, summary: { itemCount: 0 },
      payload: { dossier: { id: 'gone-practice', kind: 'lavoro', name: NAME } }, expiresAt,
    } });
    const old = await prisma.trashEntry.create({ data: {
      userId: alice.id, kind: 'DOSSIER', dossierId: 'gone-old', label: 'Senza tipo', summary: { itemCount: 0 },
      payload: { dossier: { id: 'gone-old', name: 'Senza tipo' } }, expiresAt,
    } });
    const items = await prisma.trashEntry.create({ data: {
      userId: alice.id, kind: 'DOSSIER_ITEMS', dossierId: practiceId, label: NAME, summary: { itemCount: 1, items: [{ title: 'Il cliente dice' }] },
      payload: { items: [] }, expiresAt,
    } });
    // A study dossier's entries, and a study dossier trashed whole, through the routes.
    const note = await prisma.dossierItem.create({ data: { dossierId: studyId, itemType: 'note', title: 'Appunto', content: {}, position: 0 } });
    const studyItems = await request(app).post(`/api/dossiers/${studyId}/trash-items`).set(authHeader(alice)).send({ itemIds: [note.id] });
    expect(studyItems.status).toBe(200);
    const other = await prisma.dossier.create({ data: { name: 'Contratti', userId: alice.id, kind: 'studio' } });
    const studyWhole = await request(app).delete(`/api/dossiers/${other.id}`).set(authHeader(alice));
    expect(studyWhole.status).toBe(200);

    const listed = await request(app).get('/api/trash').set(authHeader(alice));
    expect(listed.status).toBe(200);
    expect(listed.body.map((e: { id: string }) => e.id).sort()).toEqual([studyItems.body.trashId, studyWhole.body.trashId].sort());
    expect(JSON.stringify(listed.body)).not.toContain(NAME);
    for (const entry of [whole, old, items]) {
      expect((await request(app).post(`/api/trash/${entry.id}/restore`).set(authHeader(alice)).send({})).status).toBe(404);
      expect((await request(app).delete(`/api/trash/${entry.id}`).set(authHeader(alice))).status).toBe(404);
    }
    expect(await prisma.trashEntry.count({ where: { id: { in: [whole.id, old.id, items.id] } } })).toBe(3);
    // Nor restored into a practice.
    const into = await request(app).post(`/api/trash/${studyItems.body.trashId}/restore`).set(authHeader(alice)).send({ targetDossierId: practiceId });
    expect(into.status).toBe(404);
    const back = await request(app).post(`/api/trash/${studyWhole.body.trashId}/restore`).set(authHeader(alice)).send({});
    expect(back.status).toBe(200);
  });
});
