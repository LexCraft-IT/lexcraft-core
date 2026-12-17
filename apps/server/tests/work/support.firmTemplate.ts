import { unzipSync, zipSync, type Zippable } from 'fflate';

/**
 * A synthetic template with the shape of the firm's workbook (spec 2026-12-17 §6.4, «Proof»), built in code: no row, name or
 * formula of any real firm, only invented ones. Used by the tests of the in-place writer and of the lengthening.
 *
 * - `Eventi`: the input sheet that gets lengthened. Header in row 2, a yellow cell in row 1, data rows 3 to 102 pre-built, each with
 *   input cells (A to D, N) and formulas in the computed columns (E to M); an autofilter, two conditional formats, three data
 *   validations (one with a broken `sqref`), a merge in the header, panes frozen low in the sheet.
 * - `Settimana`: a protected view that reads `Eventi` through absolute ranges, in formulas, a conditional format and a validation.
 * - `Preventivi e parcelle`: a second input sheet (quoted name, rows 3 to 52) that must not change length, with a formula that reads `Eventi`.
 * - `Liste`: hidden support values. `Leggimi`: text only, never touched by the engines.
 * - A workbook with defined names (filter database, print area, print titles, a named range), a calculation chain, shared strings,
 *   a theme, an image and a custom XML part, all of which must come out byte for byte.
 */

export const FIRST_ROW = 3;
export const LAST_ROW = 102;
/** The input columns of `Eventi` (A to D, and N, a column the data rows have no cell for). */
export const INPUT = { id: 0, type: 1, date: 2, origin: 3, extra: 13 } as const;

const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const letters = (index: number): string => String.fromCharCode(65 + index);
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const text = (ref: string, s: number, value: string): string => `<c r="${ref}" s="${s}" t="inlineStr"><is><t>${esc(value)}</t></is></c>`;
const blank = (ref: string, s: number): string => `<c r="${ref}" s="${s}"/>`;
const formula = (ref: string, s: number, body: string, cached?: string): string => `<c r="${ref}" s="${s}"><f>${esc(body)}</f>${cached === undefined ? '' : `<v>${cached}</v>`}</c>`;

/** The formulas of the computed columns of `Eventi` in data row `n`, as the template has them in row 102 (its last). */
export const EVENTI_FORMULAS = (n: number): [string, string][] => [
  ['E', `IF(C${n}<>"",C${n},"")`],
  ['F', `COUNTA($A$3:$A${n})`],
  ['G', 'COUNTA($A$3:$A$102)'],
  ['H', `IF(A${n}="",$B$1,A${n})`],
  ['I', 'Liste!$A$2'],
  ['J', `COUNTIF('Preventivi e parcelle'!$A$3:$A$52,A${n})`],
  ['K', `_xlfn.CONCAT("A3:A102 ",A${n})`],
  ['L', `INDEX($C$3:$C$102,MATCH(A${n},$A$3:$A$102,0))`],
  ['M', "COUNTA('Eventi'!$A$3:$A$102)"],
];

