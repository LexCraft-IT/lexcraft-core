import { isIP } from 'node:net';

/**
 * What may be the identifier of a CIMD client: the HTTPS address of its metadata document (spec
 * 2026-12-05-mcp-2026-07-28-design, §5.2; draft-ietf-oauth-client-id-metadata-document-03, §3). The server
 * fetches that address on a stranger's word, so these rules are the first thing between a request and a fetch:
 * nothing here resolves a name or opens a connection.
 */

/** Longer than any real identifier; the draft recommends a short one. */
export const MAX_CLIENT_ID_LENGTH = 512;

/**
 * Names that are not names of the public internet (RFC 6761, 6762, 7686, 8375, and the ones networks use
 * inside): never resolved. `example` is not here: it is reserved and resolves to nothing, and the tests use it.
 */
const NOT_PUBLIC_SUFFIXES = ['localhost', 'local', 'internal', 'home.arpa', 'test', 'invalid', 'onion', 'lan', 'intranet', 'corp', 'home'];

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export type ClientIdUrlRefusal =
  | 'not_a_string'
  | 'too_long'
  | 'not_https'
  | 'not_a_url'
  | 'credentials'
  | 'port'
  | 'query'
  | 'fragment'
  | 'no_path'
  | 'host_is_address'
  | 'host_not_public_name'
  | 'own_host'
  | 'rewritten'
  | 'host_not_listed';

export type ClientIdUrl = { ok: true; url: URL } | { ok: false; reason: ClientIdUrlRefusal };

/** Whether a `client_id` is a CIMD one. Registered clients have UUIDs, which never start so. */
export const isClientIdUrl = (value: unknown): value is string => typeof value === 'string' && value.startsWith('https://');

/** A DNS name of the public internet, written in lower case: labels, a dot between them, a last one that is not a number. */
function isPublicName(host: string): boolean {
  if (host.length > 253 || !host.includes('.')) return false;
  const labels = host.split('.');
  if (!labels.every((label) => LABEL.test(label))) return false;
  if (!/[a-z]/.test(labels[labels.length - 1])) return false;
  return !NOT_PUBLIC_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * The identifier as a URL, or why it is refused. `ownHosts` are this server's own (the issuer's, the MCP
 * resource's, the consent page's): an identifier there would make the server fetch itself, and could pass for it.
 * `listedHosts`, when given, are the only hosts whose documents may be read (decision D2, (b)): compared exactly,
 * a subdomain is not its parent. An identifier off the list costs no fetch, so nobody can spend the fetches.
 */
export function parseClientIdUrl(value: string, ownHosts: string[], listedHosts?: readonly string[]): ClientIdUrl {
  const refuse = (reason: ClientIdUrlRefusal): ClientIdUrl => ({ ok: false, reason });
  if (typeof value !== 'string') return refuse('not_a_string');
  if (value.length > MAX_CLIENT_ID_LENGTH) return refuse('too_long');
  if (!value.startsWith('https://')) return refuse('not_https');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refuse('not_a_url');
  }
  if (url.protocol !== 'https:') return refuse('not_https');
  if (url.username || url.password) return refuse('credentials');
  if (url.port) return refuse('port');
  // The text itself, not the parsed parts: a bare `?` or `#` at the end parses to nothing.
  if (value.includes('?')) return refuse('query');
  if (value.includes('#')) return refuse('fragment');
  if (url.pathname === '/' || url.pathname === '') return refuse('no_path');
  // An address in any notation: the parser has already turned `2130706433`, `0x7f.1` and the like into dots.
  if (isIP(url.hostname) !== 0 || url.hostname.startsWith('[')) return refuse('host_is_address');
  if (!isPublicName(url.hostname)) return refuse('host_not_public_name');
  if (ownHosts.some((host) => host.toLowerCase() === url.hostname)) return refuse('own_host');
  // The identifier is compared as a string (the draft's §3: never normalised): one the parser would write
  // differently (an upper-case host, the default port, a dot segment plain or encoded, a space) is not one.
  if (url.href !== value) return refuse('rewritten');
  if (listedHosts && !listedHosts.includes(url.hostname)) return refuse('host_not_listed');
  return { ok: true, url };
}
