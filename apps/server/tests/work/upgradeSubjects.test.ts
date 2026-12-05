import { afterEach, describe, expect, it, vi } from 'vitest';
import { onLocalFile, prisma } from './support';
import { census, expectNoNameInLogKeys, ground, imported, practiceRow, proceedingRow, upgrade } from './upgradeSupport';

/**
 * The step `subjects_from_names` (spec 2026-12-03-work-soggetti-members-design §4, §8 «Steps»): the client, the
 * counterparty, its lawyer and the judge, written as text, become subjects of the address book and parties of the
 * practice. Run here by hand: nothing switches it on yet (tests/work/upgrades.test.ts). Invented names only.
 */
const STEP = ['subjects_from_names'] as const;

const subjects = () => prisma.workSubject.findMany({ orderBy: [{ name: 'asc' }], select: { name: true, kind: true, searchName: true, pec: true, notes: true, taxCode: true, vatNumber: true, mergedIntoId: true, deletedAt: true, version: true } });
/** The parties as `practice[/proceeding] role side position subject`, in the order a practice shows them. */
async function parties() {
  const rows = await prisma.workParty.findMany({
    orderBy: [{ practice: { code: 'asc' } }, { position: 'asc' }],
    select: { role: true, side: true, position: true, label: true, deletedAt: true, version: true, registerId: true, practice: { select: { code: true } }, proceeding: { select: { code: true } }, subject: { select: { name: true } } },
  });
  return rows.map((row) => `${row.proceeding?.code ?? row.practice.code} ${row.role} ${row.side} ${row.position} ${row.subject.name}`);
}

afterEach(() => vi.restoreAllMocks());

