import express from 'express';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { request, app, prisma, createTestUser, type TestUser } from '../../helpers';
import { readOAuthConfig } from '../../../src/oauth/config';
import type { FetchOutcome } from '../../../src/oauth/cimd/fetch';
import { CACHE_CEILING_MS, CACHE_FLOOR_MS, FETCHES_PER_HOST_PER_MINUTE, FETCHES_PER_MINUTE, cacheLifetimeMs } from '../../../src/oauth/cimd/resolver';
import { sweepOAuth } from '../../../src/oauth/sweep';
import { createOAuthRouter } from '../../../src/routes/oauth';
import { ISSUER, RESOURCE, introspect, pkcePair } from '../oauthHelpers';

// CIMD clients beside registered ones (spec 2026-12-05-mcp-2026-07-28-design, §5). The fetch is scripted: nothing
// here reaches the network. The router under test has the switch on; the suite's own app has it off, as a
// deployment has until it is turned on.
const CLIENT_ID = 'https://client.example/oauth/client.json';
const REDIRECT = 'http://127.0.0.1:3000/callback';
const DOCUMENT = { client_id: CLIENT_ID, client_name: 'Example Client', redirect_uris: [REDIRECT] };

let alice: TestUser;
let fetched: string[];
let answer: (url: URL) => FetchOutcome | Promise<FetchOutcome>;
let now: number;
let server: Server;

const document = (body: unknown, cacheControl?: string): FetchOutcome => ({ ok: true, body: JSON.stringify(body), cacheControl });

beforeEach(async () => {
  alice = await createTestUser('alice');
  fetched = [];
  now = Date.parse('2026-12-05T10:00:00Z');
  answer = () => document(DOCUMENT);
  const router = createOAuthRouter(
    { ...readOAuthConfig(process.env), cimdEnabled: true },
    { cimd: { now: () => now, fetch: async (url) => (fetched.push(url.href), answer(url)) } },
  );
  server = express().use(router).listen(0, '127.0.0.1');
});
afterEach(() => void server.close());

function authorize(overrides: Record<string, string | undefined> = {}, on: Server | typeof app = server) {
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
  return request(on).get('/oauth/authorize').query(sent).then((response) => ({ response, verifier }));
}
const requestId = (location: string) => new URL(location).searchParams.get('request')!;
const auth = () => ({ Authorization: `Bearer ${alice.token}` });
const token = (form: Record<string, string>) => request(server).post('/oauth/token').type('form').send(form);

/** The whole sign-in of a CIMD client, to its tokens. */
async function signIn() {
  const { response, verifier } = await authorize();
  expect(response.status).toBe(302);
  const id = requestId(response.headers.location);
  const shown = await request(app).get(`/api/oauth/requests/${id}`).set(auth());
  const decision = await request(app).post(`/api/oauth/requests/${id}/decision`).set(auth()).send({ approve: true });
  const redirect = new URL(decision.body.redirectTo);
  const tokens = await token({ grant_type: 'authorization_code', client_id: CLIENT_ID, code: redirect.searchParams.get('code')!, code_verifier: verifier, redirect_uri: REDIRECT, resource: RESOURCE });
  return { shown, redirect, tokens };
}

