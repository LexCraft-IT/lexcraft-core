/**
 * The European Court of Human Rights in the source convention (design
 * docs/superpowers/specs/2026-12-12-ecthr-reader-design.md §3.1–§3.2): a `sentenza` of the court
 * `corte_edu`, named by its first application's number and year and by the day of the judgment,
 * since one application can have a Chamber and a Grand Chamber judgment, or one on the merits and
 * one on just satisfaction. The closed values the item schema, the citation and the key read; the
 * web's twin is `app/src/utils/eduCourt.ts` in lexcraft-web. Both are pinned to
 * `conventions/sources/golden.json`, where the identity is decided (G-744) and the labels are `proposed`.
 */
export const EDU_COURT = 'corte_edu';
export type EduCourt = typeof EDU_COURT;

/** The year of the application: the first are of 1955. */
export const EDU_FIRST_YEAR = 1955;
export const EDU_MAX_NUMERO = 999_999;
export const EDU_COURT_NAME = 'Corte EDU';

export const isEduCourt = (corte: unknown): corte is EduCourt => corte === EDU_COURT;

/** The formation as the reader names it: the Grand Chamber, a section, the plenary Court. */
export const EDU_SECTION = /^(?:grande|plenaria|I|II|III|IV|V)$/;

/** An application as the Court and the convention write it: «43517/09». */
export const EDU_APPLICATION = /^[1-9]\d{0,5}\/\d{2}$/;

/** «43517/09»: the application's number and the last two digits of its year. */
export function eduApplicationLabel(numero: number, anno: number): string {
  return `${numero}/${String(anno % 100).padStart(2, '0')}`;
}

/** «2013-01-08» when the value is a real day written so; null otherwise. */
export function isoDay(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

/** The day of a judgment of the application of year `anno`: a real day, not before that year nor after today. */
export function eduJudgmentDay(value: unknown, anno: number, now: Date = new Date()): string | null {
  const day = isoDay(value);
  if (!day || Number(day.slice(0, 4)) < anno) return null;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return day <= today ? day : null;
}

/** «Grande Camera», «sez. II», «seduta plenaria»: the formation in a citation. */
export function eduSectionLabel(sezione: string | null | undefined): string | null {
  if (!sezione || !EDU_SECTION.test(sezione)) return null;
  if (sezione === 'grande') return 'Grande Camera';
  if (sezione === 'plenaria') return 'seduta plenaria';
  return `sez. ${sezione}`;
}

/** The longest case name a label carries; a longer one is left out, never cut. */
export const EDU_NAME_MAX = 120;

/**
 * The case's name as a citation may carry it (design §3.2, G-745), or null: «Torreggiani e altri c. Italia»,
 * «Bărbulescu c. Romania», «Scoppola c. Italia (n. 2)». Letters, digits, spaces and `. ' ’ - , & ( )` only, runs of
 * spaces made one, at most `EDU_NAME_MAX` characters, a «c.» between two words. A name that does not hold is
 * left out, not trimmed: half a name is another name. The one gate a name passes before it enters a label, here
 * and on the web (`eduLabelName` in `utils/eduCourt.ts`); the label also reaches an MCP client's confirmation dialog, where the only
 * free text must be a plain name the source gave.
 */
export function eduLabelName(parti: unknown): string | null {
  if (typeof parti !== 'string' || parti.length > 4 * EDU_NAME_MAX) return null;
  // a line break is no space: a name across lines is not a plain one
  if (/[\n\r\v\f\u0085\u2028\u2029]/u.test(parti)) return null;
  const name = parti.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (name.length === 0 || name.length > EDU_NAME_MAX) return null;
  if (!/^[\p{L}\p{M}\p{N} .'’&(),-]+$/u.test(name)) return null;
  return /^\S.* c\. \S/u.test(name) ? name : null;
}

/** «ric. n. 43517/09», with « e altri» when the judgment joins other applications. */
export function eduApplicationPhrase(numero: number, anno: number, joined?: readonly string[] | null): string {
  const others = (joined ?? []).filter((a) => EDU_APPLICATION.test(a)).length > 1;
  return `ric. n. ${eduApplicationLabel(numero, anno)}${others ? ' e altri' : ''}`;
}
