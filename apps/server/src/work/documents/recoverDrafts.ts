import { workDb } from '../db';
import { commitFromDraft, RECOVERED_NOTE } from '../service/documentDrafts';
import { workStore } from './store';

/**
 * The drafts' recovery (editor spec 2026-12-14-work-document-editor-design §2.1): the editor's window may have closed, the
 * app quit or the computer stopped before its last commit, and no session survives a launch. So, at every launch, behind the
 * one-time steps' gate and before the orphans' sweep (`sweep.ts`), every draft of a live document becomes a version,
 * `source = editor-recovered`, with the note «Salvata alla riapertura dell'app». «A version at every closing» holds.
 *
 * - A draft of a document in the trash stays a draft: its version is made when the document is restored and the app is
 *   next opened (§2.5).
 * - A draft the editor may no longer write (the document's current file is now a PDF that is no copy, or one no editor
 *   opens) is left as it is, for the lawyer to discard.
 * - A draft saved again after the list was read belongs to an editor opened since: it is left to it.
 * - One draft at a time, each its own transaction: a draft that fails (its file is gone) stops nothing else, and is counted,
 *   never named.
 *
 * Not a one-time step of `upgrade/`: it runs at every launch.
 */

export async function recoverDrafts(report: (message: string) => void = (message) => void process.stderr.write(`[lexcraft] ${message}\n`)): Promise<number> {
  if (!workStore()) return 0;
  const drafts = await workDb.workDocumentDraft.findMany({
    where: { document: { deletedAt: null, practice: { deletedAt: null } } },
    select: { id: true, documentId: true, register: { select: { userId: true } } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  let recovered = 0;
  let left = 0;
  for (const draft of drafts) {
    try {
      await commitFromDraft(draft.register.userId, draft.documentId, { session: null, version: null, source: 'editor-recovered', note: RECOVERED_NOTE, draftId: draft.id });
      recovered += 1;
    } catch {
      left += 1;
    }
  }
  if (recovered > 0) report(`work documents: ${recovered} draft(s) saved as versions`);
  if (left > 0) report(`work documents: ${left} draft(s) could not be saved as versions and were left`);
  return recovered;
}
