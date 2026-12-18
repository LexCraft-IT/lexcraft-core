/** What «Esporta tutto» says outside the archive: the name the dialog proposes, the line to the shell's keychain. Pure. */

/**
 * The name the dialog proposes: the day and the time in Rome, nothing of the firm or a client. The time, so that two
 * archives of one day have two names, and so two items in the keychain (one per name).
 */
export const archiveName = (now: Date = new Date()): string => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((part) => [part.type, part.value]));
  return `LexCraft-tutto-${parts.year}-${parts.month}-${parts.day}-${parts.hour}${parts.minute}.zip`;
};

/** The line that asks the shell to keep the password (`src/local/main.ts` documents it). */
export const keychainLine = (name: string, password: string): string =>
  `LEXCRAFT_ARCHIVE_PASSWORD name=${Buffer.from(name, 'utf8').toString('base64')} secret=${Buffer.from(password, 'utf8').toString('base64')}\n`;
