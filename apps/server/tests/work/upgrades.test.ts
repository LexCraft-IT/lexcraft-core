import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { ENABLED_UPGRADES, UPGRADES, reportUpgrades, runUpgrades, upgradeReport } from '../../src/work/upgrade';
import { made, onLocalFile, prisma } from './support';
import { census, eventRow, ground, person, practiceRow, proceedingRow, upgrade, type Ground } from './upgradeSupport';

/** The two steps that turn written names into members and subjects, which most of this file is about. */
const NAME_STEPS = ['members_from_names', 'subjects_from_names'] as const;

/**
 * The one-time steps of Work, together (spec 2026-12-03-work-soggetti-members-design §4, §8 «Steps», §9): they run in
 * a fixed order, once per file, whole or not at all, and nothing switches them on yet.
 */
const SRC = path.resolve(__dirname, '../../src');

/** A firm with a name in every place a step reads. Invented names only. */
async function firm(): Promise<Ground> {
  const at = await ground();
  await person('Elena Marchetti', 0);
  const practice = await practiceRow(at, 'P-001', { client: 'Mario Rossi', counterparty: 'Verdi S.r.l.', responsible: 'Elena Marchetti', collaborator: 'Paolo Conti' });
  const proceeding = await proceedingRow(at, practice.id, 'P-001-A', { judge: 'Dott.ssa Anna Neri' });
  await eventRow(at, proceeding.id, 'E-0001', { responsible: 'Paolo Conti' });
  return at;
}

describe('the steps and their report', () => {
  it('are two, in the order they run: the members, then the subjects', () => {
    expect([...UPGRADES]).toEqual(['members_from_names', 'subjects_from_names', 'event_tasks_from_events', 'draft_fees_without_expenses']);
  });

  it('report a step\'s name and whole numbers, and nothing else', () => {
    expect(upgradeReport('members_from_names', { members: 3, practices: 0 })).toBe('work upgrade members_from_names: members=3 practices=0');
    expect(upgradeReport('subjects_from_names', {})).toBe('work upgrade subjects_from_names: ');
    // A count is a number whatever it was handed: never a text.
    expect(upgradeReport('subjects_from_names', { subjects: 2.9, parties: Number.NaN, judges: 'Mario Rossi' as unknown as number })).toBe('work upgrade subjects_from_names: subjects=2 parties=0 judges=0');
  });

  it('write one line per step that ran, where they are told, and nothing for none', () => {
    const lines: string[] = [];
    reportUpgrades([{ name: 'members_from_names', counts: { members: 2 } }, { name: 'subjects_from_names', counts: { subjects: 5 } }], (line) => void lines.push(line));
    expect(lines).toEqual(['work upgrade members_from_names: members=2', 'work upgrade subjects_from_names: subjects=5']);
    reportUpgrades([], () => { throw new Error('nothing to say'); });
  });
});

afterEach(() => vi.restoreAllMocks());

