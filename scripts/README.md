# scripts/ — capture & tooling

Zero-dependency Node (`.mjs`) + shell. No npm install. Run with the system `node`.

## Capture model (Phase 1)

Capture is **non-invasive**: it reads each watched repo's `git reflog` and never modifies
your repos. This is robust against husky / `core.hooksPath` (which would stop `.git/hooks`
from firing) and means a `git worktree` used to review a colleague's branch leaves **no
trace** (it never moves the main HEAD). Capture is lossless; judgment (noise filtering) is
deferred to Phase 2 consolidation.

### `scan-git.mjs` — reflog → journal
```
node scripts/scan-git.mjs                 # scan all watched repos since last checkpoint (14d backfill on first run)
node scripts/scan-git.mjs --dry           # print events, write nothing
node scripts/scan-git.mjs --since-days 30 # widen the first-run window
node scripts/scan-git.mjs --only <repo>   # scan a single repo (used by the optional hooks)
```
- Writes append-only NDJSON to `runtime/journal/<domain>__<repo>.ndjson` (git-ignored, per-machine).
- Tracks position in `runtime/checkpoints/<domain>__<repo>.json`.
- Honors `BRAIN_CONFIG=<path>` to point at an alternate config (used by tests).

### `install-hooks.sh` — OPTIONAL real-time top-up
Makes capture immediate instead of next-scan. Husky-safe: installs only into repos using
the default `.git/hooks` path; skips repos with a tracked `core.hooksPath`. The daily scan
covers everything regardless.
```
scripts/install-hooks.sh            # install into eligible repos
scripts/install-hooks.sh --remove   # uninstall
```

## Conversation capture (Phase 3)

Mines Claude Code conversations that happen **inside watched roots** into low-confidence
`conversations/` knowledge. Same model as git capture: a fast hook queues, the daily skill
mines.

- `hooks/session-end.mjs` — SessionEnd hook. Self-filters by cwd (only in-scope sessions),
  appends a pointer to `runtime/sessions/queue.ndjson`. Never blocks (always exit 0).
- `scan-sessions.mjs` — dedupes the queue, drops already-ingested / missing / tiny sessions,
  writes `runtime/session-candidates/latest.json` with a preview.
- `install-session-hook.mjs` — registers the hook **globally** (`~/.claude/settings.json`,
  with backup) so it sees sessions in the repos, not just the vault. `--remove` / `--dry`.
  ```
  node scripts/install-session-hook.mjs --dry      # preview the settings merge
  node scripts/install-session-hook.mjs            # install (edits ~/.claude/settings.json)
  node scripts/install-session-hook.mjs --remove   # uninstall
  ```

## Non-git files & multimodal (Phase 3.5)

`scan-files.mjs` captures `type: files` roots (notes/docs/media) by **content hash** — the
provenance anchor for things git can't blame. Modality is detected by extension
(text/doc/sheet/image/av). Plain text is extracted inline; binaries are queued with
`needs_extraction` for the skill (PDF text / image OCR+caption / AV transcript via whisper).
```
node scripts/scan-files.mjs           # diff hashes -> runtime/file-candidates/latest.json
node scripts/scan-files.mjs --json     # preview, write nothing
```
- Two manifests: `runtime/files-manifest/<domain>.json` (seen, advances each scan — journal
  dedup) vs `runtime/files-ingested/<domain>.json` (advanced by the skill after ingest — so a
  candidate persists until actually consumed). Respects `.brainignore` + per-root include/exclude.

## NDJSON event schema (`runtime/journal/*.ndjson`)

One JSON object per line, oldest-first. Fields:

| field | on types | meaning |
|---|---|---|
| `ts` | all | ISO-8601 event time (from the reflog entry) |
| `domain` | all | domain from `brain.config.yaml` |
| `repo` | all | repo (basename) |
| `role` | all | `develop` \| `follow` (per-root) |
| `type` | all | `commit` \| `checkout` \| `pull` \| `merge` \| `reset` \| `rebase` \| `clone` \| `other` |
| `source` | all | `reflog` (future: `hook`, `file`) |
| `sha` | commit/merge/pull/… | the new HEAD sha after the op |
| `author_email` | commit | commit author email (lowercased) |
| `mine` | commit | `author_email` ∈ `identity.emails` → **Axis 1 ownership** |
| `on_trunk` | commit | sha reachable from a trunk ref → **Axis 2 maturity** |
| `subject` | commit/merge/… | commit/reflog subject (truncated 200 chars) |
| `from` / `to` | checkout | branch switched from/to (branch-session boundaries) |
| `to_ref` | checkout | sha after the switch |

### How Phase 2 will use it
A **branch session** = the span between two `checkout` events. The scorer groups events by
session and applies the two-axis rule: drop sessions with **zero** `mine` commits on a
pre-existing non-default branch (review noise); keep the rest, tiering confidence by
`on_trunk`. See `../AGENTS.md` §4.
