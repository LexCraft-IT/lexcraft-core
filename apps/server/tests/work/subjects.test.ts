import { describe, expect, it } from 'vitest';
import { addMember, addParty, addSubject, handEvent, lawyer, made, onLocalFile, prisma, selfMember, type Lawyer } from './support';

/**
 * The firm's address book (spec 2026-12-03-work-soggetti-members-design §2, §6, §8; `src/work/service/subjects.ts`).
 * Invented names only.
 */
const card = async (api: Lawyer, id: string) => (await api.get(`/subjects/${id}`)).body;
const codes = (body: { items: Array<{ name: string }> }) => body.items.map((item) => item.name);

describe.skipIf(!onLocalFile)('a subject of the address book', () => {
  it('is created, read and changed under its version; its tax code is kept in upper case and an empty box clears its field', async () => {
    const api = await lawyer();
    const res = await api.post('/subjects', { kind: 'person', name: '  Mario Rossi ', taxCode: 'rssmra70a01h501z', phone: '06 555 0101', notes: '  ' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ kind: 'person', name: 'Mario Rossi', taxCode: 'RSSMRA70A01H501Z', vatNumber: null, phone: '06 555 0101', notes: null, aliases: [], roles: [], conflicts: [], mergedIntoId: null, version: 1, deletedAt: null });
    const id = res.body.id as string;
    expect((await prisma.workSubject.findUniqueOrThrow({ where: { id } })).searchName).toBe('mario rossi');
    expect(await card(api, id)).toEqual(res.body);

    const changed = await api.patch(`/subjects/${id}`, { version: 1, name: 'Avv. Mario Rossi', phone: '', vatNumber: '01234560581', pec: 'mario.rossi@pec.example.invalid' });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ name: 'Avv. Mario Rossi', phone: null, vatNumber: '01234560581', pec: 'mario.rossi@pec.example.invalid', version: 2 });
    // The search's name follows the name, with the title set aside.
    expect((await prisma.workSubject.findUniqueOrThrow({ where: { id } })).searchName).toBe('mario rossi');
    // The same values again change nothing and keep the version; an old version is a conflict.
    expect((await api.patch(`/subjects/${id}`, { version: 2, name: 'Avv. Mario Rossi' })).body.version).toBe(2);
    const stale = await api.patch(`/subjects/${id}`, { version: 1, name: 'Altro Nome' });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('version_conflict');
    expect((await card(api, id)).name).toBe('Avv. Mario Rossi');
    // A company's tax code is its 11 digits; a sole trader's is the owner's 16 characters, whatever the kind.
    expect((await api.post('/subjects', { kind: 'organisation', name: 'Verdi S.r.l.', taxCode: '01234560581' })).body.taxCode).toBe('01234560581');
    expect((await api.post('/subjects', { kind: 'organisation', name: 'Ditta Bianchi di Luisa Bianchi', taxCode: 'BNCLSU72C45H501K' })).status).toBe(201);
  });

  it('refuses what names nobody or has not the shape of what it says, without repeating it', async () => {
    const api = await lawyer();
    const id = await addSubject(api, 'Mario Rossi');
    const refused = [
      { kind: 'person', name: '-' },
      { kind: 'person', name: '   ' },
      { kind: 'person', name: 'x'.repeat(301) },
      { kind: 'person' },
      { name: 'Senza Tipo' },
      { kind: 'ente', name: 'Tipo Inventato' },
      { kind: 'person', name: 'Codice Corto', taxCode: 'RSSMRA70A01H501' },
      { kind: 'person', name: 'Codice Strano', taxCode: 'RSSMRA70A01H501!' },
      { kind: 'organisation', name: 'Partita Corta', vatNumber: '0123456058' },
      { kind: 'person', name: 'Campo In Più', nickname: 'x' },
      { kind: 'person', name: 'Note Lunghe', notes: 'n'.repeat(4001) },
    ];
    for (const body of refused) {
      const res = await api.post('/subjects', body);
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
      expect(JSON.stringify(res.body)).not.toMatch(/Codice Corto|Partita Corta|RSSMRA|0123456058/);
    }
    expect(await prisma.workSubject.count()).toBe(1);
    expect((await api.patch(`/subjects/${id}`, { version: 1, name: '?' })).status).toBe(400);
    expect((await api.patch(`/subjects/${id}`, { name: 'Senza Versione' })).status).toBe(400);
    // An id that is not one names nothing, and neither does one that is not there.
    expect((await api.get('/subjects/non-un-id')).status).toBe(404);
    expect((await api.get('/subjects/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await api.patch('/subjects/00000000-0000-4000-8000-000000000000', { version: 1, name: 'Nessuno' })).status).toBe(404);
  });

  it('is found by name without case, accents or titles, by an alias, by kind, by role and by practice', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const other = (await api.post('/practices')).body;
    const ubeda = await addSubject(api, 'Avv. Niccolò Úbeda');
    const verdi = await addSubject(api, 'Verdi S.r.l.', { kind: 'organisation' });
    const neri = await addSubject(api, 'Dott.ssa Anna Neri');
    await addSubject(api, 'Luisa Bianchi');
    await addParty(api, practice.code, verdi, 'client');
    await addParty(api, practice.code, ubeda, 'counterparty_lawyer');
    await addParty(api, practice.code, neri, 'judge', { proceeding: proceeding.code });
    await addParty(api, other.code, verdi, 'counterparty');

    const all = (await api.get('/subjects')).body;
    expect(codes(all)).toEqual(['Dott.ssa Anna Neri', 'Luisa Bianchi', 'Avv. Niccolò Úbeda', 'Verdi S.r.l.']);
    expect(all.nextCursor).toBeNull();
    expect(Object.keys(all.items[0]).sort()).toEqual(['id', 'kind', 'name', 'roles', 'taxCode', 'version']);
    // What each does in the register's practices: the codes, by practice.
    expect(all.items.find((item: { id: string }) => item.id === verdi).roles).toEqual([
      { practice: practice.code, proceeding: null, role: 'client', side: 'ours' },
      { practice: other.code, proceeding: null, role: 'counterparty', side: 'theirs' },
    ]);
    expect(all.items.find((item: { id: string }) => item.id === neri).roles).toEqual([{ practice: practice.code, proceeding: proceeding.code, role: 'judge', side: 'neutral' }]);

    expect(codes((await api.get('/subjects?q=NICCOLO')).body)).toEqual(['Avv. Niccolò Úbeda']);
    expect(codes((await api.get(`/subjects?q=${encodeURIComponent('úbeda')}`)).body)).toEqual(['Avv. Niccolò Úbeda']);
    // A title typed in the search is set aside, as it is in the names.
    expect(codes((await api.get(`/subjects?q=${encodeURIComponent('Avv. Ubeda')}`)).body)).toEqual(['Avv. Niccolò Úbeda']);
    expect(codes((await api.get('/subjects?q=Ferri')).body)).toEqual([]);
    // `%` and `_` are not wildcards: alone they find nothing, in a name they are read as spaces on both sides.
    for (const wild of ['_', '%', '_%_', 'n_ri', 'a%a']) expect({ wild, found: codes((await api.get(`/subjects?q=${encodeURIComponent(wild)}`)).body) }).toEqual({ wild, found: [] });
    await addSubject(api, '100% Bio_Sud S.r.l.', { kind: 'organisation' });
    for (const q of ['100%', '100% bio', 'bio_sud', 'BIO SUD']) expect({ q, found: codes((await api.get(`/subjects?q=${encodeURIComponent(q)}`)).body) }).toEqual({ q, found: ['100% Bio_Sud S.r.l.'] });
    expect((await api.del(`/subjects/${(await api.get('/subjects?q=bio')).body.items[0].id}?version=1`)).status).toBe(200);
    expect(codes((await api.get('/subjects?q=an')).body)).toEqual(['Dott.ssa Anna Neri', 'Luisa Bianchi']);
    expect(codes((await api.get('/subjects?kind=organisation')).body)).toEqual(['Verdi S.r.l.']);
    expect(codes((await api.get('/subjects?role=judge')).body)).toEqual(['Dott.ssa Anna Neri']);
    expect(codes((await api.get(`/subjects?practice=${other.code}`)).body)).toEqual(['Verdi S.r.l.']);
    expect(codes((await api.get(`/subjects?practice=${practice.code}&role=client`)).body)).toEqual(['Verdi S.r.l.']);
    expect(codes((await api.get(`/subjects?practice=${other.code}&role=client`)).body)).toEqual([]);
    for (const bad of ['kind=ente', 'role=testimone', 'practice=pratica', 'cursor=ultimo', 'trashed=forse']) expect((await api.get(`/subjects?${bad}`)).status).toBe(400);

    // A name kept from a merge is searched too.
    const rossi = await addSubject(api, 'Mario Rossi');
    const doppio = await addSubject(api, 'Rossi Mario (vecchia scheda)');
    expect((await api.post(`/subjects/${doppio}/merge`, { into: rossi, version: 1, intoVersion: 1 })).status).toBe(200);
    expect(codes((await api.get('/subjects?q=vecchia')).body)).toEqual(['Mario Rossi']);
  });

  it('is listed 50 a page by name, with the last row\'s id for the next page', async () => {
    const api = await lawyer();
    const names = Array.from({ length: 120 }, (_, i) => `Soggetto ${String(i + 1).padStart(3, '0')}`);
    await prisma.workSubject.createMany({ data: names.map((name) => ({ kind: 'person', name, searchName: name.toLowerCase() })) });
    // Three with the same name: the order between them is the id's, and a page that ends among them loses none.
    await prisma.workSubject.createMany({ data: ['a', 'b', 'c'].map((n) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, kind: 'person', name: 'Soggetto 050', searchName: 'soggetto 050' })) });
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = (await api.get(`/subjects${cursor ? `?cursor=${cursor}` : ''}`)).body as { items: Array<{ id: string; name: string }>; nextCursor: string | null };
      expect(page.items.length).toBeLessThanOrEqual(50);
      if (page.nextCursor !== null) expect(page.nextCursor).toBe(page.items[page.items.length - 1].id);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(123);
    expect(new Set(seen).size).toBe(123);
    // A cursor is an id, and one that names no subject is refused: no name travels in a URL.
    expect((await api.get('/subjects?cursor=00000000-0000-4000-8000-0000000000ff')).status).toBe(400);
    // «Soggetto 050» to «Soggetto 059», and the three namesakes of the first.
    expect((await api.get(`/subjects?q=${encodeURIComponent('soggetto 05')}`)).body.items).toHaveLength(13);
  });
});