describe.skipIf(!onLocalFile)('runUpgrades', () => {
  it('runs nothing when nothing is enabled, and leaves no trace', async () => {
    const at = await firm();
    const before = await census();
    expect(await upgrade(at, [])).toEqual({ ran: [], reports: [] });
    expect(await census()).toEqual(before);
    expect(before).toMatchObject({ organisations: 0, members: 0, subjects: 0, parties: 0, upgrades: 0, changes: 0, livePersons: 1 });
  });

  it('runs the enabled steps in their own order, whatever order they are named in, and records each with its instant', async () => {
    const at = await firm();
    const { ran, reports } = await upgrade(at, ['subjects_from_names', 'members_from_names']);
    expect(ran).toEqual(['members_from_names', 'subjects_from_names']);
    expect(reports.map((line) => line.split(':')[0])).toEqual(['work upgrade members_from_names', 'work upgrade subjects_from_names']);
    const rows = await prisma.workUpgrade.findMany({ orderBy: { doneAt: 'asc' } });
    expect(rows.map((row) => row.name)).toEqual(['members_from_names', 'subjects_from_names']);
    for (const row of rows) {
      expect(row.version).toBe(1);
      // Each step's log carries the instant of its record.
      const logged = await prisma.workChange.findMany({ where: { source: 'import', at: row.doneAt }, select: { entity: true } });
      const entities = new Set(logged.map((change) => change.entity));
      expect([...entities].sort()).toEqual(row.name === 'members_from_names' ? ['event', 'list', 'member', 'organisation', 'practice'] : ['party', 'subject']);
    }
    expect(await census()).toMatchObject({ organisations: 1, members: 3, subjects: 3, parties: 3, upgrades: 2, livePersons: 0 });
  });

  it('runs a step enabled later on its own, and never again the one that has run', async () => {
    const at = await firm();
    expect((await upgrade(at, ['members_from_names'])).ran).toEqual(['members_from_names']);
    expect(await census()).toMatchObject({ members: 3, subjects: 0, parties: 0, upgrades: 1 });
    const members = await prisma.workMember.findMany({ orderBy: { position: 'asc' } });
    expect((await upgrade(at, ['members_from_names', 'subjects_from_names'])).ran).toEqual(['subjects_from_names']);
    expect(await prisma.workMember.findMany({ orderBy: { position: 'asc' } })).toEqual(members);
    expect((await upgrade(at, ['members_from_names', 'subjects_from_names'])).ran).toEqual([]);
    expect(await census()).toMatchObject({ members: 3, subjects: 3, parties: 3, upgrades: 2 });
  });

  it('is once per file, whoever asks: another profile of the same file does not run it again, and gets its own member', async () => {
    const at = await firm();
    await upgrade(at, NAME_STEPS);
    const after = await census();
    // Its first request to Work gives the other account its self member (`src/work/self.ts`): nothing else is made.
    const other = await ground('altro-avvocato');
    expect((await upgrade(other, NAME_STEPS)).ran).toEqual([]);
    expect(await census()).toEqual({ ...after, members: after.members + 1 });
    expect(await prisma.workMember.findUniqueOrThrow({ where: { userId: other.userId }, select: { name: true, role: true, state: true, claimPending: true } }))
      .toEqual({ name: 'altro-avvocato', role: 'owner', state: 'active', claimPending: false });
    expect(await prisma.workOrganisation.count()).toBe(1);
  });

  it('takes a large firm\'s file: more practices, parties and log rows than one statement takes values', async () => {
    const at = await ground();
    // Past the 999 bound values Prisma gives SQLite a statement, in every list a step names (a nested relation's load
    // fails there outright: this is what a step reading through a relation did at a thousand practices).
    const N = 1100;
    const people = Array.from({ length: 12 }, (_, i) => `Persona Numero ${i}`);
    const inParts = async <T,>(rows: T[], write: (part: T[]) => Promise<unknown>) => { for (let i = 0; i < rows.length; i += 400) await write(rows.slice(i, i + 400)); };
    const dossiers = Array.from({ length: N }, (_, i) => ({ id: randomUUID(), name: `Pratica ${i}`, userId: at.userId }));
    await inParts(dossiers, (part) => prisma.dossier.createMany({ data: part }));
    const practices = dossiers.map((dossier, i) => ({
      id: randomUUID(), registerId: at.registerId, dossierId: dossier.id, code: `P-${String(i + 1).padStart(4, '0')}`,
      client: `Cliente Numero ${i}`, counterparty: `Controparte ${i % 300} S.r.l.`, counterpartyLawyer: `Avv. Legale ${i % 90}`, counterpartyLawyerPec: `legale${i % 90}@pec.example.invalid`,
      responsible: people[i % 12], collaborator: people[(i + 5) % 12],
    }));
    await inParts(practices, (part) => prisma.workPractice.createMany({ data: part }));
    const proceedings = practices.map((practice, i) => ({ id: randomUUID(), registerId: at.registerId, practiceId: practice.id, code: `${practice.code}-A`, judge: `Dott. Giudice ${i % 40}` }));
    await inParts(proceedings, (part) => prisma.workProceeding.createMany({ data: part }));
    const events = proceedings.map((proceeding, i) => ({ registerId: at.registerId, proceedingId: proceeding.id, code: `E-${String(i + 1).padStart(4, '0')}`, type: 'hearing', title: 'Udienza', date: '2027-01-12', responsible: people[(i * 7) % 12] }));
    await inParts(events, (part) => prisma.workEvent.createMany({ data: part }));
    const entries = practices.map((practice, i) => ({ registerId: at.registerId, practiceId: practice.id, date: '2026-12-01', text: 'Nota', author: people[(i * 5) % 12] }));
    await inParts(entries, (part) => prisma.workDiaryEntry.createMany({ data: part }));

    const { ran, reports } = await upgrade(at, NAME_STEPS);
    expect(ran).toEqual(['members_from_names', 'subjects_from_names']);
    expect(reports).toEqual([
      `work upgrade members_from_names: organisations=1 members=13 practices=${N} events=${N} diary=${N} rules=0 listItems=0`,
      `work upgrade subjects_from_names: subjects=${N + 300 + 90 + 40} parties=${N * 4} practices=${N} judges=${N}`,
    ]);
    // Every row got its people, none was left behind by a list cut short.
    expect(await prisma.workPractice.count({ where: { OR: [{ responsibleMemberId: null }, { collaboratorMemberId: null }, { version: { not: 2 } }] } })).toBe(0);
    expect(await prisma.workEvent.count({ where: { responsibleMemberId: null } })).toBe(0);
    expect(await prisma.workDiaryEntry.count({ where: { authorMemberId: null } })).toBe(0);
    expect(await prisma.workParty.count({ where: { role: 'judge', proceedingId: { not: null } } })).toBe(N);
    expect(await prisma.workChange.count({ where: { source: 'import', entity: 'diary', code: { startsWith: 'P-' } } })).toBe(N);
    expect(await prisma.workChange.count({ where: { source: 'import', entity: 'party', field: 'subjectId' } })).toBe(N * 4);
    expect(await prisma.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);
  }, 120_000);

  /** A transaction client that fails at one model's `createMany`, as a full disk would half-way through a step. */
  const failingAt = (tx: Record<string, Record<string, unknown>>, model: string): unknown =>
    new Proxy(tx, {
      get: (target, prop) => (prop === model
        ? new Proxy(target[model], { get: (delegate, method) => (method === 'createMany' ? () => Promise.reject(new Error('disk full')) : delegate[method as string]) })
        : target[prop as string]),
    });

  it('a step that fails half-way leaves nothing behind: no member, no id, no record, the list as it was', async () => {
    const at = await firm();
    const before = await census();
    const practice = await prisma.workPractice.findFirstOrThrow();
    // The members step has made the organisation and the members and written the ids when it comes to its log.
    await expect(prisma.$transaction((tx: unknown) => runUpgrades(failingAt(tx as never, 'workChange') as never, { userId: at.userId, registerId: at.registerId }, ['members_from_names'])))
      .rejects.toThrow('disk full');
    expect(await census()).toEqual(before);
    expect(await prisma.workPractice.findFirstOrThrow()).toEqual(practice);
    expect(await prisma.workEvent.count({ where: { responsibleMemberId: { not: null } } })).toBe(0);
    // And it runs whole the next time.
    expect((await upgrade(at, ['members_from_names'])).ran).toEqual(['members_from_names']);
    expect(await census()).toMatchObject({ organisations: 1, members: 3, upgrades: 1, livePersons: 0 });
  });

  it('a second step that fails takes the first one back with it, and nothing is reported of either', async () => {
    const at = await firm();
    const before = await census();
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await expect(prisma.$transaction((tx: unknown) => runUpgrades(failingAt(tx as never, 'workParty') as never, { userId: at.userId, registerId: at.registerId }, UPGRADES)))
      .rejects.toThrow('disk full');
    // The first step had run whole; nothing of it is left, its record included, and no line says it ran: a step
    // reports nothing itself, and its caller has nothing to report of a transaction that did not commit.
    expect(stderr.mock.calls).toEqual([]);
    stderr.mockRestore();
    expect(await census()).toEqual(before);
    expect((await upgrade(at, NAME_STEPS)).ran).toEqual(['members_from_names', 'subjects_from_names']);
  });

  it('a step that fails makes its caller fail: the error is not swallowed', async () => {
    const at = await ground();
    // No such account: the members step cannot name the organisation.
    await expect(prisma.$transaction((tx: unknown) => runUpgrades(tx as never, { userId: 'no-such-account', registerId: at.registerId }, ['members_from_names']))).rejects.toThrow();
    expect(await census()).toMatchObject({ organisations: 0, members: 0, upgrades: 0 });
  });
});

