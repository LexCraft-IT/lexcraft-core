import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The data class and the mirror rule of every field of the Work models (spec §11.1, G-638, G-639), read from the
 * `/// class: <class>; mirror: <rule>` comments of `prisma/local/work.prisma`, which stay the one place they are
 * written. `GET /api/work/classes` serves them so the page can mark the fields that hold personal data.
 *
 * Models with client text and no class yet (`AssistantNoteVersion`, `DossierSnapshot`, `TrashEntry`) are not here: the
 * mirror leaves out any model without classes, and theirs come with the mirror's stage.
 */

export type FieldClass = { model: string; name: string; type: string; cls: string | null; mirror: string | null };

/**
 * The scalar and enum fields of the named models of a Prisma schema (all of them when `only` is null), with what their
 * comment says. `known` names models the schema text does not define (the server's, for the fragment alone), so that a
 * relation field to one is skipped like any other relation.
 */
export function schemaFields(schema: string, only: string[] | null, known: string[] = []): FieldClass[] {
  const modelNames = new Set([...known, ...[...schema.matchAll(/^model (\w+) \{/gm)].map((m) => m[1])]);
  const out: FieldClass[] = [];
  let model: string | null = null;
  for (const line of schema.split('\n')) {
    const open = /^model (\w+) \{/.exec(line);
    if (open) { model = open[1]; continue; }
    if (/^\}/.test(line)) { model = null; continue; }
    if (!model || (only && !only.includes(model))) continue;
    const field = /^\s+(\w+)\s+(\w+)(?:\[\])?\??(?:\s|$)/.exec(line);
    if (!field || line.trim().startsWith('//') || modelNames.has(field[2])) continue;
    const doc = /\/\/\/\s*class:\s*([\w-]+);\s*mirror:\s*([\w-]+)\s*$/.exec(line);
    out.push({ model, name: field[1], type: field[2], cls: doc?.[1] ?? null, mirror: doc?.[2] ?? null });
  }
  return out;
}

/** The server models the fragment points its relations at: not defined in it, never classified by it. */
export const FRAGMENT_SERVER_MODELS = ['User', 'Dossier', 'Task'];

/**
 * The fragment's text. From the source tree (a test, `tsx`) it is read from the file; in the bundle of the desktop
 * app's server there is no such file, and esbuild has put the text in (`scripts/build-local.mjs`, `.prisma` as text).
 */
function fragmentText(): string {
  try {
    return readFileSync(path.join(__dirname, '../../prisma/local/work.prisma'), 'utf8');
  } catch {
    return require('../../prisma/local/work.prisma') as string;
  }
}

export type WorkClass = { model: string; field: string; class: string; mirror: string };

/** `{ model, field, class, mirror }` for every classified field of the fragment's models. */
export function workClasses(text: string = fragmentText()): WorkClass[] {
  return schemaFields(text, null, FRAGMENT_SERVER_MODELS)
    .filter((field): field is FieldClass & { cls: string; mirror: string } => field.cls !== null && field.mirror !== null)
    .map((field) => ({ model: field.model, field: field.name, class: field.cls, mirror: field.mirror }));
}
