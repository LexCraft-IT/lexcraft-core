import { describe, expect, it } from 'vitest';
import { LOCAL_PROFILE } from '../../src/local/profile';
import { changesOf, lawyer, made, onLocalFile, prisma, type Lawyer } from './support';

/**
 * The firm (spec 2026-12-03-work-soggetti-members-design §3, §6): the organisation, the members, the groups, the claim
 * of the self member, and who writes in the change log. Every lawyer here has passed the gate of the members step
 * (tests/work/support.ts). Invented names only.
 */
const NO_ID = '00000000-0000-4000-8000-000000000000';

async function member(api: Lawyer, body: Record<string, unknown>) {
  const res = await api.post('/members', { role: 'collaborator', ...body });
  expect(res.status).toBe(201);
  return res.body as { id: string; name: string; version: number; role: string; state: string; position: number; isSelf: boolean; groups: string[] };
}
const org = async (api: Lawyer) => (await api.get('/org')).body as { id: string; name: string; version: number; self: string; selfUnclaimed: boolean };
const members = async (api: Lawyer, query = '') => (await api.get(`/members${query}`)).body.members as Array<{ id: string; name: string; role: string; state: string; position: number; isSelf: boolean; groups: string[]; version: number }>;

describe.skipIf(!onLocalFile)('the organisation', () => {
  it('is there after the gate, named after the account, with the self member who holds it', async () => {
    const api = await lawyer('avvocato');
    const res = await api.get('/org');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: expect.any(String), name: 'avvocato', version: 1, self: expect.any(String), selfUnclaimed: false,
      // The firm's accounting, as a new file starts it (spec 2026-12-13-work-contabilita-design §3.1).
      taxRegime: 'ordinary', generalExpensesBp: 1500, cpaBp: 400, vatBp: 2200, withholdingBp: 2000, billingMode: 'hourly', timeTracking: true,
    });
    expect(await members(api)).toEqual([expect.objectContaining({ id: res.body.self, name: 'avvocato', role: 'owner', state: 'active', isSelf: true, position: 0, groups: [] })]);
    expect(await prisma.workMember.findUniqueOrThrow({ where: { id: res.body.self }, select: { userId: true } })).toEqual({ userId: api.user.id });
  });

  it('in the desktop app is «Studio», and its self member «Titolare»: never the profile\'s constant', async () => {
    const api = await lawyer(LOCAL_PROFILE.username);
    expect((await org(api)).name).toBe('Studio');
    expect((await members(api)).map((row) => row.name)).toEqual(['Titolare']);
  });

  it('is renamed by the version it was read at; a name names somebody', async () => {
    const api = await lawyer();
    const before = await org(api);
    const renamed = await api.patch('/org', { name: '  Studio Marchetti e Conti ', version: before.version });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ id: before.id, name: 'Studio Marchetti e Conti', version: 2, self: before.self });
    expect((await api.patch('/org', { name: 'Altro', version: before.version })).body).toMatchObject({ error: 'version_conflict' });
    for (const name of ['', '   ', '-', '​', 'x'.repeat(301)]) expect({ name, status: (await api.patch('/org', { name, version: 2 })).status }).toEqual({ name, status: 400 });
    expect((await api.patch('/org', { name: 'x', version: 2, id: 'altro' })).status).toBe(400);
    expect((await org(api)).name).toBe('Studio Marchetti e Conti');
    // Logged without a code, never under its id or its name.
    expect(await changesOf('organisation', '')).toContainEqual(['name', 'avvocato', 'Studio Marchetti e Conti']);
  });

  it('is not there on a file the members step has not been through: the firm\'s routes say so, Work goes on', async () => {
    const api = await lawyer('avvocato', { gate: false });
    for (const route of ['/org', '/members', '/groups']) {
      const res = await api.get(route);
      expect({ route, status: res.status, error: res.body.error }).toEqual({ route, status: 409, error: 'members_pending' });
    }
    expect((await api.post('/members', { name: 'Paolo Conti', role: 'collaborator' })).status).toBe(409);
    expect((await api.get('/status')).status).toBe(200);
    expect(await prisma.workMember.count()).toBe(0);
  });
});

