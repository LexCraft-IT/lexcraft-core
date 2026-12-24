import { AppError } from '../../middleware/errorHandler';

/**
 * The order of an editor's writes on a draft (editor spec 2026-12-14-work-document-editor-design §2.6). A session numbers its
 * saves, its commit and its discard, each higher than the last; a save that arrives, or finishes, after a later one of its
 * session is refused, so a late request (a time-out and its retry) never puts an old text over a new one, nor brings back
 * a draft already made a version or discarded. In memory: no request outlives the server it was sent to.
 */
const MAX_SESSIONS = 1000;
const last = new Map<string, number>();
const keyOf = (documentId: string, session: string): string => `${documentId} ${session}`;

const LATE = 'Un salvataggio più recente di questa finestra è già arrivato.';
const late = (): AppError => new AppError(409, LATE, 'document_draft_superseded');

/** Takes `seq` as the session's latest write, or refuses it when it is not. */
export function takeTurn(documentId: string, session: string, seq: number): void {
  const key = keyOf(documentId, session);
  const seen = last.get(key);
  if (seen !== undefined && seq <= seen) throw late();
  last.delete(key); // the newest is last, so the first is the one to forget
  last.set(key, seq);
  if (last.size > MAX_SESSIONS) last.delete(last.keys().next().value as string);
}

/** Refuses a write a later one of its session has overtaken while its file was being written. */
export function assertTurn(documentId: string, session: string, seq: number): void {
  const seen = last.get(keyOf(documentId, session));
  if (seen !== undefined && seen !== seq) throw late();
}
