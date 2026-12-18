import { randomInt } from 'node:crypto';
import { WORDS_IT } from './wordsIt';

/**
 * The password of an exported archive (spec 2026-12-17-desktop-export-all-design.md, «A long password, always»). The
 * zip's key derivation is weak (PBKDF2-SHA1, 1,000 rounds), so a short password falls to an offline attack: the server
 * refuses one that is not long, and proposes a phrase of five words drawn from 2,048 (55 bits). It never stores either;
 * the keychain keeps one only when the lawyer asks (`export.ts`). Messages are fixed Italian text, never an echo.
 */

export const MIN_CHARACTERS = 16;
export const MIN_WORDS = 4;
export const PHRASE_WORDS = 5;
export const MAX_PASSWORD = 1024;

/** A phrase of five words, joined by hyphens: one token to type, no space to lose at either end. */
export function proposePhrase(draw: (max: number) => number = randomInt): string {
  return Array.from({ length: PHRASE_WORDS }, () => WORDS_IT[draw(WORDS_IT.length)]).join('-');
}

/** Passwords that are long and yet among the first an attacker tries. Compared lower case, separators removed. */
const KNOWN = new Set([
  'passwordpassword',
  'password12345678',
  'password123456789',
  '1234567890123456',
  '12345678901234567890',
  'qwertyuiopasdfgh',
  'qwertyuiopasdfghjkl',
  '1q2w3e4r5t6y7u8i',
  'abcdefghijklmnop',
  'iloveyouiloveyou',
  'lexcraftlexcraft',
  'lexcraft12345678',
  'avvocatoavvocato',
  'avvocato12345678',
]);

const SEPARATORS = /[\s\-_.,;:/]+/u;

/** The words of a password: runs of at least three letters or digits between separators. */
function wordsOf(password: string): string[] {
  return password.split(SEPARATORS).filter((part) => /^[\p{L}\p{N}]{3,}$/u.test(part));
}

/** Whether the text is one run repeated («aaaa…», «abcabc…», «gattogatto…»). */
function isRepeatedRun(text: string): boolean {
  for (let period = 1; period <= text.length / 2; period++) {
    if (text === text.slice(0, period).repeat(Math.ceil(text.length / period)).slice(0, text.length)) return true;
  }
  return false;
}

/** Whether the characters climb or fall by one, all the way («123456…», «abcdef…»). */
function isSequence(text: string): boolean {
  if (text.length < 3) return false;
  const step = text.charCodeAt(1) - text.charCodeAt(0);
  if (Math.abs(step) !== 1) return false;
  for (let i = 2; i < text.length; i++) if (text.charCodeAt(i) - text.charCodeAt(i - 1) !== step) return false;
  return true;
}

/** null when the password may be used; otherwise the reason, for the lawyer. */
export function passwordProblem(password: string): string | null {
  if (password.length === 0) return 'Scegliere una password.';
  if (password.length > MAX_PASSWORD) return 'La password è troppo lunga.';
  if (/[\u0000-\u001f\u007f]/.test(password)) return 'La password contiene un carattere non valido.';
  if (password !== password.trim()) return 'Togliere gli spazi all’inizio e alla fine della password.';
  const characters = [...password.normalize('NFC')].length;
  const words = wordsOf(password).length;
  if (characters < MIN_CHARACTERS && words < MIN_WORDS) {
    return `La password è troppo corta: servono almeno ${MIN_CHARACTERS} caratteri o ${MIN_WORDS} parole. Si può usare la frase proposta.`;
  }
  const bare = password.normalize('NFC').toLowerCase().replace(new RegExp(SEPARATORS.source, 'gu'), '');
  if (KNOWN.has(bare) || isRepeatedRun(bare) || isSequence(bare)) return 'La password è tra le prime che si provano: sceglierne un’altra, o usare la frase proposta.';
  const distinct = new Set(wordsOf(password.toLowerCase()));
  if (characters < MIN_CHARACTERS && distinct.size < MIN_WORDS) return `Le parole devono essere almeno ${MIN_WORDS} e diverse fra loro.`;
  return null;
}
