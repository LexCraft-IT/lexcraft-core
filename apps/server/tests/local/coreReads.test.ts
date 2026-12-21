import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { AccessHolder } from '../../src/local/access';
import { CORE_READS_HEADER, coreReadsHandler, listenCoreReads, type CoreReadsListener } from '../../src/local/coreReads';
import { COMPUTER_NEEDED_COPY, NETWORK_COPY, SOURCES_STARTING_COPY, coreSources } from '../../src/local/sources';
import { SCRAPERS_SECRET_HEADER, ScrapersHolder, type SourcesMode } from '../../src/local/scrapers';
import { SourceUnavailable, postLegalApi, resolveReferences, useLocalReads } from '../../src/norms/resolveReference';
import { call } from './http';

/**
 * The core's own reads in local mode (T216, spec 2026-12-21-local-mcp-sources-design §4): `postLegalApi` asks the
 * core's internal listener, which reads through the lawyer's switch as the window does; `/parse_decision` only on the
 * computer; anything else refused, as in the app's first version.
 */
const SECRET = 'scrapers_secret-0123456789abcdefghijkl';
const TOKEN = 'tok_ABC-123_xyz';

interface Seen { url: string; headers: http.IncomingHttpHeaders; body: string }
let scrapersServer: http.Server;
let scrapersPort: number;
let seen: Seen[] = [];
let onlineServer: http.Server;
let onlineOrigin: string;
let onlineSeen: Seen[] = [];

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { text += chunk; });
    req.on('end', () => resolve(text));
  });
}

