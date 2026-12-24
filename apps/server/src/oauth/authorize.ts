import type { RequestHandler, Response } from 'express';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidRequestError,
  InvalidScopeError,
  InvalidTargetError,
  OAuthError,
  ServerError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { prisma } from '../lib/prisma';
import { DELETE_SCOPE, DESKTOP_SCOPES, IGNORED_SCOPES, SCOPES, SOURCES_SCOPE, isDesktopClient, type OAuthConfig } from './config';
import { redirectToOwnPage } from './issRedirect';
import { matchesRedirectUri } from './redirectUri';

export const AUTHORIZATION_REQUEST_LIFETIME_MS = 10 * 60 * 1000;

/** The canonical form a resource URI is compared in. */
export const canonicalResource = (uri: string): string => new URL(uri).href;

/**
 * The scopes a request asks for, checked against the supported ones. No scope
 * means every scope of the phase; `offline_access` is accepted and dropped.
 */
export function requestedScopes(scopes: string[] | undefined): string[] {
  const asked = (scopes ?? []).filter((scope) => scope && !IGNORED_SCOPES.has(scope));
  const unknown = asked.filter((scope) => !(SCOPES as readonly string[]).includes(scope));
  if (unknown.length > 0) throw new InvalidScopeError(`unsupported scope: ${unknown.join(' ')}`);
  // No scope asked, or only deletion (which needs reading and is offered apart): read and write.
  // Deletion is never implied; the consent page offers it apart.
  const readAndWrite = SCOPES.filter((scope) => scope !== DELETE_SCOPE);
  if (asked.every((scope) => scope === DELETE_SCOPE)) return [...readAndWrite, ...new Set(asked)];
  return [...new Set(asked)];
}

/**
 * The scopes of a desktop request (G-659): the sources' scope, always, the community's glosse read-only if asked, and
 * publishing in the community (G-850) if asked, which the consent page then offers as a box and never grants by itself;
 * anything else is refused, so the desktop app can never be granted a permission over the user's data.
 */
export function requestedSourcesScopes(scopes: string[] | undefined): string[] {
  const asked = (scopes ?? []).filter((scope) => scope && !IGNORED_SCOPES.has(scope));
  const other = asked.filter((scope) => !(DESKTOP_SCOPES as readonly string[]).includes(scope));
  if (other.length > 0) throw new InvalidScopeError(`unsupported scope for the desktop app: ${other.join(' ')}`);
  return DESKTOP_SCOPES.filter((scope) => scope === SOURCES_SCOPE || asked.includes(scope));
}

const refuse = (res: Response, why: string): void => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(400).json(new InvalidRequestError(why).toResponseObject());
};
const refuseRedirectUri = (res: Response): void => refuse(res, 'Unregistered redirect_uri');

/**
 * This server's redirect URI rule (`oauth/redirectUri.ts`), applied before the SDK's authorize handler sees the
 * request. The SDK checks the redirect URI by a looser comparison of its own (the port free on a loopback host over
 * any scheme; a fragment and credentials not looked at), and when the rest of the request is of the wrong shape it
 * redirects there by itself, before `beginAuthorization` is ever called. A URI the rule refuses must never be
 * followed: it is answered here, 400 and no `Location`, as the SDK answers one it refuses itself.
 *
 * A `client_id` or a `redirect_uri` that is not one string (given twice it is an array, as `name[key]=…` an object)
 * is refused here, before anything is compared or read. A missing one and an unknown client are left to the SDK,
 * which answers them without a redirect; with no `redirect_uri` it falls back to the client's one registered URI,
 * which the rule accepts by definition.
 */
export function refuseUnregisteredRedirect(clients: OAuthRegisteredClientsStore): RequestHandler {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'POST') return next();
    const params = ((req.method === 'POST' ? req.body : req.query) ?? {}) as Record<string, unknown>;
    const { client_id: clientId, redirect_uri: redirectUri } = params;
    const once = (value: unknown): value is string | undefined => value === undefined || typeof value === 'string';
    if (!once(clientId) || !once(redirectUri)) return refuse(res, 'client_id and redirect_uri must each be given once');
    if (clientId === undefined || redirectUri === undefined) return next();
    // The second argument, not a `.catch`: the 500 is for a failed look-up only, never for what runs after `next()`.
    void Promise.resolve()
      .then(() => clients.getClient(clientId))
      .then(
        (client) => {
          if (!client || matchesRedirectUri(client.redirect_uris, redirectUri)) return next();
          refuseRedirectUri(res);
        },
        () => {
          res.setHeader('Cache-Control', 'no-store');
          res.status(500).json(new ServerError('Internal Server Error').toResponseObject());
        },
      );
  };
}

/**
 * `GET /oauth/authorize`, after the SDK's handler has checked the client, the
 * redirect URI and an S256 challenge. It never issues a code: it stores the
 * request for ten minutes and sends the browser to the consent page. A client
 * library that requests the URL once before opening the browser (LibreLex's
 * does) therefore leaves only an unclaimed request behind, which expires.
 *
 * A redirect URI this server's rule refuses never gets here
 * (`refuseUnregisteredRedirect` runs first); it is checked again all the
 * same, and answered with a 400 and no `Location`. Every other refusal is an
 * error redirect that carries `iss` (set here, and for the SDK's own
 * redirects by `oauth/issRedirect.ts`).
 */
export async function beginAuthorization(
  config: OAuthConfig,
  client: OAuthClientInformationFull,
  params: AuthorizationParams,
  res: Response,
): Promise<void> {
  if (!matchesRedirectUri(client.redirect_uris, params.redirectUri)) {
    // Answered, never thrown: the SDK's handler turns whatever is thrown from here into a redirect to this URI,
    // which its own, looser comparison has already let through.
    refuseRedirectUri(res);
    return;
  }
  let scopes: string[];
  try {
    if (!params.resource) throw new InvalidRequestError('resource is required (RFC 8707)');
    // Two resources, each for its own clients (G-659): the MCP server for connected applications, the sources for the
    // desktop app alone. Neither kind of client may ask for the other's.
    const desktop = isDesktopClient(client);
    const wanted = params.resource.href;
    if (wanted === canonicalResource(config.sourcesResource)) {
      if (!desktop) throw new InvalidTargetError('the sources are read only by the LexCraft desktop app');
      scopes = requestedSourcesScopes(params.scopes);
    } else if (wanted === canonicalResource(config.resource)) {
      if (desktop) throw new InvalidTargetError('the LexCraft desktop app reads the sources, not the MCP server');
      scopes = requestedScopes(params.scopes);
    } else {
      throw new InvalidTargetError('resource is not served by this authorization server');
    }
  } catch (error) {
    if (!(error instanceof OAuthError)) throw error;
    // Answered here, with `iss`: RFC 9207 wants it on error responses too, and
    // the metadata says it is always there. (What the SDK redirects by itself
    // gets it from `oauth/issRedirect.ts`.)
    const redirect = new URL(params.redirectUri);
    redirect.searchParams.set('error', error.errorCode);
    redirect.searchParams.set('error_description', error.message);
    if (params.state) redirect.searchParams.set('state', params.state);
    redirect.searchParams.set('iss', config.issuer);
    res.redirect(302, redirect.href);
    return;
  }

  const request = await prisma.oAuthAuthorizationRequest.create({
    data: {
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state ?? null,
      scopes,
      resource: params.resource.href,
      expiresAt: new Date(Date.now() + AUTHORIZATION_REQUEST_LIFETIME_MS),
    },
  });
  const consent = new URL(config.consentUrl);
  consent.searchParams.set('request', request.id);
  redirectToOwnPage(res, consent.href);
}
