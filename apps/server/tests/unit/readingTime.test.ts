import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { slowWords } from './readingTime';

/**
 * Every expression written in the server takes a time that follows the text's length: what a person sends is read on the
 * thread that answers everyone. A new expression is tried with no change here. The composed ones that hold a table's
 * words are met by importing their modules; those made of a person's own words quote every sign of them.
 */
const SRC = path.join(__dirname, '../../src');

const sources = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : sources(at);
    return entry.name.endsWith('.ts') ? [at] : [];
  });

function written(): Array<[string, RegExp]> {
  const found = new Map<string, [string, RegExp]>();
  for (const at of sources(SRC)) {
    const file = ts.createSourceFile(at, readFileSync(at, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isRegularExpressionLiteral(node) && !found.has(node.text)) {
        const end = node.text.lastIndexOf('/');
        const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        found.set(node.text, [`${path.relative(SRC, at)}:${line}`, new RegExp(node.text.slice(1, end), node.text.slice(end + 1))]);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return [...found.values()];
}

/** The expressions composed as the modules that read a reference are loaded. */
async function composed(): Promise<Array<[string, RegExp]>> {
  const found: Array<[string, RegExp]> = [];
  const Plain = globalThis.RegExp;
  globalThis.RegExp = new Proxy(Plain, {
    construct(target, given) {
      const made = new target(...(given as [string, string]));
      found.push([`composed ${found.length + 1}: ${made.source.slice(0, 40)}`, made]);
      return made;
    },
  });
  try {
    await import('../../src/schemas/normEntry');
    await import('../../src/services/merlt/eventMapper');
  } finally {
    globalThis.RegExp = Plain;
  }
  return found;
}

const all = [...written(), ...await composed()];

describe('the time follows the length', () => {
  it('finds the expressions', () => expect(all.length).toBeGreaterThan(350));
  it('knows a slow one', () => {
    expect(slowWords(/^(?:\d ?-? ?)*x/)).not.toBeNull();
    expect(slowWords(/^(?:\d(?: ?-)? ?)*x/)).toBeNull();
  });
  it.each(all)('%s', (_where, expression) => {
    expect(slowWords(expression)).toBeNull();
  });
});