/** What the stub of the scrapers answers, by path: the Python API's shapes, enough for `resolveReferences`. */
function scrapersAnswer(path: string, body: string): [number, unknown] {
  if (path === '/parse_query') {
    return [200, { recognized: true, parsed: { act_type: 'legge', act_number: '241', date: '1990-08-07', article: '3' } }];
  }
  if (path === '/fetch_norma_data') {
    return [200, { norma_data: [{ tipo_atto: 'legge', data: '1990-08-07', numero_atto: '241', numero_articolo: '3', urn: 'urn:nir:stato:legge:1990-08-07;241~art3', url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241' }] }];
  }
  if (path === '/fetch_tree') return [200, { articles: [{ numero: '1' }, { numero: '2' }, { numero: '3' }] }];
  return [200, { echoed: body ? JSON.parse(body) : null }];
}

beforeAll(async () => {
  scrapersServer = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const path = (req.url ?? '').split('?')[0];
    seen.push({ url: req.url ?? '', headers: req.headers, body });
    if (req.headers[SCRAPERS_SECRET_HEADER] !== SECRET) return void res.writeHead(401, { 'content-length': '0' }).end();
    const [status, answer] = scrapersAnswer(path, body);
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  });
  await new Promise<void>((resolve) => scrapersServer.listen(0, '127.0.0.1', resolve));
  scrapersPort = (scrapersServer.address() as AddressInfo).port;
  onlineServer = http.createServer(async (req, res) => {
    onlineSeen.push({ url: req.url ?? '', headers: req.headers, body: await readBody(req) });
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"online":true}');
  });
  await new Promise<void>((resolve) => onlineServer.listen(0, '127.0.0.1', resolve));
  onlineOrigin = `http://127.0.0.1:${(onlineServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const server of [scrapersServer, onlineServer]) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

let reads: CoreReadsListener | null = null;
let scrapers: ScrapersHolder;
let access: AccessHolder;
let mode: SourcesMode | null;
let shell: string[] = [];
const savedMode = process.env.LEXCRAFT_MODE;

async function start({ online = false, computer = true }: { online?: boolean; computer?: boolean } = {}): Promise<CoreReadsListener> {
  scrapers = new ScrapersHolder();
  access = new AccessHolder({ write: (line) => { shell.push(line); } });
  reads = await listenCoreReads(coreSources(
    online ? { origin: onlineOrigin, access, accessWaitMs: 50, warm: false, log: () => undefined } : null,
    computer ? { scrapers, mode: () => mode, glosse: () => null, log: () => undefined } : null,
  ));
  useLocalReads(reads);
  return reads;
}

const ready = () => scrapers.apply(`scrapers port=${scrapersPort} secret=${SECRET}`);

/** The `SourceUnavailable` a call throws, or null when it answers. */
async function refusal(path: string, body: unknown): Promise<SourceUnavailable | null> {
  try {
    await postLegalApi(path, body);
    return null;
  } catch (error) {
    if (error instanceof SourceUnavailable) return error;
    throw error;
  }
}

beforeEach(() => {
  seen = [];
  onlineSeen = [];
  shell = [];
  mode = 'local';
  process.env.LEXCRAFT_MODE = 'local';
});
afterEach(async () => {
  useLocalReads(null);
  await reads?.close();
  reads = null;
  process.env.LEXCRAFT_MODE = savedMode;
});

describe('the internal listener', () => {
  it('answers 404 without its secret, with another, on another method or path, and under a route', async () => {
    const listener = await start();
    ready();
    const port = Number(new URL(listener.base).port);
    const tries: Array<{ method: string; path: string; headers?: Record<string, string> }> = [
      { method: 'POST', path: '/fetch_article_text' },
      { method: 'POST', path: '/fetch_article_text', headers: { [CORE_READS_HEADER]: 'x'.repeat(43) } },
      { method: 'GET', path: '/fetch_article_text', headers: { [CORE_READS_HEADER]: listener.secret } },
      { method: 'POST', path: '/fetch_article_text/x', headers: { [CORE_READS_HEADER]: listener.secret } },
      { method: 'POST', path: '/citations_register', headers: { [CORE_READS_HEADER]: listener.secret } },
      { method: 'POST', path: '/fetch_act_fingerprints', headers: { [CORE_READS_HEADER]: listener.secret } },
      { method: 'POST', path: '/api/dossiers', headers: { [CORE_READS_HEADER]: listener.secret } },
      { method: 'GET', path: '/version', headers: { [CORE_READS_HEADER]: listener.secret } },
    ];
    for (const attempt of tries) {
      const answer = await call(port, { method: attempt.method, path: attempt.path, headers: attempt.headers, body: attempt.method === 'POST' ? { urn: 'x' } : undefined });
      expect(answer.status, `${attempt.method} ${attempt.path}`).toBe(404);
    }
    expect(seen).toHaveLength(0);
  });

  it('listens on 127.0.0.1 only, with a new secret each time', async () => {
    const first = await start();
    expect(new URL(first.base).hostname).toBe('127.0.0.1');
    const second = await listenCoreReads(coreReadsHandler('unused', (_req, res) => void res.end()));
    try {
      expect(second.secret).not.toBe(first.secret);
      expect(second.secret.length).toBeGreaterThanOrEqual(43);
    } finally {
      await second.close();
    }
  });
});

describe('postLegalApi in local mode', () => {
  it('reads on the computer: the scrapers\' secret, never the listener\'s, and only the named fields', async () => {
    await start();
    ready();
    const answer = await postLegalApi('/fetch_article_text', { act_type: 'legge', act_number: '241', date: '1990-08-07', article: '3', pratica: 'Rossi' });
    expect(answer.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe('/fetch_article_text');
    expect(seen[0].headers[SCRAPERS_SECRET_HEADER]).toBe(SECRET);
    expect(seen[0].headers[CORE_READS_HEADER]).toBeUndefined();
    expect(JSON.parse(seen[0].body)).toEqual({ act_type: 'legge', act_number: '241', date: '1990-08-07', article: '3' });
  });

  it('sends no query string up, and nothing the listener was given beyond the route', async () => {
    const listener = await start();
    ready();
    const port = Number(new URL(listener.base).port);
    const answer = await call(port, { method: 'POST', path: '/fetch_article_text?pratica=Rossi', headers: { [CORE_READS_HEADER]: listener.secret, cookie: 'a=b' }, body: { article: '3' } });
    expect(answer.status).toBe(200);
    expect(seen[0].url).toBe('/fetch_article_text');
    expect(seen[0].headers.cookie).toBeUndefined();
  });

  it('says the sources are starting while the scrapers have not said where they are', async () => {
    await start();
    const error = await refusal('/fetch_article_text', { act_type: 'legge' });
    expect(error?.copy).toBe(SOURCES_STARTING_COPY);
  });

  it('reads online when the lawyer chose it, with the account\'s token, and never touches the computer', async () => {
    await start({ online: true });
    ready();
    mode = 'online';
    access.set(TOKEN, Date.now() / 1000 + 600);
    const answer = await postLegalApi('/search_decisions', { tema: 'danno', pratica: 'Rossi' });
    expect(answer).toEqual({ status: 200, data: { online: true } });
    expect(seen).toHaveLength(0);
    expect(onlineSeen).toHaveLength(1);
    expect(onlineSeen[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(onlineSeen[0].headers[CORE_READS_HEADER]).toBeUndefined();
    expect(JSON.parse(onlineSeen[0].body)).toEqual({ tema: 'danno' });
  });

  it('online without the account, asks the shell for it as the window does, then says the network is needed', async () => {
    await start({ online: true });
    mode = 'online';
    const error = await refusal('/fetch_decision', { corte: 'cassazione' });
    expect(error?.copy).toBe(NETWORK_COPY);
    expect(shell.some((line) => line.startsWith('LEXCRAFT_ACCESS_NEEDED'))).toBe(true);
    expect(onlineSeen).toHaveLength(0);
  });

  it('with nothing chosen and no online origin, the network is needed', async () => {
    await start();
    mode = null;
    const error = await refusal('/fetch_decision', { corte: 'cassazione' });
    expect(error?.copy).toBe(NETWORK_COPY);
  });

  it('reads a decision written in words on the computer only', async () => {
    await start({ online: true });
    ready();
    const answer = await postLegalApi('/parse_decision', { citazioni: ['Cass. civ., n. 31310/2024'], pratica: 'Rossi' });
    expect(answer.status).toBe(200);
    expect(JSON.parse(seen[0].body)).toEqual({ citazioni: ['Cass. civ., n. 31310/2024'] });
    seen = [];
    access.set(TOKEN, Date.now() / 1000 + 600);
    for (const chosen of ['online', null] as const) {
      mode = chosen;
      const error = await refusal('/parse_decision', { citazioni: ['Cass. civ., n. 31310/2024'] });
      expect(error?.copy, String(chosen)).toBe(COMPUTER_NEEDED_COPY);
    }
    expect(seen).toHaveLength(0);
    expect(onlineSeen).toHaveLength(0);
  });

  it('refuses what is not a source, and everything before the listener is set', async () => {
    await start();
    ready();
    for (const path of ['/citations_register', '/citations_forget', '/fetch_act_fingerprints']) {
      expect((await refusal(path, { text: 'x' }))?.copy, path).toBe(NETWORK_COPY);
    }
    useLocalReads(null);
    expect((await refusal('/fetch_article_text', {}))?.copy).toBe(NETWORK_COPY);
    expect(seen).toHaveLength(0);
  });

  it('resolves a norm written in words on the tree, without the fingerprints', async () => {
    await start();
    ready();
    const [resolution] = await resolveReferences(['art. 3 l. 241/1990']);
    expect(resolution.outcome).toBe('resolved');
    expect(seen.map((s) => s.url)).toEqual(['/parse_query', '/fetch_norma_data', '/fetch_tree']);
  });

  it('says why a norm could not be read, in the switch\'s words', async () => {
    await start();
    const [resolution] = await resolveReferences(['art. 3 l. 241/1990']);
    expect(resolution).toMatchObject({ outcome: 'unavailable', detail: SOURCES_STARTING_COPY });
  });
});
