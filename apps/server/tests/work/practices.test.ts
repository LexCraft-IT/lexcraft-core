import { describe, expect, it } from 'vitest';
import { addMember, addParty, addSubject, app, authHeader, changesOf, computedEvent, handEvent, lawyer, made, noLostDates, onLocalFile, prisma, ref, request, selfMember } from './support';

noLostDates();

describe.skipIf(!onLocalFile)('practices (spec §2.2, §7.2)', () => {
  it('creates a practice with its dossier of kind lavoro, named after the code unless the lawyer says', async () => {
    const api = await lawyer();
    const self = await selfMember(api);
    const res = await api.post('/practices', { responsibleMemberId: self });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ code: 'P-001', parties: { client: null, counterparty: null }, status: 'active', version: 1, insolvencyProcedure: false, deletedAt: null });
    // Who answers for it is a member; its visibility is the firm's unless said otherwise.
    expect(res.body).toMatchObject({ responsible: ref(self, 'avvocato'), collaborator: null, visibility: 'firm', group: null });
    const dossier = await prisma.dossier.findUniqueOrThrow({ where: { id: res.body.dossierId } });
    expect(dossier).toMatchObject({ userId: api.user.id, kind: 'lavoro', name: 'P-001' });
    const named = await api.post('/practices', { name: 'Pratica Verdi' });
    expect((await prisma.dossier.findUniqueOrThrow({ where: { id: named.body.dossierId } })).name).toBe('Pratica Verdi');
    // The answers say the practice's name, its dossier's: an AI application that wrote it reads it back (T161).
    expect(res.body.name).toBe('P-001');
    expect(named.body.name).toBe('Pratica Verdi');
    expect((await api.get(`/practices/${named.body.code}`)).body.name).toBe('Pratica Verdi');
    expect((await api.get('/practices')).body.practices.map((p: { code: string; name: string }) => [p.code, p.name])).toEqual([['P-001', 'P-001'], [named.body.code, 'Pratica Verdi']]);
    expect((await api.get(`/views/practice/${named.body.code}`)).body.practice.name).toBe('Pratica Verdi');
  });

  it('names its first client and its first counterparty from its parties, and takes none of the names once written as text', async () => {
    const api = await lawyer();
    const made = await api.post('/practices');
    // The four texts the first stage wrote on a practice are parties now: a body that carries one is refused whole.
    for (const field of ['client', 'counterparty', 'counterpartyLawyer', 'counterpartyLawyerPec']) {
      expect((await api.post('/practices', { [field]: 'Mario Rossi' })).status).toBe(400);
      expect((await api.patch('/practices/P-001', { version: made.body.version, [field]: 'Mario Rossi' })).status).toBe(400);
    }
    expect(await prisma.workPractice.count()).toBe(1);
    for (const field of ['client', 'counterparty', 'counterpartyLawyer', 'counterpartyLawyerPec']) expect(made.body).not.toHaveProperty(field);
    // Two clients and a counterparty: the answer names the first of each, by the parties' order, in every answer of a practice.
    const [rossi, bianchi, verdi] = [await addSubject(api, 'Mario Rossi'), await addSubject(api, 'Luisa Bianchi'), await addSubject(api, 'Verdi S.r.l.', { kind: 'organisation' })];
    const first = await addParty(api, 'P-001', rossi, 'client');
    const second = await addParty(api, 'P-001', bianchi, 'client');
    await addParty(api, 'P-001', verdi, 'counterparty');
    const names = { client: 'Mario Rossi', counterparty: 'Verdi S.r.l.' };
    expect((await api.get('/practices/P-001')).body.parties).toEqual(names);
    expect((await api.get('/practices')).body.practices[0].parties).toEqual(names);
    expect((await api.get('/views/practice/P-001')).body.practice.parties).toEqual(names);
    expect((await api.patch('/practices/P-001', { version: made.body.version, status: 'waiting' })).body.parties).toEqual(names);
    // The order changes: so does the first client.
    const order = (await api.get('/practices/P-001/parties')).body.items.map((party: { id: string }) => party.id);
    expect((await api.put('/practices/P-001/parties/order', { ids: [second.id, ...order.filter((id: string) => id !== second.id)] })).status).toBe(200);
    expect((await api.get('/practices/P-001')).body.parties).toEqual({ client: 'Luisa Bianchi', counterparty: 'Verdi S.r.l.' });
    expect(first.position).toBe(0);
    // The search reads the parties' names as the address book does: no accents, no case, the titles set aside.
    expect((await api.get('/practices?text=bianchi')).body.practices.map((p: { code: string }) => p.code)).toEqual(['P-001']);
    expect((await api.get('/practices?text=VERDI')).body.practices).toHaveLength(1);
    expect((await api.get('/practices?text=Neri')).body.practices).toEqual([]);
    // `%` and `_` are not wildcards: alone they find no practice; the code and the dossier's name are still found.
    for (const wild of ['_', '%25', 'P_001', 'P%25001', 'v_rdi']) expect({ wild, found: (await api.get(`/practices?text=${wild}`)).body.practices.length }).toEqual({ wild, found: 0 });
    // In a party's name one is read as a space, as the address book's search does: «ver%» is «ver».
    expect((await api.get('/practices?text=ver%25')).body.practices).toHaveLength(1);
    expect((await api.get('/practices?text=P-001')).body.practices).toHaveLength(1);
    // A dossier named with one is found by its name as it is written, and a name with one by the search's reading.
    const named = (await api.post('/practices', { name: 'Fascicolo_100% Bio' })).body;
    await addParty(api, named.code, await addSubject(api, '100% Bio_Sud S.r.l.', { kind: 'organisation' }), 'client');
    for (const text of ['Fascicolo_100', 'fascicolo_100%25 bio', '100%25', 'bio_sud']) expect({ text, found: (await api.get(`/practices?text=${text}`)).body.practices.map((p: { code: string }) => p.code) }).toEqual({ text, found: [named.code] });
    for (const text of ['Fascicolo%25100', 'Fascicolo 100', 'F_scicolo']) expect({ text, found: (await api.get(`/practices?text=${text}`)).body.practices.length }).toEqual({ text, found: 0 });
    // In the trash a practice still says whose it was: its parties went there with it. One that left it before does not.
    const left = await addParty(api, 'P-001', await addSubject(api, 'Carla Neri'), 'co_counsel');
    expect((await api.get('/practices?text=neri')).body.practices).toHaveLength(1);
    expect((await api.del(`/parties/${left.id}?version=${left.version}`)).status).toBe(200);
    expect((await api.get('/practices?text=neri')).body.practices).toEqual([]);
    const card = (await api.get('/practices/P-001')).body;
    expect((await api.del(`/practices/P-001?version=${card.version}`)).status).toBe(200);
    expect((await api.get('/practices?trashed=true')).body.practices[0].parties).toEqual({ client: 'Luisa Bianchi', counterparty: 'Verdi S.r.l.' });
    expect((await api.get('/practices?trashed=true&text=rossi')).body.practices).toHaveLength(1);
    expect((await api.get('/practices?trashed=true&text=neri')).body.practices).toEqual([]);
    expect((await api.get('/practices?trashed=true&text=P-001')).body.practices).toHaveLength(1);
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
    const [bianchi, verdi] = [await addMember(api, 'Bianchi'), await addMember(api, 'Verdi')];
    const a = await api.post('/practices', { responsibleMemberId: bianchi });
    const b = await api.post('/practices', { responsibleMemberId: verdi, collaboratorMemberId: bianchi, status: 'waiting' });
    await addParty(api, 'P-001', await addSubject(api, 'Alfa S.r.l.', { kind: 'organisation' }), 'client');
    await addParty(api, 'P-002', await addSubject(api, 'Beta S.p.A.', { kind: 'organisation' }), 'client');
    expect(b.body).toMatchObject({ responsible: ref(verdi, 'Verdi'), collaborator: ref(bianchi, 'Bianchi') });
    expect((await api.get('/practices/P-001')).body.parties).toEqual({ client: 'Alfa S.r.l.', counterparty: null });
    expect((await api.get('/practices/P-009')).status).toBe(404);
    expect((await api.get('/practices')).body.practices.map((p: { code: string }) => p.code)).toEqual(['P-001', 'P-002']);
    expect((await api.get('/practices?status=waiting')).body.practices.map((p: { code: string }) => p.code)).toEqual(['P-002']);
    expect((await api.get(`/practices?member=${bianchi}`)).body.practices).toHaveLength(2);
    expect((await api.get(`/practices?member=${verdi}`)).body.practices.map((p: { code: string }) => p.code)).toEqual(['P-002']);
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
    const res = await api.post('/practices', { notes: 'prima' });
    await api.patch('/practices/P-001', { version: res.body.version, notes: 'dopo', status: 'suspended' });
    const rows = await prisma.workChange.findMany({ where: { entity: 'practice', code: 'P-001' }, orderBy: { id: 'asc' } });
    const byField = Object.fromEntries(rows.map((row) => [`${row.field}:${row.before}`, row.after]));
    expect(byField['code:null']).toBe('P-001');
    expect(byField['notes:prima']).toBe('dopo');
    expect(byField['status:active']).toBe('suspended');
    // Each is the session's member's, by its id: no name is written as the author.
    const self = await selfMember(api);
    expect(rows.every((row) => row.source === 'app' && row.author === null && row.authorMemberId === self)).toBe(true);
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

/** Who answers for a practice, and who may see it (spec 2026-12-03-work-soggetti-members-design §3.3, §3.5). */
describe.skipIf(!onLocalFile)('a practice\'s members and its visibility', () => {
  it('names members by id: one that is not there, or that left, is refused; one it already names is kept', async () => {
    const api = await lawyer();
    const paolo = await addMember(api, 'Paolo Conti');
    const giulia = await addMember(api, 'Giulia Sala');
    const NOBODY = '00000000-0000-4000-8000-000000000000';
    expect((await api.post('/practices', { responsibleMemberId: NOBODY })).status).toBe(400);
    expect((await api.post('/practices', { collaboratorMemberId: 'Paolo Conti' })).status).toBe(400);
    const created = await api.post('/practices', { responsibleMemberId: paolo, collaboratorMemberId: giulia });
    expect(created.status).toBe(201);
    // Paolo leaves the firm: the practice keeps naming him, and saving the card again does not lose him.
    const row = (await api.get('/members')).body.members.find((member: { id: string }) => member.id === paolo);
    await api.patch(`/members/${paolo}`, { version: row.version, state: 'left' });
    const kept = await api.patch('/practices/P-001', { version: 1, responsibleMemberId: paolo, notes: 'salvata di nuovo' });
    expect(kept.status).toBe(200);
    expect(kept.body).toMatchObject({ responsible: ref(paolo, 'Paolo Conti', 'left'), collaborator: ref(giulia, 'Giulia Sala'), version: 2 });
    // But he is given no new practice, and no practice he was not on.
    expect((await api.post('/practices', { responsibleMemberId: paolo })).status).toBe(400);
    expect((await api.patch('/practices/P-001', { version: 2, collaboratorMemberId: paolo })).status).toBe(400);
    // Emptied, a place stays empty.
    const emptied = await api.patch('/practices/P-001', { version: 2, responsibleMemberId: null, collaboratorMemberId: null });
    expect(emptied.body).toMatchObject({ responsible: null, collaborator: null, version: 3 });
    expect(await changesOf('practice', 'P-001')).toEqual(expect.arrayContaining([['responsibleMemberId', null, paolo], ['responsibleMemberId', paolo, null], ['collaboratorMemberId', giulia, null]]));
    expect(await prisma.workPractice.count()).toBe(1);
  });

  it('takes no name written as text any more: the fields the members step read are refused in a write', async () => {
    const api = await lawyer();
    for (const body of [{ responsible: 'Elena Marchetti' }, { collaborator: 'Paolo Conti' }]) {
      expect({ body, status: (await api.post('/practices', body)).status }).toEqual({ body, status: 400 });
    }
    const { practice } = await made(api);
    expect((await api.patch(`/practices/${practice.code}`, { version: 1, responsible: 'Elena Marchetti' })).status).toBe(400);
    // And no answer carries them as text: a responsible is a member or nothing.
    expect((await api.get(`/practices/${practice.code}`)).body).toMatchObject({ responsible: null, collaborator: null });
    expect(await prisma.workPractice.count({ where: { OR: [{ responsible: { not: null } }, { collaborator: { not: null } }] } })).toBe(0);
  });

  it('stores its visibility: the firm\'s, a group\'s with its group, its own people\'s', async () => {
    const api = await lawyer();
    const [group, second] = (await api.put('/groups', { groups: [{ name: 'Contenzioso', members: [] }, { name: 'Societario', members: [] }] })).body.groups as Array<{ id: string; name: string }>;
    const own = await api.post('/practices', { visibility: 'own' });
    expect(own.body).toMatchObject({ visibility: 'own', group: null });
    const grouped = await api.post('/practices', { visibility: 'group', groupId: group.id });
    expect(grouped.body).toMatchObject({ visibility: 'group', group: { id: group.id, name: 'Contenzioso' } });
    // A group goes with the visibility «group», and only with it.
    for (const body of [{ visibility: 'group' }, { visibility: 'firm', groupId: group.id }, { groupId: group.id }, { visibility: 'group', groupId: '00000000-0000-4000-8000-000000000000' }, { visibility: 'public' }]) {
      expect({ body, status: (await api.post('/practices', body)).status }).toEqual({ body, status: 400 });
    }
    // Another group, by naming it alone; back to the firm, and the group is emptied by itself.
    const moved = await api.patch('/practices/P-002', { version: 1, groupId: second.id });
    expect(moved.body).toMatchObject({ visibility: 'group', group: { id: second.id, name: 'Societario' }, version: 2 });
    expect((await api.patch('/practices/P-002', { version: 2, groupId: null })).status).toBe(400);
    const back = await api.patch('/practices/P-002', { version: 2, visibility: 'firm' });
    expect(back.body).toMatchObject({ visibility: 'firm', group: null, version: 3 });
    expect((await api.patch('/practices/P-001', { version: 1, visibility: 'group' })).status).toBe(400);
    expect((await api.get('/practices?visibility=own')).body.practices.map((p: { code: string }) => p.code)).toEqual(['P-001']);
    // Stored, never enforced (G-667): a practice of «its own people» is read by the lawyer who is not one of them.
    expect((await api.get('/practices/P-001')).status).toBe(200);
  });

  it('comes back from the trash to its own people when its group went meanwhile: never to a group that is no longer one', async () => {
    const api = await lawyer();
    const [group] = (await api.put('/groups', { groups: [{ name: 'Contenzioso', members: [] }] })).body.groups as Array<{ id: string }>;
    const created = await api.post('/practices', { visibility: 'group', groupId: group.id });
    expect((await api.del(`/practices/P-001?version=${created.body.version}`)).status).toBe(200);
    // A practice in the trash does not hold its group.
    expect((await api.put('/groups', { groups: [] })).body.groups).toEqual([]);
    const restored = await api.post('/practices/P-001/restore', { version: 2 });
    expect(restored.status).toBe(200);
    // The narrowest visibility, not the widest: what was a group's is not opened to the whole firm by a restore.
    expect(restored.body).toMatchObject({ visibility: 'own', group: null, deletedAt: null, version: 3 });
    expect(await changesOf('practice', 'P-001')).toEqual(expect.arrayContaining([['visibility', 'group', 'own'], ['groupId', group.id, null]]));
    // No live practice names a group that is in the trash.
    expect(await prisma.workPractice.count({ where: { deletedAt: null, group: { deletedAt: { not: null } } } })).toBe(0);
    // With its group still there, it comes back as it was.
    const [kept] = (await api.put('/groups', { groups: [{ name: 'Societario', members: [] }] })).body.groups as Array<{ id: string }>;
    const second = await api.post('/practices', { visibility: 'group', groupId: kept.id });
    await api.del(`/practices/${second.body.code}?version=1`);
    expect((await api.post(`/practices/${second.body.code}/restore`, { version: 2 })).body).toMatchObject({ visibility: 'group', group: { id: kept.id, name: 'Societario' } });
  });
});

