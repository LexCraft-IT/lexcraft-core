/**
 * The template the lawyer chose for the export in the firm's format (spec 2026-12-17-work-firm-workbook-format-design §6.2), kept for
 * the next export of the same session so that the dialog is not asked again.
 *
 * It is remembered **in memory only**, by user, and forgotten when the app closes: the path of a file is personal (a folder's name may be a
 * client's) and Work keeps nothing of the kind in its tables, so remembering it for good would need a column of its own and a migration,
 * which this change does not make. The export says «Cambia modello» (`changeTemplate`) when the lawyer wants another one, and asks again
 * on its own when the file has gone.
 */
const chosen = new Map<string, string>();

export const remember = (userId: string, templatePath: string): void => {
  chosen.set(userId, templatePath);
};
export const remembered = (userId: string): string | null => chosen.get(userId) ?? null;
export const forgetTemplates = (): void => chosen.clear();
