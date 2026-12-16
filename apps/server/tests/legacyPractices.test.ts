import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../src/lib/prisma';
import {
  NOTICE_DAYS,
  deleteLegacyPractices,
  deletionDate,
  legacyPracticeOwners,
  legacyPracticesMail,
} from '../src/pratica/legacyPractices';
import { createTestUser } from './helpers';

/** The practices made on the web before 1.82.0 (T196): counted, announced, then deleted thirty days later. */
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
  const brunoStudy = await prisma.dossier.create({ data: { userId: bruno.id, name: '[PROVA] Studio di Bruno', kind: 'studio' } });
  await prisma.task.create({ data: { userId: anna.id, dossierId: practice.id, title: '[PROVA] Deposito' } });
  const actOfPractice = await prisma.atto.create({ data: { userId: anna.id, dossierId: practice.id, titolo: '[PROVA] Citazione' } });
  const actAlone = await prisma.atto.create({ data: { userId: anna.id, dossierId: null, titolo: '[PROVA] Bozza' } });
  const actOfStudy = await prisma.atto.create({ data: { userId: anna.id, dossierId: study.id, titolo: '[PROVA] Nota' } });
  return { anna, bruno, practice, study, brunoStudy, actOfPractice, actAlone, actOfStudy };
}

describe('legacyPracticeOwners', () => {
  it('names each person with practices and how many, and nobody else', async () => {
    const { anna } = await fixtures();
    await prisma.dossier.create({ data: { userId: anna.id, name: '[PROVA] Seconda pratica', kind: 'lavoro' } });
    expect(await legacyPracticeOwners()).toEqual([{ userId: anna.id, email: anna.email, practices: 2 }]);
  });

  it('refuses to run in the desktop app’s local mode', async () => {
    vi.stubEnv('LEXCRAFT_MODE', 'local');
    await expect(legacyPracticeOwners()).rejects.toThrow(/local mode/);
  });
});

describe('legacyPracticesMail', () => {
  it('says how many, the date, and how to keep a copy, without naming a practice', () => {
    const mail = legacyPracticesMail('persona@example.test', 2, new Date('2027-02-01T00:00:00Z'));
    expect(mail.to).toBe('persona@example.test');
    expect(mail.text).toContain('2 pratiche create');
    expect(mail.text).toContain('1 febbraio 2027');
    expect(mail.text).toContain('Scarica i miei dati');
    expect(mail.html).toContain('privacy@lexcraft.it');
    expect(legacyPracticesMail('p@example.test', 1, new Date()).text).toContain('una pratica creata');
  });
});

describe('deleteLegacyPractices', () => {
  it('refuses before thirty days from the notice', async () => {
    const noticeSentOn = new Date();
    await fixtures();
    await expect(deleteLegacyPractices(noticeSentOn, new Date(noticeSentOn.getTime() + (NOTICE_DAYS - 1) * DAY_MS))).rejects.toThrow(/may go from/);
    expect(await prisma.dossier.count({ where: { kind: 'lavoro' } })).toBe(1);
  });

  it('deletes every practice with its tasks and acts, and leaves the study dossiers and the other acts', async () => {
    const f = await fixtures();
    const noticeSentOn = new Date(Date.now() - NOTICE_DAYS * DAY_MS);
    expect(deletionDate(noticeSentOn).getTime()).toBeLessThanOrEqual(Date.now());

    expect(await deleteLegacyPractices(noticeSentOn)).toBe(1);

    const left = await prisma.dossier.findMany({ select: { id: true } });
    expect(left.map((d) => d.id).sort()).toEqual([f.study.id, f.brunoStudy.id].sort());
    expect(await prisma.task.count({ where: { userId: f.anna.id } })).toBe(0);
    const acts = await prisma.atto.findMany({ select: { id: true } });
    expect(acts.map((a) => a.id).sort()).toEqual([f.actAlone.id, f.actOfStudy.id].sort());
    expect(await prisma.atto.count({ where: { id: f.actOfPractice.id } })).toBe(0);
    expect(await prisma.user.count()).toBe(2);
  });
});
