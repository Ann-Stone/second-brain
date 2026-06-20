**English** · [繁體中文](README.zh-TW.md)

# Second Brain — install & operation manual

A local-first **librarian** over the git repos and notes on your machine. It captures *what
changed, when, and why* (provenance), filters out noise, consolidates real work into
traceable knowledge pages, and answers questions deterministically — not a black-box chatbot.

- **Local-first & portable** — knowledge is plain markdown + YAML frontmatter in this git
  repo. `git clone` it to any machine with `node` and it works. Zero npm dependencies.
- **Provider-agnostic** — the LLM is a swappable seam (`llm.config.yaml`); all durable parts
  (git evidence, scoring, hashes, MCP server) are model-independent.
- **Deterministic provenance** — "who/when/why" comes from git, identical every run.

> Conceptual reference: `AGENTS.md` (operating schema) and the two `*_spec.md` design docs.
> This file is the practical how-to.

---

## 1. Requirements

| Need | For | Required? |
|---|---|---|
| `node` (18+) | all scripts + MCP server | **yes** |
| `git` | capture + provenance | **yes** |
| Claude Code (or another agent) | running the consolidation skill / querying | **yes** (some agent) |
| `gh` CLI | PR lookup in `trace` (the "why") | optional |
| `pdftotext` (poppler), `tesseract`, `faster-whisper` | PDF text / image OCR / AV transcripts | optional (multimodal) |

The LLM step runs through whatever `llm.config.yaml` points at (default `claude-code` — zero
API cost on a Claude subscription).

---

## 2. First-time setup

