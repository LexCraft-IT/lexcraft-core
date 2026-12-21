import { describe, expect, it } from 'vitest';
import { clientFromDocument } from '../../../src/oauth/cimd/document';

// What a CIMD document may say (spec 2026-12-05-mcp-2026-07-28-design, §5.3). The document is a stranger's text:
// what is kept of it is only what the server needs, checked as dynamic registration checks it.
const ID = 'https://client.example/oauth/client.json';
const ALLOW = ['https://claude.ai/api/mcp/auth_callback'];
const base = { client_id: ID, client_name: 'Example Client', redirect_uris: ['http://127.0.0.1:3000/callback'] };
const read = (document: unknown) => clientFromDocument(ID, typeof document === 'string' ? document : JSON.stringify(document), ALLOW);
const refusal = (document: unknown) => {
  const result = read(document);
  expect(result.ok, JSON.stringify(document)).toBe(false);
  return result.ok ? '' : result.reason;
};

describe('clientFromDocument', () => {
  it('makes a public client of a document with a name and redirect URIs', () => {
    expect(read(base)).toEqual({
      ok: true,
      client: {
        client_id: ID,
        client_name: 'Example Client',
        redirect_uris: ['http://127.0.0.1:3000/callback'],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
    });
  });

  it('keeps nothing else the document says', () => {
    const result = read({
      ...base,
      client_uri: 'https://client.example',
      logo_uri: 'https://client.example/logo.png',
      jwks_uri: 'https://client.example/jwks.json',
      jwks: { keys: [] },
      tos_uri: 'https://client.example/tos',
      policy_uri: 'https://client.example/privacy',
      scope: 'dossier:read content:delete',
      software_id: 'it.lexcraft.app',
      software_version: '9',
      contacts: ['someone@client.example'],
      grant_types: ['authorization_code', 'refresh_token', 'client_credentials'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'native',
      anything: { else: true },
    });
    expect(result.ok && Object.keys(result.client).sort()).toEqual(['client_id', 'client_name', 'grant_types', 'redirect_uris', 'response_types', 'token_endpoint_auth_method']);
    // In particular it can never say it is the desktop app, which registers only by dynamic registration.
    expect(result.ok && 'software_id' in result.client).toBe(false);
  });

  it('refuses what is not a JSON object', () => {
    for (const body of ['', 'not json', '[]', 'null', '"text"', '7', '{"client_id":', `[${JSON.stringify(base)}]`]) {
      expect(['not_json', 'not_an_object']).toContain(refusal(body));
    }
  });

  it('refuses a document whose client_id is not exactly the address it was fetched from', () => {
    for (const client_id of ['https://client.example/oauth/client.json/', 'https://CLIENT.example/oauth/client.json', 'https://other.example/oauth/client.json', 'https://client.example/oauth/other.json', `${ID}?`, ` ${ID}`, undefined, null, 7, [ID]]) {
      expect(refusal({ ...base, client_id })).toBe('client_id_mismatch');
    }
  });

  it('holds redirect URIs to the rule of dynamic registration: loopback over HTTP, or an allow-listed callback', () => {
    expect(read({ ...base, redirect_uris: ['http://127.0.0.1:3000/callback', 'http://localhost:3000/callback', 'https://claude.ai/api/mcp/auth_callback'] }).ok).toBe(true);
    for (const redirect_uris of [
      undefined,
      [],
      'http://127.0.0.1:3000/callback',
      [7],
      ['https://client.example/callback'],
      ['http://127.0.0.1:3000/callback', 'https://evil.example/callback'],
      ['http://client.example/callback'],
      ['myapp://callback'],
      ['http://127.0.0.1:3000/callback#fragment'],
      ['http://127.0.0.1:3000/call\n\tback'],
      ['http://127.0.0.1:3000/callback\u0000'],
      ['http://127.0.0.1:3000/\ud83d'],
      ['http://user:secret@127.0.0.1:3000/callback'],
      ['http://127.0.0.1:1/a', 'http://127.0.0.1:2/a', 'http://127.0.0.1:3/a', 'http://127.0.0.1:4/a', 'http://127.0.0.1:5/a', 'http://127.0.0.1:6/a'],
    ]) {
      expect(refusal({ ...base, redirect_uris })).toBe('redirect_uris');
    }
  });

  it('drops a redirect URI given twice', () => {
    const result = read({ ...base, redirect_uris: ['http://127.0.0.1:3000/callback', 'http://127.0.0.1:3000/callback'] });
    expect(result.ok && result.client.redirect_uris).toEqual(['http://127.0.0.1:3000/callback']);
  });

  it('needs a name, and cleans it as registration does', () => {
    for (const client_name of [undefined, null, '', '   ', 7, ['Name'], '‮⁦', '\u3164\u2800', '⚖', '\ud83d']) expect(refusal({ ...base, client_name })).toBe('client_name');
    // What the database could not store never reaches it: half a pair is dropped, a long name is cut between characters.
    const odd = read({ ...base, client_name: `Cl\ud83daude ${'😀'.repeat(100)}` });
    expect(odd.ok && odd.client.client_name?.isWellFormed()).toBe(true);
    expect(odd.ok && [...odd.client.client_name!].length).toBeLessThanOrEqual(80);
    const result = read({ ...base, client_name: `Lex‮Craft\u0000 ufficiale   ${'x'.repeat(200)}` });
    expect(result.ok && result.client.client_name).not.toMatch(/[‮\u0000]/);
    expect(result.ok && result.client.client_name!.length).toBeLessThanOrEqual(80);
  });

  it('refuses a document that carries a secret', () => {
    expect(refusal({ ...base, client_secret: 'shared' })).toBe('client_secret');
    expect(refusal({ ...base, client_secret_expires_at: 0 })).toBe('client_secret');
  });

  it('needs a client that can work as a public one', () => {
    expect(read({ ...base, token_endpoint_auth_method: 'none' }).ok).toBe(true);
    expect(read({ ...base, token_endpoint_auth_methods_supported: ['none'] }).ok).toBe(true);
    expect(read({ ...base, token_endpoint_auth_methods_supported: ['private_key_jwt', 'none'] }).ok).toBe(true);
    // The plural, when there, is the one that counts (the draft's §5).
    expect(read({ ...base, token_endpoint_auth_methods_supported: ['none'], token_endpoint_auth_method: 'private_key_jwt' }).ok).toBe(true);
    for (const extra of [
      { token_endpoint_auth_method: 'private_key_jwt' },
      { token_endpoint_auth_method: 'client_secret_basic' },
      { token_endpoint_auth_method: 'client_secret_post' },
      { token_endpoint_auth_method: 7 },
      { token_endpoint_auth_methods_supported: ['private_key_jwt'] },
      { token_endpoint_auth_methods_supported: [] },
      { token_endpoint_auth_methods_supported: 'none' },
      { token_endpoint_auth_methods_supported: ['private_key_jwt'], token_endpoint_auth_method: 'none' },
    ]) {
      expect(refusal({ ...base, ...extra })).toBe('auth_method');
    }
  });

  it('needs the authorization code flow, when the document says which flows it uses', () => {
    expect(refusal({ ...base, grant_types: ['client_credentials'] })).toBe('grant_types');
    expect(refusal({ ...base, grant_types: 'authorization_code' })).toBe('grant_types');
    expect(refusal({ ...base, response_types: ['token'] })).toBe('response_types');
    expect(read({ ...base, grant_types: ['authorization_code'], response_types: ['code'] }).ok).toBe(true);
  });

  it('is not fooled by keys of the object’s own machinery', () => {
    const body = `{"client_id":"${ID}","client_name":"X","redirect_uris":["http://127.0.0.1:3000/callback"],"__proto__":{"software_id":"it.lexcraft.app"},"constructor":{"prototype":{"x":1}}}`;
    const result = read(body);
    expect(result.ok).toBe(true);
    expect(result.ok && (result.client as Record<string, unknown>).software_id).toBeUndefined();
    expect(({} as Record<string, unknown>).software_id).toBeUndefined();
  });
});
