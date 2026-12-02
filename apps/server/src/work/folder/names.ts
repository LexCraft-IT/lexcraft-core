import path from 'node:path';

/**
 * Names in the practice folder (spec §8.1), and the one rule about where a write may land. A title, a citation or a
 * client's name becomes a file or folder name only through `safeName`: no separator, no `..`, no control character, no
 * name Windows reserves, a bounded length. `resolveInside` is the second lock: whatever a path is made of, it never
 * leaves the folder's root.
 */

/** The longest a name (without its extension) may be, in characters. Windows paths are short: a deep root eats the rest. */
export const MAX_NAME = 70;

// Not allowed in a name on Windows, plus what an Obsidian link cannot carry (`[ ] # ^ |`) and `%`.
const FORBIDDEN = /[<>:"/\\|?*[\]#^%\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i;

/** A text cut to `max` characters without splitting a surrogate pair. */
function cut(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join('');
}

/**
 * A text as a name: a single line, NFC, the forbidden characters replaced by a space, runs of dots and spaces collapsed,
 * nothing at the edges (a leading dot would hide the file, a trailing dot or space Windows drops), cut to `max`, never a
 * reserved Windows name, never empty (`fallback`).
 */
export function safeName(text: string, fallback = 'senza titolo', max = MAX_NAME): string {
  let name = text.normalize('NFC').replace(FORBIDDEN, ' ').replace(/\s+/g, ' ').replace(/\.{2,}/g, '.');
  name = cut(name, max).replace(/^[.\s]+|[.\s]+$/g, '');
  // The cut may leave a stub of a dotted run at the edge, or a reserved word when it stopped at a dot (`CON.txt`).
  if (name === '' || WINDOWS_RESERVED.test(name) || WINDOWS_RESERVED.test(name.split('.')[0])) return name === '' ? fallback : `_${name}`;
  return name;
}

/** `base` with `suffix` after it, the base shortened so the whole stays within `MAX_NAME`. */
export function withSuffix(base: string, suffix: string): string {
  return `${cut(base, Math.max(1, MAX_NAME - Array.from(suffix).length - 1)).replace(/[.\s]+$/g, '')} ${suffix}`;
}

/**
 * One name for each key: the base name, and where two keys would share it, every one of them with its own short id
 * after the name (never only the later ones, so a name does not change when another item is removed). `keys` come in a
 * stable order; the answer is by key.
 */
export function uniqueNames(items: ReadonlyArray<{ key: string; base: string }>): Map<string, string> {
  const folded = (name: string) => name.toLowerCase();
  const count = new Map<string, number>();
  for (const item of items) count.set(folded(item.base), (count.get(folded(item.base)) ?? 0) + 1);
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const item of items) {
    let name = (count.get(folded(item.base)) ?? 0) > 1 ? withSuffix(item.base, shortId(item.key)) : item.base;
    // The short ids themselves can collide, once in a long while: grow the id.
    for (let length = 8; taken.has(folded(name)); length += 4) name = withSuffix(item.base, shortId(item.key, length));
    taken.add(folded(name));
    out.set(item.key, name);
  }
  return out;
}

/** The first characters of an id, letters and digits only. */
export const shortId = (id: string, length = 6): string => id.replace(/[^a-zA-Z0-9]/g, '').slice(0, length) || 'x';

/**
 * The absolute path of a relative path under `root`, and nothing outside it: an absolute path, a drive, a `..` segment,
 * an empty segment or a NUL byte is refused (it throws), whatever made it.
 */
export function resolveInside(root: string, relative: string): string {
  if (relative === '' || relative.includes('\u0000') || path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)) throw new Error('path outside the folder');
  const segments = relative.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..' || segment.includes('\\'))) throw new Error('path outside the folder');
  const target = path.resolve(root, ...segments);
  const base = path.resolve(root);
  if (target !== base && !target.startsWith(base.endsWith(path.sep) ? base : base + path.sep)) throw new Error('path outside the folder');
  return target;
}
