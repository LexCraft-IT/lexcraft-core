import { prisma } from '../lib/prisma';
import type { Mail } from '../auth/mailer';
import { practicesInApp } from '../middleware/practiceGate';
import { deleteDossierFileRows, removeDossierDir } from './fileStore';

/**
 * The practices made on the web before 1.82.0 (T196). Since G-800 the online server sends no practice to the browser,
 * but the ones made before are still in its database. The owners decided (16 December 2026) to tell each person by
 * mail, then delete them thirty days later; the privacy notice says so. Both steps are run by hand on the online server
 * (`src/utils/legacy-practices.ts`): a mail goes only when the owner approves the sending.
 *
 * A practice is a dossier of a kind other than `studio`. The desktop app's local mode keeps its practices: nothing
 * here runs there.
 */
export const NOTICE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const NOT_STUDY = { kind: { not: 'studio' as const } };

function onlineOnly(): void {
  if (!practicesInApp()) throw new Error('The practices of the desktop app are its own: nothing to clean up in local mode.');
}

/** Each person who has practices online: their address and how many. No practice's name: it may name a client. */
export async function legacyPracticeOwners(): Promise<{ userId: string; email: string; practices: number }[]> {
  onlineOnly();
  const groups = await prisma.dossier.groupBy({ by: ['userId'], where: NOT_STUDY, _count: { _all: true } });
  if (groups.length === 0) return [];
  const users = await prisma.user.findMany({ where: { id: { in: groups.map((g) => g.userId) } }, select: { id: true, email: true } });
  const emailById = new Map(users.map((u) => [u.id, u.email]));
  return groups
    .filter((g) => emailById.has(g.userId))
    .map((g) => ({ userId: g.userId, email: emailById.get(g.userId)!, practices: g._count._all }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

const dateIt = (date: Date): string =>
  date.toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' });

/** The notice: what happens, when, and how to keep a copy. */
export function legacyPracticesMail(to: string, practices: number, deleteOn: Date): Mail {
  const what = practices === 1 ? 'una pratica' : `${practices} pratiche`;
  const lines = [
    `Sul web di LexCraft hai ${what} creat${practices === 1 ? 'a' : 'e'} prima della versione 1.82.0.`,
    'Le pratiche, con i dati dei tuoi clienti, ora stanno solo nell’app da scrivania, sul tuo computer: il web non le mostra più.',
    `Le cancelleremo dal nostro server il ${dateIt(deleteOn)}, con i loro atti, i compiti e i file.`,
    'Se vuoi tenerne una copia, prima di quella data apri il web, vai in Impostazioni e scegli «Scarica i miei dati»: la copia contiene le pratiche, le loro voci, gli atti e i compiti.',
    'I file caricati nelle pratiche non sono nella copia: se ti servono, scrivi a privacy@lexcraft.it e te li mandiamo.',
    'Non devi fare altro: il tuo account e i dossier di studio restano come sono.',
  ];
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    to,
    subject: 'Le tue pratiche sul web di LexCraft saranno cancellate',
    text: [...lines, '', '— LexCraft'].join('\n'),
    html: [
      '<!DOCTYPE html><html lang="it"><body style="font-family:Georgia,serif;color:#1f2937;max-width:560px;margin:0 auto;padding:24px">',
      ...lines.map((line) => `<p style="margin:0 0 12px">${escape(line)}</p>`),
      '<p style="margin:24px 0 0;color:#6b7280">— LexCraft</p>',
      '</body></html>',
    ].join(''),
  };
}

/** The date the practices may go: thirty days after the notice, never earlier. */
export const deletionDate = (noticeSentOn: Date): Date => new Date(noticeSentOn.getTime() + NOTICE_DAYS * DAY_MS);

/**
 * Deletes every practice still online, with what is filed under it: its entries, snapshots and tasks (by cascade), its
 * acts (whose link to the dossier would otherwise be cleared, leaving them reachable as acts filed under no dossier),
 * its files' rows and keys in the same transaction, the files on disk after the commit. Refused before thirty days
 * from the notice. Returns how many practices went.
 */
export async function deleteLegacyPractices(noticeSentOn: Date, now: Date = new Date()): Promise<number> {
  onlineOnly();
  if (now.getTime() < deletionDate(noticeSentOn).getTime()) {
    throw new Error(`The notice was sent on ${noticeSentOn.toISOString().slice(0, 10)}: the practices may go from ${deletionDate(noticeSentOn).toISOString().slice(0, 10)}.`);
  }
  const practices = await prisma.dossier.findMany({ where: NOT_STUDY, select: { id: true, userId: true } });
  let deleted = 0;
  for (const { id, userId } of practices) {
    const filesToRemove = await prisma.$transaction(async (tx) => {
      await tx.atto.deleteMany({ where: { dossierId: id } });
      const { count } = await tx.dossier.deleteMany({ where: { id, ...NOT_STUDY } });
      if (count === 0) return false;
      deleted += 1;
      return deleteDossierFileRows(tx, userId, id);
    });
    if (filesToRemove) await removeDossierDir(userId, id);
  }
  return deleted;
}