/**
 * The switch (spec §9): a step runs only from the pull request that stops the routes from writing the names it reads,
 * or a name written after it ran would never be migrated. Both are on. The members step: the routes take members, and
 * its words and its one-name rule are the owner's (G-680, G-681). The subjects step: the routes take parties, and the
 * client, the counterparty, its lawyer and the judge are no longer written as text.
 */
describe('which steps are switched on', () => {
  it('all four: the members step, the subjects step, the events\' tasks and the drafts\' fees', () => {
    expect([...ENABLED_UPGRADES]).toEqual(['members_from_names', 'subjects_from_names', 'event_tasks_from_events', 'draft_fees_without_expenses']);
    expect([...ENABLED_UPGRADES]).toEqual([...UPGRADES]);
  });

  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : files(full);
    return /\.[cm]?[jt]s$/.test(entry.name) ? [full] : [];
  });

  it('nothing outside src/work/upgrade/ runs a step: the rest of the server knows the gate and the refusal, nothing else', () => {
    const upgradeDir = path.join(SRC, 'work/upgrade') + path.sep;
    const outside = files(SRC).filter((file) => !file.startsWith(upgradeDir));
    const running = outside.filter((file) => /runUpgrades|reportUpgrades|upgradeWork|membersFromNames|subjectsFromNames|eventTasksFromEvents|draftFeesWithoutExpenses|ENABLED_UPGRADES/.test(readFileSync(file, 'utf8')));
    // (The list of the switched-on steps is in the folder's `index.ts`, and only `startup.ts` reads it.)
    expect(running.map((file) => path.relative(SRC, file))).toEqual([]);
    // The seam of the local entry point (the gate) and the Work router (the 503 after a failed step) are the two
    // files that reach into the folder, and only into its `startup`.
    const imported = (file: string) => [...readFileSync(file, 'utf8').matchAll(/\b(?:from|import|require)\s*\(?\s*['"]([^'"]*upgrade[^'"]*)['"]/g)].map((m) => m[1]);
    const reaching = outside.filter((file) => imported(file).length > 0);
    expect(reaching.map((file) => path.relative(SRC, file).split(path.sep).join('/')).sort()).toEqual(['local/work.ts', 'work/router.ts']);
    for (const file of reaching) expect(imported(file)).toEqual([expect.stringMatching(/upgrade\/startup$/)]);
    expect(files(path.join(SRC, 'work/upgrade')).map((file) => path.basename(file)).sort()).toEqual(['common.ts', 'draftFeesWithoutExpenses.ts', 'eventTasksFromEvents.ts', 'index.ts', 'membersFromNames.ts', 'startup.ts', 'subjectsFromNames.ts']);
  });

  it('no route names any more the columns the subjects step reads: a practice\'s client, counterparty and lawyer, a proceeding\'s judge', () => {
    // The step is switched on because of this (spec §9): a name written after it ran would never be migrated.
    for (const file of ['work/service/practices.ts', 'work/service/proceedings.ts', 'work/service/serialize.ts', 'work/views.ts', 'work/router.ts']) {
      expect({ file, names: readFileSync(path.join(SRC, file), 'utf8').match(/\b(?:client|counterparty|counterpartyLawyer|counterpartyLawyerPec|judge)\s*:/g) }).toEqual({ file, names: null });
    }
  });

  it.skipIf(!onLocalFile)('a new file: the first request finds the firm «Studio», its member «Titolare» and an empty address book', async () => {
    const { lawyer, addSubject, addParty } = await import('./support');
    const api = await lawyer('profilo-locale');
    expect((await api.get('/org')).body).toMatchObject({ name: 'Studio', selfUnclaimed: false });
    expect((await api.get('/members')).body.members.map((member: { name: string; role: string; isSelf: boolean }) => `${member.name} ${member.role} ${member.isSelf}`)).toEqual(['Titolare owner true']);
    expect((await api.get('/subjects')).body).toEqual({ items: [], nextCursor: null });
    expect((await prisma.workUpgrade.findMany({ select: { name: true }, orderBy: { name: 'asc' } })).map((row) => row.name)).toEqual(['draft_fees_without_expenses', 'event_tasks_from_events', 'members_from_names', 'subjects_from_names']);
    // What the lawyer then writes is a subject and a party from the start: the practice's text columns stay empty.
    const { practice, proceeding } = await made(api);
    await addParty(api, practice.code, await addSubject(api, 'Mario Rossi'), 'client');
    await addParty(api, practice.code, await addSubject(api, 'Dott.ssa Anna Neri'), 'judge', { proceeding: proceeding.code });
    for (const route of ['/status', '/practices', `/practices/${practice.code}`, '/views/week', '/alerts', '/rules', '/subjects', `/practices/${practice.code}/parties`]) expect((await api.get(route)).status).toBe(200);
    expect(await census()).toMatchObject({ organisations: 1, members: 1, subjects: 2, aliases: 0, parties: 2, upgrades: 4 });
    expect(await prisma.workPractice.findFirstOrThrow()).toMatchObject({ client: null, counterparty: null, counterpartyLawyer: null, counterpartyLawyerPec: null, responsible: null });
    expect(await prisma.workProceeding.findFirstOrThrow({ where: { code: proceeding.code } })).toMatchObject({ judge: null });
  });

  it.skipIf(!onLocalFile)('a file of the release before: its one written name is the user, without asking (G-681), and its client is a subject', async () => {
    // As the release before left it: a practice with its client and its responsible written as text, and nothing else.
    const at = await ground('profilo-locale');
    const practice = await practiceRow(at, 'P-001', { client: 'Mario Rossi', responsible: 'Elena Marchetti' });
    // The launch after the update: the gate, with the steps this build has switched on.
    const { upgradeGate } = await import('../../src/work/upgrade/startup');
    const said: string[] = [];
    await upgradeGate(at.userId, undefined, (line) => void said.push(line)).pass();
    expect(said).toEqual([
      'work upgrade members_from_names: organisations=1 members=1 practices=1 events=0 diary=0 rules=0 listItems=0',
      'work upgrade subjects_from_names: subjects=1 parties=1 practices=1 judges=0',
      'work upgrade event_tasks_from_events: events=0 closed=0 trashed=0',
      'work upgrade draft_fees_without_expenses: drafts=0',
    ]);
    // One name: it holds the account, and nothing is left to claim. No question is asked.
    const org = (await at.api.get('/org')).body;
    expect(org).toMatchObject({ name: 'Studio', selfUnclaimed: false });
    expect((await at.api.get('/members')).body.members).toEqual([expect.objectContaining({ id: org.self, name: 'Elena Marchetti', role: 'owner', state: 'active', isSelf: true })]);
    const card = (await at.api.get('/practices/P-001')).body;
    expect(card).toMatchObject({ responsible: { id: org.self, name: 'Elena Marchetti' }, parties: { client: 'Mario Rossi', counterparty: null } });
    expect(card).not.toHaveProperty('client');
    expect((await at.api.get('/practices/P-001/parties')).body.items).toEqual([expect.objectContaining({ role: 'client', side: 'ours', proceeding: null, subject: expect.objectContaining({ kind: 'person', name: 'Mario Rossi' }) })]);
    // What the lawyer writes from now on is that member's.
    await at.api.patch('/practices/P-001', { version: card.version, status: 'waiting' });
    expect(await prisma.workChange.findFirstOrThrow({ where: { field: 'status', after: 'waiting' }, select: { authorMemberId: true } })).toEqual({ authorMemberId: org.self });
    // The written names stay where they were, for one release: nothing reads them again.
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: practice.id }, select: { responsible: true, client: true } })).toEqual({ responsible: 'Elena Marchetti', client: 'Mario Rossi' });
  });

  it.skipIf(!onLocalFile)('a file that ran the members step alone, and was written to since: the subjects step runs alone, and takes what was written', async () => {
    // A build between the two: the members were there, and a practice's client was still written as text.
    const at = await ground('profilo-locale');
    expect((await upgrade(at, ['members_from_names'])).ran).toEqual(['members_from_names']);
    const self = await prisma.workMember.findFirstOrThrow({ where: { userId: at.userId } });
    const practice = await practiceRow(at, 'P-001', { client: 'Verdi S.r.l.', counterparty: 'Mario Rossi', responsibleMemberId: self.id });
    await proceedingRow(at, practice.id, 'P-001-A', { judge: 'Dott.ssa Anna Neri' });
    const { upgradeGate } = await import('../../src/work/upgrade/startup');
    const said: string[] = [];
    await upgradeGate(at.userId, undefined, (line) => void said.push(line)).pass();
    expect(said).toEqual(['work upgrade subjects_from_names: subjects=3 parties=3 practices=1 judges=1', 'work upgrade event_tasks_from_events: events=0 closed=0 trashed=0', 'work upgrade draft_fees_without_expenses: drafts=0']);
    expect(await census()).toMatchObject({ organisations: 1, members: 1, subjects: 3, parties: 3, upgrades: 4 });
    expect((await at.api.get('/practices/P-001')).body.parties).toEqual({ client: 'Verdi S.r.l.', counterparty: 'Mario Rossi' });
    expect((await at.api.get('/practices/P-001/parties')).body.items.map((party: { role: string; proceeding: string | null; subject: { kind: string } }) => `${party.role} ${party.proceeding ?? '-'} ${party.subject.kind}`)).toEqual(['client - organisation', 'counterparty - person', 'judge P-001-A person']);
  });

  it.skipIf(!onLocalFile)('a file with events made before the impegno: each gets the task that is it, once, with its state, and the pages find them', async () => {
    const at = await ground('profilo-locale');
    const practice = await practiceRow(at, 'P-001');
    const proceeding = await proceedingRow(at, practice.id, 'P-001-A');
    const hearing = await eventRow(at, proceeding.id, 'E-0001', { title: 'Prima udienza', date: '2027-03-10' });
    await eventRow(at, proceeding.id, 'E-0002', { type: 'deadline', title: 'Memoria', date: '2027-02-20', peremptory: true });
    await eventRow(at, proceeding.id, 'E-0003', { type: 'deadline', title: 'Note', date: '2027-02-25', status: 'done', doneDate: '2027-02-24' });
    await eventRow(at, proceeding.id, 'E-0004', { type: 'check', title: 'Verifica', date: '2027-04-01', deletedAt: new Date('2026-12-01T10:00:00.000Z') });
    // A postponed hearing gets none, as in the app: its task goes on with the hearing that took its place.
    await eventRow(at, proceeding.id, 'E-0005', { title: 'Udienza rinviata', date: '2027-01-15', status: 'postponed' });
    // A task the hearing had generated from a template: it is not the hearing's own, and stays what it was.
    await prisma.task.create({ data: { userId: at.userId, dossierId: practice.dossierId, title: 'Preparare il fascicolo', position: 0, origin: 'lavoro', workEventId: hearing.id } });
    const { upgradeGate } = await import('../../src/work/upgrade/startup');
    const said: string[] = [];
    await upgradeGate(at.userId, undefined, (line) => void said.push(line)).pass();
    expect(said.slice(-2)).toEqual(['work upgrade event_tasks_from_events: events=4 closed=1 trashed=1', 'work upgrade draft_fees_without_expenses: drafts=0']);
    const own = await prisma.task.findMany({ where: { isEventTask: true }, include: { workEvent: { select: { code: true } } }, orderBy: { position: 'asc' } });
    expect(own.map((task) => `${task.workEvent?.code} P${task.priority} ${task.position} ${task.completedAt ? 'closed' : 'open'} ${task.deletedAt ? 'trash' : 'live'}`)).toEqual([
      'E-0001 P1 1 open live', 'E-0002 P1 2 open live', 'E-0003 P3 3 closed live', 'E-0004 P4 4 open trash',
    ]);
    expect(own.every((task) => task.userId === at.userId && task.dossierId === practice.dossierId && task.title.length > 0)).toBe(true);
    expect(own[2].completedAt?.toISOString()).toBe('2027-02-24T12:00:00.000Z');
    expect(own[3].deletedAt?.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(await prisma.task.count({ where: { isEventTask: false } })).toBe(1);
    // The event answers its own task and counts only what it generated; the impegno reads the pair.
    const event = (await at.api.get('/events/E-0001')).body;
    expect(event.impegno).toMatchObject({ id: own[0].id, priority: 1 });
    expect(event.openTasks.map((task: { title: string }) => task.title)).toEqual(['Preparare il fascicolo']);
    expect((await at.api.get(`/impegni/${own[0].id}`)).body).toMatchObject({ task: { is_event_task: true, due_date: '2027-03-10' }, event: { code: 'E-0001' } });
    // A second launch runs nothing.
    const again: string[] = [];
    await upgradeGate(at.userId, undefined, (line) => void again.push(line)).pass();
    expect(again).toEqual([]);
    expect(await prisma.task.count({ where: { isEventTask: true } })).toBe(4);
  });

  it.skipIf(!onLocalFile)('more events than one statement takes values, in two accounts\' registers: each event\'s task is its own account\'s', async () => {
    const at = await ground('profilo-locale');
    const other = await ground('un-altro');
    const N = 1100;
    const rows = [];
    for (const [who, share] of [[at, N], [other, 3]] as const) {
      const practice = await practiceRow(who, 'P-001');
      const proceeding = await proceedingRow(who, practice.id, 'P-001-A');
      for (let i = 0; i < share; i += 1) rows.push({ id: randomUUID(), registerId: who.registerId, proceedingId: proceeding.id, code: `E-${String(i + 1).padStart(5, '0')}`, type: i % 2 ? 'hearing' : 'deadline', title: 'Evento', date: '2027-03-10' });
    }
    for (let i = 0; i < rows.length; i += 400) await prisma.workEvent.createMany({ data: rows.slice(i, i + 400) });
    expect((await upgrade(at, ['event_tasks_from_events'])).reports).toEqual([`work upgrade event_tasks_from_events: events=${N + 3} closed=0 trashed=0`]);
    expect(await prisma.task.count({ where: { isEventTask: true, userId: at.userId } })).toBe(N);
    expect(await prisma.task.count({ where: { isEventTask: true, userId: other.userId } })).toBe(3);
    // One task per event, and a place of its own in its list.
    expect((await prisma.task.groupBy({ by: ['workEventId'], where: { isEventTask: true } })).length).toBe(N + 3);
    expect((await prisma.task.groupBy({ by: ['userId', 'position'], where: { isEventTask: true } })).length).toBe(N + 3);
  }, 120_000);
});
