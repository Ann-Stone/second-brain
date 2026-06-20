# CLAUDE.md

This project's operating schema is provider-neutral and lives in **[AGENTS.md](AGENTS.md)**.

To act as the librarian for this vault — ingest, query, trace, or lint — **read and follow
[AGENTS.md](AGENTS.md)**. It defines the knowledge-page format, the ingest/query/trace/lint
workflows, the noise-filtering rules, the answer-determinism guarantees, and the privacy rules.

Configuration:
- `brain.config.yaml` — what to watch (roots, identity, trunk, schedule).
- `llm.config.yaml` — the swappable LLM provider seam.
- `.brainignore` — paths that must never be read into a prompt.
