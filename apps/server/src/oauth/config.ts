/**
 * The authorization server's settings (MCP spike, spec section 4). Read from
 * the environment once; `readOAuthConfig` takes any environment so tests can
 * build a router with other values.
 */

// `dossier:text` (D7b, G2 and G7 decided by the owners on 25 October 2026): the text of a dossier's norms and
// decisions leaves through MCP, for one tool only; a grant made before has it only once the user connects again.
// Since G-381 (b), 29 October 2026, the text of the user's dossier notes leaves under it too, but only for a grant
// approved with the words that name the notes (`NOTES_CONSENT_VERSION`); since LC56 the text of the acts uploaded to a
// case, only for a grant approved with the words that name them (`TEXT_CONSENT_VERSION`).
// `lingo:courses:*` (Percorsi, A1; G-371, G-372, G-379): worded in the one consent, never a consent of their own.
// `lingo:traces:read` (exam traces and the correction guide, spec 2026-12-03-learn-exam-traces-design, part 1a): the
// same, one consent. It is offered as soon as the core is released, whatever the switch `lingo_traces` says.
export const SCOPES = [
  'dossier:read', 'dossier:write', 'dossier:text', 'lingo:cards:read', 'lingo:cards:write', 'lingo:courses:read', 'lingo:courses:write',
  'lingo:traces:read', 'content:delete',
] as const;
export type Scope = (typeof SCOPES)[number];

/**
 * The version of the words of `dossier:text` on the consent page (`SCOPE_LABELS`), stored on a grant when the user
 * approves a request for that scope (`oauth_grants.text_consent_version`). 1: «… e le tue note» (G-381 (b)); the
 * migration gave 1 to the grants that already held the scope (G-385: no active users yet). 2: «… le tue note e il
 * testo degli atti delle tue pratiche, con i dati personali che contengono» (LC56, 16 November 2026; words by Brandeis). A grant under 1 does not receive the text of
 * the user's notes, a grant under 2 the text of a case's acts, until the user connects again.
 * Change the words in a way that widens what leaves, and this number goes up with them.
 */
export const TEXT_SCOPE = 'dossier:text';
export const TEXT_CONSENT_VERSION = 2;
/** The first words that named the notes: a grant approved with them still reads the notes. */
export const NOTES_CONSENT_VERSION = 1;

/**
 * The permission to delete through a connected application (MCP second round,
 * spec §4.2): granted only when the user ticks it, switchable per connection,
 * and read live from the grant, never from the token.
 */
export const DELETE_SCOPE = 'content:delete';

/** The token's scopes with deletion read live from the grant: switching it takes effect on the next call. */
export function effectiveScopes(tokenScopes: string[], grantScopes: string[]): string[] {
  const rest = tokenScopes.filter((scope) => scope !== DELETE_SCOPE && grantScopes.includes(scope));
  return grantScopes.includes(DELETE_SCOPE) ? [...rest, DELETE_SCOPE] : rest;
}

/**
 * The desktop app's reading of the sources (G-659, spec 2026-12-03-desktop-sources-token): its own resource and its one
 * scope, never offered to MCP clients and never listed in `scopes_supported` (a client that asks for every listed scope
 * would then be refused). A token of this resource works in one place only, the ingress's question before a source
 * request (GET /api/auth/verify, middleware/scrapeGate.ts), within the user's quota.
 */
export const SOURCES_SCOPE = 'sources:read';
/**
 * The desktop app's second scope (G-659, Guglielmo: «no io voglio le glosse anche nell'app»): reading the community's
 * glosse on an article and, since G-677, the Forum's Community feed, and nothing else. Accepted only on the GET routes
 * of `DESKTOP_COMMUNITY_READ` (middleware/desktopToken.ts), never on a write; granted only to the desktop app, with the
 * sources' resource.
 */
export const COMMUNITY_READ_SCOPE = 'community:read';
/**
 * The desktop app's third scope (G-850, spec 2026-12-22-app-community-writes-design): publishing in the community from
 * the reader. Accepted only on `DESKTOP_COMMUNITY_WRITE` (middleware/desktopToken.ts), and read live on the grant at every
 * use, so a withdrawal holds from the next call. The app may ask for it; only the box ticked on the consent page grants it.
 */
export const COMMUNITY_WRITE_SCOPE = 'community:write';
/** Every scope the desktop app may hold. */
export const DESKTOP_SCOPES = [SOURCES_SCOPE, COMMUNITY_READ_SCOPE, COMMUNITY_WRITE_SCOPE] as const;

/** The `software_id` the desktop app registers with (RFC 7591), one client per device: what marks a client as the app. */
export const DESKTOP_SOFTWARE_ID = 'it.lexcraft.app';
/** A desktop access token lives ten minutes; its refresh token rotates at every use (`exchangeRefresh`). */
export const SOURCES_ACCESS_TOKEN_LIFETIME_MS = 10 * 60 * 1000;

/** Whether a registered client is the desktop app (its own word: every client is public, nobody vouches for it). */
export const isDesktopClient = (client: { software_id?: string }): boolean => client.software_id === DESKTOP_SOFTWARE_ID;

