import express from 'express';
import http from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { request, app, prisma, createTestUser, type TestUser } from '../../helpers';
import { prisma as serverPrisma } from '../../../src/lib/prisma';
import { readOAuthConfig, type OAuthConfig } from '../../../src/oauth/config';
import type { FetchOutcome } from '../../../src/oauth/cimd/fetch';
import {
  CACHE_CEILING_MS,
  CACHE_FLOOR_MS,
  FETCHES_PER_HOST_PER_MINUTE,
  FETCHES_PER_MINUTE,
  FETCHES_PER_ADDRESS_PER_MINUTE,
  RETRY_AFTER_FAILURE_MS,
  cacheLifetimeMs,
  type CimdDeps,
} from '../../../src/oauth/cimd/resolver';
import { sweepOAuth } from '../../../src/oauth/sweep';
import { createOAuthRouter } from '../../../src/routes/oauth';
import { ISSUER, RESOURCE, introspect, pkcePair } from '../oauthHelpers';

// CIMD clients beside registered ones (spec 2026-12-05-mcp-2026-07-28-design, §5). The fetch is scripted: nothing
// here reaches the network. The router under test has the switch on; the suite's own app has it off, as a
// deployment has until it is turned on.
const CLIENT_ID = 'https://client.example/oauth/client.json';
const REDIRECT = 'http://127.0.0.1:3000/callback';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const DOCUMENT = { client_id: CLIENT_ID, client_name: 'Example Client', redirect_uris: [REDIRECT] };

let alice: TestUser;
let fetched: string[];
let answer: (url: URL) => FetchOutcome | Promise<FetchOutcome>;
let now: number;
type Served = ReturnType<typeof express>;
let server: Served;
let swept: number;

const document = (body: unknown, cacheControl?: string): FetchOutcome => ({ ok: true, body: JSON.stringify(body), cacheControl });
/** A document for any identifier: what a host that publishes many clients would serve. */
const documentFor = (url: URL) => document({ ...DOCUMENT, client_id: url.href });

/** The router with the switch on, behind one proxy hop: `X-Forwarded-For` says which address a request comes from. */
function serve(config: Partial<OAuthConfig> = {}, deps: CimdDeps = {}): Served {
  const router = createOAuthRouter(
    // Any public host: the list (D2, (b)) has tests of its own, below.
    { ...readOAuthConfig(process.env), cimdEnabled: true, cimdHosts: 'any', ...config },
    { cimd: { now: () => now, fetch: async (url) => (fetched.push(url.href), answer(url)), sweep: async () => void (swept += 1), ...deps } },
  );
  const served = express();
  served.set('trust proxy', 1);
  return served.use(router);
}

beforeEach(async () => {
  alice = await createTestUser('alice');
  fetched = [];
  swept = 0;
  now = Date.parse('2026-12-05T10:00:00Z');
  answer = () => document(DOCUMENT);
  server = serve();
});
/**
 * The app's server, one per app, listening before supertest gets it. On 127.0.0.1, the address supertest dials, as the
 * suite's own (`helpers.ts`): on macOS a wildcard listen, supertest's own, can be given a port another local process
 * holds there, and that process answers the request in its place.
 */
let listening = new Map<Served, http.Server>();
async function at(served: Served | typeof app): Promise<http.Server> {
  if (served instanceof http.Server) return served;
  let own = listening.get(served);
  if (!own) {
    own = served.listen(0, '127.0.0.1');
    listening.set(served, own);
  }
  if (!own.listening) await once(own, 'listening');
  return own;
}
afterEach(async () => {
  const servers = [...listening.values()];
  listening = new Map();
  await Promise.all(servers.map((own) => new Promise((closed) => own.close(closed))));
});

async function authorize(overrides: Record<string, string | undefined> = {}, options: { on?: Served | typeof app; from?: string; method?: 'GET' | 'POST'; path?: string } = {}) {
  const { verifier, challenge } = pkcePair();
  const query: Record<string, string | undefined> = {
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'dossier:read dossier:write',
    state: 'state-1',
    resource: RESOURCE,
    ...overrides,
  };
  const sent = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined)) as Record<string, string>;
  const path = options.path ?? '/oauth/authorize';
  const on = await at(options.on ?? server);
  const call = options.method === 'POST' ? request(on).post(path).type('form').send(sent) : request(on).get(path).query(sent);
  if (options.from) call.set('X-Forwarded-For', options.from);
  return { response: await call, verifier };
}
const requestId = (location: string) => new URL(location).searchParams.get('request')!;
const auth = () => ({ Authorization: `Bearer ${alice.token}` });
const token = async (form: Record<string, string>, on: Served = server) => request(await at(on)).post('/oauth/token').type('form').send(form);
const shownRequest = (id: string) => request(app).get(`/api/oauth/requests/${id}`).set(auth());
const decide = (id: string) => request(app).post(`/api/oauth/requests/${id}/decision`).set(auth()).send({ approve: true });

