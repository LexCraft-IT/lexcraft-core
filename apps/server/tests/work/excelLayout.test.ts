import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FRAGMENT_SERVER_MODELS, schemaFields } from '../../src/work/classes';
import {
  COMPUTED_SUFFIX, LABELS, MODEL_OF, NOT_IN_WORKBOOK, SHEETS, centsToEuro, dayToSerial, euroToCents, findColumns, headerText, labelOf, normaliseHeader, partiesCell, partyLine,
  serialToDay, serialToTime, sheetByName, sheetOf, timeToSerial, valueOfLabel,
} from '../../src/work/excel/layout';
import * as v from '../../src/work/validation';

/** LexCraft's workbook layout (spec §5.1), pure: it runs in the server job too. */

const FRAGMENT = readFileSync(path.resolve(__dirname, '../../prisma/local/work.prisma'), 'utf8');

describe('the sheets', () => {
  it('are the eight of the spec, in order, with names a workbook accepts', () => {
    expect(SHEETS.map((sheet) => sheet.id)).toEqual(['practices', 'proceedings', 'events', 'diary', 'rules', 'holidays', 'lists', 'log']);
    expect(SHEETS.map((sheet) => sheet.name)).toEqual(['Pratiche', 'Procedimenti', 'Eventi', 'Diario', 'Regole', 'Festivi', 'Elenchi', 'Registro']);
    for (const sheet of SHEETS) {
      expect(sheet.name.length).toBeLessThanOrEqual(31);
      expect(sheet.name).not.toMatch(/[\[\]:*?/\\]/);
      expect(sheet.headerRow).toBe(1);
    }
    expect(new Set(SHEETS.map((sheet) => sheet.name.toLowerCase())).size).toBe(SHEETS.length);
  });

  it('write the log on request only, and no task anywhere (spec §2.8)', () => {
    expect(SHEETS.filter((sheet) => sheet.onRequest).map((sheet) => sheet.id)).toEqual(['log']);
    for (const sheet of SHEETS) {
      expect(sheet.id).not.toMatch(/task/i);
      for (const column of sheet.columns) expect(`${column.key} ${column.header}`).not.toMatch(/task|compito|workEvent/i);
    }
  });

  it('have unique keys and unique header texts, and every column has the parts the spec asks for', () => {
    for (const sheet of SHEETS) {
      expect(new Set(sheet.columns.map((column) => column.key)).size).toBe(sheet.columns.length);
      expect(new Set(sheet.columns.map((column) => normaliseHeader(column.header))).size).toBe(sheet.columns.length);
      for (const column of sheet.columns) {
        expect(['text', 'day', 'time', 'datetime', 'integer', 'cents', 'boolean']).toContain(column.type);
        expect(['input', 'computed']).toContain(column.kind);
        expect(column.header.trim()).toBe(column.header);
        expect(column.header).not.toBe('');
        expect(column.width).toBeGreaterThan(0);
      }
    }
  });

  it('mark a computed column in its header, never a required one, and a read-only sheet carries no suffix', () => {
    for (const sheet of SHEETS) {
      for (const column of sheet.columns) {
        if (column.kind === 'computed') expect(column.required).toBe(false);
        const text = headerText(sheet, column);
        expect(text.endsWith(COMPUTED_SUFFIX)).toBe(column.kind === 'computed' && !sheet.readOnly);
      }
    }
    const log = sheetOf('log');
    expect(log.readOnly).toBe(true);
    expect(log.columns.every((column) => column.kind === 'computed')).toBe(true);
    expect(sheetOf('events').columns.find((column) => column.key === 'effectiveDate')).toMatchObject({ kind: 'computed', header: 'Data effettiva' });
    expect(headerText(sheetOf('events'), sheetOf('events').columns.find((column) => column.key === 'effectiveDate')!)).toBe('Data effettiva (calcolato)');
  });

  it('identify a row by columns that exist and, for a code, are required', () => {
    for (const sheet of SHEETS) {
      for (const key of sheet.identity) expect(sheet.columns.some((column) => column.key === key && column.kind === 'input')).toBe(true);
    }
    for (const id of ['practices', 'proceedings', 'events', 'rules'] as const) {
      expect(sheetOf(id).columns.find((column) => column.key === 'code')).toMatchObject({ required: true, kind: 'input', type: 'text' });
    }
  });

  it('type the columns as the data model does', () => {
    const type = (id: Parameters<typeof sheetOf>[0], key: string) => sheetOf(id).columns.find((column) => column.key === key)?.type;
    expect(type('events', 'date')).toBe('day');
    expect(type('events', 'time')).toBe('time');
    expect(type('events', 'receivedAtTime')).toBe('time');
    expect(type('events', 'noticeDays')).toBe('integer');
    expect(type('events', 'peremptory')).toBe('boolean');
    expect(type('events', 'paidAmountCents')).toBe('cents');
    expect(type('practices', 'quoteAmountCents')).toBe('cents');
    expect(type('proceedings', 'valueCents')).toBe('cents');
    expect(type('proceedings', 'docketNumber')).toBe('text');
    expect(type('rules', 'quantity')).toBe('integer');
    expect(type('rules', 'validatedAt')).toBe('datetime');
    expect(type('holidays', 'date')).toBe('day');
    expect(type('log', 'at')).toBe('datetime');
  });
});

