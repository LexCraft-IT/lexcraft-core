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
    expect(res.body).toEqual({ id: expect.any(String), name: 'avvocato', version: 1, self: expect.any(String), selfUnclaimed: false });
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

  it('refuses a member that names nobody, an unknown role or state, and a field it does not know', async () => {
    const api = await lawyer();
    const bad = [{ name: '-' }, { name: '' }, { name: 'Paolo\u0000Conti' }, { name: 'x'.repeat(301) }, { name: 'Paolo Conti', role: 'partner' }, { name: 'Paolo Conti', state: 'retired' }, { name: 'Paolo Conti', userId: api.user.id }, { name: 'Paolo Conti', claimPending: true }, { role: 'collaborator', name: undefined }];
    for (const body of bad) expect({ body, status: (await api.post('/members', { role: 'collaborator', ...body })).status }).toEqual({ body, status: 400 });
    expect(await prisma.workMember.count()).toBe(1);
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
    const { MEMBERS_STEP } = await import('./support');
    await upgradeWork(api.user.id, MEMBERS_STEP, () => undefined);
    const rows = await members(api);
    const id = (name: string) => rows.find((row) => row.name === name)!.id;
    return { api, practice, titolare: id('Titolare'), elena: id('Elena Marchetti'), paolo: id('Paolo Conti') };
  }

  it('asks once: the organisation says the self member is still to be claimed', async () => {
    const { api, titolare } = await unclaimed();
    expect(await org(api)).toMatchObject({ name: 'Studio', self: titolare, selfUnclaimed: true });
  });

  it('gives the member the account and makes it the owner; what named the made-up member names it, and that one goes', async () => {
    const { api, practice, titolare, elena } = await unclaimed();
    // What the lawyer did before he was asked is the made-up member's: a change, a group, a task.
    await api.patch('/practices/P-001', { version: (await api.get('/practices/P-001')).body.version, status: 'waiting' });
    const [group] = (await api.put('/groups', { groups: [{ name: 'Contenzioso', members: [titolare] }] })).body.groups as Array<{ id: string }>;
    await prisma.workPractice.update({ where: { id: practice.id }, data: { collaboratorMemberId: titolare } });
    const before = await prisma.workChange.count({ where: { authorMemberId: titolare } });
    expect(before).toBeGreaterThan(0);

    const claimed = await api.post(`/members/${elena}/claim`, { version: 1 });
    expect(claimed.status).toBe(200);
    expect(claimed.body).toMatchObject({ id: elena, name: 'Elena Marchetti', role: 'owner', isSelf: true, groups: [group.id], version: 2 });
    expect(await org(api)).toMatchObject({ self: elena, selfUnclaimed: false });
    expect((await members(api)).map((row) => `${row.name} ${row.role}${row.isSelf ? ' self' : ''}`)).toEqual(['Elena Marchetti owner self', 'Paolo Conti collaborator']);
    expect(await prisma.workMember.findUniqueOrThrow({ where: { id: titolare }, select: { userId: true, claimPending: true, deletedAt: true } })).toMatchObject({ userId: null, claimPending: false, deletedAt: expect.any(Date) });
    expect(await prisma.workMember.findUniqueOrThrow({ where: { id: elena }, select: { userId: true } })).toEqual({ userId: api.user.id });
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: practice.id }, select: { responsibleMemberId: true, collaboratorMemberId: true } })).toEqual({ responsibleMemberId: elena, collaboratorMemberId: elena });
    expect(await prisma.workChange.count({ where: { authorMemberId: titolare } })).toBe(0);
    expect(await prisma.workChange.count({ where: { authorMemberId: elena } })).toBeGreaterThanOrEqual(before);
    // From now on the lawyer writes as that member.
    await api.patch('/practices/P-001', { version: (await api.get('/practices/P-001')).body.version, status: 'active' });
    const last = await prisma.workChange.findFirstOrThrow({ where: { entity: 'practice', field: 'status', after: 'active' }, select: { authorMemberId: true } });
    expect(last.authorMemberId).toBe(elena);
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
    // The diary's line of the validation names the member, in its text: pseudonymisable, and the member's name is in
    // the list the pseudonymiser replaces (spec «Risks first»).
    const diary = await prisma.workDiaryEntry.findFirstOrThrow({ where: { kind: 'rule_validation' } });
    expect(diary.text).toBe(`Regola MIA-REGOLA-12 validata da ${CANARIES[1]}.`);
    expect(diary).toMatchObject({ author: null, authorMemberId: other.id });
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
