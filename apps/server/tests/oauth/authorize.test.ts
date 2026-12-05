import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { request, app, prisma } from '../helpers';
import { prisma as serverPrisma } from '../../src/lib/prisma';
import { readOAuthConfig } from '../../src/oauth/config';
import { createOAuthRouter } from '../../src/routes/oauth';
import { authorizeQuery, ISSUER, LOOPBACK_REDIRECT, registeredClientId } from './oauthHelpers';

const CONSENT = 'http://localhost:5173/connect';

describe('GET /oauth/authorize', () => {
  it('stores the request and sends the browser to the consent page, without issuing a code', async () => {
    const clientId = await registeredClientId();
    const response = await request(app).get('/oauth/authorize').query(authorizeQuery(clientId));
    expect(response.status).toBe(302);
    const location = new URL(response.headers.location);
    expect(`${location.origin}${location.pathname}`).toBe(CONSENT);
    const id = location.searchParams.get('request');
    expect(location.searchParams.get('code')).toBeNull();
    // Our own page, not an authorization response: `iss` belongs on what goes back to the client.
    expect(location.searchParams.get('iss')).toBeNull();

    const stored = await prisma.oAuthAuthorizationRequest.findUniqueOrThrow({ where: { id: id! } });
    expect(stored).toMatchObject({
      clientId,
      userId: null,
      redirectUri: LOOPBACK_REDIRECT,
      state: 'state-123',
      scopes: ['dossier:read', 'dossier:write'],
      resource: 'http://localhost:3002/mcp',
      decidedAt: null,
    });
    const lifetime = stored.expiresAt.getTime() - stored.createdAt.getTime();
    expect(lifetime).toBeGreaterThan(9 * 60_000);
    expect(lifetime).toBeLessThanOrEqual(10 * 60_000 + 1000);
    expect(await prisma.oAuthAuthorizationCode.count()).toBe(0);
  });

  it('is safe to call twice: two pending requests, no code, no grant', async () => {
    const clientId = await registeredClientId();
    const query = authorizeQuery(clientId);
    const first = await request(app).get('/oauth/authorize').query(query);
    const second = await request(app).get('/oauth/authorize').query(query);
    expect([first.status, second.status]).toEqual([302, 302]);
    expect(await prisma.oAuthAuthorizationRequest.count()).toBe(2);
    expect(await prisma.oAuthAuthorizationCode.count()).toBe(0);
    expect(await prisma.oAuthGrant.count()).toBe(0);
  });

  it('accepts the registered loopback redirect on another port', async () => {
    const clientId = await registeredClientId();
    const response = await request(app)
      .get('/oauth/authorize')
      .query(authorizeQuery(clientId, { redirect_uri: 'http://127.0.0.1:61000/callback' }));
    expect(response.status).toBe(302);
    expect(response.headers.location).toContain('/connect?request=');
  });

  it('drops offline_access and gives every scope when none is asked', async () => {
    const clientId = await registeredClientId();
    await request(app).get('/oauth/authorize').query(authorizeQuery(clientId, { scope: 'dossier:read offline_access' }));
    await request(app).get('/oauth/authorize').query(authorizeQuery(clientId, { scope: undefined }));
    const stored = await prisma.oAuthAuthorizationRequest.findMany({ orderBy: { createdAt: 'asc' } });
    expect(stored.map((r) => r.scopes)).toEqual([['dossier:read'], [
      'dossier:read', 'dossier:write', 'dossier:text', 'lingo:cards:read', 'lingo:cards:write', 'lingo:courses:read', 'lingo:courses:write', 'lingo:traces:read',
    ]]);
  });

  // `state` comes back when the SDK's handler got as far as reading it: not when
  // the request's shape itself is wrong (no challenge, a plain one), which it
  // rejects in one parse before reading anything. `iss` comes back always (RFC 9207 §2:
  // error responses too), whoever wrote the redirect: the metadata says it is supported, so
  // a client of MCP 2026-07-28 rejects a response without it.
  async function expectErrorRedirect(overrides: Record<string, string | undefined>, error: string, stateReturned = true) {
    const clientId = await registeredClientId();
    const response = await request(app).get('/oauth/authorize').query(authorizeQuery(clientId, overrides));
    expect(response.status).toBe(302);
    const location = new URL(response.headers.location);
    expect(`${location.origin}${location.pathname}`).toBe(LOOPBACK_REDIRECT);
    expect(location.searchParams.get('error')).toBe(error);
    expect(location.searchParams.get('state')).toBe(stateReturned ? 'state-123' : null);
    expect(location.searchParams.getAll('iss')).toEqual([ISSUER]);
    expect(await prisma.oAuthAuthorizationRequest.count()).toBe(0);
  }

  it('refuses a missing challenge', () => expectErrorRedirect({ code_challenge: undefined }, 'invalid_request', false));
  it('refuses the plain challenge method', () => expectErrorRedirect({ code_challenge_method: 'plain' }, 'invalid_request', false));
  it('refuses another response type', () => expectErrorRedirect({ response_type: 'token' }, 'invalid_request', false));
  it('refuses a resource that is not a URL', () => expectErrorRedirect({ resource: 'not a url' }, 'invalid_request', false));

  it('a failure while the request is stored goes back as server_error, with iss', async () => {
    const clientId = await registeredClientId();
    const down = vi.spyOn(serverPrisma.oAuthAuthorizationRequest, 'create').mockRejectedValueOnce(new Error('database down'));
    try {
      const response = await request(app).get('/oauth/authorize').query(authorizeQuery(clientId));
      expect(response.status).toBe(302);
      const location = new URL(response.headers.location);
      expect(`${location.origin}${location.pathname}`).toBe(LOOPBACK_REDIRECT);
      expect(location.searchParams.get('error')).toBe('server_error');
      expect(location.searchParams.get('state')).toBe('state-123');
      expect(location.searchParams.getAll('iss')).toEqual([ISSUER]);
      // Nothing of the failure itself reaches the client.
      expect(response.headers.location).not.toContain('database');
    } finally {
      down.mockRestore();
    }
  });
  it('refuses a missing resource', () => expectErrorRedirect({ resource: undefined }, 'invalid_request'));
  it('refuses another resource', () => expectErrorRedirect({ resource: 'http://localhost:9999/mcp' }, 'invalid_target'));
  it('refuses an unknown scope', () => expectErrorRedirect({ scope: 'dossier:read dossier:delete' }, 'invalid_scope'));

  it('shows an error, and redirects nowhere, for an unknown client', async () => {
    const response = await request(app).get('/oauth/authorize').query(authorizeQuery('no-such-client'));
    expect(response.status).toBe(400);
    expect(response.headers.location).toBeUndefined();
    expect(response.body.error).toBe('invalid_client');
  });

  it('shows an error, and never follows, an unregistered redirect', async () => {
    const clientId = await registeredClientId();
    for (const redirect of [
      'https://evil.test/callback',
      'http://127.0.0.1:33418/elsewhere',
      'http://localhost:33418/callback',
      // A fragment: the SDK's own comparison lets it through (it compares scheme, host, path and query); ours does not,
      // and what ours refuses is answered here, never sent back to that address.
      'http://127.0.0.1:33418/callback#fragment',
      'http://127.0.0.1:40000/callback#fragment',
    ]) {
      const response = await request(app).get('/oauth/authorize').query(authorizeQuery(clientId, { redirect_uri: redirect }));
      expect(response.status).toBe(400);
      expect(response.headers.location).toBeUndefined();
    }
    expect(await prisma.oAuthAuthorizationRequest.count()).toBe(0);
  });

  // The SDK's handler checks the redirect URI by its own, looser comparison (the port free on any loopback host
  // whatever the scheme, fragment and credentials not looked at) and, when the rest of the request is of the wrong
  // shape, redirects there by itself, before this server's code is reached. This server's rule comes first.
  it('never follows a redirect its own rule refuses, even when the rest of the request is wrong too', async () => {
    const clientId = await registeredClientId();
    for (const overrides of [
      { redirect_uri: 'http://127.0.0.1:33418/callback#fragment', response_type: 'token' },
      { redirect_uri: 'http://127.0.0.1:40000/callback#fragment', code_challenge: undefined },
      { redirect_uri: 'http://127.0.0.1:33418/callback#fragment', code_challenge_method: 'plain' },
      { redirect_uri: 'http://127.0.0.1:33418/callback#', code_challenge_method: 'plain' },
      { redirect_uri: 'http://user:secret@127.0.0.1:33418/callback', code_challenge_method: 'plain' },
      { redirect_uri: 'http://user:secret@127.0.0.1:33418/callback' },
    ]) {
      const response = await request(app).get('/oauth/authorize').query(authorizeQuery(clientId, overrides));
      expect(response.status).toBe(400);
      expect(response.headers.location).toBeUndefined();
      expect(response.body.error).toBe('invalid_request');
      expect(response.headers['cache-control']).toBe('no-store');
    }
    expect(await prisma.oAuthAuthorizationRequest.count()).toBe(0);
  });

  // A parameter given twice reaches Express as an array, not as a string (and in a query, where Express reads
  // brackets, `name[]=…` is an array and `name[key]=…` an object): it is refused before the rule compares anything
  // or reads the client.
  it('refuses a client_id or a redirect_uri that is not one string, before any comparison', async () => {
    const clientId = await registeredClientId();
    const base = authorizeQuery(clientId);
    const without = (key: string) => Object.entries(base).filter(([name]) => name !== key);
    const encode = (pairs: string[][]) => new URLSearchParams(pairs as [string, string][]).toString();
    const repeated = [
      [...without('redirect_uri'), ['redirect_uri', LOOPBACK_REDIRECT], ['redirect_uri', LOOPBACK_REDIRECT]],
      [...without('redirect_uri'), ['redirect_uri', LOOPBACK_REDIRECT], ['redirect_uri', 'https://evil.test/callback']],
      [...without('client_id'), ['client_id', clientId], ['client_id', clientId]],
    ].map(encode);
    const bracketed = [
      [...without('redirect_uri'), ['redirect_uri[]', LOOPBACK_REDIRECT]],
      [...without('redirect_uri'), ['redirect_uri[href]', LOOPBACK_REDIRECT]],
      [...without('client_id'), ['client_id[]', clientId]],
    ].map(encode);
    const lookups = vi.spyOn(serverPrisma.oAuthClient, 'findUnique');
    try {
      const responses = [
        ...(await Promise.all([...repeated, ...bracketed].map((query) => request(app).get(`/oauth/authorize?${query}`)))),
        // A form body is read without brackets: there `name[]` is another parameter's name, and only a repeat is an array.
        ...(await Promise.all(repeated.map((query) => request(app).post('/oauth/authorize').type('form').send(query)))),
      ];
      expect(responses).toHaveLength(9);
      for (const response of responses) {
        expect(response.status).toBe(400);
        expect(response.headers.location).toBeUndefined();
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.body).toEqual({ error: 'invalid_request', error_description: 'client_id and redirect_uri must each be given once' });
      }
      expect(lookups).not.toHaveBeenCalled();
    } finally {
      lookups.mockRestore();
    }
    expect(await prisma.oAuthAuthorizationRequest.count()).toBe(0);
  });

  it('never frees the port of an allow-listed HTTPS callback, on a loopback host either', async () => {
    // The SDK frees the port on a loopback host over any scheme; this server only over plain HTTP.
    const local = express();
    local.use(createOAuthRouter({ ...readOAuthConfig(process.env), allowedRedirectUris: ['https://localhost:8443/callback'] }));
    const server = local.listen(0, '127.0.0.1');
    try {
      const registered = await request(server)
        .post('/oauth/register')
        .send({ client_name: 'Local HTTPS', redirect_uris: ['https://localhost:8443/callback'] });
      expect(registered.status).toBe(201);
      const clientId = registered.body.client_id as string;
      for (const overrides of [{ code_challenge_method: 'plain' }, {}]) {
        const response = await request(server)
          .get('/oauth/authorize')
          .query(authorizeQuery(clientId, { redirect_uri: 'https://localhost:9999/callback', ...overrides }));
        expect(response.status).toBe(400);
        expect(response.headers.location).toBeUndefined();
      }
      const exact = await request(server).get('/oauth/authorize').query(authorizeQuery(clientId, { redirect_uri: 'https://localhost:8443/callback' }));
      expect(exact.status).toBe(302);
      expect(exact.headers.location).toContain('/connect?request=');
    } finally {
      server.close();
    }
  });

  describe('as a POST (the request in the body)', () => {
    const post = (form: Record<string, string>) => request(app).post('/oauth/authorize').type('form').send(form);

    it('reaches the consent page, without iss', async () => {
      const clientId = await registeredClientId();
      const response = await post(authorizeQuery(clientId));
      expect(response.status).toBe(302);
      const location = new URL(response.headers.location);
      expect(location.searchParams.get('request')).toBeTruthy();
      expect(location.searchParams.get('iss')).toBeNull();
    });

    it('carries iss on an error redirect the SDK writes', async () => {
      const clientId = await registeredClientId();
      const response = await post(authorizeQuery(clientId, { code_challenge_method: 'plain' }));
      expect(response.status).toBe(302);
      const location = new URL(response.headers.location);
      expect(`${location.origin}${location.pathname}`).toBe(LOOPBACK_REDIRECT);
      expect(location.searchParams.get('error')).toBe('invalid_request');
      expect(location.searchParams.getAll('iss')).toEqual([ISSUER]);
    });

    it('never follows a redirect the rule refuses', async () => {
      const clientId = await registeredClientId();
      for (const overrides of [
        { redirect_uri: 'http://127.0.0.1:33418/callback#fragment', response_type: 'token' },
        { redirect_uri: 'https://evil.test/callback' },
      ]) {
        const response = await post(authorizeQuery(clientId, overrides));
        expect(response.status).toBe(400);
        expect(response.headers.location).toBeUndefined();
      }
    });
  });

  it('limits the requests of one address, before anything reads the database', async () => {
    const clientId = await registeredClientId();
    const limited = express();
    limited.use(createOAuthRouter({ ...readOAuthConfig(process.env), requestsPer15Minutes: 2 }));
    const server = limited.listen(0, '127.0.0.1');
    const lookups = vi.spyOn(serverPrisma.oAuthClient, 'findUnique');
    try {
      const ask = () => request(server).get('/oauth/authorize').query(authorizeQuery(clientId));
      expect([(await ask()).status, (await ask()).status]).toEqual([302, 302]);
      // The redirect rule and the SDK's handler each read the client: the look-ups of the two requests let through.
      expect(lookups.mock.calls.length).toBeGreaterThan(0);
      lookups.mockClear();
      const third = await ask();
      expect(third.status).toBe(429);
      expect(third.headers.location).toBeUndefined();
      expect(lookups).not.toHaveBeenCalled();
    } finally {
      lookups.mockRestore();
      server.close();
    }
  });
});
