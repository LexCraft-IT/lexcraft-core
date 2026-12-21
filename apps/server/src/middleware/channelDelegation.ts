import type { Request } from 'express';

/**
 * The desktop app's AI applications, on the study routes (T216, spec 2026-12-21-local-mcp-sources-design §3). Online a
 * connected application is `req.delegation`, set from its exchanged token (`delegated.ts`): the study dossiers only, its
 * deletions to the trash with its name, its notes proposed, never another kind of dossier. In the desktop app the same
 * application comes through the AI applications' channel (`local/mcp.ts`), which marks the request object itself — no
 * header can — and says, for the study routes only, which connection it is and what the lawyer let it do. From that
 * mark, and only in local mode, `authenticate` gives the request the same `req.delegation`, so the study routes treat it
 * exactly as they treat a connected application online. Work's routes never carry it (`work/author.ts` reads the mark
 * for its own log).
 */
const MCP_REQUEST = Symbol.for('lexcraft.mcp.request');

/** What the channel writes on a study route's request: the connection, its application, its access. */
export interface ChannelStudyMark {
  connectionId: string;
  client: string;
  access: 'full' | 'read';
}

/** How an application is named where the user sees who added or deleted something. */
const CLIENT_NAMES: Readonly<Record<string, string>> = {
  'claude-desktop': 'Claude (app)',
  'claude-code': 'Claude Code',
};
const OTHER_CLIENT = 'App AI collegata';

/** The scopes a channel connection holds on the study routes: what the online consent page would grant. */
const READ_SCOPES = ['dossier:read', 'dossier:text'];
const FULL_SCOPES = [...READ_SCOPES, 'dossier:write', 'content:delete'];

/** The delegation of a study route's request the channel let through, or null: online, and for any other request. */
export function channelDelegation(req: Request): NonNullable<Request['delegation']> | null {
  if (process.env.LEXCRAFT_MODE !== 'local') return null;
  const mark = (req as unknown as Record<symbol, unknown>)[MCP_REQUEST];
  if (typeof mark !== 'object' || mark === null) return null;
  const study = (mark as { study?: unknown }).study;
  if (typeof study !== 'object' || study === null) return null;
  const { connectionId, client, access } = study as Partial<ChannelStudyMark>;
  if (typeof connectionId !== 'string' || typeof client !== 'string' || (access !== 'full' && access !== 'read')) return null;
  return {
    // Plain columns where they are kept (the trash, the entries' provenance): no grant table behind them locally.
    grantId: `mcp:${connectionId}`,
    clientId: `mcp:${client}`,
    clientName: CLIENT_NAMES[client] ?? OTHER_CLIENT,
    scopes: access === 'full' ? FULL_SCOPES : READ_SCOPES,
    // The lawyer's own computer and his own connection: what the dossier holds is read whole, as Work's rows are.
    readsNotes: true,
    readsTexts: true,
    // A practice's acts are not on these routes.
    readsActs: false,
  };
}
