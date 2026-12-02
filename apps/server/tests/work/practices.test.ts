import { describe, expect, it } from 'vitest';
import { app, authHeader, changesOf, computedEvent, lawyer, made, onLocalFile, prisma, request, handEvent, noLostDates } from './support';

noLostDates();

describe.skipIf(!onLocalFile)('practices (spec §2.2, §7.2)', () => {
  it('creates a practice with its dossier of kind lavoro, named after the code unless the lawyer says', async () => {
    const api = await lawyer();
    const res = await api.post('/practices', { client: 'Rossi S.r.l.', responsible: 'Avv. Bianchi' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ code: 'P-001', client: 'Rossi S.r.l.', status: 'active', version: 1, insolvencyProcedure: false, deletedAt: null });
    const dossier = await prisma.dossier.findUniqueOrThrow({ where: { id: res.body.dossierId } });
    expect(dossier).toMatchObject({ userId: api.user.id, kind: 'lavoro', name: 'P-001' });
    const named = await api.post('/practices', { name: 'Pratica Verdi' });
    expect((await prisma.dossier.findUniqueOrThrow({ where: { id: named.body.dossierId } })).name).toBe('Pratica Verdi');
  });

  it('ties a practice to a dossier of the same user, of kind lavoro, with no other practice', async () => {
    const api = await lawyer();
    const mine = await prisma.dossier.create({ data: { name: 'Mio', userId: api.user.id } });
    const res = await api.post('/practices', { dossierId: mine.id });
    expect(res.status).toBe(201);
    expect(res.body.dossierId).toBe(mine.id);
    expect((await api.post('/practices', { dossierId: mine.id })).status).toBe(409);
    const study = await prisma.dossier.create({ data: { name: 'Studio', userId: api.user.id, kind: 'studio' } });
    expect((await api.post('/practices', { dossierId: study.id })).status).toBe(400);
    const other = await lawyer('un-altro');
    const theirs = await prisma.dossier.create({ data: { name: 'Altrui', userId: other.user.id } });
    const refused = await api.post('/practices', { dossierId: theirs.id });
    expect(refused.status).toBe(404);
    expect(await prisma.workPractice.count()).toBe(1);
    expect((await api.post('/practices', { dossierId: mine.id, name: 'x' })).status).toBe(400);
  });

  it('reads, lists with filters, and updates under the version', async () => {
    const api = await lawyer();
    const a = await api.post('/practices', { client: 'Alfa', responsible: 'Bianchi' });
    const b = await api.post('/practices', { client: 'Beta', responsible: 'Verdi', collaborator: 'Bianchi', status: 'waiting' });
    expect((await api.get('/practices/P-001')).body.client).toBe('Alfa');
    expect((await api.get('/practices/P-009')).status).toBe(404);
    expect((await api.get('/practices')).body.practices.map((p: { code: string }) => p.code)).toEqual(['P-001', 'P-002']);
    expect((await api.get('/practices?status=waiting')).body.practices.map((p: { code: string }) => p.code)).toEqual(['P-002']);
    expect((await api.get('/practices?person=Bianchi')).body.practices).toHaveLength(2);
    expect((await api.get('/practices?text=Alf')).body.practices.map((p: { code: string }) => p.code)).toEqual(['P-001']);
    expect((await api.get('/practices?status=bogus')).status).toBe(400);

    const upd = await api.patch('/practices/P-001', { version: a.body.version, status: 'closed', outcome: 'Transatta', quoteAmountCents: 150000 });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ status: 'closed', outcome: 'Transatta', quoteAmountCents: 150000, version: 2 });
    expect(b.body.version).toBe(1);
    // A write naming an old version is a 409, and changes nothing.
    const stale = await api.patch('/practices/P-001', { version: 1, notes: 'x' });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('version_conflict');
    expect((await api.get('/practices/P-001')).body).toMatchObject({ notes: null, version: 2 });
    // The same values again change nothing and keep the version.
    expect((await api.patch('/practices/P-001', { version: 2, status: 'closed' })).body.version).toBe(2);
    expect((await api.patch('/practices/P-001', { version: 2, bogus: 1 })).status).toBe(400);
    expect((await api.patch('/practices/P-001', { status: 'closed' })).status).toBe(400);
  });

  it('logs a change row per field written, in the same transaction as the write', async () => {
    const api = await lawyer();
    const res = await api.post('/practices', { client: 'Alfa', notes: 'prima' });
    await api.patch('/practices/P-001', { version: res.body.version, notes: 'dopo', status: 'suspended' });
    const rows = await prisma.workChange.findMany({ where: { entity: 'practice', code: 'P-001' }, orderBy: { id: 'asc' } });
    const byField = Object.fromEntries(rows.map((row) => [`${row.field}:${row.before}`, row.after]));
    expect(byField['code:null']).toBe('P-001');
    expect(byField['client:null']).toBe('Alfa');
    expect(byField['notes:prima']).toBe('dopo');
    expect(byField['status:active']).toBe('suspended');
    expect(rows.every((row) => row.source === 'app' && row.author === null)).toBe(true);
    // A refused write (stale version) writes no log row.
    const before = await prisma.workChange.count();
    await api.patch('/practices/P-001', { version: 1, notes: 'no' });
    expect(await prisma.workChange.count()).toBe(before);
  });

  it('moves a practice to the trash with its proceedings, events and diary, and brings back exactly those', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const b = await api.post('/proceedings', { practice: 'P-001' });
    const e1 = await handEvent(api, 'P-001-A', '2027-03-10');
    const e2 = await handEvent(api, 'P-001-B', '2027-03-11');
    await api.post('/diary', { practice: 'P-001', text: 'Nota' });
    // E-0002 was trashed before the practice: it stays trashed when the practice comes back.
    expect((await api.del(`/events/${e2.code}?version=${e2.version}`)).status).toBe(200);
    const trashed = await api.del(`/practices/P-001?version=${practice.version}`);
    expect(trashed.status).toBe(200);
    expect(trashed.body.version).toBe(practice.version + 1);
    expect((await api.get('/practices/P-001')).status).toBe(404);
    expect((await api.get('/practices')).body.practices).toEqual([]);
    expect((await api.get('/practices?trashed=true')).body.practices.map((p: { code: string }) => p.code)).toEqual(['P-001']);
    expect((await api.get('/proceedings/P-001-A')).status).toBe(404);
    expect((await api.get(`/events/${e1.code}`)).status).toBe(404);
    expect((await api.get('/diary?practice=P-001')).status).toBe(404);
    expect((await api.post('/events', { proceeding: 'P-001-A', type: 'deadline', title: 'x', date: '2027-04-01' })).status).toBe(404);

    const restored = await api.post('/practices/P-001/restore', { version: trashed.body.version });
    expect(restored.status).toBe(200);
    expect(restored.body.deletedAt).toBeNull();
    expect((await api.get('/proceedings/P-001-A')).status).toBe(200);
    expect((await api.get('/proceedings/P-001-B')).status).toBe(200);
    expect((await api.get(`/events/${e1.code}`)).status).toBe(200);
    expect((await api.get(`/events/${e2.code}`)).status).toBe(404);
    expect((await api.get('/diary?practice=P-001')).body.entries).toHaveLength(1);
    expect(b.status).toBe(201);
    expect((await api.post('/practices/P-001/restore', { version: 1 })).status).toBe(404);
    expect((await changesOf('practice', 'P-001')).filter(([field]) => field === 'deletedAt').length).toBe(2);
    // The diary's entries are logged going and coming: one row each way.
    expect((await changesOf('diary', 'P-001')).filter(([field]) => field === 'deletedAt').length).toBe(2);
  });

  it('answers 409 to a delete or restore that names an old version', async () => {
    const api = await lawyer();
    const res = await api.post('/practices');
    expect((await api.del('/practices/P-001?version=7')).status).toBe(409);
    expect((await api.del('/practices/P-001')).status).toBe(400);
    const gone = await api.del(`/practices/P-001?version=${res.body.version}`);
    expect((await api.post('/practices/P-001/restore', { version: 99 })).status).toBe(409);
    expect((await api.post('/practices/P-001/restore', { version: gone.body.version })).status).toBe(200);
  });
});

