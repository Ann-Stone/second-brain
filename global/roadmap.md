# Roadmap — deferred capabilities & their activation triggers

We deliberately run **agentic retrieval first** (grep/glob over markdown + the deterministic
`trace`). Two heavier capabilities are **deferred until the system measurably needs them**.
`scripts/advisor.mjs` watches the triggers below on every daily run and notifies you (incl.
via Telegram) with the exact next step when a threshold is crossed — so you don't have to
guess.

## 1. Vector sidecar (semantic search over the wiki)
**What**: an additive `sqlite-vec` / `LanceDB` index in `runtime/` (per-machine, git-ignored),
populated by a hash-diff embed/upsert. Markdown stays the source of truth — purely additive.

**Why deferred**: below ~150–200 dense pages / ~50–100k tokens, an LLM reading `index.md` +
grep beats vector similarity (Karpathy LLM-wiki; Anthropic agentic-search). No benefit yet.

**Activation triggers** (any, configurable in `brain.config.yaml` → `advisor`):
- knowledge pages ≥ `vector_pages` (default 150), or approx wiki tokens ≥ `vector_tokens` (default 80000)
- an `index.md` exceeds `index_lines` (default 400) — the catalog is too big to scan in-context
- **retrieval is struggling**: ≥ `low_hit_ratio` (default 0.3) of recent `search_knowledge`
  queries returned ≤1 hit (from `runtime/query-log.ndjson`) — the truest "it's getting hard" signal

**Most likely first trigger**: multimodal volume (long docs / image captions / transcripts)
benefits from embeddings sooner than code does.

## 2. graphify (code-structure knowledge graph)
**What**: `graphify` (tree-sitter AST graph + MCP) as the *code-structure* layer — auto
function/call/dependency graph, `WHY/HACK` rationale nodes, PR-impact. Exports markdown, so
adopting later locks in nothing.

**Why deferred**: at "dozens of repos" scale, Claude Code grep/glob + the hand-written
`domain_manifest.yaml` cover structural questions; graphify's fine-grained graph overlaps grep
and adds a Python dependency.

**Activation triggers** (configurable):
- a single watched repo's **source-code file count** (.js/.ts/.vue/.py/… only, so config/data
  repos don't false-trigger) ≥ `graphify_repo_files` (default 5000) — grep navigation degrades
  in a very large codebase, or
- recurring cross-repo **structural / PR-impact** queries (watch the query log for these)

## How the advisor decides
`scripts/advisor.mjs` is deterministic and cheap (runs in the daily pipeline):
- `OK` — plenty of headroom; nothing to do.
- `approaching` (≥75% of a threshold) — logged, no action needed yet.
- `recommend` (threshold crossed) — prints the next step and, with `--notify`, sends it to
  your Telegram allowlist.

When it flags `approaching`/`recommend` and you want a nuanced second opinion, just ask the
brain through the Telegram bot / `codex exec` (e.g. *"given the current corpus, is it time to
add the vector sidecar?"*) — the LLM judgment reuses the existing engine; no extra service.