function eventi(): string {
  const header = ['ID', 'Tipo', 'Data', 'Origine', 'Data effettiva', 'Progressivo', 'Totale', 'Visibile', 'Lista', 'Parcelle', 'Testo', 'Cerca', 'Conta', 'Extra'];
  const rows: string[] = [
    `<row r="1">${text('A1', 0, '[PROVA] modello')}${text('B1', 2, '[PROVA] cella gialla')}</row>`,
    `<row r="2">${header.map((name, at) => text(`${letters(at)}2`, 0, name)).join('')}</row>`,
  ];
  for (let n = FIRST_ROW; n <= LAST_ROW; n += 1) {
    const cells = [blank(`A${n}`, 0), blank(`B${n}`, 3), blank(`C${n}`, 1), blank(`D${n}`, 0)];
    for (const [column, body] of EVENTI_FORMULAS(n)) cells.push(formula(`${column}${n}`, column === 'E' ? 1 : 0, body, column === 'G' ? '0' : undefined));
    rows.push(`<row r="${n}" spans="1:13" ht="18" customHeight="1">${cells.join('')}</row>`);
  }
  return (
    `${HEAD}<worksheet ${NS}><dimension ref="A1:M102"/>` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="71" topLeftCell="A72" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A72" sqref="A72"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    `<cols><col min="1" max="1" width="12" customWidth="1"/><col min="14" max="14" width="10" style="2" customWidth="1"/></cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    `<autoFilter ref="A2:M102"/>` +
    `<mergeCells count="1"><mergeCell ref="K1:L1"/></mergeCells>` +
    `<conditionalFormatting sqref="A3:M102"><cfRule type="expression" dxfId="0" priority="1"><formula>${esc('$E3<>""')}</formula></cfRule></conditionalFormatting>` +
    `<conditionalFormatting sqref="A3:A102"><cfRule type="expression" dxfId="0" priority="2"><formula>${esc('COUNTIF($A$3:$A$102,$A3)>1')}</formula></cfRule></conditionalFormatting>` +
    `<dataValidations count="3">` +
    `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="B3:B53 B55:B102"><formula1>Liste!$A$2:$A$10</formula1></dataValidation>` +
    `<dataValidation type="list" allowBlank="1" sqref="D3:D102"><formula1>$A$3:$A$102</formula1></dataValidation>` +
    `<dataValidation type="whole" operator="between" allowBlank="1" sqref="N3:N102"><formula1>0</formula1><formula2>30</formula2></dataValidation>` +
    `</dataValidations>` +
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`
  );
}

function settimana(): string {
  const body: [string, string][] = [
    ['A1', 'COUNTIF(Eventi!$B$3:$B$102,"Udienza")'],
    ['A2', 'INDEX(Eventi!$A$3:$A$102,MATCH("Udienza",Eventi!$B$3:$B$102,0))'],
    ['A3', 'SUMPRODUCT((Eventi!$C$3:$C$102>=$B$1)*1)'],
    ['A4', "COUNTA('Preventivi e parcelle'!$B$3:$B$52)"],
    ['A5', 'Eventi!$A$2'],
    ['A6', 'COUNTA(Eventi!$A:$A)'],
    ['A7', 'COUNTA(Eventi!$A$2:$A$102)'],
    ['A8', '"Eventi!$A$3:$A$102 "&A1'],
    ['A9', 'COUNTA(Eventi!$A$3:$A$102)'],
    ['A10', 'A9+1'],
  ];
  return (
    `${HEAD}<worksheet ${NS}><dimension ref="A1:B10"/><sheetViews><sheetView workbookViewId="0"/></sheetViews>` +
    `<sheetData><row r="1">${formula('A1', 0, body[0][1])}<c r="B1"><v>0</v></c></row>${body
      .slice(1)
      .map(([ref, f]) => `<row r="${ref.slice(1)}">${formula(ref, 0, f, '0')}</row>`)
      .join('')}</sheetData>` +
    `<sheetProtection sheet="1" objects="1" scenarios="1"/>` +
    `<conditionalFormatting sqref="A1:A10"><cfRule type="expression" dxfId="0" priority="1"><formula>${esc('COUNTIF(Eventi!$A$3:$A$102,$A1)>0')}</formula></cfRule></conditionalFormatting>` +
    `<dataValidations count="1"><dataValidation type="list" sqref="C1"><formula1>Eventi!$A$3:$A$102</formula1></dataValidation></dataValidations>` +
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`
  );
}

function preventivi(): string {
  const rows = [`<row r="2">${['Codice', 'Descrizione', 'Eventi', 'Totale'].map((name, at) => text(`${letters(at)}2`, 0, name)).join('')}</row>`];
  for (let n = 3; n <= 52; n += 1) {
    rows.push(`<row r="${n}">${blank(`A${n}`, 0)}${blank(`B${n}`, 0)}${formula(`C${n}`, 0, `COUNTIF(Eventi!$A$3:$A$102,A${n})`)}${formula(`D${n}`, 0, 'COUNTA($A$3:$A$52)')}</row>`);
  }
  return (
    `${HEAD}<worksheet ${NS}><dimension ref="A2:D52"/><sheetData>${rows.join('')}</sheetData>` +
    `<dataValidations count="1"><dataValidation type="list" sqref="B3:B52"><formula1>$A$3:$A$52</formula1></dataValidation></dataValidations></worksheet>`
  );
}

const liste = (): string =>
  `${HEAD}<worksheet ${NS}><sheetData><row r="1">${text('A1', 0, 'Tipo evento')}</row>${['Udienza', 'Scadenza', 'Monitoraggio', 'Termine', 'Atto', 'Deposito', 'Notifica', 'Altro', 'Prova']
    .map((value, at) => `<row r="${at + 2}">${text(`A${at + 2}`, 0, value)}</row>`)
    .join('')}</sheetData></worksheet>`;

const leggimi = (): string => `${HEAD}<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>`;