describe.skipIf(!onLocalFile)('the trash of a subject', () => {
  it('is refused while a live practice names it; freed, the subject goes and comes back', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const rossi = await addSubject(api, 'Mario Rossi');
    const party = await addParty(api, practice.code, rossi, 'client');
    const refused = await api.del(`/subjects/${rossi}?version=1`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('subject_in_use');
    expect(JSON.stringify(refused.body)).not.toContain('Rossi');
    expect((await api.del(`/parties/${party.id}?version=${party.version}`)).status).toBe(200);
    expect((await api.del(`/subjects/${rossi}`)).status).toBe(400);
    expect((await api.del(`/subjects/${rossi}?version=9`)).status).toBe(409);
    const gone = await api.del(`/subjects/${rossi}?version=1`);
    expect(gone.status).toBe(200);
    expect(gone.body).toEqual({ id: rossi, version: 2 });
    expect((await api.get(`/subjects/${rossi}`)).status).toBe(404);
    expect((await api.get('/subjects')).body.items).toEqual([]);
    expect(codes((await api.get('/subjects?trashed=true')).body)).toEqual(['Mario Rossi']);
    // In the trash it is given to no practice, changed by nobody, and trashed no further.
    expect((await api.post(`/practices/${practice.code}/parties`, { subjectId: rossi, role: 'client' })).status).toBe(400);
    expect((await api.patch(`/subjects/${rossi}`, { version: 2, name: 'Altro Nome' })).status).toBe(404);
    expect((await api.del(`/subjects/${rossi}?version=2`)).status).toBe(404);
    expect((await api.post(`/subjects/${rossi}/restore`, { version: 1 })).status).toBe(409);
    const back = await api.post(`/subjects/${rossi}/restore`, { version: 2 });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ id: rossi, name: 'Mario Rossi', deletedAt: null, version: 3 });
    expect((await api.post(`/subjects/${rossi}/restore`, { version: 3 })).status).toBe(404);
  });

  it('a practice in the trash frees its subject; the subject that went meanwhile comes back with the practice', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const rossi = await addSubject(api, 'Mario Rossi');
    await addParty(api, practice.code, rossi, 'client');
    const trashed = await api.del(`/practices/${practice.code}?version=${practice.version}`);
    expect(trashed.status).toBe(200);
    expect((await card(api, rossi)).roles).toEqual([]);
    expect((await api.del(`/subjects/${rossi}?version=1`)).status).toBe(200);
    const restored = await api.post(`/practices/${practice.code}/restore`, { version: trashed.body.version });
    expect(restored.status).toBe(200);
    expect(restored.body.parties).toEqual({ client: 'Mario Rossi', counterparty: null });
    // The subject is back, and in use again.
    const again = await card(api, rossi);
    expect(again).toMatchObject({ deletedAt: null, roles: [{ practice: practice.code, proceeding: null, role: 'client', side: 'ours' }] });
    expect((await api.del(`/subjects/${rossi}?version=${again.version}`)).status).toBe(409);
  });
});

