# Second Brain — Operating Schema (the "brain")

This file is the **schema document**: it tells any agent (Claude Code, Codex, Cursor,
Gemini CLI, …) how to operate this knowledge vault. It is provider-neutral on purpose —
`CLAUDE.md` is just an alias to this file. Read this before ingesting, querying, or linting.

The companion specs define the data contracts and stay authoritative:
- `multi_domain_memory_architecture_spec.md` — layers, domains, manifests.
- `second_brain_knowledge_page_spec_markdown.md` — knowledge-page frontmatter + lifecycle.

---

## 1. What this system is

A **librarian** over the user's repos and notes. Its value is **traceable, versioned,
evolving organizational memory** — not a chatbot. The durable assets are *evidence,
version history, relationships, traceability*. Answers are just interfaces on top.

Storage is **plain markdown + YAML frontmatter** in a git repo (this vault). The vault is
the only thing that syncs between machines; anything under `runtime/` is a derived,
per-machine cache and is git-ignored.

### Layers
```
Global activity memory (activity/, global/)   time-oriented: what happened, what's open
        ↓ domain router
Domain knowledge (domains/<d>/knowledge/)      structure-oriented: topics/entities/decisions/…
        ↓
Knowledge pages  ←→  Evidence (commits, files, transcripts in raw/)
```

---

## 2. Knowledge pages

A knowledge page is a **structured object**, not a note. Categories live in
`domains/<domain>/knowledge/`: `topics/`, `entities/`, `decisions/`, `troubleshooting/`,
`conversations/`.

### Required frontmatter (see the page spec for full field definitions)
```yaml
---
id:               # stable, e.g. TS-safari-otp-autofill, DEC-0001, ENT-example-module
type:             # topic | entity | decision | troubleshooting | conversation | faq
title:
domain:           # e.g. jt
status:           # draft | active | tentative | needs_review | stale | superseded | deprecated | archived
confidence:       # low | medium | high | verified
created_at:
updated_at:
last_verified_at:
owner:
tags: []
# provenance — the most important part:
repo_refs: []
branch_refs: []
commit_refs: []   # anchor to commits, not branches alone — prevents drift
source_refs: []   # {type: repo_file|issue|pr|conversation|screenshot|file, path/id, sha256?}
# relationships:
related_pages: []
supersedes: []
superseded_by: []
contradicts: []
supports: []
applicable_versions: []
environment: []
visibility:       # private | internal | public | restricted
---
```

### Body structure
`# Summary` · `# Problem` · `# Context` · `# Decision / Explanation` · `# Evidence`
(commits/issues/screenshots/logs) · `# Tradeoffs` · `# Failure Cases` · `# Related`.

Link related pages with `[[id]]`. Every major claim must be traceable to `source_refs`.

### Confidence / trust tiers
1. Raw evidence (commit/screenshot/log) — never answers users directly.
2. Working notes — may be incomplete/speculative.
3. Reviewed knowledge — can be a primary answer source.
4. Canonical (ADR/SOP/FAQ/system design) — preferred for any remote/bot answer.

**Conversation-derived knowledge defaults to `tentative` + low confidence** until
confirmed by code, docs, human, or operational evidence.

---

## 3. Operations

### 3a. Ingest (turn a source into knowledge)
Triggered by the daily consolidation (Phase 2) over journal candidates, or run by hand.
1. Read the surviving source (a commit/diff, a changed file, a transcript, a doc).
   **Respect `.brainignore` — never read excluded paths into context.**
2. Identify what it is and which `domain` it belongs to (route via `brain.config.yaml`
   roots → domain, and the domain manifest).
3. Write or update the relevant page(s): a summary + touched entity/topic/decision pages.
   Anchor every page to `commit_refs` / `source_refs` (include `sha256` for non-git files).
4. Set `confidence`/`status` by tier and by **maturity** (see §4): canonical if the change
   has landed on a trunk branch, otherwise working/tentative.
5. Update the domain `index.md` and `global/index.md`; append a line to `global/log.md`:
   `## [YYYY-MM-DD] ingest | <title>`.