const STYLES =
  `${HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="#,##0.00\\ &quot;€&quot;"/></numFmts>` +
  `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
  `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="4">` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyProtection="1"><protection locked="0"/></xf>` +
  `</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
  `<dxfs count="1"><dxf><font><b/></font></dxf></dxfs></styleSheet>`;

const SHEETS = [
  { name: 'Eventi', file: 'sheet1', hidden: false, xml: eventi },
  { name: 'Settimana', file: 'sheet2', hidden: false, xml: settimana },
  { name: 'Preventivi e parcelle', file: 'sheet3', hidden: false, xml: preventivi },
  { name: 'Liste', file: 'sheet4', hidden: true, xml: liste },
  { name: 'Leggimi', file: 'sheet5', hidden: false, xml: leggimi },
];

const WORKBOOK =
  `${HEAD}<workbook ${NS}><workbookPr/><bookViews><workbookView activeTab="0"/></bookViews><sheets>` +
  SHEETS.map((sheet, at) => `<sheet name="${esc(sheet.name)}" sheetId="${at + 1}"${sheet.hidden ? ' state="hidden"' : ''} r:id="rId${at + 1}"/>`).join('') +
  `</sheets><definedNames>` +
  `<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Eventi!$A$2:$M$102</definedName>` +
  `<definedName name="_xlnm.Print_Area" localSheetId="0">Eventi!$A$1:$M$102</definedName>` +
  `<definedName name="_xlnm.Print_Titles" localSheetId="0">Eventi!$2:$2</definedName>` +
  `<definedName name="Eventi_ID">Eventi!$A$3:$A$102</definedName>` +
  `<definedName name="Preventivi_ID">'Preventivi e parcelle'!$A$3:$A$52</definedName>` +
  `</definedNames><calcPr calcId="191029"/></workbook>`;

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WORKBOOK_RELS =
  `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  SHEETS.map((sheet, at) => `<Relationship Id="rId${at + 1}" Type="${REL}/worksheet" Target="worksheets/${sheet.file}.xml"/>`).join('') +
  `<Relationship Id="rId6" Type="${REL}/styles" Target="styles.xml"/>` +
  `<Relationship Id="rId7" Type="${REL}/theme" Target="theme/theme1.xml"/>` +
  `<Relationship Id="rId8" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>` +
  `<Relationship Id="rId9" Type="${REL}/calcChain" Target="calcChain.xml"/>` +
  `</Relationships>`;

const CONTENT_TYPES =
  `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>` +
  `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
  SHEETS.map((sheet) => `<Override PartName="/xl/worksheets/${sheet.file}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
  `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
  `<Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
  `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
  `<Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/>` +
  `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
  `</Types>`;

const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);

/** The parts of the template, in the order of its archive, as text (and one binary part). */
export function templateParts(): Record<string, string | Uint8Array> {
  const parts: Record<string, string | Uint8Array> = {
    '[Content_Types].xml': CONTENT_TYPES,
    '_rels/.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'docProps/core.xml': `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>[PROVA]</dc:creator></cp:coreProperties>`,
    'xl/workbook.xml': WORKBOOK,
    'xl/_rels/workbook.xml.rels': WORKBOOK_RELS,
  };
  for (const sheet of SHEETS) parts[`xl/worksheets/${sheet.file}.xml`] = sheet.xml();
  parts['xl/styles.xml'] = STYLES;
  parts['xl/theme/theme1.xml'] = `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="[PROVA]"/>`;
  parts['xl/sharedStrings.xml'] = `${HEAD}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1"><si><t>[PROVA] Leggimi del modello</t></si></sst>`;
  parts['xl/calcChain.xml'] = `${HEAD}<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="E3" i="1"/></calcChain>`;
  parts['xl/media/image1.png'] = Uint8Array.from({ length: 300 }, (_, at) => (at * 7) % 256);
  parts['customXml/item1.xml'] = `${HEAD}<item>[PROVA]</item>`;
  return parts;
}

/** The archive of a set of parts. */
export function zipParts(parts: Record<string, string | Uint8Array>): Uint8Array {
  const zippable: Zippable = {};
  for (const [name, data] of Object.entries(parts)) zippable[name] = [typeof data === 'string' ? utf8(data) : data, { level: 6, mtime: new Date(1980, 0, 1) }];
  return zipSync(zippable);
}

export const buildTemplate = (): Uint8Array => zipParts(templateParts());

/** A template whose parts have been changed by `change` (a part given as text, replaced in place): for the cases that must stop. */
export function buildTemplateWith(change: (parts: Record<string, string>) => void): Uint8Array {
  const parts = templateParts();
  const texts: Record<string, string> = {};
  for (const [name, data] of Object.entries(parts)) if (typeof data === 'string') texts[name] = data;
  change(texts);
  return zipParts({ ...parts, ...texts });
}

/** Every part of an archive as bytes, by name, and the names in order. */
export function bytesOfParts(archive: Uint8Array): { names: string[]; parts: Record<string, Uint8Array> } {
  const parts = unzipSync(archive);
  return { names: Object.keys(parts), parts };
}

export const textOf = (data: Uint8Array): string => new TextDecoder().decode(data);

/** The formulas of a sheet part by cell, entities resolved. */
export function formulasOf(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const found of xml.matchAll(/<c r="([A-Z]+\d+)"[^>]*><f[^>]*>([^<]*)<\/f>/g)) {
    out.set(found[1], found[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  }
  return out;
}

export const SHEET_PART = { Eventi: 'xl/worksheets/sheet1.xml', Settimana: 'xl/worksheets/sheet2.xml', 'Preventivi e parcelle': 'xl/worksheets/sheet3.xml', Liste: 'xl/worksheets/sheet4.xml', Leggimi: 'xl/worksheets/sheet5.xml' } as const;
