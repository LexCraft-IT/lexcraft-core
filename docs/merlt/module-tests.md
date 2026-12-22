# The MERL-T module: running it locally, and its tests

## Running

**In Docker (the supported path), from the repo root.** Only `services/merlt/data`
is mounted, so after any code change rebuild and recreate:

```bash
MERLT_ENABLED=true ./start.sh
docker compose -f infra/compose.yml --profile merlt build merlt-api merlt-worker
docker compose -f infra/compose.yml --profile merlt up -d --force-recreate merlt-api merlt-worker
```

**Locally** (developer mode, deps still in Docker):

```bash
python3.11 -m venv services/merlt/.venv
services/merlt/.venv/bin/pip install torch --index-url https://download.pytorch.org/whl/cpu
services/merlt/.venv/bin/pip install -e 'services/merlt[dev]'
MERLT_ENABLED=true MERLT_API_IN_DOCKER=false ./start.sh
```

In this mode `start.sh` runs `uvicorn merlt.app:app --reload` and a local
`rq worker merlt_ingest merlt_extract merlt_ner_train merlt_bulk`, from `MERLT_PYTHON`
(default `services/merlt/.venv/bin/python`).

The host ports, all bound to 127.0.0.1: postgres 5436, redis 6381, FalkorDB
6382, Qdrant 6343, api 8000, mcp-legal-it 8011. Inside the compose network the
services use their container ports (FalkorDB and Redis on 6379, Qdrant on 6333).

## Tests

CI (`.github/workflows/ci.yml`, job `merlt`, on `main`, `develop` and pull
requests into them) is the reference run. On Python 3.11 it:

1. installs CPU torch, then `pip install -e ".[dev]"`;
2. bootstraps a Postgres service with `init_db()`, `create_tables()` and
   `ensure_schema_additions()` — a database thrown away with the job, so it
   runs with `fsync`, `synchronous_commit` and `full_page_writes` off;
3. runs `python -m pytest tests/ -q -p no:cacheprovider`;
4. runs `python -m pytest tests/ -q -p no:cacheprovider -m integration`
   against a FalkorDB service (the image `infra/compose.yml` pins), with
   `FALKORDB_HOST` and `FALKORDB_PORT` set for that step only.

Tests marked `integration` need a live FalkorDB: `pyproject.toml` `addopts`
excludes them from a plain run. Run them with `-m integration` against a
disposable FalkorDB (`FALKORDB_HOST`, `FALKORDB_PORT`; the client's default
is `localhost:6380`), never the development graph. CI has only Postgres and
FalkorDB, so a test that needs another live service (Qdrant, Normattiva)
needs a marker of its own, kept out of CI.

Locally, from the venv. The DB-backed tests write rows, so point them at a
disposable database, never at the dev stack's data:

```bash
cd services/merlt
export ENRICHMENT_DATABASE_URL=postgresql+asyncpg://merlt:merlt@localhost:5436/merlt_test
export RLCF_DATABASE_URL=postgresql://merlt:merlt@localhost:5436/merlt_test
export RLCF_ASYNC_DATABASE_URL=postgresql+asyncpg://merlt:merlt@localhost:5436/merlt_test
export DATABASE_URL=postgresql://merlt:merlt@localhost:5436/merlt_test
.venv/bin/python -c "import asyncio
from merlt.storage.enrichment.database import init_db, create_tables
from merlt.storage.enrichment.schema_additions import ensure_schema_additions
async def main():
    await init_db(); await create_tables(); await ensure_schema_additions()
asyncio.run(main())"
.venv/bin/python -m pytest tests/ -q
```

(`merlt_test` must exist: `createdb -h localhost -p 5436 -U postgres -O merlt merlt_test` — the `merlt`
role cannot create databases; the superuser's password is `POSTGRES_PASSWORD` in `infra/.env`.)

**In a container:** `docker exec -w /app <stack>-merlt-api python -m pytest tests/ -q`,
where `<stack>` is a throwaway stack (`VISUALEX_STACK=… ` with its own ports,
see `infra/.env.example`), never the development one: the command runs against
that stack's own database, and the tests write rows. The Dockerfile copies
`tests/` and installs pytest; this works only while
`services/merlt/.dockerignore` does not exclude `tests/`.

**Test gotchas:**

- `merlt.api` re-exports every router under its module's name.
  `from merlt.api import graph_router` gives you the `APIRouter`, not the
  module. To patch module globals, use
  `importlib.import_module("merlt.api.graph_router")`.
- Tests that pin shared vocabularies (the systemic relation floor, for
  example) must import the source list, not copy it.
- `tests/unit/test_sources_golden.py` reads `conventions/sources/golden.json`
  and two of the API's files above `services/merlt`; inside a throwaway
  container mount `conventions/` and `services/visualex/visualex_api/tools/` at
  the same place above `/app`, or deselect it by name.