describe.skipIf(!onLocalFile)('the members', () => {
  it('are added in order, listed without the trashed ones, filtered by state', async () => {
    const api = await lawyer();
    const paolo = await member(api, { name: 'Paolo Conti' });
    const giulia = await member(api, { name: ' Avv. Giulia Sala ', shortName: 'Sala', email: 'giulia.sala@example.invalid', role: 'associate', state: 'invited' });
    expect(paolo).toMatchObject({ name: 'Paolo Conti', role: 'collaborator', state: 'active', position: 1, isSelf: false, groups: [], version: 1 });
    expect(giulia).toMatchObject({ name: 'Avv. Giulia Sala', role: 'associate', state: 'invited', position: 2 });
    expect((await members(api)).map((row) => `${row.position} ${row.name} ${row.role} ${row.state}${row.isSelf ? ' self' : ''}`)).toEqual([
      '0 avvocato owner active self', '1 Paolo Conti collaborator active', '2 Avv. Giulia Sala associate invited',
    ]);
    expect((await members(api, '?state=invited')).map((row) => row.name)).toEqual(['Avv. Giulia Sala']);
    expect((await api.get('/members?state=retired')).status).toBe(400);
    expect(await changesOf('member', '')).toEqual(expect.arrayContaining([['name', null, 'Paolo Conti'], ['role', null, 'associate'], ['email', null, 'giulia.sala@example.invalid']]));
  });

  it('keep what a lawyer signs with, checked as the address book checks it, and an empty box is no value', async () => {
    const api = await lawyer();
    const none = { title: null, taxCode: null, vatNumber: null, bar: null, address: null, phone: null, pec: null };
    const paolo = await member(api, { name: 'Paolo Conti' });
    expect(paolo).toMatchObject(none);
    const card = { title: 'Avv.', taxCode: 'CNTPLA80A01F205X', vatNumber: '12345678901', bar: 'Milano', address: 'via Roma 1, 20100 Milano', phone: '02 000000', pec: 'paolo.conti@pec.example.invalid' };
    const giulia = await member(api, { name: 'Giulia Sala', ...card, taxCode: ' cntpla80a01f205x ' });
    expect(giulia).toMatchObject(card);
    const changed = (await api.patch(`/members/${giulia.id}`, { bar: 'Roma', pec: '  ', version: 1 })).body;
    expect(changed).toMatchObject({ ...card, bar: 'Roma', pec: null, name: 'Giulia Sala', version: 2 });
    expect((await members(api)).find((row) => row.id === giulia.id)).toMatchObject({ bar: 'Roma', pec: null });
    for (const bad of [{ taxCode: 'CNTPLA' }, { vatNumber: '123' }, { title: 'x'.repeat(41) }, { address: 'x'.repeat(301) }]) {
      const res = await api.patch(`/members/${giulia.id}`, { ...bad, version: 2 });
      expect(res.status).toBe(400);
      expect(res.text).not.toContain('CNTPLA');
    }
  });

  it('refuses a member that names nobody, an unknown role or state, and a field it does not know', async () => {
    const api = await lawyer();
    const bad = [
      { name: '-' }, { name: '' }, { name: 'Paolo\u0000Conti' }, { name: 'x'.repeat(301) }, { name: 'Paolo Conti', role: 'partner' }, { name: 'Paolo Conti', state: 'retired' },
      { name: 'Paolo Conti', userId: api.user.id }, { name: 'Paolo Conti', claimPending: true }, { role: 'collaborator', name: undefined },
      // A short name names somebody too: the pseudonymiser replaces it, and an empty one or a dash would match everywhere.
      { name: 'Paolo Conti', shortName: '' }, { name: 'Paolo Conti', shortName: '-' }, { name: 'Paolo Conti', shortName: '   ' }, { name: 'Paolo Conti', shortName: '\u200b' }, { name: 'Paolo Conti', shortName: 'x'.repeat(101) },
    ];
    for (const body of bad) expect({ body, status: (await api.post('/members', { role: 'collaborator', ...body })).status }).toEqual({ body, status: 400 });
    expect(await prisma.workMember.count()).toBe(1);
    // None is kept as written, and no short name at all is fine.
    expect((await member(api, { name: 'Paolo Conti', shortName: ' Conti ' }))).toMatchObject({ shortName: 'Conti' });
    expect((await member(api, { name: 'Giulia Sala', shortName: null }))).toMatchObject({ shortName: null });
  });

  it('are changed by the version read; one who left stays, out of the active ones', async () => {
    const api = await lawyer();
    const paolo = await member(api, { name: 'Paolo Conti' });
    const left = await api.patch(`/members/${paolo.id}`, { version: paolo.version, state: 'left', shortName: 'Conti' });
    expect(left.status).toBe(200);
    expect(left.body).toMatchObject({ id: paolo.id, state: 'left', shortName: 'Conti', version: 2 });
    expect((await api.patch(`/members/${paolo.id}`, { version: paolo.version, role: 'trainee' })).body).toMatchObject({ error: 'version_conflict' });
    expect((await members(api, '?state=active')).map((row) => row.name)).toEqual(['avvocato']);
    expect((await members(api)).map((row) => row.name)).toEqual(['avvocato', 'Paolo Conti']);
    // The same values again change nothing, not even the version.
    expect((await api.patch(`/members/${paolo.id}`, { version: 2, state: 'left' })).body.version).toBe(2);
  });

  it('answers 404 for an id that is not one, is nobody\'s, or is in the trash', async () => {
    const api = await lawyer();
    const paolo = await member(api, { name: 'Paolo Conti' });
    for (const id of ['nobody', 'P-001', '1', `${NO_ID}x`, '%00', NO_ID]) {
      expect({ id, status: (await api.patch(`/members/${id}`, { version: 1, role: 'trainee' })).status }).toEqual({ id, status: 404 });
      expect({ id, status: (await api.del(`/members/${id}?version=1`)).status }).toEqual({ id, status: 404 });
      expect({ id, status: (await api.post(`/members/${id}/claim`, { version: 1 })).status }).toEqual({ id, status: 404 });
    }
    expect((await api.del(`/members/${paolo.id}?version=1`)).status).toBe(200);
    expect((await api.patch(`/members/${paolo.id}`, { version: 2, role: 'trainee' })).status).toBe(404);
  });

  it('the self member stays the owner, never leaves and is never trashed', async () => {
    const api = await lawyer();
    const self = (await members(api))[0];
    for (const change of [{ state: 'left' }, { role: 'associate' }]) {
      const res = await api.patch(`/members/${self.id}`, { version: self.version, ...change });
      expect({ change, status: res.status, error: res.body.error }).toEqual({ change, status: 409, error: 'self_member' });
    }
    expect((await api.del(`/members/${self.id}?version=${self.version}`)).body).toMatchObject({ error: 'self_member' });
    // What it may change: its name and how it is shown.
    const renamed = await api.patch(`/members/${self.id}`, { version: self.version, name: 'Avv. Elena Marchetti', shortName: 'Marchetti', role: 'owner' });
    expect(renamed.body).toMatchObject({ name: 'Avv. Elena Marchetti', shortName: 'Marchetti', role: 'owner', isSelf: true, version: 2 });
  });

  it('no account trashes another account\'s member, makes it leave or changes its role: that account would be left without one', async () => {
    const api = await lawyer('avvocato');
    const other = await lawyer('altro-avvocato');
    const theirs = (await org(other)).self;
    const row = (await members(api)).find((entry) => entry.id === theirs)!;
    expect(row).toMatchObject({ name: 'altro-avvocato', role: 'owner', isSelf: false });
    for (const change of [{ state: 'left' }, { state: 'invited' }, { role: 'staff' }]) {
      const res = await api.patch(`/members/${theirs}`, { version: row.version, ...change });
      expect({ change, status: res.status, error: res.body.error }).toEqual({ change, status: 409, error: 'self_member' });
    }
    const trashed = await api.del(`/members/${theirs}?version=${row.version}`);
    expect({ status: trashed.status, error: trashed.body.error }).toEqual({ status: 409, error: 'self_member' });
    // The other account still has its member, and still writes as it.
    expect(await org(other)).toMatchObject({ self: theirs });
    expect((await members(other)).find((entry) => entry.id === theirs)).toMatchObject({ isSelf: true, state: 'active', role: 'owner' });
  });

  it('an account whose member was trashed or made to leave by anything else gets it back, live and in the firm, at its next request', async () => {
    const api = await lawyer('avvocato');
    const self = (await org(api)).self;
    // Not through a route (none does it): the row, by hand.
    await prisma.workMember.update({ where: { id: self }, data: { deletedAt: new Date(), state: 'left' } });
    expect(await org(api)).toMatchObject({ self });
    expect(await prisma.workMember.findUniqueOrThrow({ where: { id: self }, select: { deletedAt: true, state: true, userId: true } })).toEqual({ deletedAt: null, state: 'active', userId: api.user.id });
    expect((await members(api)).map((entry) => entry.isSelf)).toEqual([true]);
  });

  it('a member a row names is not trashed: it leaves instead; one nobody names goes to the trash with its groups', async () => {
    const api = await lawyer();
    const paolo = await member(api, { name: 'Paolo Conti' });
    const giulia = await member(api, { name: 'Giulia Sala' });
    const groups = (await api.put('/groups', { groups: [{ name: 'Contenzioso', members: [paolo.id, giulia.id] }] })).body.groups as Array<{ id: string; members: string[] }>;
    const { practice } = await made(api);
    await prisma.workPractice.update({ where: { registerId_code: { registerId: (await prisma.workRegister.findFirstOrThrow()).id, code: practice.code } }, data: { collaboratorMemberId: paolo.id } });
    const refused = await api.del(`/members/${paolo.id}?version=${paolo.version}`);
    expect({ status: refused.status, error: refused.body.error }).toEqual({ status: 409, error: 'member_in_use' });
    expect((await api.patch(`/members/${paolo.id}`, { version: paolo.version, state: 'left' })).status).toBe(200);
    // A practice in the trash still names him: it may come back.
    await prisma.workPractice.updateMany({ data: { deletedAt: new Date() } });
    expect((await api.del(`/members/${paolo.id}?version=2`)).body).toMatchObject({ error: 'member_in_use' });

    const gone = await api.del(`/members/${giulia.id}?version=${giulia.version}`);
    expect(gone.body).toEqual({ id: giulia.id, version: 2 });
    expect((await members(api)).map((row) => row.name)).toEqual(['avvocato', 'Paolo Conti']);
    expect(((await api.get('/groups')).body.groups as Array<{ id: string; members: string[] }>)).toEqual([expect.objectContaining({ id: groups[0].id, members: [paolo.id] })]);
    expect((await api.del(`/members/${giulia.id}?version=2`)).status).toBe(404);
  });
});

