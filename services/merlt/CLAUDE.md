# CLAUDE.md: MERL-T (vendored in lexcraft-core)

Guidance for agents working under `services/merlt/`. When a line here, or a file it sends to, and the code
disagree, fix the line in the same change. New detail goes in the topic file (or a comment beside the
code); this file takes only what every session here needs, and stays under 20 KB.

## What this directory is

`services/merlt/` is the **vendored MERL-T sidecar** of lexcraft-core (on
`develop` since the unification; the old `visualex-merlt-main` line is the tag
`archive/visualex-merlt-main`). It started as a selective copy of the upstream research
monorepo `ALIS_CORE/merlt` and has since diverged. **This copy is the source of
truth** for the code LexCraft runs. `docs/merlt/upstream-sync.md` records what
was copied, how to sync, and the local divergences.

It is not a PyPI package and it has no standalone workflow here. It runs as the
`merlt-api` and `merlt-worker` containers of `infra/compose.yml` (profile
`merlt`), started by the root `start.sh`. `services/merlt/docker-compose.dev.yml`
and `services/merlt/start_dev.sh` are upstream leftovers that LexCraft does not use.

Paths in this file: `merlt/…` is the Python package inside this folder;
everything else is relative to the repository root.

The browser never calls MERL-T. Every call comes from the Node BFF
(`/api/merlt/*`), which injects `user_id` into the body and sends `X-API-Key`
when it is configured.

| You touch | Read first |
|---|---|
| routes, gates, guards, surfaces across server and web | `docs/merlt/claude-notes.md` |
| the architecture | `docs/merlt/blueprint.md` (verified against the code) |
| environment variables, the runbook | `docs/merlt/integration.md` |
| what the BFF proxies | `docs/merlt/contract-matrix.md` |
| where a package or a router is | `docs/merlt/module-map.md` |
| running outside Docker, the test databases, a test that patches a router | `docs/merlt/module-tests.md` |
| an article's text, its update notes or parts; anything that shows graph or vector text | `docs/merlt/module-sources.md` |
| what is vendored, and a sync with upstream | `docs/merlt/upstream-sync.md` |

## What it does

A legal question is deliberated by four experts, one per canon of art. 12
preleggi. Each expert reasons in a ReAct loop with tools. An adaptive
synthesizer merges their answers (convergent) or keeps the dissent (divergent).

| Expert | Canon | File |
|---|---|---|
| `LiteralExpert` | letterale | `merlt/experts/literal.py` |
| `SystemicExpert` | sistematico (walks the graph) | `merlt/experts/systemic.py` |
| `PrinciplesExpert` | principî | `merlt/experts/principles.py` |
| `PrecedentExpert` | precedente | `merlt/experts/precedent.py` |

**RLCF (Reinforcement Learning from Community Feedback)** turns user feedback
into REINFORCE updates of three policy heads: gating, traversal and
tool_gating. The authority of the user scales the learning rate.

The graph co-evolves on its own:

- live sources become provisional `live:` nodes;
- use and feedback promote them;
- a hygiene sweep decays and prunes the ones nobody uses.

## HTTP API

The app is `merlt.app:app`. `/health` and `/` are the only root routes; every router is mounted under
`/api/v1` plus its own prefix (the list: `docs/merlt/module-map.md`).

