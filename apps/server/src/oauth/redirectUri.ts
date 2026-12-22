/**
 * The redirect URI rules of spec section 4.2.
 *
 * A registered URI is matched exactly, except on a loopback host, where the
 * port is free (RFC 8252 §7.3: a native client such as Claude Code listens on a
 * port the system gives it, a new one each session). Scheme, host, path and
 * query must still match; `localhost` and `127.0.0.1` are not interchangeable.
 * A fragment or credentials in the requested URI are never accepted, whatever
 * is registered.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function parse(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

const isLoopback = (url: URL): boolean => url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);

/** A control character or half a surrogate pair: the URL parser drops some of them silently, and the database stores neither. */
const UNWRITABLE = /[\p{Cc}\p{Cs}]/u;

export function matchesRedirectUri(registered: string[], requested: string): boolean {
  // What reaches this rule comes from a request, where a parameter given twice is an array: an array of one
  // registered URI would parse, and match, as that URI. Only a string is ever compared.
  if (typeof requested !== 'string' || UNWRITABLE.test(requested)) return false;
  const req = parse(requested);
  // `includes('#')`, not `req.hash`: a bare `#` at the end parses to an empty fragment.
  if (!req || requested.includes('#') || req.username || req.password) return false;
  return registered.some((uri) => {
    if (uri === requested) return true;
    const reg = parse(uri);
    if (!reg || !isLoopback(reg) || !isLoopback(req)) return false;
    return req.hostname === reg.hostname && req.pathname === reg.pathname && req.search === reg.search;
  });
}

/**
 * Whether dynamic registration accepts this redirect URI: a plain-HTTP loopback
 * address, or an HTTPS address on the configured allow-list, exactly.
 */
export function isRegistrableRedirectUri(uri: string, allowList: string[]): boolean {
  if (typeof uri !== 'string' || UNWRITABLE.test(uri)) return false;
  const url = parse(uri);
  if (!url || url.hash || url.username || url.password) return false;
  if (isLoopback(url)) return true;
  return url.protocol === 'https:' && allowList.includes(uri);
}

/** The desktop app's redirect URI (G-659): plain HTTP on 127.0.0.1, any port, no credentials, query or fragment. */
export function isDesktopRedirectUri(uri: string): boolean {
  const url = parse(uri);
  return Boolean(url && url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.username && !url.password && !url.search && !url.hash);
}
