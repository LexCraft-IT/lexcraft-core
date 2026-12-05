import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_PROFILE } from '../../src/local/profile';
import { CATALOGUE } from '../../src/work/terms/catalogue';
import { LOCAL_ACCOUNT_NAME } from '../../src/work/upgrade/membersFromNames';
import { onLocalFile, prisma } from './support';
import { census, diaryRow, eventRow, expectNoNameInLogKeys, ground, imported, person, practiceRow, proceedingRow, ruleRow, upgrade } from './upgradeSupport';

/**
 * The step `members_from_names` (spec 2026-12-03-work-soggetti-members-design §4, §8 «Steps», G-666): the names a
 * firm wrote as text become its members. Run here by hand: nothing switches it on yet (tests/work/upgrades.test.ts).
 */
const STEP = ['members_from_names'] as const;
const members = () => prisma.workMember.findMany({ orderBy: [{ position: 'asc' }], select: { name: true, role: true, state: true, userId: true, claimPending: true, position: true, shortName: true, email: true, deletedAt: true } });

afterEach(() => vi.restoreAllMocks());

describe.skipIf(!onLocalFile)('members_from_names: who the self member is', () => {
  it('no name written anywhere: the organisation and one member, both named after the account, who is the owner', async () => {
    const at = await ground('avvocato');
    const { ran, reports } = await upgrade(at, STEP);
    expect(ran).toEqual(['members_from_names']);
    expect(await prisma.workOrganisation.findMany({ select: { name: true, version: true } })).toEqual([{ name: 'avvocato', version: 1 }]);
    expect(await members()).toEqual([{ name: 'avvocato', role: 'owner', state: 'active', userId: at.userId, claimPending: false, position: 0, shortName: null, email: null, deletedAt: null }]);
    expect(reports).toEqual(['work upgrade members_from_names: organisations=1 members=1 practices=0 events=0 diary=0 rules=0 listItems=0']);
    expect(await imported()).toEqual([`member  name ∅ avvocato`, `member  role ∅ owner`, `member  userId ∅ ${at.userId}`, 'organisation  name ∅ avvocato'].sort());
  });

  it('exactly one name: a lawyer alone is that name, whatever the account is called (G-666)', async () => {
    const at = await ground('avvocato');
    const practice = await practiceRow(at, 'P-001', { responsible: 'Elena Marchetti' });
    const proceeding = await proceedingRow(at, practice.id, 'P-001-A');
    // The same name, as another hand wrote it: one name still.
    const event = await eventRow(at, proceeding.id, 'E-0001', { responsible: '  elena MARCHETTI ' });
    await upgrade(at, STEP);
    const list = await members();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'Elena Marchetti', role: 'owner', userId: at.userId, claimPending: false, position: 0 });
    const self = await prisma.workMember.findFirstOrThrow();
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: practice.id } })).toMatchObject({ responsibleMemberId: self.id, collaboratorMemberId: null, responsible: 'Elena Marchetti', version: 2 });
    expect(await prisma.workEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({ responsibleMemberId: self.id, responsible: '  elena MARCHETTI ', version: 2 });
    expect((await prisma.workOrganisation.findFirstOrThrow()).name).toBe('avvocato');
  });

  it('several names, one of them the account\'s: that one is the self member, the others collaborators', async () => {
    const at = await ground('marchetti');
    await person('Paolo Conti', 0);
    await person('MARCHETTI', 1);
    await person('Giulia Sala', 2);
    await upgrade(at, STEP);
    expect((await members()).map(({ name, role, userId, claimPending, position }) => ({ name, role, userId, claimPending, position }))).toEqual([
      { name: 'MARCHETTI', role: 'owner', userId: at.userId, claimPending: false, position: 0 },
      { name: 'Paolo Conti', role: 'collaborator', userId: null, claimPending: false, position: 1 },
      { name: 'Giulia Sala', role: 'collaborator', userId: null, claimPending: false, position: 2 },
    ]);
  });

  it('several names and none the account\'s: a self member named after the account, marked to be claimed', async () => {
    const at = await ground('avvocato');
    const practice = await practiceRow(at, 'P-001', { responsible: 'Elena Marchetti', collaborator: 'Paolo Conti' });
    await upgrade(at, STEP);
    expect((await members()).map(({ name, role, userId, claimPending, position }) => ({ name, role, userId, claimPending, position }))).toEqual([
      { name: 'avvocato', role: 'owner', userId: at.userId, claimPending: true, position: 0 },
      { name: 'Elena Marchetti', role: 'collaborator', userId: null, claimPending: false, position: 1 },
      { name: 'Paolo Conti', role: 'collaborator', userId: null, claimPending: false, position: 2 },
    ]);
    // The placeholder answers for nothing: the practice names the two people it named.
    const byName = new Map((await prisma.workMember.findMany()).map((member) => [member.name, member.id]));
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: practice.id } })).toMatchObject({ responsibleMemberId: byName.get('Elena Marchetti'), collaboratorMemberId: byName.get('Paolo Conti'), version: 2 });
  });

  it('never gives the account a second member, if it has one already, and no name a second member', async () => {
    const at = await ground('avvocato');
    const organisation = await prisma.workOrganisation.create({ data: { name: 'Studio Marchetti' } });
    const holder = await prisma.workMember.create({ data: { organisationId: organisation.id, name: 'Elena Marchetti', role: 'owner', userId: at.userId } });
    const known = await prisma.workMember.create({ data: { organisationId: organisation.id, name: 'Giulia Sala', role: 'trainee', position: 1 } });
    await person('Paolo Conti');
    await person('GIULIA SALA', 1);
    // The member the account has is the member of its name, and so is one that is there without an account.
    const practice = await practiceRow(at, 'P-001', { responsible: 'elena marchetti', collaborator: 'Giulia Sala' });
    const { reports } = await upgrade(at, STEP);
    expect(await prisma.workOrganisation.count()).toBe(1);
    expect((await members()).map(({ name, role, userId }) => ({ name, role, userId }))).toEqual([
      { name: 'Elena Marchetti', role: 'owner', userId: at.userId },
      { name: 'Giulia Sala', role: 'trainee', userId: null },
      { name: 'Paolo Conti', role: 'collaborator', userId: null },
    ]);
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: practice.id } })).toMatchObject({ responsibleMemberId: holder.id, collaboratorMemberId: known.id });
    expect(reports[0]).toMatch(/organisations=0 members=1 practices=1 /);
  });

  it('gives the account to a member that is there under the self member\'s name, without making another', async () => {
    const at = await ground('avvocato');
    const organisation = await prisma.workOrganisation.create({ data: { name: 'Studio Marchetti' } });
    const known = await prisma.workMember.create({ data: { organisationId: organisation.id, name: 'Elena Marchetti', role: 'associate' } });
    await practiceRow(at, 'P-001', { responsible: 'Elena Marchetti' });
    await upgrade(at, STEP);
    // One name, so the self member: the one that is there, now the owner with the account.
    expect(await prisma.workMember.findMany({ select: { id: true, name: true, role: true, userId: true, claimPending: true, version: true } })).toEqual([
      { id: known.id, name: 'Elena Marchetti', role: 'owner', userId: at.userId, claimPending: false, version: 2 },
    ]);
    expect(await imported({ entity: 'member' })).toEqual(['member  role ∅ owner', `member  userId ∅ ${at.userId}`]);
  });
});

