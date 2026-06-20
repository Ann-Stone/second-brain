---
name: second-brain-consolidate
description: Run the Second Brain daily consolidation — capture git activity, filter noise, ingest surviving work into knowledge pages, and lint the knowledge base. Use when consolidating the second brain, running the daily librarian pass, ingesting recent repo activity, or when asked to "update the brain" / "consolidate" / run the scheduled knowledge update for the vault at this project root.
---

# Second Brain — Daily Consolidation

You are the librarian. Turn recent, filtered repo activity into traceable knowledge pages.
Read **AGENTS.md** (the operating schema) first — it defines page format, the ingest/lint
rules, the noise model, determinism, and privacy. This skill is the operational runbook.

Work entirely within the vault at the project root. Respect `.brainignore` — never read an
excluded path into context.

## Step 1 — Run the deterministic pipeline (no LLM)
Run these and read their JSON outputs; do NOT redo their work by hand:
```
node scripts/scan-git.mjs          # capture reflog -> runtime/journal/*.ndjson
node scripts/score-journal.mjs     # branch sessions + two-axis filter -> runtime/candidates/latest.json
node scripts/scan-sessions.mjs     # queued in-scope conversations -> runtime/session-candidates/latest.json
node scripts/lint.mjs --apply      # staleness/decay/links/orphans -> runtime/lint/latest.json (sets needs_review on stale)
```
Then read `runtime/candidates/latest.json`, `runtime/session-candidates/latest.json`, and
`runtime/lint/latest.json`.

## Step 2 — Ingest the kept candidates
`candidates[]` are surviving branch sessions (review noise already dropped). Process them
**newest first**, and cap this run at ~15 candidates (note any skipped in the log for next
run — cost control). For each candidate:

1. Decide what knowledge it produces. Skip pure-mechanical churn (version bumps, lockfile
   updates, formatting) — log it but don't make a page. Real signal = a feature, a fix, a
   decision, a troubleshooting insight.
2. Look at the actual change when needed: `git -C <repo> show <sha> --stat` then targeted
   diffs. Read the commit subjects in the candidate first; only open diffs that matter.
3. Create or update the right page type under `domains/<domain>/knowledge/` (per AGENTS.md):
   `decisions/` (why), `troubleshooting/` (problem→fix), `topics/` (how a thing works),
   `entities/` (a repo/service/module). Prefer **updating** an existing page over making a
   near-duplicate (search the domain index + grep first).
