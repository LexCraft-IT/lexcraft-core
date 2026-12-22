import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { isRegistrableRedirectUri } from '../redirectUri';
import { MAX_REDIRECT_URIS, cleanClientName } from '../registration';

/**
 * What a CIMD client's metadata document may say (spec 2026-12-05-mcp-2026-07-28-design, §5.3;
 * draft-ietf-oauth-client-id-metadata-document-03, §4 and §5). The document is a stranger's text. What is kept of
 * it is only what the server needs, and each part is held to the rule dynamic registration holds it to:
 *
 * - `client_id` is exactly the address the document was fetched from, as a string;
 * - `redirect_uris`, one to five: a loopback address over plain HTTP, or an HTTPS callback of the allow-list.
 *   CIMD does not widen where a code may be sent;
 * - `client_name`, cleaned of what could show the consent page one thing and mean another;
 * - a client that can work as a public one (`none`): the server verifies no client assertion, and a document
 *   must not carry a secret;
 * - nothing else: not `software_id` (a CIMD client can never say it is the desktop app, which registers only by
 *   dynamic registration), not `scope`, not a key, not any address to fetch.
 */

export type DocumentRefusal =
  | 'not_json'
  | 'not_an_object'
  | 'client_id_mismatch'
  | 'client_name'
  | 'redirect_uris'
  | 'client_secret'
  | 'auth_method'
  | 'grant_types'
  | 'response_types';

export type DocumentOutcome = { ok: true; client: OAuthClientInformationFull } | { ok: false; reason: DocumentRefusal };

/** The document's own property, never one it inherits: `__proto__` in JSON is a key like any other. */
const own = (document: object, key: string): unknown => (Object.prototype.hasOwnProperty.call(document, key) ? (document as Record<string, unknown>)[key] : undefined);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');

export function clientFromDocument(clientId: string, body: string, allowedRedirectUris: string[]): DocumentOutcome {
  const refuse = (reason: DocumentRefusal): DocumentOutcome => ({ ok: false, reason });
  let document: unknown;
  try {
    document = JSON.parse(body);
  } catch {
    return refuse('not_json');
  }
  if (!document || typeof document !== 'object' || Array.isArray(document)) return refuse('not_an_object');

  if (own(document, 'client_id') !== clientId) return refuse('client_id_mismatch');

  const name = own(document, 'client_name');
  const clientName = typeof name === 'string' ? cleanClientName(name) : undefined;
  if (!clientName) return refuse('client_name');

  const uris = own(document, 'redirect_uris');
  if (!strings(uris)) return refuse('redirect_uris');
  const redirectUris = [...new Set(uris)];
  if (redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) return refuse('redirect_uris');
  if (!redirectUris.every((uri) => isRegistrableRedirectUri(uri, allowedRedirectUris))) return refuse('redirect_uris');

  if (own(document, 'client_secret') !== undefined || own(document, 'client_secret_expires_at') !== undefined) return refuse('client_secret');

  // The draft's §5: the plural is the one that counts; the singular is read only without it; neither means `none`.
  const methods = own(document, 'token_endpoint_auth_methods_supported');
  const method = own(document, 'token_endpoint_auth_method');
  if (methods !== undefined) {
    if (!strings(methods) || !methods.includes('none')) return refuse('auth_method');
  } else if (method !== undefined && method !== 'none') {
    return refuse('auth_method');
  }

  const grants = own(document, 'grant_types');
  if (grants !== undefined && (!strings(grants) || !grants.includes('authorization_code'))) return refuse('grant_types');
  const responses = own(document, 'response_types');
  if (responses !== undefined && (!strings(responses) || !responses.includes('code'))) return refuse('response_types');

  return {
    ok: true,
    client: {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
  };
}
