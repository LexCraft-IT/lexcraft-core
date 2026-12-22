# The MERL-T module: Normattiva's update notes, articles in parts, Brocardi

## Update notes and articles in parts

- Normattiva's update notes («AGGIORNAMENTO (N)», G-386) are never part of an
  article's text. The core's Python API answers them beside it (`note_aggiornamento`,
  `note_non_lette`, `note_nel_testo`); `clients/visualex_client.py` carries them in
  `ArticleResult` (`get_article`) and `update_notes_block` labels them for a model;
  likewise `parti` / `testo_parziale` for an article Normattiva splits into parts
  (G-387), whose notice `partial_text_notice` writes («testo parziale: commi 1-100
  di 1364 (diviso in 14 parti)»; for a part asked as such, the part served, «commi
  701-800 di 1364»). `fetch_article_text` takes `parte` («701-800») or `comma`
  («773»), G-387 (a); the graph keeps one node per article and ingestion reads
  the first part, as before (G-389 Q4).
  `get_document` still gives the text alone, which is what ingestion stores; it
  raises on a text the Python API marks `text_source: "akn"` (the AKN export served when
  Normattiva's HTML could not be read, scan A.7: not the article's text), and the
  mechanical ingestion's `VisualexTreeAdapter` skips such an article as unread. Only
  `tools/search.ArticleFetchTool` puts the notice and the block after the text it
  hands an expert (its `oltre_il_testo`, read by
  `react_mixin._extract_sources_from_result`), and that tool is **not wired**
  (`api/engine_bootstrap.py`): the experts read articles through mcp-legal-it's
  `fetch_law_article`, whose notes come with the submodule at 3.0.x.

## Brocardi is not a source

- Brocardi is no longer a source (D-078). MERL-T does not fetch from it: the
  Python API's client's `fetch_brocardi_info` returns nothing without a call,
  `include_brocardi` defaults to False, no expert is granted `cerca_brocardi`
  (it stays out of `BaseExpert.LIVE_LEGAL_TOOLS`, or the per-expert filter would
  hand it to every expert), and `cite_law` never gets `include_annotations`
  (`tools/mcp_legal_adapter._BROCARDI_ARGUMENTS`). Its slot in `TOOL_VOCAB`
  stays: the vocabulary is append-only. The Brocardi data already in the graph
  and in Qdrant stays (the owners' decision), but **its text never reaches a
  user**: `storage/graph/brocardi_guard.py` recognises it (its `fonte`, the
  `massima_`/`dottrina_…` ids, the Brocardi-only source types, a brocardi.it
  URL) and takes the text out, keeping the ids and, for a massima, its decision's
  `estremi`. It runs on every tool result in `BaseTool.__call__` (so before any
  LLM prompt and any trace), on every node `graph_router._parse_graph_node_v2`
  returns, on the provisional-review rows, on the validation queue, and on the
  stored turns `/experts/history` and `/experts/trace` read back (a turn stored
  before the guard has no `brocardi_guard` mark in `full_trace`, and its retrieval
  summaries and non-norm excerpts are emptied), and on the turns the per-user
  export returns. A new path that hands graph or vector text to a user or to an
  LLM goes through it. **Accepted limit:** an answer the LLM wrote before the
  guard (`synthesis_text`, the experts' theses) may quote Brocardi verbatim, and
  `/experts/history`, `/experts/trace` and the export serve it as it was written;
  it leaves with the assistant retention (`MERLT_ASSISTANT_RETENTION_DAYS`).

## The source convention: `utils/sources.py`

`utils/sources.py` is the source convention as MERL-T holds it: the URN normaliser, a node's `estremi` (`short_norm`, `short_from_urn`), an act's `titolo` (`act_heading`) and `autorita_emanante`, a decision's `estremi` (`decision_short`). A copy of the API's `visualex_api/tools/sources.py` (MERL-T does not import it), pinned by `tests/unit/test_sources_golden.py` to `conventions/sources/golden.json`, as are the copies of `NORMATTIVA_URN_CODICI`, `ANNEXED_ACTS`, `ANNEX_SIGLE` and `ANNEX_HEADINGS` (`utils/map.py`; an annex of a code's decree cited by its own sigla, G-369; an act whose text is its annex, the TULPS, is keyed by it and never named, G-351) and of the ordinal table (`utils/article_suffixes.py`). `scripts/backfill_source_labels.py` rewrites the graph's labels (dry run by default)
