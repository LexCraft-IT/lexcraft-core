import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MAX_DOCUMENT_BYTES, fetchDocument, pinnedGet, type RequestFn } from '../../../src/oauth/cimd/fetch';

// The fetch of a CIMD document (spec 2026-12-05-mcp-2026-07-28-design, §5.2). Nothing here reaches the network:
// the resolver is scripted, and the connection is handed to a server on this machine.
type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
let handler: Handler;
let requests: { method?: string; url?: string; headers: http.IncomingHttpHeaders }[] = [];
let server: http.Server;
let port: number;
/** The addresses the fetch asked its connection to go to. */
let dialled: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
afterEach(() => {
  requests = [];
  dialled = [];
});

const URL_ = new URL('https://client.example/oauth/client.json');
const PUBLIC = [{ address: '93.184.215.14', family: 4 }];
const json = (body: unknown, headers: http.OutgoingHttpHeaders = {}): Handler => (_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

/**
 * The connection, for the tests: it notes the address the fetch pinned (through the `lookup` it was given, as the
 * socket would call it) and then serves the request from the server on this machine, in clear.
 */
const toLocalServer: RequestFn = (options, callback) => {
  options.lookup?.('ignored.example', {}, (_error: unknown, address: unknown) => void dialled.push(String(address)));
  return http.request({ ...options, protocol: 'http:', hostname: '127.0.0.1', port, lookup: undefined, headers: { ...options.headers, host: String(options.hostname) } }, callback);
};
const fetchIt = (options: Partial<Parameters<typeof fetchDocument>[1]> = {}) =>
  fetchDocument(URL_, { lookup: async () => PUBLIC, request: toLocalServer, deadlineMs: 1500, ...options });

describe('fetchDocument', () => {
  it('reads a JSON document, from the address it checked, saying nothing of anyone', async () => {
    handler = json({ client_id: URL_.href }, { 'cache-control': 'max-age=600' });
    const lookups: string[] = [];
    const result = await fetchIt({ lookup: async (host) => (lookups.push(host), PUBLIC) });
    expect(result).toEqual({ ok: true, body: JSON.stringify({ client_id: URL_.href }), cacheControl: 'max-age=600' });
    // One resolution, and the connection goes to its answer: the name is not looked up again.
    expect(lookups).toEqual(['client.example']);
    expect(dialled).toEqual(['93.184.215.14']);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request.method).toBe('GET');
    expect(request.url).toBe('/oauth/client.json');
    expect(request.headers.host).toBe('client.example');
    expect(request.headers.accept).toBe('application/json');
    expect(request.headers['user-agent']).toBe('LexCraft-OAuth-CIMD/1');
    for (const absent of ['cookie', 'authorization', 'referer', 'origin', 'accept-encoding']) expect(request.headers[absent]).toBeUndefined();
  });

  it('accepts a JSON media type with a suffix or parameters', async () => {
    for (const type of ['application/json; charset=utf-8', 'application/cimd+json', 'APPLICATION/JSON']) {
      handler = json({ a: 1 }, { 'content-type': type });
      expect((await fetchIt()).ok, type).toBe(true);
    }
  });

  it('never connects when the name does not resolve to public addresses only', async () => {
    handler = json({});
    for (const records of [[{ address: '127.0.0.1', family: 4 }], [{ address: '93.184.215.14', family: 4 }, { address: '10.0.0.5', family: 4 }], [{ address: '::1', family: 6 }]]) {
      expect(await fetchIt({ lookup: async () => records })).toEqual({ ok: false, kind: 'refused', reason: 'not_public' });
    }
    expect(await fetchIt({ lookup: async () => [] })).toEqual({ ok: false, kind: 'unavailable', reason: 'unresolved' });
    expect(requests).toEqual([]);
  });

  it('follows no redirect, wherever it points', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      handler = (_req, res) => {
        res.writeHead(status, { location: `http://127.0.0.1:${port}/inside` });
        res.end();
      };
      expect(await fetchIt()).toEqual({ ok: false, kind: 'refused', reason: 'redirect' });
    }
    expect(requests.map((r) => r.url)).toEqual(Array(5).fill('/oauth/client.json'));
  });

  it('accepts only a 200: another answer is a refusal, a server’s failure may pass', async () => {
    const answer = (status: number): Handler => (_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end('{}');
    };
    for (const status of [201, 204, 206, 400, 401, 403, 404, 410]) {
      handler = answer(status);
      expect(await fetchIt(), String(status)).toEqual({ ok: false, kind: 'refused', reason: 'status' });
    }
    for (const status of [429, 500, 502, 503, 504]) {
      handler = answer(status);
      expect(await fetchIt(), String(status)).toEqual({ ok: false, kind: 'unavailable', reason: 'server_error' });
    }
  });

  it('refuses what does not say it is JSON, and what comes encoded', async () => {
    for (const type of ['text/html', 'text/plain', 'application/javascript', 'application/jsonp', 'application/x-json-stream', undefined]) {
      handler = (_req, res) => {
        res.writeHead(200, type ? { 'content-type': type } : {});
        res.end('{}');
      };
      expect(await fetchIt(), String(type)).toEqual({ ok: false, kind: 'refused', reason: 'content_type' });
    }
    handler = json({}, { 'content-encoding': 'gzip' });
    expect(await fetchIt()).toEqual({ ok: false, kind: 'refused', reason: 'encoding' });
  });

  it('reads 5 kB and no more, whether the size is announced or not', async () => {
    const exactly = 'x'.repeat(MAX_DOCUMENT_BYTES - 2);
    handler = json(`"${exactly}"`);
    expect((await fetchIt()).ok).toBe(true);
    handler = json(`"${exactly}x"`);
    expect(await fetchIt()).toEqual({ ok: false, kind: 'refused', reason: 'too_large' });

    // Unannounced and endless: the connection is dropped once the limit is passed.
    let sent = 0;
    let closedAfter = -1;
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const timer = setInterval(() => {
        sent += 1024;
        res.write('y'.repeat(1024));
      }, 5);
      res.on('close', () => {
        clearInterval(timer);
        closedAfter = sent;
      });
    };
    expect(await fetchIt()).toEqual({ ok: false, kind: 'refused', reason: 'too_large' });
    await new Promise((r) => setTimeout(r, 100));
    expect(closedAfter).toBeGreaterThan(0);
    expect(closedAfter).toBeLessThan(64 * 1024);
  });

  it('gives up at the deadline: a server that never answers, one that answers a byte at a time, a resolver that hangs', async () => {
    handler = () => undefined;
    const started = Date.now();
    expect(await fetchIt({ deadlineMs: 300 })).toEqual({ ok: false, kind: 'unavailable', reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(1500);

    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const timer = setInterval(() => res.write(' '), 50);
      res.on('close', () => clearInterval(timer));
    };
    expect(await fetchIt({ deadlineMs: 300 })).toEqual({ ok: false, kind: 'unavailable', reason: 'timeout' });

    expect(await fetchIt({ deadlineMs: 200, lookup: () => new Promise(() => undefined) })).toEqual({ ok: false, kind: 'unavailable', reason: 'timeout' });
  });

  it('a connection that fails is a failure that may pass', async () => {
    handler = (req) => req.socket.destroy();
    expect(await fetchIt()).toEqual({ ok: false, kind: 'unavailable', reason: 'network' });
  });

  it('refuses text that is not UTF-8', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(Buffer.from([0x22, 0xff, 0xfe, 0x22]));
    };
    expect(await fetchIt()).toEqual({ ok: false, kind: 'refused', reason: 'not_text' });
  });

  it('tells the look-up of its deadline, so that one that can stop does', async () => {
    handler = json({});
    let seen: AbortSignal | undefined;
    await fetchIt({ lookup: async (_host, signal) => ((seen = signal), PUBLIC) });
    expect(seen).toBeInstanceOf(AbortSignal);
    let aborted = false;
    const result = await fetchIt({
      deadlineMs: 150,
      lookup: (_host, signal) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => ((aborted = true), reject(new Error('cancelled'))))),
    });
    expect(result).toEqual({ ok: false, kind: 'unavailable', reason: 'timeout' });
    expect(aborted).toBe(true);
  });

  it('never throws: a look-up that answers nonsense, a request that cannot be made', async () => {
    handler = json({});
    for (const records of [null, 'client.example', [null], [{}], [{ address: 7, family: 4 }]]) {
      const result = await fetchIt({ lookup: async () => records as never });
      expect(result.ok).toBe(false);
    }
    const broken: RequestFn = () => {
      throw new Error('cannot be made');
    };
    expect(await fetchIt({ request: broken })).toEqual({ ok: false, kind: 'unavailable', reason: 'network' });
    expect(requests).toEqual([]);
  });

  it('does not fetch at all in a process told not to verify certificates', async () => {
    handler = json({});
    // The environment is handed to the fetch, never set on this process: nothing here turns verification off.
    const told = { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' };
    expect(await fetchIt({ env: told })).toEqual({ ok: false, kind: 'unavailable', reason: 'tls_off' });
    expect(requests).toEqual([]);
    expect((await fetchIt({ env: { ...process.env } })).ok).toBe(true);
  });
});

