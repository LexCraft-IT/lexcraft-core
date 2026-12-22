import { prisma } from '../lib/prisma';
import { Prisma } from '../lib/db';
import { AppError } from '../middleware/errorHandler';
import { LIMITS } from '../schemas/lingo/corso';
import { NOTE_SELECT, lockStudy } from './courseStudy';

/**
 * The learner's own notes on a lesson (core spec 2026-12-22-learn-courses-community-design §4): words of one block, by
 * `(inizio, citazione)` in the block's plain text as the web draws it (`lessonFormat.ts`), and what the learner wrote on
 * them. Never a glossa: they hang on the enrolment, so publishing a course cannot carry them, and no connected
 * application reads or writes them (`userSession` in the routes, absent from `courseStructure`).
 *
 * The server does not check that the quote is the slice at its start: that would need a second parser of the lesson's
 * format, and a wrong place harms only its author. The web draws a mark only when the two agree, and lists every note.
 */

export interface NoteInput {
  bloccoId: string;
  inizio: number;
  citazione: string;
  testo: string;
}

const NOTE_NOT_FOUND = 'Nota non trovata.';

export async function addNote(userId: string, corsoId: string, moduloId: string, input: NoteInput) {
  return prisma.$transaction(async (tx) => {
    // The course held as every study write holds it: a trash waits for the note, or the note finds the course gone.
    const enrolment = await lockStudy(tx, userId, corsoId);
    const block = await tx.lingoCorsoBlocco.findFirst({ where: { id: input.bloccoId, moduloId, modulo: { corsoId } }, select: { id: true } });
    if (!block) throw new AppError(404, 'Blocco non trovato.');
    if ((await tx.lingoCorsoNota.count({ where: { iscrizioneId: enrolment.id, blocco: { moduloId } } })) >= LIMITS.notesPerModule) {
      throw new AppError(409, `Un modulo tiene al massimo ${LIMITS.notesPerModule} note: eliminane una.`);
    }
    return tx.lingoCorsoNota.create({ data: { iscrizioneId: enrolment.id, ...input }, select: NOTE_SELECT });
  });
}

/** The caller's note of this course: by its enrolment, so another person's id is a 404. */
const own = (userId: string, corsoId: string, notaId: string): Prisma.LingoCorsoNotaWhereInput => ({
  id: notaId,
  iscrizione: { corsoId, utenteId: userId },
});

export async function editNote(userId: string, corsoId: string, notaId: string, testo: string) {
  return prisma.$transaction(async (tx) => {
    await lockStudy(tx, userId, corsoId);
    const { count } = await tx.lingoCorsoNota.updateMany({ where: own(userId, corsoId, notaId), data: { testo } });
    if (count === 0) throw new AppError(404, NOTE_NOT_FOUND);
    return tx.lingoCorsoNota.findUniqueOrThrow({ where: { id: notaId }, select: NOTE_SELECT });
  });
}

export async function deleteNote(userId: string, corsoId: string, notaId: string): Promise<void> {
  const { count } = await prisma.lingoCorsoNota.deleteMany({ where: own(userId, corsoId, notaId) });
  if (count === 0) throw new AppError(404, NOTE_NOT_FOUND);
}
