import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../src/lib/prisma';
import { dayStart, deleteLegacyPractices, legacyPracticeOwners, legacyPracticesMail } from '../src/pratica/legacyPractices';
import { createTestUser } from './helpers';

/** The practices made on the web before 1.82.0 (T196): counted, announced, then deleted on the day announced. */
const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(() => {
  // These steps run on the online server; the suite may run on the desktop app's local file.
  vi.stubEnv('LEXCRAFT_MODE', 'online');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function fixtures() {
  const anna = await createTestUser('legacy-anna');
  const bruno = await createTestUser('legacy-bruno');
  const practice = await prisma.dossier.create({ data: { userId: anna.id, name: '[PROVA] Rossi c. Bianchi', kind: 'lavoro' } });
  const study = await prisma.dossier.create({ data: { userId: anna.id, name: '[PROVA] Studio', kind: 'studio' } });
  const brunoPractice = await prisma.dossier.create({ data: { userId: bruno.id, name: '[PROVA] Pratica di Bruno', kind: 'lavoro' } });
  const item = await prisma.dossierItem.create({ data: { dossierId: practice.id, itemType: 'norm', title: '[PROVA] Art. 2043 c.c.' } });
  const studyItem = await prisma.dossierItem.create({ data: { dossierId: study.id, itemType: 'norm', title: '[PROVA] Art. 1218 c.c.' } });
  const mark = (dossierItemId: string) =>
    prisma.highlight.create({
      data: { userId: anna.id, normaKey: 'k', text: 'danno', startOffset: 0, endOffset: 5, dossierItemId, createdByClientId: 'client', assistantText: 'danno', assistantStartOffset: 0 },
    });
  const practiceMark = await mark(item.id);
  const studyMark = await mark(studyItem.id);
  await prisma.assistantNoteVersion.create({ data: { userId: anna.id, highlightId: practiceMark.id, note: '[PROVA]' } });
  await prisma.assistantNoteVersion.create({ data: { userId: anna.id, dossierItemId: item.id, note: '[PROVA]' } });
  const studyVersion = await prisma.assistantNoteVersion.create({ data: { userId: anna.id, highlightId: studyMark.id, note: '[PROVA]' } });
  await prisma.praticaIstruzioni.create({ data: { dossierId: practice.id, userId: anna.id, testo: '[PROVA] Istruzioni' } });
  await prisma.task.create({ data: { userId: anna.id, dossierId: practice.id, title: '[PROVA] Deposito' } });
  const actOfPractice = await prisma.atto.create({ data: { userId: anna.id, dossierId: practice.id, titolo: '[PROVA] Citazione' } });
  const actAlone = await prisma.atto.create({ data: { userId: anna.id, dossierId: null, titolo: '[PROVA] Bozza' } });
  const actOfStudy = await prisma.atto.create({ data: { userId: anna.id, dossierId: study.id, titolo: '[PROVA] Nota' } });
  // A practice trashed long ago: its entry expired, never swept because nobody opened the trash.
  await prisma.trashEntry.create({
    data: { userId: anna.id, kind: 'DOSSIER', label: '[PROVA] Vecchia pratica', summary: {}, payload: { dossier: { kind: 'lavoro' } }, expiresAt: new Date(Date.now() - DAY_MS) },
  });
  return { anna, bruno, practice, study, brunoPractice, studyMark, studyVersion, actOfPractice, actAlone, actOfStudy };
}

describe('legacyPracticeOwners', () => {
  it('names each person with practices and how many, and nobody else', async () => {
    const { anna, bruno } = await fixtures();
    await prisma.dossier.create({ data: { userId: anna.id, name: '[PROVA] Seconda pratica', kind: 'lavoro' } });
    const owners = await legacyPracticeOwners();
    expect(owners).toHaveLength(2);
    expect(owners).toContainEqual({ userId: anna.id, email: anna.email, practices: 2 });
    expect(owners).toContainEqual({ userId: bruno.id, email: bruno.email, practices: 1 });
  });

  it('refuses to run in the desktop app’s local mode, and so does the deletion', async () => {
    vi.stubEnv('LEXCRAFT_MODE', 'local');
    await expect(legacyPracticeOwners()).rejects.toThrow(/local mode/);
    await expect(deleteLegacyPractices(new Date(0))).rejects.toThrow(/local mode/);
  });
});

describe('legacyPracticesMail', () => {
  it('says how many, the date, that nothing was moved, and the export button, without naming a practice', () => {
    const mail = legacyPracticesMail('persona@example.test', 2, dayStart('2027-02-01'));
    expect(mail.to).toBe('persona@example.test');
    expect(mail.text).toContain('2 pratiche create');
    expect(mail.text).toContain('1 febbraio 2027');
    expect(mail.text).toContain('non sono state trasferite');
    expect(mail.text).toContain('Impostazioni › Dati e privacy');
    expect(mail.text).toContain('«Esporta i miei dati»');
    expect(mail.html).toContain('privacy@lexcraft.it');
    // The owners' answer (a): a copy published in the Forum stays, and the notice says so.
    expect(mail.text).toContain('quella copia resta pubblica');
    expect(legacyPracticesMail('p@example.test', 1, new Date()).text).toContain('una pratica creata');
  });
});

describe('deleteLegacyPractices', () => {
  it('refuses before the day the notice promised', async () => {
    await fixtures();
    const deleteOn = new Date(Date.now() + DAY_MS);
    await expect(deleteLegacyPractices(deleteOn)).rejects.toThrow(/may not go before/);
    expect(await prisma.dossier.count({ where: { kind: 'lavoro' } })).toBe(2);
  });

  it('deletes every practice with all that hangs on it, and leaves the study dossiers, the other acts and the skipped', async () => {
    const f = await fixtures();

    expect(await deleteLegacyPractices(new Date(Date.now() - DAY_MS), { skipUserIds: [f.bruno.id] })).toBe(1);

    const dossiers = await prisma.dossier.findMany({ select: { id: true } });
    expect(dossiers.map((d) => d.id).sort()).toEqual([f.study.id, f.brunoPractice.id].sort());
    expect(await prisma.task.count({ where: { userId: f.anna.id } })).toBe(0);
    const acts = await prisma.atto.findMany({ select: { id: true } });
    expect(acts.map((a) => a.id).sort()).toEqual([f.actAlone.id, f.actOfStudy.id].sort());
    expect((await prisma.highlight.findMany({ select: { id: true } })).map((h) => h.id)).toEqual([f.studyMark.id]);
    expect((await prisma.assistantNoteVersion.findMany({ select: { id: true } })).map((v) => v.id)).toEqual([f.studyVersion.id]);
    expect(await prisma.praticaIstruzioni.count()).toBe(0);
    expect(await prisma.trashEntry.count()).toBe(0);
    expect(await prisma.user.count()).toBe(2);
  });
});

describe('the account export the notice points to', () => {
  it('holds the practices with their acts and tasks', async () => {
    const f = await fixtures();
    const exported = JSON.stringify(
      await prisma.dossier.findMany({ where: { userId: f.anna.id }, include: { items: true } }),
    );
    expect(exported).toContain('[PROVA] Rossi c. Bianchi');
    // The export reads dossiers, acts and tasks by user, with no filter on the kind (authController.exportAccountData).
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/controllers/authController.ts', import.meta.url), 'utf8');
    expect(source).toContain("prisma.dossier.findMany({ where: { userId }, include: { items: true, snapshots: true }");
  });
});
