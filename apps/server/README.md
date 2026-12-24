# LexCraft's server

Accounts, study dossiers, notes, the Forum, Learn, the OAuth server for connected applications and the gateway to MERL-T: Node 24, Express, TypeScript, Prisma, PostgreSQL. The same code, on an encrypted SQLite file, is the desktop app's local server. Legal texts are read by the Python API ([`services/visualex`](../../services/visualex)).

## Start it

From the repository root, `./start.sh` prepares and starts everything ([setup](../../docs/setup.md)). To run the server alone, and for its variables, commands, routes and authentication, see [the server's guide](../../docs/backend/node_backend.md).

```bash
npm run dev        # http://localhost:3001
npm run build
npm test           # on a test database of its own
```

## The database

- **Do not reset the development database**: it holds real accounts, dossiers and notes. To go back to a known state restore a backup ([`scripts/datakit/README.md`](../../scripts/datakit/README.md)); to start from nothing use a throwaway stack ([setup](../../docs/setup.md), «Two stacks on one machine»).
- **A migration is written by hand**, in `prisma/migrations/<timestamp>_<name>/migration.sql`, then applied with `npx prisma migrate deploy` and `npx prisma generate`. Never `npx prisma migrate dev`: on any drift it offers to empty the database, and an agent can accept. The shared Claude Code hook refuses it.
- The rules, and the desktop app's twin schema, are in [`docs/server/database.md`](../../docs/server/database.md).

## Read next

[Rules of the area](CLAUDE.md) · [The server by topic](../../docs/server/) · [Architecture](../../docs/architecture.md) · [Deployment](../../docs/deployment.md)

## Licence

[Mozilla Public License 2.0](../../LICENSE)
