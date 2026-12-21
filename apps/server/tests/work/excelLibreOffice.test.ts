import { describe, expect, it } from 'vitest';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { writeWorkbook, type Row } from '../../src/work/excel/xlsx';

/**
 * A check with a program that is not ours: LibreOffice opens an exported workbook headless and writes each sheet as CSV, and
 * the values are what the writer meant (spec §5.10): text that looks like a formula stays text, a date is a date, an
 * escaped «_x0041_» stays as typed. Skipped unless `soffice` is on the PATH (the machines of the CI have none; Excel itself
 * is not available and is checked by hand). The profile is a private temporary folder, so no setting of the user's is read
 * or written.
 */

const hasSoffice = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['soffice'], { stdio: 'ignore' }).status === 0;

/** RFC 4180 rows from a CSV text. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) {
      if (char === '"' && text[at + 1] === '"') {
        field += '"';
        at += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[at + 1] === '\n') at += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const FORMULAS = ['=1+1', '+1+1', '-1+1', '@SUM(A1:A2)', '=HYPERLINK("http://example.invalid","x")', "=cmd|' /C calc'!A0"];
// Including sequences that touch (`_x0041_x0042_`): read as an escape, the second would turn the first into «A».
const TRICKY = '_x0041_ and _x005F_ and _x0041_x0042_ and _x0041__x0042_ stay as typed';

const DATA: Partial<Record<'practices' | 'events' | 'log', Row[]>> = {
  practices: [
    { code: 'P-001', parties: FORMULAS[4], responsible: 'Rossi & Figli <srl>', status: 'in_decision', quoteAmountCents: 123_456, insolvencyProcedure: true, notes: `Prima riga\nseconda riga, con virgola e "virgolette"`, nextDate: '2027-03-10', daysLeft: 5 },
    ...FORMULAS.map((text, at) => ({ code: `P-${String(at + 2).padStart(3, '0')}`, parties: text, notes: TRICKY })),
  ],
  events: [{ code: 'E-0001', proceeding: 'P-001-A', type: 'hearing', title: FORMULAS[0], date: '2026-12-31', time: '09:30', status: 'filed', peremptory: true, noticeDays: 7, effectiveDate: '2027-01-15' }],
  log: [{ at: new Date('2027-03-10T09:15:30Z'), author: 'Avv. Prova', entity: 'Pratiche', code: 'P-001', field: 'Stato', before: 'Attiva', after: 'Chiusa', source: 'app' }],
};

describe.skipIf(!hasSoffice)('an exported workbook in LibreOffice', () => {
  it('opens, and every value is the one written', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lexcraft-lo-'));
    try {
      const file = path.join(work, 'registro.xlsx');
      fs.writeFileSync(file, writeWorkbook(DATA));
      const out = path.join(work, 'out');
      fs.mkdirSync(out);
      // The last filter option, -1, writes every sheet to a file of its own: <name>-<sheet>.csv.
      await promisify(execFile)(
        'soffice',
        [`-env:UserInstallation=${pathToFileURL(path.join(work, 'profile')).href}`, '--headless', '--convert-to', 'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1', '--outdir', out, file],
        { timeout: 150_000 },
      );
      const sheet = (name: string) => parseCsv(fs.readFileSync(path.join(out, `registro-${name}.csv`), 'utf8'));
      expect(fs.readdirSync(out).sort()).toEqual(['Diario', 'Elenchi', 'Eventi', 'Festivi', 'Pratiche', 'Procedimenti', 'Regole', 'Registro'].map((name) => `registro-${name}.csv`).sort());

      const practices = sheet('Pratiche');
      const head = practices[0];
      const at = (header: string) => head.indexOf(header);
      expect(head.slice(0, 3)).toEqual(['Codice', 'Parti (calcolato)', 'Responsabile']);
      expect(head).toContain('Prossima data (calcolato)');
      const first = practices[1];
      expect(first[at('Codice')]).toBe('P-001');
      // A formula-like text is a text: LibreOffice shows it, it does not run it.
      expect(first[at('Parti (calcolato)')]).toBe(FORMULAS[4]);
      expect(first[at('Responsabile')]).toBe('Rossi & Figli <srl>');
      expect(first[at('Stato')]).toBe('In decisione');
      // The locale of the machine decides the decimal comma and how a boolean is shown; the value is what counts.
      expect(first[at('Importo del preventivo')]).toMatch(/^1234[.,]56$/);
      expect(first[at('Procedura concorsuale')]).toMatch(/^(TRUE|VERO)$/);
      expect(first[at('Note')]).toBe('Prima riga\nseconda riga, con virgola e "virgolette"');
      expect(first[at('Prossima data (calcolato)')]).toBe('10/03/2027');
      expect(first[at('Giorni alla prossima data (calcolato)')]).toBe('5');
      FORMULAS.forEach((text, index) => {
        expect(practices[index + 2][at('Parti (calcolato)')]).toBe(text);
        // Excel's own escape, written so that the text stays as it was typed.
        expect(practices[index + 2][at('Note')]).toBe(TRICKY);
      });

      const events = sheet('Eventi');
      const col = (header: string) => events[0].indexOf(header);
      expect(events[1][col('Titolo')]).toBe('=1+1');
      expect(events[1][col('Data')]).toBe('31/12/2026');
      expect(events[1][col('Ora')]).toMatch(/^09:30(:00)?$/);
      expect(events[1][col('Tipo')]).toBe('Udienza');
      expect(events[1][col('Stato')]).toBe('Depositato');
      expect(events[1][col('Giorni di preavviso')]).toBe('7');
      expect(events[1][col('Data effettiva (calcolato)')]).toBe('15/01/2027');

      const log = sheet('Registro');
      expect(log[0]).toEqual(['Data e ora (Roma)', 'Autore', 'Foglio', 'Codice', 'Campo', 'Valore prima', 'Valore dopo', 'Origine']);
      expect(log[1]).toEqual(['10/03/2027 10:15:30', 'Avv. Prova', 'Pratiche', 'P-001', 'Stato', 'Attiva', 'Chiusa', 'App']);
      // The empty sheets are there, with their headers.
      expect(sheet('Diario')[0]).toEqual(['Pratica', 'Data', 'Autore', 'Testo', 'Tipo']);
    } finally {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 180_000);
});