describe.skipIf(!onLocalFile)('who writes', () => {
  it('every change a request makes is the self member\'s, with source app; another account\'s is its own', async () => {
    const api = await lawyer('avvocato');
    const self = (await org(api)).self;
    const { practice } = await made(api, { status: 'waiting' });
    await api.patch(`/practices/${practice.code}`, { version: practice.version, status: 'active' });
    const mine = await prisma.workChange.findMany({ where: { source: 'app' }, select: { authorMemberId: true, author: true, entity: true } });
    expect(mine.length).toBeGreaterThan(3);
    for (const change of mine) expect(change).toMatchObject({ authorMemberId: self, author: null });

    const other = await lawyer('altro-avvocato');
    const otherSelf = (await org(other)).self;
    expect(otherSelf).not.toBe(self);
    await made(other);
    const theirs = await prisma.workChange.findMany({ where: { register: { userId: other.user.id } }, select: { authorMemberId: true } });
    expect(theirs.length).toBeGreaterThan(0);
    for (const change of theirs) expect(change.authorMemberId).toBe(otherSelf);
    // The steps' own changes are nobody's.
    expect(await prisma.workChange.count({ where: { source: 'import', authorMemberId: { not: null } } })).toBe(0);
  });

  it('two requests at once never cross: each change is its own writer\'s', async () => {
    const one = await lawyer('primo');
    const two = await lawyer('secondo');
    const [a, b] = [(await org(one)).self, (await org(two)).self];
    await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 === 0 ? one : two).post('/practices', {})));
    for (const [api, self] of [[one, a], [two, b]] as const) {
      const rows = await prisma.workChange.findMany({ where: { entity: 'practice', register: { userId: api.user.id } }, select: { authorMemberId: true } });
      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows.map((row) => row.authorMemberId))).toEqual(new Set([self]));
    }
  });

  it('on a file the members step has not been through, a change is nobody\'s, as before', async () => {
    const api = await lawyer('avvocato', { gate: false });
    await made(api);
    expect(await prisma.workChange.count({ where: { authorMemberId: { not: null } } })).toBe(0);
    expect(await prisma.workChange.count()).toBeGreaterThan(0);
  });
});

