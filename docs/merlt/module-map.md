# The MERL-T module: packages and routers

## Real layout

```
services/merlt/
├── merlt/                 the Python package (below)
├── tests/                 pytest suite (api, pipeline, rlcf, scripts, storage, unit, worker)
├── alembic/ + alembic.ini Alembic revisions 001–010 + baafa63897a6 (not run by the live stack)
├── config/                RLCF training YAML (`rlcf_training.yaml`)
├── scripts/               utility scripts
├── data/                  seeds + dumps, mounted read-only at /app/data in the containers
├── docs/                  upstream MERL-T docs (historical; LexCraft's docs live in docs/merlt/)
├── Dockerfile             multi-stage, python:3.11-slim, torch CPU + spaCy it_core_news_lg
└── pyproject.toml         deps; extras [dev]; pytest addopts excludes the `integration` marker
```

`services/merlt/merlt/` (the package):

| Package | What lives there |
|---|---|
| `app.py` | the FastAPI app (`merlt.app:app`), the lifespan boot sequence, `/health`, the router list |
| `api/` | the routers (below), `engine_bootstrap.py` (builds the orchestrator, also used by "Riavvia motore"), `auth.py` (`verify_api_key`, `require_role`), `api_key_seed.py`, `models/` (Pydantic DTOs) |
| `experts/` | `orchestrator.py`, the four experts, `base.py`, `react_mixin.py`, `synthesizer.py` (`AdaptiveSynthesizer`), `router.py`, `gating.py`, `neural_gating/` (gating MLP, `HybridExpertRouter`, tool selector), `models.py` (`QATrace`, `QAFeedback`, `ApiKey`) |
| `tools/` | the tools the experts call (`search.py`, `mcp_legal_adapter.py` for mcp-legal-it, `registry.py`, …) |
| `rlcf/` | `training_scheduler.py` (buffer, `add_experience`, persistence), `replay_buffer.py`, `buffer_rehydration.py`, `policy_gradient.py` (REINFORCE, `GRAPH_TO_POLICY_RELATION`), `policy_manager.py` (loads `*_latest.pt`), `authority.py`, `domain_authority.py`, `authority_sync.py`, `aggregation.py`, `devils_advocate.py`, `quarantine_service.py`, `ai_service.py` (`OpenRouterService`), and more |
| `weights/` | `store.py` (`WeightStore`, `weight_versions`), `learner.py`, `experiment.py`, `config/` |
| `pipeline/` | `document_parser.py` (notes → staging, relation endpoint resolution), `provisional_writer.py`, `promotion.py`, `hygiene.py`, `mechanical_ingestion/` (parser, conflict report, promote), `massimario/` (the Massimario's annual reviews: portal links to URNs, paragraphs, citation grammar, volume assembly, promotion, vectors, the reader; the parsing modules have a twin in the Python API, `visualex_api/services/massimario/`, which serves the reader since the web reads `/fetch_rassegne` (PR 2): until this adapter reads the API's records, a grammar fix lands in both — design 2026-10-30-rassegne-without-merlt), `ingestion.py`, `enrichment/`, `semantic_chunking/`, `live_enrichment.py`, `multivigenza.py` |
| `storage/` | `graph/` (FalkorDB client and config, `entity_writer.py`, `relation_endpoints.py`), `vectors/` (embeddings, `collection.py`), `retriever/`, `bridge/`, `trace/`, `temporal/`, `enrichment/` (SQLAlchemy models, `database.py`, `consensus_triggers.py`, `schema_additions.py`, `deduplication.py`), `migrations/` (plain SQL for the `create_tables()` stack) |
| `worker/` | RQ tasks: `tasks.py` (article ingest), `extraction_tasks.py` (`extract_to_staging`), `mechanical_ingest_tasks.py`, `massimario_tasks.py` (a promoted Massimario batch's vectors and bridge rows, 100 paragraphs a job, chained on `merlt_bulk`), `ner_training_tasks.py` |
| `ner/` | spaCy model, feedback buffer, training data conversion |
| `disagreement/` | the companion `LegalDisagreementNet` classifier (not part of the policy gradient) |
| `citation/`, `clients/`, `config/`, `core/`, `utils/`, `scripts/`, `benchmark/` | URN parsing/formatting; the client to the core's Python API; `RuntimeConfig`; `LegalKnowledgeGraph`; `urn_labels.py`, `urngenerator.py`, ordinals, maps; the seed loader and backfills; the RAG benchmark |
| `models/`, `services/`, `sources/` | mappings; empty placeholder packages |

## HTTP API

The app is `merlt.app:app`. `/health` and `/` are the only root routes. Every
router is mounted with `prefix="/api/v1"` plus its own prefix:

| Router | Prefix |
|---|---|
| `feedback_api` | `/feedback` |
| `auth_api` | `/auth` |
| `experts_router` | `/experts` |
| `admin_router` | `/admin` |
| `enrichment_router` | `/enrichment` |
| `document_router` | `/documents`, `/amendments`, `/candidates` |
| `graph_router` | `/graph` |
| `pipeline_router` | `/pipeline` |
| `training_router` | `/training` |
| `trace_router` | `/traces` |
| `validity_router` | `/validity` |
| `citation_router` | `/citations` |
| `dashboard_router` | `/dashboard` |
| `profile_router` | `/profile` |
| `rlcf_router` | `/rlcf` |
| `expert_metrics_router` | `/expert-metrics` |
| `tracking_router` | `/tracking` |
| `policy_evolution_router` | `/policy-evolution` |
| `export_router` | `/export` |
| `devils_advocate_router` | `/devils-advocate` |
| `audit_router` | `/audit` |
| `circuit_breaker_router` | `/circuit-breaker` |
| `regression_router` | `/regression` |
| `quarantine_router` | `/feedback` (same prefix as `feedback_api`, different paths) |
| `api_keys_router` | `/api-keys` |
| `ner_router` | `/ner` |
| `ingestion_mechanical_router` | `/ingestion/mechanical` |
| `rassegne_router` | `/rassegne` (`GET /by-norma`: the review paragraphs citing a norm, by year; no caller since the web reads the Python API's store, removed in PR 3 of design 2026-10-30-rassegne-without-merlt) |
| `user_data_router` | `/user-data` (`GET` and `DELETE /{user_id}`: a person's data, for the BFF only; see Personal data) |