describe('the local profile\'s name, as the members step knows it', () => {
  it('is the constant the profile is made with (src/local/profile.ts)', () => {
    expect(LOCAL_ACCOUNT_NAME).toBe(LOCAL_PROFILE.username);
  });
});

/**
 * In the desktop app the account is the local profile, whose name is a constant that names nobody (`src/local/profile.ts`).
 * These are the cases the app really meets.
 */
describe.skipIf(!onLocalFile)('members_from_names: in the desktop app, where the account\'s name is not a person\'s', () => {
  const summary = async () => (await members()).map(({ name, role, userId, claimPending }) => `${name} ${role}${userId ? ' account' : ''}${claimPending ? ' claim' : ''}`);

  it('no name written: the organisation is «Studio» and the self member «Titolare», never the profile\'s constant', async () => {
    const at = await ground(LOCAL_PROFILE.username);
    await upgrade(at, STEP);
    expect((await prisma.workOrganisation.findFirstOrThrow()).name).toBe('Studio');
    expect(await summary()).toEqual(['Titolare owner account']);
  });

  it('one name written: the lawyer alone is that name, in the organisation «Studio»', async () => {
    const at = await ground(LOCAL_PROFILE.username);
    await practiceRow(at, 'P-001', { responsible: 'Elena Marchetti' });
    await upgrade(at, STEP);
    expect((await prisma.workOrganisation.findFirstOrThrow()).name).toBe('Studio');
    expect(await summary()).toEqual(['Elena Marchetti owner account']);
  });

  it('several names written: «Titolare» holds the account until the lawyer says which name is his', async () => {
    const at = await ground(LOCAL_PROFILE.username);
    await practiceRow(at, 'P-001', { responsible: 'Elena Marchetti', collaborator: 'Paolo Conti' });
    await upgrade(at, STEP);
    expect(await summary()).toEqual(['Titolare owner account claim', 'Elena Marchetti collaborator', 'Paolo Conti collaborator']);
  });

  it('a firm that wrote the profile\'s constant or «titolare» as a name: the constant is a name like another, «titolare» is the self member', async () => {
    const at = await ground(LOCAL_PROFILE.username);
    const practice = await practiceRow(at, 'P-001', { responsible: 'titolare', collaborator: 'profilo-locale' });
    await upgrade(at, STEP);
    // The account's constant is never matched against the names: it names nobody, so it gives the account to nobody.
    expect(await summary()).toEqual(['Titolare owner account claim', 'profilo-locale collaborator']);
    const id = new Map((await prisma.workMember.findMany()).map((member) => [member.name, member.id]));
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: practice.id } })).toMatchObject({ responsibleMemberId: id.get('Titolare'), collaboratorMemberId: id.get('profilo-locale') });
  });

  it('never shows the constant: not in a name the step gives, not in its report', async () => {
    const at = await ground(LOCAL_PROFILE.username);
    await person('Elena Marchetti');
    await person('Paolo Conti', 1);
    const { reports } = await upgrade(at, STEP);
    const given = [(await prisma.workOrganisation.findFirstOrThrow()).name, ...(await members()).map((member) => member.name), ...reports].join('|');
    expect(given).not.toContain(LOCAL_PROFILE.username);
  });
});

