/**
 * Names of people and firms, as Work compares them (spec docs/superpowers/specs/2026-12-03-work-soggetti-members-design.md
 * §2.1, §2.5, §4). Pure functions: nothing here reads the database, and nothing here logs.
 *
 * Three different questions, three functions, on purpose:
 * - `nameKey`: are two written names the same name? Equal after trimming and ignoring case, and nothing more. The
 *   one-time steps join only on this, so «Rossi» and «Avv. Mario Rossi» stay two (the lawyer merges them by hand).
 * - `searchNameOf`: what the address book searches and what proposes duplicates: lower case, no accents, the titles
 *   set aside, `%` and `_` read as spaces. A proposal is never applied by itself.
 * - `kindOfName`: a first guess of person or organisation, from the company form a name ends in. The lawyer may
 *   change it.
 */

/**
 * A written name as it is kept: without NULs (the tables refuse one) and trimmed; null when it names nobody.
 *
 * A name has a letter or a digit. What a firm writes where it has no name («-», «/», «?») and what cannot be seen (a
 * zero-width space, a lone accent, a line separator `trim()` leaves) is no name: as a subject it would stand on both
 * sides of half the practices, and as a name the pseudonymiser replaces it would match every dash of every text.
 */
export function cleanName(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const name = raw.replace(/\u0000/g, '').trim();
  return /[\p{L}\p{N}]/u.test(name) ? name : null;
}

/** The identity of a written name: two names with the same key are one. Trimmed, case ignored, nothing else. */
export function nameKey(name: string): string {
  return name.replace(/\u0000/g, '').trim().normalize('NFC').toLowerCase();
}

/**
 * The titles set aside by the search (spec §2.5), as they are written, with their dot: «Avv.», «Dott.», «Dott.ssa»,
 * «Ing.», «Sig.», «Sig.ra», «Prof.». «Dott.ssa» and «Sig.ra» end a word, so «Sig.Raimondo» loses «Sig.» only.
 */
const TITLE = /^(?:(?:dott\.ssa|sig\.ra)(?:\s+|$)|(?:avv|dott|ing|sig|prof)\.\s*)/;

/**
 * The name as the search reads it: lower case, without accents, single spaces, leading titles set aside.
 *
 * `%` and `_` are read as spaces, in a name as in what is typed in the search: SQLite takes them as wildcards in a
 * `contains` and Prisma does not escape them, so a search for «_» would find the whole address book. With neither on
 * either side, a search finds what contains what was typed and nothing else. What is typed may come out empty (a lone
 * «%»): the caller then finds nothing.
 */
export function searchNameOf(name: string): string {
  let text = name.replace(/\u0000/g, '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[%_]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (;;) {
    const title = TITLE.exec(text);
    if (!title) break;
    const rest = text.slice(title[0].length).trim();
    // A name that is nothing but a title keeps it: the search name is never empty for a name that is not.
    if (rest.length === 0) break;
    text = rest;
  }
  return text;
}

/** The company forms a name may end in (spec §4), without dots and in lower case; «soc. coop.» is one word or two. */
const COMPANY_FORMS = new Set(['srl', 'srls', 'spa', 'sas', 'snc', 'ss', 'soccoop']);

/**
 * `organisation` when the name ends in a company form (S.r.l., S.r.l.s., S.p.A., S.a.s., S.n.c., S.s., soc. coop.),
 * with or without its dots and in any case; `person` otherwise. The form is the name's last word (or last two, for
 * «soc. coop.») and never a part of one: «Tess» is not an S.s.
 */
export function kindOfName(name: string): 'person' | 'organisation' {
  const words = name.replace(/\u0000/g, '').trim().toLowerCase().split(/\s+/).map((word) => word.replace(/\./g, '')).filter((word) => word.length > 0);
  if (words.length < 2) return 'person';
  const last = words[words.length - 1];
  if (COMPANY_FORMS.has(last)) return 'organisation';
  if (words.length >= 3 && last === 'coop' && words[words.length - 2] === 'soc') return 'organisation';
  return 'person';
}

/**
 * The name of the account in the desktop app (`LOCAL_PROFILE.username` of `src/local/profile.ts`, which
 * `tests/work/upgradeMembers.test.ts` holds equal to this): a constant, the same on every computer, that names nobody.
 * It is never given as a name, nor matched against the names a firm wrote.
 */
export const LOCAL_ACCOUNT_NAME = 'profilo-locale';
/** What the organisation and the self member are called when the account has no name of a person to give them. */
export const UNNAMED_ORGANISATION = 'Studio';
export const UNNAMED_SELF = 'Titolare';
