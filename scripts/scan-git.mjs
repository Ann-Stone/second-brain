#!/usr/bin/env node
// scan-git.mjs — non-invasive capture via git reflog.
//
// Reads each watched repo's HEAD reflog (90-day local window) and emits append-only
// NDJSON events to runtime/journal/<domain>__<repo>.ndjson. Touches NOTHING in the user's
// repos (read-only git), so it is safe regardless of husky / core.hooksPath. A git
// worktree used to review a colleague's branch never moves the main HEAD, so it never
// appears here — exactly the desired "review leaves no trace" behavior.
//
// Events: commit | checkout | merge | pull | reset | rebase. Ownership (`mine`) and
// maturity (`on_trunk`) are tagged here; branch-session grouping/scoring is Phase 2.
//
// Usage: node scripts/scan-git.mjs [--since-days N] [--dry] [--quiet]

import { execFileSync } from 'node:child_process';
import { mkdirSync, appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE, loadConfig, resolveGitSources, isMine } from './lib/config.mjs';

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const QUIET = args.includes('--quiet');
const sinceIdx = args.indexOf('--since-days');
const BACKFILL_DAYS = sinceIdx !== -1 ? Number(args[sinceIdx + 1]) : 14;
const onlyIdx = args.indexOf('--only');
const ONLY = onlyIdx !== -1 ? args[onlyIdx + 1] : null; // path or repo-name filter (for per-repo hooks)

const cfg = loadConfig();
let sources = resolveGitSources(cfg);
if (ONLY) {
  const norm = ONLY.replace(/\/+$/, '');
  sources = sources.filter((s) => s.path === norm || s.path.endsWith('/' + ONLY) || s.name === ONLY);
}
const JOURNAL_DIR = join(ENGINE, 'runtime', 'journal');
const CKPT_DIR = join(ENGINE, 'runtime', 'checkpoints');

function git(repo, gitArgs) {
  return execFileSync('git', ['-C', repo, ...gitArgs], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}
function gitOk(repo, gitArgs) {
  try { execFileSync('git', ['-C', repo, ...gitArgs], { stdio: 'ignore' }); return true; } catch { return false; }
}

function trunkRefs(repo) {
  const refs = [];
  try {
    const def = git(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']); // e.g. origin/master
    if (def) refs.push(def);
  } catch { /* no origin/HEAD */ }
  const extras = (cfg.trunk && cfg.trunk.extra) || [];
  for (const ex of extras) {
    if (String(ex).includes('*')) continue; // glob expansion deferred
    for (const cand of [`origin/${ex}`, ex]) {
      if (gitOk(repo, ['rev-parse', '--verify', '--quiet', cand]) && !refs.includes(cand)) refs.push(cand);
    }
  }
  return refs;
}

function onTrunk(repo, sha, refs) {
  return refs.some((r) => gitOk(repo, ['merge-base', '--is-ancestor', sha, r]));
}

function classify(subject) {
  // reflog subjects: "commit: ...", "commit (amend): ...", "checkout: moving from X to Y",
  // "pull: Fast-forward", "merge x: ...", "reset: moving to ...", "rebase (finish): ..."
  if (/^commit/.test(subject)) return 'commit';
  if (/^checkout: moving from /.test(subject)) return 'checkout';
  if (/^pull\b/.test(subject)) return 'pull';
  if (/^merge\b/.test(subject)) return 'merge';
  if (/^reset:/.test(subject)) return 'reset';
  if (/^rebase\b/.test(subject)) return 'rebase';
  if (/^clone:/.test(subject)) return 'clone';
  return 'other';
}

let totalEvents = 0;
const summary = [];

for (const src of sources) {
  const key = `${src.domain}__${src.name}`;
  const ckptPath = join(CKPT_DIR, `${key}.json`);
  let lastTs = 0;
  if (existsSync(ckptPath)) {
    try { lastTs = Date.parse(JSON.parse(readFileSync(ckptPath, 'utf8')).last_ts) || 0; } catch { /* ignore */ }
  }
  if (!lastTs) lastTs = Date.now() - BACKFILL_DAYS * 86400_000;

  let reflog;
  try {
    reflog = git(src.path, ['reflog', '--date=iso-strict', '--format=%gd%x09%H%x09%gs']);
  } catch { continue; } // not a git repo / no reflog
  if (!reflog) continue;

  const refs = trunkRefs(src.path);
  const events = [];
  let newest = lastTs;

  for (const line of reflog.split('\n')) {
    const [gd, sha, subject = ''] = line.split('\t');
    const m = gd && gd.match(/@\{(.+)\}/);
    if (!m) continue;
    const ts = Date.parse(m[1]);
    if (!ts || ts <= lastTs) continue; // reflog is newest-first; older entries skipped
    if (ts > newest) newest = ts;

    const kind = classify(subject);
    const ev = { ts: new Date(ts).toISOString(), domain: src.domain, repo: src.name, role: src.role, type: kind, source: 'reflog' };

    if (kind === 'commit') {
      ev.sha = sha;
      let email = '';
      try { email = git(src.path, ['show', '-s', '--format=%ae', sha]).toLowerCase(); } catch { /* gone */ }
      ev.author_email = email;
      ev.mine = isMine(email, cfg);
      ev.subject = subject.replace(/^commit[^:]*:\s*/, '').slice(0, 200);
      ev.on_trunk = sha ? onTrunk(src.path, sha, refs) : false;
    } else if (kind === 'checkout') {
      const cm = subject.match(/^checkout: moving from (.+) to (.+)$/);
      if (cm) { ev.from = cm[1]; ev.to = cm[2]; }
      ev.to_ref = sha;
    } else {
      ev.sha = sha;
      ev.subject = subject.slice(0, 200);
    }
    events.push(ev);
  }

  events.reverse(); // write oldest-first
  totalEvents += events.length;
  if (events.length) summary.push(`${key}: +${events.length}`);

  if (!DRY) {
    mkdirSync(JOURNAL_DIR, { recursive: true });
    mkdirSync(CKPT_DIR, { recursive: true });
    if (events.length) appendFileSync(join(JOURNAL_DIR, `${key}.ndjson`), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    writeFileSync(ckptPath, JSON.stringify({ last_ts: new Date(newest).toISOString(), scanned_at: new Date().toISOString() }, null, 2));
  } else if (events.length) {
    for (const e of events) console.log(JSON.stringify(e));
  }
}

if (!QUIET) {
  console.error(`scan-git: ${sources.length} repos, ${totalEvents} new events${DRY ? ' (dry-run, not written)' : ''}`);
  if (summary.length) console.error('  ' + summary.join('  '));
}