/** The whole sign-in of a CIMD client, to its tokens. */
async function signIn() {
  const { response, verifier } = await authorize();
  expect(response.status).toBe(302);
  const id = requestId(response.headers.location);
  const shown = await shownRequest(id);
  const decision = await decide(id);
  const redirect = new URL(decision.body.redirectTo);
  const tokens = await token({ grant_type: 'authorization_code', client_id: CLIENT_ID, code: redirect.searchParams.get('code')!, code_verifier: verifier, redirect_uri: REDIRECT, resource: RESOURCE });
  return { shown, redirect, tokens };
}

describe('a client known by the address of its metadata document', () => {
  it('signs in without registering: the document is read once, and the client is a client like any other', async () => {
    const { shown, redirect, tokens } = await signIn();
    expect(fetched).toEqual([CLIENT_ID]);
    // The consent page is told the name the document gave and the host that publishes it.
    expect(shown.body.client).toMatchObject({ name: 'Example Client', idHost: 'client.example', redirectHost: '127.0.0.1', loopbackRedirect: true, kind: 'mcp', registeredAutomatically: true });
    expect(`${redirect.origin}${redirect.pathname}`).toBe(REDIRECT);
    expect(redirect.searchParams.get('iss')).toBe(ISSUER);
    expect(redirect.searchParams.get('state')).toBe('state-1');
    expect(tokens.status).toBe(200);
    expect(tokens.body.refresh_token).toBeTruthy();
    // To the MCP server the token's client is the address.
    expect((await introspect(tokens.body.access_token)).body).toMatchObject({ active: true, client_id: CLIENT_ID });
    const row = await prisma.oAuthClient.findUniqueOrThrow({ where: { id: CLIENT_ID } });
    expect(row).toMatchObject({ clientName: 'Example Client', redirectUris: [REDIRECT] });
    expect(row.metadata).toEqual({ ...DOCUMENT, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
    // «App collegate» names the host too.
    const grants = await request(app).get('/api/oauth/grants').set(auth());
    expect(grants.body).toEqual([expect.objectContaining({ clientName: 'Example Client', idHost: 'client.example', kind: 'mcp' })]);
  });

  it('works as a POST too, the request in the body', async () => {
    const { response } = await authorize({}, { method: 'POST' });
    expect(response.status).toBe(302);
    expect(requestId(response.headers.location)).toBeTruthy();
    expect(fetched).toEqual([CLIENT_ID]);
  });

  it('only /oauth/authorize ever fetches: the token and revocation endpoints read the stored client', async () => {
    const { tokens } = await signIn();
    fetched = [];
    answer = () => ({ ok: false, kind: 'unavailable', reason: 'network' });
    // The client's host is gone: a refresh still works, and nothing is fetched for it.
    const refreshed = await token({ grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: tokens.body.refresh_token, resource: RESOURCE });
    expect(refreshed.status).toBe(200);
    const revoked = await request(await at(server)).post('/oauth/revoke').type('form').send({ client_id: CLIENT_ID, token: refreshed.body.refresh_token });
    expect(revoked.status).toBe(200);
    // An address nobody ever signed in with is simply an unknown client there.
    const unknown = await token({ grant_type: 'refresh_token', client_id: 'https://other.example/c.json', refresh_token: 'x', resource: RESOURCE });
    expect(unknown.status).toBeGreaterThanOrEqual(400);
    expect(unknown.body.error).toBe('invalid_client');
    expect(fetched).toEqual([]);
  });

  // The SDK's handler has a router of its own, which takes `//` for `/`: a path such as `/oauth/authorize///` reached
  // it while this server's steps judged the path differently, and skipped the reading (second attack review).
  describe('nothing under the endpoint reaches the handlers', () => {
    const UNDER = ['/oauth/authorize///', '/oauth/authorize////', '/oauth/authorize/extra/path', '/oauth/authorize//x'];

    // A dot segment written percent-encoded: the test client resolves it before sending (WHATWG URL), so it goes out
    // as the bare socket would send it.
    it('a percent-encoded dot segment, sent as written', async () => {
      const { port } = (await at(server)).address() as AddressInfo;
      const query = `client_id=${encodeURIComponent(CLIENT_ID)}&response_type=code`;
      for (const method of ['GET', 'POST']) {
        const status = await new Promise<number | undefined>((resolve, reject) => {
          const sent = http.request({ host: '127.0.0.1', port, method, path: `/oauth/authorize/%2e%2e/authorize?${query}`, agent: false }, (res) => {
            res.resume();
            resolve(res.statusCode);
          });
          sent.on('error', reject);
          sent.end();
        });
        expect(status, method).toBe(404);
      }
      expect(fetched).toEqual([]);
    });

    it('for a client never read: no fetch, no row', async () => {
      for (const path of UNDER) {
        for (const method of ['GET', 'POST'] as const) {
          const { response } = await authorize({}, { path, method });
          expect(response.status, `${method} ${path}`).toBe(404);
          expect(response.headers.location).toBeUndefined();
        }
      }
      expect(fetched).toEqual([]);
      expect(await prisma.oAuthClient.count()).toBe(0);
    });

    it('for a client stored earlier: not with the switch off, not when its document is gone or a day old', async () => {
      expect((await authorize()).response.status).toBe(302);
      const off = serve({ cimdEnabled: false });
      for (const path of UNDER) expect((await authorize({}, { on: off, path })).response.status, path).toBe(404);
      // The document withdrawn, then the host down a day later: the endpoint says so, and no path says otherwise.
      now += CACHE_FLOOR_MS + 1;
      answer = () => ({ ok: false, kind: 'refused', reason: 'status' });
      expect((await authorize()).response.status).toBe(400);
      now += CACHE_CEILING_MS + 60_000;
      answer = () => ({ ok: false, kind: 'unavailable', reason: 'network' });
      expect((await authorize()).response.status).toBe(503);
      for (const path of UNDER) expect((await authorize({}, { path })).response.status, path).toBe(404);
      expect(await prisma.oAuthAuthorizationRequest.count()).toBe(1);
    });

    it('for a registered client too; the endpoint itself, with or without a final slash, is served', async () => {
      const registered = await request(await at(server)).post('/oauth/register').send({ client_name: 'Registered', redirect_uris: [REDIRECT] });
      const client_id = registered.body.client_id as string;
      for (const path of UNDER) expect((await authorize({ client_id }, { path })).response.status, path).toBe(404);
      for (const path of ['/oauth/authorize', '/oauth/authorize/']) expect((await authorize({ client_id }, { path })).response.status, path).toBe(302);
    });
  });

  it('keeps a document for the time it says, between five minutes and a day, then reads it again', async () => {
    answer = () => document(DOCUMENT, 'max-age=1800');
    await authorize();
    now += 29 * 60_000;
    await authorize();
    expect(fetched).toHaveLength(1);
    now += 60_000;
    await authorize();
    expect(fetched).toHaveLength(2);
  });

  it('reads Cache-Control as a list of directives, and nothing else as max-age', () => {
    expect(cacheLifetimeMs(undefined)).toBe(CACHE_FLOOR_MS);
    expect(cacheLifetimeMs('max-age=1')).toBe(CACHE_FLOOR_MS);
    expect(cacheLifetimeMs('no-store, max-age=86400')).toBe(CACHE_FLOOR_MS);
    expect(cacheLifetimeMs('max-age=86400, NO-CACHE')).toBe(CACHE_FLOOR_MS);
    expect(cacheLifetimeMs('public, max-age=600')).toBe(600_000);
    expect(cacheLifetimeMs('Public, MAX-AGE = 600')).toBe(600_000);
    expect(cacheLifetimeMs('max-age="600"')).toBe(600_000);
    expect(cacheLifetimeMs('max-age=31536000')).toBe(CACHE_CEILING_MS);
    expect(cacheLifetimeMs('max-age=99999999999999999999')).toBe(CACHE_CEILING_MS);
    // Not a number, or not the directive: the floor.
    for (const other of ['max-age=-5', 'max-age=600.5', 'max-age=', 'max-age', 'x-max-age=86400', 's-maxage=86400', 'foo="max-age=86400"', 'foo="a, max-age=86400"']) {
      expect(cacheLifetimeMs(other), other).toBe(CACHE_FLOOR_MS);
    }
  });

  it('remembers so many documents at once, and reads again the one it forgot', async () => {
    const small = serve({}, { maxRemembered: 2 });
    answer = documentFor;
    const ids = ['a', 'b', 'c'].map((name) => `https://${name}.example/c.json`);
    for (const client_id of ids) expect((await authorize({ client_id }, { on: small })).response.status).toBe(302);
    fetched = [];
    // A minute on: one address may cause three fetches a minute for identifiers not known here, and the forgotten one is.
    now += 60_001;
    // The last two are fresh; the first was forgotten to make room, and is read again.
    for (const client_id of [ids[1], ids[2], ids[0]]) expect((await authorize({ client_id }, { on: small })).response.status).toBe(302);
    expect(fetched).toEqual([ids[0]]);
  });

  it('follows the document when it changes: the next reading decides which redirects are the client’s', async () => {
    const before = await authorize();
    const pending = requestId(before.response.headers.location);
    now += CACHE_FLOOR_MS;
    answer = () => document({ ...DOCUMENT, client_name: 'Renamed', redirect_uris: ['http://127.0.0.1:4000/other'] });
    const old = await authorize();
    expect(old.response.status).toBe(400);
    expect(old.response.headers.location).toBeUndefined();
    const moved = await authorize({ redirect_uri: 'http://127.0.0.1:4000/other' });
    expect(moved.response.status).toBe(302);
    expect((await prisma.oAuthClient.findUniqueOrThrow({ where: { id: CLIENT_ID } })).clientName).toBe('Renamed');
    // A request stored under the old document goes back to an address that is no longer the client's: it can
    // neither be shown nor approved, and no code is ever sent there.
    expect((await shownRequest(pending)).status).toBe(410);
    const decision = await decide(pending);
    expect(decision.status).toBe(410);
    expect(decision.body.redirectTo).toBeUndefined();
    expect(await prisma.oAuthAuthorizationCode.count()).toBe(0);
  });

  it('reads the document again when the sweep has removed a client that never obtained a grant', async () => {
    await authorize();
    // The request was abandoned and has expired: a client with a consent page open would not be swept.
    await prisma.oAuthAuthorizationRequest.deleteMany({});
    await prisma.oAuthClient.updateMany({ data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) } });
    await sweepOAuth();
    expect(await prisma.oAuthClient.count()).toBe(0);
    const again = await authorize();
    expect(again.response.status).toBe(302);
    expect(fetched).toHaveLength(2);
  });

  it('may not ask for the desktop app’s resource, whatever its document says', async () => {
    answer = () => document({ ...DOCUMENT, software_id: 'it.lexcraft.app' });
    const { response } = await authorize({ resource: `${ISSUER}/sources`, scope: 'sources:read' });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.location);
    expect(`${location.origin}${location.pathname}`).toBe(REDIRECT);
    expect(location.searchParams.get('error')).toBe('invalid_target');
    expect((await prisma.oAuthClient.findUniqueOrThrow({ where: { id: CLIENT_ID } })).metadata).not.toHaveProperty('software_id');
  });
});

