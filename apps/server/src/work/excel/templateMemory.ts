import type { WorkTx } from '../service/common';
import { organisationOf } from '../service/members';

/**
 * The template the lawyer chose for the export in the firm's format (spec 2026-12-17-work-firm-workbook-format-design §6.2, the owner's
 * answer 1a: «scelto una volta»), kept for the next export: the path, in `WorkOrganisation.firmTemplatePath`.
 *
 * - **It is personal** (a folder's name may be a client's) and lives only in the encrypted local file: never mirrored, never logged (no row of
 *   the change log is written for it, which would repeat it), never sent to the page (the organisation's answer names its fields one by one),
 *   and no message of the export repeats it.
 * - **It is written without a new version of the organisation**: it is no field of the firm's settings, and a page that holds the version
 *   it read must not be told its card changed because a template was chosen.
 * - **Cleared** by `changeTemplate` before the dialog is asked again, and by an export that finds the file gone or no longer the firm's.
 */

/** The remembered path, or null (none chosen, or the firm's organisation is not set up yet). */
export async function rememberedTemplate(tx: WorkTx): Promise<string | null> {
  const row = await tx.workOrganisation.findFirst({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { firmTemplatePath: true } });
  return row?.firmTemplatePath ?? null;
}

/** Keeps `templatePath` for the next export, or forgets the one kept (null). */
export async function rememberTemplate(tx: WorkTx, templatePath: string | null): Promise<void> {
  const organisation = await organisationOf(tx);
  if (organisation.firmTemplatePath === templatePath) return;
  await tx.workOrganisation.update({ where: { id: organisation.id }, data: { firmTemplatePath: templatePath } });
}
