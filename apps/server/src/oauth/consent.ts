import { prisma } from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';
import { COMMUNITY_CONSENT, COMMUNITY_CONSENT_VERSION } from './communityConsent';
import { COMMUNITY_READ_SCOPE, COMMUNITY_WRITE_SCOPE, DELETE_SCOPE, SOURCES_SCOPE, TEXT_CONSENT_VERSION, TEXT_SCOPE, isDesktopClient, type OAuthConfig } from './config';
import { randomSecret, sha256 } from './hash';
import { canonicalResource } from './authorize';
import { isClientIdUrl } from './cimd/url';
import { matchesRedirectUri } from './redirectUri';
import { cleanClientName } from './registration';

export const AUTHORIZATION_CODE_LIFETIME_MS = 60 * 1000;

/** What each scope lets an application do, as the consent page says it. */
export const SCOPE_LABELS: Record<string, string> = {
  // LexCraft (web) reaches study dossiers only (T170): the practices, their instructions and acts are the desktop app's.
  'dossier:read': 'Leggere i tuoi dossier di studio: i nomi e le norme e le sentenze che contengono',
  'dossier:write':
    'Creare dossier di studio, aggiungervi norme, sentenze e note e glossarne i passaggi come proposte che validi tu (non può modificare nulla; per eliminare serve il permesso qui sotto)',
  'dossier:text':
    'Leggere il testo delle norme e delle sentenze dei tuoi dossier di studio, per citarlo alla lettera, e le tue note, con quello che contengono: il testo arriva al fornitore dell’applicazione collegata',
  'lingo:cards:read': 'Leggere le tue schede di studio',
  'lingo:cards:write': 'Creare schede di studio, sempre come tue bozze personali',
  // Percorsi (A1, spec 2026-10-23 §10.6): they join this one consent (G-372), worded as the spec proposes.
  'lingo:courses:read': 'Leggere i tuoi percorsi di studio, i tuoi esiti e le tue segnalazioni',
  'lingo:courses:write': 'Creare percorsi di studio e aggiungervi moduli ed esami (non può modificare né cancellare nulla)',
  // Exam traces (spec 2026-12-03-learn-exam-traces-design, part 1a): the bank and the guide to the correction.
  'lingo:traces:read': 'Leggere le tracce d’esame di LexCraft e la guida alla correzione',
  [DELETE_SCOPE]: 'Eliminare dossier di studio, voci e schede (finiscono nel cestino per 30 giorni; ogni eliminazione ti chiede conferma)',
  // G-659: the desktop app's one permission. The words say what leaves the computer and what never does.
  [SOURCES_SCOPE]:
    'Cercare e leggere le fonti pubbliche (norme e sentenze) con il tuo account, dall’app LexCraft su questo computer: le parole che cerchi arrivano a LexCraft, come sul web; i dati delle tue pratiche restano sul computer',
  // G-659, glosse (b): reading only. Publishing is `community:write`, a box of its own (`communityConsent.ts`).
  [COMMUNITY_READ_SCOPE]: 'Leggere le glosse e le discussioni della comunità',
};

const hostOf = (uri: string): string => new URL(uri).hostname;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * For a client known by the address of its metadata document (CIMD): the host that publishes the document. It is
 * the one thing about such a client that it did not simply say of itself; the page shows it beside the name.
 * Null for a registered client.
 */
export const clientIdHost = (clientId: string): string | null => (isClientIdUrl(clientId) ? hostOf(clientId) : null);

/**
 * The pending request, as the consent page reads it. The first signed-in user
 * who opens it claims it; for anyone else it does not exist (404, not 403: a
 * request id must not tell a stranger that a flow is under way).
 */