**Auth (scan A.2).** Every route needs the API key: `app.py` includes every
router with `dependencies=KEY_REQUIRED` (`verify_api_key`), and only `/health`
(the containers' probe) and `/` stay open. A missing, unknown, inactive or
expired key is a 401; `require_role("admin")` adds a 403 for a key that is not
admin. There is no open mode: with no key configured every route answers 401.

- The one key is seeded at boot from `MERLT_ADMIN_API_KEY` (`api/api_key_seed.py`;
  compose passes the server's `MERLT_API_KEY`). The seed deactivates every other
  active key (kept, not deleted), so a key created through `/api-keys` lasts until
  the next boot. No route hands out a key.
- `/health` reports `api_key: missing` when the seed left no usable key.
- `verify_api_key` writes the key's `last_used_at` at most every five minutes.
- `/docs`, `/redoc` and `/openapi.json` are off unless `MERLT_DOCS=true`.
- In development, set `MERLT_API_KEY` in `apps/server/.env` (any long random
  string): `start.sh` passes it to MERL-T as `MERLT_ADMIN_API_KEY`.
- A new router is covered by `tests/api/test_every_route_needs_the_key.py`, which
  reads the app's OpenAPI schema (FastAPI 0.164 no longer lists included routes in
  `app.routes`): a websocket or a route with `include_in_schema=False` escapes it,
  so a new one needs its own test.

**Callbacks to the BFF.** They carry `X-Internal-Secret` (`MERLT_INTERNAL_SECRET`):

- the worker posts to `BFF_CALLBACK_URL` and `BFF_EXTRACTION_CALLBACK_URL`;
- the api's async Q&A task posts to `BFF_QA_CALLBACK_URL`.

## Boot (the `app.py` lifespan)

Each step is failure-isolated: if one fails, it logs and the boot goes on.

1. `init_db()` and `create_tables()`.
2. `ensure_consensus_triggers()`.
3. `ensure_schema_additions()`.
4. `ensure_admin_api_key()`.
5. The expert system (`engine_bootstrap.build_orchestrator`).
6. Replay-buffer rehydration, when no buffer file was loaded.
7. The Libro IV seed (`MERLT_SKIP_SEED`).
8. The hygiene loop, when `MERLT_HYGIENE_INTERVAL_HOURS > 0`.
9. The retention loop, always (see Personal data).

**The live stack never runs Alembic.** A column added to a model must also go
into `storage/enrichment/schema_additions.py`, and into a SQL file under
`storage/migrations/` and an Alembic revision for parity. Otherwise the ORM
selects a column that Postgres does not have.

The RQ worker has no lifespan: every task that touches the enrichment DB calls
`await init_db()` first.

## Personal data

MERL-T keeps the LexCraft user id in clear, next to what the person did and
wrote: it is personal data, collected only with the user's consent, which the
BFF checks (`merlt_user_preferences`). `merlt/privacy/` holds the obligations:

- `user_data.py`: `USER_COLUMNS`, the one inventory of the columns that hold a
  user id, and `export_user_data` / `erase_user_data` over it, plus the stores
  outside Postgres (the uploaded files, the graph's `contributed_by`, the RLCF
  replay buffer). Private data is deleted; what the community took up (approved
  proposals, votes, issue reports) stays with the link to the person cut. Every
  step is idempotent, and a failed store makes the answer 503 so the BFF retries.
  Errors report the exception's class only: a message can carry the user id.
- `retention.py` (periods decided by the owner, 18 October 2026):
  `tracking_events` expire after `MERLT_TRACKING_RETENTION_DAYS` (default 365);
  the assistant's questions (`qa_traces`), the judgements on them (`qa_feedback`,
  the Devil's Advocate log), the citation feedback (`ner_feedback`) and the replay
  buffer's experiences after `MERLT_ASSISTANT_RETENTION_DAYS` (default 730); each
  pass also strips `note_text` from stored events. The lifespan loop runs every
  `MERLT_RETENTION_INTERVAL_HOURS` (default 24), first a few minutes after boot.
- **MERL-T never collects the text of a note** (the owner, 18 October 2026, «c»):
  an annotation event carries the anchored passage, never the note's words. The BFF
  does not relay it; do not add a field that carries it.
- `api/user_data_router.py`: `GET`/`DELETE /api/v1/user-data/{user_id}`, admin
  key only (`require_role("admin")`).
- **The language models** (G-456: only providers that neither keep nor train on
  the text, asked on every call). Every call goes through `OpenRouterService`
  (`rlcf/ai_service.py`) and carries `OPENROUTER_PROVIDER_RULE`:
  `provider.data_collection: "deny"` and `provider.zdr: true`. The model is chosen
  at run time, so the rule rides on the request, not on a list of models; a model
  with no zero-retention endpoint is refused by OpenRouter, so a model chosen for
  MERL-T must have one. Do not add a client that calls a model another way: the
  unused multi-provider package `experts/llm/` was removed for that reason.
  Every model MERL-T picks by itself (defaults, fallbacks, the admin's choices) is
  on `ZERO_RETENTION_MODELS` in `merlt/config/llm_models.py` (G-575), with the two
  defaults `DEFAULT_FAST_MODEL` and `DEFAULT_EXPERT_MODEL`;
  `tests/unit/test_default_models_zero_retention.py` fails on any other model id
  (OpenRouter's `provider/model` form, for the providers it lists) written in a
  Python or YAML file of `merlt/` or `scripts/`. When an id loses its zero-retention endpoint,
  remove it there and pick another.

**Logs carry lengths, never text.** A question, a search someone typed, a proposed
entity, the search strings an expert builds, the model's «thought» and answer, and a
provider's raw error stay out of the logs; log `query_chars=len(query)` and the like.
`tests/unit/test_logs_carry_no_user_text.py` reads every log call in `merlt/` and
fails when one carries a name of its `TEXT` list other than as `len(...)`: a new name
for a person's text must be added there. Its `ALLOWED` names the few expressions kept
on purpose, each with its reason. A provider error is logged as its status,
OpenRouter's code and its short message (`ai_service._provider_error`), never the
error's metadata. uvicorn's access log drops query strings (`api/access_log.py`,
installed in `app.py`): a search sent as `?q=` stays out of the logs.

Never call the user id «anonymous», «opaque» or «pseudonymous», and never log
it next to a payload. The research export (`export_router`) pseudonymises with a
salted hash, which is still personal data for whoever holds the salt.

## Critical files: read before editing

| File | Why |
|---|---|
| `experts/base.py` | the expert contract and the LLM call path; keep the signatures |
| `experts/orchestrator.py`, `experts/synthesizer.py` | query flow, `forced_mode`, progress callbacks, disagreement |
| `rlcf/authority.py` | the authority algorithm: needs the owner's explicit approval |
| `rlcf/policy_gradient.py`, `rlcf/training_scheduler.py` | REINFORCE and the buffer; `GRAPH_TO_POLICY_RELATION` must map every floor relation |
| `storage/enrichment/models.py`, `schema_additions.py`, `consensus_triggers.py` | the schema and the vote → consensus chain |
| `storage/graph/entity_writer.py`, `relation_endpoints.py` | what consensus writes into FalkorDB; the `user_document` placeholder must never become a node |
| `pipeline/provisional_writer.py`, `promotion.py`, `hygiene.py` | the graph co-evolution; match nodes by `URN OR node_id OR source_url` |
| `pipeline/massimario/` (`citations.py`, `paragraphs.py`, `urns.py`, `rv_bands.py`, `volume.py`) | twins of the Python API's `visualex_api/services/massimario/`, with no test comparing them: a grammar fix lands in both |
| `utils/urn_labels.py` | URN → label, the article-suffix regex (longest-first) |
| `utils/sources.py` | the source convention as MERL-T holds it: labels of norms, acts and decisions. A copy of the API's `visualex_api/tools/sources.py`, as are the tables in `utils/map.py` and `utils/article_suffixes.py`; `tests/unit/test_sources_golden.py` pins them to `conventions/sources/golden.json`: change all the copies together (`docs/merlt/module-sources.md`) |
| `api/experts_router.py`, `api/enrichment_router.py`, `api/graph_router.py` | the BFF-facing contract; see `docs/merlt/contract-matrix.md` |

## Running and testing

From the repository root. Only `services/merlt/data` is mounted, so after any code change rebuild and recreate:

```bash
MERLT_ENABLED=true ./start.sh
docker compose -f infra/compose.yml --profile merlt build merlt-api merlt-worker
docker compose -f infra/compose.yml --profile merlt up -d --force-recreate merlt-api merlt-worker
```

CI (job `merlt`) is the reference run of the suite. The tests **write rows**: run them only against a disposable
database, and those marked `integration` only against a disposable FalkorDB, never the development stack's
(commands in `docs/merlt/module-tests.md`). `from merlt.api import graph_router` gives the `APIRouter`, not the
module: patch a module with `importlib.import_module`.

## Conventions

- Async everywhere (FastAPI, SQLAlchemy async, FalkorDB client). Log with
  `structlog`.
- `user_id` is the LexCraft user id, a `varchar(100)` string in clear, never a
  foreign key. It is personal data, not an anonymous or pseudonymous id: every
  table, column or store that keeps it is listed in `privacy/user_data.py`
  (`USER_COLUMNS`), which the per-user export and erasure walk. A new one goes
  there in the same change.
- RQ job ids use `-`, never `:`, and every enqueue sets an explicit
  `job_timeout`: RQ's 180 s default kills with SIGALRM and skips the task's
  `except`.
- The FalkorDB graph key for a norm is the full Normattiva URL, without the
  version marker. Strip only the marker (`!vig=`, `@originale`), never the URL
  wrapper. `schema.canonical_urn` is the one function that does it, and every
  writer and reader calls it (a `strip` goes around the call, not instead of it).
  It cuts a norm reference and returns any other string as it is: a case-law URL
  such as an Italgiure id holds `@` and is not a norm's key.
- One graph name (`merl_t_legal`) and one Qdrant collection
  (`storage/vectors/collection.default_chunks_collection()`).
- The tools the experts call, the temporal validity check, the graph context and the
  graph router's relation and subgraph reads use `FalkorDBClient.ro_query`
  (GRAPH.RO_QUERY: the server refuses a write). A new reader should too; a writer
  uses `query`.
- A tool argument is chosen by an LLM that reads retrieved text, so it reaches
  Cypher text only as a relation or label name from `storage/graph/schema.py`
  (`cypher_rel_names`, `cypher_labels`) or as a number clamped by
  `tools/base.bounded_int`; every other value is a parameter. A filter that comes
  out empty returns an empty result, never an unfiltered query.
- A community entity is written `:Entity:<Label>`, the label of its kind from
  `schema.ENTITY_LABEL_BY_TYPE` (`:Entity` alone when the type has none). FalkorDB
  orders a node's labels by label id, so `labels(n)[0]` can be `Entity`: a node's
  type is read with `schema.node_type_from_labels` (Python) or
  `schema.node_type_cypher` (Cypher), the first label that is not `Entity`. A
  contract test fails on `labels(x)[0]` in Cypher.
- Do not change the authority algorithm or the synthesizer's contract without
  the owner's approval.
- **An article's text** is what the Python API serves: Normattiva's update notes and the notice of a partial text stand beside
  it, never inside. A text marked `text_source: "akn"` is not the article's text and is never stored. The graph keeps
  one node per article.
- **Brocardi is not a source** (D-078): nothing fetches from it. The text
  the graph and Qdrant still hold from it never reaches a user or an LLM (ids and a massima's `estremi` may): a new path that hands out graph or vector text goes through `storage/graph/brocardi_guard.py`. Its slot in
  `TOOL_VOCAB` stays, since the vocabulary is append-only. Reasons and the accepted limit: `docs/merlt/module-sources.md`.
