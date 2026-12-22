import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { metadataHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/metadata.js';
import { clientRegistrationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import { authorizationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { tokenHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/token.js';
import { revocationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js';
import { TooManyRequestsError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthConfig } from '../oauth/config';
import { refuseUnregisteredRedirect } from '../oauth/authorize';
import { cimdClients, createCimdResolver, type CimdDeps } from '../oauth/cimd/resolver';
import { authorizationServerMetadata } from '../oauth/metadata';
import { issOnAuthorizationResponses } from '../oauth/issRedirect';
import { createOAuthProvider } from '../oauth/provider';
import { createIntrospectionHandler } from '../oauth/introspect';
import { createExchangeHandler } from '../oauth/exchange';
import { TOKEN_EXCHANGE_GRANT } from '../oauth/metadata';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/**
 * The authorization server's public endpoints (spec 4.1), mounted at the root
 * of the app. Built on the MCP SDK's handlers, one by one rather than through
 * its `mcpAuthRouter`, so the endpoints sit under `/oauth/` and the metadata is
 * ours (see `oauth/metadata.ts`). Each endpoint carries its own rate limit.
 */
export function createOAuthRouter(config: OAuthConfig, deps: { cimd?: CimdDeps } = {}): Router {
  const provider = createOAuthProvider(config);
  const cimd = createCimdResolver(config, deps.cimd);
  const perWindow = config.requestsPer15Minutes;
  const limit = perWindow === undefined ? {} : { rateLimit: { windowMs: 15 * MINUTE, max: perWindow } };
  const router = Router();

  router.use('/.well-known/oauth-authorization-server', metadataHandler(authorizationServerMetadata(config)));
  router.use(
    '/oauth/register',
    clientRegistrationHandler({
      clientsStore: provider.clientsStore,
      clientSecretExpirySeconds: 0,
      rateLimit: { windowMs: HOUR, max: config.registrationsPerHour },
    }),
  );
  router.use(
    '/oauth/authorize',
    // The SDK's own limit (100 per address per 15 minutes unless configured), taken out of its handler and put
    // first: the redirect rule below reads the client, and nothing reads the database before the limit.
    rateLimit({
      windowMs: 15 * MINUTE,
      max: perWindow ?? 100,
      standardHeaders: true,
      legacyHeaders: false,
      message: new TooManyRequestsError('You have exceeded the rate limit for authorization requests').toResponseObject(),
    }),
    // The endpoint itself, and nothing under it. The SDK's handler has a router of its own (another Express), which
    // takes `//` for `/`: a path such as `/oauth/authorize///` would reach it while this server's steps, below,
    // judged it by a path of their own. Nothing is left to judge.
    (req, res, next) => {
      if (req.path === '/') return next();
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).json({ error: 'not_found' });
    },
    express.urlencoded({ extended: false }),
    // A client identified by the address of its metadata document (CIMD) is read and stored here, or the request
    // ends here. The one place that fetches: everything after it, and every other endpoint, reads the stored client.
    cimdClients(config, cimd),
    // This server's redirect URI rule, before the SDK's handler can redirect anywhere by its own.
    refuseUnregisteredRedirect(provider.clientsStore),
    // `iss` on every authorization response, the SDK's own error redirects included (RFC 9207).
    issOnAuthorizationResponses(config),
    authorizationHandler({ provider, rateLimit: false }),
  );
  // The token exchange is ours (RFC 8693); every other grant goes to the SDK.
  const exchange = createExchangeHandler(config);
  router.post(
    '/oauth/token',
    express.urlencoded({ extended: false }),
    (req, _res, next) => (req.body?.grant_type === TOKEN_EXCHANGE_GRANT ? next() : next('route')),
    // The MCP server exchanges for every user from one address: a high ceiling.
    rateLimit({ windowMs: MINUTE, max: 1200, standardHeaders: true, legacyHeaders: false }),
    exchange,
  );
  router.use('/oauth/token', tokenHandler({ provider, ...limit }));
  router.use('/oauth/revoke', revocationHandler({ provider, ...limit }));
  router.post(
    '/oauth/introspect',
    // One caller (the MCP server) asking for every user: a high ceiling, as a
    // backstop against a misbehaving process rather than a quota.
    rateLimit({ windowMs: MINUTE, max: 1200, standardHeaders: true, legacyHeaders: false }),
    // Mounted before the app's body parsers (see app.ts); the SDK's handlers parse their own.
    express.urlencoded({ extended: false }),
    createIntrospectionHandler(config),
  );
  return router;
}