describe('what the consent page is told', () => {
  it('whether this very request goes back to this computer, not what the client’s list holds', async () => {
    answer = () => document({ ...DOCUMENT, redirect_uris: [REDIRECT, CALLBACK] });
    const local = await authorize();
    const remote = await authorize({ redirect_uri: CALLBACK });
    expect((await shownRequest(requestId(local.response.headers.location))).body.client).toMatchObject({ redirectHost: '127.0.0.1', loopbackRedirect: true, idHost: 'client.example' });
    expect((await shownRequest(requestId(remote.response.headers.location))).body.client).toMatchObject({ redirectHost: 'claude.ai', loopbackRedirect: false, idHost: 'client.example' });
  });

  it('a registered client has no document’s host', async () => {
    const registered = await request(await at(server)).post('/oauth/register').send({ client_name: 'Registered', redirect_uris: [CALLBACK] });
    const { response } = await authorize({ client_id: registered.body.client_id, redirect_uri: CALLBACK });
    expect((await shownRequest(requestId(response.headers.location))).body.client).toMatchObject({ name: 'Registered', idHost: null, loopbackRedirect: false, redirectHost: 'claude.ai' });
    expect(fetched).toEqual([]);
  });
});

describe('a request that ends before any redirect', () => {
  const ended = async (overrides: Record<string, string | undefined>, status: number, error: string, on: Served = server) => {
    const { response } = await authorize(overrides, { on });
    expect(response.status).toBe(status);
    expect(response.headers.location).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.error).toBe(error);
    expect(await prisma.oAuthAuthorizationRequest.count()).toBe(0);
    return response;
  };

  it('an identifier that is not an acceptable address is refused, and nothing is fetched', async () => {
    for (const client_id of ['https://127.0.0.1/c.json', 'https://169.254.169.254/latest/meta-data', 'https://localhost/c.json', 'https://client.example:8443/c.json', 'https://client.example/c.json?x=1', 'https://client.example/', 'https://user@client.example/c', 'https://CLIENT.example/c']) {
      await ended({ client_id }, 400, 'invalid_client');
    }
    expect(fetched).toEqual([]);
    expect(await prisma.oAuthClient.count()).toBe(0);
  });

  it('an identifier on one of this server’s own hosts is refused: it would fetch itself, and could pass for it', async () => {
    const own = serve({ issuer: 'https://lexcraft.example', resource: 'https://mcp.lexcraft.example/mcp', consentUrl: 'https://app.lexcraft.example/connect' });
    for (const client_id of ['https://lexcraft.example/oauth/c.json', 'https://mcp.lexcraft.example/c.json', 'https://app.lexcraft.example/c.json']) {
      const response = await ended({ client_id, resource: 'https://mcp.lexcraft.example/mcp' }, 400, 'invalid_client', own);
      expect(response.body.error_description).toMatch(/\(own_host\)/);
    }
    expect(fetched).toEqual([]);
  });

  it('a document that is refused: 400, said without the reason of a fetch, and nothing stored', async () => {
    const refusals: [FetchOutcome, RegExp][] = [
      [{ ok: false, kind: 'refused', reason: 'redirect' }, /could not be accepted/],
      [{ ok: false, kind: 'refused', reason: 'too_large' }, /could not be accepted/],
      [{ ok: false, kind: 'refused', reason: 'content_type' }, /could not be accepted/],
      [document({ ...DOCUMENT, client_id: 'https://other.example/c.json' }), /client_id_mismatch/],
      [document({ ...DOCUMENT, redirect_uris: ['https://evil.example/callback'] }), /redirect_uris/],
      [document({ ...DOCUMENT, client_secret: 's' }), /client_secret/],
      [document({ ...DOCUMENT, token_endpoint_auth_method: 'private_key_jwt' }), /auth_method/],
      [{ ok: true, body: 'not json', cacheControl: undefined }, /not_json/],
    ];
    for (const [outcome, words] of refusals) {
      answer = () => outcome;
      // Apart in time: the same identifier is not read again at once after a failure.
      now += RETRY_AFTER_FAILURE_MS + 1000;
      const response = await ended({}, 400, 'invalid_client');
      expect(response.body.error_description).toMatch(words);
      expect(response.body.error_description).not.toMatch(/redirect\b|too_large|content_type/);
    }
    expect(await prisma.oAuthClient.count()).toBe(0);
    // A refusal is not kept as an answer: each of these read the document again.
    expect(fetched).toHaveLength(refusals.length);
  });

  it('a document that cannot be read now: 503, try later', async () => {
    for (const reason of ['timeout', 'network', 'unresolved', 'server_error'] as const) {
      answer = () => ({ ok: false, kind: 'unavailable', reason });
      now += RETRY_AFTER_FAILURE_MS + 1000;
      const response = await ended({}, 503, 'temporarily_unavailable');
      expect(response.headers['retry-after']).toBe('60');
    }
    expect(fetched).toHaveLength(4);
  });

  it('a name that resolves inside is answered as a name that does not resolve: the answer says nothing of our network', async () => {
    const answers = [];
    for (const outcome of [{ ok: false, kind: 'refused', reason: 'not_public' }, { ok: false, kind: 'unavailable', reason: 'unresolved' }] as FetchOutcome[]) {
      answer = () => outcome;
      now += RETRY_AFTER_FAILURE_MS + 1000;
      const response = await ended({}, 503, 'temporarily_unavailable');
      answers.push({ status: response.status, body: response.body, retry: response.headers['retry-after'] });
    }
    expect(answers[0]).toEqual(answers[1]);
  });

  it('a redirect that is not the document’s is never followed', async () => {
    const { response } = await authorize({ redirect_uri: 'http://127.0.0.1:3000/elsewhere' });
    expect(response.status).toBe(400);
    expect(response.headers.location).toBeUndefined();
  });

  it('a fetch that throws is an error page, never a redirect; the next request tries again', async () => {
    const lines: string[] = [];
    const error = vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => void lines.push(parts.join(' ')));
    try {
      answer = () => {
        throw new Error('unexpected: secret-detail');
      };
      await ended({}, 500, 'server_error');
      // The kind of failure is logged, with the host; never its words.
      expect(lines).toEqual(['[oauth] CIMD failed host=client.example Error']);
    } finally {
      error.mockRestore();
    }
    // A failure like any other: the same identifier is not fetched again at once.
    expect((await authorize()).response.status).toBe(503);
    expect(fetched).toHaveLength(1);
    now += RETRY_AFTER_FAILURE_MS;
    answer = () => document(DOCUMENT);
    expect((await authorize()).response.status).toBe(302);
    expect(fetched).toHaveLength(2);
  });

  it('a document that cannot be stored is «try later», logged by kind, and not fetched again at once', async () => {
    const lines: string[] = [];
    const error = vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => void lines.push(parts.join(' ')));
    const write = vi.spyOn(serverPrisma.oAuthClient, 'upsert').mockRejectedValueOnce(new Error('cannot store: secret-detail') as never);
    try {
      await ended({}, 503, 'temporarily_unavailable');
      expect(lines).toEqual(['[oauth] CIMD not stored host=client.example Error']);
      expect((await authorize()).response.status).toBe(503);
      expect(fetched).toHaveLength(1);
    } finally {
      write.mockRestore();
      error.mockRestore();
    }
    now += RETRY_AFTER_FAILURE_MS;
    expect((await authorize()).response.status).toBe(302);
  });
});