describe.skipIf(!onLocalFile)('duplicates', () => {
  it('proposes two subjects with the same tax code, or the same name as the search reads it, and merges nothing', async () => {
    const api = await lawyer();
    const rossi = await addSubject(api, 'Mario Rossi', { taxCode: 'RSSMRA70A01H501Z' });
    const rossi2 = await addSubject(api, 'ROSSI MARIO', { taxCode: 'RSSMRA70A01H501Z' });
    const ferri = await addSubject(api, 'Avv. Carlo Ferri');
    const ferri2 = await addSubject(api, 'carlo  ferri');
    // Three of one name: each is paired with the first, two pairs and not three.
    const verdi = [await addSubject(api, 'Verdi S.r.l.', { kind: 'organisation' }), await addSubject(api, 'VERDI S.R.L.', { kind: 'organisation' }), await addSubject(api, 'Verdì s.r.l.', { kind: 'organisation' })];
    // The same name and the same tax code: said once, by the tax code.
    const neri = await addSubject(api, 'Anna Neri', { taxCode: 'NRENNA80A41H501X' });
    const neri2 = await addSubject(api, 'Dott.ssa Anna Neri', { taxCode: 'NRENNA80A41H501X' });
    // Nothing in common, and one in the trash: no pair.
    await addSubject(api, 'Luisa Bianchi');
    const gone = await addSubject(api, 'Luisa Bianchi');
    expect((await api.del(`/subjects/${gone}?version=1`)).status).toBe(200);

    const res = await api.get('/subjects/duplicates');
    expect(res.status).toBe(200);
    const pairs = (res.body.pairs as Array<{ a: { id: string }; b: { id: string }; by: string }>).map((pair) => `${[pair.a.id, pair.b.id].sort().join(' ')} ${pair.by}`).sort();
    const pair = (a: string, b: string, by: string) => `${[a, b].sort().join(' ')} ${by}`;
    expect(pairs).toHaveLength(5);
    expect(pairs).toContain(pair(rossi, rossi2, 'same_tax_code'));
    expect(pairs).toContain(pair(ferri, ferri2, 'same_name'));
    expect(pairs).toContain(pair(neri, neri2, 'same_tax_code'));
    expect(pairs.filter((entry) => verdi.some((id) => entry.includes(id)) && entry.endsWith('same_name'))).toHaveLength(2);
    expect(Object.keys(res.body.pairs[0].a).sort()).toEqual(['id', 'kind', 'name', 'roles', 'taxCode', 'version']);
    expect(await prisma.workSubject.count({ where: { deletedAt: null } })).toBe(10);
  });
});

