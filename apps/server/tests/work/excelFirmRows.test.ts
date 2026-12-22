import { describe, expect, it } from 'vitest';
import '../noDatabase';
import { FIRM_LABELS, recogniseFormat } from '../../src/work/excel/firmLayout';
import { interpretFirmWorkbook } from '../../src/work/excel/firmRows';
import { SHEETS } from '../../src/work/excel/layout';
import { readWorkbookBytes } from '../../src/work/excel/read';
import { writeWorkbook } from '../../src/work/excel/xlsx';
import { firmWorkbook, type FirmSheet } from './support.firmWorkbook';

/**
 * The firm's format (spec 2026-12-17-work-firm-workbook-format-design §1, §2): recognised by the header rows, read into the rows the
 * plan takes. Pure: workbooks built in code with «[PROVA]» rows, no database.
 */

const KNOWN = SHEETS.filter((sheet) => !sheet.readOnly).map((sheet) => sheet.name);
const PRACTICES: FirmSheet = { name: 'Pratiche', headerRow: 2, headers: ['Codice', 'Cliente', 'Controparte', 'Avvocato di controparte', 'PEC avvocato controparte', 'Responsabile', 'Collaboratore', 'Stato', 'Esito', 'Preventivo', 'Importo preventivo', 'Note'], rows: [] };
const PROCEEDINGS: FirmSheet = {
  name: 'Procedimenti',
  headerRow: 2,
  headers: ['Codice', 'Pratica', 'Tipo', 'Rito', 'Grado', 'Ruolo del cliente', 'Oggetto', 'Sezione', 'Esito', 'Note', 'Competenza', 'Giudice', 'RG', 'N. provvedimento', 'Valore', 'Indeterminabile', 'Spese liquidate', 'Incassate', 'Stato', 'Sospensione feriale', 'Descrizione'],
  rows: [],
};
const EVENTS: FirmSheet = {
  name: 'Eventi',
  headerRow: 2,
  headers: ['ID', 'Procedimento', 'Tipo', 'Atto / evento', 'Data', 'Ora', 'Modalità', 'Perentorio', 'Calcolato da (ID evento)', 'Regola', 'Responsabile', 'Preavviso (gg)', 'Stato', 'Data ricevuta / deposito', 'Ricontrolla il', 'Esito udienza', 'Da verificare', 'Note', 'Canale (deposito o PEC)', 'Ricevute complete', 'Ricevute archiviate', 'Archiviate il', 'Importo atteso (€)', 'Importo pagato (€)', 'Data effettiva', 'Controllo calcolo'],
  rows: [],
};
const read = (sheets: FirmSheet[]) => readWorkbookBytes(firmWorkbook(sheets));

describe('recognising the format', () => {
  it('knows the firm\'s by the headers of row 2 of Pratiche, Procedimenti and Eventi, never by a name', () => {
    expect(recogniseFormat(read([PRACTICES, PROCEEDINGS, EVENTS]), KNOWN)).toEqual({ format: 'firm' });
    // The headers in another case and spacing are the same headers.
    expect(recogniseFormat(read([{ ...PRACTICES, headers: ['  CODICE '] }, PROCEEDINGS, { ...EVENTS, headers: ['id', 'atto  /  evento'] }]), KNOWN)).toEqual({ format: 'firm' });
  });

  it('knows LexCraft\'s by «Codice» in row 1 of Pratiche', () => {
    const raw = readWorkbookBytes(writeWorkbook({ practices: [{ code: 'P-001' }] }));
    expect(recogniseFormat(raw, KNOWN)).toEqual({ format: 'lexcraft' });
  });

  it('refuses a workbook that is both, and one that is neither', () => {
    // «Codice» in row 1 as well as the firm's rows 2: both shapes at once.
    const both = firmWorkbook([PRACTICES, PROCEEDINGS, EVENTS]);
    const withRowOne = readWorkbookBytes(both);
    withRowOne.sheets[0].rows.unshift({ line: 1, cells: new Map([[0, { value: 'Codice', isDate: false, formula: false, formulaText: '', error: false }]]) });
    expect(recogniseFormat(withRowOne, KNOWN)).toEqual({ format: 'both' });
    expect(recogniseFormat(read([{ name: 'Altro', headerRow: 1, headers: ['x'], rows: [] }]), KNOWN)).toEqual({ format: 'neither' });
  });

  it('does not take a workbook with the firm\'s sheets but not its headers for the firm\'s', () => {
    expect(recogniseFormat(read([{ ...PRACTICES, headers: ['Numero'] }, PROCEEDINGS, EVENTS]), KNOWN).format).not.toBe('firm');
  });
});

