/**
 * What a document's file is, read from its name and from its first bytes (spec 2026-12-07-work-documents-design §2.3,
 * §8.2), and how a name and a folder are cleaned. Pure: nothing here reads the database or the disk.
 *
 * - `typeOf` is a label for the page's chips, from the extension: the server trusts it for nothing else.
 * - `previewOf` is what the preview may draw, from the bytes: a file named `.pdf` that is not a PDF gets no preview,
 *   and a PDF named `.txt` gets one. An image's size is read from its header, so that one too large to decode safely
 *   is never offered. A Word file is a ZIP that declares a Word document's main part, at most 20 MB (`wordPreview.ts`).
 */
import { isWordDocument, MAX_WORD_PREVIEW_BYTES } from './wordPreview';

export const DOCUMENT_TYPES = ['pdf', 'word', 'sheet', 'image', 'email', 'archive', 'other'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
export type DocumentPreviewKind = 'pdf' | 'image' | 'docx';

/** The largest image the preview draws: 40 megapixels. */
export const MAX_PREVIEW_PIXELS = 40_000_000;

const BY_EXTENSION: Record<string, DocumentType> = {
  pdf: 'pdf',
  doc: 'word', docx: 'word', odt: 'word', rtf: 'word', txt: 'word',
  xls: 'sheet', xlsx: 'sheet', ods: 'sheet', csv: 'sheet',
  jpg: 'image', jpeg: 'image', png: 'image', tif: 'image', tiff: 'image', heic: 'image', gif: 'image', bmp: 'image',
  eml: 'email', msg: 'email',
  zip: 'archive', '7z': 'archive', rar: 'archive',
};

/** The type of a file, from its extension; a signed envelope (`.p7m`) is read by the extension before it. */
export function typeOf(fileName: string): DocumentType {
  const parts = fileName.toLowerCase().split('.');
  if (parts.length < 2) return 'other';
  let ext = parts.pop() as string;
  if (ext === 'p7m' && parts.length >= 2) ext = parts.pop() as string;
  return BY_EXTENSION[ext] ?? 'other';
}

/** The extensions WordCraft opens: `.doc`, `.odt` and `.rtf` it converts, and saves as `.docx` (editor spec §4). */
const WORD_EDITABLE = new Set(['docx', 'doc', 'odt', 'rtf']);
/** A signed envelope and the time-stamped files: opened by the verification, never by an editor (editor spec §4). */
const NOT_EDITED = new Set(['p7m', 'tsd', 'm7m']);

/**
 * Which editor opens a version (editor spec §4), from its first bytes and its name: a PDF by its first bytes, as the
 * preview does; a Word file by its bytes or by one of the extensions WordCraft converts; a signed envelope, a
 * time-stamped file and anything else by none.
 */
export function editorOf(fileName: string, preview: DocumentPreviewKind | null): 'wordcraft' | 'pdfcraft' | null {
  const extension = fileName.toLowerCase().split('.').pop() ?? '';
  if (fileName.includes('.') && NOT_EDITED.has(extension)) return null;
  if (preview === 'pdf') return 'pdfcraft';
  if (preview === 'docx') return 'wordcraft';
  return fileName.includes('.') && WORD_EDITABLE.has(extension) ? 'wordcraft' : null;
}

const startsWith = (buf: Buffer, bytes: number[] | string, at = 0): boolean => {
  const sig = typeof bytes === 'string' ? Buffer.from(bytes, 'latin1') : Buffer.from(bytes);
  return buf.length >= at + sig.length && buf.subarray(at, at + sig.length).equals(sig);
};

/** Width and height from an image's header, or null when the header is not one of the four kinds, or is cut short. */
export function imageSize(buf: Buffer): { width: number; height: number } | null {
  // PNG: the IHDR chunk comes first, at a fixed place.
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    if (buf.length < 24 || !startsWith(buf, 'IHDR', 12)) return null;
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF: the logical screen's size.
  if (startsWith(buf, 'GIF87a') || startsWith(buf, 'GIF89a')) {
    if (buf.length < 10) return null;
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  // WebP: lossy (VP8), lossless (VP8L) or extended (VP8X).
  if (startsWith(buf, 'RIFF') && startsWith(buf, 'WEBP', 8)) {
    if (startsWith(buf, 'VP8 ', 12) && buf.length >= 30) return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (startsWith(buf, 'VP8L', 12) && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (startsWith(buf, 'VP8X', 12) && buf.length >= 30) return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
    return null;
  }
  // JPEG: walk the segments to the first start-of-frame, which holds the size.
  if (startsWith(buf, [0xff, 0xd8, 0xff])) {
    let at = 2;
    while (at + 9 < buf.length) {
      if (buf[at] !== 0xff) return null;
      const marker = buf[at + 1];
      if (marker === 0xff) {
        at += 1;
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        at += 2;
        continue;
      }
      const length = buf.readUInt16BE(at + 2);
      if (length < 2) return null;
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) return { width: buf.readUInt16BE(at + 7), height: buf.readUInt16BE(at + 5) };
      at += 2 + length;
    }
    return null;
  }
  return null;
}

/** What the preview may draw of a file, from its bytes, and an image's size in pixels. */
export function previewOf(buf: Buffer): { preview: DocumentPreviewKind | null; pixels: number | null } {
  if (startsWith(buf, '%PDF-')) return { preview: 'pdf', pixels: null };
  if (buf.length <= MAX_WORD_PREVIEW_BYTES && isWordDocument(buf)) return { preview: 'docx', pixels: null };
  const size = imageSize(buf);
  if (size) {
    const pixels = size.width * size.height;
    if (pixels < 1) return { preview: null, pixels: null };
    // A header may claim 65535 × 65535: kept within the column's 32 bits, and far past the preview's bound anyway.
    return { preview: pixels <= MAX_PREVIEW_PIXELS ? 'image' : null, pixels: Math.min(pixels, 2_000_000_000) };
  }
  return { preview: null, pixels: null };
}

/** The MIME type the page gives an image's bytes when it draws them, from the same signatures. */
export function imageMime(buf: Buffer): string | null {
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (startsWith(buf, 'GIF8')) return 'image/gif';
  if (startsWith(buf, 'RIFF') && startsWith(buf, 'WEBP', 8)) return 'image/webp';
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  return null;
}

// --- Names and folders --------------------------------------------------------------------------------------------

/**
 * Characters that are not shown, or that change what is shown: the bidirectional controls (a name with U+202E reads
 * «fattura‮fdp.exe» as «fatturaexe.pdf», hiding its real extension), the zero-width ones and the byte order mark.
 */
const INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
/** Control characters, and the two separators of a path. */
// eslint-disable-next-line no-control-regex
const NOT_IN_A_NAME = /[\u0000-\u001f\u007f-\u009f/\\]/g;

/** A file's name as it is shown: no separator, no control character, NFC, trimmed, at most 255 characters; null if nothing is left. */
export function cleanFileName(raw: string, max = 255): string | null {
  const name = raw.normalize('NFC').replace(INVISIBLE, '').replace(NOT_IN_A_NAME, ' ').replace(/\s+/g, ' ').trim();
  if (name === '' || name === '.' || name === '..') return null;
  return [...name].slice(0, max).join('');
}

export const MAX_FOLDER_NAMES = 4;
export const MAX_FOLDER_NAME = 60;
/** The whole path, as the table's CHECK takes it. */
export const MAX_FOLDER = 200;

/**
 * A folder as it is stored: names separated by `/`, each trimmed and NFC, none empty, `.` or `..`, none with a control
 * character or a backslash, at most four of 1 to 60 characters. The empty folder is «Da smistare». Null when the text is
 * not a folder. At most 200 characters in all, as the table's CHECK.
 */
export function cleanFolder(raw: string): string | null {
  const text = raw.normalize('NFC').replace(INVISIBLE, '').trim();
  if (text === '') return '';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\\]/.test(text)) return null;
  const names = text.split('/').map((name) => name.trim().replace(/\s+/g, ' '));
  if (names.length > MAX_FOLDER_NAMES) return null;
  for (const name of names) {
    const length = [...name].length;
    if (length === 0 || length > MAX_FOLDER_NAME || name === '.' || name === '..') return null;
  }
  const folder = names.join('/');
  return [...folder].length <= MAX_FOLDER ? folder : null;
}