describe.skipIf(!onLocalFile)('merging a subject into another', () => {
  it('moves its parties, trashes the one the other already has, fills the empty fields, keeps its names, and sends it to the trash', async () => {
    const api = await lawyer();
    const { practice, proceeding } = await made(api);
    const second = (await api.post('/practices')).body;
    const into = await addSubject(api, 'Mario Rossi', { taxCode: 'RSSMRA70A01H501Z', phone: '06 555 0101' });
    const from = await addSubject(api, 'Rossi Mario', { phone: '06 555 0999', address: 'Via dei Mille 12, Roma', pec: 'mario.rossi@pec.example.invalid', kind: 'organisation' });
    const older = await addSubject(api, 'M. Rossi');
    // `from` has taken in another subject before: its alias travels with it.
    expect((await api.post(`/subjects/${older}/merge`, { into: from, version: 1, intoVersion: 1 })).status).toBe(200);
    const kept = await addParty(api, practice.code, into, 'client');
    const twin = await addParty(api, practice.code, from, 'client');
    const moved = await addParty(api, second.code, from, 'counterparty');
    const expert = await addParty(api, practice.code, from, 'expert', { proceeding: proceeding.code });

    // Both versions are read: either one stale is a conflict, and nothing moves.
    const [fromCard, intoCard] = [await card(api, from), await card(api, into)];
    for (const body of [{ into, version: fromCard.version + 1, intoVersion: intoCard.version }, { into, version: fromCard.version, intoVersion: intoCard.version + 1 }]) {
      const stale = await api.post(`/subjects/${from}/merge`, body);
      expect(stale.status).toBe(409);
      expect(stale.body.error).toBe('version_conflict');
    }
    expect((await api.post(`/subjects/${from}/merge`, { into: from, version: fromCard.version, intoVersion: fromCard.version })).status).toBe(400);
    expect((await api.post(`/subjects/${from}/merge`, { into: '00000000-0000-4000-8000-000000000000', version: fromCard.version, intoVersion: 1 })).status).toBe(404);
    expect((await card(api, from)).roles).toHaveLength(3);

    const res = await api.post(`/subjects/${from}/merge`, { into, version: fromCard.version, intoVersion: intoCard.version });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['into', 'leftAside', 'movedParties', 'trashedParties']);
    expect(res.body).toMatchObject({ movedParties: 2, trashedParties: 1 });
    // The empty fields are filled; where both had a value the other keeps its own, and the answer says what was left aside.
    expect(res.body.into).toMatchObject({ id: into, name: 'Mario Rossi', kind: 'person', taxCode: 'RSSMRA70A01H501Z', phone: '06 555 0101', address: 'Via dei Mille 12, Roma', pec: 'mario.rossi@pec.example.invalid', version: intoCard.version + 1 });
    expect(res.body.leftAside).toEqual({ phone: '06 555 0999', kind: 'organisation' });
    expect(res.body.into.aliases).toEqual(['M. Rossi', 'Rossi Mario']);

    // The parties: the twin is in the trash, the others name the subject that stays.
    const parties = (await api.get(`/practices/${practice.code}/parties`)).body.items as Array<{ id: string; subject: { id: string } }>;
    expect(parties.map((party) => party.id).sort()).toEqual([kept.id, expert.id].sort());
    expect(parties.every((party) => party.subject.id === into)).toBe(true);
    expect((await prisma.workParty.findUniqueOrThrow({ where: { id: twin.id } })).deletedAt).not.toBeNull();
    expect((await api.get(`/practices/${second.code}/parties`)).body.items[0]).toMatchObject({ id: moved.id, subject: { id: into, name: 'Mario Rossi' } });
    // The merged subject is in the trash, pointing at the other; it names nothing any more.
    expect((await api.get(`/subjects/${from}`)).status).toBe(404);
    expect(await prisma.workSubject.findUniqueOrThrow({ where: { id: from } })).toMatchObject({ mergedIntoId: into });
    expect(await prisma.workParty.count({ where: { subjectId: from, deletedAt: null } })).toBe(0);
    // The log says what moved, in the practice it moved in, by the practice's code.
    const log = await prisma.workChange.findMany({ where: { entity: 'party', field: 'subjectId', after: into, before: from } });
    expect(log.map((row) => row.code).sort()).toEqual([practice.code, second.code].sort());

    // Restoring the merged subject undoes nothing: it is a subject of its own again, with no party, and its name stays an alias.
    const back = await api.post(`/subjects/${from}/restore`, { version: fromCard.version + 1 });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ mergedIntoId: null, deletedAt: null, roles: [] });
    expect((await card(api, into)).aliases).toEqual(['M. Rossi', 'Rossi Mario']);
  });

  it('counts what moves in the session\'s register, and logs what moves in another account\'s where its owner reads it', async () => {
    const api = await lawyer();
    const other = await lawyer('un-altro');
    const { practice } = await made(api);
    const theirs = [(await made(other)).practice, (await other.post('/practices')).body];
    const into = await addSubject(api, 'Verdi S.r.l.', { kind: 'organisation' });
    const from = await addSubject(api, 'Verdi srl', { kind: 'organisation' });
    await addParty(api, practice.code, from, 'counterparty');
    await addParty(other, theirs[0].code, from, 'client');
    await addParty(other, theirs[1].code, from, 'client');
    await addParty(other, theirs[1].code, into, 'client');
    // The address book is the firm's, so the merge moves every party; the answer says what the lawyer sees move.
    const merged = await api.post(`/subjects/${from}/merge`, { into, version: 1, intoVersion: 1 });
    expect(merged.status).toBe(200);
    expect(merged.body).toMatchObject({ movedParties: 1, trashedParties: 0 });
    expect(await prisma.workParty.count({ where: { subjectId: from, deletedAt: null } })).toBe(0);
    expect(await prisma.workParty.count({ where: { subjectId: into, deletedAt: null } })).toBe(3);
    // The other account finds its parties on the subject that stays, and the change in its own register's log.
    expect((await other.get(`/practices/${theirs[0].code}/parties`)).body.items.map((party: { subject: { id: string } }) => party.subject.id)).toEqual([into]);
    expect((await other.get(`/practices/${theirs[1].code}/parties`)).body.items).toHaveLength(1);
    const registers = await prisma.workRegister.findMany({ select: { id: true, userId: true } });
    const registerOf = (userId: string) => registers.find((register) => register.userId === userId)?.id;
    const log = await prisma.workChange.findMany({ where: { entity: 'party', OR: [{ field: 'subjectId', before: from, after: into }, { field: 'deletedAt', before: null }] }, select: { registerId: true, field: true } });
    expect(log.filter((row) => row.registerId === registerOf(api.user.id)).map((row) => row.field)).toEqual(['subjectId']);
    expect(log.filter((row) => row.registerId === registerOf(other.user.id)).map((row) => row.field).sort()).toEqual(['deletedAt', 'subjectId']);
  });

  it('a name the other already has is not kept twice, and the log says what became of each', async () => {
    const api = await lawyer();
    const [alfa, beta, gamma, beta2] = [await addSubject(api, 'Alfa S.r.l.'), await addSubject(api, 'Beta S.r.l.'), await addSubject(api, 'Gamma S.r.l.'), await addSubject(api, 'BETA s.r.l.')];
    expect((await api.post(`/subjects/${beta}/merge`, { into: alfa, version: 1, intoVersion: 1 })).status).toBe(200);
    expect((await api.post(`/subjects/${beta2}/merge`, { into: gamma, version: 1, intoVersion: 1 })).status).toBe(200);
    // Gamma goes into Alfa with its alias «BETA s.r.l.», a name Alfa already has as «Beta S.r.l.».
    const merged = await api.post(`/subjects/${gamma}/merge`, { into: alfa, version: 2, intoVersion: 2 });
    expect(merged.status).toBe(200);
    expect(merged.body.into.aliases).toEqual(['Beta S.r.l.', 'Gamma S.r.l.']);
    expect(await prisma.workSubjectAlias.count({ where: { deletedAt: null } })).toBe(2);
    // (The rows of one merge share its instant: they are compared as a set.)
    const log = (await prisma.workChange.findMany({ where: { entity: 'subject', field: 'alias' } })).map((row) => `${row.before} -> ${row.after}`);
    expect(log.sort()).toEqual(['null -> Beta S.r.l.', 'null -> BETA s.r.l.', 'BETA s.r.l. -> null', 'null -> Gamma S.r.l.'].sort());
  });

  it('moves the parties of a practice in the trash too, so that it comes back to the subject that stays, and never to both', async () => {
    const api = await lawyer();
    const { practice } = await made(api);
    const into = await addSubject(api, 'Verdi S.r.l.', { kind: 'organisation' });
    const from = await addSubject(api, 'Verdi srl', { kind: 'organisation' });
    await addParty(api, practice.code, from, 'counterparty');
    await addParty(api, practice.code, from, 'third_party');
    await addParty(api, practice.code, into, 'third_party');
    const trashed = await api.del(`/practices/${practice.code}?version=${practice.version}`);
    const merged = await api.post(`/subjects/${from}/merge`, { into, version: 1, intoVersion: 1 });
    expect(merged.status).toBe(200);
    // Neither was live: the answer counts what the lawyer sees move.
    expect(merged.body).toMatchObject({ movedParties: 0, trashedParties: 0 });
    expect((await api.post(`/practices/${practice.code}/restore`, { version: trashed.body.version })).status).toBe(200);
    const parties = (await api.get(`/practices/${practice.code}/parties`)).body.items as Array<{ role: string; subject: { id: string } }>;
    expect(parties.map((party) => `${party.role} ${party.subject.id === into ? 'into' : 'from'}`).sort()).toEqual(['counterparty into', 'third_party into']);
    // The merged subject stays in the trash: nothing of the practice named it when it came back.
    expect((await api.get(`/subjects/${from}`)).status).toBe(404);
  });
});

