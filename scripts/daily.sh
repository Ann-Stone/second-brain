#!/usr/bin/env bash
# daily.sh — the scheduled consolidation entry point.
#
# Always runs the DETERMINISTIC pipeline (capture -> score -> lint). Then runs the LLM
# consolidation step via the configured provider (default claude-code, headless). The
# deterministic outputs are useful on their own even if the LLM step is skipped.
#
# Usage:
#   scripts/daily.sh                # full run (deterministic + LLM consolidation)
#   scripts/daily.sh --no-llm       # deterministic only (capture/score/lint)
#   scripts/daily.sh --since-days N  # widen the first-run capture window
set -euo pipefail

# ENGINE = where this script + scripts/ live (the publishable code we run from). VAULT = where
# the knowledge + config live, resolved by config.mjs ($BRAIN_VAULT -> .brain-vault -> ENGINE).
# They are the same dir until the vault is relocated outside the engine repo. We always run node
# from ENGINE (so `scripts/...` resolves) and read/write data under VAULT (absolute).
ENGINE="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ENGINE"
VAULT="$(node -e 'import("./scripts/lib/config.mjs").then(m=>process.stdout.write(m.VAULT))')"
[ -n "$VAULT" ] || { echo "could not resolve VAULT via scripts/lib/config.mjs" >&2; exit 1; }
NO_LLM=0; SINCE=""; DO_COMMIT=0
while [ $# -gt 0 ]; do
  case "$1" in
    --no-llm) NO_LLM=1 ;;
    --commit) DO_COMMIT=1 ;;            # auto-commit vault changes (used by the scheduler)
    --since-days) SINCE="--since-days $2"; shift ;;
  esac; shift
done

# Fire a deduped error alert (integration-contract notify/alert) when a genuine pipeline step
# fails under the scheduler — so an unattended 02:30 run that breaks pages Telegram instead of
# dying silently in runtime/logs. The LLM step stays non-fatal (guarded by `|| exit 0` below) so
# it never reaches here. Manual runs (no --commit) skip the page — you already see the error live.
on_err() {
  local code=$?
  local line="$1" cmd="$2"
  set +e
  if [ "$DO_COMMIT" = "1" ]; then
    node -e "import('./scripts/lib/notify.mjs').then(m=>m.alert('second-brain-daily',{type:'pipeline-failure',location:'daily.sh:'+process.argv[1],summary:process.argv[2]})).catch(()=>{})" \
      "$line" "exit ${code} at: ${cmd}" 2>/dev/null || true
  fi
  exit "$code"
}
trap 'on_err "$LINENO" "$BASH_COMMAND"' ERR

ts() { date "+%Y-%m-%d %H:%M:%S"; }
echo "[$(ts)] second-brain daily: start"

# 1) deterministic pipeline
node scripts/scan-git.mjs $SINCE
node scripts/score-journal.mjs
node scripts/scan-sessions.mjs
node scripts/scan-files.mjs
# Refresh remote-tracking refs so staleness compares against the TRUE latest trunk. fetch
# updates origin/* only — it never moves HEAD or touches any working tree/branch.
while IFS= read -r repo; do
  [ -n "$repo" ] && git -C "$repo" fetch --quiet --no-tags origin 2>/dev/null || true
done < <(node -e 'import("./scripts/lib/config.mjs").then(m=>{for(const s of m.resolveGitSources())console.log(s.path)}).catch(()=>{})')
node scripts/lint.mjs --apply

CAND=$(ENGINE="$ENGINE" node -e 'try{const d=require(process.env.ENGINE+"/runtime/candidates/latest.json");console.log(d.candidates.length)}catch{console.log(0)}')
echo "[$(ts)] deterministic pipeline done — ${CAND} ingest candidate(s)"

if [ "$NO_LLM" = "1" ]; then
  echo "[$(ts)] --no-llm: skipping consolidation. Review runtime/candidates/latest.json + runtime/lint/latest.json."
  exit 0
fi

# 2) LLM consolidation via the configured provider (see llm.config.yaml). claude-code runs
#    headless `claude -p`, which currently draws from your Claude subscription.
read -r PROVIDER MODEL EFFORT < <(node -e 'import("./scripts/lib/config.mjs").then(m=>{const c=m.loadLlmConfig();console.log([c.provider,c.model||"",c.effort||""].join(" "))}).catch(()=>console.log("codex  "))')