describe.skipIf(!onLocalFile)('the groups', () => {
  type Group = { id: string; name: string; members: string[]; version: number };
  const groups = async (api: Lawyer) => (await api.get('/groups')).body.groups as Group[];

  it('are written as a set: new ones, changed ones by their version, the ones left out to the trash', async () => {
    const api = await lawyer();
    const paolo = await member(api, { name: 'Paolo Conti' });
    const giulia = await member(api, { name: 'Giulia Sala' });
    expect(await groups(api)).toEqual([]);
    const first = (await api.put('/groups', { groups: [{ name: 'Contenzioso', members: [paolo.id, giulia.id, paolo.id] }, { name: 'Societario', members: [] }] })).body.groups as Group[];
    // By name; a group's members in the firm's order of members, whatever order they were sent in, each once.
    expect(first).toEqual([
      { id: expect.any(String), name: 'Contenzioso', members: [paolo.id, giulia.id], version: 1 },
      { id: expect.any(String), name: 'Societario', members: [], version: 1 },
    ]);
    expect(((await api.put('/groups', { groups: [{ id: first[0].id, version: 1, name: 'Contenzioso', members: [giulia.id, paolo.id] }, { id: first[1].id, version: 1, name: 'Societario', members: [] }] })).body.groups as Group[])).toEqual(first);
    // A member's groups travel with the member.
    expect((await members(api)).find((row) => row.id === paolo.id)?.groups).toEqual([first[0].id]);

    // Renamed and one member less; the second left out; a third new.
    const second = await api.put('/groups', { groups: [{ id: first[0].id, version: 1, name: 'Contenzioso civile', members: [giulia.id] }, { name: 'Lavoro', members: [paolo.id] }] });
    expect(second.status).toBe(200);
    expect(second.body.groups).toEqual([
      { id: first[0].id, name: 'Contenzioso civile', members: [giulia.id], version: 2 },
      { id: expect.any(String), name: 'Lavoro', members: [paolo.id], version: 1 },
    ]);
    expect(await prisma.workGroup.count({ where: { deletedAt: { not: null } } })).toBe(1);
    // The same set again writes nothing.
    const third = await api.put('/groups', { groups: second.body.groups });
    expect(third.body.groups).toEqual(second.body.groups);
    // The log names a group without a code, and its members by how many: never a member's id.
    const logged = await prisma.workChange.findMany({ where: { entity: 'group' }, select: { code: true, field: true, before: true, after: true } });
    expect(logged.every((row) => row.code === '')).toBe(true);
    expect(logged).toContainEqual({ code: '', field: 'members', before: '2', after: '1' });
    for (const row of logged) for (const id of [paolo.id, giulia.id]) expect(`${row.before}|${row.after}`).not.toContain(id);
  });

  it('holds a group once and a name once, as the lists do', async () => {
    const api = await lawyer();
    const [group] = (await api.put('/groups', { groups: [{ name: 'Contenzioso', members: [] }] })).body.groups as Group[];
    const twice = [
      [{ name: 'Societario', members: [] }, { name: 'Societario', members: [] }],
      [{ name: 'Societario', members: [] }, { name: ' societario ', members: [] }],
      [{ id: group.id, version: 1, name: 'Contenzioso', members: [] }, { name: 'CONTENZIOSO', members: [] }],
      [{ id: group.id, version: 1, name: 'Uno', members: [] }, { id: group.id, version: 1, name: 'Due', members: [] }],
    ];
    for (const groups of twice) expect({ groups, status: (await api.put('/groups', { groups })).status }).toEqual({ groups, status: 400 });
    expect(await groups(api)).toEqual([group]);
  });

  it('refuses a stale version, an unknown group, a member that is not one, a name that names nobody', async () => {
    const api = await lawyer();
    const paolo = await member(api, { name: 'Paolo Conti' });
    const [group] = (await api.put('/groups', { groups: [{ name: 'Contenzioso', members: [paolo.id] }] })).body.groups as Group[];
    expect((await api.put('/groups', { groups: [{ id: group.id, version: 7, name: 'Altro', members: [] }] })).body).toMatchObject({ error: 'version_conflict' });
    expect((await api.put('/groups', { groups: [{ id: NO_ID, version: 1, name: 'Altro', members: [] }] })).status).toBe(404);
    expect((await api.put('/groups', { groups: [{ id: group.id, version: 1, name: 'Contenzioso', members: [NO_ID] }] })).status).toBe(400);
    for (const bad of [{ name: '-', members: [] }, { name: 'Gruppo', members: ['nobody'] }, { id: group.id, name: 'Senza versione', members: [] }, { name: 'Gruppo' }]) {
      expect({ bad, status: (await api.put('/groups', { groups: [bad] })).status }).toEqual({ bad, status: 400 });
    }
    // Nothing of a refused set is written: one transaction.
    expect(await groups(api)).toEqual([group]);
  });

  it('a group a live practice is visible to is not left out; one of a practice in the trash is', async () => {
    const api = await lawyer();
    const [group] = (await api.put('/groups', { groups: [{ name: 'Contenzioso', members: [] }] })).body.groups as Group[];
    const { practice } = await made(api);
    await prisma.workPractice.updateMany({ where: { code: practice.code }, data: { visibility: 'group', groupId: group.id } });
    const refused = await api.put('/groups', { groups: [] });
    expect({ status: refused.status, error: refused.body.error }).toEqual({ status: 409, error: 'group_in_use' });
    expect(await groups(api)).toHaveLength(1);
    await prisma.workPractice.updateMany({ where: { code: practice.code }, data: { deletedAt: new Date() } });
    expect((await api.put('/groups', { groups: [] })).body.groups).toEqual([]);
  });
});

