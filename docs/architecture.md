# LexCraft architecture

How the parts fit together. The rules and the detail of each part are in its `CLAUDE.md` and in the topic files it lists; this page only draws the map.

## The parts

```mermaid
graph LR
    Web["Web app (React)<br/>apps/web/app"]
    AI["The user's AI application"]
    MCP["MCP server :3002<br/>apps/mcp"]
    Srv["Server (Express) :3001<br/>apps/server"]
    Api["Python API (Quart) :5000<br/>services/visualex"]
    PG[(PostgreSQL)]
    Files[("Cache and indices<br/>on disk")]
    Src["Public sources"]

    Web -->|/api| Srv
    Web -->|reading routes| Api
    AI -->|OAuth, Streamable HTTP| MCP
    MCP --> Srv
    Srv --> PG
    Srv -->|norms, decisions, citations| Api
    Api --> Files
    Api --> Src
```

| Part | Where | What it holds |
|---|---|---|
| **Web app** | `apps/web/`, submodule [lexcraft-web](https://github.com/LexCraft-IT/lexcraft-web) | React 19, TypeScript, Vite; Zustand for the state. The reader, the dossiers, the Forum, Learn |
| **Server** | [`apps/server/`](../apps/server/README.md) | Express, Prisma, Zod. Accounts and sessions, study dossiers, notes and highlights, the Forum, Learn, the OAuth server for connected applications, the MERL-T gateway |
| **Python API** | `services/visualex/` | Quart. Reads the sources and serves texts, trees, URNs, citations and searches. No accounts and no login of its own |
| **MCP server** | `apps/mcp/`, submodule [lexcraft-mcp](https://github.com/LexCraft-IT/lexcraft-mcp) | The tools an AI application uses on the user's account. No database: everything goes through the server |
| **Convention** | `conventions/`, submodule [lexcraft-contracts](https://github.com/LexCraft-IT/lexcraft-contracts) | How sources are named and cited, and the contract each part asserts instead of reading another's code |
| **citex** | a container, off by default (`CITEX_ENABLED`) | A model that finds the citations in public texts. Only the Python API reaches it ([api/citex.md](api/citex.md)) |
| **MERL-T** | [`services/merlt/`](../services/merlt/README.md), off by default | The legal knowledge graph: see [below](#merl-t-sidecar-optional-subsystem) |

The submodules are pinned: work on them happens in their own repositories (root `CLAUDE.md`, «The repositories the core pins»).

### The desktop app

[lexcraft-app](https://github.com/LexCraft-IT/lexcraft-app) runs this repository's server on the lawyer's computer, started from `apps/server/src/local/main.ts` on an encrypted SQLite file instead of PostgreSQL, and shows the web app in its window. Work, with the clients' practices, exists only there. The sources are read by the Python API on the same computer or through LexCraft online, as the lawyer chooses. The detail is in [server/local-server.md](server/local-server.md).

## The sources

The Python API has one reader per source, and asks each one gently: a minimum interval between requests, a pause when the source asks for it.

| Source | What is read |
|---|---|
| Normattiva | Italian legislation, in force or at a date |
| EUR-Lex and CELLAR | Acts of the Union with their recitals, and the decisions of its courts |
| SentenzeWeb (Italgiure) | Corte di cassazione |
| Corte costituzionale, open data | Its decisions and its massime |
| Giustizia amministrativa | Consiglio di Stato, C.G.A.R.S. and TARs |
| HUDOC | European Court of Human Rights |
| Garante privacy, CONSOB | Their measures |
| Portale del Massimario | The Massimario's reviews and volumes |

The hosts, and how far the list is enforced, are in [SECURITY.md](../SECURITY.md). Brocardi is no longer a source (D-078).

**The text is a contract.** Notes and highlights are pinned to the characters of the text served, so a reader may not change one (root `CLAUDE.md`, rule 23).

## How a request travels

In development Vite proxies `/api` to the server and the reading routes to the Python API. In production one ingress (Caddy, `infra/ingress/Caddyfile`) faces the network and serves the built web app:

```mermaid
sequenceDiagram
    participant B as Browser
    participant I as Ingress
    participant S as Server
    participant P as Python API
    participant N as Source

    B->>I: POST /fetch_article_text
    I->>S: GET /api/auth/verify
    S-->>I: 204, or 401 / 429
    I->>P: the request, once allowed
    alt in the cache
        P-->>B: the text
    else
        P->>N: read the page
        N-->>P: the page
        P-->>B: the text
    end
```

- **The gate.** Every reading route but `/health` and `/version` is let through by the server first, which checks the session and the user's quota. A few routes for norms answer without a login, within a limit per address.
- **The list of public routes** is `conventions/contract/legal-paths.json`; the ingress and Vite's proxy must equal it. The Python API's internal routes are not on it.

## Sign-in and data

- **The web's session** is a cookie, `HttpOnly` and `SameSite=Strict`; the server keeps only the hash of its secret and can revoke it. JWT tokens remain for clients that are not the web.
- **Sign-up** is self-service, with the address confirmed by a mailed link; `REQUIRE_ADMIN_APPROVAL` puts an administrator's approval back.
- **Connected applications** get their tokens from the server's OAuth 2 endpoints, with scopes the user grants and can revoke.
- **The schema** is `apps/server/prisma/schema.prisma`. The desktop app's file has its own, generated from it (`prisma/local/`).

The detail: [server/auth.md](server/auth.md), [server/oauth.md](server/oauth.md), [server/database.md](server/database.md).

## MERL-T Sidecar (Optional Subsystem)

When `MERLT_ENABLED=true`, LexCraft runs an additional **MERL-T** stack (`infra/compose.yml`) — a legal knowledge-graph + RLCF subsystem whose Python is source-vendored in `services/merlt/` (a selective copy of upstream `ALIS_CORE/merlt`).

```mermaid
graph LR
    FE[Frontend] -->|/api/merlt/*| BFF[Node BFF :3001]
    BFF -->|proxy, X-API-Key, user_id| API[merlt-api :8000]
    API --> PG[(postgres: merlt DB)]
    API --> FK[(FalkorDB)]
    API --> QD[(Qdrant)]
    API --> RD[(Redis: cache + RQ)]
    API -->|tools| MCP[mcp-legal-it :8011]
    RD --> WK[merlt-worker RQ]
    WK --> FK
    WK --> PG
    WK -->|job and extraction callbacks| BFF
    API -->|Q&A progress callback| BFF
    WK -->|scraping| PY[Python API :5000]
```

- **Boundary rule:** the browser never calls `:8000` directly. The Node BFF proxies all MERL-T traffic under `/api/merlt/*` and is the trust boundary: every MERL-T route but `/health` and `/` asks for the API key, which only the BFF holds, and MERL-T trusts the user id the BFF sends.
- **Services (7):**
  - Always on: `postgres` (the `visualex_platform`, `visualex_test` and `merlt` databases), `redis`, `falkordb`, `qdrant`.
  - Under the `merlt` profile, started by `start.sh` when `MERLT_ENABLED=true`: `mcp-legal-it` (a git submodule at `vendor/mcp-legal-it`), `merlt-api` (FastAPI :8000) and `merlt-worker` (RQ on `merlt_ingest`, `merlt_extract`, `merlt_bulk`, `merlt_ner_train`).
  - In development the containers reach the BFF and the Python API through `host.docker.internal`; in production by container name.
- **Status:**
  - The community **graph-enrichment loop** (contribute → vote → consensus → graph) is closed end to end.
  - The **expert Q&A** is integrated on `/grafo`: async progressive, with RLCF feedback channels and admin-triggered training.
  - So are the graph co-evolution (provisional nodes, promotion, hygiene), learned NER feedback and admin mechanical ingestion.

For the architecture verified against the code see **[MERL-T blueprint](merlt/blueprint.md)**. For the route contract and the runbook see [contract-matrix.md](merlt/contract-matrix.md) and [integration.md](merlt/integration.md). For the big picture (the two RLCF loops, existing vs. target) see the **[MERL-T × RLCF System Map](merlt/system-map.md)** and the **[docs index](README.md)**.

## Where it runs

| | Development | Production |
|---|---|---|
| **Start** | `./start.sh` | `./start.sh --prod`, on the deployment host only |
| **Stores** | containers (`infra/compose.yml`) | the same |
| **Server, web, Python API, MCP server** | processes on the computer | containers, on separate networks (`infra/compose.*.yml`) |
| **What is published** | ports of the computer | the ingress; the stores and the MCP server on the host's loopback only |

[setup.md](setup.md) and [deployment.md](deployment.md) are the two guides. The Python API runs as **one process**: its rate limits, its per-source queues and pauses live in memory, so a second worker or a second copy would multiply the requests to the sources.

## Read next

- [Documentation index](README.md)
- [The server by topic](server/) and [the Python API by topic](api/)
- [Git workflow and releases](git-workflow.md)
- [MERL-T × RLCF system map](merlt/system-map.md)