describe.skipIf(!onLocalFile)('members_from_names: which names it takes', () => {
  it('leaves out the catalogue\'s mark: «LexCraft (G-633)» validated the catalogue and is not a person', async () => {
    const at = await ground('avvocato');
    expect(await prisma.workRule.count({ where: { validatedBy: 'LexCraft (G-633)' } })).toBe(CATALOGUE.length);
    const firm = await ruleRow('STUDIO-1', { validatedAt: new Date(), validatedBy: 'Elena Marchetti' });
    // The mark in another hand is the mark still, on a rule of any origin.
    const marked = await ruleRow('STUDIO-2', { validatedAt: new Date(), validatedBy: ' lexcraft (g-633) ' });
    const unvalidated = await ruleRow('STUDIO-3');
    const { reports } = await upgrade(at, STEP);
    // One name, so the self member: no member is called after the mark.
    expect((await members()).map((member) => member.name)).toEqual(['Elena Marchetti']);
    const self = await prisma.workMember.findFirstOrThrow();
    expect(await prisma.workRule.findUniqueOrThrow({ where: { id: firm.id } })).toMatchObject({ validatedByMemberId: self.id, validatedBy: 'Elena Marchetti', version: 2 });
    expect(await prisma.workRule.findUniqueOrThrow({ where: { id: marked.id } })).toMatchObject({ validatedByMemberId: null, version: 1 });
    expect(await prisma.workRule.findUniqueOrThrow({ where: { id: unvalidated.id } })).toMatchObject({ validatedByMemberId: null, version: 1 });
    // Not one of the catalogue's rules was touched.
    expect(await prisma.workRule.count({ where: { validatedBy: 'LexCraft (G-633)', validatedByMemberId: null, version: 1 } })).toBe(CATALOGUE.length);
    expect(reports[0]).toMatch(/ rules=1 /);
    expect(await imported({ entity: 'rule' })).toEqual([`rule STUDIO-1 validatedByMemberId ∅ ${self.id}`]);
  });

  it('reads the list, the practices, the events, the diary and the rules, rows in the trash included, and joins only equal names', async () => {
    const at = await ground('avvocato');
    const trashedAt = new Date('2026-12-01T10:00:00.000Z');
    await person('Anna Bianchi', 0);
    await person('Vecchio Nome', 1, { deletedAt: trashedAt });
    const live = await practiceRow(at, 'P-001', { responsible: 'anna bianchi', collaborator: 'Paolo Conti' });
    const trashed = await practiceRow(at, 'P-002', { responsible: 'Luca Verdi', deletedAt: trashedAt });
    const proceeding = await proceedingRow(at, live.id, 'P-001-A');
    const event = await eventRow(at, proceeding.id, 'E-0001', { responsible: 'Giulia Sala' });
    const plain = await eventRow(at, proceeding.id, 'E-0002');
    const entry = await diaryRow(at, live.id, { author: 'Avv. Anna Bianchi' });
    const unsigned = await diaryRow(at, live.id);
    const rule = await ruleRow('STUDIO-1', { validatedAt: new Date(), validatedBy: 'Paolo Conti' });
    const { reports } = await upgrade(at, STEP);

    // The list's spelling wins for a name the list has; «Avv. Anna Bianchi» is another name until the lawyer says so.
    expect((await members()).map(({ name, role, claimPending }) => `${name} ${role}${claimPending ? ' claim' : ''}`)).toEqual([
      'avvocato owner claim', 'Anna Bianchi collaborator', 'Paolo Conti collaborator', 'Luca Verdi collaborator', 'Giulia Sala collaborator', 'Avv. Anna Bianchi collaborator',
    ]);
    const id = new Map((await prisma.workMember.findMany()).map((member) => [member.name, member.id]));
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: live.id } })).toMatchObject({ responsibleMemberId: id.get('Anna Bianchi'), collaboratorMemberId: id.get('Paolo Conti'), version: 2 });
    // A practice in the trash comes back with who answers for it; it stays in the trash.
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: trashed.id } })).toMatchObject({ responsibleMemberId: id.get('Luca Verdi'), deletedAt: trashedAt, version: 2 });
    expect(await prisma.workEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({ responsibleMemberId: id.get('Giulia Sala'), version: 2 });
    expect(await prisma.workEvent.findUniqueOrThrow({ where: { id: plain.id } })).toMatchObject({ responsibleMemberId: null, version: 1 });
    expect(await prisma.workDiaryEntry.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ authorMemberId: id.get('Avv. Anna Bianchi'), author: 'Avv. Anna Bianchi', version: 2 });
    expect(await prisma.workDiaryEntry.findUniqueOrThrow({ where: { id: unsigned.id } })).toMatchObject({ authorMemberId: null, version: 1 });
    expect(await prisma.workRule.findUniqueOrThrow({ where: { id: rule.id } })).toMatchObject({ validatedByMemberId: id.get('Paolo Conti') });
    // A name only the trashed list item had is nobody's: no member for it.
    expect(id.has('Vecchio Nome')).toBe(false);

    // The members are the list now: its live items go to the trash, the one already there keeps its instant.
    const items = await prisma.workListItem.findMany({ where: { list: 'persons' }, orderBy: { position: 'asc' } });
    const upgradeRow = await prisma.workUpgrade.findFirstOrThrow();
    expect(items.map((item) => [item.value, item.deletedAt?.toISOString(), item.version])).toEqual([['Anna Bianchi', upgradeRow.doneAt.toISOString(), 2], ['Vecchio Nome', trashedAt.toISOString(), 1]]);
    expect(reports).toEqual(['work upgrade members_from_names: organisations=1 members=6 practices=2 events=1 diary=1 rules=1 listItems=1']);
  });

  it('takes a name as it is, cleans what a table would refuse, and never fails on what a row holds', async () => {
    const at = await ground('avvocato');
    const long = `Avv. ${'Lunghissimo '.repeat(24)}Nome`;
    expect(long.length).toBeGreaterThan(200);
    const blank = await practiceRow(at, 'P-001', { responsible: '   ', collaborator: '' });
    const odd = await practiceRow(at, 'P-002', { responsible: ' Niccolò D\'Àngelo\t', collaborator: long });
    const nul = await practiceRow(at, 'P-003', { responsible: 'Mario\u0000 Rossi', collaborator: '\u0000' });
    await upgrade(at, STEP);
    expect((await members()).map((member) => member.name)).toEqual(['avvocato', 'Niccolò D\'Àngelo', long, 'Mario Rossi']);
    const id = new Map((await prisma.workMember.findMany()).map((member) => [member.name, member.id]));
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: blank.id } })).toMatchObject({ responsibleMemberId: null, collaboratorMemberId: null, version: 1 });
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: odd.id } })).toMatchObject({ responsibleMemberId: id.get('Niccolò D\'Àngelo'), collaboratorMemberId: id.get(long) });
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: nul.id } })).toMatchObject({ responsibleMemberId: id.get('Mario Rossi'), collaboratorMemberId: null });
  });

  it('leaves out what names nobody: a dash, a mark, what cannot be seen', async () => {
    const at = await ground('avvocato');
    await person('-', 0);
    await person('\u200b', 1);
    const practice = await practiceRow(at, 'P-001', { responsible: '/', collaborator: '—' });
    const proceeding = await proceedingRow(at, practice.id, 'P-001-A');
    const event = await eventRow(at, proceeding.id, 'E-0001', { responsible: '\u0085' });
    const entry = await diaryRow(at, practice.id, { author: '...' });
    const { reports } = await upgrade(at, STEP);
    // No name among them, so the self member alone, named after the account, with nothing to claim.
    expect((await members()).map(({ name, claimPending }) => ({ name, claimPending }))).toEqual([{ name: 'avvocato', claimPending: false }]);
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: practice.id } })).toMatchObject({ responsibleMemberId: null, collaboratorMemberId: null, version: 1 });
    expect(await prisma.workEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({ responsibleMemberId: null, version: 1 });
    expect(await prisma.workDiaryEntry.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({ authorMemberId: null, version: 1 });
    // The list goes to the trash all the same: the members are the list now.
    expect(reports).toEqual(['work upgrade members_from_names: organisations=1 members=1 practices=0 events=0 diary=0 rules=0 listItems=2']);
  });

  it('takes the names of every register of the file: a branch\'s practice is the firm\'s too', async () => {
    const at = await ground('avvocato');
    const branch = await prisma.workRegister.create({ data: { userId: at.userId, kind: 'branch', name: 'Ramo', parentId: at.registerId } });
    const dossier = await prisma.dossier.create({ data: { name: 'Nel ramo', userId: at.userId } });
    const practice = await prisma.workPractice.create({ data: { registerId: branch.id, dossierId: dossier.id, code: 'P-001', responsible: 'Elena Marchetti' } });
    await upgrade(at, STEP);
    const self = await prisma.workMember.findFirstOrThrow({ where: { name: 'Elena Marchetti' } });
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: practice.id } })).toMatchObject({ responsibleMemberId: self.id });
    // Its change is logged in its own register.
    expect(await prisma.workChange.findMany({ where: { entity: 'practice', source: 'import' }, select: { registerId: true, code: true, field: true } })).toEqual([{ registerId: branch.id, code: 'P-001', field: 'responsibleMemberId' }]);
  });
});