describe('the limits on fetching', () => {
  const failing = () => (answer = () => ({ ok: false, kind: 'refused', reason: 'status' }));

  it('one fetch for requests that arrive together', async () => {
    answer = async () => {
      await new Promise((r) => setTimeout(r, 50));
      return document(DOCUMENT);
    };
    const together = await Promise.all([authorize(), authorize(), authorize()]);
    expect(together.map(({ response }) => response.status)).toEqual([302, 302, 302]);
    expect(fetched).toHaveLength(1);
  });

  it('after a failure the same identifier is not fetched again for half a minute', async () => {
    failing();
    expect((await authorize()).response.status).toBe(400);
    const again = await authorize();
    expect(again.response.status).toBe(503);
    expect(again.response.headers.location).toBeUndefined();
    now += RETRY_AFTER_FAILURE_MS - 1;
    expect((await authorize()).response.status).toBe(503);
    expect(fetched).toHaveLength(1);
    now += 1;
    answer = () => document(DOCUMENT);
    expect((await authorize()).response.status).toBe(302);
    expect(fetched).toHaveLength(2);
  });

  it('at most six a minute towards one host, whatever the path and whoever asks; then «try later» with no fetch', async () => {
    failing();
    for (let i = 0; i < FETCHES_PER_HOST_PER_MINUTE; i++) expect((await authorize({ client_id: `https://client.example/c${i}.json` }, { from: `198.51.100.${i}` })).response.status).toBe(400);
    const lines: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => void lines.push(parts.join(' ')));
    try {
      const over = await authorize({ client_id: 'https://client.example/one-more.json' }, { from: '198.51.100.50' });
      expect(over.response.status).toBe(503);
      expect(lines).toEqual(['[oauth] CIMD unavailable host=client.example reason=ceiling']);
    } finally {
      warn.mockRestore();
    }
    expect(fetched).toHaveLength(FETCHES_PER_HOST_PER_MINUTE);
    // Another host is not held back by this one, and a minute later this one may be asked again.
    expect((await authorize({ client_id: 'https://other.example/c.json' }, { from: '198.51.100.51' })).response.status).toBe(400);
    now += 60_001;
    expect((await authorize({ client_id: 'https://client.example/one-more.json' }, { from: '198.51.100.50' })).response.status).toBe(400);
  });

  it('at most thirty a minute in all', async () => {
    failing();
    for (let i = 0; i < FETCHES_PER_MINUTE; i++) await authorize({ client_id: `https://host${i}.example/c.json` }, { from: `198.51.100.${i}` });
    expect(fetched).toHaveLength(FETCHES_PER_MINUTE);
    const over = await authorize({ client_id: 'https://another.example/c.json' }, { from: '198.51.100.99' });
    expect(over.response.status).toBe(503);
    expect(fetched).toHaveLength(FETCHES_PER_MINUTE);
  });

  it('one caller may cause three fetches a minute, on any hosts', async () => {
    failing();
    const from = '203.0.113.9';
    for (let i = 0; i < FETCHES_PER_ADDRESS_PER_MINUTE; i++) expect((await authorize({ client_id: `https://junk${i}.example/c.json` }, { from })).response.status).toBe(400);
    expect((await authorize({ client_id: 'https://junk9.example/c.json' }, { from })).response.status).toBe(503);
    expect(fetched).toHaveLength(FETCHES_PER_ADDRESS_PER_MINUTE);
    // Another address is not held back by it.
    expect((await authorize({ client_id: 'https://junk9.example/c.json' }, { from: '203.0.113.10' })).response.status).toBe(400);
    now += 60_001;
    expect((await authorize({ client_id: 'https://junk8.example/c.json' }, { from })).response.status).toBe(400);
  });

  it('an identifier accepted once is no pass: its fetches are counted against the caller like any other', async () => {
    // One caller has documents of its own accepted, then lets them fail: each re-reading is still its own.
    const from = '203.0.113.20';
    answer = documentFor;
    const own = [0, 1, 2, 3, 4].map((i) => `https://own${i}.example/c.json`);
    for (const client_id of own.slice(0, 3)) expect((await authorize({ client_id }, { from })).response.status).toBe(302);
    now += 60_001;
    for (const client_id of own.slice(3)) expect((await authorize({ client_id }, { from })).response.status).toBe(302);
    now += CACHE_FLOOR_MS + 1;
    answer = () => ({ ok: false, kind: 'unavailable', reason: 'server_error' });
    fetched = [];
    for (const client_id of own) await authorize({ client_id }, { from });
    expect(fetched).toHaveLength(FETCHES_PER_ADDRESS_PER_MINUTE);
  });

  it('counts a caller as the route’s limit does: the addresses of one IPv6 network are one caller', async () => {
    failing();
    for (let i = 0; i < 6; i++) await authorize({ client_id: `https://junk${i}.example/c.json` }, { from: `2001:db8:1:1::${i + 1}` });
    expect(fetched).toHaveLength(FETCHES_PER_ADDRESS_PER_MINUTE);
    // Another network is another caller.
    expect((await authorize({ client_id: 'https://junk7.example/c.json' }, { from: '2001:db8:2:1::1' })).response.status).toBe(400);
  });
});

