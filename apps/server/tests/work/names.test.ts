import { describe, expect, it } from 'vitest';
import { cleanName, kindOfName, nameKey, searchNameOf } from '../../src/work/names';

/**
 * Names as Work compares them (spec 2026-12-03-work-soggetti-members-design §2.1, §2.5, §4). Pure: these run in the
 * server job too. Invented names only.
 */
describe('cleanName: a written name as it is kept', () => {
  it('trims, and gives null for nothing, for blanks and for a name that is only a NUL', () => {
    expect(cleanName('  Mario Rossi \n')).toBe('Mario Rossi');
    expect(cleanName(' Mario Rossi ')).toBe('Mario Rossi');
    expect(cleanName('Mario  Rossi')).toBe('Mario  Rossi');
    for (const blank of [null, undefined, '', '   ', '\t\r\n', ' ', '\u0000', ' \u0000 ']) expect(cleanName(blank)).toBeNull();
  });

  it('keeps only a name with a letter or a digit: a dash, a mark or what cannot be seen names nobody', () => {
    const nobody = ['-', ' - ', '/', '?', '...', '—', '–', '«»', '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~', '\u200b', '\u0085', '\u2028', '\u2029', '\u3000', '\ufeff', '\u0301', '\u000b\u000c', '\u200b-\u200b'];
    for (const text of nobody) expect({ text, name: cleanName(text) }).toEqual({ text, name: null });
    // With one, it is a name, and it is kept as written.
    for (const text of ['-a-', '12', 'n.d.', 'A', 'Иванов', '王小明', 'D\'Àngelo', '3M S.p.A.']) expect(cleanName(text)).toBe(text);
  });

  it('takes a NUL out, which the tables refuse, and changes nothing else', () => {
    expect(cleanName('Mario\u0000 Rossi')).toBe('Mario Rossi');
    expect(cleanName('Avv. Niccolò D\'Àngelo')).toBe('Avv. Niccolò D\'Àngelo');
    expect(cleanName('x'.repeat(300))).toBe('x'.repeat(300));
  });
});

describe('nameKey: whether two written names are one', () => {
  it('ignores case and the spaces around, and nothing else', () => {
    expect(nameKey(' ELENA Marchetti ')).toBe(nameKey('elena marchetti'));
    expect(nameKey('Niccolò')).toBe(nameKey('NICCOLÒ'));
    // The same letter, composed or not, is the same name.
    expect(nameKey('Niccolò')).toBe(nameKey('Niccolò'));
  });

  it('keeps apart what only looks alike: a title, an accent, a second space, a company form', () => {
    const different = [['Rossi', 'Avv. Mario Rossi'], ['Mario Rossi', 'Avv. Mario Rossi'], ['Niccolo', 'Niccolò'], ['Mario Rossi', 'Mario  Rossi'], ['Verdi', 'Verdi S.r.l.'], ['Verdi S.r.l.', 'Verdi Srl']];
    for (const [a, b] of different) expect({ a, b, same: nameKey(a) === nameKey(b) }).toEqual({ a, b, same: false });
  });
});

describe('searchNameOf: what the address book searches', () => {
  it('is lower case, without accents, with single spaces', () => {
    expect(searchNameOf('  Niccolò   D\'Àngelo ')).toBe('niccolo d\'angelo');
    expect(searchNameOf('VERDI S.r.l.')).toBe('verdi s.r.l.');
    // `%` and `_` are wildcards to SQLite's LIKE: in a name and in what is searched they are read as spaces.
    expect(searchNameOf('100% Bio_Sud S.r.l.')).toBe('100 bio sud s.r.l.');
    expect(searchNameOf('Rossi_Mario')).toBe('rossi mario');
    for (const nothing of ['%', '_', ' %_% ', '\u0301']) expect(searchNameOf(nothing)).toBe('');
  });

  it.each([
    ['Avv. Carlo Ferri', 'carlo ferri'],
    ['avv.Carlo Ferri', 'carlo ferri'],
    ['Dott. Anna Neri', 'anna neri'],
    ['Dott.ssa Anna Neri', 'anna neri'],
    ['Ing. Luca Bruni', 'luca bruni'],
    ['Sig. Mario Rossi', 'mario rossi'],
    ['Sig.ra Maria Rossi', 'maria rossi'],
    ['Prof. Avv. Carlo Ferri', 'carlo ferri'],
    ['PROF.  AVV.  Carlo Ferri', 'carlo ferri'],
  ])('sets the title of «%s» aside', (name, expected) => {
    expect(searchNameOf(name)).toBe(expected);
  });

  it('takes off a title only where it is one: at the start, with its dot, as a whole word', () => {
    expect(searchNameOf('Avv Carlo Ferri')).toBe('avv carlo ferri');
    expect(searchNameOf('Carlo Ferri Avv.')).toBe('carlo ferri avv.');
    expect(searchNameOf('Sig.Raimondo Bianchi')).toBe('raimondo bianchi');
    expect(searchNameOf('Ingrid Bruni')).toBe('ingrid bruni');
    expect(searchNameOf('Profumi Verdi S.r.l.')).toBe('profumi verdi s.r.l.');
    expect(searchNameOf('Dottori Associati')).toBe('dottori associati');
  });

  it('is never empty for a name that is not: a name that is only a title keeps it', () => {
    expect(searchNameOf('Avv.')).toBe('avv.');
    expect(searchNameOf('Dott.ssa')).toBe('dott.ssa');
    expect(searchNameOf('Prof. Avv.')).toBe('avv.');
    for (const name of ['Mario Rossi', 'Avv. Carlo Ferri', 'x', 'À', 'Sig.ra', '§', '12']) expect(searchNameOf(name).length).toBeGreaterThan(0);
  });

  it('gives the same search name to the spellings the duplicates should propose together', () => {
    expect(searchNameOf('Avv. Mario Rossi')).toBe(searchNameOf('MARIO ROSSI'));
    expect(searchNameOf('Niccolò Bruni')).toBe(searchNameOf('Niccolo Bruni'));
  });
});

describe('kindOfName: a person or an organisation, from the company form the name ends in', () => {
  it.each([
    'Verdi S.r.l.', 'Verdi s.r.l.', 'VERDI SRL', 'Verdi Srl', 'Verdi S.R.L', 'Bruni S.r.l.s.', 'Bianchi S.p.A.', 'Bianchi SpA', 'Bianchi spa',
    'Neri S.a.s.', 'Neri sas', 'Rossi e Figli S.n.c.', 'Fratelli Rossi snc', 'Agricola Verdi S.s.', 'Agricola Verdi ss', 'Alfa soc. coop.',
    'Alfa Soc. Coop.', 'Alfa soc.coop.', 'Alfa SOC COOP',
  ])('«%s» is an organisation', (name) => {
    expect(kindOfName(name)).toBe('organisation');
  });

  it.each([
    'Mario Rossi', 'Avv. Carlo Ferri', 'Dott.ssa Anna Neri', 'Tess', 'Anna Tess', 'Mario Bass', 'Giovanna Spa.gnoli', 'S.r.l.', 'Srl', 'Verdi S.r.l. in liquidazione',
    'Comune di Roma', 'Condominio Via Verdi 3', 'Coop', 'Alfa Coop', 'Rossi S.', 'carlo.ferri@pec.example.invalid', '',
  ])('«%s» is a person, as far as the name says', (name) => {
    expect(kindOfName(name)).toBe('person');
  });
});