describe('derived from the data model', () => {
  const MODELS = [...new Set(Object.values(MODEL_OF))] as (keyof typeof NOT_IN_WORKBOOK)[];
  const fields = schemaFields(FRAGMENT, MODELS as string[], FRAGMENT_SERVER_MODELS);

  it('has every scalar field of each model either as a column or on the list of what the workbook leaves out', () => {
    for (const [id, model] of Object.entries(MODEL_OF) as [Parameters<typeof sheetOf>[0], keyof typeof NOT_IN_WORKBOOK][]) {
      const columns = sheetOf(id).columns;
      const covered = new Set(columns.map((column) => column.field ?? column.key));
      const own = fields.filter((field) => field.model === model);
      expect(own.length).toBeGreaterThan(3);
      const missing = own.map((field) => field.name).filter((name) => !covered.has(name) && !NOT_IN_WORKBOOK[model].includes(name));
      expect({ model, missing }).toEqual({ model, missing: [] });
      // …and the list names nothing the model does not have.
      const stale = NOT_IN_WORKBOOK[model].filter((name) => !own.some((field) => field.name === name));
      expect({ model, stale }).toEqual({ model, stale: [] });
    }
  });

  it('has an input column only where the model has a field to write it to', () => {
    for (const [id, model] of Object.entries(MODEL_OF) as [Parameters<typeof sheetOf>[0], keyof typeof NOT_IN_WORKBOOK][]) {
      for (const column of sheetOf(id).columns.filter((candidate) => candidate.kind === 'input')) {
        const name = column.field ?? column.key;
        expect({ id, column: column.key, found: fields.some((field) => field.model === model && field.name === name) }).toEqual({ id, column: column.key, found: true });
      }
    }
  });

  it('never exports what only the app keeps: no id, no version, no dossier link, no trash mark', () => {
    for (const sheet of SHEETS) {
      for (const column of sheet.columns) expect(['id', 'version', 'dossierId', 'deletedAt', 'registerId', 'computedBy']).not.toContain(column.field ?? column.key);
    }
  });

  it('keeps each fixed list of the model in Italian, with every value the model allows', () => {
    const keys = (labels: Readonly<Record<string, string>>) => Object.keys(labels).sort();
    expect(keys(LABELS.practiceStatus)).toEqual([...v.PRACTICE_STATUSES].sort());
    expect(keys(LABELS.quoteStatus)).toEqual([...v.QUOTE_STATUSES].sort());
    expect(keys(LABELS.proceedingStatus)).toEqual([...v.PROCEEDING_STATUSES].sort());
    expect(keys(LABELS.area)).toEqual([...v.AREAS].sort());
    expect(keys(LABELS.eventType)).toEqual([...v.EVENT_TYPES].sort());
    expect(keys(LABELS.eventStatus)).toEqual([...v.EVENT_STATUSES].sort());
    expect(keys(LABELS.eventMode)).toEqual([...v.EVENT_MODES].sort());
    expect(keys(LABELS.eventChannel)).toEqual([...v.EVENT_CHANNELS].sort());
    expect(keys(LABELS.ruleDirection)).toEqual([...v.RULE_DIRECTIONS].sort());
    expect(keys(LABELS.ruleUnit)).toEqual([...v.RULE_UNITS].sort());
    expect(keys(LABELS.holidayPolicy)).toEqual([...v.HOLIDAY_POLICIES].sort());
    expect(keys(LABELS.list)).toEqual([...v.LISTS].sort());
    for (const kind of v.DIARY_KINDS) expect(LABELS.diaryKind).toHaveProperty(kind);
    expect(keys(LABELS.partyRole)).toEqual([...v.PARTY_ROLES].sort());
    // The spec's own words for the event's states (§2.4).
    expect(LABELS.eventStatus).toMatchObject({ to_do: 'Da fare', draft: 'In bozza', done: 'Fatto', filed: 'Depositato', accepted: 'Accettato', held: 'Tenuta', postponed: 'Rinviata', not_due: 'Non dovuto' });
    expect(LABELS.eventType).toMatchObject({ hearing: 'Udienza', deadline: 'Scadenza', check: 'Monitoraggio' });
  });
});

