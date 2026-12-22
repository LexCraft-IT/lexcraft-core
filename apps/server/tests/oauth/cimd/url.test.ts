import { describe, expect, it } from 'vitest';
import { isClientIdUrl, parseClientIdUrl } from '../../../src/oauth/cimd/url';

// A CIMD client's identifier is the HTTPS address of its metadata document (spec 2026-12-05-mcp-2026-07-28-design,
// §5.2; draft-ietf-oauth-client-id-metadata-document-03, §3). The server fetches it: what may be an identifier is
// the first line of defence against being made to fetch something else.
const OWN = ['lexcraft.example', 'mcp.lexcraft.example'];
const ok = (value: string) => parseClientIdUrl(value, OWN);
const refused = (value: unknown) => {
  const parsed = parseClientIdUrl(value as string, OWN);
  expect(parsed.ok, String(value)).toBe(false);
  return parsed.ok ? '' : parsed.reason;
};

describe('isClientIdUrl', () => {
  it('is what starts with https://: registered clients are UUIDs and never do', () => {
    expect(isClientIdUrl('https://client.example/oauth/metadata.json')).toBe(true);
    for (const other of ['3f0e1c2a-0000-4000-8000-000000000001', 'http://client.example/x', 'HTTPS://client.example/x', ' https://client.example/x', '', 7, null, undefined, ['https://client.example/x']]) {
      expect(isClientIdUrl(other)).toBe(false);
    }
  });
});

describe('parseClientIdUrl', () => {
  it('accepts an HTTPS address with a path, as it is written', () => {
    for (const value of [
      'https://client.example/oauth/client-metadata.json',
      'https://app.client.example/c',
      'https://claude.ai/oauth/claude-code-client-metadata',
      'https://xn--bcher-kva.example/client.json',
      'https://client.example/a/b/c.json',
      'https://client.example/caf%C3%A9.json',
    ]) {
      const parsed = ok(value);
      expect(parsed.ok, value).toBe(true);
      if (parsed.ok) expect(parsed.url.href).toBe(value);
    }
  });

  it('refuses what is not a string, or is too long', () => {
    for (const value of [undefined, null, 7, {}, ['https://client.example/x']]) refused(value);
    expect(refused(`https://client.example/${'a'.repeat(512)}`)).toMatch(/long/);
    // 512 characters exactly are an identifier; one more is not.
    const prefix = 'https://client.example/';
    expect(ok(prefix + 'a'.repeat(512 - prefix.length)).ok).toBe(true);
    expect(refused(prefix + 'a'.repeat(513 - prefix.length))).toMatch(/long/);
  });

  it('refuses every scheme but https', () => {
    for (const value of ['http://client.example/x', 'ftp://client.example/x', 'file:///etc/passwd', 'javascript:alert(1)', 'data:application/json,{}', 'gopher://client.example/x', '//client.example/x', 'client.example/x']) {
      refused(value);
    }
  });

  it('refuses credentials, a port, a query and a fragment', () => {
    for (const value of [
      'https://user@client.example/x',
      'https://user:secret@client.example/x',
      'https://client.example:8443/x',
      'https://client.example:443/x',
      'https://client.example/x?y=1',
      'https://client.example/x?',
      'https://client.example/x#frag',
      'https://client.example/x#',
    ]) {
      refused(value);
    }
  });

  it('refuses an address with no path', () => {
    for (const value of ['https://client.example', 'https://client.example/']) refused(value);
  });

  it('refuses dot segments, written plainly or encoded', () => {
    for (const value of [
      'https://client.example/a/../b',
      'https://client.example/./a',
      'https://client.example/a/..',
      'https://client.example/a/%2e%2e/b',
      'https://client.example/a/%2E%2E/b',
      'https://client.example/a/.%2e/b',
      'https://client.example/%2e/a',
    ]) {
      refused(value);
    }
  });

  it('refuses an identifier the parser would rewrite: it is compared as a string', () => {
    for (const value of [
      'https://CLIENT.example/x',
      'https://client.example/x y',
      'https://client.example\\x',
      'https:/client.example/x',
      'https:///client.example/x',
      'https://client.example/x\n',
      'https://client.example/\tx',
      ' https://client.example/x',
      'https://client.example/x ',
      'https://bücher.example/x',
    ]) {
      refused(value);
    }
  });

  it('refuses an IP address as host, in any notation', () => {
    for (const value of [
      'https://127.0.0.1/x',
      'https://10.0.0.5/x',
      'https://169.254.169.254/latest/meta-data',
      'https://8.8.8.8/x',
      'https://2130706433/x',
      'https://0x7f000001/x',
      'https://0x7f.0.0.1/x',
      'https://0177.0.0.1/x',
      'https://127.1/x',
      'https://[::1]/x',
      'https://[::ffff:127.0.0.1]/x',
      'https://[fe80::1]/x',
      'https://[2001:db8::1]/x',
    ]) {
      expect(refused(value)).toMatch(/host|rewrit/);
    }
  });

  it('refuses names that are not public names', () => {
    for (const value of [
      'https://localhost/x',
      'https://intranet/x',
      'https://client.localhost/x',
      'https://printer.local/x',
      'https://db.internal/x',
      'https://router.home.arpa/x',
      'https://a.test/x',
      'https://a.invalid/x',
      'https://service.onion/x',
      'https://client.example./x',
      'https://client..example/x',
      'https://-client.example/x',
      'https://client_.example/x',
      'https://client.123/x',
    ]) {
      refused(value);
    }
  });

  it('refuses this server’s own hosts', () => {
    for (const value of ['https://lexcraft.example/oauth/client.json', 'https://mcp.lexcraft.example/c']) expect(refused(value)).toMatch(/own/);
    // A neighbour is not this server.
    expect(ok('https://clients.lexcraft.example/c').ok).toBe(true);
  });
});

describe('the list of hosts', () => {
  it('accepts a listed host exactly, and nothing near it', () => {
    const listed = ['vscode.dev'];
    expect(parseClientIdUrl('https://vscode.dev/oauth/client-metadata.json', OWN, listed).ok).toBe(true);
    for (const value of ['https://evil.vscode.dev/oauth/client-metadata.json', 'https://vscode.dev.evil.example/x', 'https://code.example/x']) {
      expect(parseClientIdUrl(value, OWN, listed), value).toEqual({ ok: false, reason: 'host_not_listed' });
    }
  });
});