# Engine-neutral runbook prompt (works for codex and claude-code). The agent runs with its
# working directory set to the VAULT, so the runtime/domains/global paths below are vault-relative;
# the runbook + schema live in the ENGINE, so those two are absolute.
PROMPT="Follow the consolidation runbook in $ENGINE/.claude/skills/second-brain-consolidate/SKILL.md. Your working directory is the vault. Read runtime/candidates/latest.json, runtime/session-candidates/latest.json, runtime/file-candidates/latest.json, and runtime/lint/latest.json (relative to this working directory), then ingest per $ENGINE/AGENTS.md: write/update knowledge pages under domains/, update the indexes and global/log.md, and mark items ingested."

case "$PROVIDER" in
  codex)
    if command -v codex >/dev/null 2>&1; then
      echo "[$(ts)] running consolidation via codex exec…"
      mkdir -p "$ENGINE/runtime/logs"
      # workspace-write so it can write knowledge pages; full read so it can read the watched repos for evidence.
      # NOTE: unlike the claude path (scoped to watched roots via --add-dir), codex's sandbox gates only
      # WRITES/network — workspace-write reads ALL files by design, so codex's read boundary is wider than
      # the brain's opt-in roots and cannot be narrowed via the CLI. Kept as a dormant fallback; if you
      # switch the provider back to codex, be aware it may read files outside the declared roots.
      codex exec -C "$VAULT" -s workspace-write -c 'sandbox_permissions=["disk-full-read-access"]' \
        -o "$ENGINE/runtime/logs/consolidate.codex.txt" "$PROMPT" \
        || { echo "[$(ts)] codex run failed (non-fatal; run \`codex login\` if auth expired). Deterministic outputs are ready."; exit 0; }
    else
      echo "[$(ts)] 'codex' CLI not found. Deterministic outputs are ready; run the"
      echo "        second-brain-consolidate skill in your agent to finish ingestion."
    fi
    ;;
  claude-code)
    if command -v claude >/dev/null 2>&1; then
      echo "[$(ts)] running consolidation via headless claude (model=${MODEL:-default} effort=${EFFORT:-default})…"
      # Grant read access to the watched roots (outside the vault) so synthesis can read the
      # source repos/notes for evidence — the opt-in surface, nothing wider.
      ADD=()
      while IFS= read -r r; do [ -n "$r" ] && ADD+=(--add-dir "$r"); done < <(node -e 'import("./scripts/lib/config.mjs").then(m=>{for(const d of m.watchedRoots())console.log(d)}).catch(()=>{})')
      # Run with the VAULT as cwd (so knowledge writes land there) and grant read access to the
      # ENGINE (for the runbook/schema) and the watched roots (for evidence).
      ( cd "$VAULT" && claude -p "$PROMPT" ${MODEL:+--model "$MODEL"} ${EFFORT:+--effort "$EFFORT"} --add-dir "$ENGINE" ${ADD[@]+"${ADD[@]}"} --permission-mode acceptEdits ) \
        || { echo "[$(ts)] claude run failed (non-fatal)"; exit 0; }
    else
      echo "[$(ts)] 'claude' CLI not found. Deterministic outputs are ready; run the"
      echo "        second-brain-consolidate skill in Claude Code to finish ingestion."
    fi
    ;;
  *)
    echo "[$(ts)] provider '$PROVIDER' not yet wired into daily.sh (openai-compatible/ollama"
    echo "        adapter is the documented later add). Deterministic outputs are ready;"
    echo "        point your agent at the second-brain-consolidate runbook (AGENTS.md)."
    ;;
esac

# 3) scaling advisor — flag (and Telegram-notify) when retrieval needs a vector sidecar / graphify
node scripts/advisor.mjs --notify || true

# 4) auto-commit the day's knowledge (scheduler only; manual runs leave changes for review)
if [ "$DO_COMMIT" = "1" ] && command -v git >/dev/null 2>&1; then
  if [ -n "$(git -C "$VAULT" status --porcelain)" ]; then
    git -C "$VAULT" add -A
    git -C "$VAULT" commit -q \
      -m "chore(brain): daily consolidation $(date +%Y-%m-%d)" \
      -m "Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>" \
      && echo "[$(ts)] committed daily changes"
  else
    echo "[$(ts)] no changes to commit"
  fi
fi

echo "[$(ts)] second-brain daily: done"
