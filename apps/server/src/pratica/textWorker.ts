import { parentPort, workerData } from 'node:worker_threads';
import { readText } from './docText';

/** The thread of `textThread.ts`: given one file, it answers once and ends. It opens no database and no connection. */
const { content, mime } = workerData as { content: Uint8Array; mime: string };
void readText(Buffer.from(content.buffer, content.byteOffset, content.byteLength), mime).then((result) => parentPort?.postMessage(result));
