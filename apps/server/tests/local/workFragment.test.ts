import { describe, it, expect } from 'vitest';
import { deriveLocalSchema, parseFragment } from '../../scripts/local-schema';

/**
 * The derivation's reading of prisma/local/work.prisma (spec §1, §10 «Schema»): header directives placed on the
 * server's models, the blocks appended, and every name it cannot place refused.
 */
const SOURCE = `generator client {
  provider = "prisma-client"
  output   = "../src/generated/prisma"
}

datasource db {
  provider = "postgresql"
}

model User {
  id   String @id
  name String

  @@map("users")
}

model Plain {
  id String @id
}

model Task {
  id    String @id
  title String
  // A comment before the block attributes.

  @@index([title])
  @@map("tasks")
}
`;

const FRAGMENT = `// The header: comments are free.
/// back-relation User.things Thing[]
/// local-field Task.thingId String? @map("thing_id") /// class: non-personal; mirror: yes
/// local-field Task.thing Thing? @relation(fields: [thingId], references: [id], onDelete: SetNull)

// Not a directive and not attached to the block below.

/// A thing.
model Thing {
  id     String @id
  userId String @map("user_id")
  user   User   @relation(fields: [userId], references: [id])
  tasks  Task[]

  @@map("things")
}
`;

const withHeader = (header: string): string => `${header}\n\n${FRAGMENT.slice(FRAGMENT.indexOf('/// A thing.'))}`;

describe('parseFragment', () => {
  it('reads each directive and keeps the blocks with their documentation, without the header', () => {
    const { directives, blocks } = parseFragment(FRAGMENT);
    expect(directives).toEqual([
      { kind: 'back-relation', model: 'User', field: 'things', rest: 'Thing[]' },
      { kind: 'local-field', model: 'Task', field: 'thingId', rest: 'String? @map("thing_id") /// class: non-personal; mirror: yes' },
      { kind: 'local-field', model: 'Task', field: 'thing', rest: 'Thing? @relation(fields: [thingId], references: [id], onDelete: SetNull)' },
    ]);
    expect(blocks.startsWith('/// A thing.\nmodel Thing {')).toBe(true);
    expect(blocks).not.toMatch(/back-relation|local-field|The header/);
    expect(blocks.endsWith('}\n')).toBe(true);
  });

  it('reads a file with Windows line ends the same', () => {
    expect(parseFragment(FRAGMENT.replace(/\n/g, '\r\n'))).toEqual(parseFragment(FRAGMENT));
  });

  it('accepts a fragment with no directive', () => {
    expect(parseFragment('model A {\n  id String @id\n}\n').directives).toEqual([]);
  });

  it('refuses a directive without Model.field', () => {
    expect(() => parseFragment(withHeader('/// back-relation User Thing[]'))).toThrow(/line 1: malformed directive/);
  });

  it('refuses a directive with nothing to insert', () => {
    expect(() => parseFragment(withHeader('/// local-field Task.thingId'))).toThrow(/malformed directive/);
  });

  it('refuses a misspelt directive instead of taking it for a comment', () => {
    expect(() => parseFragment(withHeader('/// back-relations User.things Thing[]'))).toThrow(/line 1: .* is not a directive/);
    expect(() => parseFragment(withHeader('/// anything else'))).toThrow(/is not a directive/);
  });

  it('refuses a directive after the first block, or stuck to it', () => {
    expect(() => parseFragment(`${FRAGMENT}\n/// back-relation User.more Thing[]\nmodel B {\n  id String @id\n}\n`)).toThrow(/a directive belongs to the header/);
    expect(() => parseFragment(FRAGMENT.replace('/// A thing.', '/// back-relation User.more Thing[]'))).toThrow(/a directive belongs to the header/);
    expect(() => parseFragment(`${FRAGMENT}\nmodel B {\n  /// back-relation User.more Thing[]\n  id String @id\n}\n`)).toThrow(/a directive belongs to the header/);
  });

  it('refuses a fragment with no block', () => {
    expect(() => parseFragment('/// back-relation User.things Thing[]\n')).toThrow(/no block/);
  });
});

describe('deriveLocalSchema with a fragment', () => {
  const body = (schema: string, model: string): string[] => {
    const start = schema.split('\n').findIndex((line) => line === `model ${model} {`);
    const lines = schema.split('\n').slice(start + 1);
    return lines.slice(0, lines.findIndex((line) => line.startsWith('}')));
  };

  it('places each field after the last field of its model, before its block attributes, and appends the blocks', () => {
    const schema = deriveLocalSchema(SOURCE, FRAGMENT);
    expect(body(schema, 'User')).toEqual(['  id   String @id', '  name String', '  things Thing[]', '', '  @@map("users")']);
    expect(body(schema, 'Task')).toEqual([
      '  id    String @id',
      '  title String',
      '  // A comment before the block attributes.',
      '  thingId String? @map("thing_id") /// class: non-personal; mirror: yes',
      '  thing Thing? @relation(fields: [thingId], references: [id], onDelete: SetNull)',
      '',
      '  @@index([title])',
      '  @@map("tasks")',
    ]);
    expect(body(schema, 'Plain')).toEqual(['  id String @id']);
    expect(schema).toMatch(/\/\/ -+ prisma\/local\/work\.prisma[^\n]*\n\n\/\/\/ A thing\.\nmodel Thing \{/);
    expect(schema).toMatch(/datasource db \{\s*provider = "sqlite"/);
  });

  it('puts a field at the end of a model with no block attribute', () => {
    const schema = deriveLocalSchema(SOURCE, `/// back-relation Plain.things Thing[]\n\n${FRAGMENT.slice(FRAGMENT.indexOf('/// A thing.'))}`);
    expect(body(schema, 'Plain')).toEqual(['  id String @id', '  things Thing[]']);
  });

  it('gives the same file every time', () => {
    expect(deriveLocalSchema(SOURCE, FRAGMENT)).toBe(deriveLocalSchema(SOURCE, FRAGMENT));
  });

  it('is the plain derivation without a fragment', () => {
    const plain = deriveLocalSchema(SOURCE);
    expect(plain).toBe(deriveLocalSchema(SOURCE, null));
    expect(plain).not.toMatch(/Thing|work\.prisma: the local/);
  });

  it('fails on a model the server does not have, naming it', () => {
    expect(() => deriveLocalSchema(SOURCE, FRAGMENT.replace('User.things', 'Nobody.things'))).toThrow(/back-relation Nobody\.things: schema\.prisma has no model Nobody/);
    expect(() => deriveLocalSchema(SOURCE, FRAGMENT.replace('Task.thingId', 'Thing.thingId'))).toThrow(/local-field Thing\.thingId: schema\.prisma has no model Thing/);
  });

  it('fails on a field the model already has, naming it', () => {
    expect(() => deriveLocalSchema(SOURCE, FRAGMENT.replace('User.things', 'User.name'))).toThrow(/back-relation User\.name: model User already has a field name/);
    expect(() => deriveLocalSchema(SOURCE, `${FRAGMENT.replace('/// local-field Task.thing ', '/// local-field Task.thingId String\n/// local-field Task.thing ')}`)).toThrow(/Task\.thingId: model Task already has a field thingId/);
  });

  it('fails when a fragment block has the name of a server block', () => {
    expect(() => deriveLocalSchema(SOURCE, FRAGMENT.replace('model Thing {', 'model Plain {'))).toThrow(/Plain is already a block of schema\.prisma/);
  });
});