describe.skipIf(!onLocalFile)('«Da controllare, compare anche dall\'altra parte» (spec §2.4)', () => {
  it('says where the same subject, or one with the same tax code, stands on the other side; it warns and refuses nothing', async () => {
    const api = await lawyer();
    const [p1, p2, p3, p4] = [(await made(api)).practice, (await api.post('/practices')).body, (await api.post('/practices')).body, (await api.post('/practices')).body];
    const rossi = await addSubject(api, 'Mario Rossi', { taxCode: 'RSSMRA70A01H501Z' });
    const namesake = await addSubject(api, 'Ditta Rossi di Mario Rossi', { kind: 'organisation', taxCode: 'RSSMRA70A01H501Z' });
    const bianchi = await addSubject(api, 'Luisa Bianchi');
    await addParty(api, p1.code, rossi, 'client');
    await addParty(api, p1.code, bianchi, 'counterparty');
    // The other side, in another practice: the subject itself, and its namesake by tax code.
    await addParty(api, p2.code, rossi, 'counterparty');
    await addParty(api, p3.code, namesake, 'counterparty_lawyer');
    // What says nothing: a neutral place, the same side, a practice in the trash.
    await addParty(api, p3.code, rossi, 'third_party');
    await addParty(api, p3.code, bianchi, 'counterparty');
    await addParty(api, p4.code, rossi, 'counterparty');
    expect((await api.del(`/practices/${p4.code}?version=${p4.version}`)).status).toBe(200);

    const mine = (await card(api, rossi)).conflicts;
    expect(mine).toEqual([
      { subjectId: rossi, practice: p1.code, role: 'client', side: 'ours', against: { practice: p2.code, role: 'counterparty', side: 'theirs' }, by: 'same_subject' },
      { subjectId: rossi, practice: p1.code, role: 'client', side: 'ours', against: { practice: p3.code, role: 'counterparty_lawyer', side: 'theirs' }, by: 'same_tax_code' },
      { subjectId: rossi, practice: p2.code, role: 'counterparty', side: 'theirs', against: { practice: p1.code, role: 'client', side: 'ours' }, by: 'same_subject' },
    ]);
    expect((await card(api, namesake)).conflicts).toEqual([
      { subjectId: namesake, practice: p3.code, role: 'counterparty_lawyer', side: 'theirs', against: { practice: p1.code, role: 'client', side: 'ours' }, by: 'same_tax_code' },
    ]);
    expect((await card(api, bianchi)).conflicts).toEqual([]);
    // A practice's parties say the same of what its subjects do in it, and only that.
    expect((await api.get(`/practices/${p1.code}/parties`)).body.conflicts).toEqual(mine.slice(0, 2));
    expect((await api.get(`/practices/${p2.code}/parties`)).body.conflicts).toEqual(mine.slice(2));
    expect((await api.get(`/practices/${p3.code}/parties`)).body.conflicts).toEqual([
      { subjectId: namesake, practice: p3.code, role: 'counterparty_lawyer', side: 'theirs', against: { practice: p1.code, role: 'client', side: 'ours' }, by: 'same_tax_code' },
    ]);
    // The lawyer marks the counterparty of the second practice as ours (he assists both): no conflict is left between them.
    const theirs = (await api.get(`/practices/${p2.code}/parties`)).body.items[0];
    expect((await api.patch(`/parties/${theirs.id}`, { version: theirs.version, side: 'ours' })).status).toBe(200);
    expect((await card(api, rossi)).conflicts.map((conflict: { practice: string; against: { practice: string } }) => `${conflict.practice} ${conflict.against.practice}`)).toEqual([`${p1.code} ${p3.code}`, `${p2.code} ${p3.code}`]);
    // The same practice, both sides: said too.
    await addParty(api, p1.code, bianchi, 'co_counsel');
    expect((await card(api, bianchi)).conflicts.map((conflict: { practice: string; role: string; against: { practice: string; role: string } }) => `${conflict.practice} ${conflict.role} ${conflict.against.practice} ${conflict.against.role}`)).toEqual([
      `${p1.code} counterparty ${p1.code} co_counsel`,
      `${p1.code} co_counsel ${p1.code} counterparty`,
      `${p1.code} co_counsel ${p3.code} counterparty`,
      `${p3.code} counterparty ${p1.code} co_counsel`,
    ]);
  });
});

