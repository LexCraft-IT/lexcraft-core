import { describe, expect, it } from 'vitest';
import { addParty, addSubject, changesOf, lawyer, made, onLocalFile, prisma } from './support';

/**
 * The parties of a practice (spec 2026-12-03-work-soggetti-members-design §2.2–2.3, §6, §8; `src/work/service/parties.ts`).
 * Invented names only.
 */
type PartyRow = { id: string; role: string; side: string; proceeding: string | null; label: string | null; position: number; version: number; subject: { id: string; name: string } };
const parties = async (api: Awaited<ReturnType<typeof lawyer>>, practice: string) => (await api.get(`/practices/${practice}/parties`)).body.items as PartyRow[];

describe.skipIf(!onLocalFile)('the parties of a practice', () => {
  it('each has a role and the role\'s side unless the lawyer says another; they are listed in their order, with their subject', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const [rossi, verdi, ferri, neri, greco, custode] = [
      await addSubject(api, 'Mario Rossi'),
      await addSubject(api, 'Verdi S.r.l.', { kind: 'organisation' }),
      await addSubject(api, 'Avv. Carlo Ferri'),
      await addSubject(api, 'Dott.ssa Anna Neri'),
      await addSubject(api, 'Ing. Silvia Greco'),
      await addSubject(api, 'Istituto Vendite S.r.l.', { kind: 'organisation' }),
    ];
    const client = await addParty(api, practice.code, rossi, 'client');
    expect(client).toMatchObject({ practice: practice.code, proceeding: null, subject: { id: rossi, kind: 'person', name: 'Mario Rossi' }, role: 'client', side: 'ours', label: null, position: 0, version: 1, deletedAt: null });
    expect(Object.keys(client).sort()).toEqual(['createdAt', 'deletedAt', 'id', 'label', 'position', 'practice', 'proceeding', 'role', 'side', 'subject', 'updatedAt', 'version']);
    await addParty(api, practice.code, verdi, 'counterparty');
    await addParty(api, practice.code, ferri, 'counterparty_lawyer');
    await addParty(api, practice.code, ferri, 'domiciliary');
    await addParty(api, practice.code, neri, 'judge', { proceeding: proceeding.code });
    // A CTP is ours: the side is the lawyer's to say.
    await addParty(api, practice.code, greco, 'expert', { proceeding: proceeding.code, side: 'ours' });
    await addParty(api, practice.code, custode, 'other', { label: '  custode  ' });
    await addParty(api, practice.code, verdi, 'third_party');
    await addParty(api, practice.code, rossi, 'co_counsel');

    const list = await api.get(`/practices/${practice.code}/parties`);
    expect(list.status).toBe(200);
    expect(Object.keys(list.body).sort()).toEqual(['conflicts', 'items']);
    expect((list.body.items as PartyRow[]).map((party) => `${party.position} ${party.role} ${party.side} ${party.proceeding ?? '-'} ${party.label ?? '-'}`)).toEqual([
      '0 client ours - -',
      '1 counterparty theirs - -',
      '2 counterparty_lawyer theirs - -',
      '3 domiciliary ours - -',
      `4 judge neutral ${proceeding.code} -`,
      `5 expert ours ${proceeding.code} -`,
      '6 other neutral - custode',
      '7 third_party neutral - -',
      '8 co_counsel ours - -',
    ]);
    // The lawyer of the other side who is also our domiciliary: said, as the same subject on both sides of one practice.
    expect(list.body.conflicts).toEqual([
      { subjectId: ferri, practice: practice.code, role: 'counterparty_lawyer', side: 'theirs', against: { practice: practice.code, role: 'domiciliary', side: 'ours' }, by: 'same_subject' },
      { subjectId: ferri, practice: practice.code, role: 'domiciliary', side: 'ours', against: { practice: practice.code, role: 'counterparty_lawyer', side: 'theirs' }, by: 'same_subject' },
    ]);
    // The log names the party by its practice's code; the subject's id is a value, its name is nowhere.
    const log = await changesOf('party', practice.code);
    expect(log.filter(([field]) => field === 'role').map(([, , after]) => after)).toEqual(['client', 'counterparty', 'counterparty_lawyer', 'domiciliary', 'judge', 'expert', 'other', 'third_party', 'co_counsel']);
    expect(log.filter(([field]) => field === 'proceeding').map(([, , after]) => after)).toEqual([proceeding.code, proceeding.code]);
    expect(log.filter(([field]) => field === 'label')).toEqual([['label', null, 'custode']]);
    expect(JSON.stringify(log)).not.toMatch(/Rossi|Verdi|Ferri|Neri|Greco|Istituto/);
  });

  it('one subject has one role once, in the practice or in a proceeding; what cannot be is refused', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const elsewhere = await made(api);
    const rossi = await addSubject(api, 'Mario Rossi');
    await addParty(api, practice.code, rossi, 'expert');
    const twin = await api.post(`/practices/${practice.code}/parties`, { subjectId: rossi, role: 'expert' });
    expect(twin.status).toBe(409);
    expect(twin.body.error).toBe('party_exists');
    // The same role in a proceeding of the practice is another place; the same there twice is not.
    await addParty(api, practice.code, rossi, 'expert', { proceeding: proceeding.code });
    expect((await api.post(`/practices/${practice.code}/parties`, { subjectId: rossi, role: 'expert', proceeding: proceeding.code })).status).toBe(409);
    // Another role, another practice: fine.
    await addParty(api, practice.code, rossi, 'third_party');
    await addParty(api, elsewhere.practice.code, rossi, 'expert');
    expect(await prisma.workParty.count({ where: { deletedAt: null } })).toBe(4);

    const refused: Array<[unknown, number]> = [
      [{ subjectId: '00000000-0000-4000-8000-000000000000', role: 'client' }, 400],
      [{ subjectId: 'non-un-id', role: 'client' }, 400],
      [{ subjectId: rossi, role: 'testimone' }, 400],
      [{ subjectId: rossi, role: 'client', side: 'nostra' }, 400],
      [{ subjectId: rossi }, 400],
      [{ role: 'client' }, 400],
      [{ subjectId: rossi, role: 'client', proceeding: elsewhere.proceeding.code }, 400],
      [{ subjectId: rossi, role: 'client', proceeding: 'P-001-Z' }, 400],
      [{ subjectId: rossi, role: 'client', label: 'x'.repeat(201) }, 400],
      [{ subjectId: rossi, role: 'client', name: 'Mario Rossi' }, 400],
    ];
    for (const [body, status] of refused) {
      const res = await api.post(`/practices/${practice.code}/parties`, body);
      expect({ body, status: res.status }).toEqual({ body, status });
      expect(JSON.stringify(res.body)).not.toContain('Rossi');
    }
    expect((await api.post('/practices/P-999/parties', { subjectId: rossi, role: 'client' })).status).toBe(404);
    expect((await api.get('/practices/P-999/parties')).status).toBe(404);
    expect(await prisma.workParty.count({ where: { deletedAt: null } })).toBe(4);
  });

  it('changes its role, side, label and proceeding under the version, never its subject; a change that would repeat another is refused', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const [rossi, neri] = [await addSubject(api, 'Mario Rossi'), await addSubject(api, 'Dott.ssa Anna Neri')];
    const party = await addParty(api, practice.code, neri, 'other', { label: 'ausiliario' });
    const judge = await api.patch(`/parties/${party.id}`, { version: 1, role: 'judge', proceeding: proceeding.code, label: '' });
    expect(judge.status).toBe(200);
    // The side is the lawyer's: a new role does not change it by itself.
    expect(judge.body).toMatchObject({ id: party.id, role: 'judge', side: 'neutral', proceeding: proceeding.code, label: null, version: 2, subject: { id: neri } });
    expect((await api.patch(`/parties/${party.id}`, { version: 2, side: 'theirs' })).body).toMatchObject({ side: 'theirs', version: 3 });
    expect((await api.patch(`/parties/${party.id}`, { version: 3, proceeding: null })).body).toMatchObject({ proceeding: null, version: 4 });
    // The same again keeps the version; an old one is a conflict; a subject is not a field of a party.
    expect((await api.patch(`/parties/${party.id}`, { version: 4, side: 'theirs' })).body.version).toBe(4);
    const stale = await api.patch(`/parties/${party.id}`, { version: 1, side: 'ours' });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('version_conflict');
    expect((await api.patch(`/parties/${party.id}`, { version: 4, subjectId: rossi })).status).toBe(400);
    expect((await api.patch(`/parties/${party.id}`, { side: 'ours' })).status).toBe(400);
    expect((await api.patch(`/parties/${party.id}`, { version: 4, proceeding: 'P-777-A' })).status).toBe(400);
    // A second judge at the practice's level, then moved to where the first now is: refused.
    const second = await addParty(api, practice.code, neri, 'client');
    const repeat = await api.patch(`/parties/${second.id}`, { version: second.version, role: 'judge' });
    expect(repeat.status).toBe(409);
    expect(repeat.body.error).toBe('party_exists');
    expect((await api.patch('/parties/00000000-0000-4000-8000-000000000000', { version: 1, side: 'ours' })).status).toBe(404);
    expect((await api.patch('/parties/non-un-id', { version: 1, side: 'ours' })).status).toBe(404);
    // What changed is logged by field, the proceeding by its code.
    const log = (await changesOf('party', practice.code)).filter(([field]) => ['role', 'side', 'proceeding', 'label'].includes(field));
    expect(log).toContainEqual(['role', 'other', 'judge']);
    expect(log).toContainEqual(['proceeding', null, proceeding.code]);
    expect(log).toContainEqual(['proceeding', proceeding.code, null]);
    expect(log).toContainEqual(['label', 'ausiliario', null]);
    expect(log).toContainEqual(['side', 'neutral', 'theirs']);
  });

  it('goes to the trash under its version, and its subject is free; the order is the whole set, each once', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const [rossi, bianchi, verdi] = [await addSubject(api, 'Mario Rossi'), await addSubject(api, 'Luisa Bianchi'), await addSubject(api, 'Verdi S.r.l.', { kind: 'organisation' })];
    const [a, b, c] = [await addParty(api, practice.code, rossi, 'client'), await addParty(api, practice.code, bianchi, 'client'), await addParty(api, practice.code, verdi, 'counterparty')];

    const ordered = await api.put(`/practices/${practice.code}/parties/order`, { ids: [c.id, a.id, b.id] });
    expect(ordered.status).toBe(200);
    expect((ordered.body.items as PartyRow[]).map((party) => `${party.subject.name} ${party.position} v${party.version}`)).toEqual(['Verdi S.r.l. 0 v2', 'Mario Rossi 1 v2', 'Luisa Bianchi 2 v2']);
    // The same order again moves nothing.
    expect(((await api.put(`/practices/${practice.code}/parties/order`, { ids: [c.id, a.id, b.id] })).body.items as PartyRow[]).every((party) => party.version === 2)).toBe(true);
    for (const ids of [[c.id, a.id], [c.id, a.id, a.id], [c.id, a.id, '00000000-0000-4000-8000-000000000000'], [c.id, a.id, b.id, a.id]]) {
      expect((await api.put(`/practices/${practice.code}/parties/order`, { ids })).status).toBe(400);
    }
    expect((await api.put(`/practices/${practice.code}/parties/order`, { ids: 'tutti' })).status).toBe(400);

    expect((await api.del(`/parties/${a.id}`)).status).toBe(400);
    expect((await api.del(`/parties/${a.id}?version=1`)).status).toBe(409);
    const gone = await api.del(`/parties/${a.id}?version=2`);
    expect(gone.status).toBe(200);
    expect(gone.body).toEqual({ id: a.id, version: 3 });
    expect((await api.del(`/parties/${a.id}?version=3`)).status).toBe(404);
    expect((await parties(api, practice.code)).map((party) => party.subject.name)).toEqual(['Verdi S.r.l.', 'Luisa Bianchi']);
    // The subject is free: it can go. And the same role can be given again to it, were it still here.
    expect((await api.del(`/subjects/${rossi}?version=1`)).status).toBe(200);
    // A set that is no longer the practice's: the page is told to read again.
    expect((await api.put(`/practices/${practice.code}/parties/order`, { ids: [c.id, a.id, b.id] })).status).toBe(400);
  });

  it('follow their practice and their proceeding into the trash and back, the ones that went with it and no other', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const [rossi, verdi, neri, greco] = [await addSubject(api, 'Mario Rossi'), await addSubject(api, 'Verdi S.r.l.', { kind: 'organisation' }), await addSubject(api, 'Dott.ssa Anna Neri'), await addSubject(api, 'Ing. Silvia Greco')];
    await addParty(api, practice.code, rossi, 'client');
    const before = await addParty(api, practice.code, verdi, 'counterparty');
    await addParty(api, practice.code, neri, 'judge', { proceeding: proceeding.code });
    await addParty(api, practice.code, greco, 'expert', { proceeding: proceeding.code });
    // Trashed before the practice: it stays there when the practice comes back.
    expect((await api.del(`/parties/${before.id}?version=${before.version}`)).status).toBe(200);

    // The proceeding goes: its judge and its expert go with it, the client stays.
    const card = (await api.get(`/proceedings/${proceeding.code}`)).body;
    const gone = await api.del(`/proceedings/${proceeding.code}?version=${card.version}`);
    expect(gone.status).toBe(200);
    expect((await parties(api, practice.code)).map((party) => party.role)).toEqual(['client']);
    expect((await api.get(`/subjects/${neri}`)).body.roles).toEqual([]);
    const back = await api.post(`/proceedings/${proceeding.code}/restore`, { version: gone.body.version });
    expect(back.status).toBe(200);
    expect((await parties(api, practice.code)).map((party) => party.role)).toEqual(['client', 'judge', 'expert']);

    // A subject that went to the trash while its proceeding was there comes back with the proceeding.
    const again = await api.del(`/proceedings/${proceeding.code}?version=${back.body.version}`);
    expect(again.status).toBe(200);
    expect((await api.del(`/subjects/${neri}?version=1`)).status).toBe(200);
    expect((await api.get(`/subjects/${neri}`)).status).toBe(404);
    expect((await api.post(`/proceedings/${proceeding.code}/restore`, { version: again.body.version })).status).toBe(200);
    expect((await api.get(`/subjects/${neri}`)).body).toMatchObject({ deletedAt: null, roles: [{ practice: practice.code, proceeding: proceeding.code, role: 'judge', side: 'neutral' }] });
    expect((await parties(api, practice.code)).map((party) => party.role)).toEqual(['client', 'judge', 'expert']);

    // The practice goes: every live party goes with it, at its instant.
    const trashed = await api.del(`/practices/${practice.code}?version=${practice.version}`);
    expect(trashed.status).toBe(200);
    expect(await prisma.workParty.count({ where: { deletedAt: null } })).toBe(0);
    const instants = new Set((await prisma.workParty.findMany({ where: { id: { not: before.id } }, select: { deletedAt: true } })).map((row) => row.deletedAt?.getTime()));
    expect(instants.size).toBe(1);
    expect((await api.get(`/practices/${practice.code}/parties`)).status).toBe(404);
    expect((await api.post(`/practices/${practice.code}/parties`, { subjectId: rossi, role: 'co_counsel' })).status).toBe(404);
    const restored = await api.post(`/practices/${practice.code}/restore`, { version: trashed.body.version });
    expect(restored.status).toBe(200);
    expect((await parties(api, practice.code)).map((party) => party.role)).toEqual(['client', 'judge', 'expert']);
    expect((await prisma.workParty.findUniqueOrThrow({ where: { id: before.id } })).deletedAt).not.toBeNull();
    // Each party is logged going and coming, with its practice or its proceeding.
    const log = (await changesOf('party', practice.code)).filter(([field]) => field === 'deletedAt');
    expect(log).toHaveLength(1 + 2 + 2 + 2 + 2 + 3 + 3);
  });

  it('are of a register: another account\'s practice and its parties are not reachable, and a subject\'s roles are the session\'s', async () => {
    const api = await lawyer();
    const other = await lawyer('un-altro');
    const { practice } = await made(api);
    const theirs = await made(other);
    // The address book is the firm's: both read the same subject.
    const rossi = await addSubject(api, 'Mario Rossi');
    const mine = await addParty(api, practice.code, rossi, 'client');
    const hers = await addParty(other, theirs.practice.code, rossi, 'counterparty');
    expect(practice.code).toBe(theirs.practice.code);
    expect((await api.patch(`/parties/${hers.id}`, { version: hers.version, side: 'ours' })).status).toBe(404);
    expect((await api.del(`/parties/${hers.id}?version=${hers.version}`)).status).toBe(404);
    expect((await parties(api, practice.code)).map((party) => party.id)).toEqual([mine.id]);
    expect((await parties(other, theirs.practice.code)).map((party) => party.id)).toEqual([hers.id]);
    expect((await api.get(`/subjects/${rossi}`)).body).toMatchObject({ roles: [{ practice: practice.code, role: 'client', side: 'ours' }], conflicts: [] });
    expect((await other.get(`/subjects/${rossi}`)).body).toMatchObject({ roles: [{ practice: theirs.practice.code, role: 'counterparty', side: 'theirs' }], conflicts: [] });
    // In use in any register: neither account trashes it.
    expect((await api.del(`/parties/${mine.id}?version=${mine.version}`)).status).toBe(200);
    const refused = await api.del(`/subjects/${rossi}?version=1`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('subject_in_use');
  });
});

describe.skipIf(!onLocalFile)('a proceeding\'s judge is a party', () => {
  it('the name once written on the proceeding is neither taken nor answered', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    expect(proceeding).not.toHaveProperty('judge');
    expect((await api.post('/proceedings', { practice: practice.code, judge: 'Dott.ssa Anna Neri' })).status).toBe(400);
    expect((await api.patch(`/proceedings/${proceeding.code}`, { version: proceeding.version, judge: 'Dott.ssa Anna Neri' })).status).toBe(400);
    for (const answer of [(await api.get(`/proceedings/${proceeding.code}`)).body, (await api.get('/proceedings')).body.proceedings[0], (await api.get(`/views/practice/${practice.code}`)).body.proceedings[0]]) {
      expect(answer).not.toHaveProperty('judge');
    }
    expect(await prisma.workProceeding.count()).toBe(1);
  });
});