describe('reading the sheets of the firm', () => {
  it('turns the firm\'s words into the model\'s, a day from a serial, and keeps the party cells apart from the fields', () => {
    const sheets = interpretFirmWorkbook(
      read([
        {
          ...PRACTICES,
          rows: [['p-001', 'Mario Rossi; Anna Bianchi', 'Alfa S.r.l.', 'Avv. Verdi', 'verdi@pec.example.invalid', 'Persona 1', null, 'In decisione', 'Esito [PROVA]', null, null, 'Nota [PROVA]']],
        },
        {
          ...PROCEEDINGS,
          rows: [['P-001-A', 'P-001', 'Giudizio ordinario', 'Ordinario', 'Primo grado', 'Attore', 'Oggetto', null, null, null, 'Tribunale di Roma', 'Dott. Neri', '1234/2026', null, 1_000_000 / 100, 'No', 500, 'Sì', 'Aperto', 'Sì', 'formula']],
        },
        {
          ...EVENTS,
          rows: [
            ['e-0001', 'P-001-A', 'Udienza', 'Prima udienza', { day: '2027-01-15' }, { time: '09:30' }, 'Cartolare (art. 127-ter)', 'Sì', null, null, null, 7, 'Da fare', null, null, null, 'No', null, 'PEC (notifica o invio)', 'Anomalia', 'No', null, 10, null],
            ['E-0002', 'P-001-A', 'Scadenza', 'Termine', null, null, 'Da remoto', 'No', 'E-0001', 'MEM-171TER-1', null, null, null, null, null, null, null, null, 'Notifica UNEP', 'Sì', null, null, null, null, { day: '2027-02-01' }, 'Diversa dal calcolo'],
          ],
        },
      ]),
    ).sheets;
    const practice = sheets.practices?.rows[0];
    expect(practice).toMatchObject({ code: 'P-001' });
    expect(practice?.values).toMatchObject({ status: 'in_decision', outcome: 'Esito [PROVA]', notes: 'Nota [PROVA]', responsible: 'Persona 1', collaborator: null });
    // The parties are not fields of the row: they are in `cached`, whole.
    expect(practice?.values).not.toHaveProperty('client');
    expect(practice?.cached.client.value).toBe('Mario Rossi; Anna Bianchi');
    expect(practice?.cached.counterpartyLawyerPec.value).toBe('verdi@pec.example.invalid');

    const proceeding = sheets.proceedings?.rows[0];
    expect(proceeding?.values).toMatchObject({ practice: 'P-001', court: 'Tribunale di Roma', docketNumber: '1234/2026', valueCents: 1_000_000, valueIndeterminable: false, costsAwardedCents: 50_000, costsCollected: 'yes', status: 'open', summerSuspension: 'yes' });
    expect(proceeding?.cached.judge.value).toBe('Dott. Neri');

    const [hand, computed] = sheets.events?.rows ?? [];
    expect(hand.values).toMatchObject({ code: 'E-0001', type: 'hearing', title: 'Prima udienza', date: '2027-01-15', time: '09:30', mode: 'written', peremptory: true, noticeDays: 7, channel: 'pec', receiptsComplete: false, receiptsAnomaly: true, receiptsArchived: false, expectedAmountCents: 1000, status: 'to_do', toVerify: false });
    expect(hand.values).not.toHaveProperty('receipts');
    expect(hand.writtenDay).toBeUndefined();
    // An origin and a rule with an empty «Data»: computed; the cell's own computation is only cached.
    expect(computed.values).toMatchObject({ type: 'deadline', date: null, origin: 'E-0001', rule: 'MEM-171TER-1', mode: 'remote', channel: 'unep', receiptsComplete: true, receiptsAnomaly: false });
    expect(computed.writtenDay).toBeNull();
    expect(computed.cached.effectiveDate.value).not.toBeNull();
    expect(computed.cached.dateCheck.value).toBe('Diversa dal calcolo');
  });

  it('keeps a day written beside an origin and a rule apart from the event\'s own date', () => {
    const [row] =
      interpretFirmWorkbook(read([{ ...EVENTS, rows: [['E-0002', 'P-001-A', 'Scadenza', 'Termine', { day: '2027-02-03' }, null, null, null, 'E-0001', 'MEM-171TER-1']] }])).sheets.events?.rows ?? [];
    expect(row.writtenDay).toBe('2027-02-03');
    expect(row.values.date).toBeNull();
  });

  it('reads the labels the template offers, and their short forms', () => {
    for (const [value, label] of Object.entries(FIRM_LABELS.eventMode)) expect(label.length).toBeGreaterThan(0), expect(value.length).toBeGreaterThan(0);
    const [row] =
      interpretFirmWorkbook(read([{ ...EVENTS, rows: [['E-0001', 'P-001-A', 'Udienza', 'x', { day: '2027-01-15' }, null, 'Cartolare', null, null, null, null, null, null, null, null, null, null, null, 'PEC']] }])).sheets.events?.rows ?? [];
    expect(row.values).toMatchObject({ mode: 'written', channel: 'pec' });
    const bad = interpretFirmWorkbook(read([{ ...EVENTS, rows: [['E-0001', 'P-001-A', 'Udienza', 'x', { day: '2027-01-15' }, null, 'Altrove']] }])).sheets.events?.rows[0];
    expect(bad?.problems).toEqual(['Modalità: valore non previsto.']);
  });

  it('does not take for a row one that has nothing typed: the prepared rows of the template, with their formulas', () => {
    const headers = [...(EVENTS.headers as string[]), 'Allarme'];
    const empty = (): FirmSheet['rows'][number] => [...headers.slice(0, 24).map(() => null), { formula: 'IF(A3<>"",1,"")', value: 1 }, { formula: 'IF(A3<>"","Ok","")', value: 'Ok' }, { formula: 'A3&"x"', value: 'x' }];
    const withNote = empty();
    withNote[17] = 'Una nota [PROVA]';
    const withCode = empty();
    withCode[0] = 'E-0001';
    const sheet = interpretFirmWorkbook(read([{ ...EVENTS, headers, rows: [empty(), empty(), withNote, withCode, empty()] }])).sheets.events;
    // The prepared rows are no rows; a row with something typed and no code is one (and will be refused), and so is one with a code.
    expect(sheet?.rows.map((row) => row.line)).toEqual([5, 6]);
    expect(sheet?.rows.map((row) => row.code)).toEqual([null, 'E-0001']);
  });

  it('counts a party typed in the template as typed, though the layout reads its column as computed', () => {
    const headers = PRACTICES.headers;
    const row = headers.map(() => null) as FirmSheet['rows'][number];
    row[headers.indexOf('Cliente')] = 'Mario Rossi [PROVA]';
    const sheet = interpretFirmWorkbook(read([{ ...PRACTICES, rows: [row, headers.map(() => null)] }])).sheets.practices;
    expect(sheet?.rows.map((entry) => entry.line)).toEqual([3]);
    expect(sheet?.rows[0].code).toBeNull();
  });

  it('reads «Da verificare» as yes, no, or a note of the firm\'s own that reads as yes and is kept apart', () => {
    const headers = EVENTS.headers as string[];
    const at = headers.indexOf('Da verificare');
    const make = (code: string, value: string | boolean | null): FirmSheet['rows'][number] => {
      const row = headers.map(() => null) as FirmSheet['rows'][number];
      row[0] = code;
      row[1] = 'P-001-A';
      row[2] = 'Scadenza';
      row[3] = 'Termine [PROVA]';
      row[4] = { day: '2027-03-01' };
      row[at] = value;
      return row;
    };
    const rows = interpretFirmWorkbook(read([{ ...EVENTS, rows: [make('E-0001', 'Sì'), make('E-0002', 'No'), make('E-0003', null), make('E-0004', "Controllare l'esito [PROVA]"), make('E-0005', '  ')] }])).sheets.events?.rows ?? [];
    expect(rows.map((row) => row.values.toVerify)).toEqual([true, false, undefined, true, undefined]);
    expect(rows.map((row) => row.freeText?.toVerify)).toEqual([undefined, undefined, undefined, "Controllare l'esito [PROVA]", undefined]);
    expect(rows.every((row) => row.problems.length === 0)).toBe(true);
  });

  it('reads the diary\'s sources, kinds and marks, and leaves the old sheet\'s line alone', () => {
    const headers = ['Data', 'Pratica', 'Autore', 'Testo', 'Riga vecchio foglio'];
    const sheets = interpretFirmWorkbook(
      read([
        {
          name: 'Diario',
          headerRow: 2,
          headers,
          rows: [
            [{ day: '2027-01-02' }, 'P-001', 'Persona 1', 'Una nota [PROVA]', 55],
            [{ day: '2027-01-03' }, 'P-001', 'Migrazione', 'Voce vecchia [PROVA]', 56],
            [{ day: '2027-01-04' }, 'P-001', 'Fusione dei file', '[Esito] Chiusa [PROVA]', null],
          ],
        },
      ]),
    ).sheets;
    const [note, migrated, merged] = sheets.diary?.rows ?? [];
    expect(note.values).toMatchObject({ author: 'Persona 1', text: 'Una nota [PROVA]' });
    expect(migrated.values).toMatchObject({ author: null, text: 'Migrazione: Voce vecchia [PROVA]' });
    expect(merged.values).toMatchObject({ author: null, kind: 'outcome', text: 'Fusione dei file: Chiusa [PROVA]' });
  });

  it('reads the rules from row 3, the holidays from row 3 and the lists column by column', () => {
    const sheets = interpretFirmWorkbook(
      read([
        {
          name: 'Regole',
          headerRow: 3,
          headers: ['Codice', 'Descrizione', 'Riferimento', 'Direzione', 'Quantità', 'Unità', 'Sospensione feriale', 'Se cade di festivo', 'Validata', 'Note'],
          rows: [['MEM-1', 'Memoria [PROVA]', 'art. 1', 'indietro', 40, 'giorni', 'Sì', 'Anticipa al giorno non festivo precedente', 'Sì', null]],
        },
        { name: 'Festività', headerRow: 3, headers: ['Data', 'Festività'], rows: [[{ day: '2027-12-08' }, 'Immacolata']] },
        {
          name: 'Liste',
          headerRow: 1,
          headers: ['Persone', 'Competenza', 'Tipo procedimento', 'Ambito del tipo', 'Rito'],
          rows: [
            ['Persona 1', 'Tribunale di Prova', 'Giudizio [PROVA]', 'Giudiziale', 'Ordinario'],
            ['Persona 2', 'Corte di Prova', 'Esecuzione [PROVA]', 'Esecuzioni', null],
          ],
        },
      ]),
    ).sheets;
    expect(sheets.rules?.rows[0].values).toMatchObject({ code: 'MEM-1', direction: 'backward', unit: 'days', quantity: 40, summerSuspension: true, holidayPolicy: 'anticipate' });
    expect(sheets.rules?.rows[0].cached.validated.value).toBe('Sì');
    expect(sheets.holidays?.rows[0].values).toMatchObject({ date: '2027-12-08', label: 'Immacolata' });
    const lists = sheets.lists?.rows.map((row) => row.values);
    expect(lists).toEqual([
      { list: 'courts', value: 'Tribunale di Prova', position: 0 },
      { list: 'courts', value: 'Corte di Prova', position: 1 },
      { list: 'proceeding_types', value: 'Giudizio [PROVA]', position: 0, area: 'judicial' },
      { list: 'proceeding_types', value: 'Esecuzione [PROVA]', position: 1, area: 'enforcement' },
      { list: 'rites', value: 'Ordinario', position: 0 },
    ]);
  });

  it('names the sheets it leaves alone, and never reads a party cell that holds a formula', () => {
    const read1 = interpretFirmWorkbook(
      read([
        { ...PRACTICES, rows: [['P-001', { formula: '1+1', value: 2 }]] },
        { name: 'Settimana', headerRow: 1, headers: ['x'], rows: [] },
      ]),
    );
    expect(read1.ignored).toEqual(['Settimana']);
    expect(read1.sheets.practices?.rows[0].problems).toEqual(['Cliente: la cella contiene una formula: scrivere il nome.']);
  });

  it('reports a sheet without its required header as an error of the sheet', () => {
    const sheets = interpretFirmWorkbook(read([{ ...PRACTICES, headers: ['Cliente'] }])).sheets;
    expect(sheets.practices?.error).toContain('Mancano le colonne obbligatorie');
  });
});
