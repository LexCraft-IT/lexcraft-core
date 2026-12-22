import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../noDatabase';
import { EXPORTED, EXPORTED_MODELS, LEFT_OUT, type ExportedTable } from '../../src/work/archive/tables';

/**
 * The tables of «Esporta tutto» (spec 2026-12-17-desktop-export-all-design.md): every model of the local schema is
 * exported or left out with a reason, and what an exported row points to is in the archive, is the profile, or is written
 * as null. Pure: reads the schema's text.
 */

type Relation = { field: string; target: string; optional: boolean; from: string[] };
type Model = { name: string; fields: Set<string>; relations: Relation[] };

function readSchema(): Model[] {
  const text = readFileSync(path.join(__dirname, '../../prisma/local/schema.prisma'), 'utf8');
  const models: Model[] = [];
  for (const match of text.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    const fields = new Set<string>();
    const relations: Relation[] = [];
    for (const line of match[2].split('\n')) {
      const field = /^\s+(\w+)\s+(\w+)(\?|\[\])?/.exec(line);
      if (!field || line.trim().startsWith('//') || line.trim().startsWith('@@')) continue;
      fields.add(field[1]);
      const relation = /@relation\((?:"\w+",\s*)?(?:name:\s*"\w+",\s*)?fields:\s*\[([^\]]*)\]/.exec(line);
      if (relation) relations.push({ field: field[1], target: field[2], optional: field[3] === '?', from: relation[1].split(',').map((name) => name.trim()) });
    }
    models.push({ name: match[1], fields, relations });
  }
  return models;
}

const models = readSchema();
const byName = new Map(models.map((model) => [model.name, model]));

describe('the tables of «Esporta tutto»', () => {
  it('reads the schema', () => {
    expect(models.length).toBeGreaterThan(100);
    expect(byName.get('WorkPractice')?.relations.map((relation) => relation.target)).toContain('Dossier');
  });

  it('decides every model of the local schema: exported, or left out with a reason', () => {
    const undecided = models.map((model) => model.name).filter((name) => !(name in EXPORTED) && !(name in LEFT_OUT));
    expect(undecided, 'a model neither exported nor left out: add it to EXPORTED or LEFT_OUT in src/work/archive/tables.ts').toEqual([]);
    const both = EXPORTED_MODELS.filter((name) => name in LEFT_OUT);
    expect(both).toEqual([]);
    const unknown = [...EXPORTED_MODELS, ...Object.keys(LEFT_OUT)].filter((name) => !byName.has(name));
    expect(unknown, 'a name that is not a model of the local schema').toEqual([]);
    for (const reason of Object.values(LEFT_OUT)) expect(reason.length).toBeGreaterThan(10);
  });

  it('names only columns the models have', () => {
    for (const name of EXPORTED_MODELS) {
      const table: ExportedTable = EXPORTED[name];
      for (const column of [...(table.omit ?? []), ...(table.nulled ?? []), ...(table.users ?? [])]) expect(byName.get(name)?.fields.has(column), `${name}.${column}`).toBe(true);
    }
  });

  it('writes every link of an exported row to the archive, the profile, or null', () => {
    const problems: string[] = [];
    for (const name of EXPORTED_MODELS) {
      const table: ExportedTable = EXPORTED[name];
      for (const relation of byName.get(name)?.relations ?? []) {
        if (relation.target in EXPORTED) continue;
        if (relation.target === 'User') {
          for (const column of relation.from) if (!table.users?.includes(column) && !table.nulled?.includes(column)) problems.push(`${name}.${column} → User: neither a profile link nor nulled`);
          continue;
        }
        for (const column of relation.from) {
          if (!table.nulled?.includes(column)) problems.push(`${name}.${column} → ${relation.target}: not in the archive, not nulled`);
          else if (!relation.optional) problems.push(`${name}.${column} → ${relation.target}: required, cannot be null`);
        }
      }
      for (const column of table.nulled ?? []) {
        const relation = byName.get(name)?.relations.find((candidate) => candidate.from.includes(column));
        if (relation && relation.target in EXPORTED) problems.push(`${name}.${column}: nulled, yet its table is in the archive`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('lists a table after the tables it points to (a table that points to itself is ordered inside it)', () => {
    const position = new Map(EXPORTED_MODELS.map((name, index) => [name as string, index]));
    const late: string[] = [];
    for (const name of EXPORTED_MODELS) {
      for (const relation of byName.get(name)?.relations ?? []) {
        if (relation.target === name || !position.has(relation.target)) continue;
        if ((position.get(relation.target) as number) > (position.get(name) as number)) late.push(`${name} → ${relation.target}`);
      }
    }
    expect(late).toEqual([]);
  });

  it('never writes the keys bound to this computer', () => {
    expect(EXPORTED.WorkDocumentVersion.omit).toContain('wrappedKey');
    expect(EXPORTED.WorkDocumentDraft.omit).toContain('wrappedKey');
    expect(EXPORTED.PraticaFile.omit).toContain('chiaveCifrata');
    for (const model of models) {
      for (const field of model.fields) {
        if (/wrappedKey|chiaveCifrata|tokenHash|secret/i.test(field) && model.name in EXPORTED) {
          const table: ExportedTable = EXPORTED[model.name as keyof typeof EXPORTED];
          expect(table.omit ?? [], `${model.name}.${field}`).toContain(field);
        }
      }
    }
  });
});