### 3b. Query (answer a question)
1. Read `global/index.md` (and the relevant `domains/<d>/index.md`) first; open only the
   pages you need. Prefer **agentic grep/glob** over reading everything.
2. **Prefer a crystallized page over re-deriving** (see §5 determinism). If a page already
   answers it and is not stale, return it with citations.
3. **Code questions → two stages.** Stage 1: return the crystallized page's answer immediately
   (instant recall of what the user touched), citing page id + commit SHAs. Stage 2: verify it
   against the latest code with `scripts/verify-page.mjs --id <id>` (or the `verify_freshness`
   MCP tool) — it fetches and compares the page's anchor against the trunk (or `--ref <branch>`)
   **read-only, no worktree, never touching the user's branch**. *Fresh* → confirm "still valid
   against `<target>`". *Drift* → re-derive the updated answer from the reported
   `changed_files`/`drift_commits`; the tool has already marked the page `needs_review` and
   recorded the drift for the daily re-derive (§3d/§5) — don't rewrite the page inline.
4. **Non-code questions → cite every source, then synthesize.** Answer in two parts: (1) per
   source, attributed — list EVERY relevant source as "`<KOL>` (source: `<note/page id>`,
   `<date>`): <claim>"; (2) a final integrated conclusion noting which point came from whom.
   Never collapse multiple KOLs into one unattributed claim.