// Asked for by clients that read `scopes_supported` as the list to request
// (or by habit): refresh tokens are always issued, so it is accepted and dropped.
export const IGNORED_SCOPES = new Set(['offline_access']);

export interface OAuthConfig {
  /** The `issuer`, exactly as the metadata and the `iss` parameter carry it. */
  issuer: string;
  /** The MCP server's canonical URI: the resource and token audience of every client but the desktop app. */
  resource: string;
  /** The desktop app's resource (G-659): the sources, read through the ingress with the user's account. */
  sourcesResource: string;
  /** The audience of exchanged tokens: the API, never the MCP server. */
  apiAudience: string;
  /** The web page that shows the consent; the request id is appended as `?request=`. */
  consentUrl: string;
  /** HTTPS redirect URIs a client may register besides loopback ones. */
  allowedRedirectUris: string[];
  /** Dynamic registrations allowed per address per hour. */
  registrationsPerHour: number;
  /**
   * Whether a client may identify itself by the HTTPS address of its metadata document (CIMD, `oauth/cimd/`),
   * beside dynamic registration. Off, such a client does not exist and the metadata does not announce the feature.
   * Clients already stored keep their grants either way: the switch decides new sign-ins.
   */
  cimdEnabled: boolean;
  /**
   * The hosts whose metadata documents may be read (decision D2, (b), Guglielmo 21 Dec 2026), exact names; `'any'`
   * for any public host (D2, (a)). Unset: `DEFAULT_CIMD_HOSTS`.
   */
  cimdHosts: readonly string[] | 'any';
  /**
   * Requests per address per 15 minutes on authorize, token and revoke; unset
   * keeps the SDK's defaults (100, 50, 50). Introspection and the token
   * exchange, which the MCP server calls for every user from one address,
   * have a much higher ceiling of their own.
   */
  requestsPer15Minutes?: number;
}

/**
 * The HTTPS callbacks of the hosted AI applications, each read on its maker's documentation (T214, 21 December 2026).
 * A code is only ever sent to one of these exact addresses, and only after the user's consent:
 * - Claude (claude.ai, the desktop and mobile apps), verified 2 October 2026;
 * - ChatGPT: its stable callback, the one it uses with an authorization server that announces RFC 9207's `iss`, as
 *   ours does (`authorization_response_iss_parameter_supported`);
 * - VS Code: it registers both its bounce pages, stable and Insiders, together with its loopback addresses
 *   (microsoft/vscode#278512), so a registration without either was refused as a whole. The bounce page sends the
 *   browser on to the editor; how it checks that destination is not published (vscode.dev is not open source).
 */
export const DEFAULT_ALLOWED_REDIRECT_URIS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://vscode.dev/redirect',
  'https://insiders.vscode.dev/redirect',
];

/**
 * The hosts of the clients that identify themselves by a metadata document today, each read on its maker's
 * documentation (T214, 21 December 2026): Claude (claude.ai and Claude Code), VS Code (stable and Insiders),
 * ChatGPT. Another client registers dynamically, as before; adding its host here is one line.
 */
export const DEFAULT_CIMD_HOSTS: readonly string[] = ['claude.ai', 'vscode.dev', 'insiders.vscode.dev', 'chatgpt.com'];

/** `OAUTH_CIMD_HOSTS`: a comma-separated list of exact host names, or `*` for any public host. */
function cimdHosts(value: string | undefined): readonly string[] | 'any' {
  if (value?.trim() === '*') return 'any';
  // Empty is unset: the default, never a list that refuses everyone.
  return list(value?.trim() ? value : undefined, DEFAULT_CIMD_HOSTS.join(',')).map((host) => host.toLowerCase());
}

const list = (value: string | undefined, fallback: string): string[] =>
  (value ?? fallback)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

export function readOAuthConfig(env: NodeJS.ProcessEnv): OAuthConfig {
  const issuer = (env.OAUTH_ISSUER || 'http://localhost:3001').replace(/\/+$/, '');
  return {
    issuer,
    apiAudience: env.OAUTH_API_AUDIENCE || `${issuer}/api`,
    resource: env.OAUTH_MCP_RESOURCE || 'http://localhost:3002/mcp',
    sourcesResource: env.OAUTH_SOURCES_RESOURCE || `${issuer}/sources`,
    consentUrl: env.OAUTH_CONSENT_URL || 'http://localhost:5173/connect',
    allowedRedirectUris: list(env.OAUTH_ALLOWED_REDIRECT_URIS, DEFAULT_ALLOWED_REDIRECT_URIS.join(',')),
    registrationsPerHour: parseInt(env.OAUTH_REGISTRATIONS_PER_HOUR || '10', 10),
    cimdEnabled: env.OAUTH_CIMD_ENABLED === 'true',
    cimdHosts: cimdHosts(env.OAUTH_CIMD_HOSTS),
    requestsPer15Minutes: env.OAUTH_REQUESTS_PER_15_MINUTES ? parseInt(env.OAUTH_REQUESTS_PER_15_MINUTES, 10) : undefined,
  };
}

export const oauthConfig = readOAuthConfig(process.env);

/** An endpoint's absolute URL under the issuer. */
export const endpoint = (config: OAuthConfig, path: string): string => `${config.issuer}${path}`;
