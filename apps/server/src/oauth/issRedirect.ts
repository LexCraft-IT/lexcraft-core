import type { RequestHandler, Response } from 'express';
import type { OAuthConfig } from './config';

/** Responses whose redirect goes to a page of ours (the consent page), not back to the client. */
const ownPage = new WeakSet<Response>();

/** Sends the browser to a page of ours: not an authorization response, so it carries no `iss`. */
export function redirectToOwnPage(res: Response, url: string): void {
  ownPage.add(res);
  res.redirect(302, url);
}

/** The redirect target with `iss` set to the issuer: once, replacing any `iss` the target already had. */
export function withIss(target: string, issuer: string): string {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return target;
  }
  url.searchParams.set('iss', issuer);
  return url.href;
}

/**
 * RFC 9207 §2: every authorization response carries `iss`, error responses included, and the metadata says so
 * (`authorization_response_iss_parameter_supported`). A client of MCP 2026-07-28 rejects a response without it.
 *
 * Mounted in front of the SDK's authorize handler, which writes some redirects by itself (a request of the wrong
 * shape, an unexpected failure) and knows nothing of `iss`: whatever is redirected to a client from this route gets
 * it here, exactly the metadata's `issuer`. Only `redirectToOwnPage` is left as it is.
 */
export function issOnAuthorizationResponses(config: OAuthConfig): RequestHandler {
  return (_req, res, next) => {
    const redirect = res.redirect.bind(res) as (...args: unknown[]) => void;
    res.redirect = ((...args: unknown[]): void => {
      if (ownPage.has(res)) return redirect(...args);
      // Express takes (url) or (status, url): the target is the argument that is a string.
      return redirect(...args.map((arg) => (typeof arg === 'string' ? withIss(arg, config.issuer) : arg)));
    }) as Response['redirect'];
    next();
  };
}
