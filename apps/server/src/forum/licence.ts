import type { Prisma } from '../lib/db';
import { currentText, hasAccepted, serializeText } from '../lingo/texts';

/**
 * The Forum's licence, accepted once per version (T209, plan C4; Guglielmo, 19 December 2026: «a, e CC BY 4.0 anche
 * per il Forum»; Alfred: a licence written only in the privacy notice is weak). Whoever publishes a glossa, a reply or
 * a comment accepts the current `CONTRIBUTO_COMMUNITY` the first time, as a card's author accepts its notice: the
 * write answers 409 with the text, and the next write names it (`accettoTestoId`). The row stores the version it was
 * written under (`licence_text_id`). What was published before stays as it is; an edit asks nothing, since the
 * licence binds what is written from its acceptance on.
 */

/** The write stops for the text: thrown, so the transaction writes nothing and the daily counter gives its point back. */
export class LicenceToAccept extends Error {
  constructor(readonly text: ReturnType<typeof serializeText>) {
    super('licence to accept');
  }
}

export const LICENCE_TO_ACCEPT = 'Prima di pubblicare nella Community devi accettare il testo.';

/** The version the contribution is written under, after the person's acceptance of it; throws `LicenceToAccept`. */
export async function requireLicence(tx: Prisma.TransactionClient, userId: string, accettoTestoId: string | undefined): Promise<string> {
  const current = await currentText(tx, 'CONTRIBUTO_COMMUNITY');
  if (!(await hasAccepted(tx, userId, current.id))) {
    // Only the current version counts: a stale or unknown id writes nothing, and the current text is shown.
    if (accettoTestoId !== current.id) throw new LicenceToAccept(serializeText(current, false));
    // A concurrent duplicate is harmless: the pair (person, version) is unique.
    await tx.lingoAccettazioneTesto.createMany({ data: [{ utenteId: userId, testoId: current.id }], skipDuplicates: true });
  }
  return current.id;
}