describe.skipIf(!onLocalFile)('the trash of a dossier that has a practice (carried from the review of PR 1)', () => {
  const trashDossierRoute = (api: Awaited<ReturnType<typeof lawyer>>, id: string) => request(app).delete(`/api/dossiers/${id}`).set(authHeader(api.user));

  it('refuses with 409 and a clear message while the practice is alive, and deletes nothing', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    await handEvent(api, 'P-001-A', '2027-03-10');
    const refused = await trashDossierRoute(api, practice.dossierId);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('dossier_has_practice');
    expect(refused.body.detail).toContain('P-001');
    expect(refused.body.detail).toContain('elimina prima la pratica dal Lavoro');
    expect(await prisma.dossier.count({ where: { id: practice.dossierId } })).toBe(1);
    expect(await prisma.trashEntry.count()).toBe(0);
    expect(await prisma.workPractice.count()).toBe(1);
    expect(await prisma.workEvent.count()).toBe(1);
  });

  it('refuses with 409 while the practice is in the Work trash too, and deletes nothing', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const h = await handEvent(api, 'P-001-A', '2027-03-10');
    const c = await computedEvent(api, 'P-001-A', h.code, 'COST-CONV-70');
    await api.post('/diary', { practice: 'P-001', text: 'Nota' });
    expect((await api.del(`/practices/P-001?version=${practice.version}`)).status).toBe(200);
    const refused = await trashDossierRoute(api, practice.dossierId);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('dossier_has_practice_in_trash');
    expect(refused.body.detail).toContain('P-001');
    expect(refused.body.detail).toContain('cestino del Lavoro');
    expect(await prisma.dossier.count({ where: { id: practice.dossierId } })).toBe(1);
    expect(await prisma.trashEntry.count()).toBe(0);
    expect(await prisma.workPractice.count()).toBe(1);
    expect(await prisma.workProceeding.count()).toBe(1);
    expect(await prisma.workEvent.count()).toBe(2);
    expect(await prisma.workDiaryEntry.count()).toBe(1);
    // Restored, the practice is whole again, the computed date still there.
    const trashed = await prisma.workPractice.findFirstOrThrow();
    expect((await api.post('/practices/P-001/restore', { version: trashed.version })).status).toBe(200);
    expect((await api.get(`/events/${c.code}`)).body.computedDate).toBe('2026-12-30');
  });

  it('does not touch a dossier with no practice', async () => {
    const api = await lawyer();
    const dossier = await prisma.dossier.create({ data: { name: 'Libero', userId: api.user.id } });
    expect((await trashDossierRoute(api, dossier.id)).status).toBe(200);
  });
});
