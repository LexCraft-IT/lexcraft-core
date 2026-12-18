/** What «Esporta tutto» says outside the archive: the name the dialog proposes, the line to the shell's keychain. Pure. */

/** The name the dialog proposes: a date and nothing of the firm or a client. */
export const archiveName = (today: string): string => `LexCraft-tutto-${today}.zip`;

/** The line that asks the shell to keep the password (`src/local/main.ts` documents it). */
export const keychainLine = (name: string, password: string): string =>
  `LEXCRAFT_ARCHIVE_PASSWORD name=${Buffer.from(name, 'utf8').toString('base64')} secret=${Buffer.from(password, 'utf8').toString('base64')}\n`;
