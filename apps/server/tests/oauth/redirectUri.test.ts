import { describe, expect, it } from 'vitest';
import { isRegistrableRedirectUri, matchesRedirectUri } from '../../src/oauth/redirectUri';
import { readOAuthConfig } from '../../src/oauth/config';

const ALLOW = ['https://claude.ai/api/mcp/auth_callback'];

describe('matchesRedirectUri', () => {
  it('matches a registered URI exactly', () => {
    expect(matchesRedirectUri(['https://claude.ai/api/mcp/auth_callback'], 'https://claude.ai/api/mcp/auth_callback')).toBe(true);
  });

  it('frees the port on a loopback address, and only the port', () => {
    const registered = ['http://127.0.0.1:1234/callback'];
    expect(matchesRedirectUri(registered, 'http://127.0.0.1:55555/callback')).toBe(true);
    expect(matchesRedirectUri(registered, 'http://127.0.0.1/callback')).toBe(true);
    expect(matchesRedirectUri(registered, 'http://127.0.0.1:55555/other')).toBe(false);
    expect(matchesRedirectUri(registered, 'http://127.0.0.1:55555/callback?x=1')).toBe(false);
    expect(matchesRedirectUri(registered, 'http://localhost:55555/callback')).toBe(false);
    expect(matchesRedirectUri(registered, 'https://127.0.0.1:55555/callback')).toBe(false);
  });

  it('never frees the port, the path or anything else on a public host', () => {
    const registered = ['https://claude.ai/api/mcp/auth_callback'];
    expect(matchesRedirectUri(registered, 'https://claude.ai:8443/api/mcp/auth_callback')).toBe(false);
    expect(matchesRedirectUri(registered, 'https://claude.ai/api/mcp/auth_callback/')).toBe(false);
    expect(matchesRedirectUri(registered, 'https://claude.ai.evil.test/api/mcp/auth_callback')).toBe(false);
    expect(matchesRedirectUri(registered, 'https://claude.ai/api/mcp/auth_callback#x')).toBe(false);
  });

  it('refuses what is not a URL', () => {
    expect(matchesRedirectUri(['http://127.0.0.1/callback'], 'not a url')).toBe(false);
  });

  it('refuses a control character or half a surrogate pair: the parser would drop some of them silently', () => {
    const registered = ['http://127.0.0.1:1234/callback'];
    for (const requested of ['http://127.0.0.1:55555/call\tback', 'http://127.0.0.1:55555/call\nback', 'http://127.0.0.1:55555/callback\u0000', '\thttp://127.0.0.1:55555/callback', 'http://127.0.0.1:55555/callback\ud83d']) {
      expect(matchesRedirectUri(registered, requested), JSON.stringify(requested)).toBe(false);
    }
    for (const uri of ['http://127.0.0.1:3000/call\n\tback', 'http://127.0.0.1:3000/callback\u0000', 'http://127.0.0.1:3000/\ud83d', 'https://claude.ai/api/mcp/auth_callback\r']) {
      expect(isRegistrableRedirectUri(uri, ALLOW), JSON.stringify(uri)).toBe(false);
    }
  });

  it('refuses what is not a string, whatever it holds (a repeated request parameter is an array)', () => {
    const registered = ['http://127.0.0.1:1234/callback'];
    for (const requested of [[registered[0]], [registered[0], registered[0]], { href: registered[0] }, undefined, null, 7]) {
      expect(matchesRedirectUri(registered, requested as unknown as string)).toBe(false);
    }
  });

  it('refuses a fragment or credentials, on a loopback address too', () => {
    const registered = ['http://127.0.0.1:1234/callback'];
    expect(matchesRedirectUri(registered, 'http://127.0.0.1:1234/callback#x')).toBe(false);
    // An empty fragment is a fragment (RFC 6749 §3.1.2), though the parser reports none.
    expect(matchesRedirectUri(registered, 'http://127.0.0.1:1234/callback#')).toBe(false);
    expect(matchesRedirectUri(registered, 'http://user@127.0.0.1:1234/callback')).toBe(false);
    expect(matchesRedirectUri(registered, 'http://user:secret@127.0.0.1:55555/callback')).toBe(false);
  });
});

describe('isRegistrableRedirectUri', () => {
  it('accepts loopback addresses on any port', () => {
    for (const uri of ['http://127.0.0.1:33418/callback', 'http://localhost:9/cb', 'http://[::1]:8080/']) {
      expect(isRegistrableRedirectUri(uri, ALLOW)).toBe(true);
    }
  });

  it('accepts an HTTPS callback only when it is on the allow-list, exactly', () => {
    expect(isRegistrableRedirectUri('https://claude.ai/api/mcp/auth_callback', ALLOW)).toBe(true);
    expect(isRegistrableRedirectUri('https://claude.ai/api/mcp/other', ALLOW)).toBe(false);
    expect(isRegistrableRedirectUri('https://evil.test/callback', ALLOW)).toBe(false);
  });

  it('refuses plain HTTP off loopback, custom schemes, fragments and credentials', () => {
    for (const uri of [
      'http://example.test/callback',
      'javascript:alert(1)',
      'myapp://callback',
      'http://127.0.0.1/callback#frag',
      'http://user:pass@127.0.0.1/callback',
    ]) {
      expect(isRegistrableRedirectUri(uri, ALLOW)).toBe(false);
    }
  });
});

describe('the default allow-list (T214)', () => {
  const { allowedRedirectUris } = readOAuthConfig({});

  it('registers Claude, ChatGPT and VS Code (stable and Insiders) with their exact callbacks', () => {
    for (const registration of [
      ['https://claude.ai/api/mcp/auth_callback'],
      ['https://chatgpt.com/connector_platform_oauth_redirect'],
      // VS Code registers all four together (microsoft/vscode#278512): one refused address refused the whole registration.
      ['https://insiders.vscode.dev/redirect', 'https://vscode.dev/redirect', 'http://127.0.0.1/', 'http://127.0.0.1:33418/'],
    ]) {
      expect(registration.every((uri) => isRegistrableRedirectUri(uri, allowedRedirectUris))).toBe(true);
    }
  });

  it('accepts nothing near them', () => {
    for (const uri of [
      'https://chatgpt.com/connector_platform_oauth_redirect/',
      'https://chatgpt.com/connector/oauth/abc',
      'https://chatgpt.com.evil.test/connector_platform_oauth_redirect',
      'https://vscode.dev/redirect?x=1',
      'https://evil.vscode.dev/redirect',
      'http://vscode.dev/redirect',
      'cursor://anysphere.cursor-mcp/oauth/callback',
    ]) {
      expect(isRegistrableRedirectUri(uri, allowedRedirectUris)).toBe(false);
    }
  });

  it('is replaced, not extended, by OAUTH_ALLOWED_REDIRECT_URIS', () => {
    expect(readOAuthConfig({ OAUTH_ALLOWED_REDIRECT_URIS: 'https://claude.ai/api/mcp/auth_callback' }).allowedRedirectUris).toEqual([
      'https://claude.ai/api/mcp/auth_callback',
    ]);
  });
});
