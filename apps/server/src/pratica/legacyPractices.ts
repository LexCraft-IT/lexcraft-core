import { prisma } from '../lib/prisma';
import type { Mail } from '../auth/mailer';
import { practicesInApp } from '../middleware/practiceGate';
import { deleteDossierFileRows, removeDossierDir } from './fileStore';
import { sweepExpiredTrash } from '../trash/trash';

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
    'Da quella versione le pratiche, con i dati dei tuoi clienti, si tengono solo nell’app da scrivania, sul tuo computer. Quelle che hai creato sul web non sono state trasferite nell’app, e il web non le mostra più.',
    `Le cancelleremo dal nostro server il ${dateIt(deleteOn)}, con i loro atti, i compiti e i file.`,
    'Se vuoi tenerne una copia, prima di quella data apri il web, vai in Impostazioni › Dati e privacy e scegli «Esporta i miei dati»: la copia contiene le pratiche, le loro voci, gli atti e i compiti.',
    'I file e le istruzioni delle pratiche non sono nella copia: se ti servono, scrivi a privacy@lexcraft.it e te li mandiamo.',
    'Se avevi pubblicato una pratica nel Forum, quella copia resta pubblica, come ogni contributo che pubblichi: puoi toglierla dal Forum quando vuoi.',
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

/** A day as the command takes it, `YYYY-MM-DD`, at midnight in Rome's winter time (the notices go out in winter). */
export const dayStart = (day: string): Date => new Date(`${day}T00:00:00+01:00`);

/**
 * Deletes every practice still online, from the day the notice promised and not before, but those of the people in
 * `skipUserIds` (a notice that could not be sent). With each practice goes what is filed under it: its entries,
 * snapshots and tasks (by cascade); the assistant's marks on its entries and their note versions (no foreign key);
 * its acts (whose link to the dossier would otherwise be cleared, leaving them reachable as acts filed under no
 * dossier); its files' rows and keys and its instructions in the same transaction, the files on disk after the commit
 * (only where `PRATICA_FILES_DIR` names the store: run it in the server's container). The trash's expired entries go
 * first, a practice's among them, since that sweep otherwise runs only when someone opens the trash.
 * Returns how many practices went.
 */
export async function deleteLegacyPractices(
  deleteOn: Date,
  options: { now?: Date; skipUserIds?: readonly string[] } = {},
): Promise<number> {
  onlineOnly();
  const now = options.now ?? new Date();
  if (now.getTime() < deleteOn.getTime()) {
    throw new Error(`The notice promised ${deleteOn.toISOString().slice(0, 10)}: the practices may not go before.`);
  }
  await sweepExpiredTrash(now);
  const skip = [...(options.skipUserIds ?? [])];
  const practices = await prisma.dossier.findMany({
    where: { ...NOT_STUDY, ...(skip.length > 0 ? { userId: { notIn: skip } } : {}) },
    select: { id: true, userId: true },
  });
  let deleted = 0;
  for (const { id, userId } of practices) {
    const outcome = await prisma.$transaction(async (tx) => {
      const items = (await tx.dossierItem.findMany({ where: { dossierId: id }, select: { id: true } })).map((item) => item.id);
      if (items.length > 0) {
        const marks = (await tx.highlight.findMany({ where: { dossierItemId: { in: items } }, select: { id: true } })).map((h) => h.id);
        await tx.assistantNoteVersion.deleteMany({
          where: { OR: [{ dossierItemId: { in: items } }, ...(marks.length > 0 ? [{ highlightId: { in: marks } }] : [])] },
        });
        await tx.highlight.deleteMany({ where: { id: { in: marks } } });
      }
      await tx.atto.deleteMany({ where: { dossierId: id } });
      const { count } = await tx.dossier.deleteMany({ where: { id, ...NOT_STUDY } });
      if (count === 0) return null;
      return { removeDir: await deleteDossierFileRows(tx, userId, id) };
    });
    if (!outcome) continue;
    deleted += 1;
    if (outcome.removeDir) await removeDossierDir(userId, id);
  }
  return deleted;
}