describe('pinnedGet', () => {
  it('goes to the address it is given, not to what the name would resolve to', async () => {
    handler = json({ pinned: true });
    // `client.example` resolves to nothing; with the address pinned to this machine the request arrives.
    const overHttp: RequestFn = (options, callback) => http.request({ ...options, protocol: 'http:', port }, callback);
    const result = await pinnedGet(URL_, [{ address: '127.0.0.1', family: 4 }], { request: overHttp, signal: AbortSignal.timeout(1500), maxBytes: MAX_DOCUMENT_BYTES });
    expect(result).toMatchObject({ ok: true, body: '{"pinned":true}' });
    // The name is still what the server is asked for (here with the test server's port; 443 in use, unwritten).
    expect(requests[0].headers.host).toBe(`client.example:${port}`);
  });

  it('tries the next checked address when the first does not answer', async () => {
    handler = json({ reached: true });
    const overHttp: RequestFn = (options, callback) => http.request({ ...options, protocol: 'http:', port }, callback);
    // Nothing listens on the IPv6 loopback at this port (the test server is on 127.0.0.1 only).
    const addresses = [{ address: '::1', family: 6 as const }, { address: '127.0.0.1', family: 4 as const }];
    const result = await pinnedGet(URL_, addresses, { request: overHttp, signal: AbortSignal.timeout(3000), maxBytes: MAX_DOCUMENT_BYTES });
    expect(result).toMatchObject({ ok: true, body: '{"reached":true}' });
  });
});