describe.skipIf(!onLocalFile)('«Quale di questi nomi sei tu?»: the claim', () => {
  /** A firm with several written names, none the account's: the step made up the self member, to be claimed. */
  async function unclaimed() {
    const { lawyer: plain } = await import('./support');
    const api = await plain(LOCAL_PROFILE.username, { gate: false });
    await api.get('/status');
    const register = await prisma.workRegister.findFirstOrThrow();
    const dossier = await prisma.dossier.create({ data: { name: 'Pratica', userId: api.user.id, kind: 'lavoro' } });
    const practice = await prisma.workPractice.create({ data: { registerId: register.id, dossierId: dossier.id, code: 'P-001', responsible: 'Elena Marchetti', collaborator: 'Paolo Conti' } });
    const { upgradeWork } = await import('../../src/work/upgrade/startup');
    await upgradeWork(api.user.id, undefined, () => undefined);
    const rows = await members(api);
    const id = (name: string) => rows.find((row) => row.name === name)!.id;
    return { api, practice, titolare: id('Titolare'), elena: id('Elena Marchetti'), paolo: id('Paolo Conti') };
  }

  it('asks once: the organisation says the self member is still to be claimed', async () => {
    const { api, titolare } = await unclaimed();
    expect(await org(api)).toMatchObject({ name: 'Studio', self: titolare, selfUnclaimed: true });
  });

  it('moves the time written under the made-up member to the one that is claimed, each entry logged in its register', async () => {
    const { api, titolare, elena } = await unclaimed();
    // Before the lawyer says who he is, what he writes is the made-up member's.
    const before = (await api.post('/entries', { kind: 'time', practice: 'P-001', date: '2027-03-10', minutes: 60, description: 'Colloquio' })).body;
    expect(before.member).toMatchObject({ id: titolare });
    expect((await api.post(`/members/${elena}/claim`, { version: 1 })).status).toBe(200);
    const after = (await api.get('/entries?scope=mine')).body.entries;
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: before.id, member: { id: elena, name: 'Elena Marchetti' }, version: 2 });
    expect((await api.get('/views/hours?from=2027-03-10&to=2027-03-10&scope=mine')).body.totalMinutes).toBe(60);
    expect(await prisma.workEntry.count({ where: { memberId: titolare } })).toBe(0);
    expect(await prisma.workChange.findFirstOrThrow({ where: { entity: 'entry', field: 'memberId', after: elena }, select: { code: true, before: true } })).toEqual({ code: 'P-001', before: titolare });
  });

  it('gives the member the account and makes it the owner; the made-up member goes to the trash', async () => {
    const { api, titolare, elena } = await unclaimed();
    const [group] = (await api.put('/groups', { groups: [{ name: 'Contenzioso', members: [titolare] }] })).body.groups as Array<{ id: string }>;
    const claimed = await api.post(`/members/${elena}/claim`, { version: 1 });
    expect(claimed.status).toBe(200);
    expect(claimed.body).toMatchObject({ id: elena, name: 'Elena Marchetti', role: 'owner', state: 'active', isSelf: true, groups: [group.id], version: 2 });
    expect(await org(api)).toMatchObject({ self: elena, selfUnclaimed: false });
    expect((await members(api)).map((row) => `${row.name} ${row.role}${row.isSelf ? ' self' : ''}`)).toEqual(['Elena Marchetti owner self', 'Paolo Conti collaborator']);
    expect(await prisma.workMember.findUniqueOrThrow({ where: { id: titolare }, select: { userId: true, claimPending: true, deletedAt: true } })).toMatchObject({ userId: null, claimPending: false, deletedAt: expect.any(Date) });
    expect(await prisma.workMember.findUniqueOrThrow({ where: { id: elena }, select: { userId: true } })).toEqual({ userId: api.user.id });
    // From now on the lawyer writes as that member.
    await api.patch('/practices/P-001', { version: (await api.get('/practices/P-001')).body.version, status: 'waiting' });
    const last = await prisma.workChange.findFirstOrThrow({ where: { entity: 'practice', field: 'status', after: 'waiting' }, select: { authorMemberId: true } });
    expect(last.authorMemberId).toBe(elena);
  });

  it('moves everything that named the made-up member: a practice, an event, a diary entry, a rule, a task, each with its row in the log', async () => {
    const { api, titolare, elena, paolo } = await unclaimed();
    // What the lawyer did before he was asked is the made-up member's, in every place a member is named.
    const card = (await api.get('/practices/P-001')).body;
    expect((await api.patch('/practices/P-001', { version: card.version, collaboratorMemberId: titolare })).status).toBe(200);
    const second = await api.post('/practices', { responsibleMemberId: titolare, collaboratorMemberId: paolo });
    const proceeding = await api.post('/proceedings', { practice: second.body.code });
    const event = await api.post('/events', { proceeding: proceeding.body.code, type: 'hearing', title: 'Udienza', date: '2027-03-10', responsibleMemberId: titolare });
    const entry = await api.post('/diary', { practice: second.body.code, text: 'Sentito il cliente' });
    expect(entry.body.author).toMatchObject({ id: titolare });
    await api.post('/rules', { code: 'MIA-REGOLA-12', description: 'Un termine dello studio', reference: 'prassi', direction: 'forward', quantity: 12, unit: 'days', summerSuspension: true, holidayPolicy: 'extend', saturdayIsHoliday: true, followsPostponement: false });
    expect((await api.post('/rules/MIA-REGOLA-12/validate', { version: 1 })).body.rule.validatedBy).toMatchObject({ id: titolare });
    const [template] = (await api.put('/task-templates', { templates: [{ eventType: 'hearing', title: 'Preparare le note', daysBefore: 5 }] })).body.templates;
    const task = (await api.post(`/events/${event.body.code}/tasks`, { proposals: [{ template: template.id }] })).body.tasks[0];
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id }, select: { workAssigneeMemberId: true, assigneeId: true } })).toEqual({ workAssigneeMemberId: titolare, assigneeId: api.user.id });
    const written = await prisma.workChange.count({ where: { authorMemberId: titolare } });
    expect(written).toBeGreaterThan(10);
    const versions = { practice: (await api.get('/practices/P-001')).body.version, second: (await api.get(`/practices/${second.body.code}`)).body.version, event: (await api.get(`/events/${event.body.code}`)).body.version };

    expect((await api.post(`/members/${elena}/claim`, { version: 1 })).status).toBe(200);

    // Nothing names the made-up member any more; every place names the claimed one.
    const named = { practices: await prisma.workPractice.count({ where: { OR: [{ responsibleMemberId: titolare }, { collaboratorMemberId: titolare }] } }), events: await prisma.workEvent.count({ where: { responsibleMemberId: titolare } }), diary: await prisma.workDiaryEntry.count({ where: { authorMemberId: titolare } }), rules: await prisma.workRule.count({ where: { validatedByMemberId: titolare } }), tasks: await prisma.task.count({ where: { workAssigneeMemberId: titolare } }), changes: await prisma.workChange.count({ where: { authorMemberId: titolare } }) };
    expect(named).toEqual({ practices: 0, events: 0, diary: 0, rules: 0, tasks: 0, changes: 0 });
    expect((await api.get('/practices/P-001')).body).toMatchObject({ responsible: { id: elena }, collaborator: { id: elena }, version: versions.practice + 1 });
    expect((await api.get(`/practices/${second.body.code}`)).body).toMatchObject({ responsible: { id: elena }, collaborator: { id: paolo }, version: versions.second + 1 });
    expect((await api.get(`/events/${event.body.code}`)).body).toMatchObject({ responsible: { id: elena }, version: versions.event + 1, openTasks: [{ id: task.id, assignee: { id: elena } }] });
    expect((await api.get(`/diary?practice=${second.body.code}`)).body.entries.map((row: { author: { id: string } }) => row.author.id)).toEqual([elena]);
    expect((await api.get('/rules/MIA-REGOLA-12')).body.validatedBy).toMatchObject({ id: elena });
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id }, select: { workAssigneeMemberId: true, assigneeId: true } })).toEqual({ workAssigneeMemberId: elena, assigneeId: api.user.id });

    // Each move is a row of the log, under the row's own code, written by the claimed member.
    const moves = await prisma.workChange.findMany({ where: { before: titolare, after: elena }, select: { entity: true, code: true, field: true, authorMemberId: true, source: true } });
    expect(moves.map((row) => `${row.entity} ${row.code} ${row.field}`).sort()).toEqual([
      `diary ${second.body.code} authorMemberId`, `event ${event.body.code} responsibleMemberId`, 'practice P-001 collaboratorMemberId',
      `practice ${second.body.code} responsibleMemberId`, 'rule MIA-REGOLA-12 validatedByMemberId',
    ].sort());
    for (const row of moves) expect(row).toMatchObject({ authorMemberId: elena, source: 'app' });
    // The rows the account wrote before it had a name are the claimed member's, and the log says how many moved.
    expect(await changesOf('member', '')).toEqual(expect.arrayContaining([['changesTakenOver', '0', String(written)]]));
    expect(await prisma.workChange.count({ where: { authorMemberId: elena } })).toBeGreaterThan(written);
  });

  it('tells another account\'s register of what it moved there: its row, its version, and a line in its own log', async () => {
    const { api, titolare, elena } = await unclaimed();
    // Another account of the same file named the made-up member on a practice of its own register.
    const other = await lawyer('altro-avvocato');
    const theirs = await other.post('/practices', { responsibleMemberId: titolare });
    expect(theirs.status).toBe(201);
    const register = await prisma.workRegister.findFirstOrThrow({ where: { userId: other.user.id } });
    const before = await prisma.workChange.count({ where: { registerId: register.id } });
    expect((await api.post(`/members/${elena}/claim`, { version: 1 })).status).toBe(200);
    // The member is the firm's: the practice names the claimed one, and its owner reads why in his own log.
    const after = (await other.get(`/practices/${theirs.body.code}`)).body;
    expect(after).toMatchObject({ responsible: { id: elena }, version: theirs.body.version + 1 });
    const logged = await prisma.workChange.findMany({ where: { registerId: register.id, field: 'responsibleMemberId', after: elena }, select: { entity: true, code: true, before: true, authorMemberId: true } });
    expect(logged).toEqual([{ entity: 'practice', code: theirs.body.code, before: titolare, authorMemberId: elena }]);
    expect(await prisma.workChange.count({ where: { registerId: register.id } })).toBe(before + 1);
    // A save with the version he had read before is told that the card changed, as for any other change.
    expect((await other.patch(`/practices/${theirs.body.code}`, { version: theirs.body.version, notes: 'x' })).body).toMatchObject({ error: 'version_conflict' });
    expect((await other.patch(`/practices/${theirs.body.code}`, { version: after.version, notes: 'x' })).status).toBe(200);
  });

  it.each(['left', 'invited'])('a member written as «%s» who claims is in the firm: at the keyboard, he is neither', async (state) => {
    const { api, paolo } = await unclaimed();
    const row = (await members(api)).find((entry) => entry.id === paolo)!;
    expect((await api.patch(`/members/${paolo}`, { version: row.version, state })).status).toBe(200);
    const claimed = await api.post(`/members/${paolo}/claim`, { version: row.version + 1 });
    expect(claimed.status).toBe(200);
    expect(claimed.body).toMatchObject({ id: paolo, state: 'active', role: 'owner', isSelf: true });
    expect((await members(api, '?state=active')).map((entry) => entry.id)).toContain(paolo);
    // And he can be given a practice and sign a note, as the self member must.
    expect((await api.post('/practices', { responsibleMemberId: paolo })).status).toBe(201);
    expect((await api.post('/diary', { practice: 'P-001', text: 'Nota', authorMemberId: paolo })).status).toBe(201);
    expect(await changesOf('member', '')).toEqual(expect.arrayContaining([['state', state, 'active']]));
  });

  it('the tasks the claimed member already had become the account\'s: the planner\'s own column follows the member', async () => {
    const { api, elena } = await unclaimed();
    // P-001 is Elena's: its hearing's task is hers, and she has no account yet.
    const proceeding = await api.post('/proceedings', { practice: 'P-001' });
    const event = await api.post('/events', { proceeding: proceeding.body.code, type: 'hearing', title: 'Udienza', date: '2027-03-10' });
    const [template] = (await api.put('/task-templates', { templates: [{ eventType: 'hearing', title: 'Preparare le note', daysBefore: 5 }] })).body.templates;
    const task = (await api.post(`/events/${event.body.code}/tasks`, { proposals: [{ template: template.id }] })).body.tasks[0];
    const row = () => prisma.task.findUniqueOrThrow({ where: { id: task.id }, select: { workAssigneeMemberId: true, assigneeId: true } });
    expect(await row()).toEqual({ workAssigneeMemberId: elena, assigneeId: null });
    expect((await api.post(`/members/${elena}/claim`, { version: 1 })).status).toBe(200);
    expect(await row()).toEqual({ workAssigneeMemberId: elena, assigneeId: api.user.id });
    expect((await api.get('/tasks/assignees?scope=mine')).body.assignees).toEqual([{ task: task.id, assignee: expect.objectContaining({ id: elena }) }]);
  });

  it('is asked once: a second claim is refused, and so is one on a file with nothing to claim', async () => {
    const { api, elena, paolo } = await unclaimed();
    expect((await api.post(`/members/${elena}/claim`, { version: 1 })).status).toBe(200);
    const again = await api.post(`/members/${paolo}/claim`, { version: 1 });
    expect({ status: again.status, error: again.body.error }).toEqual({ status: 409, error: 'self_member' });
    expect((await org(api)).self).toBe(elena);

    const settled = await lawyer('avvocato');
    const other = await member(settled, { name: 'Paolo Conti' });
    expect((await settled.post(`/members/${other.id}/claim`, { version: other.version })).body).toMatchObject({ error: 'self_member' });
  });

  it('«nessuno di questi»: the lawyer names the made-up member himself, and nothing is left to claim', async () => {
    const { api, titolare } = await unclaimed();
    const named = await api.patch(`/members/${titolare}`, { version: 1, name: 'Avv. Lucia Gallo' });
    expect(named.body).toMatchObject({ id: titolare, name: 'Avv. Lucia Gallo', isSelf: true, role: 'owner' });
    expect(await org(api)).toMatchObject({ self: titolare, selfUnclaimed: false });
    // And «sono io» on the member that already holds the account answers the question too.
    const { api: second, titolare: madeUp } = await (async () => {
      await prisma.workMember.update({ where: { id: titolare }, data: { claimPending: true } });
      return { api, titolare };
    })();
    const version = (await members(second)).find((row) => row.id === madeUp)!.version;
    expect((await second.post(`/members/${madeUp}/claim`, { version })).body).toMatchObject({ id: madeUp, isSelf: true });
    expect((await org(second)).selfUnclaimed).toBe(false);
  });

  it('names the version it read, and never takes a member that holds another account', async () => {
    const { api, elena } = await unclaimed();
    expect((await api.post(`/members/${elena}/claim`, { version: 9 })).body).toMatchObject({ error: 'version_conflict' });
    expect((await api.post(`/members/${elena}/claim`, {})).status).toBe(400);
    const other = await lawyer('altro-avvocato');
    const otherSelf = (await org(other)).self;
    const taken = await api.post(`/members/${otherSelf}/claim`, { version: 1 });
    expect({ status: taken.status, error: taken.body.error }).toEqual({ status: 409, error: 'self_member' });
    expect(await prisma.workMember.findUniqueOrThrow({ where: { id: otherSelf }, select: { userId: true } })).toEqual({ userId: other.user.id });
  });
});

