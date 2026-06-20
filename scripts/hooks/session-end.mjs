#!/usr/bin/env node
// session-end.mjs — Claude Code SessionEnd hook (Phase 3 conversation capture).
//
// Fires when ANY Claude Code session ends. Self-filters: only sessions whose cwd is inside
// a watched root are queued. Fast and non-blocking — it just appends a pointer to the
// transcript; the actual insight mining happens later in the consolidation skill (using the
// configured LLM provider). NEVER blocks the user's session: always exits 0.
//
// Register globally so it sees sessions in the watched repos (not just the vault). See
// scripts/install-session-hook.sh. Hook payload (JSON on stdin) includes: session_id,
// transcript_path, cwd, reason.

import { appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let payload = {};
  try { payload = JSON.parse(raw || '{}'); } catch { /* tolerate */ }

  const cwd = payload.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const { ENGINE, loadConfig, domainForPath } = await import('../lib/config.mjs');

  let cfg;
  try { cfg = loadConfig(); } catch { return; }
  if (cfg.conversations && cfg.conversations.capture === false) return;

  const scope = domainForPath(cwd, cfg);
  if (!scope) return; // out of scope — ignore silently

  const entry = {
    ts: new Date().toISOString(),
    type: 'session',
    session_id: payload.session_id || null,
    domain: scope.domain,
    cwd,
    transcript_path: payload.transcript_path || null,
    reason: payload.reason || null,
    status: 'pending',
  };

  const dir = join(ENGINE, 'runtime', 'sessions');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'queue.ndjson'), JSON.stringify(entry) + '\n');
}

main().catch(() => {}).finally(() => process.exit(0));