describe('people and parties', () => {
  it('writes the members by name and the parties in one read only column, with no old column left', () => {
    const header = (id: Parameters<typeof sheetOf>[0]) => sheetOf(id).columns.map((column) => column.header);
    for (const gone of ['Cliente', 'Controparte', 'Avvocato controparte', 'PEC avvocato controparte']) expect(header('practices')).not.toContain(gone);
    expect(header('proceedings')).not.toContain('Giudice');
    for (const id of ['practices', 'proceedings'] as const) {
      const parties = sheetOf(id).columns.find((column) => column.key === 'parties')!;
      expect({ id, header: parties.header, kind: parties.kind, field: parties.field }).toEqual({ id, header: 'Parti', kind: 'computed', field: undefined });
      expect(headerText(sheetOf(id), parties)).toBe('Parti (calcolato)');
    }
    const members = [['practices', 'responsible', 'responsibleMemberId'], ['practices', 'collaborator', 'collaboratorMemberId'], ['events', 'responsible', 'responsibleMemberId'], ['diary', 'author', 'authorMemberId']] as const;
    for (const [id, key, field] of members) {
      const column = sheetOf(id).columns.find((candidate) => candidate.key === key)!;
      expect({ id, key, field: column.field, member: column.member, kind: column.kind }).toEqual({ id, key, field, member: true, kind: 'input' });
    }
  });

  it('says a party as «Cliente: name», a role «other» in its own words, a name on one line', () => {
    expect(partyLine({ role: 'client', label: null, name: 'Maria Esempio' })).toBe('Cliente: Maria Esempio');
    expect(partyLine({ role: 'counterparty_lawyer', label: null, name: 'Avv.  Luca\nProva' })).toBe('Avvocato di controparte: Avv. Luca Prova');
    expect(partyLine({ role: 'other', label: 'custode', name: 'Ente Prova' })).toBe('custode: Ente Prova');
    expect(partyLine({ role: 'other', label: null, name: 'Ente Prova' })).toBe('Altro: Ente Prova');
    expect(partyLine({ role: 'other', label: '   ', name: 'Ente Prova' })).toBe('Altro: Ente Prova');
    expect(partiesCell([])).toBeNull();
    expect(partiesCell([{ role: 'client', label: null, name: 'Maria Esempio' }, { role: 'counterparty', label: null, name: 'Banca Prova S.p.A.' }])).toBe('Cliente: Maria Esempio; Controparte: Banca Prova S.p.A.');
  });
});

describe('finding the columns by their header text', () => {
  const events = sheetOf('events');
  const full = events.columns.map((column) => headerText(events, column));

  it('finds every column of a sheet written as it is declared', () => {
    const found = findColumns(events, full);
    expect(found.missingRequired).toEqual([]);
    expect(found.missingOptional).toEqual([]);
    expect(found.unknown).toEqual([]);
    expect(found.duplicates).toEqual([]);
    expect(found.index.get('code')).toBe(0);
    expect(found.index.size).toBe(events.columns.length);
  });

  it('does not depend on the order or the letter: a firm moves columns and adds its own', () => {
    const shuffled = ['Colonna dello studio', ...[...full].reverse(), 'Altra colonna'];
    const found = findColumns(events, shuffled);
    expect(found.missingRequired).toEqual([]);
    expect(found.unknown).toEqual(['Colonna dello studio', 'Altra colonna']);
    expect(found.index.get('code')).toBe(full.length); // moved to the end, and offset by the firm's column
    expect(shuffled[found.index.get('title')!]).toBe('Titolo');
  });

  it('ignores case, accents kept, spacing and the computed suffix, and an empty cell names nothing', () => {
    const found = findColumns(events, ['  CODICE ', 'procedimento', 'Tipo', 'titolo', '', null, undefined, 'Data  calcolata', 'Data effettiva (calcolato)']);
    expect(found.missingRequired).toEqual([]);
    expect([...found.index.keys()].sort()).toEqual(['code', 'computedDate', 'effectiveDate', 'proceeding', 'title', 'type']);
    expect(found.unknown).toEqual([]);
  });

  it('lists a missing required header, which makes a link read-only (spec §5.1)', () => {
    const found = findColumns(events, full.filter((text) => text !== 'Titolo' && text !== 'Note'));
    expect(found.missingRequired.map((column) => column.key)).toEqual(['title']);
    expect(found.missingOptional.map((column) => column.key)).toContain('notes');
  });

  it('reports a header found twice and uses the first', () => {
    const found = findColumns(events, [...full, 'Codice']);
    expect(found.duplicates).toEqual(['Codice']);
    expect(found.index.get('code')).toBe(0);
  });

  it('finds a sheet by the name written in a workbook', () => {
    expect(sheetByName(' eventi ')?.id).toBe('events');
    expect(sheetByName('Scheda1')).toBeUndefined();
  });
});