describe.skipIf(!onLocalFile)('subjects_from_names: the subjects', () => {
  it('makes a subject of each name, an organisation when it ends in a company form, with its search name', async () => {
    const at = await ground();
    await practiceRow(at, 'P-001', { client: 'Mario Rossi', counterparty: 'Verdi S.r.l.', counterpartyLawyer: 'Avv. Carlo Ferri' });
    await practiceRow(at, 'P-002', { client: 'Bianchi SPA', counterparty: 'Alfa soc. coop.' });
    const { ran, reports } = await upgrade(at, STEP);
    expect(ran).toEqual(['subjects_from_names']);
    expect((await subjects()).map(({ name, kind, searchName }) => ({ name, kind, searchName }))).toEqual([
      { name: 'Alfa soc. coop.', kind: 'organisation', searchName: 'alfa soc. coop.' },
      { name: 'Avv. Carlo Ferri', kind: 'person', searchName: 'carlo ferri' },
      { name: 'Bianchi SPA', kind: 'organisation', searchName: 'bianchi spa' },
      { name: 'Mario Rossi', kind: 'person', searchName: 'mario rossi' },
      { name: 'Verdi S.r.l.', kind: 'organisation', searchName: 'verdi s.r.l.' },
    ]);
    // What the step cannot know stays empty, and a subject is live and unmerged.
    for (const subject of await subjects()) expect(subject).toMatchObject({ taxCode: null, vatNumber: null, mergedIntoId: null, deletedAt: null, version: 1, pec: null, notes: null });
    expect(reports).toEqual(['work upgrade subjects_from_names: subjects=5 parties=5 practices=2 judges=0']);
  });

  it('joins names equal ignoring case across practices and roles, and nothing else', async () => {
    const at = await ground();
    await practiceRow(at, 'P-001', { client: 'Mario Rossi', counterparty: 'Verdi S.r.l.' });
    await practiceRow(at, 'P-002', { client: 'Verdi S.r.l.', counterparty: ' mario ROSSI ' });
    await practiceRow(at, 'P-003', { client: 'Rossi', counterparty: 'Avv. Mario Rossi' });
    await practiceRow(at, 'P-004', { client: 'Verdi Srl' });
    await upgrade(at, STEP);
    // «Mario Rossi» is one person on both sides: what the conflict check will see. The first spelling is kept.
    expect((await subjects()).map((subject) => subject.name)).toEqual(['Avv. Mario Rossi', 'Mario Rossi', 'Rossi', 'Verdi S.r.l.', 'Verdi Srl']);
    expect(await parties()).toEqual([
      'P-001 client ours 0 Mario Rossi', 'P-001 counterparty theirs 1 Verdi S.r.l.',
      'P-002 client ours 0 Verdi S.r.l.', 'P-002 counterparty theirs 1 Mario Rossi',
      'P-003 client ours 0 Rossi', 'P-003 counterparty theirs 1 Avv. Mario Rossi',
      'P-004 client ours 0 Verdi Srl',
    ]);
    // The duplicates the lawyer will be offered share a search name; the step joined none of them.
    const search = new Map((await subjects()).map((subject) => [subject.name, subject.searchName]));
    expect(search.get('Avv. Mario Rossi')).toBe(search.get('Mario Rossi'));
    expect(await prisma.workSubjectAlias.count()).toBe(0);
  });

  it('puts the lawyer\'s PEC on the lawyer\'s subject, and makes a lawyer of the same name with another PEC another subject', async () => {
    const at = await ground();
    const practices = [
      await practiceRow(at, 'P-001', { client: 'Mario Rossi', counterpartyLawyer: 'Avv. Carlo Ferri', counterpartyLawyerPec: ' carlo.ferri@pec.milano.example.invalid ' }),
      // The same address in another hand is the same lawyer.
      await practiceRow(at, 'P-002', { counterpartyLawyer: 'avv. carlo ferri', counterpartyLawyerPec: 'CARLO.FERRI@pec.milano.example.invalid' }),
      // Another address under the same name: the one sign the file gives that these are two people.
      await practiceRow(at, 'P-003', { counterpartyLawyer: 'Avv. Carlo Ferri', counterpartyLawyerPec: 'carlo.ferri@pec.roma.example.invalid' }),
      await practiceRow(at, 'P-004', { counterpartyLawyer: 'AVV. CARLO FERRI', counterpartyLawyerPec: 'carlo.ferri@pec.roma.example.invalid' }),
      await practiceRow(at, 'P-005', { counterpartyLawyer: 'Avv. Carlo Ferri', counterpartyLawyerPec: 'terzo@pec.example.invalid' }),
      // The name without an address is the first of that name: the step cannot know better, and says nothing more.
      await practiceRow(at, 'P-006', { counterpartyLawyer: 'Avv. Carlo Ferri' }),
    ];
    await upgrade(at, STEP);
    const ferri = await prisma.workSubject.findMany({ where: { searchName: 'carlo ferri' }, orderBy: { pec: 'asc' }, select: { id: true, name: true, pec: true, notes: true } });
    expect(ferri.map(({ name, pec, notes }) => ({ name, pec, notes }))).toEqual([
      { name: 'Avv. Carlo Ferri', pec: 'carlo.ferri@pec.milano.example.invalid', notes: null },
      { name: 'Avv. Carlo Ferri', pec: 'carlo.ferri@pec.roma.example.invalid', notes: null },
      { name: 'Avv. Carlo Ferri', pec: 'terzo@pec.example.invalid', notes: null },
    ]);
    const lawyerOf = new Map((await prisma.workParty.findMany({ where: { role: 'counterparty_lawyer' }, select: { practiceId: true, subjectId: true } })).map((party) => [party.practiceId, party.subjectId]));
    expect(practices.map((practice) => lawyerOf.get(practice.id))).toEqual([ferri[0].id, ferri[0].id, ferri[1].id, ferri[1].id, ferri[2].id, ferri[0].id]);
    // Every address is in a subject's `pec`, where the pseudonymiser's list of names is built from: none in the notes.
    expect(await prisma.workSubject.count({ where: { notes: { not: null } } })).toBe(0);
    // They share a search name, so the duplicates will offer them to the lawyer, who alone can say they are one.
    expect(new Set(ferri.map((subject) => subject.id)).size).toBe(3);
  });

  it('gives a name first written without an address the address a later practice has for it', async () => {
    const at = await ground();
    await practiceRow(at, 'P-001', { counterpartyLawyer: 'Avv. Lucia Gallo' });
    await practiceRow(at, 'P-002', { client: 'Avv. Lucia Gallo', counterpartyLawyer: 'avv. lucia gallo', counterpartyLawyerPec: 'lucia.gallo@pec.example.invalid' });
    await practiceRow(at, 'P-003', { client: 'Mario Rossi' });
    await upgrade(at, STEP);
    expect((await subjects()).map(({ name, pec, notes }) => ({ name, pec, notes }))).toEqual([
      { name: 'Avv. Lucia Gallo', pec: 'lucia.gallo@pec.example.invalid', notes: null },
      { name: 'Mario Rossi', pec: null, notes: null },
    ]);
    expect(await parties()).toEqual(['P-001 counterparty_lawyer theirs 0 Avv. Lucia Gallo', 'P-002 client ours 0 Avv. Lucia Gallo', 'P-002 counterparty_lawyer theirs 1 Avv. Lucia Gallo', 'P-003 client ours 0 Mario Rossi']);
  });

  it('leaves out what names nobody: a dash where a firm had no name is not a subject on both sides of its practices', async () => {
    const at = await ground();
    await practiceRow(at, 'P-001', { client: 'Mario Rossi', counterparty: '-', counterpartyLawyer: '/', counterpartyLawyerPec: '-' });
    await practiceRow(at, 'P-002', { client: '-', counterparty: 'Verdi S.r.l.', counterpartyLawyer: '?' });
    const empty = await practiceRow(at, 'P-003', { client: '\u200b', counterparty: '—', counterpartyLawyer: '\u0085', counterpartyLawyerPec: '\u2028' });
    await proceedingRow(at, empty.id, 'P-003-A', { judge: '...' });
    const { reports } = await upgrade(at, STEP);
    expect((await subjects()).map((subject) => subject.name)).toEqual(['Mario Rossi', 'Verdi S.r.l.']);
    expect(await parties()).toEqual(['P-001 client ours 0 Mario Rossi', 'P-002 counterparty theirs 0 Verdi S.r.l.']);
    expect(reports).toEqual(['work upgrade subjects_from_names: subjects=2 parties=2 practices=2 judges=0']);
  });

  it('keeps a PEC written without the lawyer\'s name: a subject named after the address, for the lawyer to rename', async () => {
    const at = await ground();
    await practiceRow(at, 'P-001', { counterparty: 'Verdi S.r.l.', counterpartyLawyerPec: 'ignoto@pec.example.invalid' });
    await upgrade(at, STEP);
    expect((await subjects()).map(({ name, kind, pec }) => ({ name, kind, pec }))).toEqual([
      { name: 'Verdi S.r.l.', kind: 'organisation', pec: null },
      { name: 'ignoto@pec.example.invalid', kind: 'person', pec: 'ignoto@pec.example.invalid' },
    ]);
    expect(await parties()).toEqual(['P-001 counterparty theirs 0 Verdi S.r.l.', 'P-001 counterparty_lawyer theirs 1 ignoto@pec.example.invalid']);
  });

  it('takes a name as it is, cleans what a table would refuse, leaves blanks out, and never fails on what a row holds', async () => {
    const at = await ground();
    const long = `${'Società Lunghissima '.repeat(14)}S.p.A.`;
    expect(long.length).toBeGreaterThan(200);
    await practiceRow(at, 'P-001', { client: '   ', counterparty: '', counterpartyLawyer: '\t', counterpartyLawyerPec: ' ' });
    await practiceRow(at, 'P-002', { client: ' Niccolò D\'Àngelo\n', counterparty: long, counterpartyLawyer: 'Carlo\u0000 Ferri', counterpartyLawyerPec: '\u0000' });
    await practiceRow(at, 'P-003');
    const { reports } = await upgrade(at, STEP);
    expect((await subjects()).map(({ name, kind, searchName, pec }) => ({ name, kind, searchName, pec }))).toEqual([
      { name: 'Carlo Ferri', kind: 'person', searchName: 'carlo ferri', pec: null },
      { name: 'Niccolò D\'Àngelo', kind: 'person', searchName: 'niccolo d\'angelo', pec: null },
      { name: long, kind: 'organisation', searchName: long.toLowerCase().normalize('NFD').replace(/\p{M}+/gu, ''), pec: null },
    ].sort((a, b) => (a.name < b.name ? -1 : 1)));
    expect(await parties()).toEqual(['P-002 client ours 0 Niccolò D\'Àngelo', `P-002 counterparty theirs 1 ${long}`, 'P-002 counterparty_lawyer theirs 2 Carlo Ferri']);
    expect(reports).toEqual(['work upgrade subjects_from_names: subjects=3 parties=3 practices=1 judges=0']);
  });
});