export async function readAuthorizationRequest(requestId: string, userId: string) {
  const request = await claimable(requestId, userId);
  if (!request.userId) {
    const claimed = await prisma.oAuthAuthorizationRequest.updateMany({
      where: { id: requestId, userId: null },
      data: { userId },
    });
    if (claimed.count === 0) await claimable(requestId, userId); // claimed meanwhile: by this user, or 404
  }
  return {
    id: request.id,
    client: {
      name: request.client.clientName,
      redirectHost: hostOf(request.redirectUri),
      // Every client registered itself (RFC 7591) or published its own document (CIMD): nobody vouched for its name.
      registeredAutomatically: true,
      idHost: clientIdHost(request.clientId),
      // This request goes back to this computer: the code goes to whatever answers there, which a document's host
      // does not vouch for. The page says so for a CIMD client (MCP 2026-07-28, «Localhost Redirect URI Risks»).
      loopbackRedirect: LOOPBACK_HOSTS.has(hostOf(request.redirectUri)),
      // The desktop app (G-659), by its own word: the page names it as LexCraft on a computer, with the device's name.
      kind: isDesktopClient(request.client.metadata as { software_id?: string }) ? 'desktop' : 'mcp',
    },
    // Deletion is never one of the listed permissions: the page offers it apart, unticked (spec §4.2). The desktop app
    // (G-659) reads the sources and nothing else: it is never offered deletion.
    scopes: request.scopes.filter((scope) => !OFFERED_APART.has(scope)).map((scope) => ({ scope, label: SCOPE_LABELS[scope] ?? scope })),
    // Ticked when this user's live connection with this client already may delete: a reconnect (for a
    // new permission, say) keeps what the user chose unless they untick it (final review of the round).
    deletion: isDesktopClient(request.client.metadata as { software_id?: string })
      ? null
      : { label: SCOPE_LABELS[DELETE_SCOPE], granted: await alreadyMayDelete(userId, request.clientId, request.resource) },
    // Publishing in the community from the desktop app (G-851): offered apart, when the app asks for it, with the
    // approved words. Never ticked in advance, whatever the connection holds already: the page says nothing of it.
    community: asksToPublish(request) ? COMMUNITY_CONSENT : null,
    expiresAt: request.expiresAt,
  };
}

/** The permissions the page offers as a box of their own, never among those the connection brings by itself. */
const OFFERED_APART = new Set<string>([DELETE_SCOPE, COMMUNITY_WRITE_SCOPE]);

/** Whether this is the desktop app asking to publish: the sources' resource, whose requests only it can make. */
const asksToPublish = (request: { scopes: string[]; client: { metadata: unknown } }): boolean =>
  request.scopes.includes(COMMUNITY_WRITE_SCOPE) && isDesktopClient(request.client.metadata as { software_id?: string });

async function alreadyMayDelete(userId: string, clientId: string, resource: string): Promise<boolean> {
  const live = await prisma.oAuthGrant.findFirst({ where: { userId, clientId, resource, revokedAt: null }, select: { scopes: true } });
  return Boolean(live?.scopes.includes(DELETE_SCOPE));
}

async function claimable(requestId: string, userId: string) {
  const request = await prisma.oAuthAuthorizationRequest.findUnique({
    where: { id: requestId },
    include: { client: true },
  });
  if (!request || (request.userId && request.userId !== userId)) {
    throw new AppError(404, 'Richiesta di collegamento non trovata.');
  }
  if (request.decidedAt) throw new AppError(409, 'Questa richiesta di collegamento è già stata decisa.');
  if (request.expiresAt.getTime() <= Date.now()) {
    throw new AppError(410, 'La richiesta di collegamento è scaduta: riavvia il collegamento dall’applicazione.');
  }
  // Where the request goes back to must still be the client's. A registered client's list never changes; a CIMD
  // client's follows its document, which may have been read again since this request was stored.
  if (!matchesRedirectUri(request.client.redirectUris, request.redirectUri)) {
    throw new AppError(410, 'Questa richiesta di collegamento non è più valida: riavvia il collegamento dall’applicazione.');
  }
  return request;
}

/**
 * The user's decision. Single use: the request is marked decided in the same
 * conditional update that checks it is still open, still alive and theirs, so
 * two decisions racing produce one code. The answer is where the browser goes
 * next: the registered redirect URI with `code`, `state` and `iss` (RFC 9207,
 * exactly the metadata's issuer), or `error=access_denied`.
 */