describe('the Italian text of a fixed list', () => {
  const status = sheetOf('practices').columns.find((column) => column.key === 'status')!;
  it('goes both ways, in any case, and keeps what it does not know', () => {
    expect(labelOf(status, 'in_decision')).toBe('In decisione');
    expect(labelOf(status, 'something_else')).toBe('something_else');
    expect(valueOfLabel(status, 'In decisione')).toBe('in_decision');
    expect(valueOfLabel(status, '  in DECISIONE ')).toBe('in_decision');
    expect(valueOfLabel(status, 'in_decision')).toBe('in_decision');
    expect(valueOfLabel(status, 'Boh')).toBeNull();
    const notes = sheetOf('practices').columns.find((column) => column.key === 'notes')!;
    expect(valueOfLabel(notes, 'Qualunque cosa')).toBe('Qualunque cosa');
  });
});

describe('serials', () => {
  it('count the days as Excel does', () => {
    expect(dayToSerial('2000-01-01')).toBe(36526);
    expect(dayToSerial('2026-12-03')).toBe(46359);
    expect(dayToSerial('2026-12-31')).toBe(46387);
    // Excel's 1900 has a 29 February that never was: serial 60. From 1 March on the count is the plain one.
    expect(dayToSerial('1900-01-01')).toBe(1);
    expect(dayToSerial('1900-02-28')).toBe(59);
    expect(dayToSerial('1900-03-01')).toBe(61);
    expect(serialToDay(60)).toBeNull();
  });

  it('refuse what is not a day', () => {
    for (const bad of ['', 'abc', '2027-02-29', '2027-13-01', '2027-1-1', '1900-02-29', '1899-12-31', '2027-02-30 ', ' 2027-02-03']) expect({ bad, serial: dayToSerial(bad) }).toEqual({ bad, serial: null });
    expect(dayToSerial('2028-02-29')).not.toBeNull();
  });

  it('go back to the same day for every day from 1900 to 2199', () => {
    let serial = 1;
    for (let year = 1900; year <= 2199; year += 1) {
      for (let month = 1; month <= 12; month += 1) {
        const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
        for (let date = 1; date <= last; date += 1) {
          const day = `${year}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
          if (day === '1900-02-29') continue;
          expect(dayToSerial(day)).toBe(serial);
          expect(serialToDay(serial)).toBe(day);
          serial += 1;
          if (serial === 60) serial = 61; // the phantom day has no date
        }
      }
    }
  });

  it('read a serial with a time of day as its day, and refuse nonsense', () => {
    expect(serialToDay(46359.75)).toBe('2026-12-03');
    expect(serialToDay(0)).toBeNull();
    expect(serialToDay(-3)).toBeNull();
    expect(serialToDay(Number.NaN)).toBeNull();
    expect(serialToDay(1_000_000)).toBeNull();
  });

  it('write a time as a fraction of a day and read every minute back', () => {
    expect(timeToSerial('00:00')).toBe(0);
    expect(timeToSerial('12:00')).toBe(0.5);
    expect(timeToSerial('24:00')).toBeNull();
    expect(timeToSerial('9:30')).toBeNull();
    expect(timeToSerial('09:60')).toBeNull();
    for (let minutes = 0; minutes < 1440; minutes += 1) {
      const time = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      expect(serialToTime(timeToSerial(time) as number)).toBe(time);
      // Excel stores it to the precision of a double, and a day-fraction read back after a save may differ in the last digits.
      expect(serialToTime((timeToSerial(time) as number) + 1e-9)).toBe(time);
    }
  });

  it('write money as euro and read the same cents back', () => {
    expect(centsToEuro(1234)).toBe(12.34);
    for (const cents of [0, 1, 5, 99, 100, 101, 1234, 99_999, 1_000_001, 123_456_789, 99_999_999_999]) expect(euroToCents(centsToEuro(cents))).toBe(cents);
    for (let cents = 0; cents < 20_000; cents += 7) expect(euroToCents(centsToEuro(cents))).toBe(cents);
  });
});
