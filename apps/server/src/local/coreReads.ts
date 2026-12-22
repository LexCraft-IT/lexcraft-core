import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type RequestHandler } from 'express';
import { sameSecret } from './guards';
import { CORE_ONLY_ROUTES, SOURCE_ROUTES } from './sources';

/**
 * The core's own reads of the sources in local mode (T216, spec 2026-12-21-local-mcp-sources-design §4). The core reads
 * a source itself when a dossier gets a norm or a decision written in words, an entry's text is read, or the
 * Massimario is opened (`postLegalApi`, `norms/resolveReference.ts`). In local mode those reads go where the window's
 * go: through the lawyer's switch, with the same account and the same named fields (`coreSources`, `sources.ts`).
 *
 * The router is served here, on a listener of its own: 127.0.0.1, a port the system picks, and a secret made for this
 * launch that only this process knows (never written, never logged, never in a URL). Without it, or on anything but
 * `POST` to one of the listed paths, exactly: 404, and nothing else is read. Another program on the computer that
 * finds the port reaches nothing.
 */
export const CORE_READS_HEADER = 'x-lexcraft-core-reads';

/** What `postLegalApi` is given (`useLocalReads`): where to ask, with what, and which paths. */
export interface LocalReads {
  base: string;
  secret: string;
  routes: ReadonlySet<string>;
}

export interface CoreReadsListener extends LocalReads {
  close: () => Promise<void>;
}

/** The handler of the listener: the secret, then the method and the path, then the sources' router. */
export function coreReadsHandler(secret: string, sources: RequestHandler): express.Express {
  const routes = new Set<string>([...SOURCE_ROUTES, ...CORE_ONLY_ROUTES]);
  const listener = express();
  listener.disable('x-powered-by');
  listener.set('trust proxy', false);
  listener.use((req, res, next) => {
    const given = req.headers[CORE_READS_HEADER];
    const path = (req.url ?? '').split('?')[0];
    if (typeof given !== 'string' || !sameSecret(given, secret) || req.method !== 'POST' || !routes.has(path)) {
      return void res.status(404).end();
    }
    // The secret stops here: the sources' router and its upstreams never see it.
    delete req.headers[CORE_READS_HEADER];
    next();
  });
  listener.use(sources);
  listener.use((_req, res) => void res.status(404).end());
  return listener;
}

/** Opens the listener on 127.0.0.1 and a free port, with a new secret. */
export async function listenCoreReads(sources: RequestHandler): Promise<CoreReadsListener> {
  const secret = crypto.randomBytes(32).toString('base64url');
  const server = http.createServer(coreReadsHandler(secret, sources));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    secret,
    routes: new Set([...SOURCE_ROUTES, ...CORE_ONLY_ROUTES]),
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