5. Synthesize with citations back to `commit_refs`/`source_refs`. If the answer is good and
   reusable, **file it back as a new page** anchored to its evidence (Karpathy's pattern).
6. Append `## [YYYY-MM-DD] query | <question>` to `global/log.md`.

### 3c. Trace (provenance — "who/when/why changed this")
For bug archaeology / logic lineage, run the **deterministic** evidence layer first
(`scripts/trace.mjs`, or these git commands directly) and present the raw, citable result
BEFORE any narrative:
- `git blame -L <a>,<b> <file>` — who/which commit last touched these lines.
- `git log -L <a>,<b>:<file>` — full history of that line range (the "fixed line").
- `git log -S"<token>" --oneline` / `-G<regex>` — the commit where logic entered/left.
- `git log --follow -- <file>` ; `git show <SHA>` ; `gh pr list --search <SHA>` for the *why*.
Map each SHA to pages via `commit_refs`. **Archaeology queries LIVE git**, not the filtered
journal — a colleague-introduced bug is traceable even if it never became wiki knowledge.

### 3d. Lint (health & lifecycle) — run daily after ingest
- **Staleness on source change**: if any `commit_refs`/`source_refs` file changed since
  `last_verified_at` → set `status: needs_review`. The comparison is against the **latest trunk**
  (`origin/HEAD`, after the daily `git fetch`), not whatever branch is checked out.
- **Stage-2 drift records**: `runtime/drift/pending.json` (a page-id-keyed map written by
  query-time `verify_freshness`) is consumed FIRST at consolidation — each drifted page is
  re-derived and its key deleted. Keyed + deleted-on-handle ⇒ bounded by page count, never grows
  (it lives under git-ignored `runtime/`). This path is independent of the §4 ownership filter:
  re-verifying *existing* pages is never dropped, so trunk drift from anyone is always re-derived.
- **Confidence decay at read time**: pages unverified > 180 days lose confidence; never
  mutate history — compute decay on read.
- **Contradiction / orphan / broken-link**: surface, don't auto-delete. Keep conflicting
  knowledge and mark `contradicts`; superseded pages keep `superseded_by`.
- Append `## [YYYY-MM-DD] lint | <summary>` to `global/log.md`.

---

## 4. Noise filtering (what becomes knowledge)

Capture is cheap and lossless (git hooks + fs-scan → `journal.ndjson`). Judgment happens
at consolidation, on a **two-axis** model — never a branch-name capture gate:

- **Axis 1 — ownership (include / drop):** did one of `identity.emails` author commits in
  this branch session? A session with **zero** user-authored commits on a **pre-existing
  non-default** branch is **dropped** (review noise). This is the precise fix for "I checked
  out a colleague's WIP branch to help."
- **Axis 2 — maturity (confidence, not drop):** is the change reachable from a **trunk**
  branch (`trunk.detect: auto` + `trunk.extra`)? Landed-on-trunk → **canonical/high**; still
  on a feature branch → **working/tentative**, auto-promoted when it later merges.

Per-root `role` (in `brain.config.yaml`): `develop` = full capture + maturity tiering;
`follow` = trunk-only capture (non-trunk dropped at source). **Structural prevention:** review
colleagues' branches with `git worktree`, so the main checkout's HEAD never moves.

---

## 5. Answer determinism (same question → same answer)

The code history is a fixed line, so answers about it must be stable:
1. **Deterministic evidence** (git blame/log/pickaxe, content hashes) is computed by scripts,
   identical on every run and machine — never guessed by the model.
2. **Crystallize** good narrative answers as pages anchored to `commit_refs`; reuse them
   instead of re-synthesizing. Re-derive **only** when anchored commits change (lint flags it).
3. **Evidence-bound, low-temperature** synthesis (`synthesis.temperature` in `llm.config.yaml`);
   the model explains fixed evidence, it does not invent timeline facts.
4. **Two-stage freshness** (`scripts/verify-page.mjs`): Stage 1 returns the crystallized page
   (instant, stable). Stage 2 deterministically compares the page's anchor against the latest
   trunk / `--ref <branch>` (read-only git + `git fetch`; no worktree, no branch mutation). No
   drift → the cached answer stands (the determinism guarantee). Drift → answer fresh now and
   queue a re-derive: mark `needs_review` + upsert a page-id-keyed record in
   `runtime/drift/pending.json`, which the daily consolidation re-derives and clears (§3d).

---

## 6. Provenance for non-code (docs / images / video)

Non-git content is anchored to **SHA-256 + mtime + ingestion event + source_refs**, not
commits. Its "timeline" is "hash A seen <date> → replaced by hash B". Originals are immutable
in `raw/`, referenced by hash. Extraction: docs → text extract + chunk by heading; images →
vision OCR + caption stored as *text* (so text-only models can still find them; degrade to
local OCR); audio/video → local faster-whisper transcript (low default confidence). Re-extract
only when the hash changes.

### Classification & KOL attribution (so answers can cite "who said it")
- **Knowledge-type = domain** (folder/isolation axis): `stocks`, `futures`, `real-estate`,
  `business`, `misc`, … Each is its own `domains/<type>/` with a manifest + index. Route a note
  to its type-domain on ingest.
- **KOL = entity, not a folder.** Each thought-leader gets an `ENT-<kol>` entity page (the hub
  that links all their claims). A KOL who spans types lives in their primary domain; claim pages
  in other domains link to them with `[[ENT-<kol>]]` (a weak cross-domain link). This keeps both
  "everything `<KOL>` said" and "everything about `<type>`" answerable without duplicating data.
- **Per-claim attribution.** A non-code page carries `kol`/`author` in frontmatter and a
  `sources: [{kol, ref, sha256, said_at}]` list, plus a `# Sources` body section attributing each
  claim to a KOL + source. This is what lets the query layer (§3b) cite "`<KOL>` said X", list
  ALL sources, then synthesize. When a new note overlaps an existing topic, **prefer merging into
  that page (adding a source) over a near-duplicate**.

---

## 7. Provider independence

Model-touching steps (ingest, query synthesis, transcript mining, vision/transcription) route
through `llm.config.yaml`. Everything else — storage, git evidence, scoring, hashing, the MCP
tool surface — is model-independent. The determinism guarantee in §5 holds across providers;
swapping models changes narrative *quality*, never the facts.

---

## 8. Privacy

`.brainignore` paths are never read into a prompt. A secret-scan runs on changed files before
ingest; matches are excluded/redacted. The brain ingests **summaries + paths + commit hashes**,
not raw secret-bearing file bodies. A watched root may sit inside a third party's repo — treat
unknown content as sensitive by default.