describe('a client known here keeps signing in while its document cannot be read', () => {
  /** The client signs in once, then its document stops being fresh. */
  async function known() {
    expect((await authorize()).response.status).toBe(302);
    now += CACHE_FLOOR_MS + 1;
    fetched = [];
  }

  it('while its host does not answer', async () => {
    await known();
    const lines: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => void lines.push(parts.join(' ')));
    try {
      answer = () => ({ ok: false, kind: 'unavailable', reason: 'network' });
      const { response } = await authorize();
      expect(response.status).toBe(302);
      expect(requestId(response.headers.location)).toBeTruthy();
      expect(lines).toEqual(['[oauth] CIMD stale host=client.example reason=fetch:network']);
      // And while the failure is too recent to try again.
      expect((await authorize()).response.status).toBe(302);
      expect(fetched).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('while someone spends the fetches towards its host, or all of them', async () => {
    await known();
    answer = () => ({ ok: false, kind: 'refused', reason: 'status' });
    for (let i = 0; i < FETCHES_PER_HOST_PER_MINUTE; i++) await authorize({ client_id: `https://client.example/junk${i}` }, { from: `198.51.100.${i}` });
    // A client never seen here is held back; the known one is not, and costs no fetch.
    expect((await authorize({ client_id: 'https://client.example/new.json' }, { from: '198.51.100.60' })).response.status).toBe(503);
    fetched = [];
    expect((await authorize()).response.status).toBe(302);
    expect(fetched).toEqual([]);
    for (let i = 0; i < FETCHES_PER_MINUTE; i++) await authorize({ client_id: `https://host${i}.example/junk` }, { from: `198.51.100.${100 + i}` });
    expect((await authorize()).response.status).toBe(302);
  });

  it('for a day from its last good reading, and no longer', async () => {
    await known();
    answer = () => ({ ok: false, kind: 'unavailable', reason: 'timeout' });
    now += CACHE_CEILING_MS - CACHE_FLOOR_MS - 2;
    expect((await authorize()).response.status).toBe(302);
    now += RETRY_AFTER_FAILURE_MS + 1;
    expect((await authorize()).response.status).toBe(503);
  });

  it('not once its document was read and refused: what turned unacceptable is forgotten', async () => {
    await known();
    answer = () => document({ ...DOCUMENT, redirect_uris: ['https://evil.example/callback'] });
    expect((await authorize()).response.status).toBe(400);
    now += RETRY_AFTER_FAILURE_MS + 1;
    answer = () => ({ ok: false, kind: 'unavailable', reason: 'network' });
    expect((await authorize()).response.status).toBe(503);
  });

  it('not when its row is gone', async () => {
    await known();
    await prisma.oAuthClient.deleteMany({});
    answer = () => ({ ok: false, kind: 'unavailable', reason: 'network' });
    expect((await authorize()).response.status).toBe(503);
  });

  it('across a restart, and when the process no longer remembers it: the row says when it was last read well', async () => {
    await known();
    answer = () => ({ ok: false, kind: 'unavailable', reason: 'network' });
    // A process that has just started remembers nothing.
    const restarted = serve();
    expect((await authorize({}, { on: restarted })).response.status).toBe(302);
    // And one that read other documents since, more than it remembers.
    const forgetful = serve({}, { maxRemembered: 1 });
    expect((await authorize({}, { on: forgetful })).response.status).toBe(302);
  });

  it('a refusal holds across a restart too: the row no longer says it was read well', async () => {
    await known();
    answer = () => document({ ...DOCUMENT, client_secret: 's' });
    expect((await authorize()).response.status).toBe(400);
    expect((await prisma.oAuthClient.findUniqueOrThrow({ where: { id: CLIENT_ID } })).createdAt.getTime()).toBe(0);
    answer = () => ({ ok: false, kind: 'unavailable', reason: 'network' });
    expect((await authorize({}, { on: serve() })).response.status).toBe(503);
    // A good reading restores it.
    now += RETRY_AFTER_FAILURE_MS;
    answer = () => document(DOCUMENT);
    expect((await authorize()).response.status).toBe(302);
    expect((await prisma.oAuthClient.findUniqueOrThrow({ where: { id: CLIENT_ID } })).createdAt.getTime()).toBe(now);
  });
});

describe('housekeeping', () => {
  it('runs when a document is stored: registration is no longer the only route that brings it', async () => {
    await authorize();
    expect(swept).toBe(1);
    // Not for a document that is fresh, refused, or unreadable.
    await authorize();
    answer = () => ({ ok: false, kind: 'refused', reason: 'status' });
    await authorize({ client_id: 'https://other.example/c.json' });
    expect(swept).toBe(1);
  });

  it('never sweeps the row it is about to write: a client that comes back after an hour is read, and stays', async () => {
    // The real sweep, at every reading (in the server it runs at most every ten minutes).
    const sweeping = serve({}, { sweep: () => sweepOAuth(new Date(now)) });
    expect((await authorize({}, { on: sweeping })).response.status).toBe(302);
    // The request was abandoned and has expired; two hours on, the user starts again.
    await prisma.oAuthAuthorizationRequest.deleteMany({});
    now += 2 * 60 * 60 * 1000;
    const again = await authorize({}, { on: sweeping });
    expect(again.response.status).toBe(302);
    expect(requestId(again.response.headers.location)).toBeTruthy();
    expect((await prisma.oAuthClient.findUniqueOrThrow({ where: { id: CLIENT_ID } })).createdAt.getTime()).toBe(now);
  });

  it('a client with a consent page open is not swept from under it, however old', async () => {
    const days = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
    for (const id of ['3f0e1c2a-0000-4000-8000-00000000000a', '3f0e1c2a-0000-4000-8000-00000000000b', 'https://open.example/c.json']) {
      await prisma.oAuthClient.create({ data: { id, clientName: 'x', redirectUris: [REDIRECT], metadata: {}, createdAt: days(8) } });
    }
    for (const clientId of ['3f0e1c2a-0000-4000-8000-00000000000a', 'https://open.example/c.json']) {
      await prisma.oAuthAuthorizationRequest.create({ data: { clientId, redirectUri: REDIRECT, codeChallenge: 'c', scopes: [], resource: RESOURCE, expiresAt: new Date(Date.now() + 5 * 60_000) } });
    }
    await sweepOAuth();
    expect((await prisma.oAuthClient.findMany({ select: { id: true } })).map((client) => client.id).sort()).toEqual(['3f0e1c2a-0000-4000-8000-00000000000a', 'https://open.example/c.json']);
    expect(await prisma.oAuthAuthorizationRequest.count()).toBe(2);
  });

  it('a CIMD client with no grant and no request under way lives an hour', async () => {
    const hours = (n: number) => new Date(Date.now() - n * 60 * 60 * 1000);
    const row = (id: string, createdAt: Date) => prisma.oAuthClient.create({ data: { id, clientName: 'x', redirectUris: [REDIRECT], metadata: {}, createdAt } });
    await row('https://old.example/c.json', hours(2));
    await row('https://young.example/c.json', hours(0.5));
    await row('https://pending.example/c.json', hours(2));
    await row('https://expired.example/c.json', hours(2));
    await row('https://connected.example/c.json', hours(2));
    // A registered client keeps its seven days.
    await row('3f0e1c2a-0000-4000-8000-000000000001', hours(2));
    const pendingRequest = (clientId: string, expiresAt: Date) =>
      prisma.oAuthAuthorizationRequest.create({ data: { clientId, redirectUri: REDIRECT, codeChallenge: 'c', scopes: [], resource: RESOURCE, expiresAt } });
    await pendingRequest('https://pending.example/c.json', new Date(Date.now() + 5 * 60_000));
    await pendingRequest('https://expired.example/c.json', new Date(Date.now() - 60_000));
    await prisma.oAuthGrant.create({ data: { userId: alice.id, clientId: 'https://connected.example/c.json', scopes: [], resource: RESOURCE } });
    await sweepOAuth();
    const left = (await prisma.oAuthClient.findMany({ select: { id: true } })).map((client) => client.id).sort();
    expect(left).toEqual(['3f0e1c2a-0000-4000-8000-000000000001', 'https://connected.example/c.json', 'https://pending.example/c.json', 'https://young.example/c.json']);
  });
});

describe('the switch', () => {
  it('off, a client identified by an address does not exist, and nothing is fetched or announced', async () => {
    const off = serve({ cimdEnabled: false });
    const { response } = await authorize({}, { on: off });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe('invalid_client');
    expect(response.headers.location).toBeUndefined();
    expect(fetched).toEqual([]);
    expect((await request(await at(off)).get('/.well-known/oauth-authorization-server')).body.client_id_metadata_document_supported).toBe(false);
    // The suite's own app is a deployment with nothing set: off.
    expect((await authorize({}, { on: app })).response.status).toBe(400);
    expect((await request(app).get('/.well-known/oauth-authorization-server')).body.client_id_metadata_document_supported).toBe(false);
  });

  it('on, the metadata announces it, and registration still works beside it', async () => {
    const metadata = await request(await at(server)).get('/.well-known/oauth-authorization-server');
    expect(metadata.body.client_id_metadata_document_supported).toBe(true);
    expect(metadata.body.registration_endpoint).toBe(`${ISSUER}/oauth/register`);
    const registered = await request(await at(server)).post('/oauth/register').send({ client_name: 'Registered', redirect_uris: [REDIRECT] });
    expect(registered.status).toBe(201);
    // A registered client's identifier is never an address, whatever it asks for.
    expect(registered.body.client_id).not.toMatch(/^https:/);
    const asked = await request(await at(server)).post('/oauth/register').send({ client_id: CLIENT_ID, client_name: 'Asked', redirect_uris: [REDIRECT] });
    expect(asked.body.client_id).not.toMatch(/^https:/);
  });

  it('turned off after a sign-in: the connection keeps working, new sign-ins do not', async () => {
    const { tokens } = await signIn();
    const off = serve({ cimdEnabled: false });
    expect((await authorize({}, { on: off })).response.status).toBe(400);
    const refreshed = await token({ grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: tokens.body.refresh_token, resource: RESOURCE }, off);
    expect(refreshed.status).toBe(200);
  });
});

describe('what is logged', () => {
  it('the host and the reason’s code, never the address or the document', async () => {
    const lines: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => void lines.push(parts.join(' ')));
    try {
      answer = () => document({ ...DOCUMENT, client_secret: 'very-secret-value' });
      await authorize({ client_id: 'https://client.example/a/private/path.json' });
      expect(lines).toEqual(['[oauth] CIMD refused host=client.example reason=document:client_id_mismatch']);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('only the listed hosts (D2, (b))', () => {
  it('reads a listed host, and refuses any other before fetching', async () => {
    const listed = serve({ cimdHosts: ['client.example'] });
    expect((await authorize({}, { on: listed })).response.status).toBe(302);
    expect(fetched).toEqual([CLIENT_ID]);
    for (const client_id of ['https://other.example/oauth/client.json', 'https://sub.client.example/oauth/client.json']) {
      const { response } = await authorize({ client_id }, { on: listed });
      expect(response.status, client_id).toBe(400);
      expect(response.body.error).toBe('invalid_client');
      expect(response.headers.location).toBeUndefined();
    }
    expect(fetched).toEqual([CLIENT_ID]);
  });

  it('refuses a client stored earlier once its host is off the list', async () => {
    expect((await authorize()).response.status).toBe(302);
    const narrowed = serve({ cimdHosts: ['vscode.dev'] });
    expect((await authorize({}, { on: narrowed })).response.status).toBe(400);
  });

  it('defaults to Claude, VS Code and ChatGPT; `*` is any host', () => {
    expect(readOAuthConfig({}).cimdHosts).toEqual(['claude.ai', 'vscode.dev', 'insiders.vscode.dev', 'chatgpt.com']);
    expect(readOAuthConfig({ OAUTH_CIMD_HOSTS: ' * ' }).cimdHosts).toBe('any');
    expect(readOAuthConfig({ OAUTH_CIMD_HOSTS: ' ' }).cimdHosts).toEqual(readOAuthConfig({}).cimdHosts);
    expect(readOAuthConfig({ OAUTH_CIMD_HOSTS: 'Claude.AI, vscode.dev' }).cimdHosts).toEqual(['claude.ai', 'vscode.dev']);
  });
});