### 2.1 Configure what to watch — `brain.config.yaml`
Point `roots` at your repos and set your commit emails (used to tell *your* work from a
colleague's review branch). Find your email with `git config user.email`.
```yaml
identity:
  emails: [you@work.com, you@personal.com]   # "is this commit mine?"
roots:
  - path: ~/code/acme
    domain: acme
    role: develop          # develop = full capture; follow = trunk-only (repos you only track)
    auto_discover_repos: true
trunk:
  detect: auto             # default branch auto-detected per repo (no hardcoded names)
  extra: [dev, "release/*"]
```
A `domain` groups related repos; describe their relationships in `domains/<domain>/domain_manifest.yaml`.

### 2.1b Where your knowledge lives — engine vs vault
This repo is the **engine** (shareable code). Your **knowledge** — `domains/`, `global/`, `activity/` —
is the **vault**, which can live *outside* this repo so you can publish the engine while keeping the
knowledge private. Point the engine at an external vault by writing its absolute path into a git-ignored
`.brain-vault` file at the repo root (one line), or by exporting `$BRAIN_VAULT`; with neither, the vault
defaults to this repo (in-place mode). Put the vault in a **non-TCC** home-root folder (e.g. `~/my-vault`),
**not** under `~/Documents`, `~/Desktop`, or `~/Downloads` — macOS blocks background (launchd) jobs from
reading those, which would break the scheduled bot and nightly consolidation. (`secrets.env`,
`brain.config.yaml`, and the `runtime/` cache stay with the engine, git-ignored.)

### 2.2 (optional) Tune `.brainignore`
Paths the brain must **never read** (secrets, vendored, generated). Sensible defaults ship;
add project-specific secret paths if needed.

### 2.3 First capture (read-only; touches nothing in your repos)
```bash
node scripts/scan-git.mjs --since-days 30     # backfill 30 days of git activity
node scripts/score-journal.mjs                # apply the two-axis noise filter
```
Inspect `runtime/candidates/latest.json` — surviving work; review noise already dropped.

### 2.4 First consolidation (LLM → knowledge pages)
Open Claude Code in this folder and run the skill:
```
use the second-brain-consolidate skill
```
It reads the candidates and writes/updates pages under `domains/<d>/knowledge/`, then lints.
(Or run the whole pipeline non-interactively: `bash scripts/daily.sh`.)

### 2.5 Query it
- In Claude Code: approve the `second-brain` MCP server (shipped in `.mcp.json`) when prompted,
  then ask things like *"why does parseToken exist?"* or *"what changed in auth-sdk this week?"*.
- Provenance directly: `node scripts/trace.mjs --repo auth-sdk --token parseToken`.

### 2.6 Confirm the core is working
Quick smoke tests — each line shows the expected result:
```bash
node scripts/scan-git.mjs --since-days 30   # -> "N repos, M new events"  (M>0 means capture reached your repos)
node scripts/score-journal.mjs              # -> "K ingest candidates, … dropped"
ls domains/*/knowledge/**/*.md              # -> at least one .md knowledge page after consolidation
node scripts/lint.mjs                       # -> "N pages checked … 0 broken links / 0 orphans"
node scripts/trace.mjs --repo <name> --token <symbol>   # -> commits + linked pages (identical every run)
# MCP server answers without any client:
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | node mcp/server.mjs   # -> a JSON line listing 6 tools
```
If `scan-git` reports 0 events, see Troubleshooting (§9).

To turn on automatic daily runs and conversation capture, see **§6 — Optional automation**.

### 2.7 Secrets — `secrets.env`
All secrets live in **`secrets.env`** (git-ignored, and matched by `.brainignore` so they never
enter a prompt). It is loaded into the environment by `scripts/lib/config.mjs` `loadSecrets()`, and
under the scheduler by each `schedule.*.toml` manifest's `env_file = "secrets.env"`. Start from the
committed template:
```bash
cp secrets.env.example secrets.env     # then fill in the real values
```

**Register a new secret** (the canonical flow, per the `secrets-config` skill):
1. **Name it** `<SERVICE>_<KEY>` in `UPPER_SNAKE_CASE` — e.g. `TELEGRAM_BOT_TOKEN`,
   `OPENAI_API_KEY`. The `<KEY>` suffix names the type (`TOKEN`/`API_KEY`/`URL`/`PASSWORD`/`WEBHOOK_SECRET`).
2. **Add the key** (name only, no value) to `secrets.env.example`, then set the real value in
   `secrets.env`. Keep the two in sync — every key in `secrets.env` must appear in the example.
3. **Reference it by name** in code (`process.env.<KEY>`) — never hardcode the value.
4. **Storage tier** stays Tier 0 (`.env`) until a trigger escalates it: ≥2 people share it, or CI
   needs it, or the repo goes public → encrypt-in-repo (sops/git-crypt); deployed to a cloud, or it
   needs rotation/audit → that cloud's secrets manager.

**Secret-scanning pre-commit (recommended).** A committed hook blocks commits that contain
secrets, scanning the whole staged diff (not just `secrets.env`):
```bash
brew install gitleaks                       # or: scoop install gitleaks  (Windows)
git config core.hooksPath scripts/hooks     # enable; `git config --unset core.hooksPath` to disable
```
The hook lives at `scripts/hooks/pre-commit`; bypass a single commit with `git commit --no-verify`.

---

## 3. Daily operation

The pipeline is **capture → score → lint → consolidate**.

**Manual:**
```bash
bash scripts/daily.sh             # full run (deterministic pipeline + LLM consolidation)
bash scripts/daily.sh --no-llm    # deterministic only (capture/score/lint), no model
```
**Automatic (optional):** install the schedctl job so it runs daily at 02:30 — see §6.

What runs, in order: `scan-git` (git activity) · `score-journal` (noise filter) ·
`scan-sessions` (Claude Code conversations, if the hook is installed) · `scan-files`
(notes/docs/media, if a `type: files` root is configured) · `lint --apply` · then the
`second-brain-consolidate` skill ingests the survivors.

---

## 4. Querying & provenance

**Conversational** (Claude Code / any MCP client): `search_knowledge`, `read_page`,
`list_pages`, `trace_logic`, `get_timeline`, `lint` — see `mcp/README.md`.

**Deterministic tracer** (same answer every run):
```bash
node scripts/trace.mjs --repo <name> --file <path> --line 42,58   # who/when changed these lines
node scripts/trace.mjs --repo <name> --token "refreshToken"        # when a piece of logic entered/left
node scripts/trace.mjs --repo <name> --file <path>                 # full file history
```
It maps the commits it finds to the knowledge pages that cite them.

---

## 5. Adding knowledge sources

- **More repos** — add another entry under `roots:` in `brain.config.yaml` (a single repo, or a
  parent folder with `auto_discover_repos: true`).
- **Notes / PDFs / screenshots / recordings** — add a non-git folder:
  ```yaml
  - path: ~/Notes/brain-sources
    domain: personal
    type: files
    include: ["**/*.md", "**/*.pdf", "**/*.png", "**/*.mp4"]
  ```
  Then `node scripts/scan-files.mjs` captures them by content hash; the skill extracts text /
  OCR / transcript on the next consolidation.

---

## 6. Optional automation (the two switches)

Both are **off by default** because they change your system; install when you want hands-off
operation. Each is reversible.

### Switch 1 — Scheduling (managed by [schedctl](https://github.com/Ann-Stone/schedctl))
Scheduling is declared as manifests and installed with the cross-platform
`schedctl` tool (no hand-rolled launchd plists):
- `schedule.bot.toml` — the always-on Telegram bot (long-polls getUpdates).
- `schedule.consolidate.toml` — the daily pipeline at 02:30.
```bash
# 0) sanity-check the pipeline first:
bash scripts/daily.sh --no-llm                # should finish without errors
# 1) install both jobs (renders the launchd agents, loads them, registers them):
schedctl install --manifest schedule.bot.toml
schedctl install --manifest schedule.consolidate.toml
# 2) confirm + audit (also flags two pollers fighting over one Telegram token):
schedctl list
schedctl doctor
```
**Force a run now:** `launchctl kickstart -k gui/$(id -u)/com.secondbrain.consolidate`
**Check / logs:** `schedctl status com.secondbrain.consolidate`
**Uninstall:** `schedctl uninstall com.secondbrain.consolidate` (or `schedctl uninstall --all`)

### Switch 2 — Conversation capture (global SessionEnd hook)
Lets the brain mine your Claude Code discussions held **inside watched repos**. Edits
`~/.claude/settings.json` (a timestamped backup is made first).
```bash
node scripts/install-session-hook.mjs --dry     # 0) preview the exact settings change
node scripts/install-session-hook.mjs           # 1) install
```
**Confirm it's registered, then test it fires** (no need to end a real session):
```bash
grep session-end.mjs ~/.claude/settings.json    # -> the hook command is present
# simulate a session ending inside a watched repo (substitute a real absolute watched path):
echo "{\"session_id\":\"smoke\",\"transcript_path\":\"/dev/null\",\"cwd\":\"$HOME/code/acme/web-app\"}" \
  | node scripts/hooks/session-end.mjs
tail -n 1 runtime/sessions/queue.ndjson          # -> a line tagged with your domain (in-scope queuing works)
```
(The smoke entry is harmless — `scan-sessions` skips it since `/dev/null` has no transcript.)
From then on, ending a real Claude Code session in a watched repo queues it automatically;
the next consolidation mines it into a `conversations/` page.
**Uninstall:** `node scripts/install-session-hook.mjs --remove`

### (optional) Real-time git hooks
Capture is already covered by the daily reflog scan; these just make it immediate. Husky-safe
(skips repos with a tracked `core.hooksPath`):
```bash
scripts/install-hooks.sh            # install into eligible repos
scripts/install-hooks.sh --remove   # uninstall
```

---

## 7. Command reference

| Command | What it does |
|---|---|
| `node scripts/scan-git.mjs [--since-days N] [--dry] [--only <repo>]` | capture git activity → `runtime/journal/` |
| `node scripts/score-journal.mjs [--json] [--repo <name>]` | two-axis noise filter → `runtime/candidates/latest.json` |
| `node scripts/scan-sessions.mjs [--json]` | queued conversations → `runtime/session-candidates/latest.json` |
| `node scripts/scan-files.mjs [--json]` | content-hash files → `runtime/file-candidates/latest.json` |
| `node scripts/lint.mjs [--apply] [--json]` | staleness / decay / broken links / orphans |
| `node scripts/trace.mjs --repo <r> [--file --line --token] [--json]` | deterministic provenance |
| `bash scripts/daily.sh [--no-llm] [--since-days N]` | the full daily pipeline |
| `node scripts/advisor.mjs [--json] [--notify]` | scaling advisor — flag/notify when a vector sidecar or graphify is warranted (`global/roadmap.md`) |
| `node mcp/server.mjs` | the MCP query server (stdio) |

Details: `scripts/README.md` (event schema, flags) and `mcp/README.md` (tools, remote).

---

## 8. Remote access — query from Telegram / another machine

The vault is portable: `git clone` it onto any machine with `node` + an agent and it answers
immediately (bring your own model).

### Telegram bot (works with your ChatGPT plan — no API key)
`scripts/telegram-bot.mjs` is a zero-dependency bot. Its answer engine defaults to **Codex**
(`codex exec` rides your ChatGPT plan; headless `claude -p` would need API billing) and is
swappable via `telegram.engine` in `brain.config.yaml` (`codex` | `claude-code`).
```bash
codex login                                       # make sure Codex is authenticated (ChatGPT plan)
export TELEGRAM_BOT_TOKEN=123456:ABC...           # from Telegram @BotFather; never stored in the repo
node scripts/telegram-bot.mjs --selftest          # check engine + token readiness
node scripts/telegram-bot.mjs --ask "what is DEC-0001 about?"   # answer one question locally (no Telegram)
node scripts/telegram-bot.mjs                     # run the bot
```
Then message your bot `/start` → it replies with your chat id → add that id to
`telegram.allowed_chat_ids` in `brain.config.yaml` → restart the bot. Now you can ask it
anything about the brain from Telegram. Only allowlisted chats are answered, the engine runs
read-only, and private code never leaves the machine — only the answer does.

### Claude Code Channels (alternative, if your Claude Code has it)
Run Claude Code in the vault with Channels enabled and pair a Telegram bot; it answers locally
using the MCP tools. Check availability with `claude --help | grep -i channel` (not present in
all versions/plans).

### Deploy on someone else's machine
Clone the vault there and run the bot with their Codex/agent — you query remotely; their
private code never leaves their box, only the answer does.

See `mcp/README.md` for the MCP tools and the security model.

---

## 9. Troubleshooting

- **`scan-git` finds 0 events** — widen the window (`--since-days 60`); confirm `identity.emails`
  matches your real `git config user.email`; confirm `roots` paths exist.
- **husky repos** — expected; capture uses `git reflog` (read-only), unaffected by
  `core.hooksPath`. Nothing to do.
- **MCP server not available in Claude Code** — open Claude Code *in this folder* and approve
  `second-brain` when prompted, or `claude mcp add second-brain -- node "$(pwd)/mcp/server.mjs"`.
- **`daily.sh` says "claude CLI not found"** — the deterministic outputs are still written; run
  the `second-brain-consolidate` skill inside Claude Code to finish ingestion.
- **PDF/image/video not extracted** — install `pdftotext` / `tesseract` / `faster-whisper`, or
  switch `llm.config.yaml` to a vision-capable provider.

---

## 10. How it works (one paragraph)

`git reflog` + a filesystem hash-scan capture activity into a per-machine NDJSON journal
(`runtime/`, git-ignored). A deterministic scorer drops review noise (no commits by you on a
non-trunk branch) and tiers the rest by maturity. The `second-brain-consolidate` skill turns
survivors into markdown knowledge pages anchored to commits/hashes, and a lint pass flags
stale/decayed/contradictory knowledge. Queries hit deterministic git evidence first, reusing
crystallized pages so the same question gives the same answer. Everything model-touching sits
behind `llm.config.yaml`; everything else is plain files + git. Full design: `AGENTS.md`.