export async function decideAuthorizationRequest(
  config: OAuthConfig,
  requestId: string,
  userId: string,
  approve: boolean,
  allowDelete = false,
  deviceName?: string,
  communityConsentVersion?: number,
): Promise<{ redirectTo: string }> {
  const request = await claimable(requestId, userId);
  // The box ticked on words that are no longer the current ones is no consent to these: nothing is decided.
  if (approve && communityConsentVersion !== undefined && communityConsentVersion !== COMMUNITY_CONSENT_VERSION) {
    throw new AppError(409, 'Il testo del permesso di pubblicare è cambiato: ricarica la pagina e rileggilo.', 'community_consent_stale');
  }
  const now = new Date();
  const taken = await prisma.oAuthAuthorizationRequest.updateMany({
    where: {
      id: requestId,
      decidedAt: null,
      expiresAt: { gt: now },
      OR: [{ userId: null }, { userId }],
    },
    data: { decidedAt: now, userId },
  });
  if (taken.count === 0) {
    await claimable(requestId, userId); // says why, when it can (expired, someone else's)
    throw new AppError(409, 'Questa richiesta di collegamento è già stata decisa.');
  }

  const redirect = new URL(request.redirectUri);
  if (request.state !== null) redirect.searchParams.set('state', request.state);
  redirect.searchParams.set('iss', config.issuer);
  if (!approve) {
    redirect.searchParams.set('error', 'access_denied');
    return { redirectTo: redirect.href };
  }

  // Whatever the client asked, deletion is what the user ticked on this page; never for the desktop app's sources
  // (G-659). Publishing in the community is the other box, the desktop app's alone.
  const sources = request.resource === canonicalResource(config.sourcesResource);
  const publishes = sources && asksToPublish(request) && communityConsentVersion === COMMUNITY_CONSENT_VERSION;
  const scopes = [
    ...request.scopes.filter((scope) => !OFFERED_APART.has(scope)),
    ...(allowDelete && !sources ? [DELETE_SCOPE] : []),
    ...(publishes ? [COMMUNITY_WRITE_SCOPE] : []),
  ];
  const code = randomSecret();
  // The user read the current words of the texts' permission on this page (G-381 (b)): the grant records which.
  const consents = {
    ...(scopes.includes(TEXT_SCOPE) ? { textConsentVersion: TEXT_CONSENT_VERSION } : {}),
    ...(publishes ? { communityConsentVersion: COMMUNITY_CONSENT_VERSION, communityConsentAt: now } : {}),
  };
  // The desktop app registers as «LexCraft — Mac» (G-679, D5): the lawyer may name the device here, as «App collegate»
  // will list it. Cleaned as a registration's name; an empty one keeps the name it has. Any other client keeps its own.
  const newName = isDesktopClient(request.client.metadata as { software_id?: string }) ? cleanClientName(deviceName) : undefined;
  await prisma.$transaction(async (tx) => {
    if (newName) {
      // A registration is per device, not per person: while another account holds a live connection on it, the name
      // stays, so nobody renames what someone else lists (the review of #848).
      const others = await tx.oAuthGrant.count({ where: { clientId: request.clientId, revokedAt: null, userId: { not: userId } } });
      if (others === 0) {
        const metadata = { ...(request.client.metadata as Record<string, unknown>), client_name: newName };
        await tx.oAuthClient.update({ where: { id: request.clientId }, data: { clientName: newName, metadata } });
      }
    }
    const live = await tx.oAuthGrant.findFirst({
      where: { userId, clientId: request.clientId, resource: request.resource, revokedAt: null },
    });
    const grant = live
      ? await tx.oAuthGrant.update({
          where: { id: live.id },
          // Read and write merge with what was granted before; deletion and publishing follow this decision.
          data: { scopes: [...new Set([...live.scopes.filter((scope) => !OFFERED_APART.has(scope)), ...scopes])], ...consents },
        })
      : await tx.oAuthGrant.create({
          data: { userId, clientId: request.clientId, scopes, resource: request.resource, ...consents },
        });
    await tx.oAuthAuthorizationCode.create({
      data: {
        codeHash: sha256(code),
        clientId: request.clientId,
        userId,
        grantId: grant.id,
        redirectUri: request.redirectUri,
        codeChallenge: request.codeChallenge,
        resource: request.resource,
        scopes,
        expiresAt: new Date(now.getTime() + AUTHORIZATION_CODE_LIFETIME_MS),
      },
    });
  });
  redirect.searchParams.set('code', code);
  return { redirectTo: redirect.href };
}
