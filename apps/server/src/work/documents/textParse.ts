import { extractText, DOCX_MIME, ODT_MIME, pdfText, zipEntry } from '../../pratica/docText';
import { imageMime } from './files';
import { isWordDocument } from './wordPreview';

/**
 * The text of a practice's document, for the lawyer's AI application (G-716, spec 2026-12-08-desktop-local-mcp-design
 * §4): what the file is comes from its bytes, as the preview's does; only a plain text file is known by its extension,
 * and only when its bytes are UTF-8. Runs inside the worker of `text.ts`, never on the server's own thread: the file
 * may be a counterparty's, and a parser that spins must be something the server can stop.
 *
 * `reason` is why there is no text, in Italian: it never says anything of the file but its kind.
 */
export interface DocumentTextResult {
  text: string | null;
  reason: string | null;
}

const none = (reason: string): DocumentTextResult => ({ text: null, reason });
const DAMAGED = 'Il file non si legge: è danneggiato o non è un documento valido.';

function isOdt(file: Buffer): boolean {
  if (file.length < 4 || file.readUInt32LE(0) !== 0x04034b50) return false;
  try {
    return zipEntry(file, 'mimetype', 1024)?.toString('utf8').trim() === ODT_MIME;
  } catch {
    return false;
  }
}

/** A plain text file's text, or null when its bytes are not UTF-8 text. */
function plain(file: Buffer): string | null {
  if (file.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(file);
  } catch {
    return null;
  }
}

/** `plainText`: the file's name ends in `.txt` or `.csv`. */
export async function parseDocumentText(file: Buffer, plainText: boolean): Promise<DocumentTextResult> {
  if (file.subarray(0, 5).toString('latin1') === '%PDF-') {
    const { text, motivo } = await pdfText(file);
    return { text, reason: motivo };
  }
  if (isWordDocument(file) || isOdt(file)) {
    const text = extractText(file, isWordDocument(file) ? DOCX_MIME : ODT_MIME);
    if (text === null) return none(DAMAGED);
    return text === '' ? none('Il documento non contiene testo.') : { text, reason: null };
  }
  if (imageMime(file)) return none('È un’immagine: il testo non si estrae.');
  if (plainText) {
    const text = plain(file);
    if (text === null) return none('Il file di testo non è in UTF-8: il testo non si estrae.');
    return text.trim() === '' ? none('Il documento non contiene testo.') : { text: extractText(Buffer.from(text), 'text/plain'), reason: null };
  }
  return none('Il testo di questo tipo di file non si estrae: solo PDF, DOCX, ODT, TXT e CSV.');
}