describe.skipIf(!onLocalFile)('a large address book and a large register', () => {
  /** Rows written straight into the tables, 400 at a time. */
  const many = async <T,>(rows: T[], write: (part: T[]) => Promise<unknown>) => {
    for (let i = 0; i < rows.length; i += 400) await write(rows.slice(i, i + 400));
  };
  const pad = (n: number) => String(n).padStart(4, '0');

  it('more practices, parties and subjects than one statement takes values: the lists, the cards, the duplicates and a merge still answer', async () => {
    const api = await lawyer();
    await api.get('/status');
    const register = await prisma.workRegister.findFirstOrThrow();
    const N = 1100;
    const { randomUUID } = await import('node:crypto');
    const dossiers = Array.from({ length: N }, (_, i) => ({ id: randomUUID(), name: `Pratica ${i + 1}`, userId: api.user.id, kind: 'lavoro' }));
    const practices = dossiers.map((dossier, i) => ({ id: randomUUID(), registerId: register.id, dossierId: dossier.id, code: `P-${pad(i + 1)}` }));
    // A client of its own for each practice, each with a namesake to propose; one bank against all of them, in two cards.
    const clients = practices.map((_, i) => ({ id: randomUUID(), kind: 'person', name: `Cliente ${pad(i + 1)}`, searchName: `cliente ${pad(i + 1)}` }));
    const namesakes = clients.filter((_, i) => i % 2 === 0).map((client) => ({ id: randomUUID(), kind: 'person', name: client.name.toUpperCase(), searchName: client.searchName }));
    const [bank, bank2] = [{ id: randomUUID(), kind: 'organisation', name: 'Banca Esempio S.p.A.', searchName: 'banca esempio s.p.a.' }, { id: randomUUID(), kind: 'organisation', name: 'Banca Esempio spa', searchName: 'banca esempio spa' }];
    const parties = practices.flatMap((practice, i) => [
      { id: randomUUID(), registerId: register.id, practiceId: practice.id, subjectId: clients[i].id, role: 'client', side: 'ours', position: 0 },
      { id: randomUUID(), registerId: register.id, practiceId: practice.id, subjectId: (i % 2 ? bank : bank2).id, role: 'counterparty', side: 'theirs', position: 1 },
    ]);
    await many(dossiers, (data) => prisma.dossier.createMany({ data }));
    await many(practices, (data) => prisma.workPractice.createMany({ data }));
    await many([...clients, ...namesakes, bank, bank2], (data) => prisma.workSubject.createMany({ data }));
    await many(parties, (data) => prisma.workParty.createMany({ data }));

    const list = (await api.get('/practices')).body.practices as Array<{ code: string; parties: { client: string; counterparty: string } }>;
    expect(list).toHaveLength(N);
    expect(list[N - 1]).toMatchObject({ code: 'P-1100', parties: { client: 'Cliente 1100', counterparty: 'Banca Esempio S.p.A.' } });
    expect((await api.get('/practices?text=banca')).body.practices).toHaveLength(N);
    expect((await api.get('/practices?text=cliente%201000')).body.practices.map((p: { code: string }) => p.code)).toEqual(['P-1000']);
    expect((await api.get('/subjects?role=counterparty')).body.items).toHaveLength(2);
    const page = (await api.get('/subjects?role=client')).body;
    expect(page.items).toHaveLength(50);
    expect(page.nextCursor).toBe(page.items[49].id);
    // The bank's card: 550 roles, and no conflict, since it is always on the same side.
    const card = (await api.get(`/subjects/${bank.id}`)).body;
    expect(card.roles).toHaveLength(N / 2);
    expect(card.conflicts).toEqual([]);
    const pairs = (await api.get('/subjects/duplicates')).body.pairs as Array<{ by: string }>;
    expect(pairs).toHaveLength(N / 2);
    expect(pairs.every((pair) => pair.by === 'same_name')).toBe(true);
    // The two cards of the bank become one: 550 parties move in one transaction.
    const merged = await api.post(`/subjects/${bank2.id}/merge`, { into: bank.id, version: 1, intoVersion: 1 });
    expect(merged.status).toBe(200);
    expect(merged.body).toMatchObject({ movedParties: N / 2, trashedParties: 0 });
    expect((await api.get(`/subjects/${bank.id}`)).body.roles).toHaveLength(N);
    expect((await api.get(`/practices/P-0001/parties`)).body.items.map((party: { subject: { name: string } }) => party.subject.name)).toEqual(['Cliente 0001', 'Banca Esempio S.p.A.']);
  }, 180_000);

  it('a subject on both sides of many practices: an answer lists 500 conflicts at most', async () => {
    const api = await lawyer();
    await api.get('/status');
    const register = await prisma.workRegister.findFirstOrThrow();
    const { randomUUID } = await import('node:crypto');
    const dossiers = Array.from({ length: 60 }, (_, i) => ({ id: randomUUID(), name: `Pratica ${i + 1}`, userId: api.user.id, kind: 'lavoro' }));
    const practices = dossiers.map((dossier, i) => ({ id: randomUUID(), registerId: register.id, dossierId: dossier.id, code: `P-${pad(i + 1)}` }));
    const subject = await addSubject(api, 'Verdi S.r.l.', { kind: 'organisation' });
    // Ours in thirty practices, theirs in thirty others: thirty times thirty, each way.
    const parties = practices.map((practice, i) => ({ id: randomUUID(), registerId: register.id, practiceId: practice.id, subjectId: subject, role: i < 30 ? 'client' : 'counterparty', side: i < 30 ? 'ours' : 'theirs', position: 0 }));
    await prisma.dossier.createMany({ data: dossiers });
    await prisma.workPractice.createMany({ data: practices });
    await prisma.workParty.createMany({ data: parties });
    const conflicts = (await api.get(`/subjects/${subject}`)).body.conflicts as Array<{ practice: string; against: { practice: string } }>;
    expect(conflicts).toHaveLength(500);
    expect(conflicts[0]).toMatchObject({ practice: 'P-0001', side: 'ours', against: { practice: 'P-0031', side: 'theirs' }, by: 'same_subject' });
    // A practice's parties say its own thirty, whole.
    expect((await api.get('/practices/P-0001/parties')).body.conflicts).toHaveLength(30);
  }, 60_000);
});