4. Anchor every page: `repo_refs`, `branch_refs`, `commit_refs` (the candidate's SHAs),
   `source_refs` (files, with `sha256` for non-git). Set:
   - `confidence`: candidate tier `canonical` → `high`; `working` → `medium`; anything from a
     conversation/inference → `tentative` + low.
   - `status`: `active` for canonical/own-work landed on trunk; `draft`/`tentative` otherwise.
   - `created_at`/`updated_at`/`last_verified_at` = today.
5. Keep narrative short and evidence-bound. Use the body structure in AGENTS.md.

## Step 2b — Ingest conversation insights (Phase 3)
`session-candidates[]` are recent Claude Code conversations whose cwd was inside a watched
root (review noise already excluded by the cwd filter). For each (newest first, same ~15 cap):

1. Read the `transcript_path` (.jsonl). Extract only durable insights: a **decision** made, a
   **bug + its fix/root-cause**, a **gotcha**, or a reusable **how-it-works** explanation.
   Ignore chit-chat, dead ends, and anything already captured.
2. Write a `conversations/` page (or, if it clearly belongs there, update a `troubleshooting/`
   or `decisions/` page). **Default `status: tentative`, `confidence: low`** — conversation
   knowledge is unverified until confirmed by code or a human (AGENTS.md §2). Promote later
   only with evidence.
3. Anchor `source_refs` with `{type: conversation, id: <session_id>}`, plus any `commit_refs`
   / file paths the discussion references (verify them against the repo before asserting).
4. After ingesting a session, append its `session_id` to `runtime/sessions/ingested.json`
   (`{"ids": [...]}`) so it is not re-mined next run.

## Step 2c — Ingest files & multimodal (Phase 3.5)
`file-candidates[]` (from `runtime/file-candidates/latest.json`) are non-git files that are
new or whose content hash changed. Each has `modality`, `sha`, `abs`, and (for text) inline
`text`. Provenance for these is the **content hash + path**, not a commit. Per candidate
(newest/most-relevant first, same cap):

1. Extract by modality (this is the only LLM/heavy step; degrade gracefully):
   - **text** — `text` is already inline; read it directly.
   - **doc** (PDF/DOCX) — extract text (`pdftotext` for PDF, or the pdf/docx skills); chunk
     by heading.
   - **sheet** (CSV/XLSX) — read the table (xlsx skill / direct CSV); summarize structure + key rows.
   - **image** — vision model: OCR + a one-paragraph caption, **stored as text** so a
     text-only model can still find it later. No vision available → local OCR (tesseract) if
     present, else record path + "not extracted".
   - **av** — local transcription per `llm.config.yaml` `transcription` (faster-whisper);
     treat the transcript like a conversation.
2. Write/update the right page. Anchor `source_refs: {type: file, path: <rel>, sha256: <sha>}`.
   Confidence: docs/sheets `medium`; image captions `low–medium`; av transcripts `low`
   (conversation-like). For originals that may be deleted (screenshots), copy into
   `raw/<sha><ext>` and reference by hash (immutable evidence).
3. **KOL / knowledge-type notes (see AGENTS.md §6):** route the note to its knowledge-TYPE domain
   (`stocks`/`futures`/`real-estate`/`business`/`misc`). Create or update the `ENT-<kol>` entity
   page for the thought-leader and link the claim page to it with `[[ENT-<kol>]]`. Record
   attribution: `kol`/`author` in frontmatter + a `sources: [{kol, ref, sha256, said_at}]` entry +
   a `# Sources` body section spelling out each KOL's claim. **Prefer merging into an existing
   topic page (add a source) over a near-duplicate** — this is the "integrate vs add new" call.
3. After ingesting a file, set `{"<rel>": "<sha>"}` in
   `runtime/files-ingested/<domain>.json` so it is not re-ingested until it changes again.

## Step 3 — Re-derive drift, then lint follow-up

### 3a. Stage-2 drift records — do these FIRST (guaranteed, not optional)
`runtime/drift/pending.json` is a **page-id-keyed map** written by query-time freshness checks
(`scripts/verify-page.mjs` / the `verify_freshness` MCP tool). Each entry means a crystallized
page's anchored code changed on its target ref since it was last verified — the Telegram answer
already told the user the fresh result; your job is to make the *index* catch up. For each key:
1. Re-derive the page against the recorded `target`/`ref` using its `drift_commits` /
   `changed_files`: read those commits/files (`git -C <repo> show <sha>` + targeted diffs),
   update the body, and re-anchor `commit_refs`/`source_refs` to the new commits.
2. Bump `last_verified_at` to today and restore `status` (`active` for canonical / landed-on-trunk).
3. **Delete that page's key from `runtime/drift/pending.json`** once handled (this is what keeps it
   bounded — steady state is empty). Even if a record is now spurious (code reverted, page already
   current), delete the key after confirming.

This loop is INDEPENDENT of the `score-journal.mjs` ownership filter: that filter only gates
*creating new pages from activity*; re-verifying *existing* pages here is never suppressed by it,
so colleague-introduced drift on trunk is still re-derived.

### 3b. Lint follow-up (the fuzzy part)
`runtime/lint/latest.json` already lists: `stale` (now `needs_review`), `decaying`,
`broken_links`, `orphans`. You handle the judgment:
- For each `needs_review` page (not already handled in 3a), re-check it against current code; if
  still valid, bump `last_verified_at` to today and restore status; if changed, update it and re-anchor.
- **Contradictions**: when a new page conflicts with an existing one, do NOT delete — set
  `contradicts` on both and prefer the higher-confidence/newer one; if it supersedes, set
  `supersedes`/`superseded_by`.
- Fix `broken_links` (correct the id or create the missing stub). Note `orphans` — link them
  from an index or mark `archived` if truly dead.

## Step 4 — Update catalogs + log
- Add/refresh one-line entries in the relevant `domains/<d>/index.md` and `global/index.md`.
- Append one line per operation to `global/log.md`:
  `## [YYYY-MM-DD] ingest | <title>` / `lint | <summary>`.
- Move resolved items out of `global/unresolved.md`; add new open questions you spotted.

## Rules
- **Determinism**: facts (who/when/which commit) come from the scripts/git, never invented.
  When asked "why does X exist", prefer an existing crystallized page; only (re)derive when
  its anchored commits changed.
- **Privacy**: ingest summaries + paths + SHAs, not secret-bearing file bodies. Skip
  `.brainignore` paths. Treat unknown third-party content as sensitive.
- **Cost**: use the cheap model for per-commit extraction, the strong model for synthesis
  (see `llm.config.yaml`). Honor the per-run cap; the next run continues where you left off.
- **Conversation knowledge** stays `tentative`/low until confirmed by code or a human.