describe('a client known by the address of its metadata document', () => {
  it('signs in without registering: the document is read once, and the client is a client like any other', async () => {
    const { shown, redirect, tokens } = await signIn();
    expect(fetched).toEqual([CLIENT_ID]);
    // The consent page is told the name the document gave and the host that publishes it.
    expect(shown.body.client).toMatchObject({ name: 'Example Client', idHost: 'client.example', redirectHost: '127.0.0.1', loopbackOnly: true, kind: 'mcp', registeredAutomatically: true });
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

  it('only /oauth/authorize ever fetches: the token and revocation endpoints read the stored client', async () => {
    const { tokens } = await signIn();
    fetched = [];
    answer = () => ({ ok: false, kind: 'unavailable', reason: 'network' });
    // The client's host is gone: a refresh still works, and nothing is fetched for it.
    const refreshed = await token({ grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: tokens.body.refresh_token, resource: RESOURCE });
    expect(refreshed.status).toBe(200);
    const revoked = await request(server).post('/oauth/revoke').type('form').send({ client_id: CLIENT_ID, token: refreshed.body.refresh_token });
    expect(revoked.status).toBe(200);
    // An address nobody ever signed in with is simply an unknown client there.
    const unknown = await token({ grant_type: 'refresh_token', client_id: 'https://other.example/c.json', refresh_token: 'x', resource: RESOURCE });
    expect(unknown.status).toBeGreaterThanOrEqual(400);
    expect(unknown.body.error).toBe('invalid_client');
    expect(fetched).toEqual([]);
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
    expect(cacheLifetimeMs(undefined)).toBe(CACHE_FLOOR_MS);
    expect(cacheLifetimeMs('max-age=1')).toBe(CACHE_FLOOR_MS);
    expect(cacheLifetimeMs('no-store, max-age=86400')).toBe(CACHE_FLOOR_MS);
    expect(cacheLifetimeMs('public, max-age=600')).toBe(600_000);
    expect(cacheLifetimeMs('max-age=31536000')).toBe(CACHE_CEILING_MS);
    expect(cacheLifetimeMs('max-age=-5')).toBe(CACHE_FLOOR_MS);
  });

  it('follows the document when it changes: the next reading decides which redirects are the client’s', async () => {
    await authorize();
    now += CACHE_FLOOR_MS;
    answer = () => document({ ...DOCUMENT, client_name: 'Renamed', redirect_uris: ['http://127.0.0.1:4000/other'] });
    const old = await authorize();
    expect(old.response.status).toBe(400);
    expect(old.response.headers.location).toBeUndefined();
    const moved = await authorize({ redirect_uri: 'http://127.0.0.1:4000/other' });
    expect(moved.response.status).toBe(302);
    expect((await prisma.oAuthClient.findUniqueOrThrow({ where: { id: CLIENT_ID } })).clientName).toBe('Renamed');
  });

  it('reads the document again when the sweep has removed a client that never obtained a grant', async () => {
    await authorize();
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

describe('a request that ends before any redirect', () => {
  const ended = async (overrides: Record<string, string | undefined>, status: number, error: string) => {
    const { response } = await authorize(overrides);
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
    // This server's own host, too.
    await ended({ client_id: `${ISSUER.replace('http://', 'https://').replace(':3001', '')}/oauth/c.json` }, 400, 'invalid_client');
    expect(fetched).toEqual([]);
    expect(await prisma.oAuthClient.count()).toBe(0);
  });

  it('a document that is refused: 400, said without the reason of a fetch, and nothing stored', async () => {
    const refusals: [FetchOutcome, RegExp][] = [
      [{ ok: false, kind: 'refused', reason: 'not_public' }, /could not be accepted/],
      [{ ok: false, kind: 'refused', reason: 'redirect' }, /could not be accepted/],
      [{ ok: false, kind: 'refused', reason: 'too_large' }, /could not be accepted/],
      [document({ ...DOCUMENT, client_id: 'https://other.example/c.json' }), /client_id_mismatch/],
      [document({ ...DOCUMENT, redirect_uris: ['https://evil.example/callback'] }), /redirect_uris/],
      [document({ ...DOCUMENT, client_secret: 's' }), /client_secret/],
      [document({ ...DOCUMENT, token_endpoint_auth_method: 'private_key_jwt' }), /auth_method/],
      [{ ok: true, body: 'not json', cacheControl: undefined }, /not_json/],
    ];
    for (const [outcome, words] of refusals) {
      answer = () => outcome;
      // Apart in time: more than six readings of one host in a minute would meet the ceiling instead.
      now += 15_000;
      const response = await ended({}, 400, 'invalid_client');
      expect(response.body.error_description).toMatch(words);
      expect(response.body.error_description).not.toMatch(/not_public|private|redirect\b/);
    }
    expect(await prisma.oAuthClient.count()).toBe(0);
    // A refusal is not remembered: each request read the document again.
    expect(fetched).toHaveLength(refusals.length);
  });

  it('a document that cannot be read now: 503, try later', async () => {
    for (const reason of ['timeout', 'network', 'unresolved', 'server_error'] as const) {
      answer = () => ({ ok: false, kind: 'unavailable', reason });
      const response = await ended({}, 503, 'temporarily_unavailable');
      expect(response.headers['retry-after']).toBe('60');
    }
  });

  it('a redirect that is not the document’s is never followed', async () => {
    const { response } = await authorize({ redirect_uri: 'http://127.0.0.1:3000/elsewhere' });
    expect(response.status).toBe(400);
    expect(response.headers.location).toBeUndefined();
  });

  it('a fetch that throws is an error page, never a redirect', async () => {
    answer = () => {
      throw new Error('unexpected');
    };
    await ended({}, 500, 'server_error');
  });
});

describe('the ceilings on fetching', () => {
  it('one fetch for requests that arrive together', async () => {
    answer = async () => {
      await new Promise((r) => setTimeout(r, 50));
      return document(DOCUMENT);
    };
    const together = await Promise.all([authorize(), authorize(), authorize()]);
    expect(together.map(({ response }) => response.status)).toEqual([302, 302, 302]);
    expect(fetched).toHaveLength(1);
  });

  it('at most six a minute towards one host, whatever the path; then «try later» with no fetch', async () => {
    answer = () => ({ ok: false, kind: 'refused', reason: 'status' });
    for (let i = 0; i < FETCHES_PER_HOST_PER_MINUTE; i++) expect((await authorize({ client_id: `https://client.example/c${i}.json` })).response.status).toBe(400);
    const over = await authorize({ client_id: 'https://client.example/one-more.json' });
    expect(over.response.status).toBe(503);
    expect(fetched).toHaveLength(FETCHES_PER_HOST_PER_MINUTE);
    // Another host is not held back by this one, and a minute later this one may be asked again.
    expect((await authorize({ client_id: 'https://other.example/c.json' })).response.status).toBe(400);
    now += 60_001;
    expect((await authorize({ client_id: 'https://client.example/one-more.json' })).response.status).toBe(400);
  });

  it('at most thirty a minute in all', async () => {
    answer = () => ({ ok: false, kind: 'refused', reason: 'status' });
    for (let i = 0; i < FETCHES_PER_MINUTE; i++) await authorize({ client_id: `https://host${i}.example/c.json` });
    expect(fetched).toHaveLength(FETCHES_PER_MINUTE);
    const over = await authorize({ client_id: 'https://another.example/c.json' });
    expect(over.response.status).toBe(503);
    expect(fetched).toHaveLength(FETCHES_PER_MINUTE);
  });
});

describe('the switch', () => {
  it('off, a client identified by an address does not exist, and nothing is fetched or announced', async () => {
    const fetch = vi.fn();
    const off = express().use(createOAuthRouter({ ...readOAuthConfig(process.env), cimdEnabled: false }, { cimd: { fetch } })).listen(0, '127.0.0.1');
    try {
      const { response } = await authorize({}, off);
      expect(response.status).toBe(400);
      expect(response.body.error).toBe('invalid_client');
      expect(response.headers.location).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
      expect((await request(off).get('/.well-known/oauth-authorization-server')).body.client_id_metadata_document_supported).toBe(false);
    } finally {
      off.close();
    }
    // The suite's own app is a deployment with nothing set: off.
    expect((await authorize({}, app)).response.status).toBe(400);
    expect((await request(app).get('/.well-known/oauth-authorization-server')).body.client_id_metadata_document_supported).toBe(false);
  });

  it('on, the metadata announces it, and registration still works beside it', async () => {
    const metadata = await request(server).get('/.well-known/oauth-authorization-server');
    expect(metadata.body.client_id_metadata_document_supported).toBe(true);
    expect(metadata.body.registration_endpoint).toBe(`${ISSUER}/oauth/register`);
    const registered = await request(server).post('/oauth/register').send({ client_name: 'Registered', redirect_uris: [REDIRECT] });
    expect(registered.status).toBe(201);
    // A registered client's identifier is never an address.
    expect(registered.body.client_id).not.toMatch(/^https:/);
  });

  it('turned off after a sign-in: the connection keeps working, new sign-ins do not', async () => {
    const { tokens } = await signIn();
    const off = express().use(createOAuthRouter({ ...readOAuthConfig(process.env), cimdEnabled: false })).listen(0, '127.0.0.1');
    try {
      expect((await authorize({}, off)).response.status).toBe(400);
      const refreshed = await request(off).post('/oauth/token').type('form').send({ grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: tokens.body.refresh_token, resource: RESOURCE });
      expect(refreshed.status).toBe(200);
    } finally {
      off.close();
    }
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
