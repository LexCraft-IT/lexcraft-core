import { parentPort, workerData } from 'node:worker_threads';
// pdf.js looks for its own worker here before trying to import a file the bundle does not have.
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { parseDocumentText } from './textParse';

/**
 * The thread that reads a document's text (`text.ts`), a bundle of its own beside the server's (`document-text.cjs`,
 * scripts/build-local.mjs). It is given one file, answers once, and ends: it opens no database and no connection.
 */
(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

const { file, plainText } = workerData as { file: Uint8Array; plainText: boolean };
void parseDocumentText(Buffer.from(file.buffer, file.byteOffset, file.byteLength), plainText).then((result) => parentPort?.postMessage(result));