describe.skipIf(!onLocalFile)('subjects_from_names: the parties', () => {
  it('gives each its role, the role\'s side and its place; the judge is a party of its proceeding', async () => {
    const at = await ground();
    const practice = await practiceRow(at, 'P-001', { client: 'Mario Rossi', counterparty: 'Verdi S.r.l.', counterpartyLawyer: 'Avv. Carlo Ferri' });
    await proceedingRow(at, practice.id, 'P-001-A', { judge: 'Dott.ssa Anna Neri' });
    await proceedingRow(at, practice.id, 'P-001-B', { judge: 'dott.ssa anna neri' });
    await proceedingRow(at, practice.id, 'P-001-C', { judge: 'Dott. Luca Bruni' });
    await proceedingRow(at, practice.id, 'P-001-D');
    const other = await practiceRow(at, 'P-002', { counterparty: 'Mario Rossi' });
    await proceedingRow(at, other.id, 'P-002-A', { judge: 'Dott.ssa Anna Neri' });
    const { reports } = await upgrade(at, STEP);
    expect(await parties()).toEqual([
      'P-001 client ours 0 Mario Rossi', 'P-001 counterparty theirs 1 Verdi S.r.l.', 'P-001 counterparty_lawyer theirs 2 Avv. Carlo Ferri',
      'P-001-A judge neutral 3 Dott.ssa Anna Neri', 'P-001-B judge neutral 4 Dott.ssa Anna Neri', 'P-001-C judge neutral 5 Dott. Luca Bruni',
      'P-002 counterparty theirs 0 Mario Rossi', 'P-002-A judge neutral 1 Dott.ssa Anna Neri',
    ]);
    // One judge, three proceedings, one subject; a party of a proceeding is a party of that proceeding's practice.
    expect(await prisma.workSubject.count({ where: { name: 'Dott.ssa Anna Neri' } })).toBe(1);
    const judges = await prisma.workParty.findMany({ where: { role: 'judge' }, select: { practiceId: true, proceeding: { select: { practiceId: true } }, label: true, version: true, registerId: true } });
    expect(judges).toHaveLength(4);
    for (const judge of judges) expect(judge).toMatchObject({ practiceId: judge.proceeding?.practiceId, label: null, version: 1, registerId: at.registerId });
    expect(await prisma.workParty.count({ where: { role: { not: 'judge' }, proceedingId: { not: null } } })).toBe(0);
    expect(reports).toEqual(['work upgrade subjects_from_names: subjects=5 parties=8 practices=2 judges=4']);
    // What the tables hold is whole: every link names a row, every CHECK holds.
    expect(await prisma.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);
  });

  it('puts a party in the trash exactly when its practice or its proceeding is, with the same instant', async () => {
    const at = await ground();
    const together = new Date('2026-12-01T10:00:00.000Z');
    const alone = new Date('2026-11-20T08:30:00.000Z');
    const trashed = await practiceRow(at, 'P-001', { client: 'Mario Rossi', deletedAt: together });
    await proceedingRow(at, trashed.id, 'P-001-A', { judge: 'Dott.ssa Anna Neri', deletedAt: together });
    // Trashed by itself, before its practice: it comes back by itself, so its party carries its own instant.
    await proceedingRow(at, trashed.id, 'P-001-B', { judge: 'Dott. Luca Bruni', deletedAt: alone });
    const live = await practiceRow(at, 'P-002', { client: 'Mario Rossi' });
    await proceedingRow(at, live.id, 'P-002-A', { judge: 'Dott.ssa Anna Neri' });
    await proceedingRow(at, live.id, 'P-002-B', { judge: 'Dott. Luca Bruni', deletedAt: alone });
    await upgrade(at, STEP);
    const rows = await prisma.workParty.findMany({ select: { role: true, deletedAt: true, practice: { select: { code: true } }, proceeding: { select: { code: true } } } });
    expect(rows.map((row) => `${row.proceeding?.code ?? row.practice.code} ${row.role} ${row.deletedAt?.toISOString() ?? 'live'}`).sort()).toEqual([
      `P-001 client ${together.toISOString()}`, `P-001-A judge ${together.toISOString()}`, `P-001-B judge ${alone.toISOString()}`,
      'P-002 client live', 'P-002-A judge live', `P-002-B judge ${alone.toISOString()}`,
    ]);
    // No party is live under a practice or a proceeding in the trash, and the subjects are live in the address book.
    expect(await prisma.workParty.count({ where: { deletedAt: null, OR: [{ practice: { deletedAt: { not: null } } }, { proceeding: { deletedAt: { not: null } } }] } })).toBe(0);
    expect(await prisma.workSubject.count({ where: { deletedAt: null } })).toBe(3);
  });

  it('writes beside the names and changes no practice and no proceeding', async () => {
    const at = await ground();
    const practice = await practiceRow(at, 'P-001', { client: 'Mario Rossi', counterparty: 'Verdi S.r.l.', counterpartyLawyer: 'Avv. Carlo Ferri', counterpartyLawyerPec: 'carlo.ferri@pec.example.invalid', responsible: 'Elena Marchetti' });
    const proceeding = await proceedingRow(at, practice.id, 'P-001-A', { judge: 'Dott.ssa Anna Neri' });
    await upgrade(at, STEP);
    expect(await prisma.workPractice.findUniqueOrThrow({ where: { id: practice.id } })).toEqual(practice);
    expect(await prisma.workProceeding.findUniqueOrThrow({ where: { id: proceeding.id } })).toEqual(proceeding);
    // The members are another step's: this one makes none, and no organisation.
    expect(await census()).toMatchObject({ organisations: 0, members: 0, subjects: 4, parties: 4, upgrades: 1 });
  });

  it('takes the practices of every register of the file, each party in its practice\'s register', async () => {
    const at = await ground();
    const branch = await prisma.workRegister.create({ data: { userId: at.userId, kind: 'branch', name: 'Ramo', parentId: at.registerId } });
    await practiceRow(at, 'P-001', { client: 'Mario Rossi' });
    const dossier = await prisma.dossier.create({ data: { name: 'Nel ramo', userId: at.userId } });
    await prisma.workPractice.create({ data: { registerId: branch.id, dossierId: dossier.id, code: 'P-001', client: 'MARIO ROSSI' } });
    await upgrade(at, STEP);
    expect(await prisma.workSubject.count()).toBe(1);
    expect((await prisma.workParty.findMany({ select: { registerId: true } })).map((party) => party.registerId).sort()).toEqual([at.registerId, branch.id].sort());
  });
});

