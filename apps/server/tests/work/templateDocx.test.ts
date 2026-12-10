import { unzipSync } from 'fflate';
import { SaxesParser } from 'saxes';
import { describe, expect, it } from 'vitest';
import type { Letterhead } from '../../src/work/contract';
import { isWordDocument, wordPreview } from '../../src/work/documents/wordPreview';
import { readBody, usesOf } from '../../src/work/templates/body';
import { BUILTIN_KEY, BUILTIN_TEMPLATES, NOT_APPROVED } from '../../src/work/templates/builtin';
import { writeDocx } from '../../src/work/templates/docx';
import { onLocalFile } from './support';
import { dayInWords, euroInWords, fill, namesInWords, timeInWords } from '../../src/work/templates/fill';

/** The values in place, the Word file, the app's own templates (spec 2026-12-10 §5.3, §6, §7). Pure, invented words. */

const look: Letterhead = { version: 0, above: [], below: [], hasLogo: false, logoPlace: 'left', pageNumbers: false, font: 'Times New Roman', size: 12, spacing: 'oneAndHalf', margins: { top: 25, right: 25, bottom: 25, left: 25 } };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const p = (...content: unknown[]) => ({ type: 'paragraph', style: 'text', content });
const text = (value: string, marks?: string[]) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
const read = (...content: unknown[]) => readBody({ schemaVersion: 1, content });
const write = (body: ReturnType<typeof read>, extra: Partial<Parameters<typeof writeDocx>[0]> = {}) => writeDocx({ body, look, letterhead: false, logo: null, warning: null, ...extra });
/** The parts as text, each checked to be well-formed XML. */
function partsOf(file: Buffer): Record<string, string> {
  return Object.fromEntries(
    Object.entries(unzipSync(file)).map(([name, bytes]) => {
      if (!/\.(?:xml|rels)$/.test(name)) return [name, ''];
      const xml = Buffer.from(bytes).toString('utf8');
      const parser = new SaxesParser({ xmlns: true });
      parser.on('error', (error) => { throw error; });
      parser.write(xml).close();
      return [name, xml];
    }),
  );
}

describe('a value in words', () => {
  it('is a day, a time, an amount, a list of names', () => {
    expect([dayInWords('2026-12-10'), dayInWords('2027-03-01')]).toEqual(['10 dicembre 2026', '1° marzo 2027']);
    expect([timeInWords('09:30'), timeInWords('11:05')]).toEqual(['9:30', '11:05']);
    expect([euroInWords(123456), euroInWords(5), euroInWords(100000000)]).toEqual(['€ 1.234,56', '€ 0,05', '€ 1.000.000,00']);
    expect([namesInWords([]), namesInWords(['A']), namesInWords(['A', 'B']), namesInWords(['A', 'B', 'C'])]).toEqual([null, 'A', 'A e B', 'A, B e C']);
  });
});

// `values.ts` reads the local database's client, which the server job must not load.
describe.skipIf(!onLocalFile)('a lawyer’s name', () => {
  it('has the card’s title before it, once, and is as written with none', async () => {
    const { signingName } = await import('../../src/work/templates/values');
    for (const name of ['Giulia Sala', 'Avv. Giulia Sala', 'Avv.Giulia Sala', 'Avvocato Giulia Sala', 'Avv.to Giulia Sala', 'Prof. Avv. Giulia Sala', 'Dott.ssa Giulia Sala', 'Dott. Avv. Giulia Sala']) expect(signingName(name, 'Prof. Avv.'), name).toBe('Prof. Avv. Giulia Sala');
    for (const name of ['Drago Neri', 'Avvenire Bruno', 'Profeta Ugo', 'Dottori Ada']) expect(signingName(name, 'Avv.')).toBe(`Avv. ${name}`);
    expect(signingName('Avv. Giulia Sala', null)).toBe('Avv. Giulia Sala');
  });
});

describe('the values in place', () => {
  const template = read(p(text('Gentile '), { type: 'field', name: 'cliente.nome', marks: ['bold'] }, { type: 'ask', label: 'Somma' }, { type: 'field', name: 'cliente.pec' }));

  it('are text: what a value says is not read again, and its line ends are kept', () => {
    const { body, missing } = fill(template, new Map([['cliente.nome', 'Bianchi & <Figli>\n{{cliente.pec}}']]), new Map([['Somma', '  ']]));
    expect(body.content).toEqual([p(text('Gentile '), text('Bianchi & <Figli>', ['bold']), { type: 'break' }, text('{{cliente.pec}}', ['bold']), { type: 'ask', label: 'Somma' }, { type: 'field', name: 'cliente.pec' })]);
    expect(missing).toEqual({ fields: ['cliente.pec'], asks: ['Somma'] });
    // The template itself is untouched.
    expect(usesOf(template).fields).toEqual(['cliente.nome', 'cliente.pec']);
  });
});

