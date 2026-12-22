import type { ArchiveFile } from './collect';

/**
 * `LEGGIMI.txt`, the archive's notice, in Italian for the lawyer who opens it without LexCraft (spec, «What the archive
 * holds»). It is inside the encryption, so it may name the practices' clients and the documents' real names: the entries'
 * own names carry codes and numbers only. It cannot say which programs open the archive: whoever reads it has opened it.
 */

export type NoticeInput = {
  exportedAt: Date;
  appVersion: string | null;
  practices: Array<{ code: string; client: string | null; trashed: boolean }>;
  files: readonly ArchiveFile[];
  /** False when the register was too large for a workbook and the archive has no `scadenzario.xlsx`. */
  workbook: boolean;
};

const ROME = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const DAY = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric' });

/** A name on one line: a line break or a tab inside a name would break the table. */
const oneLine = (text: string): string => text.replace(/[\r\n\t]+/g, ' ').trim();

export function noticeText(input: NoticeInput): string {
  const lines: string[] = [];
  lines.push('LexCraft: archivio di tutto il lavoro di questo computer');
  lines.push('');
  lines.push(`Esportato il ${ROME.format(input.exportedAt)}${input.appVersion ? ` con LexCraft ${input.appVersion}` : ''}.`);
  lines.push('');
  lines.push('COSA CONTIENE');
  lines.push('');
  lines.push('- lexcraft-work.json: tutto Work (pratiche, procedimenti, eventi, diario, regole, soggetti, contabilità,');
  lines.push('  documenti, compiti, atti, note), comprese le voci nel cestino e il registro delle modifiche. È il file che');
  lines.push('  «Importa tutto» legge per riportare il lavoro in LexCraft, su questo o su un altro computer.');
  if (input.workbook) {
    lines.push('- scadenzario.xlsx: il registro (pratiche, procedimenti, eventi, diario, regole, festivi, elenchi, modifiche)');
    lines.push('  nel formato di Excel di LexCraft. Si apre con Excel o LibreOffice.');
  } else {
    lines.push('- scadenzario.xlsx manca: il registro è troppo grande per un file di Excel. Tutto è in lexcraft-work.json.');
  }
  lines.push('- documenti/: i documenti delle pratiche, una cartella per pratica, e in documenti/<pratica>/atti/ i file degli');
  lines.push('  atti. I nomi dei file sono solo codici e numeri; i nomi veri sono nella tabella qui sotto. Un file «bozza» è');
  lines.push('  il testo che l’editor aveva salvato e che non era ancora una versione.');
  lines.push('- dati-personali.json: le ricerche, i dossier, le note e i segnalibri del profilo, come «Esporta i miei dati».');
  lines.push('  Non viene importato.');
  lines.push('');
  lines.push('L’archivio è cifrato con la password scelta all’esportazione. Senza quella password non si apre.');
  lines.push('');

  lines.push('LE PRATICHE');
  lines.push('');
  if (input.practices.length === 0) lines.push('Nessuna pratica.');
  for (const practice of input.practices) lines.push(`${practice.code}${practice.client ? `  ${oneLine(practice.client)}` : ''}${practice.trashed ? '  (nel cestino)' : ''}`);
  lines.push('');

  lines.push('I DOCUMENTI');
  lines.push('');
  if (input.files.length === 0) lines.push('Nessun documento.');
  for (const file of input.files) {
    if (file.kind === 'draft') {
      lines.push(file.entry);
      lines.push(`    ${oneLine(file.name)}  (bozza non ancora salvata come versione, pratica ${file.practice}, dalla versione ${file.version}, del ${DAY.format(file.at)})`);
      continue;
    }
    const kind = file.kind === 'atto' ? 'file di un atto' : 'documento';
    lines.push(`${file.entry}`);
    lines.push(`    ${oneLine(file.name)}  (${kind}, pratica ${file.practice}, versione ${file.version} del ${DAY.format(file.at)})`);
  }
  lines.push('');
  // A byte order mark and CRLF: what Notepad and TextEdit both take for UTF-8 text without guessing.
  return `\uFEFF${lines.join('\r\n')}`;
}