describe.skipIf(!onLocalFile)('subjects_from_names: the log and the report', () => {
  const CANARIES = ['Canarino Rossi', 'Canarina Verdi S.r.l.', 'Avv. Canarino Ferri', 'canarino.ferri@pec.example.invalid', 'Dott.ssa Canarina Neri'];

  async function firm() {
    const at = await ground();
    const practice = await practiceRow(at, 'P-001', { client: CANARIES[0], counterparty: CANARIES[1], counterpartyLawyer: CANARIES[2], counterpartyLawyerPec: CANARIES[3] });
    await proceedingRow(at, practice.id, 'P-001-A', { judge: CANARIES[4] });
    return at;
  }

  it('writes one row per field, with source import and no author: a subject without a code, a party under its practice\'s', async () => {
    const at = await firm();
    await upgrade(at, STEP);
    const id = new Map((await prisma.workSubject.findMany()).map((subject) => [subject.name, subject.id]));
    expect(await imported()).toEqual([
      `subject  kind ∅ person`, `subject  name ∅ ${CANARIES[0]}`,
      `subject  kind ∅ organisation`, `subject  name ∅ ${CANARIES[1]}`,
      `subject  kind ∅ person`, `subject  name ∅ ${CANARIES[2]}`, `subject  pec ∅ ${CANARIES[3]}`,
      `subject  kind ∅ person`, `subject  name ∅ ${CANARIES[4]}`,
      `party P-001 subjectId ∅ ${id.get(CANARIES[0])}`, 'party P-001 role ∅ client', 'party P-001 side ∅ ours',
      `party P-001 subjectId ∅ ${id.get(CANARIES[1])}`, 'party P-001 role ∅ counterparty', 'party P-001 side ∅ theirs',
      `party P-001 subjectId ∅ ${id.get(CANARIES[2])}`, 'party P-001 role ∅ counterparty_lawyer', 'party P-001 side ∅ theirs',
      `party P-001 subjectId ∅ ${id.get(CANARIES[4])}`, 'party P-001 role ∅ judge', 'party P-001 side ∅ neutral', 'party P-001 proceeding ∅ P-001-A',
    ].sort());
    const rows = await prisma.workChange.findMany({ where: { source: 'import' } });
    const iso = (await prisma.workUpgrade.findFirstOrThrow()).doneAt.toISOString();
    for (const row of rows) expect({ author: row.author, authorMemberId: row.authorMemberId, at: row.at.toISOString(), registerId: row.registerId }).toEqual({ author: null, authorMemberId: null, at: iso, registerId: at.registerId });
    await expectNoNameInLogKeys(CANARIES);
    // The log's codes are still codes: the next practice and the next proceeding follow.
    expect((await at.api.post('/practices', {})).body.code).toBe('P-002');
    expect((await at.api.post('/proceedings', { practice: 'P-001' })).body.code).toBe('P-001-B');
  });

  it('reports counts and never a name, to whoever listens and on stderr by default', async () => {
    const at = await firm();
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    const { reportUpgrades, runUpgrades } = await import('../../src/work/upgrade');
    const runs = await prisma.$transaction((tx: unknown) => runUpgrades(tx as never, { userId: at.userId, registerId: at.registerId }, STEP));
    expect(stderr.mock.calls).toEqual([]);
    reportUpgrades(runs);
    const written = stderr.mock.calls.map((call) => String(call[0]));
    expect(written).toEqual(['[lexcraft] work upgrade subjects_from_names: subjects=4 parties=4 practices=1 judges=1\n']);
    const said = [...written, ...consoles.flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(' ')))].join('\n').toLowerCase();
    for (const name of [...CANARIES, 'canarin', at.userId]) expect(said).not.toContain(name.toLowerCase());
  });

  it('runs once: a second run does nothing, and writes nothing', async () => {
    const at = await firm();
    expect((await upgrade(at, STEP)).ran).toEqual(['subjects_from_names']);
    const after = await census();
    // A name written after the step ran is not picked up by running it again: it is done.
    await practiceRow(at, 'P-002', { client: 'Arrivato Dopo' });
    expect(await upgrade(at, STEP)).toEqual({ ran: [], reports: [] });
    expect(await census()).toEqual(after);
  });
});