describe('the Word file', () => {
  it('is one that the app’s own reader opens, the same bytes each time, and says nothing of who made it', () => {
    const body = read({ type: 'paragraph', style: 'title', content: [text('Diffida')] }, p(text('Perché così')));
    const file = write(body);
    expect(isWordDocument(file)).toBe(true);
    expect(wordPreview(file)).toContain('Perché così');
    expect(write(body)).toEqual(file);
    expect(Object.keys(partsOf(file)).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/numbering.xml', 'word/styles.xml']);
  });

  it('writes a gap in yellow, and a text that looks like markup as text', () => {
    const { 'word/document.xml': xml } = partsOf(write(read(p(text('</w:t><w:evil/>&amp; "x"'), { type: 'field', name: 'cliente.codice_fiscale' }, { type: 'ask', label: 'Somma <1>' }))));
    expect(xml).toContain('&lt;/w:t&gt;&lt;w:evil/&gt;&amp;amp; &quot;x&quot;');
    expect(xml).not.toContain('<w:evil');
    expect(xml).toContain('<w:highlight w:val="yellow"/></w:rPr><w:t xml:space="preserve">[manca: codice fiscale del cliente]');
    expect(xml).toContain('[manca: Somma &lt;1&gt;]');
  });

  it('gives each list its own count and three levels, and a table equal columns', () => {
    const item = (...content: unknown[]) => ({ content });
    const list = (ordered: boolean, ...items: unknown[]) => ({ type: 'list', ordered, items });
    const file = write(read(
      list(true, item(p(text('uno')), p(text('segue')), list(false, item(p(text('dentro')), list(true, item(p(text('fondo')))))))),
      list(true, item(p(text('di nuovo uno')))),
      { type: 'table', headerRow: true, rows: [[[p(text('a'))], [p(text('b'))]], [[p(text('c'))], [p()]]] },
      { type: 'pageBreak' },
    ));
    const { 'word/document.xml': xml, 'word/numbering.xml': numbering } = partsOf(file);
    expect([...xml.matchAll(/<w:ilvl w:val="(\d)"\/><w:numId w:val="(\d)"\/>/g)].map((m) => `${m[1]}/${m[2]}`)).toEqual(['0/1', '1/2', '2/3', '0/4']);
    expect(numbering.match(/<w:num /g)).toHaveLength(4);
    expect(xml.match(/<w:tc>/g)).toHaveLength(4);
    expect(xml).toContain('<w:tblHeader/>');
    expect(xml).toContain('<w:br w:type="page"/>');
    expect(wordPreview(file)).toContain('fondo');
  });

  it('carries the letterhead and the logo only when the template uses them, and the look always', () => {
    const head: Letterhead = { ...look, font: 'Garamond', size: 11, pageNumbers: true, above: [{ text: 'Studio <Prova>', align: 'center', bold: true }], below: [{ text: 'via Roma 1', align: 'center', bold: false }] };
    const body = read(p(text('x')));
    const plain = partsOf(write(body, { look: head, logo: PNG }));
    expect(Object.keys(plain).some((name) => /header|footer|media/.test(name))).toBe(false);
    expect(plain['word/styles.xml']).toContain('w:ascii="Garamond"');
    expect(plain['word/styles.xml']).toContain('<w:sz w:val="22"/>');
    const full = partsOf(write(body, { look: head, logo: PNG, letterhead: true }));
    expect(full).toHaveProperty(['word/media/logo.png']);
    expect(full['word/header1.xml']).toContain('Studio &lt;Prova&gt;');
    expect(full['word/footer1.xml']).toContain(' PAGE ');
    expect(full['word/document.xml']).toContain('<w:headerReference');
    // No relation leaves the package.
    expect(Object.values(full).join('')).not.toContain('TargetMode="External"');
  });
});

describe('the templates that come with the app', () => {
  it('are each within the schema as they are, with a source, and none is approved until the owner says so', () => {
    expect(BUILTIN_TEMPLATES.map((template) => template.key)).toEqual(['lexcraft.procura-ogni-grado', 'lexcraft.procura-giudizio', 'lexcraft.incarico', 'lexcraft.diffida-imprese', 'lexcraft.diffida', 'lexcraft.comparsa']);
    for (const template of BUILTIN_TEMPLATES) {
      expect(readBody(template.body), template.key).toEqual(template.body);
      expect(template.key).toMatch(BUILTIN_KEY);
      expect(template.source.norms.length).toBeGreaterThan(0);
      // This list grows with the owner's words: a key goes here with its date, in the pull request that names the decision.
      expect(template.approvedOn, template.key).toBeNull();
      expect(template.description.length).toBeLessThanOrEqual(300);
    }
  });

  it('make a document that says nobody approved it, with every gap written out', () => {
    for (const template of BUILTIN_TEMPLATES) {
      const file = write(template.body, { warning: NOT_APPROVED, letterhead: template.letterhead });
      const { 'word/document.xml': xml } = partsOf(file);
      expect(xml.indexOf(NOT_APPROVED)).toBeGreaterThan(0);
      expect(xml).not.toContain('{{');
      for (const ask of usesOf(template.body).asks) expect(xml).toContain(`[manca: ${ask.label.replace(/"/g, '&quot;')}]`);
      expect(wordPreview(file)).toContain('[manca:');
    }
  });

  it('claim the interest of commercial debts only where the debtor owes it', () => {
    const words = (key: string) => JSON.stringify(BUILTIN_TEMPLATES.find((template) => template.key === key)?.body);
    expect(words('lexcraft.diffida-imprese')).toContain('40,00');
    expect(words('lexcraft.diffida')).not.toMatch(/231\/2002|40,00|[Ii]nteressi/);
  });
});