describe.skipIf(!onLocalFile)('the canary: a subject\'s name stays where a subject is read (spec §8)', () => {
  const CANARIES = ['Canarino Rossi', 'Canarina Verdi S.r.l.', 'Avv. Canarino Ferri', 'canarino.ferri@pec.example.invalid', 'Dott.ssa Canarina Neri', 'CNRRSS70A01H501Z', 'Via dei Canarini 12'];
  const has = (text: string) => /canarin|CNRRSS70A01H501Z/i.test(text);

  it('is in no key of the change log, in no refusal, and in no answer of events, proceedings, the events\' views or the alerts', async () => {
    const api = await lawyer();
    const self = await selfMember(api);
    const colleague = await addMember(api, 'Paolo Conti');
    const { practice, proceeding } = await made(api, { responsibleMemberId: self });
    const [rossi, verdi, ferri, neri] = [
      await addSubject(api, CANARIES[0], { taxCode: CANARIES[5], address: CANARIES[6] }),
      await addSubject(api, CANARIES[1], { kind: 'organisation' }),
      await addSubject(api, CANARIES[2], { pec: CANARIES[3] }),
      await addSubject(api, CANARIES[4]),
    ];
    await addParty(api, practice.code, rossi, 'client');
    await addParty(api, practice.code, verdi, 'counterparty');
    await addParty(api, practice.code, ferri, 'counterparty_lawyer');
    const judge = await addParty(api, practice.code, neri, 'judge', { proceeding: proceeding.code });
    await handEvent(api, proceeding.code, '2027-03-10', { type: 'deadline', responsibleMemberId: colleague });
    // Writes of every kind, so that the log has a row of each.
    const twin = await addSubject(api, 'Canarino Rossi (doppione)');
    expect((await api.post(`/subjects/${twin}/merge`, { into: rossi, version: 1, intoVersion: 1 })).status).toBe(200);
    expect((await api.patch(`/subjects/${verdi}`, { version: 1, name: 'Canarina Verdi S.p.A.' })).status).toBe(200);
    expect((await api.patch(`/parties/${judge.id}`, { version: judge.version, side: 'ours' })).status).toBe(200);

    // The log's keys name nobody: a subject's change is `subject` with no code, a party's is `party` with its practice's.
    const log = await prisma.workChange.findMany({ where: { entity: { in: ['subject', 'party'] } }, select: { entity: true, field: true, code: true, source: true, author: true } });
    expect(log.length).toBeGreaterThan(20);
    for (const row of log) expect(has(`${row.entity} ${row.field} ${row.code} ${row.source} ${row.author ?? ''}`)).toBe(false);
    expect(new Set(log.filter((row) => row.entity === 'subject').map((row) => row.code))).toEqual(new Set(['']));
    expect(new Set(log.filter((row) => row.entity === 'party').map((row) => row.code))).toEqual(new Set([practice.code]));

    // No refusal repeats a name, a tax code or an address.
    const refusals = [
      await api.post('/subjects', { kind: 'person', name: CANARIES[0], taxCode: 'CNRRSS70A01H501' }),
      await api.post('/subjects', { kind: 'person', name: CANARIES[0], address: `${CANARIES[6]} ${'x'.repeat(300)}` }),
      await api.patch(`/subjects/${rossi}`, { version: 99, name: CANARIES[0] }),
      await api.del(`/subjects/${rossi}?version=${(await card(api, rossi)).version}`),
      await api.post(`/practices/${practice.code}/parties`, { subjectId: rossi, role: 'client' }),
      await api.post(`/subjects/${rossi}/merge`, { into: rossi, version: 1, intoVersion: 1 }),
      await api.post('/practices', { client: CANARIES[0] }),
      await api.patch(`/proceedings/${proceeding.code}`, { version: proceeding.version, judge: CANARIES[4] }),
      await api.get(`/subjects?q=${encodeURIComponent(CANARIES[0])}&kind=ente`),
    ];
    expect(refusals.map((res) => res.status)).toEqual([400, 400, 409, 409, 409, 400, 400, 400, 400]);
    for (const res of refusals) expect(has(JSON.stringify(res.body))).toBe(false);

    // Events, proceedings, the views of events and the alerts name no subject. (A practice's own answers carry the
    // names of its first client and counterparty, on purpose: the app's lists show them.)
    const today = '2027-03-01';
    for (const route of ['/events', `/events?proceeding=${proceeding.code}`, '/proceedings', `/proceedings/${proceeding.code}`, `/views/week?today=${today}`, `/views/month?today=${today}`, `/views/acts?today=${today}`, `/views/alarms?today=${today}`, `/views/person/${colleague}?today=${today}`, `/views/area/judicial?today=${today}`, '/alerts', '/alerts/missed', '/status', '/tasks/assignees']) {
      const res = await api.get(route);
      expect({ route, status: res.status }).toEqual({ route, status: 200 });
      expect({ route, named: has(JSON.stringify(res.body)) }).toEqual({ route, named: false });
    }
    // Where a subject is read, it is there.
    expect(has(JSON.stringify((await api.get(`/practices/${practice.code}/parties`)).body))).toBe(true);
    expect((await api.get(`/practices/${practice.code}`)).body.parties).toEqual({ client: CANARIES[0], counterparty: 'Canarina Verdi S.p.A.' });
  });
});