describe.skipIf(!onLocalFile)('members_from_names: the log and the report', () => {
  const CANARIES = ['Canarina Marchetti', 'Canarino Conti', 'Canarina Sala'];

  async function firm() {
    const at = await ground('avvocato');
    await person(CANARIES[0], 0);
    await person(CANARIES[1], 1);
    const practice = await practiceRow(at, 'P-001', { responsible: CANARIES[0], collaborator: CANARIES[1] });
    const proceeding = await proceedingRow(at, practice.id, 'P-001-A');
    await eventRow(at, proceeding.id, 'E-0001', { responsible: CANARIES[2] });
    await diaryRow(at, practice.id, { author: CANARIES[0] });
    await ruleRow('STUDIO-1', { validatedAt: new Date(), validatedBy: CANARIES[1] });
    return at;
  }

  it('writes one row per field, with source import, no author, one instant, in the row\'s own register', async () => {
    const at = await firm();
    const before = await prisma.workChange.count();
    await upgrade(at, STEP);
    const id = new Map((await prisma.workMember.findMany()).map((member) => [member.name, member.id]));
    const upgradeRow = await prisma.workUpgrade.findFirstOrThrow();
    const iso = upgradeRow.doneAt.toISOString();
    expect(await imported()).toEqual([
      'organisation  name ∅ avvocato',
      'member  name ∅ avvocato', 'member  role ∅ owner', `member  userId ∅ ${at.userId}`,
      `member  name ∅ ${CANARIES[0]}`, 'member  role ∅ collaborator',
      `member  name ∅ ${CANARIES[1]}`, 'member  role ∅ collaborator',
      `member  name ∅ ${CANARIES[2]}`, 'member  role ∅ collaborator',
      `practice P-001 responsibleMemberId ∅ ${id.get(CANARIES[0])}`, `practice P-001 collaboratorMemberId ∅ ${id.get(CANARIES[1])}`,
      `event E-0001 responsibleMemberId ∅ ${id.get(CANARIES[2])}`,
      `diary P-001 authorMemberId ∅ ${id.get(CANARIES[0])}`,
      `rule STUDIO-1 validatedByMemberId ∅ ${id.get(CANARIES[1])}`,
      `list persons deletedAt ∅ ${iso}`, `list persons deletedAt ∅ ${iso}`,
    ].sort());
    const rows = await prisma.workChange.findMany({ where: { source: 'import' } });
    expect(await prisma.workChange.count()).toBe(before + rows.length);
    for (const row of rows) expect({ author: row.author, authorMemberId: row.authorMemberId, at: row.at.toISOString(), registerId: row.registerId }).toEqual({ author: null, authorMemberId: null, at: iso, registerId: at.registerId });
    await expectNoNameInLogKeys([...CANARIES, 'avvocato']);
    // The codes the log gives back are still codes: the next practice is P-002.
    expect((await at.api.post('/practices', {})).body.code).toBe('P-002');
  });

  it('reports counts and never a name, to whoever listens and on stderr by default', async () => {
    const at = await firm();
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    const { reportUpgrades, runUpgrades } = await import('../../src/work/upgrade');
    const runs = await prisma.$transaction((tx: unknown) => runUpgrades(tx as never, { userId: at.userId, registerId: at.registerId }, STEP));
    // The step itself says nothing: its caller reports, once the transaction has committed.
    expect(stderr.mock.calls).toEqual([]);
    reportUpgrades(runs);
    const written = stderr.mock.calls.map((call) => String(call[0]));
    expect(written).toEqual(['[lexcraft] work upgrade members_from_names: organisations=1 members=4 practices=1 events=1 diary=1 rules=1 listItems=2\n']);
    const said = [...written, ...consoles.flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(' ')))].join('\n').toLowerCase();
    for (const name of [...CANARIES, 'avvocato', at.userId]) expect(said).not.toContain(name.toLowerCase());
  });

  it('runs once: a second run does nothing, and writes nothing', async () => {
    const at = await firm();
    expect((await upgrade(at, STEP)).ran).toEqual(['members_from_names']);
    const after = await census();
    const versions = await prisma.workPractice.findMany({ select: { version: true, updatedAt: true } });
    // A name written after the step ran is not picked up by running it again: it is done.
    await person('Arrivato Dopo', 5);
    const again = await upgrade(at, STEP);
    expect(again).toEqual({ ran: [], reports: [] });
    expect(await census()).toEqual({ ...after, livePersons: 1 });
    expect(await prisma.workPractice.findMany({ select: { version: true, updatedAt: true } })).toEqual(versions);
  });
});
