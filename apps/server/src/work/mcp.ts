import crypto from 'node:crypto';
import { workDb } from './db';
import type { McpAccess, McpClient, McpConnectionRow, McpEventInput, McpStore } from '../local/mcp';

/**
 * The AI applications' connections and their events on the local file (spec
 * docs/superpowers/specs/2026-12-08-desktop-local-mcp-design.md §5, §8): `WorkMcpConnection`, `WorkMcpEvent`. Reached
 * from `src/local/` with a `require`, as the rest of `src/work/` is (`src/local/work.ts`).
 */
export function mcpStore(): McpStore {
  const live = { revokedAt: null };
  const row = (r: { id: string; client: string; access: string; createdAt: Date; lastUsedAt: Date | null }): McpConnectionRow => ({
    id: r.id,
    client: r.client as McpClient,
    access: r.access as McpAccess,
    createdAt: r.createdAt,
    lastUsedAt: r.lastUsedAt,
  });
  return {
    async grant(client, access, tokenHash, at) {
      return workDb.$transaction(async (tx) => {
        await tx.workMcpConnection.updateMany({ where: { client, ...live }, data: { revokedAt: at, version: { increment: 1 } } });
        return row(await tx.workMcpConnection.create({ data: { client, access, tokenHash } }));
      });
    },
    async findLive(tokenHash) {
      const found = await workDb.workMcpConnection.findFirst({ where: { tokenHash, ...live }, select: { id: true, client: true, access: true } });
      return found ? { id: found.id, client: found.client as McpClient, access: found.access as McpAccess } : null;
    },
    async touch(id, at) {
      await workDb.workMcpConnection.updateMany({ where: { id, ...live }, data: { lastUsedAt: at } });
    },
    async liveTokenHashes() {
      return (await workDb.workMcpConnection.findMany({ where: live, select: { tokenHash: true } })).map((row) => row.tokenHash);
    },
    async listLive() {
      return (await workDb.workMcpConnection.findMany({ where: live, orderBy: { createdAt: 'asc' } })).map(row);
    },
    async revoke(id, at) {
      return workDb.$transaction(async (tx) => {
        const found = await tx.workMcpConnection.findFirst({ where: { id, ...live }, select: { client: true } });
        if (!found) return null;
        await tx.workMcpConnection.update({ where: { id }, data: { revokedAt: at, version: { increment: 1 } } });
        return found.client as McpClient;
      });
    },
    countLive: () => workDb.workMcpConnection.count({ where: live }),
    async record(event: McpEventInput) {
      await workDb.workMcpEvent.create({
        data: {
          at: event.at,
          connectionId: event.connectionId,
          tool: event.tool,
          kind: event.kind,
          outcome: event.outcome,
          error: event.error ?? null,
          status: event.status ?? null,
          method: event.method ?? null,
          route: event.route ?? null,
          target: event.target ?? null,
          durationMs: event.durationMs ?? null,
        },
      });
    },
    deletesSince: (connectionId, since) =>
      // What went through, and what was left without an answer (it may have gone through).
      workDb.workMcpEvent.count({ where: { connectionId, kind: 'delete', at: { gte: since }, OR: [{ outcome: 'ok' }, { error: 'aborted' }] } }),
    async pipeName() {
      const kept = await workDb.$queryRaw<Array<{ value: string }>>`SELECT "value" FROM "_lexcraft_meta" WHERE "key" = 'mcp_pipe'`;
      if (kept.length === 1) return kept[0].value;
      const name = `\\\\.\\pipe\\lexcraft-mcp-${crypto.randomBytes(16).toString('hex')}`;
      await workDb.$executeRaw`INSERT OR IGNORE INTO "_lexcraft_meta" ("key", "value") VALUES ('mcp_pipe', ${name})`;
      const again = await workDb.$queryRaw<Array<{ value: string }>>`SELECT "value" FROM "_lexcraft_meta" WHERE "key" = 'mcp_pipe'`;
      return again[0].value;
    },
  };
}
