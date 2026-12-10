import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { AppError } from '../../src/middleware/errorHandler';
import { MAX_ASKS, MAX_BLOCKS, readBody, sizeOf, usesOf } from '../../src/work/templates/body';
import { TEMPLATE_FIELDS } from '../../src/work/templates/fields';

/** The text of a template (spec 2026-12-10 §4.5): what is let in, what is cleaned, what is refused. */

const text = (value: string, marks?: string[]) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
const p = (...content: unknown[]) => ({ type: 'paragraph', style: 'text', content });
const list = (...content: unknown[]) => ({ type: 'list', ordered: false, items: [{ content }] });
const doc = (...content: unknown[]) => ({ schemaVersion: 1, content });
/** 400 (the schema), 422 (a bound), or what was read. */
const outcome = (sent: unknown) => {
  try {
    return readBody(sent);
  } catch (error) {
    if (error instanceof ZodError) return 400;
    if (error instanceof AppError) return error.statusCode;
    throw error;
  }
};

describe('a template’s text', () => {
  it('is read back as it was sent, with every kind of node', () => {
    const sent = doc(
      { type: 'paragraph', style: 'title', align: 'center', content: [text('Diffida', ['bold'])] },
      p(text('Gentile '), { type: 'field', name: 'controparte.nome', marks: ['bold', 'underline'] }, { type: 'break' }, { type: 'ask', label: 'Somma richiesta' }, { type: 'ask', label: 'I fatti', long: true }),
      list(p(text('uno')), list(p(text('due')), list(p(text('tre'))))),
      { type: 'table', headerRow: true, rows: [[[p(text('Voce'))], [p(text('Importo'))]], [[p()], [p({ type: 'field', name: 'oggi' })]]] },
      { type: 'pageBreak' },
    );
    const read = readBody(sent);
    expect(read).toEqual(sent);
    expect(usesOf(read)).toEqual({ fields: ['controparte.nome', 'oggi'], asks: [{ label: 'Somma richiesta', long: false }, { label: 'I fatti', long: true }] });
    expect(sizeOf(read)).toEqual({ blocks: 5, tables: 1, lists: 1 });
  });

  it('asks the same question once, with a long box if any of them has one', () => {
    expect(usesOf(readBody(doc(p({ type: 'ask', label: 'Fatti' }, { type: 'ask', label: ' Fatti ', long: true }))))).toEqual({ fields: [], asks: [{ label: 'Fatti', long: true }] });
  });

  it('drops controls, marks that turn a text around and half characters; a line end inside a text is a space', () => {
    expect(readBody(doc(p(text('a\u0000b‮c\r\nd\ud800e')))).content).toEqual([p(text('abc  d�e'))]);
    expect(readBody(doc(p(text('<b>{{cliente.nome}}</b> & co')))).content).toEqual([p(text('<b>{{cliente.nome}}</b> & co'))]);
  });

  it.each([
    ['an unknown node', doc({ type: 'image', src: 'https://example.invalid/x.png' })],
    ['an unknown mark', doc(p(text('a', ['link'])))],
    ['a key that is not in the schema', doc({ ...p(text('a')), onclick: 'x' })],
    ['a field that is not in the list', doc(p({ type: 'field', name: 'pratica.note' }))],
    ['a question without words', doc(p({ type: 'ask', label: '  ' }))],
    ['a question past 80 characters', doc(p({ type: 'ask', label: 'x'.repeat(81) }))],
    ['a fourth level of list', doc(list(list(list(list(p())))))],
    ['a table in a table', doc({ type: 'table', headerRow: false, rows: [[[{ type: 'table', headerRow: false, rows: [[[p()]]] }]]] })],
    ['rows of different lengths', doc({ type: 'table', headerRow: false, rows: [[[p()], [p()]], [[p()]]] })],
    ['another version of the schema', { schemaVersion: 2, content: [p()] }],
    ['nothing', doc()],
    ['a text', 'ciao'],
  ])('refuses %s', (_what, sent) => {
    expect(outcome(sent)).toBe(400);
  });

  it('refuses what is past a bound, and does not walk what is too long', () => {
    expect(outcome(doc(...Array.from({ length: 20 }, () => p(text('x'.repeat(19_000))))))).toBe(422);
    expect(outcome(doc(...Array.from({ length: MAX_BLOCKS + 1 }, () => ({ type: 'pageBreak' }))))).toBe(422);
    expect(outcome(doc({ type: 'table', headerRow: false, rows: [Array.from({ length: 21 }, () => [p()])] }))).toBe(422);
    const cells = (count: number) => Array.from({ length: count }, () => [p()]);
    expect(outcome(doc(...Array.from({ length: 10 }, () => ({ type: 'table', headerRow: false, rows: Array.from({ length: Math.ceil(MAX_BLOCKS / 190) }, () => cells(20)) }))))).toBe(422);
    expect(outcome(doc(...Array.from({ length: MAX_ASKS + 1 }, (_, i) => p({ type: 'ask', label: `Domanda ${i}` }))))).toBe(422);
    expect(outcome(doc(p(...Array.from({ length: 501 }, () => ({ type: 'field', name: 'oggi' })))))).toBe(422);
    let deep: unknown = p();
    for (let i = 0; i < 20_000; i += 1) deep = list(deep);
    expect(outcome(doc(deep))).toBe(400);
  });

  it('never repeats in a refusal what was sent', () => {
    try {
      readBody(doc(p({ type: 'field', name: 'CANARIO' }, text('a', ['CANARIO']))));
      expect.unreachable();
    } catch (error) {
      expect(JSON.stringify((error as ZodError).issues.map((issue) => issue.message))).not.toContain('CANARIO');
    }
  });
});

describe('the list of fields', () => {
  it('has each name once, each with its words, and nothing of what the firm keeps for itself', () => {
    const names = TEMPLATE_FIELDS.map((field) => field.name);
    expect(new Set(names).size).toBe(names.length);
    for (const field of TEMPLATE_FIELDS) expect(field.label.length * field.group.length).toBeGreaterThan(0);
    expect(names.filter((name) => /note|esito|diario|tariffa|compenso|preventivo/.test(name))).toEqual([]);
  });
});