/**
 * The canary (spec 2026-12-03-work-soggetti-members-design §8): a member's name is for the app's own pages, where an
 * answer names who answers for a row. It is never in what the mirror could carry of the change log (the entity, the
 * code, the field, the source), never in a refusal, and never in the alerts' line to the shell
 * (tests/work/noticeJob.test.ts has that one).
 */
describe.skipIf(!onLocalFile)('the canary: a member\'s name stays in the names', () => {
  const CANARIES = ['Canarina Marchetti', 'Canarino Conti', 'Gruppo Canarini', 'Studio Canarino'];
  const has = (text: string) => CANARIES.some((canary) => text.toLowerCase().includes(canary.toLowerCase()) || text.toLowerCase().includes('canarin'));

  it('is never in the log\'s entity, code, field or source, and a row without a code logs an empty one, never an id', async () => {
    const api = await lawyer('avvocato');
    const self = (await org(api)).self;
    await api.patch('/org', { name: CANARIES[3], version: 1 });
    await api.patch(`/members/${self}`, { version: 1, name: CANARIES[0] });
    const other = await member(api, { name: CANARIES[1] });
    await api.put('/groups', { groups: [{ name: CANARIES[2], members: [self, other.id] }] });
    const { practice, proceeding } = await made(api, { responsibleMemberId: self, collaboratorMemberId: other.id });
    const event = await api.post('/events', { proceeding: proceeding.code, type: 'hearing', title: 'Udienza', date: '2027-03-10', responsibleMemberId: other.id });
    expect(event.status).toBe(201);
    await api.post('/diary', { practice: practice.code, text: 'Nota', authorMemberId: other.id });
    const rule = await api.post('/rules', { code: 'MIA-REGOLA-12', description: 'Un termine dello studio', reference: 'prassi', direction: 'forward', quantity: 12, unit: 'days', summerSuspension: true, holidayPolicy: 'extend', saturdayIsHoliday: true, followsPostponement: false });
    expect(rule.status).toBe(201);
    expect((await api.post('/events', { proceeding: proceeding.code, type: 'deadline', title: 'Termine', origin: event.body.code, rule: 'MIA-REGOLA-12' })).status).toBe(201);
    expect((await api.post('/rules/MIA-REGOLA-12/validate', { version: 1, validatedByMemberId: other.id })).status).toBe(200);
    await api.patch(`/members/${other.id}`, { version: other.version, state: 'left' });

    const rows = await prisma.workChange.findMany({ select: { entity: true, code: true, field: true, source: true, before: true, after: true } });
    expect(rows.length).toBeGreaterThan(20);
    const ids = [self, other.id];
    for (const row of rows) {
      const mirrored = `${row.entity}|${row.code}|${row.field}|${row.source}`;
      expect({ mirrored, named: has(mirrored), id: ids.some((id) => mirrored.includes(id)) || /[0-9a-f]{8}-[0-9a-f]{4}-/.test(mirrored) }).toEqual({ mirrored, named: false, id: false });
    }
    // The names are where they belong: in the values, which are never mirrored.
    expect(rows.some((row) => row.entity === 'member' && row.code === '' && row.after === CANARIES[1])).toBe(true);
    // The diary's line of the validation does not name the member in its text, which the mirror would pseudonymise by
    // the names the firm has now: who validated is the entry's author, an id that never leaves the computer.
    const diary = await prisma.workDiaryEntry.findFirstOrThrow({ where: { kind: 'rule_validation' } });
    expect(diary.text).toBe('Regola MIA-REGOLA-12 validata.');
    expect(diary).toMatchObject({ author: null, authorMemberId: other.id });
    // No text the app writes by itself carries a member's name.
    const texts = await prisma.workDiaryEntry.findMany({ select: { text: true } });
    for (const row of texts.filter((entry) => entry.text !== 'Nota')) expect({ text: row.text, named: has(row.text) }).toEqual({ text: row.text, named: false });
  });

  it('is never in a refusal: a body, a path or a query with a name in it is answered in fixed words', async () => {
    const api = await lawyer('avvocato');
    const other = await member(api, { name: CANARIES[1] });
    const refusals = [
      await api.post('/members', { name: `${CANARIES[0]}\u0000`, role: 'collaborator' }),
      await api.post('/members', { name: CANARIES[0], role: CANARIES[1] }),
      await api.post('/members', { name: CANARIES[0], role: 'collaborator', nickname: CANARIES[1] }),
      await api.patch(`/members/${other.id}`, { version: 99, name: CANARIES[0] }),
      await api.patch(`/members/${encodeURIComponent(CANARIES[0])}`, { version: 1, name: CANARIES[1] }),
      await api.get(`/members?state=${encodeURIComponent(CANARIES[0])}`),
      await api.put('/groups', { groups: [{ name: CANARIES[2], members: [CANARIES[0]] }] }),
      await api.patch('/org', { name: CANARIES[3], version: 99 }),
      await api.post('/practices', { responsible: CANARIES[0] }),
      await api.post('/practices', { responsibleMemberId: CANARIES[0] }),
      await api.get(`/views/person/${encodeURIComponent(CANARIES[0])}`),
      await api.post(`/members/${other.id}/claim`, { version: other.version, name: CANARIES[0] }),
      await api.post('/diary', { practice: 'P-001', text: 'Nota', author: CANARIES[0] }),
    ];
    for (const refusal of refusals) {
      expect(refusal.status).toBeGreaterThanOrEqual(400);
      expect(refusal.status).toBeLessThan(500);
      expect({ body: refusal.text, named: has(refusal.text) }).toEqual({ body: refusal.text, named: false });
    }
  });
});
